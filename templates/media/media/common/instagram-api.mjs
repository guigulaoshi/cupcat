// Instagram 读数走官方接口，不读网页。钥匙有两种，两种都收；用哪个接口是问出来的（CatBox 里平台给，独立运行时贴的时候两个都试），开头只用来定先试哪个：
// - Unified Login（一般 EAA 开头，Meta 推荐新应用用）：问 graph.facebook.com，路径里写 Instagram 账号编号（先问钥匙能看哪个账号）；到不到期由建配置时选，这里续不了。
// - Instagram Login（一般 IGAA 开头，老应用还在用）：问 graph.instagram.com，路径里写 me，60 天到期。
// - 钥匙由用户自己在 Meta 开发者后台给自己的号生成（只读自己的号不用过审，也不用绑 Facebook 主页）。
//   CatBox 里在平台「设置 › 连接」粘贴，平台保管和续期，这里每次读数前取一次、不存；
//   独立运行时在本机打开 /api/instagram/auth 贴进来，存在 dir/instagram-token.json（不进 Git，只在本机）。
// - 账号要是专业号（创作者或商家）。只要两项权限：instagram_basic（粉丝、作品、点赞、评论）、instagram_manage_insights（播放、分享、收藏、近 28 天；Unified Login 默认不带，要自己加）；老的那种叫 instagram_business_basic、instagram_business_manage_insights。
// - 60 天到期的那种，独立运行时读数顺手续（RENEW）；过期了、被收回了就报「授权失效」，重新贴一把。钥匙只放在请求头里，不进网址，也不写进日志和错误里。
// - 读出来的样子和 youtube-api.mjs 一样：{ fans, period, top, stats, videos: [{ id: 'instagram:编号', dur, title, alt, cover, at, scheduled, play, like, comment, share, collect }] }。
//   接口不给视频时长（dur 是 0）；还没发出去的定时帖不在作品列表里。
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { catboxConnections, catboxInstagramToken, catboxSettingsUrl, usesCatboxConnections } from './catbox-connections.mjs';
import { renameRetry } from '../lib/portable.mjs';

const UNIFIED = 'https://graph.facebook.com', CLASSIC = 'https://graph.instagram.com', VERSION = 'v27.0';
const DAY = 864e5, LIFE = 60 * DAY, RENEW = 7 * DAY;   // 钥匙管 60 天；离上次换满 7 天就续（接口要求至少满 24 小时）
const PAGE = 50, PAGES = 40;                           // 作品一页 50 条，最多 2000 条
const INSIGHTS = 100, TOGETHER = 5;                    // 播放、分享、收藏要一条一条问：只问最近 100 条，一次同时问 5 条；更早的留着上一次读到的数
const FIELDS = 'id,caption,media_type,media_url,thumbnail_url,timestamp,like_count,comments_count';
const TOKEN = /^[\w.-]{20,1000}$/;

