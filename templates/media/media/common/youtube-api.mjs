// YouTube 读数走官方接口授权：谷歌不让在应用内嵌的网页里登录谷歌账号，所以不开 YouTube 工作室网页读。
// CatBox 里走平台连接取短期令牌；独立运行授权：在主 Chrome 里打开 http://127.0.0.1:4319/api/youtube/auth，谷歌的授权页上点「允许」，长期钥匙（refresh token）存在本机；
// 以后每次应用汇总送读数来（POST /api/accounts/stats），服务自己用钥匙去问 YouTube，把 YouTube 那一份换成接口读到的。
// - 授权用的应用凭据（谷歌云里建的“桌面应用”OAuth 客户端，下载下来的 JSON）放 dir/youtube-client.json；钥匙放 dir/youtube-token.json。
//   都在仓库主目录的 .local/media/（不进 Git；在工作树里跑也存到主目录，工作树清掉了钥匙还在）。
// - 只要两项只读权限：youtube.readonly（频道订阅数、作品列表和每条的播放、点赞、评论）、yt-analytics.readonly（近 28 天的观看次数、观看时长、涨粉）。
// - 读出来的样子和网页读数脚本（collect-youtube.js、videos-youtube.js）的一样：{ fans, period, top, stats, videos: [{ id: 'youtube:编号', dur, title, alt, cover, at, scheduled, play, like, comment }] }；
//   接口多给的：没过审的带 rejected、why，有地区不能看的带 blocked（一句话）；上传列表读到底了带 full。
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { catboxConnections, catboxGoogleToken, catboxSettingsUrl, googleScope, usesCatboxConnections } from './catbox-connections.mjs';
import { renameRetry, svcPort } from '../lib/portable.mjs';

const SCOPES = ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth', TOKEN = 'https://oauth2.googleapis.com/token';
const DATA = 'https://www.googleapis.com/youtube/v3', ANALYTICS = 'https://youtubeanalytics.googleapis.com/v2/reports';

// ISO 8601 的时长（PT1H2M3S）换成秒
export function seconds(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ''));
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
}
// 被拒的原因（status.rejectionReason）
const REJECTED = { claim: '版权认领', copyright: '侵犯版权', duplicate: '重复上传', inappropriate: '内容不合适', legal: '法律原因', length: '时长超限', termsOfUse: '违反服务条款', trademark: '侵犯商标', uploaderAccountClosed: '账号已关闭', uploaderAccountSuspended: '账号被停用' };
// 哪些地区不能看（contentDetails.regionRestriction：allowed 是只有这些能看，空的就是都不能看；blocked 是这些不能看）；不受限回空
export function regionLimit(r) {
  const some = list => `${list.slice(0, 5).join(', ')}${list.length > 5 ? '…' : ''}`;
  if (Array.isArray(r?.allowed)) return r.allowed.length ? `只有 ${r.allowed.length} 个地区能看（${some(r.allowed)}）` : '所有地区都不能看';
  return r?.blocked?.length ? `${r.blocked.length} 个地区不能看（${some(r.blocked)}）` : '';
}
// 接口给的一条作品换成发布记录用的样子；私享、不公开的不算（和工作室网页读的一样），定时发布的算（publishAt 在以后）
export function toVideo(v, now = Date.now()) {
  const s = v.status || {}, sn = v.snippet || {}, st = v.statistics || {};
  const planned = s.privacyStatus === 'private' && s.publishAt && Date.parse(s.publishAt) > now ? Date.parse(s.publishAt) : 0;
  if (!planned && s.privacyStatus !== 'public') return null;
  const n = x => (x == null ? undefined : +x);
  const at = planned || Date.parse(sn.publishedAt);
  if (!Number.isFinite(at)) return null;
  const blocked = regionLimit(v.contentDetails?.regionRestriction);
  const trouble = s.uploadStatus === 'rejected' ? { rejected: true, why: REJECTED[s.rejectionReason] || s.rejectionReason || '' } : blocked ? { blocked } : {};
  return { id: `youtube:${v.id}`, dur: seconds(v.contentDetails?.duration), title: String(sn.title || '').trim(), alt: String(sn.description || '').trim(), cover: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, at, scheduled: !!planned, play: n(st.viewCount), like: n(st.likeCount), comment: n(st.commentCount), ...trouble };
}
const day = t => new Date(t).toISOString().slice(0, 10);

