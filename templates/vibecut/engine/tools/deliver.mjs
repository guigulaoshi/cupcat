// 交付成片：从工程当前版本导出到 final/<项目名>[-<版本名>].mp4，导完逐项检查，全过才换上；final 里已经是工程当前版本的就跳过不重导。
// 手机剪辑页的「导出」和 Agent 走同一条（cli.mjs deliver），出来的成片、检查都一样。
// 核对成片（verifyExport）：成片里记的工程版本（export.mjs 写的 STAMP_KEY）要等于工程文件现在的版本（store.mjs 的 revOf）；
//   帧数也要对得上（导到一半断掉的不算）；没有标记、读不出、对不上都不算，发布前和上传钩子都靠它。
// 响度目标：交付清单 project/deliverables.json 的 loudness（{ lufs, tp, tolerance? }）优先，没写就取时间轴上用着的响度插件做的声音记下的参数；
//   都没有就不导，要求先把响度做进工程。工程里本来就没有声音的不查响度。
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readDoc } from '../store.mjs';
import { allItems } from '../core/model.mjs';
import { audioClips, totalFrames } from '../core/render.mjs';
import { children, dropWork, workDir, works } from './plugins.mjs';
import { evenSize, exportProject, mediaFile, STAMP_KEY, tmpFor } from './export.mjs';
import { mixSounds, RATE } from './mix.mjs';
import { renameRetry } from './portable.mjs';
import { CAPTIONS_OFF, checkCaptions } from './captions.mjs';
import { swapsSize } from './orient.mjs';

export const DOC = /^剪辑(\.[A-Za-z0-9-]{1,32})?\.otio$/, LABELS = '剪辑版本.json', DELIVERABLES = 'deliverables.json';
// 文件名里不能有的字换成减号
export const safeName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').trim();
// 响度允许差多少（LU）
const LUFS_TOLERANCE = 1;
// 第 0 帧与成品封面的 SSIM 相似度门槛（同图经 H.264 yuv420p 压缩一般 >= 0.96，不同画面或换版封面明显偏低）
export const COVER_SSIM_MIN = 0.9;

// idle 毫秒没有新输出就当卡住，停掉报错（整片解码时 ffmpeg 一直在报进度）
const run = (cmd, args, { idle = 120000 } = {}) => new Promise((resolve, reject) => {
  let timer, stuck = false;
  const child = execFile(cmd, args, { maxBuffer: 1 << 26 }, (e, stdout, stderr) => {
    clearTimeout(timer); children.delete(child);
    if (stuck) return reject(new Error(`${path.basename(cmd)} 卡住不动`));
    if (e) { const err = new Error(e.code === 'ENOENT' ? `缺 ${cmd}（装 ffmpeg 就有）` : String(stderr || e.message).trim().split('\n').slice(-2).join(' ')); err.stderr = String(stderr || ''); reject(err); } else resolve({ stdout: String(stdout), stderr: String(stderr) });
  });
  children.add(child);
  const watch = () => { clearTimeout(timer); timer = setTimeout(() => { stuck = true; child.kill('SIGKILL'); }, idle); };
  child.stdout.on('data', watch); child.stderr.on('data', watch);
  watch();
});
const ffprobe = () => process.env.VIBECUT_FFPROBE || 'ffprobe';
const ffmpeg = () => process.env.VIBECUT_FFMPEG || 'ffmpeg';
const exists = f => stat(f).then(s => s.isFile(), () => false);

// 版本叫什么（剪辑版本.json）：Map(工程文件名 → 版本名)
async function labelsIn(projectDir) {
  let labels = [];
  try { labels = JSON.parse(await readFile(path.join(projectDir, LABELS), 'utf8')); } catch { /* 没记 */ }
  return new Map((Array.isArray(labels) ? labels : []).filter(l => l && DOC.test(l.file || '')).map(l => [l.file, String(l.label || '')]));
}

// 工程所在项目的几个版本：[{ id（剪辑.otio 是空的，剪辑.en.otio 是 en）, label, file }]
export async function versionsOf(projectDir) {
  const named = await labelsIn(projectDir);
  const files = (await readdir(projectDir).catch(() => [])).filter(f => DOC.test(f)).sort();
  return files.map(f => ({ id: f.slice(3, -5).replace(/^\./, ''), label: named.get(f) || '', file: path.join(projectDir, f) }));
}

