// 剪辑的导出：把工程照 core/render.mjs 的算法出成 H.264 + AAC 的 mp4（画幅、帧率照工程）。
// 占的内存跟片段一共有几段没关系：画面沿片段边界分成一小截一小截（windows），每截只打开它用到的几段素材，出来的裸画面一截接一截喂给同一个编码器（整条是一次编出来的，没有接缝）；
// 声音走到哪一段才打开哪一段（tools/mix.mjs）。字幕一条轨在每截里只占一个输入。
// 字幕和文字先在后台 Chrome 里画成透明 PNG（tools/text-images.mjs，跟预览同一个画法），再当图片叠在最上面。
// 正式导出（不是手机预览）在 mp4 里写上工程版本（store.mjs 的 revOf，就是 show 第一行的「版本」），交付和发布前拿它核对成片是不是从工程当前版本导出的（tools/deliver.mjs）。
// 版本记在自定义标签里（use_metadata_tags）：导出后另用 ffmpeg 处理过的成片默认不带过去，核对时就不认。
// 用法：node engine/tools/export.mjs 工程.otio 成片.mp4；素材按工程里素材的 url（file:// 或本机绝对路径）找。
import { spawn, execFile } from 'node:child_process';
import { mkdir, readFile, readdir, stat, utimes, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { cpus, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { videoClips, textClips, audioClips, geometry, totalFrames } from '../core/render.mjs';
import { renderTexts } from './text-images.mjs';
import { bake } from './graphics.mjs';
import { bakeCovers, checkCovers } from './covers.mjs';
import { TIE, needsCover, spread } from '../core/decor.mjs';
import { chunkContent, chunks as chunkPlan } from '../core/chunks.mjs';
import { isGraphic } from '../core/graphics.mjs';
import { fromOtio } from '../core/otio.mjs';
import { end } from '../core/model.mjs';
import { mixSounds, RATE } from './mix.mjs';
import { readPipe } from './pipe.mjs';
import { children, sweep, works } from './plugins.mjs';
import { STALL_MS, TRIES, ffmpeg, fileSign, watching, within } from './stall.mjs';
import { fileOf, renameRetry } from './portable.mjs';
import { piecesFor } from './pieces.mjs';
import { revOf } from '../store.mjs';

// 成片里记工程版本的标签名
export const STAMP_KEY = 'vibecut_rev';

const FF = () => process.env.VIBECUT_FFMPEG || 'ffmpeg';
const FP = () => process.env.VIBECUT_FFPROBE || 'ffprobe';
const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { maxBuffer: 1 << 28, killSignal: 'SIGKILL', windowsHide: true }, (e, out) => { children.delete(child); e ? reject(e) : resolve(String(out)); });
  children.add(child);
});

// 工程旁边存渲好的 HTML 动画的地方
export const graphicsCache = doc => path.join(path.dirname(path.resolve(doc)), '.cache', 'graphics');
// 挡好脸的片段
export const coversCache = doc => path.join(path.dirname(path.resolve(doc)), '.cache', 'covers');

// 编码器只收偶数的宽高：旧工程的画幅是奇数时按偶数出
export const evenSize = p => ({ width: Math.max(2, 2 * Math.round(p.width / 2)), height: Math.max(2, 2 * Math.round(p.height / 2)) });

// 正在导的先写在同一个目录里的临时文件，全部做完才换上：中途断了、取消了，原来的成片不动，也不会有半截的冒充成片
const TMP = '.导出中-';
export const tmpFor = out => path.join(path.dirname(out), `${TMP}${randomUUID().slice(0, 8)}-${path.basename(out)}`);

// 素材在本机的路径
export function mediaFile(p, id) {
  if (p.media[id]?.baked) return p.media[id].baked;   // 渲好的 HTML 动画
  const url = p.media[id]?.url || '';
  const file = fileOf(url);
  if (file) return file;
  throw new Error(`素材 ${id} 找不到本机文件`);
}

const vp9 = m => m.alpha && /\.webm$/i.test(m.url || '') ? ['-c:v', 'libvpx-vp9'] : [];
const num = n => String(Math.round(n * 1e6) / 1e6);
// 裸画面不带色彩标记：转的时候明说 bt709，编码时再标上，播放器才不会按别的标准解
const TO_709 = 'out_color_matrix=bt709:out_range=tv';
const IS_709 = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];

