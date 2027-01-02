// 发布记录的数据存在自媒体数据库里。
// 数据库是自媒体数据库（仓库主目录 .local/media/media.sqlite3，读写脚本是 templates/media/crawl/scripts/interaction_store.py，抓取、运营工作台也用它）：
// - 写：一律经它的 CLI `interaction_store.py ingest`（JSONL，数据契约见 templates/media/skills/crawl/docs/database.md 的「数据契约」一节）。
//   视频是 content（kind=video，进 posts 表），播放、点赞、评论、转发、收藏是 metric（进 metrics 表：数没变只更新最后看到的时间，变了才加一条，天然就有历史），粉丝是 account / self 的 follower_count。
//   一个平台一个账号（accounts 表），记录里的 account_key 只是账号名，读的时候不按它分。
// - 读：用 Node 自带的 node:sqlite 只读查询（契约允许只读 SQL，先看 schema 版本）。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { python as findPython } from '../lib/portable.mjs';
import { localData } from './paths.mjs';

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STORE_SCRIPT = path.join(here, '..', 'crawl', 'scripts', 'interaction_store.py');
// 写进库的账号名（account_key）：服务从主播资料里拿（profile 的 account，没写就用名牌），这里只是没传时的默认值
export const DEFAULT_ACCOUNT = 'me';
// 这边的平台名 → 数据库里的 source（视频号在库里叫 wechat）
export const SOURCE = { douyin: 'douyin', weixin: 'wechat', xiaohongshu: 'xiaohongshu', bilibili: 'bilibili', youtube: 'youtube', tiktok: 'tiktok', instagram: 'instagram' };
const PLATFORM = Object.fromEntries(Object.entries(SOURCE).map(([p, s]) => [s, p]));
// 这边的字段 → 数据库里的指标名（和抓取技能一致；视频号的“喜欢”记在 favorite_count）
const METRIC = { play: 'view_count', like: 'like_count', comment: 'comment_count', share: 'share_count', collect: 'favorite_count', coin: 'coin_count', danmaku: 'danmaku_count' };
const FIELD = Object.fromEntries(Object.entries(METRIC).map(([f, m]) => [m, f]));
export const SCHEMA_VERSION = 3;

export function storeDb() {
  if (process.env.INTERACTION_STORE_DB) return process.env.INTERACTION_STORE_DB;
  return path.join(localData(), 'media.sqlite3');
}
// 视频在库里的编号：这边的编号是“平台:号”，库里 external_id 只要后面那一段（抖音作品号、B站 BV 号；小红书、视频号页面上没有号，用发布时间 t毫秒）
const externalId = id => { const rest = id.slice(id.indexOf(':') + 1); return /^\d{12,}$/.test(rest) && (id.startsWith('xiaohongshu:') || id.startsWith('weixin:')) ? `t${rest}` : rest; };
const cupcatId = (platform, ext) => `${platform}:${/^t\d{12,}$/.test(ext) ? ext.slice(1) : ext}`;
const iso = ms => new Date(ms).toISOString();

// 一次读数（应用 POST 来的 stats）→ 契约格式的 JSONL 记录
export function toRecords(stats, at = Date.now(), { account = DEFAULT_ACCOUNT } = {}) {
  const out = [], observed = iso(at);
  for (const [p, snap] of Object.entries(stats || {})) {
    const source = SOURCE[p]; if (!source || !snap || typeof snap !== 'object') continue;
    if (Number.isFinite(snap.fans) && snap.fans >= 0) out.push({ record_type: 'metric', source, account_key: account, subject_kind: 'account', subject_external_id: 'self', metric_name: 'follower_count', value: snap.fans, observed_at: observed, raw: { by: 'cupcat-accounts' } });
    for (const v of Array.isArray(snap.videos) ? snap.videos : []) {
      if (!v || typeof v.id !== 'string' || !v.id.startsWith(`${p}:`) || !Number.isFinite(v.at)) continue;
      const ext = externalId(v.id);
      out.push({ record_type: 'content', source, account_key: account, kind: 'video', external_id: ext, title: v.title || null, body: v.alt || null, published_at: iso(v.at),
        metadata: { cupcat_id: v.id, duration_seconds: v.dur || 0, cover: v.cover || null, pinned: !!v.pinned, scheduled: !!v.scheduled, rejected: !!v.rejected } });   // rejected：平台审核没通过   // scheduled：定时发布、还没发出去（发出去以后下一次读数改成 false）
      for (const [f, m] of Object.entries(METRIC)) if (Number.isFinite(v[f])) out.push({ record_type: 'metric', source, account_key: account, subject_kind: 'video', subject_external_id: ext, metric_name: m, value: v[f], observed_at: observed });
    }
  }
  return out;
}

