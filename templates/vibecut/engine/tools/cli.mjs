// 剪辑给 Agent 用的命令行：看工程、做操作、加素材、识别字幕、导入导出 SRT、降噪、人声分离、踩点、去停顿、收拾素材、导出成片、交付成片、核对成片版本。调的是界面用的同一个核心库，改的是同一个工程文件。
// 用法：node engine/tools/cli.mjs <命令> <工程.otio> [参数…]；命令和操作的说明在 engine/AGENT.md。
// 会改工程的命令从头到尾占着锁（界面那时不能改），结束后一秒左右自己解开；每次都先读文件里最新的工程再改。
// 降噪、人声分离、踩点先在旁路文件夹里做好（不占锁，做得久界面照样能改），做好了再占锁改工程。
import { execFile } from 'node:child_process';
import { readFile, writeFile, rm, access, stat, readdir, rename, mkdir, copyFile } from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createProject, end, findItem, beatsIn, rootOf, offsetOf } from '../core/model.mjs';
import { apply } from '../core/ops.mjs';
import { parseSrt, formatSrt } from '../core/srt.mjs';
import { totalFrames } from '../core/render.mjs';
import { readDoc, writeDoc, edit, hold, lockState } from '../store.mjs';
import { listPast, readPast } from '../past.mjs';
import { addOption, askChoice, dropChoice, goTo, readTree, startChoice, treeTexts, turn } from '../tree.mjs';
import { usedIds } from '../in-use.mjs';
import { changes } from '../core/changes.mjs';
import { fromOtio } from '../core/otio.mjs';
import { exportProject, mediaFile } from './export.mjs';
import { deliver, loudnessTarget, preflightAudio, verifyExport } from './deliver.mjs';
import { sidecarDir, processFile } from './process.mjs';
import { lookAll, lookDir } from './look.mjs';
import { still } from './hdr.mjs';
import { readNote, writeNote } from './notes.mjs';
import { NAMES } from '../core/steady.mjs';
import { scanPlugins, findPlugin } from './plugins.mjs';
import { FUNCTIONS, functionsCommand, listFunctions, pluginFor, refuses } from './functions.mjs';
import { paramValues, applyPatch, PluginError } from '../core/plugins.mjs';
import { findMainRoot } from '../core/root.mjs';
import { readFableCut } from './fablecut.mjs';
import { check } from '../core/invariants.mjs';
import { withToolPath } from '../../compat/deps.mjs';
import { fileOf } from './portable.mjs';
import { swapsSize } from './orient.mjs';
import { captionsFrom, realign, soundSign, withMix } from './captions.mjs';
import { planSound, treatSound } from './sound.mjs';
import { AMBIENCE, summary } from '../core/sound-plan.mjs';
import { addGraphic, flatten, setGraphic } from './graphics.mjs';
import { coverBox, findFaces, report, setCover, skipFaces } from './faces.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

