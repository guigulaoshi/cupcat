// 往 Google Photos 传成片走官方接口（Library API），钥匙和 Drive 共用（google-drive.mjs 的 access）。
// - 接口只能往这个应用自己建的相册里放东西，也只看得到自己传的：成片进应用建的相册 ALBUM。
// - 传法：分块续传拿上传令牌 → mediaItems:batchCreate 建条目并放进相册 → mediaItems:search 在相册里看到它。
// - 接口不给远端哈希，也不给视频时长：核验只看相册里有没有、文件名对不对、谷歌没报处理失败；不等谷歌转码完（READY）。
import { open, stat } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://photoslibrary.googleapis.com/v1';
export const ALBUM = '网红';
const TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic' };

export function createPhotos({ access, fetch: get = fetch, chunk = 32 * 1024 * 1024, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  async function api(url, init = {}) {
    const r = await get(url, { ...init, headers: { Authorization: `Bearer ${await access(['photos'])}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
    if (!r.ok) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch { /* 不是 JSON */ } throw new Error(`Photos 接口出错（${r.status}）${m}`); }
    return r.json();
  }

  // 应用自己建的相册里找名字是 title 的，没有就建
  async function album(title = ALBUM) {
    let pageToken = '';
    do {
      const j = await api(`${API}/albums?${new URLSearchParams({ pageSize: '50', excludeNonAppCreatedData: 'true', ...(pageToken ? { pageToken } : {}) })}`);
      const hit = (j.albums || []).find(a => a.title === title);
      if (hit) return hit;
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return api(`${API}/albums`, { method: 'POST', body: JSON.stringify({ album: { title } }) });
  }

  // 相册里的全部条目
  async function items(albumId) {
    const out = [];
    let pageToken = '';
    do {
      const j = await api(`${API}/mediaItems:search`, { method: 'POST', body: JSON.stringify({ albumId, pageSize: 100, ...(pageToken ? { pageToken } : {}) }) });
      out.push(...(j.mediaItems || []));
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  // 分块续传，返回上传令牌；断了问收到多少再接着传，同一块最多重试 3 次
  async function bytes(file, size, name) {
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const start = await get(`${API}/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${await access(['photos'])}`, 'Content-Length': '0', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Content-Type': type, 'X-Goog-Upload-File-Name': encodeURIComponent(name), 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Raw-Size': String(size) } });
    const at = start.headers.get('x-goog-upload-url');
    if (!start.ok || !at) throw new Error(`Photos 不让传（${start.status}）${await start.text().then(t => t.slice(0, 200), () => '')}`);
    const unit = Number(start.headers.get('x-goog-upload-chunk-granularity')) || 262144;
    const step = Math.max(unit, Math.floor(chunk / unit) * unit);
    const fh = await open(file, 'r');
    try {
      let from = 0, tries = 0;
      for (;;) {
        const len = Math.min(step, size - from), last = from + len >= size, buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, from);
        let r = null;
        try { r = await get(at, { method: 'POST', headers: { 'Content-Length': String(len), 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload', 'X-Goog-Upload-Offset': String(from) }, body: buf }); } catch (e) { if (++tries > 3) throw e; }
        if (r?.ok) { tries = 0; if (last) return (await r.text()).trim(); from += len; continue; }
        if (r && r.status < 500) throw new Error(`Photos 传到一半被拒（${r.status}）`);
        if (++tries > 3) throw new Error(`Photos 传到一半断了（${r?.status || '连不上'}）`);
        const q = await get(at, { method: 'POST', headers: { 'Content-Length': '0', 'X-Goog-Upload-Command': 'query' } });
        from = Number(q.headers.get('x-goog-upload-size-received')) || 0;
      }
    } finally { await fh.close(); }
  }

  // 等相册里看到这一条：看到了、谷歌没报处理失败就算传好了，不等转码完（转码可能要几个小时）；最多等 limit 毫秒
  async function settle(albumId, id, limit = 2 * 60e3) {
    const until = Date.now() + limit;
    for (;;) {
      const it = (await items(albumId)).find(x => x.id === id);
      const st = it?.mediaMetadata?.video?.status;
      if (st === 'FAILED') return { item: it, ready: false, error: '谷歌处理这个视频失败了' };
      if (it) return { item: it, ready: true, processing: !!it.mediaMetadata?.video && st !== 'READY' };
      if (Date.now() > until) return { item: null, ready: false, error: '相册里还没看到' };
      await wait(15e3);
    }
  }

  const sha256Of = text => /(?:^|\s)sha256:([0-9a-f]{64})(?:\s|$)/i.exec(String(text || ''))?.[1]?.toLowerCase() || '';

  // 传一个文件进相册：相册里已经有同名的就不再传（force 才再传一份）；name 是相册里的文件名（默认本地文件名），
  // 给了 description 的，同名还得说明一样才算已经传过（不同视频的原片可能同名）；若说明里带 64 位 sha256 且相册已有同哈希条目也直接复用。
  // Google Photos 按内容去重时会返回旧条目的 id 和旧短文件名：只要相册里查到本次 batchCreate 返回的同一条 id 且文件名与预期或去重返回的旧文件名一致，即算核验通过。
  async function backup(file, { title = ALBUM, force = false, description = '', name = path.basename(file), limit } = {}) {
    const size = (await stat(file)).size;
    const a = await album(title);
    const wantSha = sha256Of(description);
    const existing = await items(a.id);
    const old = existing.find(x => (x.filename === name && (!description || x.description === description)) || (wantSha && sha256Of(x.description) === wantSha));
    if (old && !force) {
      const s = await settle(a.id, old.id, limit);
      return { status: s.ready ? 'verified' : 'uploaded', already: true, album: a.title, albumUrl: a.productUrl, id: old.id, url: old.productUrl, name: old.filename || name, size, ready: s.ready, processing: !!s.processing, error: s.error || '' };
    }
    const token = await bytes(file, size, name);
    const j = await api(`${API}/mediaItems:batchCreate`, { method: 'POST', body: JSON.stringify({ albumId: a.id, newMediaItems: [{ description, simpleMediaItem: { uploadToken: token, fileName: name } }] }) });
    const res = j.newMediaItemResults?.[0], item = res?.mediaItem;
    if (!item) throw new Error(`Photos 没建成条目：${res?.status?.message || '没有结果'}`);
    const s = await settle(a.id, item.id, limit);
    const deduped = Boolean(s.ready && item.filename && s.item?.filename === item.filename && item.filename !== name);
    const ok = Boolean(s.ready && (s.item?.filename === name || deduped));
    return { status: ok ? 'verified' : 'uploaded', already: false, ...(deduped ? { deduped: true } : {}), album: a.title, albumUrl: a.productUrl, id: item.id, url: item.productUrl, name: s.item?.filename || name, size, ready: s.ready, processing: !!s.processing, error: s.error || (s.ready && !ok ? '相册里的文件名对不上' : '') };
  }

  return { album, items, backup };
}
