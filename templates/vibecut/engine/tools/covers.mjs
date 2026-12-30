// 导出、出手机预览以前把要挡脸的片段先挡好：每段做成一段正好那么多帧的视频（变速、定格、裁剪算在里面），再当普通素材叠。
// 一样的不重做：存在工程旁边的 .cache/covers/，两个星期没用到的清掉。没挡全的（decorProblem）当场报错，不出露脸的画面。
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, utimes } from 'node:fs/promises';
import { cpus } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { coverFrames, coversAt, decorOf, decorProblem, needsCover } from '../core/decor.mjs';
import { geometry, videoClips } from '../core/render.mjs';
import { allItems } from '../core/model.mjs';
import { children, works } from './plugins.mjs';
import { renameRetry } from './portable.mjs';
import { STALL_MS, fileSign, tries, watching, within } from './stall.mjs';

const VERSION = 2, KEEP_MS = 14 * 864e5;
const even = v => Math.max(2, 2 * Math.round(v / 2));
const sha = text => createHash('sha256').update(text).digest('hex').slice(0, 32);
const statKey = async f => { const s = await stat(f).catch(() => null); return [f, s?.size, s?.mtimeMs]; };

// 看得见的片段里挡脸没做完的：抛错说清是哪几段。all 连停用的、藏起来的也算
export async function checkCovers(p, file, { all = false } = {}) {
  const clips = all ? allItems(p) : videoClips(p), sizes = new Map();
  // 找脸以后文件被换成别的了：轨迹不能用
  for (const c of clips) { const m = c.media && decorOf(p, c.media); if (!m?.faces?.size || sizes.has(m)) continue; sizes.set(m, ''); const s = await stat(file(Object.keys(p.media).find(k => p.media[k] === m))).catch(() => null); if (s && s.size !== m.faces.size) sizes.set(m, '的原片文件换过了，重新跑一次 faces'); }
  const bad = clips.map(c => [c, decorProblem(p, c) || (c.media && sizes.get(decorOf(p, c.media)))]).filter(x => x[1]);
  if (bad.length) throw Object.assign(new Error(`挡脸没做完，不能导出：${bad.slice(0, 3).map(([c, why]) => `片段 ${c.id}「${c.name}」${why}`).join('；')}${bad.length > 3 ? `；还有 ${bad.length - 3} 段` : ''}`), { cover: true });
}

