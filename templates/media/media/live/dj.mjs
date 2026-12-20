// DJ 台：一个框，能贴图片、贴链接。贴图只有一种方式——主播把图片粘贴进来（复制的图、截图；从访达拖进来的图片文件也是同一份数据），服务存到运行目录 dj/（不进 Git），点「上屏」贴到 OBS 里叠在人前面的那一层（wall.js 的贴图），可以挡住脸。
// 图用过就删：目录里只留正在屏上的那一张和刚贴进来、还没上屏的那一张；换上别的、撤下、服务重开，原来的就删掉。
// YouTube 视频（链接贴进同一个框，上屏播放，在直播台上控制进度）：只收 YouTube 的链接，用 YouTube 官方的嵌入播放器在前景那一层放（不下载——下载 YouTube 的视频违反它的使用条款，
// 嵌入播放是它允许的）。往外发的只有两样：问 YouTube 公开的 oEmbed 这个视频叫什么，取它的封面小图（直播台的页面只许从本机取图，由这里转一手）。别的链接不取、网页不截，音频不收。
// 进度：直播台拖进度条、暂停、继续 → 这里记一条命令（seq 加一）→ 前景页面照着让播放器跳过去 / 停 / 放；前景页面每秒把播到哪儿报回来（tick），直播台的进度条照着走。
// 版权：别人的图、视频在直播里放，版权方照样可能投诉（YouTube 直播会被 Content ID 静音、下架、给频道记警告，别的平台可能判搬运）。
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink, rename, open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';

const LIMIT = 40e6;   // 一张图最大多少字节
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
export const TYPES = Object.fromEntries(Object.entries(EXT).map(([type, ext]) => [ext, type]));
TYPES.jpeg = 'image/jpeg';
export const FILE = /^[\w-]{1,64}\.(jpg|png|gif|webp)$/;
const ONLY = '只收图片、图片链接和 YouTube 链接';
// 图片链接：地址以图片的扩展名结尾（后面可以带 ? 参数）
export const IMAGE_URL = /^https?:\/\/[^\s/]+\/\S*\.(png|jpe?g|gif|webp|avif)(\?\S*)?$/i;
const clip = (text, n = 120) => String(text ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
// YouTube 链接里的视频号（11 位）：watch?v=、youtu.be/、shorts/、live/、embed/ 都认
export const youtubeId = url => { try { const u = new URL(String(url).trim()); if (/(^|\.)youtu\.be$/.test(u.hostname)) return /^[\w-]{11}$/.test(u.pathname.slice(1, 12)) ? u.pathname.slice(1, 12) : ''; if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname)) { const v = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/) || [])[1] || ''; return /^[\w-]{11}$/.test(v) ? v : ''; } } catch { /* 不是地址 */ } return ''; };
const UA = 'CupcatMindWhisperer/1.0 (live DJ panel)';
// 视频的音量（0～100，交给 YouTube 播放器）：默认很小，垫在人声下面当背景；主播在直播台上拖着改，改完记住。
// 按满音量放的话，歌会把说话全盖住，观众听不见主播。
export const VOLUME = { first: 15, max: 100 };
export const volumeOf = n => Number.isFinite(Number(n)) ? Math.min(VOLUME.max, Math.max(0, Math.round(Number(n)))) : VOLUME.first;

