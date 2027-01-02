// 「工具」里的「文件」：看这一条视频项目目录里有什么。/edit/files/list 列一个目录（子目录、文件），/edit/files/thumb 出一个文件的小图（size=big 出 2048 的大图，给浏览器看不了的 HEIC 这类放大看），
// /edit/files/raw 送原文件（只送图片、视频、音频和 PDF，能按段取，双击时播放、放大），/edit/files/info 是详情（绝对路径、大小、改的时间；视频音频用 ffprobe 读分辨率、时长、帧率、码率、编码，图片用 sips 读像素）。
// 只看项目目录里面（解开软链后还在里面才算），点开头的隐藏文件不列。小图按“哪个文件、什么时候改的”存在缓存目录，原文件换了才重做；
// 图片用系统自带的 sips 缩到 320 像素，视频用 ffmpeg 取第一秒附近的一帧（太短的取第一帧）；同时最多做两张。
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { IS_MAC, renameRetry } from '../lib/portable.mjs';
import { HDR_VERSION, TO_JPEG, hdrOf, sdrOf } from '../../../vibecut/engine/tools/hdr.mjs';
import { swapsSize } from '../../../vibecut/engine/tools/orient.mjs';

export const IMAGE = /\.(jpe?g|png|webp|gif|heic|heif|tiff?|bmp)$/i;
const HEIC = /\.(heic|heif)$/i;
export const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
export const AUDIO = /\.(wav|m4a|mp3|aac|flac|ogg)$/i;
const TEXT = /\.(txt|md|json|srt|vtt|otio|html|css|js|mjs|csv)$/i;
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg' };
export const kindOf = name => (IMAGE.test(name) ? 'image' : VIDEO.test(name) ? 'video' : AUDIO.test(name) ? 'audio' : TEXT.test(name) ? 'text' : 'other');
const byName = (a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });

const run = (bin, args) => new Promise((ok, fail) => execFile(bin, args, { timeout: 30000 }, e => (e ? fail(e) : ok())));
const draw = async (src, out, px, ffmpeg) => {
  if (VIDEO.test(src)) {
    const look = [`scale=${px}:-2`, ...await sdrOf(src), TO_JPEG].join(',');
    try { await run(ffmpeg, ['-y', '-loglevel', 'error', '-ss', '1', '-i', src, '-frames:v', '1', '-vf', look, out]); if (!(await stat(out)).size) throw new Error('空的'); }
    catch { await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-frames:v', '1', '-vf', look, out]); }
    return;
  }
  if (IS_MAC && HEIC.test(src)) {
    await run('/usr/bin/sips', ['-Z', String(px), '-s', 'format', 'jpeg', src, '--out', out]);
    return;
  }
  try {
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-frames:v', '1', '-vf', `scale='min(${px},iw)':'min(${px},ih)':force_original_aspect_ratio=decrease`, out]);
    if (!(await stat(out)).size) throw new Error('空的');
  } catch (e) {
    if (!IS_MAC) throw e;
    await run('/usr/bin/sips', ['-Z', String(px), '-s', 'format', 'jpeg', src, '--out', out]);
  }
};
// 视频小图的颜色怎么换的：存着的小图名字带上它，做法变了就重做
export const lookKey = async src => (VIDEO.test(src) ? `\n${TO_JPEG}${await hdrOf(src) ? `\nhdr${HDR_VERSION}` : ''}` : '');
// 做一张小图存到 out：先做到临时文件、做完再改名，做到一半的、超时被杀的不会被当成做好的小图。make：测试换掉真的做法
export async function makeThumb(src, out, px, { ffmpeg = 'ffmpeg', make = draw } = {}) {
  const tmp = `${out.slice(0, -4)}.${randomBytes(4).toString('hex')}.tmp.jpg`;
  try { await make(src, tmp, px, ffmpeg); await renameRetry(tmp, out); } finally { await rm(tmp, { force: true }); }
}

const ask = (bin, args) => new Promise((ok, fail) => execFile(bin, args, { timeout: 15000, maxBuffer: 4 << 20, windowsHide: true }, (e, out) => (e ? fail(e) : ok(String(out)))));
// 问过的按路径、大小、修改时间记住；没问成的不记
const known = new Map();
async function remember(what, file, s, get) {
  const key = `${what}\n${file}\n${s.size}\n${s.mtimeMs}`;
  if (!known.has(key)) { const p = get(); known.set(key, p); p.catch(() => known.delete(key)); }
  return known.get(key);
}
// webm、mkv 可能只有声音（录像机的配音就是只有声音的 webm）：问一下 ffprobe 有没有画面
export async function kindInside(file, name, s, ffprobe = 'ffprobe') {
  const kind = kindOf(name);
  if (kind !== 'video' || !/\.(webm|mkv)$/i.test(name)) return kind;
  return await remember('kind', file, s, () => ask(ffprobe, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file])).then(o => (o.trim() ? kind : 'audio'), () => kind);
}
// 音视频多长（秒）；边录边写的 webm 头上没写时长，就看最后一包放到第几秒。问不出回 0
export const secondsInside = (file, s, ffprobe = 'ffprobe') => remember('seconds', file, s, async () => {
  const told = Number((await ask(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).trim());
  if (told > 0) return told;
  return (await ask(ffprobe, ['-v', 'error', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file])).split('\n').map(parseFloat).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
}).catch(() => 0);

export function createEditFiles({ dirFor, cacheDir, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', make = null, probe = null, sendFile }) {
  // 项目里的这个路径（相对项目目录，空是项目目录本身）：解开软链后还在项目目录里才给
  async function inside(id, rel = '') {
    const where = await dirFor(id);
    if (!where || String(rel).split('/').includes('..')) return null;
    try {
      const root = await realpath(where.dir), full = await realpath(path.join(where.dir, rel));
      return full === root || full.startsWith(root + path.sep) ? { root, full } : null;
    } catch { return null; }
  }
  const kindAt = (file, name, s) => kindInside(file, name, s, ffprobe);
  async function list(id, rel) {
    const at = await inside(id, rel);
    if (!at) return null;
    const dirs = [], files = [];
    for (const e of await readdir(at.full, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.')) continue;
      let s; try { s = await stat(path.join(at.full, e.name)); } catch { continue; }
      // 软链接指到项目外面的不列
      if (e.isSymbolicLink()) { const real = await realpath(path.join(at.full, e.name)).catch(() => ''); if (!real.startsWith(at.root + path.sep)) continue; }
      if (s.isDirectory()) dirs.push(e.name);
      else if (s.isFile()) files.push({ name: e.name, size: s.size, at: Math.round(s.mtimeMs), kind: await kindAt(path.join(at.full, e.name), e.name, s) });
    }
    return { path: path.relative(at.root, at.full).split(path.sep).join('/'), dirs: dirs.sort(byName), files: files.sort((a, b) => byName(a.name, b.name)) };
  }
  // 做小图：排着做，同时最多两张
  let running = 0; const waiting = [];
  const slot = () => (running < 2 ? (running++, Promise.resolve()) : new Promise(r => waiting.push(r)));
  const done = () => { const next = waiting.shift(); if (next) next(); else running--; };
  const read = (bin, args) => new Promise((ok, fail) => execFile(bin, args, { timeout: 15000, maxBuffer: 4 << 20 }, (e, out) => (e ? fail(e) : ok(String(out)))));
  // 详情里的画面、声音参数：视频音频和普通图片跨平台统一问 ffprobe，仅 macOS 上的 HEIC/HEIF（或 ffprobe 不支持时）才问 sips
  const probeImageBySips = async file => {
    const out = await read('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]);
    const n = k => Number(out.match(new RegExp(`${k}: (\\d+)`))?.[1]) || 0;
    return { width: n('pixelWidth'), height: n('pixelHeight') };
  };
  const probeImageByFfprobe = async file => {
    const j = JSON.parse(await read(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-print_format', 'json', '-show_streams', '-show_frames', file]));
    const v = (j.streams || [])[0];
    if (!v || !(v.width > 0) || !(v.height > 0)) throw new Error('读不到图片尺寸');
    const rot = await swapsSize(file, v, (j.frames || [])[0]);
    return { width: rot ? v.height : v.width, height: rot ? v.width : v.height };
  };
  const probeMedia = probe || (async (file, kind) => {
    if (kind === 'image') {
      if (IS_MAC && HEIC.test(file)) return probeImageBySips(file);
      try { return await probeImageByFfprobe(file); }
      catch (e) { if (IS_MAC) return probeImageBySips(file); throw e; }
    }
    const j = JSON.parse(await read(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]));
    const v = (j.streams || []).find(x => x.codec_type === 'video' && !x.disposition?.attached_pic), a = (j.streams || []).find(x => x.codec_type === 'audio');
    const rate = r => { const [x, y] = String(r || '').split('/').map(Number); return x && y ? x / y : 0; };
    const rot = Math.abs(Number(v?.side_data_list?.find(d => 'rotation' in d)?.rotation || v?.tags?.rotate || 0)) % 180 === 90;
    return {
      duration: Number(j.format?.duration) || 0, bitrate: Number(j.format?.bit_rate) || 0,
      ...(v ? { width: rot ? v.height : v.width, height: rot ? v.width : v.height, fps: Math.round(rate(v.avg_frame_rate || v.r_frame_rate) * 100) / 100, vcodec: v.codec_name || '', vprofile: v.profile || '',
        pix: v.pix_fmt || '', bits: Number(v.bits_per_raw_sample) || (/1[02]le$|p10|p12/.test(v.pix_fmt || '') ? (/12/.test(v.pix_fmt) ? 12 : 10) : 8), hdr: /smpte2084|arib-std-b67/.test(v.color_transfer || '') ? (v.color_transfer === 'smpte2084' ? 'HDR10 / PQ' : 'HLG') : '' } : {}),
      ...(a ? { acodec: a.codec_name || '', sampleRate: Number(a.sample_rate) || 0, channels: Number(a.channels) || 0 } : {})
    };
  });
  async function info(id, rel) {
    const at = await inside(id, rel);
    if (!at) return null;
    const s = await stat(at.full).catch(() => null);
    if (!s?.isFile()) return null;
    const kind = await kindAt(at.full, at.full, s), media = kind === 'image' || kind === 'video' || kind === 'audio' ? await probeMedia(at.full, kind).catch(() => null) : null;
    return { name: path.basename(at.full), path: at.full, size: s.size, at: Math.round(s.mtimeMs), kind, ...(media || {}) };
  }
  async function thumb(id, rel, px = 320) {
    const at = await inside(id, rel);
    if (!at || !(IMAGE.test(at.full) || VIDEO.test(at.full))) return null;
    const s = await stat(at.full).catch(() => null);
    if (!s?.isFile() || await kindAt(at.full, at.full, s) === 'audio') return null;
    const out = path.join(cacheDir, `${createHash('sha1').update(`${at.full}\n${s.size}\n${s.mtimeMs}${px === 320 ? '' : `\n${px}`}${await lookKey(at.full)}`).digest('hex')}.jpg`);
    if (await access(out).then(() => true, () => false)) return out;
    await slot();
    try {
      if (!(await access(out).then(() => true, () => false))) {
        await mkdir(cacheDir, { recursive: true });
        await makeThumb(at.full, out, px, { ffmpeg, ...(make && { make }) });
      }
      return out;
    } catch { return null; } finally { done(); }
  }
  async function handle({ req, res, url, send }) {
    if (req.method !== 'GET') return false;
    const id = url.searchParams.get('id') || '', rel = url.searchParams.get('path') || '';
    if (url.pathname === '/edit/files/list') {
      const got = await list(id, rel);
      if (!got) send(404, { error: '没有这个目录' }); else send(200, got);
      return true;
    }
    if (url.pathname === '/edit/files/info') {
      const got = await info(id, rel);
      if (!got) send(404, { error: '没有这个文件' }); else send(200, got);
      return true;
    }
    if (url.pathname === '/edit/files/raw') {
      const at = await inside(id, rel), type = at && MIME[path.extname(at.full).toLowerCase()];
      if (!type || !(await stat(at.full).then(x => x.isFile(), () => false))) { send(404, { error: '这个文件不能直接看' }); return true; }
      await sendFile(req, res, at.full, type);
      return true;
    }
    if (url.pathname === '/edit/files/thumb') {
      const file = await thumb(id, rel, url.searchParams.get('size') === 'big' ? 2048 : 320);
      if (!file) { send(404, { error: '这个文件没有小图' }); return true; }
      await sendFile(req, res, file, 'image/jpeg');
      return true;
    }
    return false;
  }
  return { handle, list, thumb, info };
}