withToolPath();
// 缺 ffmpeg 这类工具时说人话：缺什么、去哪看怎么装
const missingTool = cmd => new Error(`缺 ${cmd}${/^ff/.test(cmd) ? '（装 ffmpeg 就有）' : ''}：跑 node ${path.join(appRoot, 'compat', 'deps.mjs')} 看怎么装`);
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 26, ...opts }, (e, stdout, stderr) => e ? reject(e.code === 'ENOENT' ? missingTool(cmd) : new Error(String(stderr || e.message).trim().split('\n').slice(-3).join(' '))) : resolve(stdout)));
// 预览（浏览器）和导出（ffmpeg）都画得出的图片；HEIC、TIFF 浏览器解不了，先转成 JPEG 或 PNG 再加
const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
// 进度写在同一行，百分数变了才写
const percent = () => { let last = -1; return f => { const n = Math.round(f * 100); if (n !== last) process.stderr.write(`\r${last = n}%`); }; };
const USAGE = `用法：node engine/tools/cli.mjs <命令> <工程.otio> [参数…]
  new <工程> [--name 名字] [--width 1080] [--height 1440] [--fps 30]   新建空工程
  show <工程> [--json] [--at <历史编号>]                              看工程：素材、轨道、片段（编号、起止帧）；--at 看以前的一版
  do <工程> '<操作 JSON>' ['<操作 JSON>'…]                           照顺序做几步操作，一起存（- 表示从标准输入读一个 JSON 数组）
  media <工程> <文件>…                                               把文件加进素材表（不放进时间轴）
  graphic <工程> <动画目录> [--data '{…}'] [--seconds 6] [--exit 0.5]     把 HTML 动画（网页目录或 OGraf 动画）检查好、加进素材表；同一个动画改过再加，用它的片段一起换成新的
  graphic-set <工程> <片段> '<参数 JSON>'                             改一段动画的参数（只写要改的）
  faces <工程> [片段…] [--again]                                      找脸：轨迹记在原片上，切开、挪动、变速都不用重找；默认先一律模糊，回画面里有谁、各人小图在哪、哪几处要看一眼
  cover <工程> <人|all|others> <blur|mosaic|sticker|none> [图片] [--name 名字] [--scale 1.5]   定这个人怎么挡（others 是没起名字、没定过的）
  cover-box <工程> <片段> --box x,y,宽,高 [--box2 …] [--from 帧] [--to 帧] [--who 人]   手画一块（没找到的脸、车牌、屏幕）：画布像素、左上角；给 box2 就从 box 挪到 box2
  no-faces <工程> <素材|片段>… [--undo]                              看过了、确实没有要挡的脸，这几份不用找（录屏、空镜、箭头）；--undo 收回
  who <工程> <人> <改成的人>                                          认错了：把第一个人的轨迹全归到第二个人
  flatten <工程> <新工程.otio>                                       另存一份，动画都渲成带透明的视频，交给别的剪辑软件用
  captions <工程> [--lang zh] [--max-len 14] [--model 模型.bin]       把成片的声音识别成字幕（标点处断句，一条最多 max-len 个字），放进一条新字幕轨
  realign <工程> [文字轨…] [--lang zh] [--as-is]                    剪过、换过声音以后，照现在的声音把字幕重新对时间，字不动；--as-is 是不听，认定现在的时间就是对的
  srt-in <工程> <字幕.srt>                                           SRT 放进一条新字幕轨
  srt-out <工程> <字幕.srt>                                          字幕轨写成 SRT（没有字幕轨就写文字轨）
  functions [show <功能>] [--json]                                    列出功能（降噪、抠像……）现在用的是哪种实现、装没装、还有哪几种；show 看一个的详情
  functions use <功能> <实现> | reset <功能>                           换一种实现（对全部视频生效，做过的不动）；reset 用回默认的
  plugins [--json]                                                   列出插件：编号、是哪个功能的、处理什么、参数
  run <工程> <插件> [片段…] [--参数 值…]                               指名用一个处理插件
  下面 denoise 到 steady 这几条和 captions 用的是选好的那种实现，单次换一种加 --with <实现>
  sound <工程> <片段>… [--dry-run] [--skip 降噪这类的编号,…] [--breaths soft|strong] [--ambience keep|less|clear] [--lufs -14] [--tp -1] [--redo | --undo]   自动处理声音：量 → 定用哪几样 → 做 → 听一遍核对，最后打一段给用户看的小结；--dry-run 只说打算怎么做，--redo 从原声重做，--undo 换回原声
  denoise <工程> <片段>… [--limit 100]                                降噪，片段的声音换成降好的；limit 是最多压多少 dB
  breaths <工程> <片段>… [--level soft|strong]                        去气口：只压字和字之间的换气，soft 压低，strong 几乎去掉；降噪之后、响度之前做
  loudness <工程> <片段>… [--lufs -14] [--tp -1]                       响度，降噪之后做
  repair <工程> <片段>…                                              去风声和换气，只用于没戴麦、户外风声大的现场声，代替 denoise
  separate <工程> <片段>… [--keep vocals|music]                       人声分离，片段的声音换成人声（vocals，默认）或伴奏（music）
  beats <工程> <片段>… [--every 1]                                    踩点：片段上标出节拍（跟着素材走；every 2 是隔一拍一个）
  pauses <工程> <片段>… [--min 0.5] [--pad 0.15] [--db -38]            去停顿：片段里比 min 秒长的安静处去掉（两头各留 pad 秒），后面的往前合上
  matte <工程> <片段>… [--size 1024]                                  抠像：片段的画面换成背景透明的
  steady <工程> <片段>… [--strength 1] [--zoom 1.12]                  防抖：片段的画面换成稳过的，只给需要的片段做
  look <工程> [素材…] [--json]                                       量素材抖不抖：每条哪几秒抖、哪几秒不抖
  describe <工程> <素材> ['{"summary":…,"parts":[…]}' | -]              记下看过的素材拍了什么；不给 JSON 就读出来
  tidy <工程>                                                        收拾：没用到的插件版本从素材表去掉，旁路文件夹里没人用的文件移到废纸篓
  export <工程> <成片.mp4>                                           导出成片（审片、草稿用；成片里记着工程版本）
  still <视频> <第几秒> <存成.png>                                     从原片取一张原尺寸的图，HDR 素材的颜色换好
  deliver <工程> [--force]                                           交付成片：导到 final/<项目名>[-<版本名>].mp4，逐项检查全过才换上；已经是当前版本的跳过（--force 照样重导）
  check-audio <工程> [--json]                                        极速纯音频混音预检响度与真峰值（不渲染画面）
  versions <工程> [--json]                                           版本树：执行批注、选版、退回各是一个点，● 是现在在的
  goto <工程> <点>                                                   换到树上那个点的样子，从那里接着剪（现在的留在树上）
  choice <工程> start <问什么> [--from 帧] [--to 帧]                    用户要几版选：先记下从哪分出去、看哪一段
  choice <工程> add <名字> [--note 一句特点] [--rec]                     改好一版就留下来，工程自己回到分出去之前，接着做下一版；--rec 是推荐
  choice <工程> ask | drop                                           都做好了端给用户选（工程先放推荐的那版）；drop 不选了
  history <工程> [--json]                                            历史：每次改之前留的那一份，编号、时间、紧接着做了什么
  restore <工程> <编号>                                              退回到那一条之前的样子（退回也算改一次，还能再退回来）
  diff <工程> <编号> [--json]                                        从那一条到现在改了哪几处
  verify <工程> <成片.mp4> [--no-cover]                              核对成片是不是从工程当前版本导出的、清单要求了的还核对第 0 帧封面（--no-cover 不查），不是就非零退出并说原因
  import-fablecut <工程> <剪辑后台的工程名或编号> [--db 库]            把剪辑后台（FableCut）那个工程的最新版单向转成新工程（原工程不动，工程文件已经有了不覆盖）
操作有哪些、参数是什么见 engine/AGENT.md。时间一律是帧。`;