export function createYoutubeApi({ dir, redirect = `http://127.0.0.1:${svcPort(4319)}/api/youtube/callback`, fetch: get = fetch } = {}) {
  const platformMode = usesCatboxConnections();
  const clientFile = path.join(dir, 'youtube-client.json'), tokenFile = path.join(dir, 'youtube-token.json');
  const pending = new Map();   // state → PKCE 的 verifier（十分钟内有效）
  const readJson = async f => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };
  async function client() {
    const j = await readJson(clientFile), c = j?.installed || j?.web || j;
    return c?.client_id ? { id: c.client_id, secret: c.client_secret || '' } : null;
  }
  async function saveToken(t) {
    await mkdir(dir, { recursive: true });
    const tmp = `${tokenFile}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    await renameRetry(tmp, tokenFile);
  }
  async function status() {
    if (platformMode) {
      const yt = googleScope((await catboxConnections(get))?.list, 'youtube');
      return { client: !!yt?.client, authorized: !!yt?.connected, at: 0, error: yt?.error || '' };
    }
    const c = await client(), t = await readJson(tokenFile);
    return { client: !!c, authorized: !!t?.refresh_token, at: t?.at || 0, error: t?.error || '' };
  }
  async function authUrl() {
    if (platformMode) return catboxSettingsUrl();
    const c = await client();
    if (!c) return null;
    const state = randomBytes(16).toString('hex'), verifier = randomBytes(32).toString('base64url');
    pending.set(state, { verifier, at: Date.now() });
    for (const [k, v] of pending) if (Date.now() - v.at > 600e3) pending.delete(k);
    const q = new URLSearchParams({ client_id: c.id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return `${AUTH}?${q}`;
  }
  async function exchange(code, state) {
    const p = pending.get(state);
    pending.delete(state);
    if (!p || Date.now() - p.at > 600e3) throw new Error('这次授权已经过期，再打开一次授权地址');
    const c = await client();
    if (!c) throw new Error('还没有授权用的应用凭据（youtube-client.json）');
    const r = await get(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.id, client_secret: c.secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: p.verifier }) });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) throw new Error(j.error_description || j.error || '谷歌没给长期钥匙');
    await saveToken({ refresh_token: j.refresh_token, access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, at: Date.now() });
  }
  // 短期钥匙过期了就用长期钥匙换一把新的；长期钥匙被收回了（用户在谷歌账号里取消了授权）记下错误，页面上照旧用上一次的数
  async function access() {
    if (platformMode) return catboxGoogleToken(['youtube'], get);
    const t = await readJson(tokenFile);
    if (!t?.refresh_token) throw new Error('YouTube 还没授权');
    if (t.access_token && t.expires_at > Date.now()) return t.access_token;
    const c = await client();
    if (!c) throw new Error('还没有授权用的应用凭据（youtube-client.json）');
    const r = await get(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }) });
    const j = await r.json();
    if (!r.ok || !j.access_token) { await saveToken({ ...t, error: j.error_description || j.error || '换钥匙没成' }); throw new Error(`YouTube 授权失效了：${j.error || r.status}`); }
    await saveToken({ ...t, access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, error: '' });
    return j.access_token;
  }
  async function api(url) {
    const r = await get(url, { headers: { Authorization: `Bearer ${await access()}` }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`YouTube 接口：${j.error?.message || r.status}`);
    return j;
  }
  // 读一遍：频道订阅数、近 28 天、全部作品（上传列表一页 50 条，再按 50 条一批取每条的详情）
  async function collect() {
    const ch = (await api(`${DATA}/channels?part=statistics,contentDetails&mine=true`)).items?.[0];
    if (!ch) throw new Error('这个谷歌账号下没有 YouTube 频道');
    const out = { fans: ch.statistics?.hiddenSubscriberCount ? null : +ch.statistics?.subscriberCount, period: '近28天', top: [], stats: [], via: 'api' };
    try {
      const end = Date.now(), start = end - 27 * 864e5;
      const rep = await api(`${ANALYTICS}?${new URLSearchParams({ ids: 'channel==MINE', startDate: day(start), endDate: day(end), metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost' })}`);
      const [views, minutes, gained, lost] = rep.rows?.[0] || [0, 0, 0, 0];
      const net = gained - lost;
      out.top = [{ label: '近28天订阅', value: `${net >= 0 ? '+' : ''}${net}`, note: '' }];
      out.stats = [{ label: '观看次数', value: String(views), note: '' }, { label: '观看时长（小时）', value: String(Math.round(minutes / 6) / 10), note: '' }];
    } catch (e) { out.statsError = e.message; }
    const uploads = ch.contentDetails?.relatedPlaylists?.uploads, ids = [];
    for (let token = '', k = 0; uploads && k < 40; k++) {
      const page = await api(`${DATA}/playlistItems?${new URLSearchParams({ part: 'contentDetails', playlistId: uploads, maxResults: '50', ...(token ? { pageToken: token } : {}) })}`);
      ids.push(...(page.items || []).map(i => i.contentDetails?.videoId).filter(Boolean));
      token = page.nextPageToken;
      if (!token) { out.full = true; break; }   // 上传列表翻到底了：少了的就是真不在了
    }
    out.videos = [];
    for (let i = 0; i < ids.length; i += 50) {
      const got = await api(`${DATA}/videos?${new URLSearchParams({ part: 'snippet,contentDetails,statistics,status', id: ids.slice(i, i + 50).join(','), maxResults: '50' })}`);
      for (const v of got.items || []) { const x = toVideo(v); if (x) out.videos.push(x); }
    }
    return out;
  }

  // 本机入口的几个地址：/api/youtube/auth 跳到谷歌授权页；/api/youtube/callback 谷歌跳回来；/api/youtube/status 授权了没有
  async function handle({ req, res, url, send }) {
    if (req.method !== 'GET' || !url.pathname.startsWith('/api/youtube/')) return false;
    const page = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(`<!doctype html><meta charset="utf-8"><title>哈基杯 · YouTube</title><body style="font:20px -apple-system,sans-serif;padding:48px">${text}</body>`); return true; };
    if (url.pathname === '/api/youtube/status') { send(200, await status()); return true; }
    if (url.pathname === '/api/youtube/auth') {
      if (platformMode) { res.writeHead(302, { Location: catboxSettingsUrl(), 'Cache-Control': 'no-store' }); res.end(); return true; }
      const to = await authUrl();
      if (!to) return page(409, `还没有授权用的应用凭据：把谷歌云里下载的 OAuth 客户端 JSON 放到 ${clientFile.replace(/[<>&]/g, '')}`);
      res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); return true;
    }
    if (url.pathname === '/api/youtube/callback') {
      const code = url.searchParams.get('code'), state = url.searchParams.get('state') || '';
      if (!code) return page(400, `没有授权：${String(url.searchParams.get('error') || '').replace(/[<>&]/g, '')}`);
      try { await exchange(code, state); } catch (e) { return page(400, `没换到钥匙：${String(e.message).replace(/[<>&]/g, '')}`); }
      return page(200, '已授权，自媒体以后用 YouTube 官方接口读数。这一页可以关了。');
    }
    return false;
  }
  return { handle, collect, status, authUrl };
}
