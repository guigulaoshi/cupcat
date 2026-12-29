// 剪辑给 Agent 用的命令行：看工程、做操作、加素材、识别字幕、导入导出 SRT、降噪、人声分离、踩点、去停顿、收拾素材、导出成片、交付成片、核对成片版本。调的是界面用的同一个核心库，改的是同一个工程文件。
// 用法：node engine/tools/cli.mjs <命令> <工程.otio> [参数…]；命令和操作的说明在 engine/AGENT.md。
// 会改工程的命令从头到尾占着锁（界面那时不能改），结束后一秒左右自己解开；每次都先读文件里最新的工程再改。
// 降噪、人声分离、踩点先在旁路文件夹里做好（不占锁，做得久界面照样能改），做好了再占锁改工程。
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm, access, stat, readdir, rename, mkdir, copyFile } from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createProject, end, findItem, beatsIn, allItems } from '../core/model.mjs';
import { apply } from '../core/ops.mjs';
import { parseSrt, formatSrt, groupWords } from '../core/srt.mjs';
import { totalFrames } from '../core/render.mjs';
import { readDoc, writeDoc, edit, hold, lockState } from '../store.mjs';
import { exportProject, exportSound, mediaFile } from './export.mjs';
import { deliver, preflightAudio, verifyExport } from './deliver.mjs';
import { sidecarDir, processFile } from './process.mjs';
import { scanPlugins, findPlugin } from './plugins.mjs';
import { paramValues, applyPatch } from '../core/plugins.mjs';
import { findMainRoot } from '../core/root.mjs';
import { readFableCut } from './fablecut.mjs';
import { check } from '../core/invariants.mjs';
import { withToolPath } from '../../compat/deps.mjs';
import { fileOf } from './portable.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

withToolPath();
// 缺 ffmpeg 这类工具时说人话：缺什么、去哪看怎么装
const missingTool = cmd => new Error(`缺 ${cmd}${/^ff/.test(cmd) ? '（装 ffmpeg 就有）' : ''}：跑 node ${path.join(appRoot, 'compat', 'deps.mjs')} 看怎么装`);
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 26, ...opts }, (e, stdout, stderr) => e ? reject(e.code === 'ENOENT' ? missingTool(cmd) : new Error(String(stderr || e.message).trim().split('\n').slice(-3).join(' '))) : resolve(stdout)));
// 预览（浏览器）和导出（ffmpeg）都画得出的图片；HEIC、TIFF 浏览器解不了，先转成 JPEG 或 PNG 再加
const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
const USAGE = `用法：node engine/tools/cli.mjs <命令> <工程.otio> [参数…]
  new <工程> [--name 名字] [--width 1080] [--height 1440] [--fps 30]   新建空工程
  show <工程> [--json]                                               看工程：素材、轨道、片段（编号、起止帧）
  do <工程> '<操作 JSON>' ['<操作 JSON>'…]                           照顺序做几步操作，一起存（- 表示从标准输入读一个 JSON 数组）
  media <工程> <文件>…                                               把文件加进素材表（不放进时间轴）
  captions <工程> [--lang zh] [--max-len 14] [--model 模型.bin]       把成片的声音识别成字幕（标点处断句，一条最多 max-len 个字），放进一条新文字轨
  srt-in <工程> <字幕.srt>                                           SRT 放进一条新文字轨
  srt-out <工程> <字幕.srt>                                          文字轨写成 SRT
  denoise <工程> <片段>…                                             降噪，片段的声音换成降好的
  separate <工程> <片段>… [--keep vocals|music]                       人声分离，片段的声音换成人声（vocals，默认）或伴奏（music）
  beats <工程> <片段>… [--every 1]                                    踩点：片段上标出节拍（跟着素材走；every 2 是隔一拍一个）
  pauses <工程> <片段>… [--min 0.5] [--pad 0.15] [--db -38]            去停顿：片段里比 min 秒长的安静处去掉（两头各留 pad 秒），后面的往前合上
  tidy <工程>                                                        收拾：没用到的插件版本从素材表去掉，旁路文件夹里没人用的文件移到废纸篓
  export <工程> <成片.mp4>                                           导出成片（审片、草稿用；成片里记着工程版本）
  deliver <工程> [--force]                                           交付成片：导到 final/<项目名>[-<版本名>].mp4，逐项检查全过才换上；已经是当前版本的跳过（--force 照样重导）
  check-audio <工程> [--json]                                        极速纯音频混音预检响度与真峰值（不渲染画面）
  verify <工程> <成片.mp4>                                           核对成片是不是从工程当前版本导出的，不是就非零退出并说原因
  import-fablecut <工程> <剪辑后台的工程名或编号> [--db 库]            把剪辑后台（FableCut）那个工程的最新版单向转成新工程（原工程不动，工程文件已经有了不覆盖）
操作有哪些、参数是什么见 engine/AGENT.md。时间一律是帧。`;

