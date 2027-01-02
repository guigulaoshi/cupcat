// 自媒体的本机服务：直播间页面把弹幕、礼物和声音送进来，这里汇成信息流、转写主播说的话，再推给直播台和直播画面。
// 主入口只监听 127.0.0.1；另有一个给平板用的局域网入口，要带钥匙，只能看。
// 不自动生成话题，后台不开任何 Agent 会话；话题由主播自己写或从信息流里挑。
// 没有任何东西离开这台机器和这个局域网；例外是主播在 DJ 台上贴的链接（服务去取那张图，见 dj.mjs），和账号汇总里“认同一个视频”时把各平台视频的标题、简介、日期、时长交给自媒体这段对话的 Agent 命令行（见 agents.mjs）。
import http from 'node:http';
import { execFile } from 'node:child_process';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { svcPort, tagResponse } from './lib/portable.mjs';
import path from 'node:path';
import { whisperModel } from './live/local.mjs';
import { createObs } from './live/obs.mjs';
import { createOutputs } from './live/outputs.mjs';
import { createDj, sendFile } from './live/dj.mjs';
import { createMatte } from './live/matte.mjs';
import { createLivePart, registry as liveRegistry, PUPPET } from './live/part.mjs';
import { createEditPart, registry as editRegistry } from './edit/part.mjs';
import { isMobileReq } from './edit/edit-cut.mjs';
import { phoneKey as makePhoneKey, phoneTls } from './edit/phone.mjs';
import { createManagePart, registry as manageRegistry } from './manage/part.mjs';
import { createYoutubeApi } from './common/youtube-api.mjs';
import { createInstagramApi } from './common/instagram-api.mjs';
import { createAgents } from './platform/agent/agents.mjs';
import { createPlatformChats } from './common/platform-chat.mjs';
import { createPlatforms } from './common/platforms.mjs';
import { setPlanDefault } from '../../vibecut/engine/serve.mjs';
import { storeDb } from './common/db.mjs';
import { setting } from './common/settings.mjs';
import { importProfile, loadProfile, normalizeProfile } from './common/profile.mjs';
import { findMainRoot, runtime, secret, secretsFor } from './common/paths.mjs';
import { createBus } from './platform/bus.mjs';
import { createPrefs } from './common/prefs.mjs';
import { createServices } from './platform/services.mjs';
import { remoteRules } from './common/remote.mjs';
import { createDevices } from './platform/devices.mjs';
import { createPlatform } from './platform/server.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const pages = { '/m/edit': 'web/m-edit.html', '/m-edit.js': 'web/m-edit.js', '/m-edit.css': 'web/m-edit.css', '/m-edit.webmanifest': 'web/m-edit.manifest.json', '/icon.svg': 'web/icon.svg', '/loading.css': 'web/loading.css', '/loading.svg': 'web/loading.svg', '/places.js': 'web/places.js', '/': 'web/panel.html', '/panel': 'web/panel.html', '/panel.js': 'web/panel.js', '/panel.css': 'web/panel.css', '/gift.js': 'web/gift.js', '/gift.css': 'web/gift.css', '/wall': 'web/wall.html', '/wall.js': 'web/wall.js', '/wall.css': 'web/wall.css', '/stage-extras.js': 'web/stage-extras.js', '/live': 'web/live.html', '/live.js': 'web/live.js', '/live.css': 'web/live.css', '/studio': 'web/studio.html', '/accounts': 'web/accounts.html', '/engage': 'web/engage.html', '/engage.js': 'web/engage.js', '/engage.css': 'web/engage.css', '/income': 'web/income.html', '/income.js': 'web/income.js', '/income.css': 'web/income.css', '/settings': 'web/settings-page.html', '/settings-page.js': 'web/settings-page.js', '/settings-page.css': 'web/settings-page.css', '/lives': 'web/lives.html', '/calendar.js': 'web/calendar.js', '/calendar.css': 'web/calendar.css', '/lives.js': 'web/lives.js', '/lives.css': 'web/lives.css', '/edit': 'web/edit.html', '/subapps.js': 'web/subapps.js', '/files': 'web/files.html', '/materials': 'web/materials.html', '/materials.js': 'web/materials.js', '/series': 'web/series.html', '/series.js': 'web/series.js', '/md.js': 'web/md.js', '/files.js': 'web/files.js', '/pane.css': 'web/pane.css', '/edit.js': 'web/edit.js', '/edit.css': 'web/edit.css', '/topbar.js': 'web/topbar.js', '/settings.js': 'web/settings.js', '/tone.js': 'web/tone.js', '/keep.js': 'web/keep.js', '/lang.js': 'web/lang.js', '/lang-en.js': 'web/lang-en.js', '/settings.css': 'web/settings.css', '/accounts.js': 'web/accounts.js', '/cards.js': 'web/cards.js', '/accounts.css': 'web/accounts.css', '/studio.js': 'web/studio.js', '/studio.css': 'web/studio.css', '/mic': 'web/mic.html', '/mic.js': 'web/mic.js', '/ink.js': 'web/ink.js', '/crowd.js': 'web/crowd.js', '/segmenter.js': 'extension/segmenter.js' };