export function createDj({ dir, onChange = () => {}, fetchImpl = globalThis.fetch, now = () => Date.now(), volume: startVolume } = {}) {
  const items = new Map(), thumbs = new Map();
  let visual = null, error = '', seq = 0, volume = volumeOf(startVolume);
  const remember = item => { items.delete(item.id); items.set(item.id, item); while (items.size > 400) items.delete(items.keys().next().value); return item; };
  const outward = item => { const { file, ...rest } = item; return file ? { ...rest, url: `/dj/${file}` } : { ...rest }; };   // url：直播台拿它预览（YouTube 的没有本机文件）

  // 删掉除了正在屏上的、和 keep 这一张以外的图（还有没写完的 .part）
  async function prune(keep = '') {
    for (const name of await readdir(dir).catch(() => [])) if ((FILE.test(name) || name.endsWith('.part')) && name !== visual?.file && name !== keep) await unlink(path.join(dir, name)).catch(() => {});
  }
  const ready = prune();
  // 粘贴进来的图片：存进来，之后点「上屏」才贴。
  async function put({ name, type, body }) {
    type = String(type || '').split(';')[0].trim().toLowerCase();
    if (!EXT[type]) throw new Error(ONLY);
    await mkdir(dir, { recursive: true });
    const id = `local-${randomUUID().slice(0, 18)}`, file = `${id}.${EXT[type]}`, tmp = path.join(dir, `${randomUUID()}.part`), handle = await open(tmp, 'w');
    let got = 0;
    try { for await (const chunk of body) { got += chunk.length; if (got > LIMIT) throw new Error('图太大'); await handle.write(chunk); } }
    catch (e) { await handle.close(); await unlink(tmp).catch(() => {}); throw e; }
    await handle.close(); await rename(tmp, path.join(dir, file)); await prune(file);
    return outward(remember({ id, kind: 'image', title: clip(String(name || '').replace(/\.\w+$/, ''), 80) || '贴进来的图片', local: true, file }));
  }
  // 贴进来的 YouTube 链接：问 oEmbed 要标题、作者（问不到就叫“YouTube 视频”），封面走本机转一手。之后点「上屏」才放。
  async function link(url) {
    const vid = youtubeId(url);
    if (!vid && IMAGE_URL.test(String(url).trim())) return grab(String(url).trim());
    if (!vid) throw new Error(ONLY);
    let title = '', author = '';
    try {
      const res = await fetchImpl(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${vid}`)}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
      if (res.ok) { const j = await res.json(); title = clip(j.title, 100); author = clip(j.author_name, 60); }
    } catch { /* 问不到标题照样能放 */ }
    return outward(remember({ id: `yt-${vid}`, kind: 'youtube', vid, title: title || 'YouTube 视频', author, thumb: `/api/dj/thumb?v=${vid}` }));
  }
  // 贴进来的图片链接：把图取回本机存下，之后和贴进来的图片一样
  async function grab(url) {
    let res;
    try { res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) }); } catch { throw new Error('这张图取不到'); }
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !EXT[type]) throw new Error('这个链接不是图片');
    let name = ''; try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { /* 名字怪就不要了 */ }
    return put({ name, type, body: [Buffer.from(await res.arrayBuffer())] });
  }
  // 封面小图：YouTube 的 hqdefault，取过的记在内存里（最多 50 张）
  async function thumb(vid) {
    if (!/^[\w-]{11}$/.test(vid)) throw new Error('没有这个视频');
    if (thumbs.has(vid)) return thumbs.get(vid);
    const res = await fetchImpl(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('取不到封面');
    const body = Buffer.from(await res.arrayBuffer());
    thumbs.set(vid, body); while (thumbs.size > 50) thumbs.delete(thumbs.keys().next().value);
    return body;
  }
  // 前景上同时只放一样（一张图或一个视频）；再上一样就换掉，撤下就没有。
  async function play(id) {
    const item = items.get(id);
    if (item?.kind === 'youtube') { error = ''; visual = { ...outward(item), at: 0, paused: false, seq: ++seq, pos: 0, dur: 0, posAt: now(), volume }; onChange(); void prune(); return 'visual'; }
    if (!item || !(await stat(path.join(dir, item.file)).catch(() => null))) { error = '这张图已经不在了，再贴一次'; onChange(); throw new Error(error); }
    error = ''; visual = outward(item); visual.file = item.file; onChange(); void prune(); return 'visual';
  }
  function stop() { if (!visual) return; visual = null; onChange(); void prune(); }
  // 直播台控制正在放的视频：seek 跳到第几秒、pause 暂停、resume 继续。seq 加一，前景页面见了就照做。
  // volume 改音量：没在放也能改（下一个视频照这个音量放），不改 seq（前景页面不跳进度，只调音量）。
  function control(op, t) {
    if (op === 'volume') { volume = volumeOf(t); if (visual?.kind === 'youtube') visual = { ...visual, volume }; onChange(); return; }
    if (visual?.kind !== 'youtube') throw new Error('现在没在放视频');
    if (op === 'seek') { const at = Math.max(0, Number(t) || 0); visual = { ...visual, at, pos: at, posAt: now(), seq: ++seq }; }
    else if (op === 'pause' || op === 'resume') { const pos = visual.paused ? visual.pos : visual.pos + (now() - visual.posAt) / 1000; visual = { ...visual, paused: op === 'pause', at: pos, pos, posAt: now(), seq: ++seq }; }
    // hide / show：后台播放（画面上透明、照常播放，回来再显示）：只改画面上看不看得见，视频照放、声音照进直播，不改 seq
    else if (op === 'hide' || op === 'show') visual = { ...visual, hidden: op === 'hide' };
    else throw new Error('不支持的操作');
    onChange();
  }
  // 前景页面报回来的：播到第几秒、一共多长、停着没有、播放器实际的音量（不改 seq，只给直播台的进度条用）
  // heard：播放器自己说的音量，静音着算 0；没报就不动。直播台拿它确认音量真的调下去了。
  function tick({ vid, t, dur, paused, volume: real, muted }) {
    if (visual?.kind !== 'youtube' || vid !== visual.vid) return;
    const pos = Number(t), total = Number(dur);
    if (!Number.isFinite(pos)) return;
    const heard = muted === true ? 0 : Number.isFinite(Number(real)) && real != null ? volumeOf(real) : visual.heard;
    visual = { ...visual, pos, dur: Number.isFinite(total) && total > 0 ? total : visual.dur, posAt: now(), playing: !paused, ...(heard == null ? {} : { heard }) };
    onChange();
  }
  const show = t => t && (({ file, ...rest }) => rest)(t);
  return {
    dir, ready, put, link, thumb, play, stop, control, tick,
    file: name => FILE.test(name) ? path.join(dir, name) : null,
    view: () => ({ visual: show(visual), error, volume }),
    close() {},
  };
}

// 本机文件按请求的范围给（视频要能拖进度、浏览器要先读文件尾）。
export async function sendFile(req, res, file, kind) {
  let info; try { info = await stat(file); } catch { res.writeHead(404); return res.end(); }
  const type = kind || TYPES[path.extname(file).slice(1)] || 'application/octet-stream', range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  // 每次都问一下变没变（no-cache + Last-Modified）：换了背景图、视频，OBS 里的网页马上拿到新的；没变就回 304，不重传
  // （不然换了背景图，OBS 还拿着缓存里的旧图，版面却照新图摆，整个就乱了）
  const modified = info.mtime.toUTCString(), head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Last-Modified': modified, 'X-Content-Type-Options': 'nosniff' };
  if (req.headers['if-modified-since'] && !req.headers.range && Math.floor(info.mtimeMs / 1000) <= Math.floor(Date.parse(req.headers['if-modified-since']) / 1000)) { res.writeHead(304, head); return res.end(); }
  const pipe = opts => { const s = createReadStream(file, opts); s.on('error', () => { if (!res.headersSent) res.writeHead(404); res.end(); }); res.on('close', () => s.destroy()); s.pipe(res); };
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : info.size - Number(range[2]), end = range[1] && range[2] ? Number(range[2]) : info.size - 1;
    start = Math.max(0, start); end = Math.min(info.size - 1, end);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
    return pipe({ start, end });
  }
  res.writeHead(200, { ...head, 'Content-Length': info.size });
  pipe();
}