// 参数：--名字 值 的收成选项，别的按顺序。FLAGS 里的是开关，不带值；别的后面没跟值就报错，不当成没写
const FLAGS = new Set(['json', 'force', 'rec', 'again', 'undo', 'no-cover', 'as-is', 'dry-run', 'redo']);
const named = a => /^--./.test(a);
export function parse(argv) {
  const rest = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], k = a.slice(2);
    if (!named(a)) rest.push(a);
    else if (FLAGS.has(k)) opts[k] = true;
    else if (i + 1 >= argv.length || named(argv[i + 1])) throw new Error(`--${k} 后面要跟着写值`);
    else opts[k] = argv[++i];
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
  for (const [id, m] of Object.entries(p.media)) out.push(`  ${id} ${m.graphic ? '动画' : !m.video ? '音频' : m.duration > 0 ? '视频' : '图像'} ${m.name || ''} ${m.from ? `（${m.from} 的${m.label || '版本'}${m.offset ? `，从第 ${m.offset} 帧起` : ''}）` : ''}${m.duration > 0 ? `${m.duration} 帧 ` : ''}${m.video ? `${m.width}×${m.height} ` : ''}${m.video && m.duration > 0 ? (m.audio ? '有声 ' : '无声 ') : ''}${m.url}`);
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
  const isImgExt = IMAGES.includes(path.extname(abs).toLowerCase());
  // 用 -show_format -show_streams 兼容 ffprobe 4.x（4.4 不支持 -show_entries stream_side_data）；图片加 -show_frames 读 EXIF 帧级旋转
  const info = JSON.parse(await run(process.env.VIBECUT_FFPROBE || 'ffprobe', ['-v', 'error', '-show_format', '-show_streams', ...(isImgExt ? ['-read_intervals', '%+#1', '-show_frames'] : []), '-of', 'json', abs]));
  // 歌曲里带的封面也是一条视频流（attached_pic），不算画面：带封面的 mp3、m4a 是音频
  const v = (info.streams || []).find(s => s.codec_type === 'video' && !s.disposition?.attached_pic), a = (info.streams || []).find(s => s.codec_type === 'audio');
  if (!v && !a) throw new Error(`不是视频、图片或音频：${file}`);
  const image = !!v && isImgExt;
  const seconds = Number(info.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0;
  if (!image && Math.round(seconds * fps) < 1) throw new Error(`太短或者读不出长度：${file}`);
  const turn = v ? await swapsSize(abs, v, (info.frames || [])[0]) : false;
  return { name: path.basename(abs, path.extname(abs)), url: pathToFileURL(abs).href, duration: image ? 0 : Math.round(seconds * fps), video: !!v, audio: !image && !!a, width: v ? (turn ? v.height : v.width) : 0, height: v ? (turn ? v.width : v.height) : 0, ...(a?.channels && !image ? { channels: a.channels } : {}), ...(alphaOf(v) ? { alpha: true } : {}) };
}

