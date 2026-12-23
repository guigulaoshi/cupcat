// 往 Google Drive 传文件走官方接口：Drive 同步盘里的文件不会自己传上去，备份要主动上传。
// - CatBox 里走平台连接取短期令牌；独立运行时仍用谷歌云“桌面应用”OAuth 客户端（dir/youtube-client.json）和 dir/drive-token.json（不进 Git）。
//   同一把钥匙也管 Google Photos（google-photos.mjs）。
// - 独立运行授权：在主 Chrome 里打开 http://127.0.0.1:4319/api/drive/auth，谷歌的授权页上点「允许」；CatBox 里引导到平台「设置 › 连接」。
// - 权限是 drive：要找到 Drive 里已有的「网红」文件夹，只给 drive.file 看不到它。
//   Photos 是 appendonly（只能往里传）加 readonly.appcreateddata（只看得到这个应用自己传的、自己建的相册，用来核验）。
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { catboxConnections, catboxGoogleToken, catboxSettingsUrl, googleScope, usesCatboxConnections } from './catbox-connections.mjs';

export const PHOTOS_SCOPES = ['https://www.googleapis.com/auth/photoslibrary.appendonly', 'https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata'];
const SCOPES = ['https://www.googleapis.com/auth/drive', ...PHOTOS_SCOPES];
// 大文件分块传，每块 32 MB（Drive 要 256 KB 的整数倍）
export const CHUNK = 32 * 1024 * 1024;
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth', TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3', UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const quote = s => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export const md5File = file => new Promise((resolve, reject) => { const h = createHash('md5'); createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex'))); });

// Drive 回的 Range: bytes=0-N，下一块从 N+1 开始；没有就从头
const got = range => { const m = /bytes=0-(\d+)/.exec(range || ''); return m ? Number(m[1]) + 1 : 0; };

export function createDrive({ dir, redirect = 'http://127.0.0.1:4319/api/drive/callback', fetch: get = fetch } = {}) {
  const platformMode = usesCatboxConnections();
  const clientFile = path.join(dir, 'youtube-client.json'), tokenFile = path.join(dir, 'drive-token.json');
  const pending = new Map();
  const readJson = async f => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };
  async function client() {
    const j = await readJson(clientFile), c = j?.installed || j?.web || j;
    return c?.client_id ? { id: c.client_id, secret: c.client_secret || '' } : null;
  }
  async function saveToken(t) {
    await mkdir(dir, { recursive: true });
    const tmp = `${tokenFile}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    await rename(tmp, tokenFile);
  }
  async function status() {
    if (platformMode) {
      const list = (await catboxConnections(get))?.list;
      const drive = googleScope(list, 'drive'), photos = googleScope(list, 'photos');
      return { client: !!(drive?.client || photos?.client), authorized: !!drive?.connected, photos: !!photos?.connected, error: drive?.error || '' };
    }
    const c = await client(), t = await readJson(tokenFile);
    const scope = String(t?.scope || '').split(' ');
    return { client: !!c, authorized: !!t?.refresh_token, photos: !!t?.refresh_token && PHOTOS_SCOPES.every(x => scope.includes(x)), error: t?.error || '' };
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
    await saveToken({ refresh_token: j.refresh_token, scope: j.scope || '', access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, at: Date.now() });
  }
  async function access(scopes = ['drive']) {
    if (platformMode) return catboxGoogleToken(scopes, get);
    const t = await readJson(tokenFile);
    if (!t?.refresh_token) throw new Error('Drive 还没授权');
    if (t.access_token && t.expires_at > Date.now()) return t.access_token;
    const c = await client();
    if (!c) throw new Error('还没有授权用的应用凭据（youtube-client.json）');
    const r = await get(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }) });
    const j = await r.json();
    if (!r.ok || !j.access_token) { await saveToken({ ...t, error: j.error_description || j.error || '换钥匙没成' }); throw new Error(`Drive 授权失效了：${j.error || r.status}`); }
    await saveToken({ ...t, access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, error: '' });
    return j.access_token;
  }
  async function api(url, init = {}) {
    const r = await get(url, { ...init, headers: { Authorization: `Bearer ${await access()}`, ...(init.headers || {}) } });
    if (!r.ok) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch { /* 不是 JSON */ } throw new Error(`Drive 接口出错（${r.status}）${m}`); }
    return r.status === 204 ? null : r.json();
  }
  async function list(q) {
    const out = [];
    for (let pageToken = ''; ;) {
      const params = new URLSearchParams({ q, fields: 'nextPageToken,files(id,name,size,md5Checksum,modifiedTime)', pageSize: '1000', spaces: 'drive', ...(pageToken ? { pageToken } : {}) });
      const j = await api(`${API}/files?${params}`);
      if (Array.isArray(j?.files)) out.push(...j.files);
      pageToken = j?.nextPageToken || '';
      if (!pageToken) break;
    }
    return out;
  }
  // 按路径（['网红', '数据库']）找文件夹，从「我的云端硬盘」根下找（也可以从 parent 下找）；最后一层没有就建，deep 时每一层没有都建
  async function folder(parts, { parent = 'root', deep = false } = {}) {
    for (const [k, name] of parts.entries()) {
      const hit = (await list(`name = ${quote(name)} and mimeType = '${FOLDER}' and ${quote(parent)} in parents and trashed = false`))[0];
      if (hit) { parent = hit.id; continue; }
      if (!deep && k < parts.length - 1) throw new Error(`Drive 里没有「${parts.slice(0, k + 1).join('/')}」`);
      parent = (await api(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).id;
    }
    return parent;
  }
  const files = parent => list(`${quote(parent)} in parents and trashed = false and mimeType != '${FOLDER}'`);
  const folders = parent => list(`${quote(parent)} in parents and trashed = false and mimeType = '${FOLDER}'`);
  // 传一个文件：同名的已经有了就换掉内容（不留两份），没有就新建。分块续传，返回 Drive 记下的 md5 和大小
  async function upload(file, parent, name = path.basename(file), { existing } = {}) {
    const old = existing !== undefined ? existing : (await files(parent)).find(f => f.name === name);
    const size = (await stat(file)).size;
    const start = await get(old ? `${UPLOAD}/files/${old.id}?uploadType=resumable&fields=id,md5Checksum,size` : `${UPLOAD}/files?uploadType=resumable&fields=id,md5Checksum,size`, {
      method: old ? 'PATCH' : 'POST',
      headers: { Authorization: `Bearer ${await access()}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify(old ? {} : { name, parents: [parent] }),
    });
    if (!start.ok) throw new Error(`Drive 不让传（${start.status}）${await start.text().then(t => t.slice(0, 200), () => '')}`);
    const at = start.headers.get('location');
    const r = size <= CHUNK ? await get(at, { method: 'PUT', headers: { 'Content-Length': String(size) }, body: await readFile(file) }) : await chunks(file, size, at);
    if (!r.ok) throw new Error(`传到一半断了（${r.status}）`);
    const j = await r.json();
    return { id: j.id, md5: j.md5Checksum, size: Number(j.size) };
  }
  // 一块一块 PUT，中间每块回 308；断了问 Drive 收到哪儿再接着传，同一块最多重试 3 次
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const MAX_TRIES = 3;
  async function chunks(file, size, at) {
    const fh = await open(file, 'r');
    try {
      let from = 0, tries = 0, r;
      while (from < size) {
        const len = Math.min(CHUNK, size - from), buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, from);
        try {
          r = await get(at, { method: 'PUT', headers: { 'Content-Length': String(len), 'Content-Range': `bytes ${from}-${from + len - 1}/${size}` }, body: buf });
        } catch (e) { r = null; if (++tries > MAX_TRIES) throw e; }
        if (r && (r.ok || r.status === 308)) { tries = 0; if (r.ok) return r; from = got(r.headers.get('range')); continue; }
        if (r && r.status < 500 && r.status !== 429) return r;
        if (r && ++tries > MAX_TRIES) return r;
        // 断线或服务端出错：等一会儿（2、4、8…秒）再问谷歌收到哪儿了，从那儿接着传；问的时候断了也接着等
        await pause(Math.min(60e3, 1000 * 2 ** tries));
        try {
          const q = await get(at, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` } });
          if (q.ok) return q;
          if (q.status === 308) from = got(q.headers.get('range'));
        } catch (e) { if (tries > MAX_TRIES) throw e; }
      }
      return r;
    } finally { await fh.close(); }
  }
  const remove = id => api(`${API}/files/${id}`, { method: 'DELETE' });

  // 本机入口：/api/drive/auth 跳到谷歌授权页；/api/drive/callback 谷歌跳回来；/api/drive/status 授权了没有
  async function handle({ req, res, url, send }) {
    if (req.method !== 'GET' || !url.pathname.startsWith('/api/drive/')) return false;
    const page = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(`<!doctype html><meta charset="utf-8"><title>哈基杯 · Google Drive</title><body style="font:20px -apple-system,sans-serif;padding:48px">${text}</body>`); return true; };
    if (url.pathname === '/api/drive/status') { send(200, await status()); return true; }
    if (url.pathname === '/api/drive/auth') {
      if (platformMode) { res.writeHead(302, { Location: catboxSettingsUrl(), 'Cache-Control': 'no-store' }); res.end(); return true; }
      const to = await authUrl();
      if (!to) return page(409, '还没有授权用的应用凭据（youtube-client.json）');
      res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); return true;
    }
    if (url.pathname === '/api/drive/callback') {
      const code = url.searchParams.get('code'), state = url.searchParams.get('state') || '';
      if (!code) return page(400, `没有授权：${String(url.searchParams.get('error') || '').replace(/[<>&]/g, '')}`);
      try { await exchange(code, state); } catch (e) { return page(400, `没换到钥匙：${String(e.message).replace(/[<>&]/g, '')}`); }
      onAuthorized?.();
      return page(200, '已授权 Google Drive 和 Google Photos。这一页可以关了。');
    }
    return false;
  }
  let onAuthorized = null;
  return { handle, status, authUrl, access, folder, files, folders, upload, remove, onAuthorized: f => { onAuthorized = f; } };
}
