// 剪辑的导出：把工程照 core/render.mjs 的算法拼成一条 ffmpeg 命令，出 H.264 + AAC 的 mp4（画幅、帧率照工程）。
// 字幕和文字先在后台 Chrome 里画成透明 PNG（tools/text-images.mjs，跟预览同一个画法），再当图片叠在最上面。
// 正式导出（不是手机预览）在 mp4 里写上工程版本（store.mjs 的 revOf，就是 show 第一行的「版本」），交付和发布前拿它核对成片是不是从工程当前版本导出的（tools/deliver.mjs）。
// 版本记在自定义标签里（use_metadata_tags）：导出后另用 ffmpeg 处理过的成片默认不带过去，核对时就不认。
// 用法：node engine/tools/export.mjs 工程.otio 成片.mp4；素材按工程里素材的 url（file:// 或本机绝对路径）找。
import { spawn, execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { videoClips, textClips, audioClips, geometry, totalFrames } from '../core/render.mjs';
import { renderTexts } from './text-images.mjs';
import { fromOtio } from '../core/otio.mjs';
import { revOf } from '../store.mjs';

// 成片里记工程版本的标签名
export const STAMP_KEY = 'vibecut_rev';

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, e => e ? reject(e) : resolve()));

// 素材在本机的路径
export function mediaFile(p, id) {
  const url = p.media[id]?.url || '';
  if (url.startsWith('file:')) return fileURLToPath(url);
  if (path.isAbsolute(url)) return url;
  throw new Error(`素材 ${id} 找不到本机文件`);
}

const vp9 = m => m.alpha && /\.webm$/i.test(m.url || '') ? ['-c:v', 'libvpx-vp9'] : [];
const num = n => String(Math.round(n * 1e6) / 1e6);
// 变速不变调：atempo 一节只认 0.5～2 倍，超出的拆成几节连着
function atempo(speed) {
  const out = [];
  let s = speed;
  while (s > 2) { out.push('atempo=2'); s /= 2; }
  while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-9) out.push(`atempo=${num(s)}`);
  return out;
}