// 谁能把这里的页面嵌进框里：自己、本机别的服务、直播台的浏览器扩展
const FRAME = "frame-ancestors 'self' chrome-extension: http://127.0.0.1:* http://localhost:*";

// 公共部分的登记表：Agent、平台、YouTube 接口、顶栏和设置页共用的几样；主播资料、应用设置是公共的
export const registry = {
  name: 'common',
  label: '公共',
  api: ['/api/agents', '/api/agents/preview', '/api/agents/test', '/api/agents/try', '/api/instagram/', '/api/lan', '/api/platforms', '/api/prefs', '/api/services', '/api/youtube/'],
  pages: ['/icon.svg', '/loading.css', '/loading.svg', '/places.js', '/topbar.js', '/tone.js', '/keep.js', '/lang.js', '/lang-en.js', '/platforms.js', '/settings', '/settings-page.js', '/settings-page.css'],
  settings: ['agents', 'profile', 'app', 'lan'],
  state: ['own'],
  tables: ['schema_meta', 'app_state', 'app_logs'],
  timers: [],
};
// 四个部分的登记表（顺序就是收到请求时问的顺序）
export const registries = [liveRegistry, editRegistry, registry, manageRegistry];

// 版面数据在 layouts.mjs；测试从这里拿
export { EDGE_STYLES, TV_ASPECT, TV_SCREEN, TV_LAYOUT, tvRects, THEME_LAYOUT } from './live/layouts.mjs';

// 录音室端口超出范围时剪辑页照常开，录音标签自己会说明
const recorderPort = () => { try { return svcPort(64979); } catch { return 0; } };

