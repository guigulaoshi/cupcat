// 剪辑测试用的素材和验片：用 ffmpeg 生成纯色视频加正弦音（不用真素材），抽某一秒的颜色、量声音的音高、用 ffprobe 看时长和音视频轨。
// 测试、预览实测都从这里拿素材；成片对不对也用这里的 colorAt、pitchAt、levelAt、probe 验。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
export const COLORS = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255], white: [255, 255, 255], black: [0, 0, 0] };

// 一段纯色视频：color 是上面的颜色名，hz 是正弦音的音高（0 就不带声音），gop 是几帧一个关键帧。
// then 给另一个颜色名时，后一半换成那个颜色（看变速、定格取的是素材哪一段）
export async function solid({ dir, color = 'red', then, seconds = 1, hz = 440, width = 1080, height = 1440, fps = 30, gop = 30, name } = {}) {
  const file = path.join(dir, name || `${color}${then ? '-' + then : ''}-${seconds}s-${hz}hz-${width}x${height}.mp4`);
  // 颜色按 COLORS 的数值给（ffmpeg 自己的 green 是暗绿 #008000）
  const hex = c => '0x' + COLORS[c].map(v => v.toString(16).padStart(2, '0')).join('');
  const half = seconds / 2, args = ['-y', '-v', 'error'];
  if (then) args.push('-f', 'lavfi', '-i', `color=c=${hex(color)}:s=${width}x${height}:r=${fps}:d=${half}`, '-f', 'lavfi', '-i', `color=c=${hex(then)}:s=${width}x${height}:r=${fps}:d=${half}`);
  else args.push('-f', 'lavfi', '-i', `color=c=${hex(color)}:s=${width}x${height}:r=${fps}:d=${seconds}`);
  if (hz) args.push('-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`);
  if (then) args.push('-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', ...(hz ? ['-map', '2:a'] : []));
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', String(gop), '-preset', 'veryfast');
  if (hz) args.push('-c:a', 'aac', '-b:a', '128k', '-shortest');
  args.push('-movflags', '+faststart', file);
  await run('ffmpeg', args);
  return file;
}

// 一张纯色图片（png）
export async function picture({ dir, color = 'red', width = 1080, height = 1440, name } = {}) {
  const file = path.join(dir, name || `${color}-${width}x${height}.png`);
  const hex = '0x' + COLORS[color].map(v => v.toString(16).padStart(2, '0')).join('');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${hex}:s=${width}x${height}`, '-frames:v', '1', file]);
  return file;
}

// 某一秒那一帧的颜色：整帧缩成一个像素取平均，回 [r, g, b]
export async function colorAt(file, t) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  return [...stdout.subarray(0, 3)];
}
// 某一秒那一帧里一块地方的颜色（x、y、w、h 是像素），回 [r, g, b]
export async function colorIn(file, t, { x, y, w, h }) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=${w}:${h}:${x}:${y},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  return [...stdout.subarray(0, 3)];
}
// 某一秒那一帧里一块地方有多少接近白色的像素（0～1），看有没有白字
export async function whiteIn(file, t, { x, y, w, h }) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=${w}:${h}:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  let n = 0;
  for (let i = 0; i < stdout.length; i += 3) if (stdout[i] > 200 && stdout[i + 1] > 200 && stdout[i + 2] > 200) n++;
  return n / (stdout.length / 3);
}
// 颜色最像哪一个（上面 COLORS 里的名字）
export function nearest(rgb) {
  let best = null, gap = Infinity;
  for (const [name, c] of Object.entries(COLORS)) { const d = c.reduce((s, v, i) => s + (v - rgb[i]) ** 2, 0); if (d < gap) { gap = d; best = name; } }
  return best;
}

// 某一秒附近（取 0.2 秒）声音的音高：数过零点，正弦音够用
export async function pitchAt(file, t, span = .2) {
  const rate = 48000;
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(t), '-t', String(span), '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  const n = Math.floor(stdout.length / 2);
  if (!n) return 0;
  let crossings = 0, prev = stdout.readInt16LE(0);
  for (let i = 1; i < n; i++) { const v = stdout.readInt16LE(i * 2); if ((prev < 0 && v >= 0) || (prev >= 0 && v < 0)) crossings++; prev = v; }
  return Math.round(crossings / 2 / (n / rate));
}

// 第 t 秒起 span 秒的响度：均方根（0 到 1，满幅正弦约 0.707）
export async function levelAt(file, t, span = .05) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(t), '-t', String(span), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  const n = Math.floor(stdout.length / 2);
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = stdout.readInt16LE(i * 2) / 32768; sum += v * v; }
  return n ? Math.sqrt(sum / n) : 0;
}

// 时长和音视频轨
export async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate', '-of', 'json', file]);
  const j = JSON.parse(stdout);
  return { seconds: Number(j.format.duration), streams: j.streams.map(s => ({ type: s.codec_type, codec: s.codec_name, ...(s.width ? { width: s.width, height: s.height, fps: s.r_frame_rate } : {}) })) };
}