// 功能的命令（降噪、抠像……）：命令名就是功能编号，用哪个插件看用户选的（functions.mjs）；踩点是自己写的算法，不在功能表里
const SHORT = new Set(FUNCTIONS.filter(f => f.apply).map(f => f.id));
// 不是插件参数、由命令行自己用的选项
const HOST_OPTS = ['keep', 'every', 'max-len', 'model', 'json', 'with'];

const stdin = async () => { process.stdin.setEncoding('utf8'); let t = ''; for await (const c of process.stdin) t += c; return t; };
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
    if (p.media[c.media]?.graphic) throw new Error(`这段是 HTML 动画，不用插件处理画面：${id}`);
    if (c.kind !== 'video' || !p.media[c.media]?.video) throw new Error(`这段没有画面：${id}`);
    if (plugin.moves && p.media[rootOf(p, c.media)].attach?.length) throw new Error(`${id} 的原片上贴着图片或动画，挪了画面就对不上：先拿掉，做完再贴`);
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
  const { project } = await readDoc(file), dir = sidecarDir(file), done = new Map(), out = new Map(), { plugins } = await scanPlugins();
  for (const id of ids) {
    const c = targetClip(project, id, plugin), media = sourceOf(c, plugin), m = project.media[media], src = mediaFile(project, media), range = rangeOf(project, c, plugin);
    // 这个插件不再处理的（素材的 made 记着它是哪个插件做出来的）
    if (m.made && refuses(plugin, m.made, plugins)) throw new Error(`${id} 用的已经是「${await pluginName(m.made)}」做出来的素材，「${plugin.name || plugin.id}」不再处理它`);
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
  // 挪过位置的（防抖）：当一份新素材，was 记着从哪来；原片上脸的位置用不上，要不要重找由 core/decor.mjs 的 decorProblem 看着
  if (plugin.moves) return { ...x, name: `${m.name || x.name}（${label}）`, made: plugin.id, label, was: { url: p.media[rootOf(p, from)].url, in: offsetOf(p, from) + offset }, ...(plugin.badge ? { badge: plugin.badge } : {}), ...(params && Object.keys(params).length ? { params } : {}) };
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
  for (const m of plugins.filter(x => x.kind === 'process')) {
    const ps = Object.entries(m.params || {}).map(([k, d]) => `--${k} ${d.type}（默认 ${JSON.stringify(d.default)}${d.name ? `，${d.name}` : ''}）`);
    const short = (m.functions || []).filter(f => SHORT.has(f)).join('、');
    out.push(`  ${m.id}  ${m.name || ''}${short ? `  功能 ${short}` : ''}  处理 ${m.input}，结果 ${m.apply}${m.outputs ? `  出 ${Object.entries(m.outputs).map(([k, v]) => `${k}（${v}）`).join('、')}` : ''}`);
    if (m.about) out.push(`    ${m.about}`);
    if (ps.length) out.push(`    参数 ${ps.join('；')}`);
  }
  const tools = plugins.filter(x => x.kind === 'tool');
  if (tools.length) { out.push('工具（照写的命令自己跑）'); for (const m of tools) out.push(`  ${m.id}  ${m.name || ''}  ${m.usage}`); }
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
  let made = null, whole = null, heard = '';
  if (plugin.input === 'clip' || plugin.input === 'range') made = await perClip(file, ids, plugin, params, log);
  else if (plugin.input === 'mix') {
    // 成片的声音：先混成一个 wav 再交给插件（每次都不一样，不存）
    const { project } = await readDoc(file);
    heard = soundSign(project);
    whole = await withMix(project, wav => processFile(plugin, { src: wav, dir: sidecarDir(file), params, fps: project.fps, keep: false, log }));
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
      const data = Object.fromEntries([...made].filter(([, x]) => x.data).map(([id, x]) => [id, x.data]));
      return { rev, clips: ids, files: [...ready.keys()], ...(Object.keys(data).length ? { data } : {}) };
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
        if (heard && soundSign(p) !== heard) throw new Error('识别的时候声音改过，时间对不上了，再识别一次');
        const items = captionsFrom({ words, sounds: whole?.data?.sounds }, p.fps, maxLen || undefined);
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

// 功能没做成、又确实缺东西：把缺什么接在后面说，不换别的实现顶上
async function notReady(e, id, plugin) {
  if (!SHORT.has(id) || !(e instanceof PluginError)) return e;
  const f = (await listFunctions(id).catch(() => null))?.functions[0], x = f?.impls.find(y => y.id === plugin.id);
  return x?.missing.length ? new Error(`${e.message}\n「${f.name}」用的 ${x.by} 没装好，缺 ${x.missing.join('、')}。怎么装：functions show ${id}；换一种：functions use ${id} <编号>`) : e;
}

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

// 声音处理之前是哪份素材：顺着来处往回走，走过所有换声音的插件（插件没了的，只有声音的也算）
function rawSound(p, c, plugins) {
  const treated = m => m?.made && m.from && p.media[m.from] && (x => (x ? x.apply === 'sound' : !m.video))(plugins.find(x => x.id === m.made));
  let id = soundOf(c);
  while (treated(p.media[id])) id = p.media[id].from;
  return id;
}
// 片段的声音换回没处理过的那份
function rawClip(p, id, media) {
  const c = findItem(p, id).item;
  if (soundOf(c) === media) return p;
  if (c.kind !== 'video') return apply(p, { type: 'replace', id, media, in: c.in }).project;
  return apply(p, { type: 'props', ids: [id], props: { sound: c.media === media ? null : media } }).project;
}
// 自动处理声音：先量、先做文件（不占锁），都好了占锁一步换上；同一份素材只做一遍，处理过的不再处理。回 { rev?, clips, text（给用户看的小结） }
async function autoSound(file, ids, opts) {
  if (!ids.length) throw new Error('要给片段编号');
  const ANY = { apply: 'sound' }, KNOWN = ['dry-run', 'skip', 'breaths', 'ambience', 'lufs', 'tp', 'redo', 'undo', 'json'], odd = Object.keys(opts).find(k => !KNOWN.includes(k));
  if (odd) throw new Error(`sound 没有 --${odd}（有 ${KNOWN.map(k => `--${k}`).join('、')}）`);
  const skip = String(opts.skip || '').split(',').filter(Boolean), steps = ['denoise', 'repair', 'separate', 'breaths', 'loudness'], wrong = skip.find(x => !steps.includes(x));
  if (wrong) throw new Error(`--skip 只认 ${steps.join('、')}`);
  if (opts.breaths && !['soft', 'strong'].includes(opts.breaths)) throw new Error('--breaths 只能是 soft（压低）或 strong（几乎去掉）；不做写 --skip breaths');
  if (opts.ambience != null && !AMBIENCE.includes(opts.ambience)) throw new Error('--ambience 只能是 keep（环境声留着）、less（压低一点）或 clear（说话清楚为主）');
  const { project } = await readDoc(file), { plugins } = await scanPlugins(), dir = sidecarDir(file), log = t => process.stderr.write(`${t}\n`);
  // 目标响度：这次给的 → 交付清单、工程里已经做过的 → 响度插件的默认
  const goal = await loudnessTarget(file, project).catch(() => ({ lufs: -14, tp: -1 })), ask = { skip, level: opts.breaths || 'soft', ambience: opts.ambience || '', lufs: opts.lufs != null ? Number(opts.lufs) : goal.lufs, tp: opts.tp != null ? Number(opts.tp) : goal.tp };
  if (!Number.isFinite(ask.lufs) || !Number.isFinite(ask.tp)) throw new Error('--lufs、--tp 要是数');
  const groups = new Map(), lines = [], was = new Map();
  for (const id of ids) {
    const c = targetClip(project, id, ANY), raw = rawSound(project, c, plugins), used = soundOf(c), name = project.media[raw].name || id;
    if (used !== raw && !opts.redo && !opts.undo) { lines.push(`「${name}」（${id}）已经处理过（${project.media[used].name}），没再做；要从原声重做加 --redo，换回原声加 --undo`); continue; }
    was.set(id, mediaFile(project, used));
    groups.set(raw, [...(groups.get(raw) || []), id]);
  }
  const results = new Map();
  if (!opts.undo) for (const raw of groups.keys()) {
    const src = mediaFile(project, raw), name = project.media[raw].name || raw, r = await (opts['dry-run'] ? planSound : treatSound)(src, dir, { fps: project.fps, ask, log });
    results.set(raw, r); lines.push(summary({ name, ...r }));
  }
  if (opts['dry-run'] || !groups.size) return { clips: [], plans: Object.fromEntries(results), text: lines.join('\n\n') };
  const all = [...groups.values()].flat(), lease = await hold(file, 'agent', { what: `${opts.undo ? '换回原声' : '处理声音'}${await clipNames(file, all)}` });
  try {
    const { rev } = await edit(file, async p => {
      for (const [raw, clips] of groups) {
        let from = raw;
        for (const s of results.get(raw)?.done || []) { const r = addOnce(p, await madeMedia(s.file, p, from, s.plugin, s.output, { params: s.given })); p = r.project; from = r.id; }
        for (const id of clips) { sameSource(p, id, ANY, was.get(id)); p = from === raw ? rawClip(p, id, raw) : swapSound(p, id, p.media[from]); }
      }
      return { project: p };
    }, { held: true });
    if (opts.undo) lines.push(`换回原声了：${all.join('、')}`);
    else if ([...results.values()].some(r => r.done.length)) lines.push(`换上的片段：${[...groups].filter(([raw]) => results.get(raw).done.length).flatMap(([, clips]) => clips).join('、')}。给 Agent：不要哪一样 sound … --redo --skip <编号>；换气再轻些 --redo --breaths strong；环境声多留、少留 --redo --ambience keep|less|clear；全撤 sound … --undo`);
    return { rev, clips: all, plans: Object.fromEntries(results), text: lines.join('\n\n') };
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
      const used = usedIds(p);   // 贴着的、挡脸用着的、做出别的素材来的都算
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
    // 版本树上的点（这一版和别的版本的）以后还能换回去：它们用着的也留
    for (const doc of [file, ...other.map(n => path.join(path.dirname(file), n))]) for (const t of await treeTexts(doc)) for (const m of Object.values(fromOtio(JSON.parse(t)).media)) { const f = localPath(m.url); if (f) keep.add(path.resolve(f)); }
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

const json = (text, what) => { if (text == null) return undefined; try { return JSON.parse(text); } catch { throw new Error(`${what} 不是合法的 JSON`); } };

async function main(argv) {
  const { rest, opts } = parse(argv), [cmd, doc, ...args] = rest;
  if (cmd === 'functions') return functionsCommand(rest.slice(1), { json: !!opts.json });
  if (cmd === 'plugins') { const found = await scanPlugins(); console.log(opts.json ? JSON.stringify(found, null, 2) : listPlugins(found)); return 0; }
  if (!cmd || !doc) { console.error(USAGE); return 2; }
  const file = path.resolve(doc);
  if (cmd === 'still') {
    const at = Number(args[0]);
    if (args[0] === '' || !Number.isFinite(at) || at < 0 || !args[1]) { console.error('用法：still <视频> <第几秒> <存成.png>'); return 2; }
    console.log(await still(file, at, path.resolve(args[1]))); return 0;
  }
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
    const now = await readDoc(file), project = opts.at ? fromOtio(JSON.parse(await readPast(file, opts.at))) : now.project;
    console.log(opts.json ? JSON.stringify(project, null, 2) : describe(project, opts.at ? { rev: `历史 ${opts.at}`, lock: null } : { rev: now.rev, lock: await lockState(file) }));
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
    await exportProject(project, out, { rev, doc: file, progress: percent() });
    process.stderr.write('\n');
    console.log(out);
    return 0;
  }
  if (cmd === 'deliver') {
    const r = await deliver(file, { force: !!opts.force, log: t => console.log(t), progress: percent() });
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
  const plugin = cmd === 'run' ? args[0] : SHORT.has(cmd) || cmd === 'beats' ? cmd : '';
  if (cmd === 'flatten') {
    if (!args[0]) throw new Error('要给新工程的路径');
    console.log(JSON.stringify(await flatten(file, path.resolve(args[0]), { progress: percent() })));
    return 0;
  }
  if (!['faces', 'no-faces', 'cover', 'cover-box', 'who', 'history', 'restore', 'diff', 'versions', 'goto', 'choice', 'do', 'media', 'graphic', 'graphic-set', 'srt-in', 'run', 'realign', 'pauses', 'tidy', 'look', 'describe', 'sound'].includes(cmd) && !plugin) { console.error(USAGE); return 2; }
  await access(file).catch(() => { throw new Error(`没有这个工程：${file}`); });
  if (cmd === 'realign') { console.log(JSON.stringify(await realign(file, { tracks: [...new Set(args)], keep: !!opts['as-is'], lang: opts.lang, log: t => process.stderr.write(`${t}\n`) }))); return 0; }
  if (cmd === 'sound') { const r = await autoSound(file, [...new Set(args)], opts); console.log(opts.json ? JSON.stringify(r) : r.text); return 0; }
  if (cmd === 'pauses') { console.log(JSON.stringify(await cutPauses(file, [...new Set(args)], opts))); return 0; }
  if (cmd === 'graphic') {
    if (!args[0]) throw new Error('要给动画的目录');
    const num = k => { if (opts[k] == null) return undefined; const n = Number(opts[k]); if (!(n >= 0)) throw new Error(`--${k} 要是秒数`); return n; };
    console.log(JSON.stringify(await addGraphic(file, args[0], { data: json(opts.data, '--data'), seconds: num('seconds'), exit: num('exit'), name: opts.name })));
    return 0;
  }
  if (cmd === 'graphic-set') {
    if (args.length < 2) throw new Error('要给片段编号和参数 JSON');
    console.log(JSON.stringify(await setGraphic(file, args[0], json(args[1], '参数'))));
    return 0;
  }
  if (cmd === 'faces') {
    const say = percent(), r = await findFaces(file, [...new Set(args)], { again: !!opts.again, log: t => process.stderr.write(`${t}\n`), progress: say });
    process.stderr.write('\n'); console.log(JSON.stringify(r));
    return 0;
  }
  if (cmd === 'no-faces') {
    if (!args.length) throw new Error('要给素材或片段的编号');
    console.log(JSON.stringify(await skipFaces(file, [...new Set(args)], { undo: !!opts.undo })));
    return 0;
  }
  if (cmd === 'cover') {
    if (args.length < 2 && opts.name == null) throw new Error('要给谁、怎么挡');
    const r = await setCover(file, args[0], args[1] || '', { sticker: args[2] || '', name: opts.name, scale: opts.scale != null ? Number(opts.scale) : undefined, addMedia: async f => (await addMedia(file, [f])).media[0] });
    console.log(JSON.stringify({ ...r, ...await report(file) }));
    return 0;
  }
  if (cmd === 'cover-box') {
    const box = k => { if (opts[k] == null) return null; const v = String(opts[k]).split(',').map(Number); if (v.length !== 4 || !v.every(Number.isFinite) || !(v[2] > 0 && v[3] > 0)) throw new Error(`--${k} 要写 x,y,宽,高`); return { x: v[0], y: v[1], w: v[2], h: v[3] }; };
    const frame = k => (opts[k] == null ? undefined : Number(opts[k])), a = box('box'), b = box('box2'), to = frame('to');
    if (!args[0] || !a) throw new Error('要给片段和 --box');
    const c = findItem((await readDoc(file)).project, args[0])?.item, end = to ?? (c ? c.start + c.duration : 0);
    console.log(JSON.stringify(await coverBox(file, args[0], { from: frame('from'), to, who: opts.who, boxes: b ? [a, { ...b, at: end - 1 }] : [a] })));
    return 0;
  }
  if (cmd === 'who') {
    if (args.length < 2) throw new Error('要给两个人的编号');
    const { rev } = await edit(file, p => apply(p, { type: 'who', person: args[0], to: args[1] }));
    console.log(JSON.stringify({ rev, ...await report(file) }));
    return 0;
  }
  if (cmd === 'look') {
    const { project } = await readDoc(file), home = path.dirname(path.dirname(path.resolve(file)));
    for (const id of args) if (!project.media[id]) throw new Error(`没有这个素材：${id}`);
    const list = Object.entries(project.media).filter(([id, m]) => (args.length ? args.includes(id) : !m.made) && m.video && m.duration > 0 && !m.graphic).map(([id, m]) => ({ id, name: m.name, file: fileOf(m.url) })).filter(x => x.file && existsSync(x.file)), got = {};
    await lookAll(list.map(x => x.file), lookDir(home), { log: t => console.error(t), onDone: (f, parts) => {
      for (const x of list.filter(y => y.file === f)) { got[x.id] = parts; if (!opts.json) console.log(`${x.id}  ${x.name}  ${parts.length ? parts.map(s => `${NAMES[s.kind]} ${s.from}–${s.to}`).join(' · ') : '量不出来'}`); }
    } });
    if (opts.json) console.log(JSON.stringify(got)); else if (!list.length) console.log('没有要量的视频素材');
    return 0;
  }
  if (cmd === 'describe') {
    const { project } = await readDoc(file), home = path.dirname(path.dirname(path.resolve(file))), root = args[0] && project.media[args[0]] && rootOf(project, args[0]), m = project.media[root], at = m && fileOf(m.url);
    if (!at) throw new Error(args[0] ? `没有这个素材：${args[0]}` : '要给素材编号');
    if (args[1] == null) { console.log(JSON.stringify(await readNote(home, at))); return 0; }
    let note; try { note = JSON.parse(args[1] === '-' ? await stdin() : args[1]); } catch { throw new Error('素材分析要是一段 JSON'); }
    console.log(JSON.stringify(await writeNote(home, at, note, m.duration > 0 ? m.duration / project.fps : undefined)));
    return 0;
  }
  if (cmd === 'versions') {
    const t = await readTree(file);
    if (opts.json) { console.log(JSON.stringify(t)); return 0; }
    const show = (id, pad) => { for (const n of t.nodes.filter(x => x.parent === id)) { console.log(`${pad}${n.id === t.head ? '●' : '○'} ${n.id}  ${n.label}${n.note ? `（${n.note}）` : ''}  ${new Date(n.at).toLocaleString('zh-CN', { hour12: false })}`); show(n.id, `${pad}  `); } };
    show(null, '');
    if (t.ask) console.log(`在等用户选：${t.ask.text}（${t.ask.options.join('、')}）`);
    return 0;
  }
  if (cmd === 'goto') {
    if (!args[0]) throw new Error('要给树上的点（versions 看有哪些）');
    const { node } = await goTo(file, args[0]);
    console.log(JSON.stringify({ rev: (await readDoc(file)).rev, node: node.id, label: node.label }));
    return 0;
  }
  if (cmd === 'choice') {
    const [what, name] = args;
    if (what === 'start') { if (!name) throw new Error('要写问用户什么'); await startChoice(file, { text: name, from: Number(opts.from) || 0, to: Number(opts.to) || 0 }); } else if (what === 'add') { if (!name) throw new Error('要给这一版起个名字'); console.log(JSON.stringify((await addOption(file, { name, note: opts.note || '', rec: !!opts.rec })).node)); return 0; } else if (what === 'ask') { const { tree } = await askChoice(file); console.log(JSON.stringify(tree.ask)); return 0; } else if (what === 'drop') await dropChoice(file); else throw new Error('choice 后面写 start、add、ask 或 drop');
    console.log(JSON.stringify({ ok: true }));
    return 0;
  }
  if (cmd === 'history') {
    const all = (await listPast(file)).reverse();
    if (opts.json) console.log(JSON.stringify(all));
    else console.log(all.length ? all.slice(0, 60).map(e => `${e.id}  ${new Date(e.at).toLocaleString('zh-CN', { hour12: false })}  ${e.mark ? '★ ' : ''}${e.who === 'ui' ? '用户在剪辑页上改' : e.what || '改工程'}`).join('\n') : '还没有历史');
    return 0;
  }
  if (cmd === 'restore' || cmd === 'diff') {
    if (!args[0]) throw new Error('要给历史编号（history 看有哪些）');
    const past = fromOtio(JSON.parse(await readPast(file, args[0])));
    if (cmd === 'diff') {
      const { project } = await readDoc(file), list = changes(past, project);
      console.log(opts.json ? JSON.stringify(list) : list.length ? list.map((c, i) => `${i + 1}. ${tc(c.from, project.fps)}${c.to > c.from ? `–${tc(c.to, project.fps)}` : ''}  ${c.text}`).join('\n') : '画面和声音都一样');
      return 0;
    }
    const entry = (await listPast(file)).find(e => e.id === args[0]);
    await turn(file, { label: `退回到 ${entry ? new Date(entry.at).toLocaleString('zh-CN', { hour12: false }) : args[0]}`, kind: 'back', parent: entry?.node });
    const { rev } = await edit(file, () => past, { what: `退回到 ${entry ? new Date(entry.at).toLocaleString('zh-CN', { hour12: false }) : args[0]}`, back: args[0] });
    // 那时候用的素材现在还在不在：降噪、抠像这些收拾掉的要重做一遍
    const missing = [];
    for (const [id, m] of Object.entries(past.media)) { const f = m.graphic ? null : fileOf(m.url); if (f && !existsSync(f)) missing.push({ id, name: m.name, file: f }); }
    console.log(JSON.stringify({ rev, ...(missing.length ? { missing } : {}) }));
    return 0;
  }
  if (cmd === 'tidy') { console.log(JSON.stringify(await tidyProject(file))); return 0; }
  if (cmd === 'run' || plugin) {
    if (!plugin) throw new Error('要给插件编号（node engine/tools/cli.mjs plugins 看有哪些）');
    if (opts.with != null && !SHORT.has(cmd)) throw new Error('--with 只用在功能的命令上（denoise、matte 这些）');
    const m = SHORT.has(cmd) ? await pluginFor(cmd, opts.with) : await findPlugin(plugin, 'process');
    try { console.log(JSON.stringify(await runPlugin(file, m, [...new Set(cmd === 'run' ? args.slice(1) : args)], opts))); } catch (e) { throw await notReady(e, cmd, m); }
    return 0;
  }
  const ops = cmd !== 'do' ? null : args.length === 1 && args[0] === '-' ? JSON.parse(await stdin()) : args.map(a => JSON.parse(a));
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