const count = x => (Number.isFinite(x) ? x : undefined);
// 接口给的一条作品换成发布记录用的样子：标题是文案里第一行有字的；封面用缩略图，图片帖没有缩略图就用图片本身
export function toPost(m, insight = {}) {
  const at = Date.parse(String(m?.timestamp || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!m?.id || !Number.isFinite(at)) return null;
  const text = String(m.caption || '').trim(), first = text.split('\n').map(x => x.trim()).find(Boolean) || '';
  return { id: `instagram:${m.id}`, dur: 0, title: [...first].slice(0, 80).join(''), alt: text, cover: m.thumbnail_url || (m.media_type === 'VIDEO' ? '' : m.media_url) || '', at, scheduled: false,
    play: count(insight.views), like: count(m.like_count), comment: count(m.comments_count), share: count(insight.shares), collect: count(insight.saved) };
}
// insights 的回答换成 { 指标名: 数 }：作品的数在 values 里，账号合计在 total_value 里
export const readInsights = j => Object.fromEntries((j?.data || []).map(x => [x.name, x.total_value?.value ?? x.values?.at(-1)?.value]).filter(([, v]) => Number.isFinite(v)));

export function createInstagramApi({ dir, fetch: get = fetch, now = Date.now } = {}) {
  const platformMode = usesCatboxConnections();
  const file = path.join(dir, 'instagram-token.json');
  const load = async () => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };
  async function save(t) {
    await mkdir(dir, { recursive: true });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    try { await renameRetry(tmp, file); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  }
  async function status() {
    if (platformMode) {
      // 失效了也算授权过：接着去读、报「授权失效」，页面才会提醒
      const row = (await catboxConnections(get))?.list?.find(x => x?.id === 'instagram');
      return { authorized: !!(row?.connected || row?.error), at: 0, error: row?.error || '', username: row?.account || '' };
    }
    const t = await load();
    return { authorized: !!t?.access_token, at: t?.at || 0, error: t?.error || '', username: t?.username || '' };
  }

  async function ask(url, token) {
    let r;
    try { r = await get(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) }); }
    catch (e) { throw new Error(e.name === 'TimeoutError' ? 'Instagram 接口：等太久没回' : 'Instagram 接口：连不上'); }
    const j = await r.json().catch(() => ({}));
    if (r.ok && !j.error) return j;
    // 190：钥匙过期、被收回、贴错了
    const dead = j.error?.code === 190, why = String(j.error?.message || r.status).replaceAll(token, '…').slice(0, 160);
    throw Object.assign(new Error(dead ? `Instagram 授权失效了：${why}` : `Instagram 接口：${why}`), { dead });
  }
  // key 是 { token, host }：钥匙和它该问的接口
  const api = (route, params, { token, host }) => ask(`${host}/${VERSION}/${route}?${new URLSearchParams(params)}`, token);

  // 钥匙看的是哪个账号：Unified Login 的 me 是系统用户，不是 Instagram 账号，要另问；老的那种 me 就是
  async function account(key) {
    if (key.host !== UNIFIED) return { id: 'me' };
    if (key.id) return { id: key.id };
    const mine = (await api('me/assigned_instagram_accounts', { fields: 'id,username' }, key)).data?.[0];
    if (!mine?.id) throw new Error('这把钥匙看不到 Instagram 账号，回 Meta 后台给账号重新生成一把');
    return mine;
  }

  // 贴进来的钥匙先问一次是谁的号，问得到才存
  async function connect(text) {
    const token = String(text || '').trim();
    if (!TOKEN.test(token)) throw new Error('这不像一把钥匙，回 Meta 后台整段复制再贴');
    let refused = null;
    for (const host of token.startsWith('EAA') ? [UNIFIED, CLASSIC] : [CLASSIC, UNIFIED]) {
      const key = { token, host };
      try {
        const me = await api((await account(key)).id, { fields: 'username' }, key);
        await save({ access_token: token, host, username: me.username || '', at: now(), renewed_at: now(), expires_at: host === UNIFIED ? 0 : now() + LIFE, error: '' });
        return { username: me.username || '' };
      } catch (e) { if (!e.dead) throw e; refused ||= e; }   // 这个接口不认这把钥匙：换另一个再问
    }
    throw refused;
  }
  // 拿钥匙和它该问的接口，顺手续期。续不上不挡这次读数（旧的多半还能用，真失效了读的时候会报）
  async function access() {
    if (platformMode) {
      try { const t = await catboxInstagramToken(get); return t.api === UNIFIED ? { token: t.access_token, host: UNIFIED, id: String(t.user_id || '') } : { token: t.access_token, host: CLASSIC }; }
      catch (e) { throw new Error(String(e.message).replace(/^Instagram 用不了：/, 'Instagram 授权失效了：')); }
    }
    const t = await load();
    if (!t?.access_token) throw new Error('Instagram 还没授权');
    const key = { token: t.access_token, host: t.host === UNIFIED ? UNIFIED : CLASSIC };
    if (key.host === UNIFIED || now() - (t.renewed_at || 0) < RENEW) return key;
    try {
      const j = await ask(`${CLASSIC}/refresh_access_token?grant_type=ig_refresh_token`, t.access_token);
      if (!j.access_token) return key;
      // 续的这会儿用户又贴了一把新的：用新贴的，别盖掉
      const latest = await load();
      if (latest?.access_token !== t.access_token) return latest?.access_token ? { token: latest.access_token, host: latest.host === UNIFIED ? UNIFIED : CLASSIC } : key;
      await save({ ...t, access_token: j.access_token, renewed_at: now(), expires_at: now() + (j.expires_in ? j.expires_in * 1000 : LIFE), error: '' });
      return { ...key, token: j.access_token };
    } catch { return key; }
  }

  async function posts(id, key) {
    const list = [];
    for (let after = '', k = 0; k < PAGES; k++) {
      const page = await api(`${id}/media`, { fields: FIELDS, limit: String(PAGE), ...(after ? { after } : {}) }, key);
      list.push(...(page.data || []));
      after = page.paging?.next ? page.paging.cursors?.after : '';
      if (!after) break;
    }
    return list;
  }
  async function collect() {
    const key = await access(), { token } = key;
    if (platformMode) return read(key);
    try {
      const out = await read(key), t = await load();
      if (t?.error && t.access_token === token) await save({ ...t, error: '' });
      return out;
    } catch (e) {
      const t = await load();
      if (e.dead && t?.access_token === token) await save({ ...t, error: e.message });
      throw e;
    }
  }
  // 读一遍：粉丝、近 28 天、全部作品。粉丝读不到才算没读到；近 28 天、作品哪样没读到各记各的
  async function read(key) {
    const { id } = await account(key);
    const me = await api(id, { fields: 'username,followers_count' }, key);
    const out = { fans: Number.isFinite(me.followers_count) ? me.followers_count : null, period: '近28天', top: [], stats: [], via: 'api' };
    const until = Math.floor(now() / 1000), since = until - 28 * 86400;
    try {
      const n = readInsights(await api(`${id}/insights`, { metric: 'views,reach,profile_views', period: 'day', metric_type: 'total_value', since: String(since), until: String(until) }, key));
      out.stats = [['views', '播放量'], ['reach', '触达'], ['profile_views', '主页访问']].filter(([k]) => k in n).map(([k, label]) => ({ label, value: String(n[k]), note: '' }));
    } catch (e) { if (e.dead) throw e; out.statsError = e.message; }
    let list;
    try { list = await posts(id, key); } catch (e) { if (e.dead) throw e; return { ...out, videosError: e.message }; }
    // 单独一条问不到（比如转成专业号以前发的）不影响别的；全都问不到多半是钥匙少了一项权限，要说出来
    const recent = list.slice(0, INSIGHTS), numbers = new Map(); let failed = null, deadErr = null;
    for (let i = 0; i < recent.length; i += TOGETHER) {
      await Promise.all(recent.slice(i, i + TOGETHER).map(async m => {
        try { numbers.set(m.id, readInsights(await api(`${encodeURIComponent(m.id)}/insights`, { metric: 'views,shares,saved' }, key))); }
        catch (e) { if (e.dead) deadErr ||= e; else failed = e; }
      }));
      if (deadErr) throw deadErr;
    }
    if (failed && !numbers.size) out.videosError = `播放、分享、收藏没读到（${failed.message}）`;
    out.videos = list.map(m => toPost(m, numbers.get(m.id))).filter(Boolean);
    return out;
  }

  // 本机入口：GET /api/instagram/auth 贴钥匙的页面，POST /api/instagram/token 收钥匙，GET /api/instagram/status 贴过没有。只在这台电脑上能打开
  async function handle({ req, res, url, send, body, remote, fromSite }) {
    if (!url.pathname.startsWith('/api/instagram/')) return false;
    if (remote || fromSite) { send(403, { error: '只在本机管' }); return true; }
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/instagram/status') { send(200, await status()); return true; }
    if (route === 'POST /api/instagram/token') {
      if (platformMode) { send(409, { error: '在 CatBox 里到「设置 › 连接」粘贴钥匙' }); return true; }
      const b = await body();
      try { send(200, await connect(b?.token)); } catch (e) { send(400, { error: e.message }); }
      return true;
    }
    if (route !== 'GET /api/instagram/auth') return false;
    if (platformMode) { res.writeHead(302, { Location: catboxSettingsUrl(), 'Cache-Control': 'no-store' }); res.end(); return true; }
    const nonce = randomBytes(16).toString('base64'), { username, authorized } = await status();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'` });
    // 语言：地址里带的优先（设置页带过来），没带看浏览器
    const want = url.searchParams.get('lang') || String(req.headers?.['accept-language'] || 'en');
    res.end(authPage(nonce, authorized ? username || '' : null, /^zh/i.test(want) ? 'zh' : 'en'));
    return true;
  }
  return { handle, collect, status, connect };
}

