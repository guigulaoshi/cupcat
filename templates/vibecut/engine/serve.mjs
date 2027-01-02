// 剪辑的页面和核心库怎么送给浏览器：/vibecut/ 是页面，/vibecut/web/* 和 /vibecut/core/* 是脚本和样式，只送这两个目录里的文件；/vibecut/file 送工程引用的素材（handleFile），/vibecut/thumbs 送素材的缩略图拼图（handleThumbs），/vibecut/wave 送素材的波形（handleWave）；
// /vibecut/doc 读写工程文件、/vibecut/watch 盯着工程文件和锁（handleDoc）；/vibecut/deliver 和 /vibecut/cover 送这支视频的封面和文案，/vibecut/final 送这一版导出的成片（handleDeliver）。
// 自媒体服务和测试里的假服务都用这一个 handle。
import { lstat, readFile, stat, mkdir, writeFile, realpath } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import os from 'node:os';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromOtio, toOtio } from './core/otio.mjs';
import { cspOf, hostPage } from './core/graphic-host.mjs';
import { FILE_URL, SCHEMA_V1 } from './core/graphics.mjs';
import { writeDoc, lockState, revOf, StaleError, LockedError } from './store.mjs';
import { finalPath, readFinal, whole } from './tools/deliver.mjs';
import { HDR_VERSION, TO_JPEG, hdrOf, sdrOf } from './tools/hdr.mjs';
import { fileOf, nativePath, renameRetry } from './tools/portable.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const DIRS = ['web', 'core'];
// 自己写的内容安全策略会盖掉服务给的那份（谁能嵌这一页）：接在后面一起写
const withFrame = (res, csp) => [csp, res.getHeader('Content-Security-Policy')].filter(Boolean).join('; ');
// 用户的图片：SVG 直接打开时里面的脚本不许跑
const IMAGE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

// 是剪辑的地址就送出去、回 true；不是回 false。/vibecut/file 要先交给 handleFile，这里不送素材
export async function handle(req, res, url) {
  if (req.method !== 'GET' || !url.pathname.startsWith('/vibecut/')) return false;
  if (GRAPHIC.test(url.pathname)) return serveGraphic(req, res, url);
  let rel = 'web/index.html';
  if (url.pathname !== '/vibecut/') {
    try { rel = decodeURIComponent(url.pathname.slice('/vibecut/'.length)); } catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('地址写错了'); return true; }
  }
  const file = path.resolve(ROOT, rel);
  const type = TYPES[path.extname(file)];
  if (!type || !DIRS.some(d => file.startsWith(path.join(ROOT, d) + path.sep))) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('没有这个文件'); return true; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('没有这个文件'); }
  return true;
}

const MEDIA_TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif' };
// 页面要放的素材：/vibecut/file?path=<本机路径>。allowed(路径) 由调用的服务给（只放工程里引用的素材）；支持 Range，<video> 才能跳着看
// 只认本机地址来的请求（Host 是 127.0.0.1、localhost、[::1]）：别的网站借 DNS 重绑定冒充本机来读文件、改工程的，一律不理
const LOOPBACK = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i;
export const fromHere = req => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host || '') && (!req.socket?.remoteAddress || LOOPBACK.test(req.socket.remoteAddress));
// 读素材和工程推送是页面从本机另一个名字（127.0.0.1 ↔ localhost）来读的（web/preview.js 的 side）：本机页面来的放行跨地址
const cors = req => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.origin || '') ? { 'Access-Control-Allow-Origin': req.headers.origin, Vary: 'Origin' } : { Vary: 'Origin' };
const refuse = res => { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('只给本机用'); return true; };