// 同一个库文件在本进程内串行写入：既防止先发的旧快照慢一步反超覆盖新值，也避免多进程并发写触发锁冲突
const ingestQueue = new Map();

function runIngest(records, { db, python, script, timeout, later, cancel }) {
  return new Promise((resolve, reject) => {
    const lost = records.filter(r => r?.record_type === 'state' && unread.has(stateKey(db, r.namespace, r.key)) && !stillEmpty(db, r.namespace, r.key));
    if (lost.length) return reject(new Error(`「${lost.map(r => `${r.namespace}/${r.key}`).join('、')}」上次没从数据库读出来，这次不写：手里的是默认值，写进去会盖掉库里原来的。数据库读得出来以后重启服务`));
    const [bin, ...pre] = [].concat(python);
    const job = spawn(bin, [...pre, script, '--db', db, 'ingest', '--input', '-'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '', late = false;
    const clock = later(() => { late = true; job.kill('SIGKILL'); }, timeout);
    job.stdout.setEncoding('utf8'); job.stderr.setEncoding('utf8');
    job.stdout.on('data', d => { out += d; }); job.stderr.on('data', d => { err += d; });
    job.on('error', error => { cancel(clock); reject(error); });
    job.on('close', code => {
      cancel(clock);
      if (late) return reject(new Error(`写数据库超过 ${Math.round(timeout / 1000)} 秒没写完，已经停掉`));
      if (code !== 0) return reject(new Error(err.trim().slice(-300) || `ingest 退出码 ${code}`));
      try { resolve(JSON.parse(out)); } catch { resolve({ raw: out.trim() }); }
    });
    job.stdin.on('error', () => { /* python 先退了：结果看退出码 */ });
    job.stdin.end(records.map(r => JSON.stringify(r, whole)).join('\n') + '\n');
  });
}

// 写进库：经 interaction_store.py 的 CLI（一个事务）。python 到时间还没写完（库被别的进程一直锁着、卡住了）就掐掉、算没写成：事务会整个回滚，调用方照没写成处理。
// later / cancel：到时间掐掉用的定时（测试换成手动放行的，不真等）
export function ingest(records, { db = storeDb(), python = findPython(), script = STORE_SCRIPT, timeout = 60000, later = setTimeout, cancel = clearTimeout } = {}) {
  if (!records.length) return Promise.resolve({ total: 0 });
  const opts = { db, python, script, timeout, later, cancel };
  const key = path.resolve(db);
  const prev = ingestQueue.get(key);
  const next = prev ? prev.then(() => runIngest(records, opts), () => runIngest(records, opts)) : runIngest(records, opts);
  const tail = next.then(() => {}, () => {});
  ingestQueue.set(key, tail);
  tail.finally(() => { if (ingestQueue.get(key) === tail) ingestQueue.delete(key); });
  return next;
}

// 按长度截断的字可能把一个 emoji 切成两半：半个字写不进库，还连累同一批的，这里统一换成 �
const whole = (_, v) => (typeof v === 'string' ? v.toWellFormed() : v);

// 读库：写库的进程正锁着（建库、换 WAL、写事务收尾那一下）时等它放开再读，最多 5 秒，和写库脚本一样（interaction_store.py busy_timeout）；
// 不等的话当场报「database is locked」，读成默认值，之后对它的改动也不让存
function open(db) {
  const d = new DatabaseSync(db, { readOnly: true });
  try {
    d.exec('PRAGMA busy_timeout = 5000');
    const v = d.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value;
    if (Number(v) !== SCHEMA_VERSION) throw new Error(`自媒体数据库的 schema 版本是 ${v}，这里只认 ${SCHEMA_VERSION}`);
    return d;
  } catch (e) {
    try { d.close(); } catch {}
    throw e;
  }
}
const sources = Object.values(SOURCE);
const inSources = `(${sources.map(() => '?').join(',')})`;

// 读出这里存过的全部视频和每个指标的最新值，给页面和认视频用：{ 平台: { 编号: 视频 } }
export function readVideos({ db = storeDb() } = {}) {
  let d; try { d = open(db); } catch (e) { if (absent(db, e)) return {}; throw e; }
  try {
    const out = {}, byKey = new Map();
    for (const row of d.prepare(`SELECT a.platform AS source, p.external_id, p.title, p.body, p.published_at, p.metadata_json, p.last_seen_at FROM posts p JOIN accounts a ON a.id = p.account_id WHERE p.kind = 'video' AND a.platform IN ${inSources} AND p.metadata_json LIKE '%"cupcat_id"%'`).all(...sources)) {
      const p = PLATFORM[row.source], meta = JSON.parse(row.metadata_json || '{}'), id = meta.cupcat_id || cupcatId(p, row.external_id);
      const v = { id, title: row.title || '', alt: row.body || '', at: Date.parse(row.published_at), dur: meta.duration_seconds || 0, cover: meta.cover || '', pinned: !!meta.pinned, scheduled: !!meta.scheduled, rejected: !!meta.rejected, seen: Date.parse(row.last_seen_at) || 0 };
      (out[p] ||= {})[id] = v; byKey.set(`${row.source}|${row.external_id}`, v);
    }
    const names = Object.values(METRIC);
    for (const row of d.prepare(`SELECT source, subject_external_id, metric_name, value FROM (SELECT a.platform AS source, m.subject_id AS subject_external_id, m.name AS metric_name, m.value, ROW_NUMBER() OVER (PARTITION BY m.account_id, m.subject_id, m.name ORDER BY m.last_observed_at DESC, m.id DESC) AS rn FROM metrics m JOIN accounts a ON a.id = m.account_id WHERE m.subject_kind = 'video' AND a.platform IN ${inSources} AND m.name IN (${names.map(() => '?').join(',')})) WHERE rn = 1`).all(...sources, ...names)) {
      const v = byKey.get(`${row.source}|${row.subject_external_id}`); if (v) v[FIELD[row.metric_name]] = row.value;
    }
    return out;
  } finally { d.close(); }
}

// 粉丝历史：{ 平台: [{ from, to, value }] }，从早到晚，数没变的一段算一条。只要账号总数（self），不要按周期存的那些
export function readFollowers({ db = storeDb() } = {}) {
  let d; try { d = open(db); } catch (e) { if (absent(db, e)) return {}; throw e; }
  try {
    const out = {};
    for (const r of d.prepare(`SELECT a.platform AS source, m.value, m.first_observed_at AS f, m.last_observed_at AS l FROM metrics m JOIN accounts a ON a.id = m.account_id WHERE m.subject_kind = 'account' AND m.subject_id = 'self' AND m.name = 'follower_count' AND a.platform IN ${inSources} ORDER BY m.first_observed_at, m.id`).all(...sources)) (out[PLATFORM[r.source]] ||= []).push({ from: Date.parse(r.f), to: Date.parse(r.l), value: r.value });
    return out;
  } finally { d.close(); }
}
// 每条视频的播放历史：{ 平台: [{ at 发布时间, rows: [{ from, to, value }] }] }，只算「数据」页上列的那些视频
export function readViews({ db = storeDb() } = {}) {
  let d; try { d = open(db); } catch (e) { if (absent(db, e)) return {}; throw e; }
  try {
    const out = {}, byPost = new Map();
    for (const r of d.prepare(`SELECT p.id, a.platform AS source, p.published_at, m.value, m.first_observed_at AS f, m.last_observed_at AS l FROM posts p JOIN accounts a ON a.id = p.account_id JOIN metrics m ON m.account_id = p.account_id AND m.subject_kind = 'video' AND m.subject_id = p.external_id AND m.name = 'view_count' WHERE p.kind = 'video' AND a.platform IN ${inSources} AND p.metadata_json LIKE '%"cupcat_id"%' ORDER BY m.first_observed_at, m.id`).all(...sources)) {
      let v = byPost.get(r.id);
      if (!v) { v = { at: Date.parse(r.published_at), rows: [] }; byPost.set(r.id, v); (out[PLATFORM[r.source]] ||= []).push(v); }
      v.rows.push({ from: Date.parse(r.f), to: Date.parse(r.l), value: r.value });
    }
    return out;
  } finally { d.close(); }
}

// 应用自己的状态（库里 app_state 表）：没有就是 fallback。
// 「没有」只指库文件还没建、表还没有、这一条没存过。库文件在但读不出来（schema 版本对不上、打不开、存的内容坏了）也先给 fallback 让服务照常跑，
// 但把这一条记成「没读出来」：之后往这一条写，ingest 会先再读一次，库里确实没有它才写，否则拒掉，等哪次真读出来了才放开。
const unread = new Set();
const stateKey = (db, namespace, key) => `${path.resolve(db)}\n${namespace}\n${key}`;
// 没读出来的那一条，写之前再读一次：现在读得出来、而且库里本来就没有它，手里的默认值就是对的，照常写；库里有、或者还是读不出来，不写
function stillEmpty(db, namespace, key) {
  const none = Symbol('none'), had = readRow({ db, namespace, key, fallback: none });
  if (had !== none) return false;
  unread.delete(stateKey(db, namespace, key));
  return true;
}
const absent = (db, error) => !existsSync(db) || /no such table/.test(String(error?.message));
// 读一条：没有回 fallback，读不出来回 undefined（错误交给 onError）
function readRow({ db, namespace, key, fallback, onError = () => {} }) {
  let d;
  try {
    d = open(db);
    const row = d.prepare('SELECT value_json FROM app_state WHERE namespace = ? AND key = ?').get(namespace, key);
    return row ? JSON.parse(row.value_json) : fallback;
  } catch (error) {
    if (absent(db, error)) return fallback;
    onError(error);
    return undefined;
  } finally { d?.close(); }
}
export function readState({ db = storeDb(), namespace, key, fallback = null }) {
  const id = stateKey(db, namespace, key);
  let bad = null;
  const value = readRow({ db, namespace, key, fallback, onError: error => { bad = error; } });
  if (!bad) { unread.delete(id); return value; }
  if (!unread.has(id)) console.error(`数据库里的「${namespace}/${key}」没读出来，先用默认值，这期间对它的改动不存：${bad.message}`);
  unread.add(id);
  return fallback;
}
export const stateRecord = (namespace, key, value) => ({ record_type: 'state', namespace, key, value });

// 发布、备份、清理记录（库里 work_log，挂在作品 works 下）和发版、搬家记录（app_records），一件事一行：按项目、种类读，从旧到新；没给项目就是全部
export function readVideoRecords({ db = storeDb(), project = null, projects = null, kind = null, strict = false } = {}) {
  if (projects?.length === 0) return [];
  let d; try { d = open(db); } catch (error) { if (strict) throw error; return []; }
  try {
    const where = [], args = [];
    if (projects) { where.push(`project IN (${projects.map(() => '?').join(', ')})`); args.push(...projects); }
    else if (project) { where.push('project = ?'); args.push(project); }
    if (kind) { where.push('kind = ?'); args.push(kind); }
    const rows = d.prepare(`SELECT * FROM (SELECT l.id, w.name AS project, l.kind, l.target, l.status, l.title, l.url, l.scheduled_at, l.message, l.data_json, l.recorded_at FROM work_log l JOIN works w ON w.id = l.work_id UNION ALL SELECT id, name, kind, target, status, title, url, NULL, message, data_json, recorded_at FROM app_records)${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY recorded_at, id`).all(...args);
    return rows.map(({ data_json, ...r }) => ({ ...r, data: data_json ? JSON.parse(data_json) : null }));
  } catch (error) { if (strict) throw error; return []; } finally { d.close(); }
}
// 每个平台 / 目的地最新的那一行（状态是 note 的只是一段说明，不算状态）
export const latestByTarget = rows => [...rows.filter(r => r.status !== 'note').reduce((m, r) => m.set(`${r.kind}|${r.target}`, r), new Map()).values()];

// 同一个视频在各平台的对照：一组是一支作品（works.group_key 是组号，就是组里第一条的编号），组里是挂在它下面的帖子；库里还没有就是 null
// strict：库在、但这会儿读不出来就抛错（要拿它改写对照表的用这个，免得当成空的写回去）
export function readGroupsDb({ db = storeDb(), strict = false } = {}) {
  let d; try { d = open(db); } catch (error) { if (strict && !absent(db, error)) throw error; return null; }
  try {
    const rows = d.prepare(`SELECT w.id, w.group_key, a.platform, p.external_id, p.metadata_json FROM works w JOIN posts p ON p.work_id = w.id JOIN accounts a ON a.id = p.account_id WHERE w.group_key IS NOT NULL AND a.platform IN ${inSources} ORDER BY w.id, p.id`).all(...sources);
    if (!rows.length) return null;
    const byGroup = new Map();
    for (const r of rows) {
      const id = JSON.parse(r.metadata_json || '{}').cupcat_id || cupcatId(PLATFORM[r.platform], r.external_id);
      if (!byGroup.has(r.id)) byGroup.set(r.id, { key: r.group_key, ids: [] });
      byGroup.get(r.id).ids.push(id);
    }
    return [...byGroup.values()].map(g => [...g.ids.filter(id => id === g.key), ...g.ids.filter(id => id !== g.key)]);
  } catch (error) { if (strict && !absent(db, error)) throw error; return null; } finally { d.close(); }
}

// 读平台后台的每一次结果（库里 platform_reads）：{ 平台: [读数…] }，每个平台最近 keep 次，从旧到新
export function platformReadRecord(platform, snap, at, account = DEFAULT_ACCOUNT) {
  return { record_type: 'platform_read', source: SOURCE[platform] || platform, account_key: account, read_at: iso(at), data: { ...snap, at } };
}
export function readPlatformReads({ db = storeDb(), keep = 200 } = {}) {
  let d; try { d = open(db); } catch { return {}; }
  try {
    const out = {};
    for (const r of d.prepare('SELECT source, data_json FROM (SELECT a.platform AS source, r.read_at, r.data_json, ROW_NUMBER() OVER (PARTITION BY r.account_id ORDER BY r.read_at DESC) rn FROM platform_reads r JOIN accounts a ON a.id = r.account_id) WHERE rn <= ? ORDER BY source, read_at').all(keep)) {
      (out[PLATFORM[r.source] || r.source] ||= []).push(JSON.parse(r.data_json || '{}'));
    }
    return out;
  } catch { return {}; } finally { d.close(); }
}

// 同一个视频在各平台的对照表（groups：[[编号…]…]）→ 一条 video_groups 记录（落到 works 和 posts.work_id）；组号用组里第一条的编号
export function groupRecord(groups = [], account = DEFAULT_ACCOUNT) {
  const members = g => g.filter(id => SOURCE[id.split(':')[0]]).map(id => ({ cupcat_id: id, source: SOURCE[id.split(':')[0]], external_id: externalId(id) }));
  return { record_type: 'video_groups', account_key: account, groups: groups.filter(g => g.length).map(g => ({ group_id: g[0], members: members(g) })) };
}

// 作品定稿文案、带时间字幕、切镜点记录（收摊和发布前留底）
export function workTextRecord({ project, kind, content, cut_name = 'default' }) {
  return { record_type: 'work_text', project, kind, content, cut_name };
}