// 参数：--名字 值 的收成选项，别的按顺序
function parse(argv) {
  const rest = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--force') opts.force = true;
    else if (a.startsWith('--') && a.length > 2) opts[a.slice(2)] = argv[++i];
    else rest.push(a);
  }
  return { rest, opts };
}
const tc = (f, fps) => { const s = Math.floor(f / fps), ff = Math.round(f - s * fps); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}:${String(ff).padStart(2, '0')}`; };

// 看工程：给人和 Agent 读的几行字
export function describe(p, { rev, lock } = {}) {
  const out = [], total = totalFrames(p), on = v => v ? '开' : '关';
  out.push(`工程 ${p.name || '未命名'}  ${p.width}×${p.height}  ${p.fps} 帧/秒  总长 ${total} 帧（${tc(total, p.fps)}）${rev ? `  版本 ${rev}` : ''}${lock ? `  锁着（${lock.who}）` : ''}`);
  out.push(`开关 主轨磁吸 ${on(p.settings.magnet)}  自动吸附 ${on(p.settings.snap)}  联动 ${on(p.settings.link)}  预览轴 ${on(p.settings.preview)}`);
  out.push('素材');
  for (const [id, m] of Object.entries(p.media)) out.push(`  ${id} ${!m.video ? '音频' : m.duration > 0 ? '视频' : '图像'} ${m.name || ''} ${m.from ? `（${m.from} 的${m.label || '版本'}${m.offset ? `，从第 ${m.offset} 帧起` : ''}）` : ''}${m.duration > 0 ? `${m.duration} 帧 ` : ''}${m.video ? `${m.width}×${m.height} ` : ''}${m.video && m.duration > 0 ? (m.audio ? '有声 ' : '无声 ') : ''}${m.url}`);
  out.push('轨道（从上到下，上面的盖住下面的）');
  const WORD = { text: '文字', sticker: '贴纸', effect: '特效', video: '视频', audio: '音频' };
  for (const t of p.tracks) {
    out.push(`  ${t.id} ${t.role === 'main' ? '主轨' : t.role === 'captions' ? '字幕' : WORD[t.type]}${t.locked ? ' 锁定' : ''}${t.hidden ? ' 隐藏' : ''}${t.muted ? ' 静音' : ''}`);
    for (const c of [...t.items].sort((a, b) => a.start - b.start)) {
      const bits = [`${c.id}`, `${c.start}–${end(c)}`];
      if (c.kind === 'text') bits.push(`「${String(c.props.text ?? '').replace(/\n/g, '⏎')}」`);
      else bits.push(c.media || '', c.freeze ? `定格在 ${c.in}` : `入点 ${c.in}`, ...(c.speed !== 1 ? [`${c.speed} 倍速`] : []), c.name || '');
      if (c.props.volume != null) bits.push(`音量 ${c.props.volume}`);
      if (c.props.fadeIn) bits.push(`淡入 ${c.props.fadeIn}`);
      if (c.props.fadeOut) bits.push(`淡出 ${c.props.fadeOut}`);
      if (c.props.sound) bits.push(`声音换成 ${c.props.sound}`);
      const beat = beatsIn(c).length;
      if (beat) bits.push(`节拍 ${beat} 个`);
      if (c.markers.length) bits.push(`标记 ${c.markers.map(m => m.at).join(',')}`);
      if (!c.enabled) bits.push('停用');
      if (c.link) bits.push(`跟着 ${c.link.to}`);
      out.push(`    ${bits.filter(Boolean).join(' ')}`);
    }
  }
  if (p.markers.length) out.push(`标记 ${p.markers.map(m => m.at).join(' ')}`);
  return out.join('\n');
}

// 画面带不带透明：VP9 的 WebM 记在 alpha_mode 上（解出来是 yuv420p），PNG 这类看像素格式
const alphaOf = v => !!v && (v.tags?.alpha_mode === '1' || v.tags?.ALPHA_MODE === '1' || /^(rgba|bgra|argb|abgr|ya|yuva|gbrap|pal8)/.test(v.pix_fmt || ''));
// 一个文件是什么素材：{ name, url, duration（帧）, video, audio, width, height }
export async function probe(file, fps) {
  const abs = path.resolve(file);
  await access(abs);
  if (['.heic', '.heif', '.tif', '.tiff'].includes(path.extname(abs).toLowerCase())) throw new Error(`HEIC、TIFF 预览放不了，先转成 JPEG 或 PNG：${file}`);
  const info = JSON.parse(await run(process.env.VIBECUT_FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,pix_fmt,width,height,duration,channels:stream_tags=rotate,alpha_mode:stream_side_data=rotation:stream_disposition=attached_pic', '-of', 'json', abs]));
  // 歌曲里带的封面也是一条视频流（attached_pic），不算画面：带封面的 mp3、m4a 是音频
  const v = (info.streams || []).find(s => s.codec_type === 'video' && !s.disposition?.attached_pic), a = (info.streams || []).find(s => s.codec_type === 'audio');
  if (!v && !a) throw new Error(`不是视频、图片或音频：${file}`);
  const image = !!v && IMAGES.includes(path.extname(abs).toLowerCase());
  const seconds = Number(info.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0;
  if (!image && Math.round(seconds * fps) < 1) throw new Error(`太短或者读不出长度：${file}`);
  const turn = Math.abs(Number(v?.tags?.rotate ?? v?.side_data_list?.find(d => d.rotation != null)?.rotation ?? 0)) % 180 === 90;
  return { name: path.basename(abs, path.extname(abs)), url: pathToFileURL(abs).href, duration: image ? 0 : Math.round(seconds * fps), video: !!v, audio: !image && !!a, width: v ? (turn ? v.height : v.width) : 0, height: v ? (turn ? v.width : v.height) : 0, ...(a?.channels && !image ? { channels: a.channels } : {}), ...(alphaOf(v) ? { alpha: true } : {}) };
}

// 处理插件的简写：命令名 → 插件编号
const SHORT = { denoise: 'denoise-df3', repair: 'repair-clearvoice', separate: 'separate-demucs', beats: 'beats', captions: 'captions-whisper', matte: 'matte-birefnet' };
// 不是插件参数、由命令行自己用的选项
const HOST_OPTS = ['keep', 'every', 'max-len', 'model', 'json'];

// 片段现在放的是哪个素材的声音（视频换过声音的是换上的那个）
const soundOf = c => c.kind === 'video' && c.props.sound ? c.props.sound : c.media;
// 插件要处理的是片段的声音（换声音、踩点、要先把声音解成 wav 的），不是画面
const wantsSound = plugin => plugin.apply === 'sound' || plugin.apply === 'beats' || !!plugin.audio;

// 插件要处理的片段：回片段，不合适的报出来
function targetClip(p, id, plugin) {
  const found = findItem(p, id);
  if (!found) throw new Error(`没有这一段：${id}`);
  const c = found.item;
  if (wantsSound(plugin)) {
    if ((c.kind !== 'video' && c.kind !== 'audio') || c.freeze || !p.media[soundOf(c)]?.audio) throw new Error(`这段没有声音：${id}`);
    if (c.props.audioOff) throw new Error(`${id} 的声音已经分离出去了，对分离出来的那段音频做`);
  } else {
    if (c.kind !== 'video' || !p.media[c.media]?.video) throw new Error(`这段没有画面：${id}`);
    if (plugin.apply === 'picture' && c.props.sound) throw new Error(`${id} 的声音换过（降噪、分离），先做画面再处理声音`);
  }
  return c;
}
const sourceOf = (c, plugin) => wantsSound(plugin) ? soundOf(c) : c.media;
// input 是 range 时用片段用到的那一截素材（秒）：从入点起，长度按变速算；图片和定格不截
function rangeOf(p, c, plugin) {
  const m = p.media[c.media];
  if (plugin.input !== 'range' || !(m.duration > 0)) return null;
  return { from: c.in / p.fps, seconds: (c.freeze ? 1 : Math.ceil(c.duration * c.speed)) / p.fps, frames: c.freeze ? 1 : Math.ceil(c.duration * c.speed), in: c.in };
}

// 每个片段做一次插件（同一份素材、同一截只做一次），回 Map(片段编号 → { src, range, files, data })
async function perClip(file, ids, plugin, params, log) {
  if (!ids.length) throw new Error('要给片段编号');
  const { project } = await readDoc(file), dir = sidecarDir(file), done = new Map(), out = new Map();
  for (const id of ids) {
    const c = targetClip(project, id, plugin), media = sourceOf(c, plugin), m = project.media[media], src = mediaFile(project, media), range = rangeOf(project, c, plugin);
    // 这个插件不再处理的（素材的 made 记着它是哪个插件做出来的）
    if (m.made && (plugin.refuse || []).includes(m.made)) throw new Error(`${id} 用的已经是「${await pluginName(m.made)}」做出来的素材，「${plugin.name || plugin.id}」不再处理它`);
    const key = JSON.stringify([src, range]);
    if (!done.has(key)) done.set(key, processFile(plugin, { src, dir, params, range: range && { from: range.from, seconds: range.seconds }, fps: project.fps, log }));
    out.set(id, { src, range, media, ...(await done.get(key)) });
  }
  return out;
}
const pluginName = async id => { const m = (await scanPlugins()).plugins.find(x => x.id === id); return m?.name || id; };

// 改工程时再看一眼：处理的时候这段换了素材或改了范围，就不拿旧素材的结果去改
function sameSource(p, id, plugin, src, range = null) {
  const c = targetClip(p, id, plugin);
  if (mediaFile(p, sourceOf(c, plugin)) !== src) throw new Error(`处理的时候 ${id} 换了素材，再做一次`);
  if (range) {
    const now = rangeOf(p, c, plugin);
    if (!now || now.in !== range.in || now.frames !== range.frames) throw new Error(`处理的时候 ${id} 改过入点或长度，再做一次`);
  }
  return c;
}
// 插件做出来的文件当素材：记着是哪个插件做的（made）、从哪个素材做的（from）、是哪一份（output）、片段上显示的角标（badge）
// offset：只做了片段用到的那一截（range）时，新素材的第 0 帧是原素材的第几帧
// params 是这次用的插件参数，记在素材上（交付时从响度插件的参数取目标响度）
async function madeMedia(out, p, from, plugin, output, { fill = true, offset = 0, params = null } = {}) {
  const x = await probe(out, p.fps), m = p.media[from], label = plugin.outputs?.[output] || plugin.name || plugin.id;
  // 声音比原素材短一点的也换得上（后面是静音）
  return { ...x, name: `${m.name || x.name}（${label}）`, duration: fill ? Math.max(x.duration, m.duration || 0) : x.duration, made: plugin.id, from, label, ...(offset ? { offset } : {}), ...(plugin.outputs ? { output } : {}), ...(plugin.badge ? { badge: plugin.badge } : {}), ...(params && Object.keys(params).length ? { params } : {}) };
}
// 素材表里已有同一个文件就用它，没有就加：回 { project, id }
function addOnce(p, media) {
  const have = Object.entries(p.media).find(([, m]) => m.url === media.url)?.[0];
  // 早先加进来、没记插件参数的补上
  if (have && media.params && !p.media[have].params) return { project: { ...p, media: { ...p.media, [have]: { ...p.media[have], params: media.params } } }, id: have };
  if (have) return { project: p, id: have };
  const r = apply(p, { type: 'addMedia', media });
  return { project: r.project, id: r.result };
}
// 片段的声音换成 media：视频是换上这份声音（片段不拆开），音频是换成这个素材
function swapSound(p, id, media) {
  const c = findItem(p, id).item, r = addOnce(p, media);
  if (c.kind === 'video') return apply(r.project, { type: 'props', ids: [id], props: { sound: r.id } }).project;
  return apply(r.project, { type: 'replace', id, media: r.id, in: c.in }).project;
}
// 片段的画面换成 media（做的是片段用到的那一截：从新素材第 0 帧用起；图片、整段做的照原来的入点）
function swapPicture(p, id, media, range) {
  const c = findItem(p, id).item, r = addOnce(p, media);
  return apply(r.project, { type: 'replace', id, media: r.id, in: range ? 0 : c.in }).project;
}

// 隔几拍取一拍时从哪一拍起：挑那几拍加起来最响的
function everyOf(list, strength, every) {
  let best = 0, phase = 0;
  for (let k = 0; k < every; k++) { const s = list.reduce((a, _, i) => a + (i % every === k ? strength?.[i] ?? 0 : 0), 0); if (s > best) { best = s; phase = k; } }
  return list.filter((_, i) => i % every === phase);
}

// 命令行给的 --名字 值 按插件参数的类型变成值
function givenParams(plugin, opts) {
  const out = {}, spec = plugin.params || {};
  for (const [k, v] of Object.entries(opts)) {
    if (HOST_OPTS.includes(k)) continue;
    const d = spec[k];
    if (!d) throw new Error(`插件 ${plugin.id} 没有参数 ${k}`);
    out[k] = d.type === 'bool' ? v === 'true' || v === '1' : d.type === 'string' ? String(v) : Number(v);
  }
  return paramValues(plugin, out);
}

// 插件列表（给人和 Agent 读）
function listPlugins({ plugins, broken }) {
  const out = ['处理插件'];
  for (const m of plugins) {
    const ps = Object.entries(m.params || {}).map(([k, d]) => `--${k} ${d.type}（默认 ${JSON.stringify(d.default)}${d.name ? `，${d.name}` : ''}）`);
    const short = Object.entries(SHORT).find(([, v]) => v === m.id)?.[0];
    out.push(`  ${m.id}  ${m.name || ''}${short ? `  简写 ${short}` : ''}  处理 ${m.input}，结果 ${m.apply}${m.outputs ? `  出 ${Object.entries(m.outputs).map(([k, v]) => `${k}（${v}）`).join('、')}` : ''}`);
    if (m.about) out.push(`    ${m.about}`);
    if (ps.length) out.push(`    参数 ${ps.join('；')}`);
  }
  if (broken.length) { out.push('用不了的插件'); for (const b of broken) out.push(`  ${b.dir}：${b.errors.join('；')}`); }
  return out.join('\n');
}

// 跑一个处理插件、把结果放进工程（先做文件，不占锁；做好了占锁改工程）
async function runPlugin(file, plugin, ids, opts) {
  const params = givenParams(plugin, opts), log = t => process.stderr.write(`${t}\n`);
  if (opts.model) process.env.CUPCAT_WHISPER_MODEL = path.resolve(opts.model);
  if (plugin.apply === 'sound' && plugin.outputs && opts.keep != null && !Object.hasOwn(plugin.outputs, opts.keep)) throw new Error(`--keep 只能是 ${Object.keys(plugin.outputs).join(' 或 ')}`);
  if (opts.every != null && !(Number.isInteger(Number(opts.every)) && Number(opts.every) >= 1)) throw new Error('--every 要是正整数');
  const maxLen = opts['max-len'] != null ? Number(opts['max-len']) : undefined;
  let made = null, whole = null;
  if (plugin.input === 'clip' || plugin.input === 'range') made = await perClip(file, ids, plugin, params, log);
  else if (plugin.input === 'mix') {
    // 成片的声音：先混成一个 wav 再交给插件（每次都不一样，不存）
    const tmp = await mkdtemp(path.join(tmpdir(), 'vibecut-mix-'));
    try {
      const { project } = await readDoc(file), wav = path.join(tmp, 'mix.wav');
      await exportSound(project, wav);
      whole = await processFile(plugin, { src: wav, dir: sidecarDir(file), params, fps: project.fps, keep: false, log });
    } finally { await rm(tmp, { recursive: true, force: true }); }
  } else {
    const { project } = await readDoc(file);
    whole = await processFile(plugin, { dir: sidecarDir(file), params, fps: project.fps, extra: { project, clips: ids }, log });
  }
  const lease = await hold(file, 'agent', { what: `${plugin.name || plugin.id}${await clipNames(file, ids)}` });
  try {
    if (plugin.apply === 'sound' || plugin.apply === 'picture') {
      const output = plugin.apply === 'picture' ? 'picture' : opts.keep || (plugin.outputs ? Object.keys(plugin.outputs)[0] : 'sound');
      const ready = new Map();
      for (const [id, x] of made) {
        if (!x.files[output]) throw new Error(`插件 ${plugin.id} 没交回 ${output}`);
        if (!ready.has(x.files[output])) ready.set(x.files[output], await madeMedia(x.files[output], (await readDoc(file)).project, x.media, plugin, output, { fill: plugin.apply === 'sound', offset: plugin.apply === 'picture' && x.range ? x.range.in : 0, params }));
      }
      const { rev } = await edit(file, p => {
        for (const [id, x] of made) {
          sameSource(p, id, plugin, x.src, x.range);
          p = plugin.apply === 'sound' ? swapSound(p, id, ready.get(x.files[output])) : swapPicture(p, id, ready.get(x.files[output]), x.range);
        }
        return { project: p };
      }, { held: true });
      return { rev, clips: ids, files: [...ready.keys()] };
    }
    if (plugin.apply === 'beats') {
      const every = Number(opts.every) || 1;
      const { rev, result } = await edit(file, p => {
        const out = {};
        for (const [id, x] of made) {
          sameSource(p, id, plugin, x.src, x.range);
          const { bpm, beats: list = [], strength } = x.data || {};
          // 素材第几秒 → 素材第几帧（节拍跟着素材走）
          const frames = everyOf(list, strength, every).map(b => Math.round(b * p.fps));
          p = apply(p, { type: 'beats', id, frames }).project;
          out[id] = { bpm, count: beatsIn(findItem(p, id).item).length };
        }
        return { project: p, result: out };
      }, { held: true });
      return { rev, beats: result };
    }
    if (plugin.apply === 'captions') {
      const words = whole?.data?.words || [...(made?.values() || [])].flatMap(x => x.data?.words || []);
      const { rev, result, project } = await edit(file, p => {
        const items = groupWords(words, p.fps, maxLen || undefined);
        if (!items.length) throw new Error('没有字幕');
        return apply(p, { type: 'captions', items });
      }, { held: true });
      return { rev, track: result, count: project.tracks.find(t => t.id === result).items.length };
    }
    // ops：插件交回的操作验过再收，哪一步不对整串不收
    const ops = whole ? whole.ops : [...made.values()].flatMap(x => x.ops);
    const { rev, result } = await edit(file, p => { const r = applyPatch(p, ops, plugin.id); return { project: r.project, result: r.results }; }, { held: true });
    return { rev, results: result };
  } finally { await lease.release(); }
}

// 文件内容的指纹（sha256）
export const hashFile = file => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('error', reject).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex')));
});
// 素材的本机文件路径（file: 地址或者直接写的绝对路径），别的回 null
const localPath = fileOf;
// 素材表里有没有同样内容的：先比地址，再比指纹（表里没记指纹的、文件一样大的当场算）；文件已经不在了的不算
async function sameContent(p, m, size) {
  const byUrl = Object.entries(p.media).find(([, x]) => x.url === m.url);
  if (byUrl) return byUrl[0];
  for (const [id, x] of Object.entries(p.media)) {
    const f = localPath(x.url), s = f && await stat(f).catch(() => null);
    if (!s) continue;
    if (x.hash) { if (x.hash === m.hash) return id; continue; }
    if (s.size === size && await hashFile(f) === m.hash) return id;
  }
  return null;
}

// 把文件加进工程的素材表（不放进时间轴），回 { rev, media: [素材编号] }；表里已经有同样内容的（同一个文件，或者别处的一模一样的一份）不重复加，回已有的编号。
// held：调用的人已经占着锁（命令行）；不然这里占一下锁再改
export async function addMedia(file, paths, { held = false, who = 'agent' } = {}) {
  const fps = (await readDoc(file)).project.fps, found = [];
  for (const f of paths) { const abs = path.resolve(f), m = await probe(abs, fps); m.hash = await hashFile(abs); found.push({ m, size: (await stat(abs)).size }); }
  const lease = held ? null : await hold(file, who, { what: `加素材「${paths.map(f => path.basename(f)).join('、')}」` });
  try {
    const { project } = await readDoc(file), same = [];
    for (const { m, size } of found) same.push(await sameContent(project, m, size));
    const { rev, result } = await edit(file, p => {
      const ids = [];
      found.forEach(({ m }, i) => {
        // 读完到改之间别人加了同样内容的（文件还在），也算有了
        const have = same[i] && p.media[same[i]] ? same[i] : Object.entries(p.media).find(([, x]) => x.url === m.url || (x.hash && x.hash === m.hash && existsSync(localPath(x.url) || '')))?.[0];
        if (have) { ids.push(have); return; }
        const r = apply(p, { type: 'addMedia', media: m }); p = r.project; ids.push(r.result);
      });
      return { project: p, result: ids };
    }, { held: true, who });
    return { rev, media: result };
  } finally { await lease?.release(); }
}

// 锁上写的「在做什么」里片段的叫法：「名字」，好几段的写第一段和一共几段
async function clipNames(file, ids) {
  const { project } = await readDoc(file).catch(() => ({ project: null }));
  const names = (ids || []).map(id => { const c = project && findItem(project, id)?.item; return c ? c.name || project.media[c.media]?.name || id : id; });
  return names.length ? `「${names[0]}」${names.length > 1 ? `等 ${names.length} 段` : ''}` : '';
}
// do 里的操作叫什么（锁上写在做什么用）
const OP_NAMES = { add: '添加', delete: '删除', move: '移动', paste: '粘贴', split: '分割', splitAll: '分割', cut: '裁剪', trim: '裁剪', roll: '调剪切点', slip: '重选时段', replace: '替换', freeze: '定格', speed: '变速', props: '改属性', text: '改字幕', splitText: '拆字幕', captions: '放字幕', toggleEnabled: '停用', trackFlag: '改轨道', marker: '加标记', beats: '踩点', pluginData: '改插件数据', group: '组合', ungroup: '解组', detachAudio: '分离音频', restoreAudio: '还原音频', setting: '改开关', linkTypes: '改联动', addMedia: '加素材', version: '换版本', removeMedia: '去掉素材', drop: '去停顿' };
const opsWhat = ops => [...new Set(ops.map(o => OP_NAMES[o?.type] || '改工程'))].join('、');

// 片段里的安静处（片段里第几帧 [起, 止]）：ffmpeg 的 silencedetect 听片段用到的那一截声音；比 min 秒长的算，两头各留 pad 秒
async function pausesOf(p, c, { min, pad, db }) {
  const sound = c.kind === 'video' && c.props.sound ? c.props.sound : c.media, src = mediaFile(p, sound);
  const from = c.in / p.fps, seconds = c.duration * c.speed / p.fps;
  const cmd = process.env.VIBECUT_FFMPEG || 'ffmpeg';
  const err = await new Promise((resolve, reject) => execFile(cmd, ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(seconds), '-i', src, '-vn', '-af', `silencedetect=noise=${db}dB:d=${min}`, '-f', 'null', '-'], { maxBuffer: 1 << 26 }, (e, _out, stderr) => e ? reject(e.code === 'ENOENT' ? missingTool(cmd) : new Error(String(stderr || e.message).trim().split('\n').slice(-2).join(' '))) : resolve(String(stderr))));
  const out = [];
  let open = null;
  for (const line of err.split('\n')) {
    const a = /silence_start: (-?[\d.]+)/.exec(line), b = /silence_end: (-?[\d.]+)/.exec(line);
    if (a) open = Math.max(0, Number(a[1]));
    if (b && open != null) { out.push([open, Number(b[1])]); open = null; }
  }
  if (open != null) out.push([open, seconds]);
  const frame = t => t * p.fps / c.speed;
  return out.map(([s, e]) => [Math.ceil(frame(s + pad)), Math.min(c.duration, Math.floor(frame(e - pad)))]).filter(([a, b]) => b - a >= 1);
}
// 去停顿：每段先听出安静处（不占锁），再占锁一起去掉；回每段去掉了几处、多少帧
async function cutPauses(file, ids, opts) {
  if (!ids.length) throw new Error('要给片段编号');
  const min = opts.min != null ? Number(opts.min) : 0.5, pad = opts.pad != null ? Number(opts.pad) : 0.15, db = opts.db != null ? Number(opts.db) : -38;
  if (!(min > 0) || !(pad >= 0) || !(db < 0) || pad * 2 >= min) throw new Error('--min 要大于 0、--pad 不小于 0 且两倍比 min 小、--db 是负数');
  const { project } = await readDoc(file), found = new Map();
  for (const id of ids) {
    const c = findItem(project, id)?.item;
    if (!c) throw new Error(`没有这一段：${id}`);
    if ((c.kind !== 'video' && c.kind !== 'audio') || c.freeze) throw new Error(`这段没有声音：${id}`);
    found.set(id, { media: c.media, sound: c.props.sound, in: c.in, duration: c.duration, ranges: await pausesOf(project, c, { min, pad, db }) });
  }
  const lease = await hold(file, 'agent', { what: `去停顿${await clipNames(file, ids)}` });
  try {
    const { rev, result } = await edit(file, p => {
      const out = {};
      for (const [id, x] of found) {
        const c = findItem(p, id)?.item;
        if (!c || c.media !== x.media || c.props.sound !== x.sound || c.in !== x.in || c.duration !== x.duration) throw new Error(`听的时候 ${id} 改过了，再做一次`);
        if (x.ranges.length) p = apply(p, { type: 'drop', id, ranges: x.ranges }).project;
        out[id] = { pauses: x.ranges.length, frames: x.ranges.reduce((n, [a, b]) => n + b - a, 0) };
      }
      return { project: p, result: out };
    }, { held: true });
    return { rev, clips: result };
  } finally { await lease.release(); }
}

// 移到废纸篓（重名的加时间）
export async function toTrash(f) {
  const bin = process.env.VIBECUT_TRASH || path.join(homedir(), '.Trash'), base = path.basename(f);
  await mkdir(bin, { recursive: true });
  let to = path.join(bin, base);
  if (await access(to).then(() => true, () => false)) to = path.join(bin, `${path.basename(base, path.extname(base))} ${Date.now()}${path.extname(base)}`);
  try { await rename(f, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await copyFile(f, to);
    await rm(f);
  }
  return to;
}
// 收拾：插件做出来、没有片段在用的版本从素材表去掉；旁路文件夹里没有素材引用的文件移到废纸篓（要用时照做法再做一份）。
// 不动的：只记数据、不带文件的清单（转写、停顿这些），十分钟内改过的文件（插件可能正在写）
const FRESH_MS = 10 * 60 * 1000;
async function tidyProject(file) {
  const lease = await hold(file, 'agent', { what: '收拾素材' });
  try {
    const { rev, project, result } = await edit(file, p => {
      const used = new Set(allItems(p).flatMap(c => [c.media, c.props.sound].filter(Boolean)));
      const gone = Object.keys(p.media).filter(id => p.media[id].made && !used.has(id));
      return { project: gone.length ? apply(p, { type: 'removeMedia', ids: gone }).project : p, result: gone };
    }, { held: true });
    const dir = sidecarDir(file), keep = new Set(Object.values(project.media).map(m => localPath(m.url)).filter(Boolean).map(f => path.resolve(f)));
    // 同一个项目的别的版本（剪辑.en.otio 这类）常从这份复制出来，素材指着同一个旁路文件夹：它们用着的也留；有一份读不懂就都不移
    const other = (await readdir(path.dirname(file))).filter(n => n.endsWith('.otio') && !n.startsWith('.') && path.join(path.dirname(file), n) !== path.resolve(file));
    const unread = [];
    for (const n of other) {
      const p = await readDoc(path.join(path.dirname(file), n)).then(r => r.project, () => null);
      if (!p) { unread.push(n); continue; }
      for (const m of Object.values(p.media)) { const f = localPath(m.url); if (f) keep.add(path.resolve(f)); }
    }
    if (unread.length) return { rev, removed: result, trashed: [], unread };
    const trashed = [];
    for (const n of await readdir(dir).catch(() => [])) {
      if (n.startsWith('.')) continue;
      const f = path.join(dir, n), s = await stat(f);
      if (!s.isFile() || Date.now() - s.mtimeMs < FRESH_MS) continue;
      // 插件的清单（<插件>-<指纹>.json）：只记数据的留着；记了文件的，那些文件都还要用就留着；读不懂的留着
      if (n.endsWith('.json')) {
        const files = await readFile(f, 'utf8').then(t => Object.values(JSON.parse(t).files || {})).catch(() => null);
        if (!files?.length || files.every(x => keep.has(path.resolve(dir, x)))) continue;
      } else if (keep.has(path.resolve(f))) continue;
      trashed.push(await toTrash(f));
    }
    return { rev, removed: result, trashed };
  } finally { await lease.release(); }
}

async function main(argv) {
  const { rest, opts } = parse(argv), [cmd, doc, ...args] = rest;
  if (cmd === 'plugins') { const found = await scanPlugins(); console.log(opts.json ? JSON.stringify(found, null, 2) : listPlugins(found)); return 0; }
  if (!cmd || !doc) { console.error(USAGE); return 2; }
  const file = path.resolve(doc);
  if (cmd === 'new') {
    const p = createProject({ name: opts.name || path.basename(file, '.otio'), fps: Number(opts.fps) || 30, width: Number(opts.width) || 1080, height: Number(opts.height) || 1440, autoSize: !opts.width && !opts.height });
    const { rev } = await writeDoc(file, p, { rev: null });
    console.log(`建好了 ${file}（版本 ${rev}）`);
    return 0;
  }
  if (cmd === 'import-fablecut') {
    if (!args[0]) throw new Error('要给剪辑后台的工程名或编号');
    if (await access(file).then(() => true, () => false)) throw new Error(`已经有这个工程文件了，不覆盖：${file}`);
    const { project, source } = readFableCut({ project: args[0], ...(opts.db ? { db: path.resolve(opts.db) } : {}) });
    const problems = check(project);
    if (problems.length) throw new Error(`转出来的工程不合规：${problems.slice(0, 3).join('；')}`);
    const { rev } = await writeDoc(file, project, { rev: null });
    console.log(`转好了 ${file}（版本 ${rev}）：${source.name} 第 ${source.revision} 版，${source.clips} 段 → ${project.tracks.reduce((n, t) => n + t.items.length, 0)} 段${source.missing.length ? `；找不到文件的素材 ${source.missing.length} 个，用到它们的片段没转` : ''}`);
    return 0;
  }
  if (cmd === 'show') {
    const { project, rev } = await readDoc(file);
    console.log(opts.json ? JSON.stringify(project, null, 2) : describe(project, { rev, lock: await lockState(file) }));
    return 0;
  }
  if (cmd === 'srt-out') {
    if (!args[0]) throw new Error('要给 SRT 文件的路径');
    const { project } = await readDoc(file);
    await writeFile(path.resolve(args[0]), formatSrt(project));
    console.log(path.resolve(args[0]));
    return 0;
  }
  if (cmd === 'export') {
    if (!args[0]) throw new Error('要给成片的路径');
    const { project, rev } = await readDoc(file), out = path.resolve(args[0]);
    await exportProject(project, out, { rev, progress: f => process.stderr.write(`\r${Math.round(f * 100)}%`) });
    process.stderr.write('\n');
    console.log(out);
    return 0;
  }
  if (cmd === 'deliver') {
    const r = await deliver(file, { force: !!opts.force, log: t => console.log(t), progress: f => process.stderr.write(`\r${Math.round(f * 100)}%`) });
    if (!r.skipped) process.stderr.write('\n');
    return 0;
  }
  if (cmd === 'check-audio') {
    const r = await preflightAudio(file);
    if (opts.json) console.log(JSON.stringify(r));
    else if (r.silent) console.log('工程里没有声音，跳过响度预检');
    else if (r.ok) console.log(`音频预检通过：${r.detail}`);
    else console.error(r.reason || r.detail);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'verify') {
    if (!args[0]) throw new Error('要给成片的路径');
    const r = await verifyExport(file, path.resolve(args[0]), { checkCover: !opts['no-cover'] });
    if (!r.ok) { console.error(r.reason); return 1; }
    console.log(`成片是从工程当前版本（${r.rev}）导出的`);
    return 0;
  }
  // 下面的都要改工程：先看命令认不认识、工程在不在
  const plugin = cmd === 'run' ? args[0] : SHORT[cmd];
  if (!['do', 'media', 'srt-in', 'run', 'pauses', 'tidy'].includes(cmd) && !plugin) { console.error(USAGE); return 2; }
  await access(file).catch(() => { throw new Error(`没有这个工程：${file}`); });
  if (cmd === 'pauses') { console.log(JSON.stringify(await cutPauses(file, [...new Set(args)], opts))); return 0; }
  if (cmd === 'tidy') { console.log(JSON.stringify(await tidyProject(file))); return 0; }
  if (cmd === 'run' || plugin) {
    if (!plugin) throw new Error('要给插件编号（node engine/tools/cli.mjs plugins 看有哪些）');
    const m = await findPlugin(plugin);
    console.log(JSON.stringify(await runPlugin(file, m, [...new Set(cmd === 'run' ? args.slice(1) : args)], opts)));
    return 0;
  }
  const ops = cmd !== 'do' ? null : args.length === 1 && args[0] === '-' ? JSON.parse(await (async () => { process.stdin.setEncoding('utf8'); let t = ''; for await (const c of process.stdin) t += c; return t; })()) : args.map(a => JSON.parse(a));
  if (cmd === 'do' && (!Array.isArray(ops) || !ops.length)) throw new Error('没给操作');
  const what = cmd === 'do' ? opsWhat(ops) : cmd === 'media' ? `加素材「${args.map(f => path.basename(f)).join('、')}」` : '放字幕';
  const lease = await hold(file, 'agent', { what });
  try {
    const change = async fn => { const r = await edit(file, fn, { held: true }); return r; };
    if (cmd === 'do') {
      const { rev, result } = await change(p => { const results = []; for (const op of ops) { const r = apply(p, op); p = r.project; results.push(r.result ?? null); } return { project: p, result: results }; });
      console.log(JSON.stringify({ rev, results: result }));
    } else if (cmd === 'media') {
      if (!args.length) throw new Error('要给素材文件');
      console.log(JSON.stringify(await addMedia(file, args, { held: true })));
    } else if (cmd === 'srt-in') {
      if (!args[0]) throw new Error('要给 SRT 文件');
      const srt = await readFile(path.resolve(args[0]), 'utf8');
      const { rev, result, project } = await change(p => {
        const items = parseSrt(srt, p.fps);
        if (!items.length) throw new Error('没有字幕');
        return apply(p, { type: 'captions', items });
      });
      const track = project.tracks.find(t => t.id === result);
      console.log(JSON.stringify({ rev, track: result, count: track.items.length }));
    } else { console.error(USAGE); return 2; }
    return 0;
  } finally { await lease.release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