export async function handleFile(req, res, url, allowed) {
  if (req.method !== 'GET' || url.pathname !== '/vibecut/file') return false;
  if (!fromHere(req)) return refuse(res);
  const file = nativePath(url.searchParams.get('path'));
  const open = cors(req);
  if (!path.isAbsolute(file) || !(await allowed(file))) { if (!res.destroyed && !res.writableEnded) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...open }); res.end('没有这个文件'); } return true; }
  let size;
  try { size = (await stat(file)).size; } catch { if (!res.destroyed && !res.writableEnded) { res.writeHead(404, open); res.end(); } return true; }
  if (res.destroyed || res.writableEnded) return true;
  return sendRange(req, res, file, size, open);
}
// 送一个文件，支持 Range
function sendRange(req, res, file, size, open = {}) {
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  open = { ...open, 'X-Content-Type-Options': 'nosniff', ...(type === 'image/svg+xml' ? { 'Content-Security-Policy': withFrame(res, IMAGE_CSP) } : {}) };
  // 看不懂的 Range（bytes=-、bytes=5-2）照规范不管它，送整个文件；读文件出错、浏览器中途断开都把读流关掉
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let range = null;
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), stop = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (!(m[1] && m[2] && Number(m[2]) < Number(m[1]))) range = { start, stop };
  }
  if (range && (range.start >= size || range.start > range.stop)) { res.writeHead(416, { 'Content-Range': `bytes */${size}`, ...open }); res.end(); return true; }
  if (range) res.writeHead(206, { 'Content-Type': type, 'Content-Length': range.stop - range.start + 1, 'Content-Range': `bytes ${range.start}-${range.stop}/${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...open });
  else res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...open });
  if (!res.destroyed) pipeline(createReadStream(file, range ? { start: range.start, end: range.stop } : {}), res, () => {});
  return true;
}

// HTML 动画（GRAPHICS.md）怎么送：
//   /vibecut/graphic?doc=<工程的本机路径>&at=<工程里写的地址>   清单：转到下面那个带口令的地址；参数里的图片：原样送
//   /vibecut/graphic/<口令>/                               放这个动画的那一页（core/graphic-host.mjs）
//   /vibecut/graphic/<口令>/<包里的文件>                     包里的文件
// 动画关在隔离的框里，来源是空的、不带 Cookie，所以它读自己的文件靠地址里的口令认：口令是随机密钥算出来的，猜不到，只管得到这一个包、只能读。
const GRAPHIC = /^\/vibecut\/graphic\/([0-9a-f]{64})\/(.*)$/;
const graphicKey = randomBytes(32), graphicDirs = new Map();
const PACKAGE_TYPES = { ...TYPES, ...MEDIA_TYPES, '.avif': 'image/avif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.glsl': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream' };
// 清单的本机路径 → 放它的那一页的地址
// small：给手机的，包里的大图换成小文件送（tools/small-images.mjs），写工程文件所在的目录，小文件存在它的缓存里
export function graphicPath(manifestFile, { small = '' } = {}) {
  const token = createHmac('sha256', graphicKey).update(`${small ? `${small}\n` : ''}${manifestFile}`).digest('hex');
  graphicDirs.delete(token); graphicDirs.set(token, { file: manifestFile, small });   // 最近用的在后面
  if (graphicDirs.size > 500) graphicDirs.delete(graphicDirs.keys().next().value);
  return `/vibecut/graphic/${token}/`;
}
// 小文件做好了就送它；还没做的边做边等一会儿，做不完、做不成的先送原图。回 [文件, 类型]
const SMALL_WAIT_MS = 6000;
async function lighter(file, type, home) {
  const { BIG, canShrink, smallOf } = await import('./tools/small-images.mjs');   // 用到才载入
  if (!canShrink(file) || (await stat(file)).size < BIG) return [file, type];
  let timer; const got = await Promise.race([smallOf(file, home).catch(e => { console.error('动画的图没压成小的，先送原图：', e.message); return ''; }), new Promise(r => { timer = setTimeout(() => r(''), SMALL_WAIT_MS); })]);
  clearTimeout(timer);
  return got ? [got, 'image/webp'] : [file, type];
}
const plain = (res, code, why) => { if (!res.destroyed && !res.writableEnded) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(why); } return true; };
async function serveGraphic(req, res, url) {
  const m = GRAPHIC.exec(url.pathname), hit = m && graphicDirs.get(m[1]), file = hit?.file;
  if (!file) return plain(res, 404, '没有这个文件');
  const dir = path.dirname(file);
  if (!m[2]) {
    let manifest;
    try { manifest = JSON.parse(await readFile(file, 'utf8')); } catch { return plain(res, 404, '没有这个动画'); }
    // 浏览器那头看到的地址：经平台转发来的由平台写明（x-catbox-base），不然就是 Host
    const from = /^https?:\/\/[^\s;,'"]+$/.test(req.headers['x-catbox-base'] || '') ? req.headers['x-catbox-base'] : `http://${req.headers.host}`;
    if (res.destroyed) return true;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': withFrame(res, cspOf(`${from}/vibecut/graphic/${m[1]}/`)) });
    res.end(manifest.$schema === SCHEMA_V1 ? hostPage(path.posix.normalize(String(manifest.main))) : '<!doctype html><script>parent.postMessage({ vibecutGraphic: 1, error: "不是 OGraf v1 的动画" }, "*")</script>');
    return true;
  }
  let rel;
  try { rel = decodeURIComponent(m[2]); } catch { return plain(res, 404, '没有这个文件'); }
  const at = path.resolve(dir, rel); let type = PACKAGE_TYPES[path.extname(at).toLowerCase()] || 'application/octet-stream', from = at;
  // 只送包里的普通文件：不跟符号链接，按真实位置核对
  try {
    if (/[\\\0]/.test(rel) || !at.startsWith(dir + path.sep) || !(await lstat(at)).isFile() || (await realpath(at)).normalize('NFC') !== at.normalize('NFC')) return plain(res, 404, '没有这个文件');
    if (hit.small) [from, type] = await lighter(at, type, hit.small);
    const body = await readFile(from);
    if (res.destroyed || res.writableEnded) return true;
    // 来源是空的：脚本模块、字体、fetch 都要放行跨来源；网页直接打开也一样关着
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': withFrame(res, "sandbox; default-src 'none'") });
    res.end(body);
  } catch { return plain(res, 404, '没有这个文件'); }
  return true;
}
// 工程里写的地址送出去：doc 是工程的本机路径
export async function sendGraphic(res, doc, at, { small = false } = {}) {
  const { resolveUrl } = await import('./tools/graphics.mjs');   // 用到才载入
  const file = await resolveUrl(doc, at), home = small ? path.dirname(path.resolve(doc)) : '';
  if (!file) return plain(res, 404, '没有这个文件');
  if (file.endsWith('.ograf.json')) { if (!res.destroyed) { res.writeHead(302, { Location: graphicPath(file, { small: home }), 'Cache-Control': 'no-store' }); res.end(); } return true; }
  let type = MEDIA_TYPES[path.extname(file).toLowerCase()], from = file;
  if (!FILE_URL.test(at) || !type?.startsWith('image/')) return plain(res, 404, '没有这个文件');
  if (home) [from, type] = await lighter(file, type, home);
  const body = await readFile(from);
  if (res.destroyed) return true;
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': withFrame(res, IMAGE_CSP) });
  res.end(body);
  return true;
}
export async function handleGraphic(req, res, url, allowed) {
  if (req.method !== 'GET' || url.pathname !== '/vibecut/graphic') return false;
  if (!fromHere(req)) return refuse(res);
  const doc = nativePath(url.searchParams.get('doc'));
  if (!path.isAbsolute(doc) || !(await allowed(doc))) return plain(res, 404, '没有这个工程');
  return sendGraphic(res, doc, url.searchParams.get('at') || '');
}