const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// 贴钥匙页的文字：中英文各一份（步骤里的按钮名照 Meta 后台原样写英文）
const WORDS = {
  zh: { lang: 'zh-CN', title: '哈基杯 · Instagram', head: '连接 Instagram', now: who => `现在连着：${who}。再贴一把会换掉它。`, saved: '已贴过钥匙', console: 'Meta 开发者后台',
    steps: link => ['Instagram 账号要是公开的专业号（创作者或商家），在手机 App 的设置里能切换。',
      `打开 ${link}，建一个应用，用途选「Manage messaging &amp; content on Instagram」，进「Customize › API setup with Unified login」。`,
      '第 1 步点「Create new configuration」，在预览里点「Edit permissions」勾上 <code>instagram_manage_insights</code>（默认没有，不勾就读不到播放），再点「Use this configuration」。',
      '第 2 步「Generate access tokens」加上自己的账号，到 Instagram 网页版的设置里接受测试者邀请，回来点「Generate token」。', '把生成的钥匙整段复制，贴在下面。'],
    key: '钥匙', hint: '贴在这里', go: '连接', note: '钥匙只存在这台电脑上，只用来读数。能续的自动续，失效了「数据」页会提醒你换。',
    asking: '正在问 Instagram…', ok: who => `连上了${who}。到「设置 › 平台」把 Instagram 的「发布」打开，再到「数据」页点「刷新数据」。`, bad: '没连上：', down: '服务没回' },
  en: { lang: 'en', title: 'CupCat · Instagram', head: 'Connect Instagram', now: who => `Connected now: ${who}. Pasting another token replaces it.`, saved: 'a saved token', console: 'Meta for Developers',
    steps: link => ['Your Instagram account must be a public professional account (creator or business). You can switch in the phone app’s settings.',
      `Open ${link}, create an app with the use case “Manage messaging &amp; content on Instagram”, then go to “Customize › API setup with Unified login”.`,
      'In step 1, choose “Create new configuration”, then “Edit permissions” in the preview, and turn on <code>instagram_manage_insights</code>. It’s off by default, and views can’t be read without it. Then choose “Use this configuration”.',
      'In step 2, “Generate access tokens”, add your account, accept the tester invite in Instagram’s web settings, then choose “Generate token”.', 'Copy the whole token and paste it below.'],
    key: 'Token', hint: 'Paste here', go: 'Connect', note: 'The token stays on this computer and is only used to read stats. It’s renewed when possible, and the Stats page tells you if it stops working.',
    asking: 'Asking Instagram…', ok: who => `Connected${who}. Turn on Publish for Instagram in Settings › Platforms, then choose Refresh on the Stats page.`, bad: '', down: 'Couldn’t connect. Check that you copied the whole token and that it hasn’t expired, then try again.' },
};
const authPage = (nonce, who, lang) => { const w = WORDS[lang]; return `<!doctype html><html lang="${w.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${w.title}</title>
<style nonce="${nonce}">:root{color-scheme:light dark}body{font:16px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:640px;margin:0 auto;padding:40px 24px}h1{font-size:22px}li{margin:6px 0}form{display:flex;gap:8px;margin:24px 0 8px}input{flex:1;min-width:0;font:inherit;padding:8px 10px}button{font:inherit;padding:8px 18px;cursor:pointer}code{font-size:.9em;overflow-wrap:anywhere}</style></head>
<body><h1>${w.head}</h1>${who == null ? '' : `<p>${w.now(who ? `<span translate="no">${esc(who)}</span>` : w.saved)}</p>`}
<ol>${w.steps(`<a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener noreferrer">${w.console}</a>`).map(x => `<li>${x}</li>`).join('\n')}</ol>
<form><input type="password" autocomplete="off" spellcheck="false" aria-label="${w.key}" placeholder="${w.hint}" required><button>${w.go}</button></form><p role="status"></p>
<p>${w.note}</p>
<script nonce="${nonce}">
const form = document.querySelector('form'), input = form.querySelector('input'), button = form.querySelector('button'), say = document.querySelector('[role=status]');
const words = ${JSON.stringify({ asking: w.asking, ok: w.ok('{who}'), bad: w.bad, down: w.down, sep: lang === 'zh' ? '：' : ': ' })}, plain = ${lang === 'zh'};
form.onsubmit = async e => {
  e.preventDefault(); button.disabled = true; say.textContent = words.asking;
  try {
    const r = await fetch('/api/instagram/token', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ token: input.value }) }), d = await r.json();
    if (!r.ok) throw new Error(d.error);
    input.value = ''; say.textContent = words.ok.replace('{who}', () => (d.username ? words.sep + d.username : ''));
  } catch (err) { say.textContent = words.bad + (plain && err.message || words.down); }
  button.disabled = false;
};
</script></body></html>`; };