// 工程该交付到哪：<项目>/final/<项目名>[-<版本名>].mp4（默认那版不带版本名，别的版本带版本名，没起名用版本编号）
export async function finalPath(doc) {
  const file = path.resolve(doc), projectDir = path.dirname(file), home = path.dirname(projectDir);
  if (path.basename(projectDir) !== 'project' || !DOC.test(path.basename(file))) throw new Error(`不是视频项目的工程（要是 <项目>/project/剪辑[.<版本>].otio）：${file}`);
  const id = path.basename(file).slice(3, -5).replace(/^\./, '');
  const named = await labelsIn(projectDir), labelOf = f => named.get(f) || f.slice(3, -5).replace(/^\./, ''), same = safeName(labelOf(path.basename(file))).toLowerCase();
  // 几个版本起了一样的名：带上版本编号，不互相盖掉
  const twin = id && (await readdir(projectDir).catch(() => [])).some(f => DOC.test(f) && f !== '剪辑.otio' && f !== path.basename(file) && safeName(labelOf(f)).toLowerCase() === same);
  const label = id ? `${labelOf(path.basename(file))}${twin && named.get(path.basename(file)) ? `-${id}` : ''}` : '';
  return path.join(home, 'final', `${safeName(path.basename(home)) || '成片'}${label ? `-${safeName(label)}` : ''}.mp4`);
}