// 工程里引用的素材在本机的路径（给 handleFile 的 allowed 用），照这个系统的写法；页面、猫窝拼来的地址进门时也先换成这个写法（nativePath）
export function mediaPaths(p) {
  const out = new Set();
  for (const m of Object.values(p.media)) {
    const file = fileOf(m?.url);   // 地址写坏的那一条是 null，不连累别的素材
    if (file) out.add(file);
  }
  return out;
}

// 缩略图拼图：/vibecut/thumbs?path=<本机路径>&step=<几秒一张>&w=<一张多宽>&h=<一张多高>。每 step 秒取一张，一行 THUMB_COLS 张往下排，
// 第 i 张是素材第 i×step 秒那一帧；五分钟以上的素材只解关键帧（快，取到的是那一秒之前最近的关键帧）。最多 THUMB_MOST 张。
// 做好的存在系统临时目录（按文件、大小、修改时间和参数），下次直接送
export const THUMB_COLS = 20, THUMB_MOST = 1000;
const making = new Map();
export async function handleThumbs(req, res, url, allowed) {
  if (req.method !== 'GET' || url.pathname !== '/vibecut/thumbs') return false;
  if (!fromHere(req)) return refuse(res);
  if (url.searchParams.has('box')) return handleFace(req, res, url, allowed);
  const file = nativePath(url.searchParams.get('path')), step = Number(url.searchParams.get('step')), w = Number(url.searchParams.get('w')), h = Number(url.searchParams.get('h'));
  const bad = () => { if (!res.destroyed && !res.writableEnded) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('没有这个文件'); } return true; };
  if (!path.isAbsolute(file) || !(step > 0) || !(Number.isInteger(w) && w > 0 && w <= 512) || !(Number.isInteger(h) && h > 0 && h <= 512) || !(await allowed(file))) return bad();
  let info;
  try { info = await stat(file); } catch { return bad(); }
  const dir = path.join(os.tmpdir(), 'vibecut-thumbs'), key = createHash('sha1').update(JSON.stringify([file, info.size, info.mtimeMs, step, w, h, TO_JPEG, ...(await hdrOf(file) ? ['hdr', HDR_VERSION] : [])])).digest('hex');
  const out = path.join(dir, `${key}.jpg`);
  try {
    await stat(out);
  } catch {
    if (!making.has(key)) making.set(key, sprite(file, out, step, w, h).finally(() => making.delete(key)));
    try { await making.get(key); } catch { return bad(); }
  }
  if (res.destroyed || res.writableEnded) return true;
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
  if (!res.destroyed) pipeline(createReadStream(out), res, () => {});
  return true;
}
// 一张脸的小图：&at=<第几秒>&box=<x,y,边长>（像素），96 见方
async function handleFace(req, res, url, allowed) {
  const file = nativePath(url.searchParams.get('path')), at = Number(url.searchParams.get('at')), box = String(url.searchParams.get('box')).split(',').map(Number);
  const bad = () => { if (!res.destroyed && !res.writableEnded) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('没有这个文件'); } return true; };
  if (!path.isAbsolute(file) || !(at >= 0) || box.length !== 3 || !box.every(v => Number.isInteger(v) && v >= 0) || !box[2] || !(await allowed(file))) return bad();
  try {
    const info = await stat(file), key = createHash('sha1').update(JSON.stringify(['face', file, info.size, info.mtimeMs, at, box, TO_JPEG, ...(await hdrOf(file) ? ['hdr', HDR_VERSION] : [])])).digest('hex'), out = path.join(os.tmpdir(), 'vibecut-thumbs', `${key}.jpg`);
    if (!(await stat(out).catch(() => null))) {
      if (!making.has(key)) making.set(key, (async () => { await mkdir(path.dirname(out), { recursive: true }); await run(process.env.VIBECUT_FFMPEG || 'ffmpeg', ['-y', '-v', 'error', ...(at ? ['-ss', String(at)] : []), '-i', file, '-frames:v', '1', '-vf', [`crop=${box[2]}:${box[2]}:${box[0]}:${box[1]}`, 'scale=96:96', ...await sdrOf(file), TO_JPEG].join(','), `${out}.part.jpg`]); await renameRetry(`${out}.part.jpg`, out); })().finally(() => making.delete(key)));
      await making.get(key);
    }
    const body = await readFile(out);
    if (res.destroyed || res.writableEnded) return true;
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=86400' });
    res.end(body);
  } catch { return bad(); }
  return true;
}
const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 24, windowsHide: true }, (e, stdout) => e ? reject(e) : resolve(stdout)));
async function sprite(file, out, step, w, h) {
  await mkdir(path.dirname(out), { recursive: true });
  const seconds = Number(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])) || step;
  const n = Math.max(1, Math.ceil(seconds / step)), rows = Math.ceil(n / THUMB_COLS), part = `${out}.part.jpg`;
  if (n > THUMB_MOST) throw new Error('张数太多');
  await run('ffmpeg', ['-y', '-v', 'error', ...(seconds > 300 ? ['-skip_frame', 'nokey'] : []), '-i', file, '-an', '-vf', `fps=1/${step}:round=down,scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},${[...await sdrOf(file), `tile=${THUMB_COLS}x${rows}`, TO_JPEG].join(',')}`, '-frames:v', '1', '-q:v', '5', part]);
  await renameRetry(part, out);
}