// 回把要挡的片段换成挡好的视频的工程；没有要挡的原样回。tools 由 export.mjs 给：{ windowArgs, file, seek, last, ffmpeg, IS_709 }
export async function bakeCovers(p, cache, { windowArgs, file, seek, last, ffmpeg, IS_709 }, { signal, stall = STALL_MS, progress = () => {} } = {}) {
  const jobs = [];
  for (const c of videoClips(p).filter(x => needsCover(p, x))) {
    const m = p.media[c.media], root = decorOf(p, c.media), g = geometry(p, c), one = c.kind === 'image' || c.freeze || !m.duration, frames = one ? 1 : c.duration;
    // 按它在画布上多大做，不超过原来的
    const k = Math.min(1, Math.max(g.width / (m.width || g.width), 0.05)), W = even((m.width || g.width) * k), H = even((m.height || g.height) * k);
    const covers = Array.from({ length: frames }, (_, i) => coverFrames(p, c, i).flatMap(s => coversAt(p, root, s))), biggest = new Map();
    for (const x of covers.flat()) if (x.kind === 'sticker' && x.w * W > (biggest.get(x.media)?.width || 0)) biggest.set(x.media, { media: x.media, file: file(x.media), width: Math.max(1, Math.round(x.w * W)), height: Math.max(1, Math.round(x.h * H)) });
    const alpha = !!m.alpha, stickers = [...biggest.values()], only = { ...c, start: 0, duration: frames, props: {} };
    const mini = { fps: p.fps, width: W, height: H, media: p.media, tracks: [{ id: 'main', type: 'video', role: 'main', hidden: false, items: [only] }] };
    const key = sha(JSON.stringify([VERSION, alpha, await statKey(file(c.media)), c.kind, c.in, c.speed, !!c.freeze, frames, W, H, p.fps, covers.map(l => l.map(x => [x.kind, x.media || '', x.x, x.y, x.w, x.h].map(v => (typeof v === 'number' ? Math.round(v * 1e5) : v)))), await Promise.all(stickers.map(s => statKey(s.file)))]));
    jobs.push({ c, m, W, H, alpha, frames, one, covers, stickers, mini, out: path.join(cache, `${key}.${one ? 'png' : alpha ? 'mkv' : 'mp4'}`) });
  }
  if (!jobs.length) return p;
  await mkdir(cache, { recursive: true });
  const total = jobs.reduce((n, j) => n + j.frames, 0), at = new Map(), say = () => progress([...at.values()].reduce((a, b) => a + b, 0) / total), todo = [...new Map(jobs.map(j => [j.out, j])).values()], group = new AbortController(), stop = signal ? AbortSignal.any([signal, group.signal]) : group.signal;   // 一段没成，别的也停
  const work = async () => {
    for (let j; (j = todo.shift());) {
      stop.throwIfAborted();
      if (await stat(j.out).catch(() => null)) { const t = new Date(); await utimes(j.out, t, t).catch(() => {}); }
      else {
        const part = path.join(cache, `.${randomUUID().slice(0, 8)}-${path.basename(j.out)}`), fps = String(p.fps), raw = ['-f', 'rawvideo', '-pix_fmt', j.alpha ? 'yuva420p' : 'yuv420p', '-s', `${j.W}x${j.H}`, '-r', fps, ...IS_709, '-i', 'pipe:0'];
        works.add(part);
        try {
          await tries(() => runWorker({ ffmpeg, decode: windowArgs(j.mini, { from: 0, to: j.frames }, file, [], { seek, last, alpha: j.alpha }), width: j.W, height: j.H, alpha: j.alpha, covers: j.covers, stickers: j.stickers,
            encode: ['-y', '-v', 'error', ...raw, ...(j.one ? ['-frames:v', '1', '-c:v', 'png'] : j.alpha ? ['-c:v', 'ffv1', ...IS_709] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-g', fps, ...IS_709, '-movflags', '+faststart']), part] }, { signal: stop, stall, file: part, onFrame: n => { at.set(j.out, n); say(); } }), '挡脸', { signal: stop });
          await renameRetry(part, j.out);
        } catch (e) { throw signal?.aborted ? signal.reason : new Error(`片段 ${j.c.id}「${j.c.name}」挡脸没做成：${e.message}`); } finally { await rm(part, { force: true }).catch(() => {}); works.delete(part); }
      }
      at.set(j.out, j.frames); say();
    }
  };
  let first = null;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Math.floor(cpus().length / 3))) }, () => work().catch(e => { first ||= e; group.abort(); })));
  if (first) throw first;
  for (const n of await readdir(cache).catch(() => [])) { const f = path.join(cache, n), s = await stat(f).catch(() => null); if (s && Date.now() - s.mtimeMs > KEEP_MS) await rm(f, { force: true }).catch(() => {}); }
  const media = { ...p.media }, to = new Map();
  for (const j of jobs) { const id = `${j.c.id}~covered`; media[id] = { ...j.m, url: '', faces: undefined, attach: undefined, from: undefined, baked: j.out, duration: j.one ? 0 : j.frames, width: j.W, height: j.H }; to.set(j.c.id, { id, one: j.one }); }
  return { ...p, media, tracks: p.tracks.map(t => ({ ...t, items: t.items.map(c => { const x = to.get(c.id); if (!x) return c; const { freeze, ...rest } = c; return { ...rest, ...(x.one ? { kind: 'image' } : {}), media: x.id, in: 0, speed: 1 }; }) })) };
}
// 在单独的线程里挡一段。stall 毫秒没多出一帧、file 也没长就停掉，抛卡住（stall.mjs）
async function runWorker(data, { signal, stall, file, onFrame }) {
  let stop, kill, frames = 0;
  const done = new Promise((yes, no) => {
    const w = new Worker(new URL('./cover-worker.mjs', import.meta.url), { workerData: data }), mine = new Set();
    stop = () => w.postMessage('stop'); kill = () => w.terminate();
    let end = () => no(new Error('线程没了'));
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    // 线程里起的 ffmpeg 也登记上：命令被打断时一起收
    w.on('message', m => { if (m.pid) { const c = { pid: m.pid, exitCode: 0, kill: s => { try { process.kill(m.pid, s); } catch { /* 已经没了 */ } } }; mine.add(c); children.add(c); } else if (m.n) onFrame(frames = m.n); else if (m.done) end = yes; else if (m.error) end = () => no(new Error(m.error)); });
    w.on('error', e => { end = () => no(e); });
    w.on('exit', () => { signal?.removeEventListener('abort', stop); for (const c of mine) children.delete(c); end(); });
  });
  done.catch(() => {});
  try { await watching(done, { stall, sign: async () => `${frames}|${await fileSign(file)}`, what: '挡脸卡住不动' }); } catch (e) {
    if (e.stuck) { stop(); await within(done, 5000, '').catch(() => kill()); }
    throw e;
  }
}