// 单声道素材（素材表里记着 channels: 1）两边都放原样响（跟浏览器一样，不按 ffmpeg 默认减 3 dB），别的照 ffmpeg 的标准混成双声道；
// 声音晚于素材开头的，前面补静音（跟浏览器放的一样对齐画面）
// 声音那一半：每段出声的切出来、变速、调音量、淡入淡出、挪到它的位置，混成 [aout]（没有声音就是静音）
function soundGraph(p, file, inputs, graph, seconds) {
  const sounds = audioClips(p), mix = [];
  for (const a of sounds) {
    inputs.push(['-ss', num(a.from), '-t', num(a.seconds * a.speed + 0.05), '-i', file(a.media)]);
    const ms = Math.round(a.start * 1000);
    graph.push(`[${inputs.length - 1}:a]${['aresample=48000:async=1:first_pts=0', p.media[a.media]?.channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo', ...atempo(a.speed), `volume=${num(a.volume)}`, `atrim=duration=${num(a.seconds)}`, ...(a.fadeIn > 0 ? [`afade=t=in:st=0:d=${num(a.fadeIn)}`] : []), ...(a.fadeOut > 0 ? [`afade=t=out:st=${num(a.seconds - a.fadeOut)}:d=${num(a.fadeOut)}`] : []), `adelay=${ms}:all=1`].join(',')}[a${mix.length}]`);
    mix.push(`[a${mix.length}]`);
  }
  if (mix.length) graph.push(`${mix.join('')}amix=inputs=${mix.length}:duration=longest:normalize=0,apad,atrim=duration=${num(seconds)}[aout]`);
  else graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${num(seconds)}[aout]`);
}

// 只出成片的声音（16k 单声道 wav，给识别字幕用）的 ffmpeg 参数
export function audioArgs(p, out, file = id => mediaFile(p, id)) {
  const seconds = totalFrames(p) / p.fps, inputs = [], graph = [];
  if (!seconds) throw new Error('工程是空的，没有声音');
  soundGraph(p, file, inputs, graph, seconds);
  return ['-y', '-v', 'error', ...inputs.flat(), '-filter_complex', graph.join(';'), '-map', '[aout]', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-t', num(seconds), out];
}

// 手机预览的画幅：短边最多 720，宽高取偶数
export function previewSize(p) {
  const k = Math.min(1, 720 / Math.min(p.width, p.height));
  return { width: Math.max(2, Math.round(p.width * k / 2) * 2), height: Math.max(2, Math.round(p.height * k / 2) * 2) };
}

// ffmpeg 的参数（纯函数）：回 [参数…]。captions 是一条条文字轨画好的字（从下往上），每条是一个 ffconcat 清单（见 captionList），整条轨一个输入、叠一层。
// preview 是手机预览：缩到 previewSize，out 是 HLS 清单（.m3u8），2 秒一段（part-000000.ts…）写在它旁边，边出边写；
// rev 是工程版本，正式导出时写进成片（STAMP_KEY）
export function exportArgs(p, out, file = id => mediaFile(p, id), captions = [], { preview = false, rev = '' } = {}) {
  const total = totalFrames(p), fps = p.fps, seconds = total / fps;
  if (!total) throw new Error('工程是空的，没东西可导出');
  const inputs = [], graph = [];
  graph.push(`color=c=black:s=${p.width}x${p.height}:r=${fps}:d=${num(seconds)},format=rgba[b0]`);
  let layer = 0;
  for (const c of videoClips(p)) {
    const m = p.media[c.media], g = geometry(p, c), from = c.in / fps;
    const still = c.kind === 'image' || !m.duration;
    const head = [];
    if (still) inputs.push(['-loop', '1', '-framerate', String(fps), '-t', num(c.duration / fps), '-i', file(c.media)]);
    // 带透明的 VP9（抠像做出来的）要用 libvpx 解，ffmpeg 自带的解码器会丢掉透明
    else if (c.freeze) inputs.push([...vp9(m), '-ss', num(from), '-i', file(c.media)]);
    else inputs.push([...vp9(m), '-ss', num(from), '-t', num(c.duration * c.speed / fps + 1 / fps), '-i', file(c.media)]);
    if (still || c.freeze) head.push('trim=end_frame=1', 'setpts=PTS-STARTPTS', `loop=loop=${c.duration - 1}:size=1:start=0`, `setpts=N/${fps}/TB`);
    else head.push('setpts=PTS-STARTPTS', ...(c.speed !== 1 ? [`setpts=PTS/${num(c.speed)}`] : []), `fps=${fps}`, `trim=end_frame=${c.duration}`, 'setpts=PTS-STARTPTS');
    const w = Math.max(1, Math.round(g.width)), h = Math.max(1, Math.round(g.height)), opacity = c.props.opacity ?? 1, rad = g.rotation * Math.PI / 180;
    const look = [`scale=${w}:${h}`, 'setsar=1', 'format=rgba', ...(opacity < 1 ? [`colorchannelmixer=aa=${num(opacity)}`] : []), ...(rad ? [`rotate=${num(rad)}:ow=rotw(${num(rad)}):oh=roth(${num(rad)}):c=none`] : [])];
    graph.push(`[${inputs.length - 1}:v]${[...head, ...look, `settb=1/${fps}`, `setpts=PTS+${c.start}`].join(',')}[v${layer}]`);
    graph.push(`[b${layer}][v${layer}]overlay=x=${num(g.cx)}-overlay_w/2:y=${num(g.cy)}-overlay_h/2:eof_action=pass:format=auto[b${layer + 1}]`);
    layer++;
  }
  for (const list of captions) {
    inputs.push(['-f', 'concat', '-safe', '0', '-i', list]);
    graph.push(`[${inputs.length - 1}:v]${[`fps=${fps}`, 'format=rgba', `settb=1/${fps}`, 'setpts=N'].join(',')}[v${layer}]`);
    graph.push(`[b${layer}][v${layer}]overlay=x=0:y=0:eof_action=pass:format=auto[b${layer + 1}]`);
    layer++;
  }
  const small = preview ? previewSize(p) : null;
  graph.push(`[b${layer}]${small ? `scale=${small.width}:${small.height},` : ''}format=yuv420p[vout]`);
  soundGraph(p, file, inputs, graph, seconds);
  const head = ['-y', '-v', 'error', ...inputs.flat(), '-filter_complex', graph.join(';'), '-map', '[vout]', '-map', '[aout]'];
  if (small) {
    // 每 2 秒一个关键帧，切出来的段都能单独放
    return [...head, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-t', num(seconds),
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'event', '-hls_segment_filename', path.join(path.dirname(out), 'part-%06d.ts'), out];
  }
  return [...head, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(fps), '-c:a', 'aac', '-b:a', '320k', '-ar', '48000',
    '-t', num(seconds), ...(rev ? ['-metadata', `${STAMP_KEY}=${rev}`] : []), '-movflags', rev ? '+faststart+use_metadata_tags' : '+faststart', out];
}

// 一条文字轨的字排成一个 ffconcat 清单：没字的地方放一张全透明的图，每张图放多少秒照片段的帧数算。
// 字幕再多也只是一个输入（每条字幕一个输入的话，几百条字幕要好几 GB 内存）。clips 是这条轨上要画的片段，texts 是 Map(片段编号 → PNG)
export function captionList(clips, texts, blank, fps) {
  const lines = ['ffconcat version 1.0'], put = (png, frames) => { if (frames > 0) lines.push(`file '${png.replaceAll("'", "'\\''")}'`, `duration ${(frames / fps).toFixed(6)}`); };
  let at = 0;
  for (const c of [...clips].sort((a, b) => a.start - b.start)) {
    put(blank, c.start - at);
    put(texts.get(c.id) || blank, c.duration);
    at = c.start + c.duration;
  }
  // 最后一张再写一遍（不写的话 ffmpeg 不知道上一张放到哪儿为止）
  lines.push(`file '${blank.replaceAll("'", "'\\''")}'`);
  return lines.join('\n') + '\n';
}

// 导出：progress(0～1) 跟着报；rev 是工程版本（正式导出要给，写进成片）；回成片路径
export async function exportProject(p, out, { progress = () => {}, file, signal, preview = false, rev = '' } = {}) {
  const words = textClips(p), dir = words.length ? await mkdtemp(path.join(tmpdir(), 'vibecut-texts-')) : null;
  try {
    const captions = [];
    if (dir) {
      const texts = await renderTexts(p, words, dir), blank = path.join(dir, 'blank.png');
      await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black@0:s=${p.width}x${p.height},format=rgba`, '-frames:v', '1', '-y', blank]);
      // 文字轨从下往上，跟 textClips 一个次序
      const tracks = [...new Set(words.map(c => p.tracks.find(t => t.items.includes(c))))];
      for (const t of tracks) {
        const list = path.join(dir, `${t.id}.ffconcat`);
        await writeFile(list, captionList(words.filter(c => t.items.includes(c)), texts, blank, p.fps));
        captions.push(list);
      }
    }
    const args = exportArgs(p, out, file, captions, { preview, rev: preview ? '' : rev }), total = totalFrames(p) / p.fps;
    return await new Promise((resolve, reject) => {
      const child = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', ['-progress', 'pipe:1', '-nostats', ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
      let err = '';
      child.stdout.on('data', d => { const m = /out_time_us=(\d+)/.exec(String(d)); if (m) progress(Math.min(1, Number(m[1]) / 1e6 / total)); });
      child.stderr.on('data', d => { err += d; });
      child.on('error', reject);
      child.on('close', code => code === 0 ? (progress(1), resolve(out)) : reject(new Error(`导出失败：${err.trim().split('\n').slice(-3).join(' ')}`)));
    });
  } finally { if (dir) await rm(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [doc, out] = process.argv.slice(2);
  if (!doc || !out) { console.error('用法：node engine/tools/export.mjs 工程.otio 成片.mp4'); process.exit(2); }
  const text = await readFile(doc, 'utf8'), p = fromOtio(JSON.parse(text));
  await exportProject(p, path.resolve(out), { rev: revOf(text), progress: f => process.stderr.write(`\r${Math.round(f * 100)}%`) });
  process.stderr.write('\n');
  console.log(path.resolve(out));
}