// 只出成片的声音（16k 单声道 wav，给识别字幕用）
export async function exportSound(p, out, { file = id => mediaFile(p, id), signal } = {}) {
  const seconds = totalFrames(p) / p.fps;
  if (!seconds) throw new Error('工程是空的，没有声音');
  await sweep(tmpdir(), 'vibecut-sound-');
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-sound-')), raw = path.join(dir, 'mix.f32');
  works.add(dir);
  try {
    await mixSounds(audioClips(p), seconds, raw, { media: id => p.media[id], file, signal });
    await ffmpeg(['-y', '-v', 'error', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', raw, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], { signal, what: '声音没导出来' });
  } finally { await rm(dir, { recursive: true, force: true }); works.delete(dir); }
}

// 手机预览的画幅：短边最多 720，宽高取偶数
export function previewSize(p) {
  const k = Math.min(1, 720 / Math.min(p.width, p.height));
  return { width: Math.max(2, Math.round(p.width * k / 2) * 2), height: Math.max(2, Math.round(p.height * k / 2) * 2) };
}

// 画面分成几截：[{ from, to }]（帧），一截里用到的片段不超过 limit 段。只在片段的头尾处分；同一刻叠着的就多于 limit 段时照叠着的来
export const WINDOW_CLIPS = 4;
export function windows(p, limit = WINDOW_CLIPS) {
  const total = totalFrames(p), clips = videoClips(p).filter(c => c.duration > 0);
  const edges = [...new Set([total, ...clips.flatMap(c => [c.start, end(c)])])].filter(f => f > 0 && f <= total).sort((a, b) => a - b);
  const starts = [...clips].sort((a, b) => a.start - b.start), out = [];
  // 往后走一遍：used 是这一截已经用到的片段，过了这一截还没完的带到下一截
  let from = 0, last = 0, next = 0, used = [];
  const take = to => { while (next < starts.length && starts[next].start < to) used.push(starts[next++]); };
  for (const e of edges) {
    const before = used.length;
    take(e);
    if (used.length > limit && last > from && used.length > before) {
      out.push({ from, to: last });
      from = last;
      used = used.filter(c => end(c) > from);
    }
    last = e;
  }
  if (total > from) out.push({ from, to: total });
  return out;
}

// 画面有长间隔的素材（静止的屏幕录像这类，几秒才有一帧）：每帧画面的时间和是不是关键帧；帧一直很匀的回 null
const frameTimes = new Map();
// 探测一个文件：同一个文件只探一次，几处共用（所以不带某一处的取消信号）；没探成的不记，下次再探
async function probed(had, file, read) {
  const s = await stat(file).catch(() => null), key = `${file}\n${s?.size}\n${s?.mtimeMs}`;
  if (!had.has(key)) { const got = read(); had.set(key, got); got.catch(() => had.delete(key)); }
  return had.get(key);
}
export const timesOf = file => probed(frameTimes, file, async () => {
  const rate = x => { const [n, d] = String(x || '').split('/').map(Number); return d ? n / d : 0; };
  const v = JSON.parse(await run(FP(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,avg_frame_rate', '-of', 'json', file])).streams?.[0];
  const fps = rate(v?.r_frame_rate), mean = rate(v?.avg_frame_rate);
  if (!fps || !mean || Math.abs(fps - mean) / fps < 0.001) return null;
  const rows = (await run(FP(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file])).split('\n').map(l => l.split(','));
  const base = Number(JSON.parse(await run(FP(), ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'json', file])).format?.start_time) || 0;
  return { step: 1 / mean, frames: rows.filter(r => Number.isFinite(parseFloat(r[0]))).map(r => ({ at: parseFloat(r[0]) - base, key: String(r[1]).includes('K') })).sort((a, b) => a.at - b.at) };
});
// 画面放到第几秒就没了；说不准的回 Infinity
const lastTimes = new Map();
export const lastOf = file => probed(lastTimes, file, async () => {
  const j = JSON.parse(await run(FP(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration,start_time:format=start_time', '-of', 'json', file])), v = j.streams?.[0], base = Number(j.format?.start_time) || 0, n = Number(v?.duration);
  if (n > 0) return n + (Number(v.start_time) || 0) - base;
  // WebM、MKV 不写画面多长：数到最后一帧
  const at = (await run(FP(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file])).split('\n').map(parseFloat).filter(Number.isFinite), end = at.reduce((a, b) => Math.max(a, b), -Infinity);
  return at.length > 1 ? end - base + (end - at.reduce((a, b) => Math.min(a, b), Infinity)) / (at.length - 1) : Infinity;
});
// 从素材第 t 秒取画面该从哪儿读起：t 落在长间隔里时，那一刻显示的是间隔前的那一帧，直接跳过去会取到间隔后的，
// 回盖住它的那个关键帧的时间；不在长间隔里的回 null，照常跳
export function seekPoint(times, t) {
  if (!times) return null;
  let lo = 0, hi = times.frames.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times.frames[mid].at <= t + 1e-6) lo = mid + 1; else hi = mid; }
  let i = lo - 1;
  if (i < 0 || t - times.frames[i].at < Math.min(1.5 * times.step, 0.2)) return null;   // 0.2 秒以内的，pickArgs 往前多读的那一截里有
  while (i > 0 && !times.frames[i].key) i--;
  return times.frames[i].at;
}

// 从素材取一串画面：第 k 张是片段第 skip + k 帧那一刻放的（片段从素材第 at 帧开始，每帧走 speed 帧）。整段导出、手机预览分段、挡脸、定格、找脸都用这一套，取到的才是同一帧。
// 取离那一刻最近的一帧，正好卡在两帧正中间的一律算前一帧（往后推 TIE 帧）：时间戳取整差一点，不同的切法就会取到不同的帧；刻度先换细，也是为这个。
// 时间按整段算好再截，切在哪儿都一样。从要用的那一刻往前多读四分之一秒：那一刻放的常是更早的一帧；落在长间隔里的从 early（seekPoint 给的关键帧时间）读起。回 { input: -i 前面的, filter }。
// 画面放完以后一直是最后一帧（声音常比画面长一点）：补在按帧率取帧以前，不然这一截全在最后一帧以后时一张都取不到。出来的没有尽头，用的人自己截；hold 是最多补几秒
export function pickArgs({ at, skip = 0, speed = 1, frames, fps, early = null, hold = 0 }) {
  const from = at / fps, lead = early != null ? early - from : Math.max(-from, (Math.floor(skip * speed) - Math.ceil(fps / 4)) / fps);
  return { input: ['-ss', num(from + lead), '-t', num((skip * speed + frames * speed + 2) / fps - lead)],
    filter: ['settb=1/720000', `setpts=floor((PTS+(${num(lead)})/TB)/${num(speed)}+(${TIE - skip})/${fps}/TB)`, `tpad=stop_mode=clone:${hold ? `stop_duration=${hold}` : 'stop=-1'}`, `fps=${fps}:start_time=0`] };
}

// 一截画面的 ffmpeg 参数（纯函数）：裸画面（yuv420p）从标准输出出来，正好 to - from 帧。
// last(素材) 是画面放到第几秒就没了（声音常比画面长）：这一截从那以后才开始的，一直是最后一帧。alpha：底是透明的，出带透明的 yuva420p。captions 是一条条文字轨在这一截里的字（从下往上），每条是一个 ffconcat 清单（见 captionList）；seek(素材, 秒) 见 seekPoint
export function windowArgs(p, { from: a, to: b }, file = id => mediaFile(p, id), captions = [], { preview = false, seek = () => null, alpha = false, last = () => Infinity } = {}) {
  const fps = p.fps, inputs = [], graph = [];
  graph.push(`color=c=black${alpha ? '@0' : ''}:s=${p.width}x${p.height}:r=${fps}:d=${num((b - a) / fps)},format=rgba[b0]`);
  let layer = 0;
  for (const c of videoClips(p)) {
    const start = Math.max(a, c.start), frames = Math.min(b, end(c)) - start, skip = start - c.start;
    if (frames <= 0) continue;
    const m = p.media[c.media], g = geometry(p, c), from = c.in / fps, still = c.kind === 'image' || !m.duration, head = [];
    // 这一截头一帧在素材里的时间；早于它的关键帧（只有落在长间隔里才有）
    const need = from + (c.freeze ? 0 : skip * c.speed / fps), early = still ? null : seek(c.media, need);
    const one = ['trim=end_frame=1', 'setpts=PTS-STARTPTS'], stay = [`loop=loop=${frames - 1}:size=1:start=0`, `setpts=N/${fps}/TB`];
    // 带透明的 VP9（抠像做出来的）要用 libvpx 解，ffmpeg 自带的解码器会丢掉透明
    if (still) { inputs.push(['-loop', '1', '-framerate', String(fps), '-t', num(frames / fps), '-i', file(c.media)]); head.push(...one, ...stay); }
    else if (early === null && need >= last(c.media)) {
      inputs.push([...vp9(m), '-ss', num(Math.max(0, last(c.media) - 1)), '-i', file(c.media)]);
      head.push('reverse', ...one, ...stay);
    } else {
      const { input, filter } = pickArgs(c.freeze ? { at: c.in, frames: 1, fps, early } : { at: c.in, skip, speed: c.speed, frames, fps, early });
      inputs.push([...vp9(m), ...input, '-i', file(c.media)]);
      head.push(...filter, ...(c.freeze ? [...one, ...stay] : [`trim=end_frame=${frames}`, 'setpts=PTS-STARTPTS']));
    }
    const w = Math.max(1, Math.round(g.width)), h = Math.max(1, Math.round(g.height)), opacity = c.props.opacity ?? 1, rad = g.rotation * Math.PI / 180;
    const look = [`scale=${w}:${h}`, 'setsar=1', 'format=rgba', ...(opacity < 1 ? [`colorchannelmixer=aa=${num(opacity)}`] : []), ...(rad ? [`rotate=${num(rad)}:ow=rotw(${num(rad)}):oh=roth(${num(rad)}):c=none`] : [])];
    graph.push(`[${inputs.length - 1}:v]${[...head, ...look, `settb=1/${fps}`, `setpts=PTS+${start - a}`].join(',')}[v${layer}]`);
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
  graph.push(`[b${layer}]${small ? `scale=${small.width}:${small.height}:` : 'scale='}${TO_709},format=${alpha ? 'yuva420p' : 'yuv420p'}[vout]`);
  return ['-v', 'error', '-nostdin', ...inputs.flat(), '-filter_complex', graph.join(';'), '-map', '[vout]', '-frames:v', String(b - a), '-f', 'rawvideo', '-pix_fmt', alpha ? 'yuva420p' : 'yuv420p', 'pipe:1'];
}

const CHUNK_VERSION = 1;   // 段的编法变了就换一个，存着的作废
const hlsArgs = out => ['-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'event', '-hls_segment_filename', path.join(path.dirname(out), 'part-%06d.ts'), out];
// 编码器的 ffmpeg 参数（纯函数）：画面从标准输入进来，sound 是混好的声音（没有就是静音）。
// preview 是手机预览：previewSize 大小，out 是 HLS 清单（.m3u8），2 秒一段（part-000000.ts…）写在它旁边，边出边写；
// rev 是工程版本，正式导出时写进成片（STAMP_KEY）
export function encodeArgs(p, out, { sound = null, preview = false, rev = '' } = {}) {
  const total = totalFrames(p), fps = p.fps, seconds = num(total / fps), size = preview ? previewSize(p) : p;
  if (!total) throw new Error('工程是空的，没东西可导出');
  const head = ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${size.width}x${size.height}`, '-r', String(fps), ...IS_709, '-i', 'pipe:0',
    ...(sound ? ['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', sound] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`]), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', ...IS_709];
  // 手机预览每 2 秒一个关键帧，切出来的段都能单独放
  if (preview) return [...head, '-crf', '26', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '128k', '-ar', String(RATE), '-t', seconds,
    ...hlsArgs(out)];
  return [...head, '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(fps), '-c:a', 'aac', '-b:a', '320k', '-ar', String(RATE), '-t', seconds,
    ...(rev ? ['-metadata', `${STAMP_KEY}=${rev}`] : []), '-movflags', rev ? '+faststart+use_metadata_tags' : '+faststart', out];
}

// 一条文字轨第 from～to 帧的字排成一个 ffconcat 清单：没字的地方放一张全透明的图，每张图放多少秒照片段的帧数算。
// 图片默认按每秒 25 张算时间，跟工程帧率对不齐会差一帧，所以每张都写明帧率。
// 字幕再多也只是一个输入（每条字幕一个输入的话，几百条字幕要好几 GB 内存）。clips 是这条轨上要画的片段，texts 是 Map(片段编号 → PNG)
export function captionList(clips, texts, blank, fps, { from = 0, to = Infinity } = {}) {
  const quoted = png => `file '${png.replaceAll("'", "'\\''")}'`;
  const lines = ['ffconcat version 1.0'], put = (png, frames) => { if (frames > 0) lines.push(quoted(png), `option framerate ${fps}`, `duration ${(frames / fps).toFixed(6)}`); };
  let at = from;
  for (const c of [...clips].sort((a, b) => a.start - b.start)) {
    const s = Math.max(at, c.start), e = Math.min(to, end(c));
    if (e <= s) continue;
    put(blank, s - at);
    put(texts.get(c.id) || blank, e - s);
    at = e;
  }
  // 最后一张再写一遍（不写的话 ffmpeg 不知道上一张放到哪儿为止）
  lines.push(quoted(blank), `option framerate ${fps}`);
  return lines.join('\n') + '\n';
}

const tail = err => err.trim().split('\n').slice(-3).join(' ');

// 预览的清单（m3u8）ffmpeg 每出一段就写成 .tmp 再改名换上。Windows 上清单正被人读着（手机边出边看）时改名会失败，ffmpeg 只记一句就过去了：
// 换上的那份缺后面几段和「结束」标记，播放器和下一步封装都会当成直播一直等。出完把留下的那份换上，还是没写完整就算没导成
export async function settleList(out) {
  const left = `${out}.tmp`;
  // 一直有人读着就一直改不了名（读的常常就是这个进程自己）：直接把内容写进去，读着也写得进
  if (await stat(left).then(() => true, () => false)) await renameRetry(left, out).catch(async () => { await writeFile(out, await readFile(left)); await rm(left, { force: true }); });
  if (!(await readFile(out, 'utf8')).includes('#EXT-X-ENDLIST')) throw new Error('导出失败：播放清单没写完整');
}

// 导出：progress(0～1) 跟着报；rev 是工程版本（正式导出要给，写进成片）；回成片路径。
// 一截画面 stall 毫秒没出新画面就停掉，从断的那一帧接着重做这一截，最多做 TRIES 遍；编码收尾时 stall 毫秒没往文件里写东西就报错。
// 正式导出先写临时文件（tmpFor），做完才换到 out。doc 是工程文件：有 HTML 动画的要给，动画在它旁边的 graphics/ 里，渲好的存 .cache/graphics/，一样的下次不重渲。
// under：动画和字留给放的那一端现画（core/graphics.mjs 的 liveOf），这里只出底下的画面和声音
// chunks：手机预览用，一个目录，画面分段编好存在里面（core/chunks.mjs），没变的段不重出，直接接起来
// pieces：另一个目录，每一段再封成手机能单独存、单独放的小文件（pieces.mjs），片单写在 out 旁边的 pieces.json，出一段记一段
export async function exportProject(p, out, { progress = () => {}, file = id => mediaFile(p, id), signal, preview = false, rev = '', stall = STALL_MS, doc = '', under = false, chunks = '', pieces = '' } = {}) {
  const total = totalFrames(p);
  if (!total) throw new Error('工程是空的，没东西可导出');
  const lost = p.tracks.filter(t => t.type === 'video' && !t.hidden).flatMap(t => t.items).find(c => c.enabled && c.extra?.ref?.OTIO_SCHEMA?.startsWith('GeneratorReference'));
  if (lost) throw new Error(`片段 ${lost.id}「${lost.name}」是别的软件的生成器（${lost.extra.ref.generator_kind}），这里画不出来：换掉或停用它再导出`);
  p = spread({ ...p, ...evenSize(p) });
  await checkCovers(p, file);
  await sweep(tmpdir(), 'vibecut-export-');
  if (!preview) await sweep(path.dirname(out), TMP);
  if (under) p = { ...p, tracks: p.tracks.map(t => (t.type === 'video' ? { ...t, items: t.items.map(c => (isGraphic(p.media[c.media]) ? { ...c, enabled: false } : c)) } : t)) };
  const words = under ? [] : textClips(p), dir = await mkdtemp(path.join(tmpdir(), 'vibecut-export-')), live = new Set(), to = preview ? out : tmpFor(out);
  works.add(dir);
  if (to !== out) works.add(to);
  let texts = null, tracks = [], blank = '', sound = null, seek = () => null, last = () => Infinity;
  const start = (args, stdio) => {
    const child = spawn(FF(), args, { stdio, signal, killSignal: 'SIGKILL', windowsHide: true });
    child.err = '';
    let failure;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', d => { child.err += d; });
    live.add(child); children.add(child);
    child.on('error', error => { failure = error; });
    child.closed = new Promise(resolve => child.once('close', code => { live.delete(child); children.delete(child); resolve(code); }));
    child.done = child.closed.then(code => { if (failure) throw failure; return code; });
    child.done.catch(() => {});
    return child;
  };
  // 一段段出（没变的用存着的），按次序喂给封装的 ffmpeg：画面不再编码，出一段手机就能看一段
  async function joinChunks() {
    await mkdir(chunks, { recursive: true });
    const plan = chunkPlan(p), stats = new Map(), statOf = async id => { const f = file(id), s = p.media[id].baked ? null : await stat(f).catch(() => null); return [f, s?.size, s?.mtimeMs]; };
    for (const c of videoClips(p)) if (!stats.has(c.media)) stats.set(c.media, await statOf(c.media));
    const names = plan.map(w => path.join(chunks, `${createHash('sha256').update(JSON.stringify([CHUNK_VERSION, chunkContent(p, w, id => stats.get(id), words)])).digest('hex').slice(0, 32)}.h264`)), total = totalFrames(p), fps = p.fps, making = new Map();
    // 一段没成，别的也停
    const group = new AbortController(), stop = signal ? AbortSignal.any([signal, group.signal]) : group.signal;
    let done = 0, broke = null;
    const small = pieces ? await piecesFor({ dir: pieces, plan, fps, chunkOf: i => names[i], sound, list: path.join(path.dirname(out), 'pieces.json'), run: args => ffmpeg(args, { signal: stop, stall, what: '导出失败' }) }) : null;
    const one = async i => {
      const f = names[i], w = plan[i];
      if (!making.has(f)) making.set(f, (async () => {
        if (await stat(f).catch(() => null)) { const t = new Date(); await utimes(f, t, t).catch(() => {}); return; }
        const lists = [], part = path.join(chunks, `.${randomUUID().slice(0, 8)}.h264`);
        for (const t of tracks) { const list = path.join(dir, `${t.id}-c${i}.ffconcat`); await writeFile(list, captionList(t.clips, texts, blank, fps, w)); lists.push(list); }
        const args = windowArgs(p, w, file, lists, { preview: true, seek, last }).slice(0, -5);   // 后五个是出裸画面的
        works.add(part);
        try {
          await ffmpeg([...args, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', ...IS_709, '-r', String(fps), '-bf', '0', '-g', String(Math.round(fps * 2)), '-sc_threshold', '0', '-threads', '4', '-y', '-f', 'h264', part], { signal: stop, stall, what: '导出失败' });
          await renameRetry(part, f);
        } finally { await rm(part, { force: true }).catch(() => {}); works.delete(part); }
      })());
      await making.get(f);
      done += w.to - w.from; progress(Math.min(0.98, done / total));
    };
    // 几段同时出；前面的先出，好让手机早点看到
    const ready = plan.map(() => Promise.withResolvers());
    for (const r of ready) r.promise.catch(() => {});
    let next = 0;
    const work = async () => { while (next < plan.length && !broke) { const i = next++; try { stop.throwIfAborted(); await one(i); ready[i].resolve(); await small?.add(i); } catch (e) { broke ||= e; for (const r of ready) r.reject(broke); } } };
    const workers = Array.from({ length: Math.max(1, Math.min(4, Math.floor(cpus().length / 3))) }, work);
    // 裸画面不带时间，直接跟声音封在一起，声音会全堆到文件末尾，放的时候要两头跳着取：先过一道打上时间戳
    const stamp = start(['-v', 'error', '-framerate', String(fps), '-f', 'h264', '-i', 'pipe:0', '-c:v', 'copy', '-bsf:v', `setts=ts=N/(${fps}*TB)`, '-flush_packets', '1', '-f', 'nut', 'pipe:1'], ['pipe', 'pipe', 'pipe']);
    const mux = start(['-y', '-v', 'error', '-f', 'nut', '-i', 'pipe:0', ...(sound ? ['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', sound] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`]), '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '128k', '-ar', String(RATE), '-t', num(total / fps), ...hlsArgs(out)], ['pipe', 'ignore', 'pipe']);
    for (const s of [stamp.stdin, stamp.stdout, mux.stdin]) s.on('error', () => {});
    stamp.stdout.pipe(mux.stdin);
    mux.closed.then(() => stamp.stdout.resume());   // 封装先停了：剩下的读掉，别让前一道堵着
    try {
      for (let i = 0; i < plan.length; i++) {
        await ready[i].promise;
        if (!stamp.stdin.write(await readFile(names[i]))) await within(Promise.race([once(stamp.stdin, 'drain'), stamp.closed, mux.closed]), stall, '导出失败：封装卡住不动');
        for (const c of [mux, stamp]) if (c.exitCode !== null || c.signalCode !== null) throw new Error(`导出失败：${tail(c.err) || '封装中断'}`);
      }
      await Promise.all(workers);
      if (broke) throw broke;
    } catch (e) { broke ||= e; group.abort(); await Promise.all([...live].map(stopChild)); throw signal?.aborted ? signal.reason : broke; } finally { broke ||= new Error('停了'); await Promise.all(workers); }
    stamp.stdin.end();
    // 声音写进哪一段说不准：看目录里的文件
    const code = await watching(mux.done, { stall, sign: async () => (await Promise.all((await readdir(path.dirname(out))).map(n => fileSign(path.join(path.dirname(out), n))))).join(), what: '导出失败：封装卡住不动' });
    if (code === 0 && await stamp.done !== 0) throw new Error(`导出失败：${tail(stamp.err) || '封装中断'}`);
    if (code !== 0) throw new Error(`导出失败：${tail(mux.err)}`);
    await settleList(out);
    // 三天没用到的段删掉
    for (const n of await readdir(chunks).catch(() => [])) { const f = path.join(chunks, n), s = await stat(f).catch(() => null); if (s && Date.now() - s.mtimeMs > 3 * 864e5) await rm(f, { force: true }).catch(() => {}); }
  }
  const stopChild = child => {
    child.stdout?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    return child.closed;
  };
  try {
    const heard = audioClips(p), was = file;   // 声音照原来的片段放（画面换成挡好的，声音不变）
    const times = new Map(), lasts = new Map(), look = async q => { for (const c of videoClips(q)) if (c.kind !== 'image' && q.media[c.media]?.duration && !times.has(c.media)) { times.set(c.media, await timesOf(file(c.media))); lasts.set(c.media, await lastOf(file(c.media))); } };
    seek = (id, t) => seekPoint(times.get(id), t); last = id => lasts.get(id) ?? Infinity;
    if (videoClips(p).some(c => needsCover(p, c))) {
      const say = progress;
      await look(p);
      p = await bakeCovers(p, doc ? coversCache(doc) : path.join(dir, 'covers'), { windowArgs, file, seek, last, ffmpeg: FF(), IS_709 }, { signal, stall, progress: f => say(f * 0.5) });
      progress = f => say(0.5 + f * 0.5);
      file = id => p.media[id].baked || was(id);
    }
    // 动画先渲好，后面跟别的素材一样叠。进度里算前一半
    const drawn = videoClips(p).some(c => isGraphic(p.media[c.media]));
    if (drawn) {
      const say = progress;
      if (!doc) throw new Error('有 HTML 动画的工程要给工程文件的位置');
      p = await bake(p, doc, graphicsCache(doc), { signal, stall, progress: f => say(f * 0.5) });
      progress = f => say(0.5 + f * 0.5);
      const own = file;
      file = id => p.media[id].baked || own(id);
    }
    if (words.length) {
      texts = await renderTexts(p, words, dir);
      blank = path.join(dir, 'blank.png');
      await ffmpeg(['-v', 'error', '-f', 'lavfi', '-i', `color=c=black@0:s=${p.width}x${p.height},format=rgba`, '-frames:v', '1', '-y', blank], { signal, stall, what: '导出失败' });
      // 文字轨从下往上，跟 textClips 一个次序
      const on = new Set(words);
      tracks = [...p.tracks].reverse().map(t => ({ id: t.id, clips: t.items.filter(c => on.has(c)) })).filter(t => t.clips.length);
    }
    const sounds = heard;
    sound = sounds.length ? path.join(dir, 'mix.f32') : null;
    if (sound) await mixSounds(sounds, total / p.fps, sound, { media: id => p.media[id], file, signal, stall });
    await look(p);
    if (preview && chunks) { await joinChunks(); progress(1); return out; }
    const plan = windows(p), size = preview ? previewSize(p) : p, frameBytes = size.width * size.height * 3 / 2;
    const open = async i => {
      if (!plan[i]) return null;
      const w = plan[i], lists = [];
      for (const t of tracks) {
        const list = path.join(dir, `${t.id}-${i}.ffconcat`);
        await writeFile(list, captionList(t.clips, texts, blank, p.fps, w));
        lists.push(list);
      }
      const child = start(windowArgs(p, w, file, lists, { preview, seek, last }), ['ignore', 'pipe', 'pipe']);
      child.read = readPipe(child.stdout);
      return child;
    };
    const encoder = start(encodeArgs(p, to, { sound, preview, rev: preview ? '' : rev }), ['pipe', 'ignore', 'pipe']);
    encoder.stdin.on('error', () => {});
    // 编码器先没了：叫醒正等着它的那次写
    encoder.done.then(() => encoder.stdin.destroy(new Error('编码中断')), () => {});
    const broken = () => new Error(`导出失败：${tail(encoder.err) || '编码中断'}`);
    // 写进编码器；它跟不上就等它，它先没了就报错
    const feed = async chunk => {
      if (encoder.exitCode !== null || encoder.stdin.destroyed) throw broken();
      if (encoder.stdin.write(chunk)) return;
      const stop = new AbortController();
      try {
        await within(once(encoder.stdin, 'drain', { signal: stop.signal }).catch(() => { throw broken(); }), stall, '导出失败：编码卡住不动');
      } finally { stop.abort(); }
    };
    let ahead = await open(0), sent = 0;
    for (let i = 0; i < plan.length; i++) {
      const want = (plan[i].to - plan[i].from) * frameBytes;
      let child = ahead, got = 0;
      // 下一截先开着：它出满管道就自己停下等，轮到时马上有画面
      ahead = await open(i + 1);
      for (let n = 1; ; n++) {
        let at = 0, stuck = false;
        for (;;) {
          let r;
          try { r = await within(child.read(), stall, '卡住'); } catch (e) { if (!e.stuck) throw e; stuck = true; break; }
          if (r.done) break;
          // 重做的这一遍：已经给过编码器的画面跳过
          const fresh = r.value.subarray(Math.min(r.value.length, Math.max(0, got - at)));
          at += r.value.length;
          if (!fresh.length) continue;
          await feed(fresh);
          got += fresh.length; sent += fresh.length;
          progress(Math.min(0.99, sent / frameBytes / total));
        }
        if (!stuck) {
          const code = await child.done;
          if (code !== 0) throw new Error(`导出失败：${tail(child.err)}`);
          if (got !== want) throw new Error(`导出失败：第 ${plan[i].from}～${plan[i].to} 帧只出了 ${Math.floor(got / frameBytes)} 帧`);
          break;
        }
        await stopChild(child);
        if (n >= TRIES) throw new Error(`导出失败：ffmpeg 卡住不动，试了 ${n} 遍`);
        child = await open(i);
      }
    }
    encoder.stdin.end();
    // 收尾（写完最后几帧、把索引挪到文件头）长片要好一阵：看文件还动不动，不看总共花了多久
    if (await watching(encoder.done, { stall, sign: () => fileSign(to), what: '导出失败：编码卡住不动' }) !== 0) throw broken();
    if (to !== out) await renameRetry(to, out);
    if (preview) await settleList(out);
    progress(1);
    return out;
  } finally {
    await Promise.all([...live].map(stopChild));
    // 删干净了再从名单里划掉：正删着被打断，退出时还会再收一遍
    await rm(dir, { recursive: true, force: true });
    if (to !== out) await rm(to, { force: true });
    works.delete(dir); works.delete(to);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [doc, out] = process.argv.slice(2);
  if (!doc || !out) { console.error('用法：node engine/tools/export.mjs 工程.otio 成片.mp4'); process.exit(2); }
  await import('./process.mjs');   // 被打断、崩了时收尾
  const text = await readFile(doc, 'utf8'), p = fromOtio(JSON.parse(text));
  await exportProject(p, path.resolve(out), { rev: revOf(text), doc, progress: f => process.stderr.write(`\r${Math.round(f * 100)}%`) });
  process.stderr.write('\n');
  console.log(path.resolve(out));
}
