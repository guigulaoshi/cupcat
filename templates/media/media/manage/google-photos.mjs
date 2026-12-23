// 往 Google Photos 传成片走官方接口（Library API），钥匙和 Drive 共用（google-drive.mjs 的 access）。
// - 接口只能往这个应用自己建的相册里放东西，也只看得到自己传的：成片进应用建的相册 ALBUM。
// - 传法：分块续传 → mediaItems:batchCreate 写入相册 → 核验相册成员或权限受限的去重条目的写入确认。
// - 接口不给远端哈希，也不给视频时长。转码中的条目可通过核验，已报告处理失败的条目保留本地。
import { open, stat } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://photoslibrary.googleapis.com/v1';
export const ALBUM = '网红';
const TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic' };
const videoStatus = item => item?.mediaMetadata?.video?.status;
const failed = item => ({ item, ready: false, error: '谷歌处理这个视频失败了' });

export function createPhotos({ access, fetch: get = fetch, chunk = 32 * 1024 * 1024, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  async function api(url, init = {}) {
    const r = await get(url, { ...init, headers: { Authorization: `Bearer ${await access(['photos'])}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
    if (!r.ok) {
      const issue = (await r.json().catch(() => null))?.error;
      const reasons = [...(Array.isArray(issue?.errors) ? issue.errors : []), ...(Array.isArray(issue?.details) ? issue.details : [])].map(d => d?.reason).filter(Boolean);
      throw Object.assign(new Error(`Photos 接口出错（${r.status}）${issue?.message || ''}`), {
        httpStatus: r.status, googleStatus: issue?.status, reasons,
      });
    }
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

  // 相册里当前授权可读的条目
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
        try { r = await get(at, { method: 'POST', headers: { 'Content-Length': String(len), 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload', 'X-Goog-Upload-Offset': String(from) }, body: buf }); } catch (e) { r = null; if (tries >= 3) throw e; }
        if (r?.ok) { tries = 0; if (last) return (await r.text()).trim(); from += len; continue; }
        if (r && r.status < 500) throw new Error(`Photos 传到一半被拒（${r.status}）`);
        if (++tries > 3) throw new Error(`Photos 传到一半断了（${r?.status || '连不上'}）`);
        // 断线或服务端出错：等一会儿（2、4、8 秒）再问收到哪儿了，从那儿接着传；问的时候也断着就原处再试
        await wait(1000 * 2 ** tries);
        try {
          const q = await get(at, { method: 'POST', headers: { 'Content-Length': '0', 'X-Goog-Upload-Command': 'query' } });
          if (q.ok) from = Number(q.headers.get('x-goog-upload-size-received')) || 0;
        } catch { /* 还断着 */ }
      }
    } finally { await fh.close(); }
  }

  // 仅在 batchCreate 已确认写入指定相册、返回旧文件名时，允许用条目读取权限补充判断。
  async function checkDedup(item) {
    try {
      const one = await api(`${API}/mediaItems/${encodeURIComponent(item.id)}`);
      if (one.id === item.id && videoStatus(one) === 'FAILED') return failed(one);
    } catch (e) {
      const denied = e.httpStatus === 403 && e.googleStatus === 'PERMISSION_DENIED' && e.reasons.every(r => r === 'forbidden');
      const hidden = e.httpStatus === 404 && e.googleStatus === 'NOT_FOUND' && e.reasons.length === 0;
      if (denied || hidden) {
        // 只读接口也会把非应用创建的条目报成找不到；写入确认才是核验依据。
        return { item, ready: true, processing: videoStatus(item) === 'PROCESSING', verification: 'batch_create' };
      }
      if (e.httpStatus === 404) return null;
      throw e;
    }
    return null;
  }

  // 相册查询优先；能读取的条目仍需在目标相册出现。
  async function settle(albumId, id, limit = 2 * 60e3, dedup = null) {
    if (videoStatus(dedup) === 'FAILED') return failed(dedup);
    const until = Date.now() + limit;
    for (;;) {
      const it = (await items(albumId)).find(x => x.id === id);
      const st = videoStatus(it);
      if (st === 'FAILED') return failed(it);
      if (it) return { item: it, ready: true, processing: !!it.mediaMetadata?.video && st !== 'READY' };
      if (dedup) {
        const checked = await checkDedup(dedup);
        if (checked) return checked;
        dedup = null;
      }
      if (Date.now() >= until) return { item: null, ready: false, error: '相册里还没看到' };
      await wait(15e3);
    }
  }

  const sha256Of = text => /(?:^|\s)sha256:([0-9a-f]{64})(?:\s|$)/i.exec(String(text || ''))?.[1]?.toLowerCase() || '';

  // 传一个文件进相册：相册里已经有同名的就不再传（force 才再传一份）；name 是相册里的文件名（默认本地文件名），
  // 给了 description 的，同名还得说明一样才算已经传过（不同视频的原片可能同名）；若说明里带 64 位 sha256 且相册已有同哈希条目也直接复用。
  // 去重条目可能保留旧文件名；相册查询优先，受限条目使用针对该相册的写入确认。
  async function backup(file, { title = ALBUM, force = false, description = '', name = path.basename(file), receipts = [], limit } = {}) {
    const size = (await stat(file)).size;
    const a = await album(title);
    const wantSha = sha256Of(description);
    const existing = await items(a.id);
    const old = existing.find(x => (x.filename === name && (!description || x.description === description)) || (wantSha && sha256Of(x.description) === wantSha));
    if (old && !force) {
      const s = await settle(a.id, old.id, limit);
      return { status: s.ready ? 'verified' : 'uploaded', already: true, album: a.title, albumUrl: a.productUrl, id: old.id, url: old.productUrl, name: old.filename || name, size, ready: s.ready, processing: !!s.processing, error: s.error || '' };
    }
    const result = (item, s, already) => {
      const deduped = Boolean(s.ready && item.filename && s.item?.filename === item.filename && item.filename !== name);
      const ok = Boolean(s.ready && (s.item?.filename === name || deduped));
      return { status: ok ? 'verified' : 'uploaded', already, ...(deduped || s.verification ? { deduped: true } : {}),
        ...(s.verification ? { verification: s.verification } : {}), album: a.title, albumId: a.id, albumUrl: a.productUrl,
        id: item.id, url: item.productUrl, name: s.item?.filename || name, size, ready: ok, processing: !!s.processing,
        error: s.error || (s.ready && !ok ? '相册里的文件名对不上' : '') };
    };
    // 调用方按本地内容哈希筛过历史回执，这里再匹配相册 ID。
    const receipt = !force && receipts.find(r => r.albumId === a.id && r.item?.id && r.item.filename);
    if (receipt) {
      const s = await settle(a.id, receipt.item.id, 0, receipt.item);
      if (s.item) return result(receipt.item, s, true);
    }
    const token = await bytes(file, size, name);
    const j = await api(`${API}/mediaItems:batchCreate`, { method: 'POST', body: JSON.stringify({ albumId: a.id, newMediaItems: [{ description, simpleMediaItem: { uploadToken: token, fileName: name } }] }) });
    const res = j.newMediaItemResults?.[0], item = res?.mediaItem;
    if (j.newMediaItemResults?.length !== 1 || (res?.status?.code ?? 0) !== 0 || typeof item?.id !== 'string' || !item.id.trim() ||
        (res.uploadToken != null && res.uploadToken !== token)) {
      throw new Error(`Photos 没确认写入条目：${res?.status?.message || '结果不完整'}`);
    }
    const s = videoStatus(item) === 'FAILED' ? failed(item) : await settle(a.id, item.id, limit, item.filename && item.filename !== name ? item : null);
    return result(item, s, false);
  }

  return { album, items, backup };
}
