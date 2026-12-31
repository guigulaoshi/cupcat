// HDR 素材（手机拍的 HLG，少数是 PQ）换成普通画面的颜色：不换直接当 bt709 用，画面发灰、颜色偏。
// 各系统的 ffmpeg 不一定带色彩换算的滤镜（zscale、libplacebo），都带 lut3d：算一张颜色对照表存在临时目录，取画面时套上。曲线照系统自带播放器把 HDR 放成普通画面的样子校准过。
// 从素材取画面的地方（导出、手机预览、挡脸、抠像、小版本、缩略图）都在缩放后面接 sdrOf(文件) 给的几个滤镜；普通素材给空的，什么都不变。
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renameRetry, renameRetrySync } from './portable.mjs';

// 换算变了就加一：存着的对照表、照旧颜色出好的缓存都作废
export const HDR_VERSION = 1;
const SIZE = 33, KINDS = { 'arib-std-b67': 'hlg', smpte2084: 'pq' };
const WHITE = 850, PEAK = 1000, KNEE = 0.01;   // 多亮算普通画面的全白；按 1000 尼特的片子算，从很暗处就开始慢慢收，亮的地方不糊成一片
const Y = ([r, g, b]) => 0.2627 * r + 0.678 * g + 0.0593 * b;
const hlgScene = e => (e <= 0.5 ? e * e / 3 : (Math.exp((e - 0.55991073) / 0.17883277) + 0.28466892) / 12);
const pqNits = e => { const x = Math.max(0, e) ** (1 / 78.84375); return 1e4 * (Math.max(0, x - 0.8359375) / (18.8515625 - 18.6875 * x)) ** (1 / 0.1593017578125); };
// 信号（0 到 1 的 R'G'B'，bt2020）换成 bt709 的 R'G'B'
export function toSdr(rgb, kind = 'hlg') {
  let scene;
  if (kind === 'pq') { const d = rgb.map(e => Math.min(PEAK, pqNits(e)) / PEAK), y = Y(d); scene = d.map(v => (y > 0 ? v * y ** (1 / 1.2 - 1) : 0)); } else scene = rgb.map(hlgScene);
  const y = Math.max(1e-6, Y(scene)), lit = scene.map(v => v * y ** -0.1 * PEAK / WHITE), top = Math.max(...lit), most = PEAK / WHITE;
  // 按最亮的那一路收，三路一起缩，颜色不跑
  let k = 1;
  if (top > KNEE) { const r = (top - KNEE) / (most - KNEE), a = (most - KNEE) / (1 - KNEE); k = (KNEE + (1 - KNEE) * r * a / (1 + r * (a - 1))) / top; }
  const [r, g, b] = lit.map(v => v * k);
  return [1.660491 * r - 0.587641 * g - 0.07285 * b, -0.12455 * r + 1.1329 * g - 0.008349 * b, -0.018151 * r - 0.100579 * g + 1.11873 * b].map(v => Math.min(1, Math.max(0, v)) ** (1 / 2.4));
}
function table(kind, dir) {
  const out = path.join(dir, 'vibecut-lut', `${kind}-${HDR_VERSION}.cube`);
  if (existsSync(out)) return out;
  const rows = [`LUT_3D_SIZE ${SIZE}`];
  for (let b = 0; b < SIZE; b++) for (let g = 0; g < SIZE; g++) for (let r = 0; r < SIZE; r++) rows.push(toSdr([r, g, b].map(v => v / (SIZE - 1)), kind).map(v => v.toFixed(6)).join(' '));
  mkdirSync(path.dirname(out), { recursive: true });
  const part = `${out}.${process.pid}.${Date.now()}.part`;
  try {
    writeFileSync(part, `${rows.join('\n')}\n`);
    try { renameRetrySync(part, out); } catch (e) { if (!existsSync(out)) throw e; }
  } finally {
    try { rmSync(part, { force: true }); } catch { /* ignore */ }
  }
  return out;
}
// 滤镜参数里的文件路径：盘符的冒号、反斜杠、单引号都要处理
const quoted = f => `'${f.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "'\\\\\\''")}'`;
export const sdrFilters = (kind, dir = tmpdir()) => (kind ? ['format=gbrp10le', `lut3d=file=${quoted(table(kind, dir))}`, 'setparams=color_primaries=bt709:color_trc=bt709'] : []);

// 这个文件是哪种 HDR（普通的回空）；同一个文件只探一次，探不出来当普通的
const had = new Map();
export async function hdrOf(file) {
  const s = await stat(file).catch(() => null), key = `${file}\n${s?.size}\n${s?.mtimeMs}`;
  if (!s) return '';
  if (!had.has(key)) had.set(key, new Promise(ok => execFile(process.env.VIBECUT_FFPROBE || 'ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer', '-of', 'default=nw=1:nk=1', file], { windowsHide: true, timeout: 30000 }, (e, text) => { if (e) had.delete(key); ok(KINDS[String(text || '').trim().split(/\s/)[0]] || ''); })));
  return had.get(key);
}
// 存成 JPEG 前接在最后：JPEG 一律按 bt601 解，视频是 bt709 的不换过去红绿会偏
export const TO_JPEG = 'scale=out_color_matrix=bt601:out_range=pc';
export const sdrOf = async file => sdrFilters(await hdrOf(file));
// 从视频第几秒取一张原尺寸的图，HDR 的颜色换好（先写临时文件再替换，避免越界无画面时静默留下旧图）
export async function still(file, at, out) {
  const vf = await sdrOf(file), ext = path.extname(out) || '.png';
  const tmp = path.join(path.dirname(out), `.${path.basename(out, ext)}.${process.pid}.${Date.now()}.tmp${ext}`);
  try {
    await new Promise((ok, no) => execFile(process.env.VIBECUT_FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', ...(vf.length ? ['-vf', vf.join(',')] : []), tmp], { windowsHide: true, timeout: 60000 }, (e, _o, err) => (e ? no(new Error(String(err).trim() || e.message)) : ok())));
    const st = await stat(tmp).catch(() => null);
    if (!st || st.size === 0) throw new Error(`第 ${at} 秒没有画面`);
    await renameRetry(tmp, out);
    return out;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}