export async function createApp({ matcher = null, accountsDb = storeDb(), dataFile = process.env.CUPCAT_DATA_FILE || path.join(runtime, 'studio-session.json'), transcriber, statusImpl, tabletKey, phoneKey = '', phoneCert = null, editRoot, puppetDir = path.join(root, 'assets', 'puppet'), logoDir = path.join(root, 'assets', 'logos'), roomPhoto = path.join(root, 'assets', 'backdrops', 'blank-board.png'), sceneDir = path.join(root, 'assets', 'scenes'), matte, obs, showObs, outputs, dj, restartObs, profile, profileStore, background = process.env.CUPCAT_BACKGROUND !== 'off' } = {}) {
  // background：要不要一建好就在后台数文件占用、认 Claude 会话在做哪个视频。这两样读的是这台电脑上真的目录，测试里关掉（test/isolate.mjs）。
  // 主播资料（profile.mjs、config/profile.json，启动时读好传进来）：默认名牌、标题、报名、数字雨的汉字、直播间地址；不传就是通用的默认值（测试用）
  const me = normalizeProfile(profile);
  // 运行目录里的本机文件（会话、设置、缓存）都放在会话文件旁边
  const localDir = path.dirname(dataFile);
  // Agent（agents.mjs）：认同一个视频、给评论打分都交给它；matcher 是测试用的假 Agent
  // 用相关对话的 Agent：dir 这段的，没有就用自媒体那段的；没开平台时用装了的那家
  const chats = createPlatformChats();
  const agents = createAgents({ store: setting('agents', { db: accountsDb }), workDir: runtime, related: dir => chats.agentFor(dir, editRoot || findMainRoot()) }), agentAsk = matcher || agents.ask;
  // 部分之间说话经过这里（platform/bus.mjs）：直播、剪辑、管理互相不直接调
  const bus = createBus();
  // 设置里的「平台」：开着哪几个存在主播资料里（platforms.mjs）；测试传自己的 profileStore，不碰真的资料
  // 有官方接口的平台：下面建好 YouTube 的接口再放进来（平台设置里的 api 列表要用）
  const apis = {};
  // 设置清单（各部分登记表的 prefs）：设置页画各 Tab 自己的那几段
  const prefs = createPrefs({ registries, store: part => setting(part, { db: accountsDb }) });
  // 还没排过的视频默认发到开着「发布」的平台
  const planOn = s => setPlanDefault(s.publish);
  const platforms = createPlatforms({ store: profileStore || setting('profile', { db: accountsDb }), apis, changed: planOn });
  await platforms.state().then(planOn, () => {});
  // YouTube、Drive 走官方接口：凭据和钥匙放仓库主目录的 .local（在工作树里跑也一样，工作树清掉了不用重新授权）
  // 测试里换了 dataFile 的，凭据和钥匙也放那个临时目录（不碰真的钥匙、不去问谷歌）
  const youtubeDir = process.env.CUPCAT_YOUTUBE_DIR || (path.resolve(dataFile) === path.resolve(runtime, 'studio-session.json') ? secretsFor('youtube-client.json', 'youtube-token.json', 'drive-token.json', 'instagram-token.json') : localDir);
  const port = Number(process.env.CUPCAT_PORT || svcPort(4319));
  // 发布记录（accounts.mjs）：各平台视频和粉丝的数、哪几条是同一个视频、日历
  const youtube = createYoutubeApi({ dir: youtubeDir, redirect: `http://127.0.0.1:${port}/api/youtube/callback` });
  apis.youtube = youtube;
  const instagram = createInstagramApi({ dir: youtubeDir });
  apis.instagram = instagram;
  // 剪辑部分（edit/part.mjs）：剪辑页、手机剪辑
  const editPart = createEditPart({ db: accountsDb, localDir, agents, sendFile, bus, phoneKey, phoneCert, mainRoot: editRoot });
  const phone = editPart.phone;
  // 管理部分（manage/part.mjs）：发布记录、日历、设置里的数据库和文件、数据库备份
  const managePart = createManagePart({ db: accountsDb, localDir, ask: agentAsk, agents, bus, me, youtube, apis, youtubeDir, port, mainRoot: editPart.mainRoot, skill: root, liveModel: whisperModel });
  // 平板入口的钥匙：地址里带一次，之后记在平板浏览器的 Cookie 里。
  const keyOk = value => !!tabletKey && typeof value === 'string' && value.length === tabletKey.length && timingSafeEqual(Buffer.from(value), Buffer.from(tabletKey));
  const tabletLinks = () => {
    if (!tabletKey || !site?.listening) return [];
    const port = site.address().port, ips = Object.values(networkInterfaces()).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
    return [...new Set([...ips, `${hostname().replace(/\.local$/, '')}.local`])].map(host => `https://${host}:${port}/t/${tabletKey}`);
  };
  // 局域网入口（https 4322）默认关着：只在要用手机剪辑、平板、配对设备时打开（设置「通用」里的开关、应用菜单「手机剪辑地址…」、配对都会打开它），
  // 开关存在 settings/lan；在 CatBox 里手机走主服务的 /svc/ 反代进来，用不着它。单独跑 CupCat 时 CUPCAT_LAN=1 启动就开
  const lanStore = setting('lan', { db: accountsDb });
  const lan = {
    up: () => !!site?.listening,
    saved: async () => !!(await lanStore.read({}))?.on,
    async open() {
      if (!site || site.listening) return !!site;
      await new Promise((resolve, reject) => { const fail = e => reject(e); site.once('error', fail); site.listen(phone?.sitePort ?? svcPort(4322), '0.0.0.0', () => { site.off('error', fail); resolve(); }); });
      return true;
    },
    async shut() { if (!site?.listening) return; site.closeAllConnections?.(); await new Promise(resolve => site.close(() => resolve())); },
    async set(on) { await lanStore.write({ on: !!on }); if (on) await lan.open(); else await lan.shut(); return lan.up(); },
  };
  // GET /api/lan：{ on: 开关, up: 真在听, can: 有没有这个入口 }；POST /api/lan { on }：开或关（只在本机）
  const lanApi = async ({ req, url, send, body, remote }) => {
    if (url.pathname !== '/api/lan') return false;
    if (remote) { send(403, { error: '只在本机管' }); return true; }
    if (req.method === 'POST') { const j = await body(); try { await lan.set(!!j.on); } catch (e) { console.error(`局域网入口没开起来：${e.message}`); send(500, { error: '局域网入口没开起来' }); return true; } }
    send(200, { on: await lan.saved(), up: lan.up(), can: !!site });
    return true;
  };
  // 直播部分（live/part.mjs）：直播台、直播画面、直播记录
  const live = await createLivePart({ accountsDb, me, dataFile, localDir, agentAsk, transcriber, statusImpl, obs, showObs, restartObs, outputs, dj, matte, puppetDir, logoDir, roomPhoto, sceneDir, mainRoot: editPart.mainRoot, skill: root, bus, tabletLinks });
  // 服务状态（设置里的「服务」）：这个服务自己，和旁边单独跑的终端服务、OBS
  const services = createServices({ dir: root, port: () => server.address()?.port || null, checks: [
    { name: '终端服务', port: Number(process.env.CUPCAT_TERM_PORT || svcPort(4359)) },
    { name: 'OBS', up: () => live.obs?.status?.()?.connected, optional: true },
  ] });
  if (background) { managePart.start(); editPart.start(); }

  const devices = createDevices({ file: path.join(path.dirname(dataFile), 'devices.json') });
  const remoteOk = remoteRules({ tablet: { get: [PUPPET] } });
  // 外面来的、没配过对的人：手机剪辑的钥匙（进门地址、带钥匙要手机能用的地址），再是平板的钥匙（面板页面、状态推送；控制一律不给）
  const phoneGate = async ({ req, res, url, send }) => {
    const g = phone?.gate(req, res, url);
    if (g === 'done') return 'done';
    if (g !== 'ok') return '';
    if (req.method === 'GET' && url.pathname === '/api/phone/term') { send(200, { path: '/term/' }); return 'done'; }
    if (url.pathname.startsWith('/term/')) { await phone.term(req, res, url); return 'done'; }
    return 'pass';
  };
  const tabletGate = async ({ req, res, url, send }) => {
    const entry = /^\/t\/([\w-]{1,64})$/.exec(url.pathname);
    if (req.method === 'GET' && entry) {
      if (!keyOk(entry[1])) { send(403, { error: '地址不对，请用电脑上给的完整地址打开' }); return 'done'; }
      res.writeHead(302, { Location: '/', 'Set-Cookie': `cupcat_key=${entry[1]}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
      res.end();
      return 'done';
    }
    if (!keyOk(/(?:^|;\s*)(?:cupcat|hive)_key=([\w-]+)/.exec(req.headers.cookie || '')?.[1])) return '';
    // 能调哪些在公共部分的清单里（common/remote.mjs 的 tablet），直播的人偶图按名字认
    if (!remoteOk('tablet', req.method, url.pathname)) { send(404, { error: '页面不存在' }); return 'done'; }
    return 'pass';
  };
  // 各 App 和公共的几样，按这个顺序问；整个 ctx 都交过去（remote、fromSite 是谁从哪进来的，各家照它拦）
  const more = { siteUp: () => !!site?.listening };
  // 现拼的脚本：X-Catbox-Live 让手机上的离线缓存每次都来问，不当成「代码没变就不变」
  const raw = res => (status, type, text) => { res.writeHead(status, { 'Content-Type': type, 'X-Catbox-Live': '1', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(text); };
  const apps = [
    ctx => live.handle({ ...ctx, ...more }),
    ctx => editPart.handle({ ...ctx, ...more }),
    // 公共的：设置里的 Agent、平台，YouTube 授权
    ctx => agents.handle(ctx),
    ctx => platforms.handle({ ...ctx, raw: raw(ctx.res) }),
    ctx => youtube.handle(ctx),
    ctx => instagram.handle(ctx),
    ctx => prefs.handle(ctx),
    ctx => services.handle(ctx),
    ctx => lanApi(ctx),
    ctx => managePart.handle({ ...ctx, ...more }),
  ];
  // 只在电脑上能打开：告诉主播平板该输什么地址
  const tabletPage = ({ res, url }) => {
    if (url.pathname !== '/tablet') return false;
    const links = tabletLinks(), esc = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; " + FRAME });
    return res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>哈基杯 · 平板</title><script src="/tone.js"></script><link rel="stylesheet" href="/panel.css"></head><body><header><b>哈基杯</b></header><main class="help">${links.length
      ? `<p>平板和这台电脑连同一个 Wi-Fi，在平板的浏览器里打开下面的地址（任选一个，打不开换另一个）：</p>${links.map(link => `<p class="link">${esc(link)}</p>`).join('')}<p>打开以后是同一个面板，显示屏幕上现在的话题，可以开「镜像」。地址里最后那一串是钥匙，别发给别人。</p>`
      : '<p>平板入口没有打开。</p>'}</main></body></html>`);
  };
  // 手机端「自媒体」主项目只看数据、不含直播功能：手机直访 /live 或 /studio 时自动跳到 /accounts
  const mobileRedirect = ({ req, res, url }) => {
    if (req.method === 'GET' && (url.pathname === '/live' || url.pathname === '/studio') && isMobileReq(req, url)) {
      res.writeHead(302, { Location: '/accounts', 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    return false;
  };
  // 两个入口（platform/server.mjs）：本机 4319（http，只听 127.0.0.1，不要钥匙）；外面 4322（https，自签名证书见 phone.mjs，默认关着，见上面 lan）：配过对的设备，平板、手机剪辑、手机上的终端都从这里进
  // 顶栏脚本要认得嵌它的是哪一套猫窝：端口照起服务时继承的 CATBOX_PORT、CATBOX_SITE_PORT 写在脚本前面
  const topbar = async ({ res, url }) => {
    if (url.pathname !== '/topbar.js' && url.pathname !== '/edit.js') return false;
    // 剪辑页另要认录音室在哪个端口（模板服务整体平移过的一套不是默认的）
    const head = url.pathname === '/topbar.js'
      ? `window.__catboxPorts = ${JSON.stringify([Number(process.env.CATBOX_PORT) || 4500, Number(process.env.CATBOX_SITE_PORT) || 4502])};`
      : `window.__recorderPort = ${recorderPort()};`;
    const js = `${head}\n${await readFile(path.join(root, pages[url.pathname]), 'utf8')}`;
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(js);
    return true;
  };
  const { server, site } = createPlatform({
    registries, devices, term: editPart.term, gates: [phoneGate, tabletGate], apps, files: [mobileRedirect, tabletPage, topbar, ctx => live.files({ ...ctx, ...more })], pages, root,
    landing: ua => (/iPhone|Android.*Mobile/.test(ua) ? '/m/edit' : '/edit'), tls: phone ? phoneCert : null, sitePort: phone?.sitePort, lanOpen: () => lan.set(true),
    pageHeaders: p => { const url = { pathname: p }; return { 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:${url.pathname === '/m/edit' ? ' blob:; media-src \'self\' blob:' : url.pathname === '/files' ? '; media-src \'self\'' : ''}; connect-src 'self'; frame-src ${url.pathname === '/edit' ? "'self' http://127.0.0.1:* http://localhost:*" : url.pathname === '/m/edit' ? "'self'" : "'self' https://www.youtube-nocookie.com"}; object-src 'none'; ${FRAME}` }; },
  });
  for (const s of [server, site]) s?.prependListener('request', (_req, res) => { tagResponse(res); if (process.env.CATBOX_CODE) res.setHeader('Content-Security-Policy', FRAME); });   // 在 CatBox 里跑：没写自己那份的回应也不许别的网站嵌
  return { server, site, lan, tabletLinks, phone, obs: live.obs, outputs: live.outputs, state: live.state, snapshot: live.snapshot,
    close: async () => { await live.close(); managePart.close(); await editPart.close(); if (site?.listening) await new Promise(resolve => site.close(resolve)); await new Promise(resolve => server.close(resolve)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // 平板入口的钥匙只生成一次，存在本机，平板上存的地址以后一直能用。CUPCAT_TABLET=0 关掉这个入口。
  let tabletKey = '';
  if (process.env.CUPCAT_TABLET !== '0') {
    const keyFile = secret('tablet-key');
    try { tabletKey = (await readFile(keyFile, 'utf8')).trim(); } catch { /* 第一次用，下面生成 */ }
    if (!/^[\w-]{8,64}$/.test(tabletKey)) {
      const letters = 'abcdefghjkmnpqrstuvwxyz23456789';   // 去掉了容易看错的 i l o 0 1
      tabletKey = Array.from({ length: 10 }, () => letters[randomInt(letters.length)]).join('');
      await mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 }); await writeFile(keyFile, `${tabletKey}\n`, { mode: 0o600 });
    }
  }
  // 直播台遥控本机的 OBS；不想接：CUPCAT_OBS=0。
  const obs = process.env.CUPCAT_OBS === '0' ? undefined : options => createObs({ prefsStore: setting('cameras'), ...options });   // 摄像头设置（存在自媒体数据库）：每个摄像头转多少度
  const showObs = () => new Promise((resolve, reject) => execFile('open', ['-a', 'OBS'], error => error ? reject(new Error('没有找到 OBS')) : resolve()));
  // 重开 OBS：让它正常退出（不是强杀），等它真的退了（最多二十秒）再打开。
  const restartObs = async () => {
    const running = () => new Promise(resolve => execFile('pgrep', ['-x', 'OBS'], error => resolve(!error)));
    await new Promise(resolve => execFile('osascript', ['-e', 'tell application id "com.obsproject.obs-studio" to quit'], () => resolve()));
    for (let i = 0; i < 40 && await running(); i++) await new Promise(r => setTimeout(r, 500));
    if (await running()) throw new Error('OBS 没退出来，到 OBS 里自己退一下再打开');
    await showObs();
  };
  // 直播台上贴推流码、往各平台推流；要先接着 OBS。不想要：CUPCAT_PUSH=0。
  const outputs = obs && process.env.CUPCAT_PUSH !== '0' ? options => createOutputs({ dir: secret('push'), servers: setting('push'), ...options }) : undefined;
  // DJ 台（贴图片到人前面）；不想要：CUPCAT_DJ=0。
  const dj = process.env.CUPCAT_DJ === '0' ? undefined : options => createDj({ dir: path.join(runtime, 'dj'), ...options });
  // RVM 抠像器（见 matte.mjs）：Python 环境和模型在本机运行目录 matting/，脚本是 matte/matte.py。不想要：CUPCAT_MATTE=0。
  const matte = obs && process.env.CUPCAT_MATTE !== '0' ? options => createMatte({ dir: path.join(runtime, 'matting'), script: path.join(root, 'matte', 'matte.py'), ...options }) : undefined;
  await importProfile().catch(e => console.error('主播资料没导进数据库：', e.message));
  const profile = loadProfile();
  // 手机剪辑的钥匙：生成一次存在本机（phone.mjs）；跟着平板入口一起开关
  const phoneKey = tabletKey ? await makePhoneKey(secretsFor('phone-key')) : '';
  const phoneCert = phoneKey ? await phoneTls(secretsFor('phone-tls.key', 'phone-tls.crt')).catch(error => { console.error(`手机剪辑的证书没生成：${error.message}`); return null; }) : null;
  const app = await createApp({ tabletKey, phoneKey, phoneCert, obs, showObs, outputs, dj, restartObs, matte, profile });
  // 黑客帝国乱码边缘的字表，和背景数字雨用同一套字：用系统自带的 swift 跑 mac/Glyphs.swift，画到本机运行目录 glyphs/（不进 Git）；
  // 脚本改过、或主播资料里的汉字（glyphs）换了才重画。画好交给 OBS 那边（obs.mjs 的 glyphs），乱码边缘就从这张图里取字。
  void (async () => {
    const script = path.join(root, 'mac', 'Glyphs.swift'), out = path.join(runtime, 'glyphs', 'matrix-glyphs.png'), meta = out.replace(/\.png$/, '.json');
    try {
      const drawn = await readFile(meta, 'utf8').then(JSON.parse).catch(() => null);
      const fresh = drawn?.glyphs === profile.glyphs && await stat(out).then(o => stat(script).then(sc => o.mtimeMs > sc.mtimeMs)).catch(() => false);
      if (!fresh) {
        await mkdir(path.dirname(out), { recursive: true });
        const said = await new Promise((resolve, reject) => execFile('swift', [script, out, profile.glyphs], { timeout: 120000 }, (e, so) => e ? reject(e) : resolve(so)));
        await writeFile(meta, JSON.stringify({ ...JSON.parse(said.trim().split('\n').at(-1)), glyphs: profile.glyphs }));
      }
      const { glyphs, ...grid } = JSON.parse(await readFile(meta, 'utf8'));
      await app.obs?.glyphs?.({ path: out, ...grid });
    } catch (e) { console.error('乱码边缘的字表没画成，边缘先用点阵数字：', e.message); }
  })();
  const port = Number(process.env.CUPCAT_PORT || svcPort(4319));
  app.server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被使用，请检查是否已有自媒体在运行，不要重启其他服务` : error.message); process.exit(1); });
  app.server.listen(port, '127.0.0.1', () => {
    console.log(`自媒体：http://127.0.0.1:${port}`);
    // 端口丢了（被别的实例顶掉、被关掉）就整个退出：没有端口的服务心跳还在跑，会拿空数据盖掉直播记录
    setInterval(() => { if (!app.server.listening) { console.error(`端口 ${port} 不在本服务手里了，退出`); process.exit(1); } }, 5000).unref();
  });
  if (tabletKey) {
    // 局域网入口的地址里带着钥匙，不打进日志（日志进数据库、跟着备份走）：地址在应用菜单里看
    app.site?.on('error', error => console.error(`局域网入口没开起来：${error.message}`));
    // 默认关着：开关开着（设置里打开过）或 CUPCAT_LAN=1 才开
    if (process.env.CUPCAT_LAN === '1' || await app.lan.saved()) await app.lan.open().then(() => console.log('局域网入口开了'), e => console.error(`局域网入口没开起来：${e.message}`));
  }
  // 收到结束信号：正常收尾；手机、平板、直播画面这些长连接不断的话 close 会一直等，五秒还没收完就直接退出（旧服务不退的话，新页面取不到新文件）
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { setTimeout(() => process.exit(0), 5000).unref(); void app.close().then(() => process.exit(0)); });
}
