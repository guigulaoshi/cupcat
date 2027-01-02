// 设置里的「平台」：认得哪些平台、这台电脑开着哪几个。平台是可选的，以后还会加（比如开源给别人用时）。
// KNOWN 是认得的全部平台：能不能直播（读直播间评论）、能不能在发布记录里读数。以后接新平台，在这里加一行，再写它的直播间读评论脚本、后台读数脚本。
// 直播、发布各开着哪几个存在主播资料（数据库 settings/profile）的 platforms（{ live, publish, liveMode }；没写就是四个中文平台）；页面加载时先引 /platforms.js 拿到这份，同步可用。
// 各平台的账号、主页也存在主播资料里（accounts，见 ACCOUNT_FIELDS），直播间地址是 rooms；设置「平台」那张表里填，Agent 用 bin/accounts.mjs 取。
import { setting } from './settings.mjs';

export const KNOWN = [
  { id: 'douyin', name: '抖音', en: 'Douyin', live: true, publish: true, logo: true },
  { id: 'bilibili', name: 'B站', en: 'Bilibili', live: true, publish: true, logo: true },
  { id: 'xiaohongshu', name: '小红书', en: 'Xiaohongshu', live: true, publish: true, logo: true },
  { id: 'weixin', name: '视频号', en: 'WeChat Channels', live: true, publish: true, logo: true },
  { id: 'youtube', name: 'YouTube', en: 'YouTube', live: true, publish: true, logo: true },
  { id: 'tiktok', name: 'TikTok', en: 'TikTok', live: true, publish: true, logo: true },
  { id: 'instagram', name: 'Instagram', en: 'Instagram', live: false, publish: true, logo: true },   // 只读数、不直播；只走官方接口（instagram-api.mjs），没有后台网页
];
// 不直播、不在自媒体里读数，只记账号和主页的平台
export const OTHERS = [
  { id: 'weibo', name: '微博', en: 'Weibo' },
  { id: 'x', name: 'X', en: 'X' },
  { id: 'reddit', name: 'Reddit', en: 'Reddit' },
  { id: 'itchio', name: 'itch.io', en: 'itch.io' },
  { id: 'github', name: 'GitHub', en: 'GitHub' },
  { id: 'hackernews', name: 'Hacker News', en: 'Hacker News' },
].map(p => ({ ...p, live: false, publish: false }));
export const ALL = [...KNOWN, ...OTHERS];
// 每个平台记的：显示名、账号（handle）、编号（UID、频道 ID 这类平台给的号）、主页地址
export const ACCOUNT_FIELDS = ['name', 'handle', 'uid', 'home'];
const https = v => /^https:\/\/[^\s]+$/.test(v);
const URL_MAX = 500, TEXT_MAX = 120;
// 一项理一遍：去掉两头空白；太长的、主页不是 https 的回 null（不收）
const field = (k, v) => { const t = typeof v === 'string' ? v.trim() : ''; return t.length > (k === 'home' ? URL_MAX : TEXT_MAX) || (k === 'home' && t && !https(t)) ? null : t; };
// 资料里的 accounts、rooms 理一遍：只留认得的平台、认得的字段、像样的地址
export function readAccounts(saved) {
  const got = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const out = {};
  for (const p of ALL) {
    const a = got[p.id] && typeof got[p.id] === 'object' ? got[p.id] : {};
    const one = Object.fromEntries(ACCOUNT_FIELDS.map(k => [k, field(k, a[k]) || '']).filter(([, v]) => v));
    if (Object.keys(one).length) out[p.id] = one;
  }
  return out;
}
export function readRooms(saved) {
  const got = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return Object.fromEntries(KNOWN.filter(p => p.live && typeof got[p.id] === 'string' && https(got[p.id])).map(p => [p.id, got[p.id]]));
}
// 存之前查一遍改的账号、直播间；不对的回一句为什么，都对回 null
function badEdit(patch) {
  for (const [id, a] of Object.entries(patch.accounts || {})) {
    if (!ALL.some(p => p.id === id) || !a || typeof a !== 'object') return `不认得这个平台：${id}`;
    for (const [k, v] of Object.entries(a)) {
      if (!ACCOUNT_FIELDS.includes(k) || (v != null && typeof v !== 'string')) return `不认得这一项：${k}`;
      if (field(k, v) === null) return k === 'home' ? '主页要是 https:// 开头、不太长的网址' : '太长了';
    }
  }
  for (const [id, v] of Object.entries(patch.rooms || {})) {
    if (!KNOWN.some(p => p.id === id && p.live)) return `这个平台没有直播间：${id}`;
    if (v != null && typeof v !== 'string') return '直播间要是网址';
    if (v && (!https(v.trim()) || v.trim().length > URL_MAX)) return '直播间要是 https:// 开头、不太长的网址';
  }
  return null;
}
export const DEFAULT_ON = ['douyin', 'bilibili', 'xiaohongshu', 'weixin'];
// 有的平台只发布不直播，有的又发布又直播，所以直播和发布分开开关。
// YouTube、TikTok 也有发布：发布记录里有它们的后台标签，读数脚本在 app/scripts/collect-*.js
export const KINDS = ['live', 'publish'];
// 直播怎么开：cam 是 OBS 虚拟摄像头进平台自己的直播伴侣（那边推，这边只读评论），key 是贴推流码由自媒体推（这边推、这边读）。
// 每个平台两种都能选，存在资料的 platforms.liveMode（{ 平台: 'cam' | 'key' }）；没选过的按 DEFAULT_MODE，再没有就是 key。
export const MODES = ['cam', 'key'];
export const DEFAULT_MODE = { douyin: 'cam', weixin: 'cam' };
export function readMode(saved) {
  const got = saved && typeof saved === 'object' && !Array.isArray(saved) && saved.liveMode && typeof saved.liveMode === 'object' ? saved.liveMode : {};
  return Object.fromEntries(KNOWN.filter(p => p.live).map(p => [p.id, MODES.includes(got[p.id]) ? got[p.id] : DEFAULT_MODE[p.id] || 'key']));
}