// 成片里记的工程版本；没有回 ''，读不出（不是视频、ffprobe 起不来）抛错
export const readStamp = async mp4 => (await readFinal(mp4)).stamp;
// 成片里记的工程版本和画面帧数（都在文件头里，不用整片读）
export async function readFinal(mp4) {
  const { stdout } = await run(ffprobe(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', `format_tags=${STAMP_KEY}:stream=nb_frames`, '-of', 'json', mp4]), info = JSON.parse(stdout);
  return { stamp: String(info.format?.tags?.[STAMP_KEY] || ''), frames: Number(info.streams?.[0]?.nb_frames) || 0 };
}
// 帧数对得上工程（差一帧以内）
export const whole = (p, frames) => Math.abs(frames - totalFrames(p)) <= 1;

// 要跟第 0 帧比的成品封面：{ file, rel }。交付清单写了 "coverFrame0": true 才比；没写、或还没有跟这一版和画幅对得上的封面，回 null
export async function findCover(doc, project) {
  const file = path.resolve(doc), projectDir = path.dirname(file), home = path.dirname(projectDir);
  if (path.basename(projectDir) !== 'project' || !DOC.test(path.basename(file))) return null;
  let manifest = null;
  try { manifest = JSON.parse(await readFile(path.join(projectDir, DELIVERABLES), 'utf8')); } catch { /* 没写清单 */ }
  if (manifest?.coverFrame0 !== true) return null;
  const variant = path.basename(file).slice(3, -5).replace(/^\./, '');
  const portrait = (project?.height || 0) >= (project?.width || 0);
  const ratio = (project?.width && project?.height) ? project.width / project.height : 0;
  const candidates = [];
  const push = rel => {
    const clean = String(rel || '').trim();
    if (!clean || clean.includes('\\') || clean.split('/').some(x => !x || x.startsWith('.'))) return;
    if (!/\.(png|jpe?g|webp)$/i.test(clean)) return;
    const abs = path.resolve(home, clean);
    if (!abs.startsWith(home + path.sep)) return;
    if (!candidates.some(c => c.file === abs)) candidates.push({ file: abs, rel: clean });
  };
  // 1. 优先读 project/deliverables.json 里登记的封面（按版本语言与画幅比例排序）
  const listed = Array.isArray(manifest?.covers) ? manifest.covers.filter(c => c && typeof c.path === 'string') : [];
  if (listed.length) {
    const score = c => {
      const label = `${c.name || ''} ${c.path}`;
      let s = 0;
      if (variant && new RegExp(`(^|[^a-z])${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(label)) s += 20;
      else if (!variant && /(^|[^a-z])en([^a-z]|$)|英文/i.test(label)) s -= 15;
      if (portrait) {
        if (/3[:x×]4|竖版/i.test(label)) s += 10;
        else if (/16[:x×]9|4[:x×]3|横版/i.test(label)) s -= 10;
      } else {
        if (ratio >= 1.5 && /16[:x×]9/i.test(label)) s += 10;
        else if (ratio > 0 && ratio < 1.5 && /4[:x×]3/i.test(label)) s += 10;
        else if (/横版/i.test(label)) s += 6;
        else if (/3[:x×]4|竖版/i.test(label)) s -= 10;
      }
      return s;
    };
    for (const c of [...listed].sort((a, b) => score(b) - score(a))) push(c.path);
  }
  // 2. 兜底查 final/ 固定封面文件名
  const defaults = portrait
    ? (variant ? [`final/封面-${variant}-3x4.png`, `final/封面-3x4-${variant}.png`, 'final/封面-3x4.png', 'final/封面.png'] : ['final/封面-3x4.png', 'final/封面.png'])
    : (ratio >= 1.5 ? ['final/封面-16x9.png', 'final/封面-4x3.png', 'final/封面.png'] : ['final/封面-4x3.png', 'final/封面-16x9.png', 'final/封面.png']);
  for (const rel of defaults) push(rel);

  for (const cand of candidates) {
    if (!(await exists(cand.file))) continue;
    // 核对候选封面确为可读图片，且当工程有明确画幅时比例一致（避免拿横版封面或占位假文件去比竖屏成片；图片含 EXIF 方向时按转正后宽高算比例）
    const parsed = await run(ffprobe(), ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_streams', '-show_frames', '-of', 'json', cand.file])
      .then(r => JSON.parse(r.stdout), () => null);
    const dim = parsed?.streams?.[0];
    if (!(dim?.width > 0 && dim?.height > 0)) continue;
    if (ratio > 0) {
      const swap = await swapsSize(cand.file, dim, parsed?.frames?.[0]);
      const cRatio = (swap ? dim.height : dim.width) / (swap ? dim.width : dim.height);
      if (Math.abs(cRatio - ratio) / ratio > 0.2) continue;
    }
    return cand;
  }
  return null;
}

// 比对成片第 0 帧与成品封面（统一缩放到 <=320 宽的 yuv420p 后计算 SSIM）：回 { ok, ssim, detail }
export async function checkCoverFrame0(mp4, coverFile, { rel = path.basename(coverFile), minSsim = COVER_SSIM_MIN } = {}) {
  const fc = "[0:v]select=eq(n\\,0),scale='min(320,iw)':-2:flags=area,format=yuv420p[a];[1:v][a]scale2ref=flags=area[b0][a2];[b0]format=yuv420p[b];[a2][b]ssim";
  let stderr = '';
  try {
    ({ stderr } = await run(ffmpeg(), ['-hide_banner', '-i', mp4, '-i', coverFile, '-filter_complex', fc, '-frames:v', '1', '-f', 'null', '-']));
  } catch (e) {
    return { ok: false, ssim: NaN, detail: `第 0 帧与封面不一致（比对 ${rel} 失败：${e.message}）` };
  }
  const m = /SSIM[^\n]*All:([\d.]+)/.exec(stderr);
  const ssim = m ? Number(m[1]) : NaN;
  const ok = Number.isFinite(ssim) && ssim >= minSsim;
  return {
    ok, ssim,
    detail: ok
      ? `与 ${rel} 一致（SSIM ${ssim.toFixed(3)}）`
      : `第 0 帧与封面不一致（对比 ${rel}，SSIM ${Number.isFinite(ssim) ? ssim.toFixed(3) : '量不出'} < ${minSsim}）`,
  };
}

// 核对成片是不是从工程当前版本导出的：回 { ok, reason, rev, stamp }；checkCover 为 true 时一并核对第 0 帧与成品封面一致
export async function verifyExport(doc, mp4, { checkCover = false } = {}) {
  let rev, project;
  try { ({ rev, project } = await readDoc(path.resolve(doc))); } catch (e) { return { ok: false, reason: `读不了工程 ${doc}：${e.code === 'ENOENT' ? '没有这个文件' : e.message}` }; }
  if (!(await exists(mp4))) return { ok: false, rev, reason: `没有这个成片：${mp4}` };
  let stamp, frames;
  try { ({ stamp, frames } = await readFinal(mp4)); } catch (e) { return { ok: false, rev, reason: `读不出成片里的版本标记（${e.message}），先重新导出` }; }
  if (!stamp) return { ok: false, rev, stamp, reason: '成片里没有版本标记：不是从剪辑工程直接导出的，或导出后又另外处理过；先用 deliver 从工程重新导出' };
  if (stamp !== rev) return { ok: false, rev, stamp, reason: `成片不是从工程当前版本导出的（成片是 ${stamp} 版，工程现在是 ${rev} 版）：工程导出后改过，先用 deliver 重新导出` };
  if (!whole(project, frames)) return { ok: false, rev, stamp, reason: `成片不完整（${frames} 帧，工程 ${totalFrames(project)} 帧）：先用 deliver 重新导出` };
  if (checkCover) {
    const cover = await findCover(doc, project);
    if (cover) {
      const c = await checkCoverFrame0(mp4, cover.file, { rel: cover.rel });
      if (!c.ok) return { ok: false, rev, stamp, reason: `${c.detail}；把对应封面放到时间轴第 0 帧后用 deliver 重新导出` };
    }
  }
  return { ok: true, rev, stamp, reason: '' };
}

// 响度目标：{ lufs, tp, tolerance, from }；定不下来抛错（说清要先做什么）
export async function loudnessTarget(doc, p) {
  const file = path.resolve(doc), list = path.join(path.dirname(file), DELIVERABLES);
  let given = null;
  try { given = JSON.parse(await readFile(list, 'utf8')).loudness ?? null; } catch (e) { if (e.code !== 'ENOENT') throw new Error(`交付清单 ${list} 读不了：${e.message}`); }
  if (given != null) {
    const lufs = Number(given.lufs), tp = given.tp == null ? -1 : Number(given.tp), tolerance = given.tolerance == null ? LUFS_TOLERANCE : Number(given.tolerance);
    if (![lufs, tp, tolerance].every(Number.isFinite)) throw new Error(`交付清单的 loudness 要写成 { "lufs": 目标响度, "tp": 真峰值上限 }：${JSON.stringify(given)}`);
    return { lufs, tp, tolerance, from: '交付清单' };
  }
  const used = new Set(allItems(p).flatMap(c => [c.media, c.props?.sound]).filter(Boolean));
  const made = [...used].map(id => p.media[id]).filter(m => m?.made === 'loudness' || m?.params?.lufs != null);   // 换了别的实现做的也记着 lufs
  if (!made.length) throw new Error('工程里没做响度，交付清单也没写响度目标：先在工程里做响度（cli.mjs loudness <工程> <片段>… --lufs <目标> --tp <上限>），或在 project/deliverables.json 写 loudness');
  if (made.some(m => !Number.isFinite(Number(m.params?.lufs)))) throw new Error('工程里的响度是没记目标的旧做法：重做一遍响度（cli.mjs loudness <工程> <片段>… --lufs <目标> --tp <上限>），或在 project/deliverables.json 写 loudness');
  const targets = new Set(made.map(m => `${Number(m.params.lufs)}/${Number(m.params.tp ?? -1)}`));
  if (targets.size > 1) throw new Error(`工程里几段响度的目标不一样（${[...targets].join('、')} LUFS/dBTP）：统一成一个，或在 project/deliverables.json 写 loudness`);
  const [lufs, tp] = [...targets][0].split('/').map(Number);
  return { lufs, tp, tolerance: LUFS_TOLERANCE, from: '工程的响度插件' };
}

// 量成片：画幅、帧率、帧数、音轨时长，整片解码一遍顺带量整体响度和真峰值
export async function measure(mp4) {
  const info = JSON.parse((await run(ffprobe(), ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,width,height,r_frame_rate,duration,nb_read_packets:format=duration', '-of', 'json', mp4])).stdout);
  const v = info.streams?.find(s => s.codec_type === 'video'), a = info.streams?.find(s => s.codec_type === 'audio');
  const [n, d] = String(v?.r_frame_rate || '0/1').split('/').map(Number);
  let log = '', decodeError = '';
  try { log = (await run(ffmpeg(), ['-hide_banner', '-stats', '-i', mp4, ...(a ? ['-af', 'ebur128=peak=true'] : []), '-f', 'null', '-'])).stderr; } catch (e) { decodeError = e.message; log = e.stderr || ''; }
  let inMeta = false;
  const bad = log.split(/[\r\n]+/).find(l => {
    if (/^\s*Metadata:\s*$/.test(l)) { inMeta = true; return false; }
    if (inMeta) { if (/^\s{4,}/.test(l)) return false; inMeta = false; }
    if (/^(Input|Output)\s+#\d+/.test(l)) return false;
    return /error while decoding|invalid data found|corrupt/i.test(l);
  });
  const sum = log.slice(log.lastIndexOf('Summary')), num = re => { const m = re.exec(sum); return m ? Number(m[1]) : NaN; };
  return {
    video: !!v, audio: !!a, width: v?.width || 0, height: v?.height || 0, fps: d ? n / d : 0,
    frames: Number(v?.nb_read_packets) || 0, videoSeconds: Number(v?.duration) || 0, audioSeconds: Number(a?.duration) || 0,
    lufs: a ? num(/I:\s+(-?[\d.]+) LUFS/) : NaN, tp: a ? num(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/) : NaN,
    decodeError: decodeError || (bad ? bad.trim() : ''),
  };
}

// 逐项检查：回 [{ name, ok, detail }]
export function checkDelivery(p, rev, stamp, m, target) {
  const total = totalFrames(p), out = [], size = evenSize(p), silent = !audioClips(p).length;
  const add = (name, ok, detail) => out.push({ name, ok: !!ok, detail });
  add('版本标记', stamp === rev, stamp === rev ? `工程版本 ${rev}` : `成片 ${stamp || '没有'}，工程 ${rev}`);
  add('画幅', m.width === size.width && m.height === size.height, `${m.width}×${m.height}，工程 ${size.width}×${size.height}`);
  add('帧率', Math.abs(m.fps - p.fps) < 0.01, `${Math.round(m.fps * 1000) / 1000}，工程 ${p.fps}`);
  add('时长', whole(p, m.frames), `${m.frames} 帧，工程 ${total} 帧`);
  add('音轨', m.audio, m.audio ? '有' : '没有声音');
  const end = m.videoSeconds || total / p.fps;
  add('声音没截短', m.audio && m.audioSeconds >= end - 1 / p.fps && m.audioSeconds <= end + 0.1, `声音 ${m.audioSeconds.toFixed(3)} 秒，画面 ${end.toFixed(3)} 秒`);
  add('完整解码', !m.decodeError, m.decodeError || '没有坏帧');
  if (silent) add('响度', true, '工程里没有声音，不查');
  else if (!target) add('响度', false, '没有响度目标');
  else {
    add('响度', Number.isFinite(m.lufs) && Math.abs(m.lufs - target.lufs) <= target.tolerance, `${Number.isFinite(m.lufs) ? m.lufs : '量不出'} LUFS，目标 ${target.lufs}±${target.tolerance}（${target.from}）`);
    add('真峰值', Number.isFinite(m.tp) && m.tp <= target.tp, `${Number.isFinite(m.tp) ? m.tp : '量不出'} dBTP，上限 ${target.tp}`);
  }
  return out;
}

const report = checks => checks.map(c => `  ${c.ok ? '过  ' : '不过'}  ${c.name}：${c.detail}`).join('\n');

// 极速纯音频混音实测整片响度与真峰值（不渲染画面，复用 export 同款 mixSounds 混音链）
export async function measureAudio(p, { file = id => mediaFile(p, id), signal } = {}) {
  const clips = audioClips(p), seconds = totalFrames(p) / p.fps;
  if (!clips.length || !seconds) return { lufs: NaN, tp: NaN, silent: true };
  const dir = workDir(path.join(tmpdir(), 'vibecut-preflight-')), raw = path.join(dir, 'mix.f32');
  try {
    await mixSounds(clips, seconds, raw, { media: id => p.media[id], file, signal });
    const { stderr } = await run(ffmpeg(), ['-hide_banner', '-nostats', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', raw, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
    const sum = stderr.slice(stderr.lastIndexOf('Summary')), num = re => { const m = re.exec(sum); return m ? Number(m[1]) : NaN; };
    return { lufs: num(/I:\s+(-?[\d.]+) LUFS/), tp: num(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/), silent: false };
  } finally { await dropWork(dir); }
}

// 音频响度与真峰值预检：不渲染画面即可提前发现未做响度、响度偏离目标或混音真峰值超限
export async function preflightAudio(doc, { project: givenProject = null, rev: givenRev = '' } = {}) {
  const file = path.resolve(doc);
  const loaded = givenProject ? { project: givenProject, rev: givenRev } : await readDoc(file);
  const { project, rev } = loaded;
  if (!audioClips(project).length) return { ok: true, silent: true, rev, lufs: NaN, tp: NaN, target: null, checks: [], why: '', detail: '', reason: '' };
  let target;
  try { target = await loudnessTarget(file, project); } catch (e) {
    return { ok: false, silent: false, rev, lufs: NaN, tp: NaN, target: null, checks: [], why: 'loudness', detail: e.message, reason: e.message };
  }
  const { lufs, tp } = await measureAudio(project);
  const lufsOk = Number.isFinite(lufs) && Math.abs(lufs - target.lufs) <= target.tolerance;
  const tpOk = Number.isFinite(tp) && tp <= target.tp;
  const checks = [
    { name: '响度', ok: lufsOk, detail: `${Number.isFinite(lufs) ? lufs : '量不出'} LUFS，目标 ${target.lufs}±${target.tolerance}（${target.from}）` },
    { name: '真峰值', ok: tpOk, detail: `${Number.isFinite(tp) ? tp : '量不出'} dBTP，上限 ${target.tp}` },
  ];
  const failed = checks.filter(c => !c.ok);
  const detail = `实测 ${Number.isFinite(lufs) ? lufs.toFixed(1) : '?'} LUFS / ${Number.isFinite(tp) ? tp.toFixed(1) : '?'} dBTP，目标 ${target.lufs}±${target.tolerance} LUFS / ≤ ${target.tp} dBTP`;
  return {
    ok: failed.length === 0, silent: false, rev, lufs, tp, target, checks,
    why: failed.length ? 'loud' : '',
    detail,
    reason: failed.length ? `交付检查没过，final 没换：${failed.map(c => `${c.name}（${c.detail}）`).join('；')}` : '',
  };
}

// 交付：回 { out, rev, skipped, checks }；不过的抛错（原有的 final 不动）。log 打报告，progress(0～1) 报导出进度。
export async function deliver(doc, { force = false, log = () => {}, progress = () => {} } = {}) {
  const file = path.resolve(doc), out = await finalPath(file);
  const { project, rev } = await readDoc(file);
  if (!force && await exists(out)) {
    const have = await readFinal(out).catch(() => null);
    if (have?.stamp === rev && whole(project, have.frames)) { log(`${out} 已经是工程当前版本（${rev}），跳过不重导`); return { out, rev, skipped: true, checks: [] }; }
  }
  // 编码画面前先做 1 秒纯音频混音预检，响度/真峰值不过直接拦下，省掉整片视频渲染等待
  const pre = await preflightAudio(file, { project, rev });
  if (!pre.ok) {
    if (pre.checks.length) log(`交付检查（${path.basename(out)}）\n${report(pre.checks)}`);
    throw new Error(pre.reason);
  }
  // 剪过声音、字幕没跟着动的：出画面以前就拦下
  const words = await checkCaptions(file, project, { log });
  if (words && !words.ok) { log(`交付检查（${path.basename(out)}）\n${report([{ name: '字幕跟声音', ...words }])}`); throw new Error(`交付检查没过，final 没换：${CAPTIONS_OFF}（${words.detail}）`); }
  const target = pre.target;
  const tmp = tmpFor(out);
  works.add(tmp);
  await mkdir(path.dirname(out), { recursive: true });
  try {
    await exportProject(project, tmp, { rev, doc: file, progress });
    const checks = checkDelivery(project, rev, await readStamp(tmp).catch(() => ''), await measure(tmp), target);
    if (words) checks.push({ name: '字幕跟声音', ...words });
    const cover = await findCover(file, project);
    if (cover) {
      const c = await checkCoverFrame0(tmp, cover.file, { rel: cover.rel });
      checks.push({ name: '第 0 帧封面', ok: c.ok, detail: c.detail });
    } else {
      checks.push({ name: '第 0 帧封面', ok: true, detail: '交付清单没要求第 0 帧放封面，或还没有对应的封面，跳过' });
    }
    const now = (await readDoc(file).catch(() => ({ rev: '' }))).rev;
    if (now !== rev) checks.push({ name: '导出期间没改工程', ok: false, detail: `导出时是 ${rev} 版，现在是 ${now || '读不了'}` });
    log(`交付检查（${path.basename(out)}）\n${report(checks)}`);
    const failed = checks.filter(c => !c.ok);
    if (failed.length) throw new Error(`交付检查没过，final 没换：${failed.map(c => `${c.name}（${c.detail}）`).join('；')}`);
    await renameRetry(tmp, out);
    log(`交付好了 ${out}（工程版本 ${rev}）`);
    return { out, rev, skipped: false, checks };
  } finally { await dropWork(tmp); }
}
