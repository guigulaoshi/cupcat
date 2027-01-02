// 管理部分：发布记录（各平台的数、日历）、设置里的「数据库」「文件」「规范」、自媒体数据库的备份。给别的部分登记一件事：已发布的视频（manage.published，剪辑清单用）；
// 日历上排好还没发的问剪辑部分要（edit.plans）。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createCards } from '../lib/cards.mjs';
import { createAccounts } from './accounts.mjs';
import { createEngage } from './engage.mjs';
import { createIncome } from './income.mjs';
import { tables as dbTables, query as dbQuery } from './db-browse.mjs';
import { createTools } from './tools.mjs';
import { createSkills } from './skills.mjs';
import { createDrive } from '../common/google-drive.mjs';
import { catboxConnections, usesCatboxConnections } from '../common/catbox-connections.mjs';

// 「数据」页的可选卡片和功能包：一个一个目录（约定见 CatBox 的 platform/docs/cards.md）
export const CARDS_DIR = path.join(import.meta.dirname, '..', 'cards');
const CARD_FILE = /^\/accounts\/cards\/([a-z0-9][a-z0-9-]{0,40})\/([\w-]+\.(js|json|css|svg|png|webp))$/;
const PACK_API = /^\/api\/accounts\/packs\/([a-z0-9][a-z0-9-]{0,40})(\/.*)?$/;
const CARD_TYPES = { js: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' };

export const registry = {
  name: 'manage',
  label: '管理',
  api: ['/api/accounts/', '/api/engage/', '/api/income/', '/api/calendar', '/api/problems', '/api/problems/dismiss', '/api/db/tables', '/api/db/query', '/api/backup', '/api/backup/connect', '/api/connections', '/api/drive/', '/api/tools', '/api/skills', '/api/skills/doc'],
  pages: ['/accounts', '/accounts.js', '/accounts.css', '/engage', '/engage.js', '/engage.css', '/income', '/income.js', '/income.css', '/cards.js', '/accounts/cards/', '/calendar.js', '/calendar.css', '/settings.js', '/settings.css'],
  settings: ['manage'],
  state: ['video_groups'],
  tables: ['accounts', 'works', 'posts', 'work_log', 'app_records', 'fans', 'people', 'source_runs', 'comments', 'comment_aliases', 'thread_coverage', 'comment_verdicts', 'comment_actions', 'comment_replies', 'reply_drafts', 'conversations', 'messages', 'metric_defs', 'metrics', 'unknown_metrics', 'post_versions', 'work_texts', 'income_entries', 'platform_reads', 'crawl_checkpoints'],
  timers: ['后台「文件」页的占用隔一阵重算一次'],
};

// 「规范」页到哪些目录找技能：全局 skills/、直播和自媒体模板的私有技能、自媒体技能目录的上一级，最后是 templates/（剪辑这种整个模板就是一篇技能的，SKILL.md 在模板目录）
export function skillRoots(skill) {
  const catboxRoot = path.resolve(skill, '..', '..', '..');
  return {
    skillsDir: path.join(catboxRoot, 'skills'),
    extraRoots: [
      path.join(catboxRoot, 'templates', 'live', 'skills'),
      path.join(catboxRoot, 'templates', 'media', 'skills'),
      path.resolve(skill, '..'),
      path.join(catboxRoot, 'templates'),
    ],
  };
}

// youtube：YouTube 官方接口（公共部分建的，平台设置也用）；youtubeDir：Drive 的凭据和钥匙放哪；skill：自媒体技能目录；liveModel：直播转写的模型文件（「文件」页列它）
export function createManagePart({ db, localDir, ask, agents, bus, me, youtube, apis, youtubeDir, port, mainRoot, skill, liveModel }) {
  // 后台的「文件」（tools.mjs）：下载的工具、模型各占多少地方
  const tools = createTools({ repo: mainRoot, skill, runtime: localDir, liveModel, db, recordDir: process.env.CUPCAT_RECORD_DIR || path.join(path.resolve(localDir, '..', '..').replace(/\/\.claude\/worktrees\/[^/]+$/, ''), 'videos', '直播录像') });
  // 后台的「规范」（skills.mjs）：CatBox 全局技能、各 App 私有技能和项目里的规范，只读，点开看原文
  const skills = createSkills({ repo: mainRoot, ...skillRoots(skill) });
  // 谷歌授权（google-drive.mjs）：视频原片传 Google Photos 用它取令牌。自媒体数据库不另外备份，随 CatBox 每小时快照走（模板 template.json 的 backup.keep）
  const drive = createDrive({ dir: youtubeDir, redirect: `http://127.0.0.1:${port}/api/drive/callback` });
  // 读数隔几小时：照 CatBox 里自媒体的定时任务「抓各平台数据」（这段对话的 .catbox/schedules.json 里 id 是 collect 的那条），太久没读到时顶栏报警用；没有或暂停了是 0（不报）
  const collectHours = async () => {
    const t = (await readFile(path.join(mainRoot, '.catbox', 'schedules.json'), 'utf8').then(JSON.parse).catch(() => null))?.find?.(x => x?.id === 'collect');
    if (!t || t.off) return 0;
    const hour = String(t.when || '').trim().split(/\s+/)[1] || '';
    return /^\*\/\d+$/.test(hour) ? Number(hour.slice(2)) : hour === '*' ? 1 : 24;
  };
  // 发布记录（accounts.mjs）：各平台视频和粉丝的数、哪几条是同一个视频、日历（日历上的直播问直播部分要）
  const accounts = createAccounts({ db, cacheDir: localDir, ask, agentName: async () => (await agents.current()).name, lives: { list: () => bus.call('live.lives') }, plans: at => bus.call('edit.plans', at), account: me.account, hints: me.matchHints, apis, collectHours });
  // 互动页（engage.mjs）：待处理评论、评论库、粉丝卡
  const engage = createEngage({ db, ask, mainRoot });
  // 收入页（income.mjs）：商单、分成与直播收入台账
  const income = createIncome({ db });
  // 用户挑的卡片和顺序：在对话里跟着对话走（进快照、换设备一致），独立运行、测试、试用版放本机数据目录
  const inChat = path.resolve(localDir) === path.resolve(mainRoot, '.local', 'media') && existsSync(path.join(mainRoot, '.catbox', 'chat.json'));
  process.env.CUPCAT_PACK_DB = db;   // 功能包在自己的进程里读库（pack-shared.mjs），照这里用的这一份
  const cards = createCards({ dir: CARDS_DIR, file: inChat ? path.join(mainRoot, '.catbox', 'cards.json') : path.join(localDir, 'cards.json'), page: 'stats', shared: path.join(import.meta.dirname, 'pack-shared.mjs'), chat: inChat ? mainRoot : '' });
  bus.provide('manage.published', async () => (await accounts.posted()).videos);

  async function handle({ req, res, url, send, body, remote }) {
    if (!remote && req.method === 'GET' && url.pathname === '/api/connections') {
      if (!usesCatboxConnections()) { send(200, { list: [], standalone: true }); return true; }
      try { send(200, await catboxConnections()); } catch (e) { send(503, { error: e.message, list: [] }); }
      return true;
    }
    // 后台的「数据库」：自媒体数据库的表和只读 SQL（只在本机入口给，平板、手机入口不给）
    if (url.pathname === '/api/db/tables' && req.method === 'GET' && !remote) { send(200, await dbTables(db)); return true; }
    if (url.pathname === '/api/db/query' && req.method === 'POST' && !remote) { send(200, await dbQuery(db, (await body()).sql)); return true; }
    if (url.pathname === '/api/accounts/cards') { const r = await cards.handle(req.method, req.method === 'POST' ? await body() : null); send(r.status, r.body); return true; }
    // 功能包自己的接口：各跑各的进程，坏了只坏自己（写的请求进来时已经查过请求标记）
    const pack = PACK_API.exec(url.pathname);
    if (pack) {
      if (!['GET', 'POST'].includes(req.method)) { send(405, { error: '不支持的方法' }); return true; }
      const r = await cards.call(pack[1], { method: req.method, path: pack[2] || '/', query: Object.fromEntries(url.searchParams), body: req.method === 'POST' ? await body() : null });
      send(r.status, r.body);
      return true;
    }
    const card = req.method === 'GET' && CARD_FILE.exec(url.pathname);
    if (card) {
      const at = await cards.asset(card[1], card[2]), file = at && await readFile(at).catch(() => null);
      if (!file) { send(404, { error: '没有这个文件' }); return true; }
      res.writeHead(200, { 'Content-Type': CARD_TYPES[card[3]], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(file);
      return true;
    }
    if (await tools.handle({ req, url, send })) return true;
    if (await skills.handle({ req, url, send })) return true;
    if (await engage.handle({ req, url, send, body })) return true;
    if (await income.handle({ req, res, url, send, body, remote })) return true;
    if (await accounts.handle({ req, res, url, send, body })) return true;
    if (!remote && await drive.handle({ req, res, url, send })) return true;
    // 设置里的备份：谷歌（原片进 Photos 用）连上没有；连接在默认浏览器里打开谷歌授权页
    if (!remote && req.method === 'GET' && url.pathname === '/api/backup') { send(200, { auth: await drive.status(), standalone: !usesCatboxConnections() }); return true; }
    if (!remote && req.method === 'POST' && url.pathname === '/api/backup/connect') {
      const to = await drive.authUrl();
      if (!to) { send(409, { error: '没有谷歌应用凭据' }); return true; }
      execFile('open', [to], () => {});
      send(200, { ok: true });
      return true;
    }
    return false;
  }
  return { handle, start: () => tools.start(), close: () => cards.close() };
}