// 只留认得的、能做这件事的，按 KNOWN 的顺序
export function cleanOn(list, kind = 'live') {
  const want = new Set(Array.isArray(list) ? list : []);
  return KNOWN.filter(p => p[kind]).map(p => p.id).filter(id => want.has(id));
}
// 资料里的 platforms：{ live: [...], publish: [...] }；早先存的是一个数组（两样一起开关），照两样都开读；没写就是默认
export function readOn(saved) {
  const out = {};
  for (const kind of KINDS) {
    const list = Array.isArray(saved) ? saved : saved && typeof saved === 'object' && Array.isArray(saved[kind]) ? saved[kind] : DEFAULT_ON;
    out[kind] = cleanOn(list, kind);
  }
  out.liveMode = readMode(saved);
  return out;
}

// apis：有官方接口、而且授权过的平台（{ youtube: createYoutubeApi(...) }）放进 api 列表；这些平台发布记录里不开后台网页、读数不读网页（能用接口读数的平台优先用接口）
// store：主播资料存在哪（默认数据库里的 settings/profile；测试给内存的）
// changed：平台开关存好以后叫一声，给最新的样子
export function createPlatforms({ store = setting('profile'), apis = {}, changed = () => {} } = {}) {
  const readProfile = async () => (await store.read(null)) || {};
  const authorized = async () => (await Promise.all(Object.entries(apis).map(async ([id, a]) => ((await a.status().catch(() => ({}))).authorized ? id : null)))).filter(Boolean);
  const state = async () => { const p = await readProfile(); return { known: KNOWN, all: ALL, ...readOn(p.platforms), accounts: readAccounts(p.accounts), rooms: readRooms(p.rooms), api: await authorized() }; };
  // 读、改、写整个排队：两次改一前一后到（填完一格马上点开关），后一次不会拿旧资料盖掉前一次
  let queue = Promise.resolve();
  const save = patch => (queue = queue.catch(() => {}).then(() => saveNow(patch)));
  async function saveNow(patch) {
    const p = await readProfile(), now = readOn(p.platforms);
    for (const kind of KINDS) if (Array.isArray(patch[kind])) now[kind] = cleanOn(patch[kind], kind);
    if (patch.liveMode && typeof patch.liveMode === 'object') for (const [id, m] of Object.entries(patch.liveMode)) if (id in now.liveMode && MODES.includes(m)) now.liveMode[id] = m;
    p.platforms = now;
    // 账号、直播间一项一项改：给空的就是清掉这一项（直播间清掉了用平台的默认网页）
    if (patch.accounts) {
      const accounts = readAccounts(p.accounts);
      for (const [id, a] of Object.entries(patch.accounts)) accounts[id] = { ...accounts[id], ...Object.fromEntries(Object.entries(a).map(([k, v]) => [k, field(k, v ?? '')])) };
      p.accounts = readAccounts(accounts);
    }
    if (patch.rooms) {
      const rooms = { ...(p.rooms && typeof p.rooms === 'object' ? p.rooms : {}) };
      for (const [id, v] of Object.entries(patch.rooms)) { if (v && v.trim()) rooms[id] = v.trim(); else delete rooms[id]; }
      p.rooms = rooms;
    }
    await store.write(p);
    const saved = await state();
    changed(saved);
    return saved;
  }
  async function handle({ req, url, send, body, raw }) {
    if (url.pathname === '/platforms.js' && req.method === 'GET') {
      raw(200, 'text/javascript; charset=utf-8', `window.CUPCAT_PLATFORMS = ${JSON.stringify(await state())};\n`);
      return true;
    }
    if (url.pathname !== '/api/platforms') return false;
    if (req.method === 'GET') { send(200, await state()); return true; }
    if (req.method === 'POST') {
      const b = await body();
      const obj = k => b?.[k] && typeof b[k] === 'object' && !Array.isArray(b[k]);
      if (!KINDS.some(k => Array.isArray(b?.[k])) && !['liveMode', 'accounts', 'rooms'].some(obj)) { send(400, { error: '要给 live 或 publish（开着的平台列表）、liveMode（各平台直播怎么开）、accounts（账号、主页）或者 rooms（直播间）' }); return true; }
      const bad = badEdit({ accounts: obj('accounts') ? b.accounts : null, rooms: obj('rooms') ? b.rooms : null });
      if (bad) { send(400, { error: bad }); return true; }
      send(200, await save({ ...b, accounts: obj('accounts') ? b.accounts : null, rooms: obj('rooms') ? b.rooms : null }));
      return true;
    }
    return false;
  }
  return { handle, state };
}
