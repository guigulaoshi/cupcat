// 剪辑页左栏的那张清单，和每一条对应的目录、对话、小图、审片页。终端服务（term/term-server.mjs）来这里问“这一条在哪个目录、开起来打什么命令”。
// 清单列什么：构思阶段在别的 Agent 里做，开始剪了才上这张清单，所以只列正在剪的和已经发布的；
// 已经发布的列全部历史，但不一次都读进来，滑到底再读下一页。
// - 本地项目（编号 p:相对于 videos/ 的路径）：有音视频素材、从 CatBox 新建或在剪辑页新开的项目。
// - 已经发布的（编号 v:…）：发布记录那一页用的同一份数据（accounts.mjs 的 calendar，一个视频一条，各平台合在一起，定时的也在）。
//   发布完本地删掉了也在这里，只剩这条索引。标题对得上一个正在剪的项目的，并到那个项目上，不重复列。
// 先是正在剪的（最近动过的在上），再是已经发布的（新的在上），一页一页给。
// 每一条接哪段对话：在 Claude 应用的会话里找做这个视频的那一段（会话清单在 ~/Library/Application Support/Claude/claude-code-sessions/，只读；
// 不是公开接口，应用升级后字段可能变），找到就在终端里接着它聊；找不到，正在剪的就在项目目录里用设置里选的 Agent 开。
import { ingest, readState, readVideoRecords, stateRecord } from '../common/db.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, link, mkdir, readdir, readFile, realpath, rename, stat, symlink, unlink } from 'node:fs/promises';
import { constants, createWriteStream, realpathSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { sized } from './same.mjs';
import { IS_WIN, strayNetPath } from '../lib/portable.mjs';
import { lookKey, makeThumb } from './edit-files.mjs';
import { readJson, writeJson } from '../platform/agent/jsonfile.mjs';
import { setting, memorySetting } from '../common/settings.mjs';
import { sizeOf } from '../common/disk.mjs';
import { findMainRoot, idOk, nameOk, nestedVideoDirs, projectKeyFromDir, projectKeyOk, shortName } from '../common/paths.mjs';
import { planTimes } from '../../../vibecut/engine/serve.mjs';
import { publicationIndex, publicationManifest, publicationState } from '../common/video-publication.mjs';
import { LOADING_CSS, loading, toneBg } from '../common/loading.mjs';
import { handoffPrompt } from '../platform/agent/handoff.mjs';


export { findMainRoot, idOk, nameOk } from '../common/paths.mjs';

// 两个名字里最长的那段相同的字有多长（“示例短片动画制作”对“示例短片”是 4）
export function sameRun(a, b) {
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let k = 0; while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++; if (k > best) best = k; }
  return best;
}
// 一个名字对上名单里的哪一个：相同的那段要够长才算（至少两个字、至少占这个名字的四成、至少占对上那个的一半），
// 免得“示例的事”靠“示例”两个字认成“示例短片”
export function matchProject(title, names) {
  const t = String(title || '').trim();
  let best = Math.max(2, Math.ceil(t.length * 0.4)) - 1, hit = '';
  for (const n of names) { const k = sameRun(t, n); if (k > best && k >= Math.ceil(n.length * 0.5)) { best = k; hit = n; } }
  return hit;
}

const IMAGE = /\.(jpe?g|png|webp)$/i, VIDEO = /\.(mp4|mov|m4v)$/i, MEDIA = /\.(mp4|mov|m4v|wav|m4a|mp3|aac|webm)$/i;
const mtime = async p => { try { return (await stat(p)).mtimeMs; } catch { return 0; } };
const names = async dir => { try { return (await readdir(dir)).filter(n => !n.startsWith('.')).sort(); } catch { return []; } };
// 这个目录里有没有音视频素材（原片、待审、成片三个目录里看，连同它们下一层的子文件夹，如 sources/示例/）：有才算开剪了
async function hasMedia(dir) {
  for (const sub of ['sources', 'drafts', 'final']) {
    const top = path.join(dir, sub), list = await names(top);
    if (list.some(n => MEDIA.test(n))) return true;
    for (const n of list) if (!MEDIA.test(n) && (await names(path.join(top, n))).some(m => MEDIA.test(m))) return true;
  }
  return false;
}
// 小图用哪张（多数在做的项目还没有封面，不能只认封面）。依次找：
// 成片、待审目录（和它们下面的「封面」）里的封面（竖版的先）→ 成片、待审目录里最新的那条视频（取一帧）→ 剪辑后台给原片做的缩略图（sources/*.thumb.jpg，取最大的那条原片的）→ 原片目录里随便一张图。
async function pickThumb(dir) {
  for (const sub of ['final', 'final/封面', 'drafts', 'drafts/封面']) {
    const list = (await names(path.join(dir, sub))).filter(n => IMAGE.test(n));
    const hit = list.find(n => /竖|3[x比:：]4/.test(n)) || list.find(n => /封面|cover/i.test(n)) || list[0];
    if (hit) return path.join(dir, sub, hit);
  }
  for (const sub of ['final', 'drafts']) {
    const list = (await names(path.join(dir, sub))).filter(n => VIDEO.test(n)).map(n => path.join(dir, sub, n));
    const newest = (await Promise.all(list.map(async f => [await mtime(f), f]))).sort((a, b) => b[0] - a[0])[0];
    if (newest) return newest[1];
  }
  const sources = await names(path.join(dir, 'sources'));
  const thumbs = sources.filter(n => /\.thumb\.jpg$/i.test(n));
  if (thumbs.length) {
    const sized = await Promise.all(thumbs.map(async t => { const stem = t.replace(/\.thumb\.jpg$/i, ''), video = sources.find(n => n.startsWith(`${stem}.`) && VIDEO.test(n)); let size = 0; try { if (video) size = (await stat(path.join(dir, 'sources', video))).size; } catch { size = 0; } return [size, t]; }));
    return path.join(dir, 'sources', sized.sort((a, b) => b[0] - a[0])[0][1]);
  }
  const image = sources.find(n => IMAGE.test(n));
  return image ? path.join(dir, 'sources', image) : '';
}