// 波形：/vibecut/wave?path=<本机路径>。回一串字节，每 1/WAVE_RATE 秒一个，是那一小段声音最响处（0 到 255，线性）；没有声音的回 404。
// 做好的存在系统临时目录（按文件、大小、修改时间），下次直接送
export const WAVE_RATE = 100;
const WAVE_HZ = 8000;
export async function handleWave(req, res, url, allowed) {
  if (req.method !== 'GET' || url.pathname !== '/vibecut/wave') return false;
  if (!fromHere(req)) return refuse(res);
  const file = nativePath(url.searchParams.get('path'));
  const bad = () => { if (!res.destroyed && !res.writableEnded) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('没有声音'); } return true; };
  if (!path.isAbsolute(file) || !(await allowed(file))) return bad();
  let info;
  try { info = await stat(file); } catch { return bad(); }
  const key = createHash('sha1').update(JSON.stringify(['wave', file, info.size, info.mtimeMs, WAVE_RATE])).digest('hex'), out = path.join(os.tmpdir(), 'vibecut-wave', `${key}.bin`);
  try {
    await stat(out);
  } catch {
    if (!making.has(key)) making.set(key, peaks(file, out).finally(() => making.delete(key)));
    try { await making.get(key); } catch { return bad(); }
  }
  if (res.destroyed || res.writableEnded) return true;
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-cache' });
  if (!res.destroyed) pipeline(createReadStream(out), res, () => {});
  return true;
}
// 边解边算（长录像不整段放进内存）；从素材第 0 秒算起（声音晚开头的前面补静音）。ffmpeg 的报错不接（坏文件报错多了会卡住）
function peaks(file, out) {
  return new Promise((resolve, reject) => {
    const per = WAVE_HZ / WAVE_RATE, bytes = [], ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-af', `aresample=${WAVE_HZ}:async=1:first_pts=0`, '-ac', '1', '-f', 's16le', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let peak = 0, n = 0, odd = null;
    ff.stdout.on('data', chunk => {
      if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null; }
      const whole = chunk.length & ~1;
      if (whole < chunk.length) odd = chunk.subarray(whole);
      for (let i = 0; i < whole; i += 2) {
        const v = Math.abs(chunk.readInt16LE(i));
        if (v > peak) peak = v;
        if (++n === per) { bytes.push(Math.min(255, Math.round(peak / 128))); peak = 0; n = 0; }
      }
    });
    ff.on('error', reject);
    ff.on('close', async code => {
      if (n) bytes.push(Math.min(255, Math.round(peak / 128)));
      if (code !== 0 || !bytes.length) return reject(new Error('读不出声音'));
      try {
        await mkdir(path.dirname(out), { recursive: true });
        await writeFile(`${out}.part`, Buffer.from(bytes));
        await renameRetry(`${out}.part`, out);
        resolve();
      } catch (e) { reject(e); }
    });
  });
}