// Claude 应用正在跑的会话不替人接：应用里这么久以内还有动静的，终端只开在那个目录里、不自动打命令（同一段对话不能两边同时聊）。
// 只看应用记的时间，不看对话记录文件的改动时间——自己在终端里聊也会改那个文件，那样关了再开就接不上了。
const BUSY_MS = 120000;
// 一页给多少条；一次最多要多少条
export const PAGE = 30, PAGE_MAX = 200;
// 手机上传一个文件最大多少（录屏、原片都可能很大）
const UPLOAD_MAX = 8 * 1024 ** 3;
// 半截文件的名字；断电、服务被重启留下的，过了这么久没动过就清掉
const PART = '.上传中-', PART_OLD = 600000;
const stamp = () => new Date().toLocaleString('sv-SE', { hour12: false }).replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6}).*/, '$1-$2');
// 原子占一个目录里没有重名的文件名并把 src 移进去：重名就在扩展名前面加 -2、-3……
async function moveFree(src, dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const file = path.join(dir, i === 1 ? name : `${base}-${i}${ext}`);
    try {
      try { await link(src, file); }
      catch (e) {
        if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(e.code)) throw e;
        await copyFile(src, file, constants.COPYFILE_EXCL);
      }
      await unlink(src).catch(() => {});
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

export function createEditProjects({ mainRoot = findMainRoot(), cacheDir, termFile, ownFile, db = null, fetchImpl = fetch, sendFile, ffmpeg = 'ffmpeg',
  catboxUrl = process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`,
  desktopDir = process.env.CUPCAT_DESKTOP_DIR || path.join(homedir(), 'Library/Application Support/Claude/claude-code-sessions'),
  transcriptRoot = path.join((process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')), 'projects'), trashDir = path.join(homedir(), '.Trash'), agentShell = async () => ({ start: '', resume: '' }), published = async () => [], now = () => Date.now(), contexts = null, uploadIdle = 120000 } = {}) {
  const videos = path.join(mainRoot, 'videos');
  const uploads = new Map();   // 手机给每次上传编的号 → { stop } 正在传；{ file } 刚传完（十分钟内还能说不要）
  const isDir = d => stat(d).then(i => i.isDirectory(), () => false);
  // 项目目录：第一层的就是 videos/<名字>，下级视频对话记着相对 videos/ 的路径（rel）
  const homeOf = x => path.join(videos, x.rel || x.project);
  const videoNames = async () => { try { return (await readdir(videos, { withFileTypes: true })).filter(e => e.isDirectory() && nameOk(e.name)).map(e => e.name); } catch { return []; } };

  // 在这里新开的项目（名字、时间）：原本在数据库 app_state（edit/own），没给库时用 ownFile
  async function readOwn() {
    if (db) { const v = readState({ db, namespace: 'edit', key: 'own', fallback: null }); if (v) return v; }
    return ownFile ? ((await readJson(ownFile, { own: [] }))?.own || []) : [];
  }
  async function saveOwn(list) {
    if (db) await ingest([stateRecord('edit', 'own', list)], { db });
    else if (ownFile) await writeJson(ownFile, { own: list });
  }

  let ownQueue = Promise.resolve();
  const changeOwn = change => (ownQueue = ownQueue.catch(() => {}).then(async () => { const list = await readOwn(), next = change(list); if (next !== list) await saveOwn(next); }));

  // —— 清单 ——
  // 正在剪的：videos/ 下有音视频素材的目录、CatBox 新建的项目（带 .catbox/ 和 project/），加上在这里新开的（刚建、还没素材的也算）
  async function editing() {
    const own = new Map((await readOwn()).map(o => [o.name, o.at || 0]));
    const out = [];
    for (const name of await videoNames()) {
      const dir = path.join(videos, name);
      const chat = (await isDir(path.join(dir, '.catbox'))) ? await readJson(path.join(dir, '.catbox', 'chat.json'), {}).catch(() => ({})) : {};
      // 视频合集容器本身不是单条待剪视频，下面挂的分集由 nestedVideoDirs 扫进来
      if (chat?.template === 'series') continue;
      const fromBox = (await isDir(path.join(dir, '.catbox'))) && (await isDir(path.join(dir, 'project')));
      if (!own.has(name) && !fromBox && !(await hasMedia(dir))) continue;
      const chatName = String(chat?.name || '').trim();
      const at = Math.max(own.get(name) || 0, ...await Promise.all([dir, ...['sources', 'drafts', 'project', 'final'].map(s => path.join(dir, s))].map(mtime)));
      out.push({ id: `p:${name}`, title: name, project: name, ...(chatName && chatName !== name ? { chatName } : {}), chatId: String(chat?.id || ''), at: Math.round(at), local: true });
    }
    // 下级视频按完整项目路径区分，同名作品各自保留。
    for (const n of await nestedVideoDirs(videos)) {
      const at = Math.max(...await Promise.all([n.dir, ...['sources', 'drafts', 'project', 'final'].map(s => path.join(n.dir, s))].map(mtime)));
      const key = projectKeyFromDir(videos, n.dir);
      out.push({ id: `p:${key}`, title: n.name, project: n.name, rel: n.rel, ...(n.chatName && n.chatName !== n.name ? { chatName: n.chatName } : {}), chatId: n.chatId, at: Math.round(at), local: true });
    }
    return out.sort((a, b) => b.at - a.at);
  }
  const records = () => (db ? readVideoRecords({ db, kind: 'publish' }) : []);
  const withManifests = items => Promise.all(items.map(async x => ({
    ...x, key: x.id.slice(2), name: x.project, manifest: await publicationManifest(homeOf(x)),
  })));
  async function plans(at = now()) {
    const projects = await withManifests(await editing());
    const { rows } = publicationIndex(projects, records());
    const out = [];
    for (const x of projects) {
      const due = [...planTimes(x.manifest.plan)].filter(([, when]) => when >= at - 3600e3);
      if (!due.length) continue;
      const state = publicationState(rows.get(x.key), x.manifest, at);
      // 各平台分开定了的，一天一条：哪天有平台要发，哪天就看得到
      const days = new Map();
      for (const [p, when] of due) if (!state.settled.has(p)) { const day = new Date(when).toDateString(); days.set(day, [...(days.get(day) || []), [p, when]]); }
      for (const list of days.values()) {
        const first = Math.min(...list.map(([, when]) => when));
        out.push({ id: x.id, project: x.key, at: first, title: state.titles[0] || x.project, platforms: list.map(([p]) => p), ...(list.some(([, when]) => when !== first) ? { times: Object.fromEntries(list) } : {}) });
      }
    }
    return out;
  }
  // 整张清单（半分钟里不重算）：正在剪的在前，已经发布的在后。
  // 本地还留着的项目：发布记录里该发的平台都公开了就算已经发布（本地目录照旧能打开），不然算正在做；本地内容按规矩删掉以后，它只剩发布数据里那一条。
  // 发布数据里和本地项目对得上的那一条（按项目名、或者发布记录里写的标题对）不再单列。
  let whole = { at: 0, list: [] }, wholeGen = 0;
  const invalidateWhole = () => { wholeGen++; whole = { at: 0, list: [] }; };
  async function all() {
    const clock = now();
    const dbStamp = db ? (await Promise.all([mtime(db), mtime(db + '-wal')])).join(':') : '';
    if (clock < whole.until && whole.dbStamp === dbStamp && whole.list.length) return whole.list;
    const gen = wholeGen;
    const local = await withManifests(await editing());
    const { rows, unmatched } = publicationIndex(local, records());
    for (const x of local) x.state = publicationState(rows.get(x.key), x.manifest, clock);
    // 只有发布记录的定时稿留在剪辑清单里，CatBox 对话树只挂实际目录。
    for (const [key, entries] of unmatched) {
      if (!projectKeyOk(key) || local.some(x => x.key === key || x.project === key)) continue;
      const state = publicationState(entries, {}, clock);
      if (state.status === 'scheduled') local.push({
        id: `v:${createHash('sha1').update(`record\n${key}`).digest('hex').slice(0, 12)}`,
        title: path.posix.basename(key), project: key, key, at: state.when, local: false, state,
      });
    }
    let pub = []; try { pub = await published(); } catch { pub = []; }
    const done = [];
    for (const v of [...pub].sort((a, b) => b.at - a.at)) {
      const title = String(v.title || '').trim();
      if (!title) continue;
      const exact = local.filter(x => x.state.titles.includes(title));
      if (exact.length === 1 || (!exact.length && local.some(x => matchProject(title, [x.project])))) continue;
      const ahead = !!v.scheduled || v.at > clock;
      done.push({ id: `v:${createHash('sha1').update(`${v.at}\n${title}`).digest('hex').slice(0, 12)}`, title: title.slice(0, 80), project: '', at: Math.round(v.at), cover: /^https:\/\//.test(v.cover || '') ? v.cover : '', local: false, pub: !ahead, ...(ahead ? { scheduled: true, when: v.at } : {}) });
    }
    const items = local.map(({ manifest, state, key, name, chatId, ...x }) => ({
      ...x, pub: state.status === 'published', scheduled: state.status === 'scheduled', publishing: state.status === 'publishing',
      ...(state.status === 'published' && state.when ? { at: state.when } : {}),
      ...(state.status === 'scheduled' ? { when: state.when } : {}),
    }));
    const allItems = [...items, ...done];
    const ahead = allItems.filter(x => x.scheduled).sort((a, b) => (a.when || Infinity) - (b.when || Infinity));
    const out = [...allItems.filter(x => !x.scheduled && !x.pub), ...ahead, ...allItems.filter(x => x.pub).sort((a, b) => b.at - a.at)];
    const nextDue = ahead.map(x => x.when).filter(when => when > clock);
    if (gen === wholeGen) {
      whole = { until: Math.min(clock + 30000, ...nextDue), dbStamp, list: out };
      const iso = t => (t ? new Date(t).toISOString() : null);
      const summaries = local.map(x => {
        const { status, when, titles } = x.state;
        return { name: x.key, title: titles[0] || null, status: status === 'draft' ? 'editing' : status, local: !!x.local,
          scheduled_at: status === 'scheduled' ? iso(when) : null, created_at: (rows.get(x.key) || unmatched.get(x.key))?.[0]?.recorded_at || null };
      });
      syncProjects(summaries);
    }
    return out;
  }
  // 只写有变化的行；直接同步排入 db.mjs 按库串行写队列，不经过额外微任务延迟；写不进去下次再写
  const synced = new Map();
  function syncProjects(rows) {
    if (!db) return;
    const changed = rows.filter(r => synced.get(r.name) !== JSON.stringify(r));
    if (!changed.length) return;
    const snap = changed.map(r => [r.name, JSON.stringify(r)]);
    void ingest(changed.map(r => ({ record_type: 'project', ...r })), { db })
      .then(() => { for (const [k, v] of snap) synced.set(k, v); })
      .catch(() => { /* 下次再写 */ });
  }
  // 左栏的一页：从第 offset 条起给 limit 条，next 是下一页从哪儿起，没有了是 null。有没有本地小图只给这一页的看。
  async function page(offset = 0, limit = PAGE) {
    const list = await all();
    const from = Math.max(0, Math.floor(Number(offset) || 0)), want = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(limit) || PAGE)));
    const out = [];
    const back = await revived(), mine = await ownNames(), main = (await agentShell()).id || 'claude';
    // 「复活」只对 Claude 有意义（找的是 Claude 的对话记录）；这一段用的是别的 Agent，直接开
    for (const s of list.slice(from, from + want)) out.push({ ...s, thumb: !!(s.local && await pickThumb(homeOf(s))) || await hasKept(s), live: (back[s.id]?.agent || main) !== 'claude' || !!(back[s.id] || (!s.rel && mine.has(s.project)) || await sessionFor(s)) });
    return { sessions: out, next: from + want < list.length ? from + want : null };
  }
  // 读取兼容旧的短编号和显示名（只对得上一条时）；exact 只认精确编号：删除和各种写入都用它，免得项目删掉以后落到下级同名的那条上
  async function find(id, { exact: only = false } = {}) {
    if (!idOk(id)) return null;
    const locate = items => {
      const exact = items.find(x => x.id === id);
      if (exact || only) return exact || null;
      const aliases = items.filter(x => x.local && (id === `p:${x.project}` || id === `p:${x.chatName}`));
      return aliases.length === 1 ? aliases[0] : null;
    };
    const hit = locate(await all());
    if (hit) return hit;
    // 刚在 CatBox 里新建或改名的项目，30 秒清单缓存里还没刷到：重扫一次对齐目录名与 chat.json 的 name
    if (id.startsWith('p:')) {
      invalidateWhole();
      return locate(await all());
    }
    return null;
  }

  // 新开一个（清单最上面的「新开」）：在 videos/ 下建标准项目目录（sources / drafts / project / final），名字就是项目名（中文命名，见 .catbox/docs/创作档案.md）
  const ownNames = async () => new Set((await readOwn()).map(o => o.name));
  // from：发起新建时选着的那一条，新项目沿用它的 Agent、模型和强度；没带（手机上的「新开」）沿用自媒体这段对话的
  async function create(raw, from = '') {
    const name = String(raw ?? '').trim();
    if (!nameOk(name)) throw new Error('项目名不能为空，不能带斜杠、冒号，不能点开头');
    try {
      for (const sub of ['sources', 'drafts', 'project', 'final']) {
        await mkdir(path.join(videos, name, sub), { recursive: true });
      }
    } catch { throw new Error('建不了这个目录'); }
    await changeOwn(list => (list.some(o => o.name === name) ? list : [...list, { name, at: now() }]));
    // 新开的项目没有旧对话可找：不显示「复活」，记一笔，在项目目录里开一段新的；以后再点开接着这一段聊
    let origin = from ? mineOf((await revived())[from]) : {};
    if (!origin.agent) {
      const src = from ? await find(from, { exact: true }) : null;
      const s = await agentShell(undefined, origin.tunes, src?.local ? homeOf(src) : mainRoot);
      if (s.id) origin = { agent: s.id, ...(s.tune?.model || s.tune?.effort ? { tunes: { ...origin.tunes, [s.id]: { model: s.tune.model || '', effort: s.tune.effort || '' } } } : {}) };
    }
    await changeSession(`p:${name}`, had => had || { fresh: true, at: now(), ...origin });
    invalidateWhole();
    return { id: `p:${name}` };
  }

  // 删掉一个本地项目（清单里右键「删除」）：videos/<名字> 整个挪进废纸篓（重名加时刻），还找得回来；
  // 这一条开着的终端先关掉，在这里新开的记录、接的对话记录也拿掉。只认本地项目（p:），已经发布的那几条不在本地，不删。
  async function remove(id) {
    const item = await find(id, { exact: true });
    if (!item?.local) throw new Error('只能删本地的项目');
    const dir = homeOf(item), name = path.basename(dir);
    if (!(await stat(dir).then(s => s.isDirectory(), () => false))) throw new Error('本地没有这个项目');
    const t = await termInfo();
    if (t) await fetchImpl(`http://127.0.0.1:${t.port}/api/close?id=${encodeURIComponent(id)}`, { method: 'POST', headers: { Authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(3000) }).catch(() => {});
    await mkdir(trashDir, { recursive: true });
    let to = path.join(trashDir, name);
    if (await stat(to).then(() => true, () => false)) to = path.join(trashDir, `${name} ${stamp()}`);
    try { await rename(dir, to); } catch { throw new Error('挪不进废纸篓'); }
    if (!item.rel) await changeOwn(list => list.filter(o => o.name !== name));
    await changeSession(id, () => null);
    invalidateWhole();
    return { trashed: to };
  }

  // —— 这一条接哪段对话：在 Claude 应用的会话里找 ——
  // 一个目录算不算这个工作区的：按真实路径比（旧路径是软链）。目录已经不在了（工作副本清掉了）就拿它还在的那一层上级来认。
  let rootReal = null;
  const realCache = new Map();
  async function inRoot(dir) {
    rootReal ||= await realpath(mainRoot).catch(() => mainRoot);
    let at = dir, rest = '';
    for (let i = 0; i < 40 && at && at !== path.dirname(at); i++) {
      let real = realCache.get(at);
      if (real === undefined) { real = await realpath(at).catch(() => ''); realCache.set(at, real); }
      if (real) { const full = path.join(real, rest); return full === rootReal || full.startsWith(rootReal + path.sep); }
      rest = path.join(path.basename(at), rest); at = path.dirname(at);
    }
    return false;
  }
  // 对话记录在哪：Claude 按“启动时的目录”分目录存在 ~/.claude/projects/、文件名是对话编号。应用记的目录和实际存的那个常常对不上
  // （旧路径是软链，按记的目录常常找不到），所以不猜目录，把所有目录扫一遍按编号认，一分钟里不重扫。
  let logs = { at: 0, map: new Map() };
  async function transcript(cli) {
    if (now() - logs.at > 60000 || !logs.map.size) {
      const map = new Map();
      let dirs = [];
      try { dirs = (await readdir(transcriptRoot, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name); } catch { dirs = []; }
      for (const d of dirs) for (const f of await names(path.join(transcriptRoot, d))) {
        if (!f.endsWith('.jsonl')) continue;
        const key = f.slice(0, -6), file = path.join(transcriptRoot, d, f), had = map.get(key);
        // 同一个编号在两处都有：用后改的那份
        if (!had || await mtime(file) > await mtime(had)) map.set(key, file);
      }
      logs = { at: now(), map };
    }
    return logs.map.get(cli) || '';
  }
  // 接一段对话之前先让 Claude 找得到它：Claude 只在“现在这个目录的真实路径”对应的那个文件夹里按编号找记录，
  // 目录改过名、原来是从软链进去的，记录就留在旧名字的文件夹里，接的时候报找不到。记录在别处就在该在的地方放一个链接指过去
  // （旁边同编号的文件夹是子任务和工具结果，一起链），记录还是那一份。
  async function reach(cli, cwd) {
    try {
      const real = await realpath(cwd), dir = path.join(transcriptRoot, real.replace(/[^a-zA-Z0-9]/g, '-')), want = path.join(dir, `${cli}.jsonl`);
      if (await stat(want).then(() => true, () => false)) return;
      logs.at = 0;
      const have = await transcript(cli);
      if (!have || have === want) return;
      await mkdir(dir, { recursive: true });
      await symlink(have, want);
      const side = have.slice(0, -6);
      if (await stat(side).then(i => i.isDirectory(), () => false)) await symlink(path.resolve(side), path.join(dir, cli), IS_WIN ? 'junction' : 'dir').catch(() => {});
      logs.at = 0;
    } catch {}
  }
  // 一段对话主要在动哪个视频项目（videos/ 下的相对路径，下级视频认到它自己那一层）：数对话记录里 videos/某项目/ 这样的路径各出现多少次。结果按“哪个文件、多大、什么时候改的”记在运行目录里，文件没变不重数。
  const FOCUS = 2;   // 记法变了就加一，旧结果重数
  let seen = null;
  const seenFile = cacheDir ? path.join(cacheDir, 'focus.json') : '';
  async function focus(file, keys) {
    seen ||= seenFile ? await readJson(seenFile, {}) : {};
    let info; try { info = await stat(file); } catch { return ''; }
    const stamp = `${info.size}:${Math.round(info.mtimeMs)}`, had = seen[file];
    // 文件没变不重数；变了也不马上重数——在聊的对话记录几秒就变一次、有的四五百兆，一段对话在做哪个项目半天内不会变
    if (had?.v === FOCUS && (had.stamp === stamp || now() - (had.at || 0) < 6 * 3600e3)) return had.project;
    const out = await new Promise(done => execFile('/usr/bin/grep', ['-aoE', 'videos/[^"\\\\ ]+/', file], { maxBuffer: 256 << 20, env: { LC_ALL: 'C' }, timeout: 60000 }, (err, text) => done(err && err.code !== 1 ? null : String(text || ''))));
    // 超时、出错（1 是一处没找到）数出来的不全：不记，下次重数
    if (out === null) return had?.project || '';
    const counts = new Map(); let total = 0;
    for (const hit of out.split(/\n|(?=videos\/)/)) {
      const parts = hit.startsWith('videos/') ? hit.slice(7).split('/').slice(0, -1) : [];
      if (!parts.length || !nameOk(parts[0])) continue;
      let name = parts[0];
      for (let n = Math.min(4, parts.length); n > 1; n--) { const key = parts.slice(0, n).join('/'); if (keys.has(key)) { name = key; break; } }
      counts.set(name, (counts.get(name) || 0) + 1); total++;
    }
    const top = [...counts].sort((a, b) => b[1] - a[1])[0] || ['', 0];
    // 提到最多的那个项目至少 8 次、占一半以上才算（东看一眼西看一眼的不算）
    const project = top[1] >= 8 && top[1] * 2 >= total ? top[0] : '';
    seen[file] = { v: FOCUS, stamp, project, at: now() };
    if (seenFile) { await mkdir(cacheDir, { recursive: true }); await writeJson(seenFile, seen).catch(() => {}); }
    return project;
  }
  // Claude 应用里这个工作区、对话记录还在的会话，各自主要在做哪个项目（十秒里不重读）
  let scan = { at: 0, list: [] };
  async function sessions() {
    if (desktopDir === 'off') return [];
    if (now() - scan.at < 10000) return scan.list;
    let files = [];
    try { files = (await readdir(desktopDir, { recursive: true })).filter(f => f.endsWith('.json')); } catch { return []; }
    const out = [], keys = new Set((await nestedVideoDirs(videos)).map(n => projectKeyFromDir(videos, n.dir)));
    for (const f of files) {
      let j; try { j = JSON.parse(await readFile(path.join(desktopDir, f), 'utf8')); } catch { continue; }
      if (!j || typeof j.cliSessionId !== 'string' || !/^[\w-]{8,80}$/.test(j.cliSessionId) || typeof j.cwd !== 'string' || !path.isAbsolute(j.cwd) || !(await inRoot(j.cwd))) continue;
      const log = await transcript(j.cliSessionId);
      if (!log) continue;
      // at：最近有动静的时间（应用里的、命令行里的都算，排先后用）；deskAt：Claude 应用里最后一次有动静（判断应用是不是正在跑它用）
      const deskAt = Math.round(Number(j.lastActivityAt) || 0);
      out.push({ title: String(j.title || '').trim(), cwd: j.cwd, cli: j.cliSessionId, at: Math.round(Math.max(deskAt, await mtime(log))), deskAt, project: await focus(log, keys) });
    }
    scan = { at: now(), list: out.sort((a, b) => b.at - a.at) };
    return scan.list;
  }
  // 同名的视频不止一条：按名字对不出是哪一条
  const sameName = async item => !!item.project && (await all()).filter(x => x.local && x.project === item.project).length > 1;
  // 做这个视频的那段对话：对话记录里主要在动这个项目的，或者会话名对得上这个视频（或这个项目）名字的；有几段就取最近的。
  // 明明在做另一条视频的、名字有歧义的，不按会话名认
  async function sessionFor(item) {
    const keys = [item.project, item.title].filter(Boolean);
    const key = item.local ? item.id.slice(2) : item.project, byTitle = !(await sameName(item));
    return (await sessions()).find(s => (key && s.project === key) || (byTitle && !(key && s.project) && s.title && keys.some(k => matchProject(s.title, [k]) || matchProject(k, [s.title])))) || null;
  }
  // 终端服务问：这一条在哪个目录、开起来打什么命令。目录和命令都在这里定，不收网页送来的。
  // 找到了那段对话：回它原来的目录里接（目录没了就在项目目录或仓库主目录里接，按编号找得到）；两分钟内还有动静的不自动接。
  // 没找到：正在剪的在项目目录里用设置里选的 Agent（先试接着这个目录里上一次的聊，没聊过就新开）；已经发布的只把终端开在仓库主目录里。
  async function resolve(id, opts) {
    const item = await find(id, opts);
    if (!item) return null;
    id = item.id;
    const home = item.local ? homeOf(item) : mainRoot;
    const had = (await revived())[id], agent = await agentShell(had?.agent, had?.tunes, home);
    // spec：对话方式（platform/agent/host.mjs）用的同一件事——哪个 Agent、接哪段、模型强度；command 是终端里打的那条
    // 对话方式用的；自己改过命令的就只给终端命令（对话方式起的是驱动认得的那条命令）
    // notes：这一条带的上下文（platform/agent/context.mjs），对话方式放进系统说明
    const notes = contexts ? await contexts.note(id).catch(() => '') : '';
    const spec = more => (agent.custom ? undefined : { agent: agent.id || 'claude', tune: agent.tune || {}, ...(notes ? { notes } : {}), ...more });
    // 刚换了 Agent：用新 Agent 新开一段、先读交接稿（见 agent-handoff.mjs）
    // 换回停放的那个 Agent：接回它原来那一段（resume），交接稿只写中间那一截
    if (agent.id && had?.handoff?.to === agent.id && had.handoff.command) {
      const h = had.handoff;
      // Claude 只在当前目录对应的记录文件夹里找：停放的那段可能是在别的目录开的，先挂过来
      if (h.resume && agent.id === 'claude') await reach(h.resume, home);
      return { cwd: home, command: h.command, spec: spec({ ...(h.resume ? { resume: h.resume } : { sessionId: h.cli || '' }), prompt: h.prompt || (h.file ? handoffPrompt(h.file) : '') }) };
    }
    // 交接以后用 Claude 新开的那段：接着它，不再去找 Claude 应用里原来那段
    if (agent.id === 'claude' && had?.mine && had.cli) {
      const cwd = had.cwd && (await isDir(had.cwd)) ? had.cwd : home;
      await reach(had.cli, cwd);
      return { cwd, command: `claude --resume ${had.cli}${agent.flags ? ` ${agent.flags}` : ''}`, spec: spec({ resume: had.cli }) };
    }
    // 设置里选的不是 Claude：不去接 Claude 的对话，用选的那个 Agent 在这里接着它自己上次的聊、没有就新开；
    // 终端里跑的 Agent 要和设置里选的一致
    if (agent.id && agent.id !== 'claude') return { cwd: home, command: agent.start ? (agent.resume ? `${agent.resume} || ${agent.start}` : agent.start) : '', spec: spec({ last: true }) };
    const flags = agent.flags ? ` ${agent.flags}` : '';
    // 先找 Claude 应用里做这个视频的那段（找到就记进库）；应用里找不到了（归档、删了），按库里记的会话 ID 接上
    const s = await sessionFor(item), back = (await revived())[id];
    if (s) {
      // 库里记过同一段对话（复活时从对话记录里读出的目录更准），目录还在就用库里的
      const kept = back?.cli === s.cli && back.cwd && (await isDir(back.cwd)) ? back.cwd : '';
      const cwd = kept || ((await isDir(s.cwd)) ? s.cwd : home), take = `claude --resume ${s.cli}${flags}`;
      await bind(id, s.cli, kept || s.cwd);
      await reach(s.cli, cwd);
      // 两分钟内 Claude 应用里还有动静：先不接，剪辑页让人点「接过来」（同一段对话不能两边同时聊）
      return now() - s.deskAt < BUSY_MS ? { cwd, command: '', busy: true, take, spec: spec({ resume: s.cli }) } : { cwd, command: take, spec: spec({ resume: s.cli }) };
    }
    if (back?.cli) {
      const cwd = back.cwd && (await isDir(back.cwd)) ? back.cwd : home;
      await reach(back.cli, cwd);
      return { cwd, command: `claude --resume ${back.cli}${flags}`, spec: spec({ resume: back.cli }) };
    }
    // 没有可接的会话：剪辑页不开终端，显示「复活」（见 revive）；点过「复活」又没找到的，用设置里选的 Agent 在这里新开
    // 在这里「新开」的项目（以前开的没记那一笔的也算）没有旧对话可找，直接新开
    if (!back && (item.rel || !(await ownNames()).has(item.project))) return { cwd: home, command: '', revive: true };
    const { start, resume } = agent;
    return { cwd: home, command: start ? (resume ? `${resume} || ${start}` : start) : '', spec: spec({ last: true }) };
  }

  // —— 「复活」：没有可接的会话时剪辑页不开终端、显示「复活」按钮，点了去找归档的会话 ——
  // Claude 应用里的会话（归档的也在会话清单里）上面 sessionFor 已经找过了；这里再到全部对话记录里找：
  // 提到这个项目目录（videos/项目名/）或这个视频标题次数最多的那段（至少 3 次），在它原来的目录里接着聊。
  // 找到的记进库（见下面 bind）；没找到也记一笔 { fresh: true }，下次开就用设置里选的 Agent 新开。
  // 只在点了按钮时扫一次全部对话记录（几个 G，十来秒），不在后台扫。
  // 每一条接的哪段对话记在自媒体数据库 settings/edit-sessions：{ 编号: { cli: 会话 ID, cwd, at } }，接上过一次就记，以后应用里找不到了也续得上
  const revivedStore = ownFile ? (db ? setting('edit-sessions', { db }) : memorySetting()) : null;
  const revived = async () => (revivedStore ? (await revivedStore.read({})) || {} : {});
  // 改一条：change 拿到现在的那条，回新的；回原样的不写，回 null 是删掉
  async function changeSession(id, change) {
    await revivedStore?.update(async saved => {
      const all = saved || {}, next = await change(all[id]);
      if (next === all[id] || (next === null && !all[id])) return undefined;
      const { [id]: _, ...rest } = all;
      return next === null ? rest : { ...rest, [id]: next };
    }, {});
  }
  // 重写这一条时留住用户给这一段选的 Agent、模型、强度
  const mineOf = r => ({ ...(r?.agent ? { agent: r.agent } : {}), ...(r?.tunes ? { tunes: r.tunes } : {}) });
  // 换接哪段时留着停放的会话（见 doneHandoff）
  const parkOf = had => (had?.parked ? { parked: had.parked, since: had.since || 0, trail: had.trail || [] } : {});
  // 老的记法只有编号：时间按那次换的时间
  const normParked = had => Object.fromEntries(Object.entries(had?.parked || {}).map(([k, v]) => [k, typeof v === 'string' ? { id: v, at: had.since || 0 } : v]));
  async function bind(id, cli, cwd) {
    if (!cli) return;
    await changeSession(id, had => (had?.cli === cli && had.cwd === cwd ? had : { ...parkOf(had), cli, cwd, at: now(), ...mineOf(had) }));
  }
  // 对话方式里 Claude 新开了一段（接不上原来那段、或者头一次开）：记下它，以后按它接
  async function setNative(id, agent, native, cwd) {
    if (!revivedStore || agent !== 'claude' || !/^[\w-]{8,80}$/.test(String(native || ''))) return false;
    if (!(await find(id, { exact: true }))) return false;
    const there = cwd && (await isDir(cwd)) ? { cwd } : {};
    await changeSession(id, had => (had?.cli === native ? had : { ...had, cli: native, ...there, mine: true, at: now() }));
    return true;
  }
  // 换 Agent 的交接：开会话前记下要用的命令，开起来以后收掉（交给 Claude 的记下它的会话编号，以后按它接）
  async function setHandoff(id, handoff) {
    await changeSession(id, had => ({ ...had, handoff, at: now() }));
  }
  // 开起来以后：交给 Claude 的记下它的会话编号（以后按它接）；换走的那个 Agent 的会话停放（parked：Agent → 会话编号），since 是这次换的时间
  async function doneHandoff(id) {
    const item = await find(id), home = item?.local ? homeOf(item) : mainRoot;
    if (item) id = item.id;
    await changeSession(id, old => {
      const h = old?.handoff;
      if (!h) return old;
      const cli = h.to === 'claude' ? h.resume || h.cli : h.cli;
      // 停放：Agent → { id: 会话编号, at: 换走的时间 }；trail：写过的交接稿（换回时把它不在时的几份都给它）
      const t = now();
      const parked = { ...normParked(old), ...(h.park?.agent && h.park.native ? { [h.park.agent]: { id: h.park.native, at: t } } : {}) };
      const trail = [...(old.trail || []), ...(h.file ? [{ at: t, file: h.file }] : [])].slice(-20);
      return { ...(cli ? { cli, cwd: home, mine: true } : { fresh: true }), at: t, parked, trail, since: t, ...mineOf(old) };
    });
  }
  // 这一段对话自己选的 Agent（没选过是空的，跟设置里的走）；改了记进库，开终端时照它（见 resolve）
  const ownAgent = async id => (await revived())[id]?.agent || '';
  // 这一段自己选的模型、强度：{ Agent 编号: { model, effort } }（换 Agent 再换回来还是原来选的）
  const ownTunes = async id => (await revived())[id]?.tunes || {};
  async function setTune(id, agent, tune) {
    const picked = { model: String(tune.model || ''), effort: String(tune.effort || '') };
    await changeSession(id, had => ({ ...had, tunes: { ...had?.tunes, [agent]: picked }, at: now() }));
  }
  async function setAgent(id, agent) {
    await changeSession(id, had => ({ ...had, agent, at: now() }));
  }
  async function parkedOf(id) {
    const had = (await revived())[id] || {};
    return { parked: normParked(had), since: had.since || 0, trail: had.trail || [] };
  }
  // 这个目录里最近的那段 Claude 对话（新开的项目没在 Claude 应用里，只能按目录找）
  async function latestIn(dir) {
    let real; try { real = await realpath(dir); } catch { return ''; }
    const folder = path.join(transcriptRoot, real.replace(/[^a-zA-Z0-9]/g, '-'));
    let best = '', at = 0;
    for (const f of (await names(folder)).filter(n => n.endsWith('.jsonl'))) { const t = await mtime(path.join(folder, f)); if (t > at) { at = t; best = f.slice(0, -6); } }
    return best;
  }
  // 剪辑页中栏标题展开的那一块：本地目录、占多大、接的哪段对话
  async function info(id) {
    const item = await find(id);
    if (!item) return null;
    id = item.id;
    const dir = item.local ? homeOf(item) : '';
    const own = (await revived())[id], agent = await agentShell(own?.agent, own?.tunes, dir || mainRoot), claude = (agent.id || 'claude') === 'claude';
    let cli = '', cwd = '';
    if (claude) {
      const s = await sessionFor(item), back = (await revived())[id];
      if (s) ({ cli, cwd } = s);
      else if (back?.cli) ({ cli, cwd } = back);
      else if (dir && (cli = await latestIn(dir))) cwd = dir;
      await bind(id, cli, cwd);
    }
    return { title: item.title || item.project || '', local: !!item.local, dir, size: dir ? await sizeOf(dir) : 0, session: cli, cwd, agent: agent.id || 'claude' };
  }
  const grep = args => new Promise(done => execFile('/usr/bin/grep', args, { maxBuffer: 64 << 20, env: { LC_ALL: 'C' }, timeout: 120000 }, (_, text) => done(String(text || ''))));
  async function revive(id) {
    const item = await find(id, { exact: true });
    if (!item) return null;
    if (await sessionFor(item)) return { found: true };
    const dirs = item.project ? [item.rel || item.project] : [];
    const also = matchProject(item.title, await videoNames());
    if (also && !dirs.includes(also)) dirs.push(also);
    const keys = [...dirs.map(d => `videos/${d}/`), ...(item.title && item.title.length >= 4 ? [item.title] : [])];
    const pattern = keys.flatMap(k => ['-e', k]);
    let best = null;
    if (keys.length) {
      const files = (await grep(['-rlF', '--include=*.jsonl', ...pattern, transcriptRoot])).split('\n').filter(Boolean);
      for (const file of files) {
        const n = Number((await grep(['-cF', ...pattern, file])).trim()) || 0, at = await mtime(file);
        if (n >= 3 && (!best || n > best.n || (n === best.n && at > best.at))) best = { file, n, at };
      }
    }
    let took = { fresh: true };
    if (best) {
      const cwd = ((await grep(['-m1', '-oE', '"cwd":"[^"]+"', best.file])).match(/"cwd":"([^"]+)"/) || [])[1] || '';
      took = { cli: path.basename(best.file, '.jsonl'), cwd };
    }
    await changeSession(id, had => ({ ...parkOf(had), ...took, at: now(), ...mineOf(had) }));
    return { found: !!best };
  }

  // 正在剪的那些的小图：按“哪张图、什么时候改的”存在运行目录里，原图换了才重做。图片用系统自带的 sips 缩到 160 像素，视频用 ffmpeg 取第一秒附近的一帧（edit-files.mjs 的 makeThumb）。
  // 已经发布的用平台上的封面（页面经 /api/accounts/cover 取），不走这里。
  // 每个项目另留一张按项目编号存的（projects/<项目>.jpg，下级视频用编号的哈希）：本地素材清掉以后（已备份、已预定或已发布）左栏照样有图
  const kept = item => {
    const key = item?.local ? item.id.slice(2) : item?.project;
    if (!cacheDir || !projectKeyOk(key)) return '';
    return path.join(cacheDir, 'projects', `${key.includes('/') ? createHash('sha1').update(key).digest('hex') : key}.jpg`);
  };
  const hasKept = item => (kept(item) ? access(kept(item)).then(() => true, () => false) : Promise.resolve(false));
  // big：手机预览页的封面（720 宽），平时清单里的小图 160 宽
  async function thumb(id, big = false) {
    const item = await find(id), source = item?.local ? await pickThumb(homeOf(item)) : '';
    if (!cacheDir) return null;
    if (!source) return await hasKept(item) ? kept(item) : null;
    const px = big ? 720 : 160;
    const out = path.join(cacheDir, `${createHash('sha1').update(`${source}\n${await mtime(source)}${big ? '\nbig' : ''}${await lookKey(source)}`).digest('hex')}.jpg`);
    let made = true;
    try { await access(out); } catch { made = false; }
    if (!made) {
      await mkdir(cacheDir, { recursive: true });
      await makeThumb(source, out, px, { ffmpeg });
    }
    if (!big && kept(item)) { await mkdir(path.dirname(kept(item)), { recursive: true }); await copyFile(out, kept(item)).catch(() => {}); }
    return out;
  }

  // 剪辑后台审片页的地址：端口会变、带访问凭据，所以每次现读它的运行文件（.local/ai-cut/runtime.json），由服务端跳过去，不写进网页。
  // 按名字找剪辑后台里的项目（同名的取最新建的；已经发布的拿标题去对剪辑后台里的项目名）；找不到就没有审片页。
  let cache = { at: 0, base: '', projects: [] };
  // 这一条对应剪辑后台里哪个项目：{ origin, token, project }；剪辑后台没在跑、或没有对应的项目就是 null
  // exact（要往里写）：只认精确编号，也不拿标题去猜是哪个项目
  async function vibecutFor(id, { exact = false } = {}) {
    const item = await find(id, { exact });
    if (!item || (exact && !item.project) || (item.rel && await sameName(item))) return null;
    let base = '';
    try { base = JSON.parse(await readFile(path.join(mainRoot, '.local/ai-cut/runtime.json'), 'utf8')).url || ''; } catch { return null; }
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(base)) return null;
    if (now() - cache.at > 30000 || cache.base !== base) {
      let projects = [];
      try { const u = new URL(base), r = await fetchImpl(`${u.origin}/api/projects?token=${encodeURIComponent(u.searchParams.get('token') || '')}`, { signal: AbortSignal.timeout(4000) }); if (r.ok) projects = await r.json(); } catch { projects = []; }
      cache = { at: now(), base, projects: Array.isArray(projects) ? projects : [] };
    }
    const name = item.project || matchProject(item.title, [...new Set(cache.projects.map(p => String(p.name || '')))]);
    const hit = cache.projects.filter(p => p.name === name).sort((a, b) => String(b.created).localeCompare(String(a.created)))[0];
    if (!hit) return null;
    const u = new URL(base);
    return { origin: u.origin, token: u.searchParams.get('token') || '', project: hit.id, base };
  }
  async function reviewUrl(id, tone) {
    const hit = await vibecutFor(id);
    if (!hit) return null;
    const u = new URL(hit.base);
    u.searchParams.set('project', hit.project);
    u.searchParams.set('theme', tone === 'dark' ? 'dark' : 'light');
    // 嵌在自媒体里：不显示剪辑后台自己的牌子
    u.searchParams.set('embed', '1');
    return u.href;
  }

  // 终端服务在哪、口令是什么：它启动时写在运行目录 term.json 里
  const termInfo = async () => { try { const j = JSON.parse(await readFile(termFile, 'utf8')); return Number.isInteger(j.port) && /^[0-9a-f]{32,}$/.test(j.token || '') ? j : null; } catch { return null; } };
  // 哪几条的终端会话正开着（左栏标出来）；终端服务没起来就回 null
  // 正在干活的视频项目（id → 最近活跃时间戳）：汇总 CatBox 对话宿主（phase === 'run'）与旧终端服务会话，左栏标「在干活」用（视频对话下面的下级视频对话也算）
  async function running() {
    const out = new Map();
    let up = false;
    const videosReal = await realpath(videos).catch(() => path.resolve(videos));
    if (catboxUrl) {
      try {
        const r = await fetchImpl(`${catboxUrl.replace(/\/$/, '')}/api/chat/list`, { signal: AbortSignal.timeout(800) });
        if (r.ok) {
          up = true;
          const body = await r.json();
          const list = Array.isArray(body) ? body : (body?.chats || body?.list || []);
          const ts = now();
          for (const c of list) {
            if (!c || c.phase !== 'run' || typeof c.dir !== 'string') continue;
            const cdir = await realpath(c.dir).catch(() => path.resolve(c.dir));
            const rel = path.relative(videosReal, cdir), parts = rel.split(path.sep);
            if (rel && !path.isAbsolute(rel) && parts.length <= 4 && parts.every(nameOk)) {
              out.set(`p:${parts.join('/')}`, ts);
            }
          }
        }
      } catch { /* CatBox 未运行或不可达 */ }
    }
    const t = await termInfo();
    if (t) {
      try {
        const r = await fetchImpl(`http://127.0.0.1:${t.port}/api/sessions`, { headers: { Authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(1500) });
        if (r.ok) {
          up = out.term = true;
          for (const x of (await r.json()).sessions || []) {
            if (x?.id) out.set(x.id, Math.max(out.get(x.id) || 0, x.outAt || 0));
          }
        }
      } catch { /* 终端服务未运行 */ }
    }
    return up ? out : null;
  }

  // 自媒体服务这边的接口（只在本机入口给）：清单（一页一页）、新开、小图、终端服务来问的“在哪个目录、打什么命令”，
  // 和两个“现查地址再跳过去”——终端服务和剪辑后台的地址都带口令，不写进网页。
  // 终端服务还没起来时回一张空白页，两秒后自己再试（它由应用带起来，见 scripts/start.mjs）；这一条没有审片页就一直是空白页。
  async function handle({ req, res, url, send, body }) {
    const p = url.pathname, id = url.searchParams.get('id') ?? '', tone = url.searchParams.get('tone') === 'dark' ? 'dark' : 'light';
    // 手机上传素材、录音（见 phone.mjs）：原样写进这个项目的 sources/；
    // 手机网页录的音（webm）在这边转成 m4a（剪辑后台和命令行工具都认）。重名的加序号，不覆盖。
    // 每次上传带一个编号（up）：手机取消、没动静停下时用 ?drop=<编号> 说这一份不要，半截的、刚传完的都删；手机断了没法说的，uploadIdle 毫秒没有新数据就自己停、自己删。
    if (req.method === 'POST' && p === '/api/edit/upload' && url.searchParams.has('drop')) {
      const one = uploads.get(url.searchParams.get('drop'));
      if (one) one.dropped = true;
      one?.stop?.();
      if (one?.file) { await unlink(one.file).catch(() => {}); invalidateWhole(); }
      send(200, { dropped: !!one });
      return true;
    }
    if (req.method === 'POST' && p === '/api/edit/upload') {
      const where = await dirFor(id, { exact: true });
      if (!where) { send(404, { error: '这一条在这台电脑上没有项目目录' }); return true; }
      let name = shortName(path.basename(String(url.searchParams.get('name') || '')).replace(/[\x00-\x1f:\\]/g, '').trim());
      if (!nameOk(name)) name = `上传-${stamp()}${path.extname(name)}`;
      const dir = path.join(where.dir, 'sources');
      await mkdir(dir, { recursive: true });
      for (const n of await readdir(dir)) if (n.startsWith(PART)) { const f = path.join(dir, n), i = await stat(f).catch(() => null); if (i && Date.now() - i.mtimeMs > Math.max(PART_OLD, uploadIdle * 2)) await unlink(f).catch(() => {}); }
      const tmp = path.join(dir, `${PART}${randomBytes(4).toString('hex')}`);
      const up = /^[0-9a-f]{32}$/.test(url.searchParams.get('up') || '') ? url.searchParams.get('up') : '';
      const one = { stop: () => req.destroy(new Error('不要了')), file: '', dropped: false };
      if (up) uploads.set(up, one);
      const forget = () => { if (up) uploads.delete(up); };
      const idle = setTimeout(() => req.destroy(new Error('没动静')), uploadIdle);
      let size = 0;
      req.on('data', d => { idle.refresh(); size += d.length; if (size > UPLOAD_MAX) req.destroy(new Error('太大了')); });
      try { await pipeline(req, createWriteStream(tmp, { mode: 0o644 })); if (one.dropped) throw new Error('不要了'); }
      catch (e) { forget(); await unlink(tmp).catch(() => {}); send(400, { error: e.message === '太大了' ? '文件太大了' : '没传完' }); return true; }
      finally { clearTimeout(idle); }
      one.stop = null;
      // 内容跟已有的素材一模一样：不留第二份，回已有的那个（手机传之前问过一遍，这里兜底：老页面、两台手机同时传）。one.file 不记，取消时不会删到原来那份
      if (url.searchParams.get('audio') !== '1' && size) {
        const like = await sized(dir, size), { hashFile } = like.length ? await import('../../../vibecut/engine/tools/cli.mjs') : {}, mine = like.length ? await hashFile(tmp).catch(() => '') : '';
        for (const f of like) if (mine && await hashFile(f).catch(() => '') === mine) { forget(); await unlink(tmp).catch(() => {}); send(200, { name: path.basename(f), size, same: true }); return true; }
      }
      let out = await moveFree(tmp, dir, name);
      if (url.searchParams.get('audio') === '1' && /\.(webm|ogg|oga)$/i.test(out)) {
        const tmpM4a = `${tmp}.m4a`;
        const ok = await new Promise(r => execFile(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', out, '-vn', '-c:a', 'aac', '-b:a', '192k', tmpM4a], { timeout: 600000 }, e => r(!e)));
        if (ok) { const m4a = await moveFree(tmpM4a, dir, path.basename(out).replace(/\.\w+$/, '.m4a')); await unlink(out).catch(() => {}); out = m4a; }
        else await unlink(tmpM4a).catch(() => {});
      }
      invalidateWhole();
      // 存文件、转格式的工夫里手机说不要了
      if (one.dropped) { forget(); await unlink(out).catch(() => {}); send(400, { error: '没传完' }); return true; }
      one.file = out;
      setTimeout(forget, 600000).unref();
      send(200, { name: path.basename(out), size });
      return true;
    }
    if (req.method === 'POST' && p === '/api/edit/native') {
      const j = (await body()) || {};
      send((await setNative(String(j.id || ''), String(j.agent || ''), String(j.native || ''), String(j.cwd || ''))) ? 200 : 400, {});
      return true;
    }
    if (req.method === 'POST' && p === '/api/edit/revive') {
      const want = String((await body())?.id || ''), got = await revive(want);
      // 终端服务里这一条要是还留着以前开的空 shell，收掉，下次打开按找到的对话重开
      const t = got ? await termInfo() : null;
      if (t) await fetchImpl(`http://127.0.0.1:${t.port}/api/close?id=${encodeURIComponent(want)}`, { method: 'POST', headers: { Authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(3000) }).catch(() => {});
      send(got ? 200 : 404, got || { error: '清单里没有这一条' });
      return true;
    }
    if (req.method === 'POST' && p === '/api/edit/sessions/delete') {
      try { send(200, await remove((await body())?.id)); } catch (e) { send(400, { error: e.message }); }
      return true;
    }
    if (req.method === 'POST' && p === '/api/edit/sessions') {
      try { const j = await body(); send(200, await create(j.name, String(j.from || ''))); } catch (e) { send(400, { error: e.message }); }
      return true;
    }
    if (req.method !== 'GET') return false;
    if (p === '/api/edit/sessions') {
      const [got, on] = await Promise.all([page(url.searchParams.get('offset'), url.searchParams.get('limit')), running()]);
      send(200, { sessions: got.sessions.map(s => ({ id: s.id, title: s.title, at: s.at, local: s.local, ...(s.rel ? { rel: s.rel } : {}), pub: s.pub, scheduled: !!s.scheduled, publishing: !!s.publishing, when: s.when || 0, thumb: s.thumb, cover: s.cover || '', on: !!on?.has(s.id), out: on?.get(s.id) || 0, busy: !!on?.has(s.id) && now() - (on.get(s.id) || 0) < 8000, live: s.live })), next: got.next, term: !!on?.term });
      return true;
    }
    // 这个项目里有哪些文件（手机上看、下载用）：原片 sources/、待审 drafts/（只看第一层）、成品 final/
    if (p === '/api/edit/files') {
      const where = idOk(id) ? await dirFor(id) : null;
      if (!where) { send(200, { files: [], local: false }); return true; }
      const files = [];
      for (const sub of ['final', 'drafts', 'sources']) for (const n of (await names(path.join(where.dir, sub))).filter(n => !n.endsWith('.lock'))) {
        try { const st = await stat(path.join(where.dir, sub, n)); if (st.isFile()) files.push({ path: `${sub}/${n}`, size: st.size, at: st.mtimeMs }); } catch { /* 刚被挪走 */ }
      }
      send(200, { files, local: true });
      return true;
    }
    if (p === '/api/edit/info') { const got = await info(id); send(got ? 200 : 404, got || { error: '清单里没有这一条' }); return true; }
    if (p === '/api/edit/resolve') { const where = await resolve(id, { exact: true }); send(where ? 200 : 404, where || { error: '清单里没有这一条' }); return true; }
    if (p === '/api/edit/thumb') {
      const file = await thumb(id, url.searchParams.get('size') === 'big').catch(() => null);
      if (!file) { res.writeHead(404); res.end(); return true; }
      await sendFile(req, res, file, 'image/jpeg');
      return true;
    }
    if (p !== '/edit/term' && p !== '/edit/review') return false;
    // 别的网站不能借这两个地址替人进门
    if (req.headers['sec-fetch-site'] === 'cross-site' || !idOk(id)) { send(403, { error: '只能从自媒体的剪辑页打开' }); return true; }
    let to = null, retry = false;
    if (p === '/edit/term') { const t = (await running())?.term ? await termInfo() : null; retry = !t; if (t) to = `/term/term?${new URLSearchParams({ id, tone })}`; }
    else to = await reviewUrl(id, tone);
    if (to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); return true; }
    res.writeHead(retry ? 503 : 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    // 终端服务还没起来：等待页转圈，两秒后自己再来一次
    res.end(`<!doctype html><html><head><meta charset="utf-8">${toneBg}${retry ? `<meta http-equiv="refresh" content="2"><style>${LOADING_CSS}</style>` : ''}</head><body>${retry ? loading('正在读', 'cb-page') : ''}</body></html>`);
    return true;
  }

  // 开服务时在后台先把 Claude 应用的会话认一遍（头一回要把每段对话记录数一遍，几秒到十几秒），免得头一次点开时等
  const warm = () => { void sessions().catch(() => {}); };

  // 这一条在本机的项目目录（已经发布、本地删了的没有），和它在库里的发布记录
  const dirFor = async (id, opts) => {
    const item = await find(id, opts);
    if (!item?.local) return null;
    return { id: item.id, dir: homeOf(item), records: async () => {
      const projects = await withManifests(await editing());
      return publicationIndex(projects, records()).rows.get(item.id.slice(2)) || [];
    } };
  };

  const realSync = p => { try { return realpathSync.native(p); } catch { return p; } };
  const idForDir = dir => {
    if (!path.isAbsolute(dir)) return '';
    const key = projectKeyFromDir(videos, dir) || (strayNetPath(dir, [videos]) ? '' : projectKeyFromDir(realSync(videos), realSync(dir)));
    return key ? `p:${key}` : '';
  };
  return { mainRoot, page, find, resolve, revive, info, dirFor, idForDir, create, remove, plans, thumb, reviewUrl, vibecutFor, running, handle, warm, sessions, termInfo, transcript, setHandoff, setNative, ownAgent, setAgent, ownTunes, setTune, doneHandoff, parkedOf };
}