// 工程文件（唯一的原本，见 store.mjs）。allowed(路径) 由调用的服务给。
//   GET /vibecut/doc?path=<工程>    回文件原文，ETag 是版本，X-Vibecut-Lock 是谁锁着（没锁是空的）
//   PUT /vibecut/doc?path=<工程>    界面存一步：If-Match 带读到时的版本。文件被别人改过回 409，Agent 正在改回 423，都不写
//   GET /vibecut/watch?path=<工程>  一直连着（SSE）：版本或者锁一变就发一条 { rev, lock }
// 界面存的工程不许引用文件里原来没有的本机素材（加素材走 Agent 的命令行）：素材能不能读是按工程里引用的放行的，不能让存一步就放开别的文件。
// X-Vibecut-Lock 是锁着的人的名字（URL 编码过）
const WATCH_MS = 250, DOC_MAX = 64 << 20;
export async function handleDoc(req, res, url, allowed) {
  if (url.pathname !== '/vibecut/doc' && url.pathname !== '/vibecut/watch') return false;
  if (!fromHere(req)) return refuse(res);
  const file = nativePath(url.searchParams.get('path'));
  const open = url.pathname === '/vibecut/watch' ? cors(req) : {};
  const say = (code, body, type = 'text/plain; charset=utf-8', more = {}) => { if (res.destroyed || res.writableEnded) return true; res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...open, ...more }); res.end(body); return true; };
  if (!path.isAbsolute(file) || !(await allowed(file))) return say(404, '没有这个工程');
  const state = async () => {
    const text = await readFile(file, 'utf8').catch(() => null), lock = await lockState(file);
    return { text, rev: text == null ? null : revOf(text), lock: lock ? lock.who : null, doing: lock?.what || '' };
  };
  if (url.pathname === '/vibecut/watch') {
    if (req.method !== 'GET') return say(405, '只能读');
    if (res.destroyed || res.writableEnded) return true;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...open });
    let last = '', seen = '', beat = 0, timer = null, closed = false;
    req.on('close', () => { closed = true; clearInterval(timer); });
    const tick = async () => {
      // 文件没动过（大小、修改时间一样）就不重新算版本，只看锁
      const info = await stat(file).catch(() => null), mark = info ? `${info.size}:${info.mtimeMs}` : '';
      if (mark !== seen || !tick.rev) { seen = mark; tick.rev = (await state()).rev; }
      const lock = await lockState(file), now = JSON.stringify({ rev: tick.rev, lock: lock ? lock.who : null, doing: lock?.what || '' });
      if (closed || res.destroyed || res.writableEnded) return;
      if (now !== last) { last = now; res.write(`data: ${now}\n\n`); } else if (++beat % 60 === 0) res.write(': 还连着\n\n');
    };
    await tick().catch(() => {});
    if (!closed) timer = setInterval(() => tick().catch(() => {}), WATCH_MS);
    return true;
  }
  if (req.method === 'GET') {
    const now = await state();
    if (now.text == null) return say(404, '没有这个工程');
    // 动画在素材表里缺的信息补上再给：预览和导出照同一份画
    if (now.text.includes('"OGraf"')) now.text = await (async () => { const p = fromOtio(JSON.parse(now.text)); if (!Object.values(p.media).some(m => m.graphic && !m.graphicId)) return now.text; const { fillIndex } = await import('./tools/graphics.mjs'); return JSON.stringify(toOtio(await fillIndex(file, p))); })().catch(() => now.text);
    return say(200, now.text, 'application/json; charset=utf-8', { ETag: now.rev, 'X-Vibecut-Lock': encodeURIComponent(now.lock || ''), 'X-Vibecut-Doing': encodeURIComponent(now.doing || '') });
  }
  if (req.method !== 'PUT') return say(405, '只能读和存');
  const chunks = [];
  let size = 0;
  // 传到一半断了（页面关了、刷新了）：什么都不写
  try { for await (const c of req) { size += c.length; if (size > DOC_MAX) return say(413, '工程太大'); chunks.push(c); } } catch { return true; }
  let project;
  try { project = fromOtio(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { return say(400, `工程读不懂：${error.message}`); }
  const before = await readFile(file, 'utf8').then(text => mediaPaths(fromOtio(JSON.parse(text)))).catch(() => new Set());
  if ([...mediaPaths(project)].some(f => !before.has(f))) return say(400, '界面不能加新素材');
  try {
    const { rev } = await writeDoc(file, project, { rev: req.headers['if-match'] || null, who: 'ui' });
    return say(200, JSON.stringify({ rev }), 'application/json; charset=utf-8');
  } catch (error) {
    if (error instanceof StaleError) return say(409, JSON.stringify({ rev: error.rev }), 'application/json; charset=utf-8');
    if (error instanceof LockedError) return say(423, JSON.stringify({ lock: error.lock.who }), 'application/json; charset=utf-8');
    if (!error?.code && /^工程不对/.test(error?.message || '')) return say(400, error.message);
    return say(500, '没存上');
  }
}

// 这支视频的封面和文案：读项目目录里的交付清单 project/deliverables.json（covers、copy、tags，格式见 templates/vibecut/docs/project.md「交付清单」），
// 跟自媒体剪辑页「发布」那一页是同一份。项目目录从工程文件往上找（最多三层），第一个带 project/deliverables.json 或 final/ 的就是；
// 没有清单时封面只认 final/ 里那三个固定名字的图。
//   GET /vibecut/deliver?path=<工程>        { covers: [{ name, url }], copy: [{ name, text }], tags, plan: { at, platforms, times? } }
//   GET /vibecut/cover?path=<工程>&i=<第几张>  那张封面图（只送项目目录里的图片）
//   GET /vibecut/final?path=<工程>          这一版导出的成片（位置照 deliver 的 finalPath）：{ state, name, at, size, url }，state 是 none 没导出、current 跟工程现在的版本一致、
//                                           stale 导出后工程又改过、partial 版本对但帧数不够、unknown 成片里没有版本标记或读不出
//   GET /vibecut/final/file?path=<工程>      那个成片，支持 Range
//   PUT /vibecut/deliver?path=<工程>        界面改了标题、英文标题、标签、排期：{ title?, titleEn?, tags?, plan? }，带了哪样换哪样（标题、英文标题只换清单里「标题」「英文标题」那一条），别的照留。
//                                           页面开着的时候别处可能改过，只带动过的：plan 只写 at、platforms 或 times（times 只写动过的那个平台，空的是去掉、跟回 at）；tags 写 { add, drop } 是加哪几个、去哪几个（写成数组是整份换掉）
// plan 是排好的发布：at 定在什么时刻（UTC ISO，空着是还没定），platforms 发到哪几个平台（编号同发布记录，没写过就照 setPlanDefault 给的：自媒体设置里开着「发布」的；没给过是除 X 以外的全部。X 要发的自己勾上），
// times 是单独定了时刻的平台（{ 平台: UTC ISO }），没写的平台跟 at 走；一个都没单独定就没有这一项
export const PLAN_PLATFORMS = ['douyin', 'wechat', 'xiaohongshu', 'bilibili', 'youtube', 'x', 'tiktok'];
export const PLAN_DEFAULT = PLAN_PLATFORMS.filter(p => p !== 'x');
let planDefault = PLAN_DEFAULT;
// 自媒体的平台编号里视频号叫 weixin
export function setPlanDefault(list) { planDefault = Array.isArray(list) ? PLAN_PLATFORMS.filter(p => list.includes(p) || (p === 'wechat' && list.includes('weixin'))) : PLAN_DEFAULT; }
export function cleanPlan(plan) {
  const at = typeof plan?.at === 'string' && Number.isFinite(Date.parse(plan.at)) ? new Date(Date.parse(plan.at)).toISOString() : '';
  const platforms = Array.isArray(plan?.platforms) ? PLAN_PLATFORMS.filter(p => plan.platforms.includes(p)) : [...planDefault];
  const times = {};
  for (const p of PLAN_PLATFORMS) { const t = plan?.times?.[p], ms = typeof t === 'string' ? Date.parse(t) : NaN; if (Number.isFinite(ms)) times[p] = new Date(ms).toISOString(); }
  return { at, platforms, ...(Object.keys(times).length ? { times } : {}) };
}
// 要发的各平台实际定在什么时刻（毫秒）：单独定了的用自己的，别的跟 at；还没定的不列
export function planTimes(plan) {
  const { at, platforms, times = {} } = cleanPlan(plan);
  return new Map(platforms.map(p => [p, Date.parse(times[p] || at)]).filter(([, ms]) => Number.isFinite(ms)));
}
export const FINAL_COVERS = [['封面', '封面.png'], ['竖版 3:4', '封面-3x4.png'], ['横版 4:3', '封面-4x3.png'], ['横版 16:9', '封面-16x9.png']];
const IMAGE = /\.(png|jpe?g|webp)$/i;
// 同一份清单的改动排队：读、改、写一个接一个，免得两次改动同时来互相盖掉
const deliverQueue = new Map();
function queued(file, job) {
  const next = (deliverQueue.get(file) || Promise.resolve()).then(job, job);
  const tail = next.catch(() => {});
  deliverQueue.set(file, tail);
  tail.then(() => { if (deliverQueue.get(file) === tail) deliverQueue.delete(file); });
  return next;
}
// 交付清单（project/deliverables.json，Agent 写的）里的几列：缺字段、混进空项、写成别的类型都不出错；自媒体的发布页也用它
export function cleanDeliverables(m) {
  const clean = x => String(x ?? '').trim(), list = x => (Array.isArray(x) ? x : []);
  return {
    covers: list(m?.covers).map(c => ({ name: clean(c?.name), path: clean(c?.path) })).filter(c => c.path),
    copy: list(m?.copy).map(c => ({ name: clean(c?.name), text: clean(c?.text) })).filter(c => c.text),
    views: list(m?.views).map(v => ({ name: clean(v?.name), type: clean(v?.type), path: clean(v?.path) })).filter(v => v.name && v.path),
    tags: list(m?.tags).map(clean).filter(Boolean),
  };
}
async function deliverables(doc) {
  let dir = path.dirname(doc), m = null;
  for (let i = 0; i < 4 && !m; i++, dir = path.dirname(dir)) {
    const text = await readFile(path.join(dir, 'project', 'deliverables.json'), 'utf8').catch(() => null);
    if (text != null) { try { m = JSON.parse(text) || {}; } catch { m = {}; } break; }
    if (await stat(path.join(dir, 'final')).then(s => s.isDirectory(), () => false)) { m = {}; break; }
  }
  if (!m) return { dir: null, covers: [], copy: [], tags: [], plan: cleanPlan(null) };
  const { covers, copy, tags } = cleanDeliverables(m);
  if (!covers.length) for (const [name, file] of FINAL_COVERS) if (await stat(path.join(dir, 'final', file)).then(s => s.isFile(), () => false)) covers.push({ name, path: `final/${file}` });
  return {
    dir, covers, copy, tags,
    plan: cleanPlan(m.plan),
  };
}
// 这一版的成片：{ file, info }；没有、或软链指到项目目录外面的回 null
async function finalOf(doc) {
  const want = await finalPath(doc).catch(() => null);
  if (!want) return null;
  const root = await realpath(path.dirname(path.dirname(want))).catch(() => null), file = await realpath(want).catch(() => null);
  if (!root || !file || !file.startsWith(root + path.sep)) return null;
  const info = await stat(file).catch(() => null);
  return info?.isFile() && info.size ? { file, info, name: path.basename(want) } : null;
}
// 成片跟工程对不对得上：页面隔几秒问一次，工程和成片都没动就用上次的
const finalStates = new Map();
async function finalState(doc, { file, info }) {
  const d = await stat(doc).catch(() => null), key = `${d?.mtimeMs}:${d?.size}|${info.mtimeMs}:${info.size}`, had = finalStates.get(doc);
  if (had?.key === key) return had.state;
  let state = 'unknown';
  try {
    const [made, text] = await Promise.all([readFinal(file), readFile(doc, 'utf8')]);
    if (made.stamp) state = made.stamp !== revOf(text) ? 'stale' : whole(fromOtio(JSON.parse(text)), made.frames) ? 'current' : 'partial';
  } catch { /* 成片读不出、工程正写到一半 */ return state; }
  finalStates.set(doc, { key, state });
  return state;
}
// 写回交付清单（project/deliverables.json）：只改传入的 title / titleEn / tags / plan，别的字段照留；同一份文件串行排队、原子替换。
// 读不懂已有清单时返回 { conflict: true }，不覆盖原文件。
// base：清单里还没有文案时拿来打底的 { copy, tags }（页面上显示的是别处来的，第一次改就一起写进来）
export async function updateDeliverables(dir, want, base = null) {
  const file = path.join(dir, 'project', 'deliverables.json');
  return queued(file, async () => {
    const text = await readFile(file, 'utf8').catch(e => (e.code === 'ENOENT' ? '{}' : Promise.reject(e)));
    let raw;
    try { raw = JSON.parse(text) || {}; } catch { return { conflict: true }; }
    if (typeof raw !== 'object' || Array.isArray(raw)) return { conflict: true };
    const have = cleanDeliverables(raw);
    if (base && !have.copy.length && ['title', 'titleEn', 'tags'].some(k => k in want)) {
      if (base.copy?.length) raw.copy = base.copy.map(({ name, text }) => ({ name, text }));
      if (!have.tags.length && base.tags?.length) raw.tags = [...base.tags];
    }
    // 「标题」排第一、「英文标题」跟在它后面，别的文案照原样跟着
    const setCopy = (name, value) => {
      const clean = String(value ?? '').replace(/\s+/g, ' ').trim(), copy = Array.isArray(raw.copy) ? raw.copy : [];
      const keep = n => copy.find(c => c?.name === n), rest = copy.filter(c => c?.name !== '标题' && c?.name !== '英文标题');
      const next = { 标题: keep('标题'), 英文标题: keep('英文标题'), [name]: clean ? { name, text: clean } : null };
      raw.copy = [next.标题, next.英文标题, ...rest].filter(Boolean);
    };
    if ('title' in want) setCopy('标题', want.title);
    if ('titleEn' in want) setCopy('英文标题', want.titleEn);
    const words = list => (Array.isArray(list) ? list : []).map(t => String(t ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if ('tags' in want) {
      const change = want.tags && !Array.isArray(want.tags) && typeof want.tags === 'object' ? want.tags : null, drop = new Set(words(change?.drop));
      raw.tags = [...new Set(change ? [...cleanDeliverables(raw).tags.filter(t => !drop.has(t)), ...words(change.add)] : words(want.tags))];
    }
    if ('plan' in want) {
      const had = cleanPlan(raw.plan), times = want.plan?.times;
      raw.plan = cleanPlan({ ...had, ...want.plan, times: { ...had.times, ...(times && typeof times === 'object' && !Array.isArray(times) ? times : {}) } });
    }
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(raw, null, 2) + '\n');
    await renameRetry(tmp, file);
    const named = n => (Array.isArray(raw.copy) ? raw.copy : []).find(c => c?.name === n)?.text || '';
    return { title: named('标题'), titleEn: named('英文标题'), tags: cleanDeliverables(raw).tags, plan: cleanPlan(raw.plan) };
  });
}
export async function handleDeliver(req, res, url, allowed) {
  if (!['/vibecut/deliver', '/vibecut/cover', '/vibecut/final', '/vibecut/final/file'].includes(url.pathname)) return false;
  if (req.method !== 'GET' && !(req.method === 'PUT' && url.pathname === '/vibecut/deliver')) return false;
  if (!fromHere(req)) return refuse(res);
  const doc = nativePath(url.searchParams.get('path'));
  const say = (code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); return true; };
  if (!path.isAbsolute(doc) || !(await allowed(doc))) return say(404, '没有这个工程');
  if (url.pathname.startsWith('/vibecut/final')) {
    const got = await finalOf(doc);
    if (url.pathname === '/vibecut/final/file') return got ? sendRange(req, res, got.file, got.info.size) : say(404, '还没有导出成片');
    const back = got ? { state: await finalState(doc, got), name: got.name, at: Math.round(got.info.mtimeMs), size: got.info.size, url: `/vibecut/final/file?path=${encodeURIComponent(doc)}&v=${Math.round(got.info.mtimeMs)}` } : { state: 'none' };
    return say(200, JSON.stringify(back), 'application/json; charset=utf-8');
  }
  const m = await deliverables(doc);
  if (req.method === 'PUT') {
    if (!m.dir) return say(404, '找不到这支视频的项目目录');
    const chunks = [];
    let size = 0;
    try { for await (const c of req) { size += c.length; if (size > 1 << 16) return say(413, '太长了'); chunks.push(c); } } catch { return true; }
    let want;
    try { want = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return say(400, '读不懂'); }
    if (!want || typeof want !== 'object') return say(400, '读不懂');
    const saved = await updateDeliverables(m.dir, want).catch(() => undefined);
    if (saved?.conflict) return say(409, '交付清单读不懂，没改');
    if (!saved) return say(500, '没存上');
    return say(200, JSON.stringify(saved), 'application/json; charset=utf-8');
  }
  if (url.pathname === '/vibecut/deliver') {
    const covers = await Promise.all(m.covers.map(async (c, i) => {
      const info = m.dir ? await stat(path.join(m.dir, c.path)).catch(() => null) : null;
      const v = info?.isFile() ? `&v=${Math.round(info.mtimeMs)}-${info.size}` : '';
      return { name: c.name, url: `/vibecut/cover?path=${encodeURIComponent(doc)}&i=${i}${v}` };
    }));
    return say(200, JSON.stringify({ covers, copy: m.copy, tags: m.tags, plan: m.plan }), 'application/json; charset=utf-8');
  }
  const c = m.covers[Number(url.searchParams.get('i'))];
  if (!c || !IMAGE.test(c.path) || c.path.split(/[\\/]/).some(x => !x || x.startsWith('.'))) return say(404, '没有这张封面');
  // 不许出项目目录（软链指出去的也不行）
  const root = await realpath(m.dir).catch(() => null), file = await realpath(path.join(m.dir, c.path)).catch(() => null);
  if (!root || !file || !file.startsWith(root + path.sep)) return say(404, '没有这张封面');
  return say(200, await readFile(file), MEDIA_TYPES[path.extname(file).toLowerCase()] || 'image/webp');
}
