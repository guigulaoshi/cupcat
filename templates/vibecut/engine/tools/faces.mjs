// 找脸、定怎么挡（规范见 engine/DECOR.md）：
//   findFaces 只找片段用到的那些帧（前后各多一秒，挪一点入点不用重找），记在原片上；找过的不再找
//   setCover 定某个人怎么挡；coverBox 手画一块（没找到的脸、车牌、屏幕）；faceSheet 出一张各人的小图给人认
import { execFile, fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxAt, coverOf, decorProblem, mergeRanges, minusRanges, skipsFaces, sourceFrame, spread, toSource, usedRange } from '../core/decor.mjs';
import { apply } from '../core/ops.mjs';
import { allItems, findItem, rootOf } from '../core/model.mjs';
import { group, link } from '../core/tracks.mjs';
import { isGraphic } from '../core/graphics.mjs';
import { edit, readDoc } from '../store.mjs';
import { lastOf, mediaFile, pickArgs, seekPoint, timesOf } from './export.mjs';
import { ensureModel } from './models.mjs';
import { children } from './plugins.mjs';
import { STALL_MS, tries, watching } from './stall.mjs';

const FF = () => process.env.VIBECUT_FFMPEG || 'ffmpeg', LONG = 1280, TILE_EVERY = 5, SIGN_EVERY = 6;
// 认过的人的特征：每份工程自己一本（几个版本里同一个编号可能是不同的人），记着是照哪几条轨迹来的，对不上就不用
const bookOf = doc => path.join(cacheDir(doc), `people-${createHash('sha1').update(path.basename(doc)).digest('hex').slice(0, 10)}.json`);
const markOf = t => `${t.id}:${JSON.stringify(t.runs[0]?.[0])}`;
const cacheDir = doc => path.join(path.dirname(path.resolve(doc)), '.cache', 'faces');
const visual = (p, c) => (c.kind === 'video' || c.kind === 'image') && c.media && p.media[c.media]?.video && !isGraphic(p.media[c.media]);
const still = m => !(m.duration > 0);

async function finders(log) {
  const [ort, , wasm, detector, recognizer] = [await ensureModel('ort-web', { log }), await ensureModel('ort-web-loader', { log }), await ensureModel('ort-web-wasm', { log }), await ensureModel('yunet', { log }), await ensureModel('sface', { log })];
  // 各开各的进程，不用线程：几个线程共用一份 WASM 机器码时 Node 会偶尔崩掉，连剪辑服务一起没
  const made = [];
  const all = await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Math.floor(cpus().length / 2))) }, () => new Promise((yes, no) => {
    const w = made[made.length] = fork(fileURLToPath(new URL('./face-worker.mjs', import.meta.url)), [JSON.stringify({ ort, wasm, detector, recognizer })], { serialization: 'advanced', execArgv: [], windowsHide: true }), wait = new Map(), close = () => { w.kill('SIGKILL'); };
    const gone = e => { children.delete(w); no(e); for (const t of wait.values()) t[1](e); wait.clear(); };
    children.add(w);
    w.on('message', m => { if (m.ready) return yes({ busy: 0, close, run: (id, x) => new Promise((ok, bad) => { if (!w.connected) return bad(new Error('找脸的进程没了')); wait.set(id, [ok, bad]); w.send({ id, ...x }, e => { if (e) gone(e); }); }) }); const t = wait.get(m.id); wait.delete(m.id); m.error ? t?.[1](new Error(m.error)) : t?.[0](m.faces); });
    w.on('error', gone);
    w.on('exit', (code, signal) => gone(new Error(`找脸的进程没了（${signal || code}）`)));
  }))).catch(async e => { for (const w of made) w.kill('SIGKILL'); throw e; });
  return all;
}
// 原片 [a, b) 帧逐帧找：回 [{ f, faces }]
async function scan(file, m, [a, b], fps, pool, onFrame, stall) {
  const k = Math.min(1, LONG / Math.max(m.width, m.height)), W = Math.max(2, Math.round(m.width * k)), H = Math.max(2, Math.round(m.height * k)), size = W * H * 3, out = [], jobs = new Set();
  // 取帧跟导出用同一套，框才对得上
  // 素材的画面常比记的长度短一点，放到那儿时一直是最后一帧，跟导出一样算；短一秒以上的是文件坏了，不能算找过
  const over = still(m) ? Infinity : await lastOf(file);
  if (b / fps > over + 1) throw new Error(`画面只到第 ${over.toFixed(1)} 秒，应该有 ${(b / fps).toFixed(1)} 秒`);
  // 匀的素材最多补一秒半：文件尾巴坏了、时长却还写着完整的，解出来就不够数。录屏那种最后一帧停多久都正常，不限
  const times = still(m) ? null : await timesOf(file), pick = still(m) ? { input: [], filter: [] } : pickArgs({ at: a, frames: b - a, fps, early: seekPoint(times, a / fps), hold: times ? 0 : 1.5 });
  const args = ['-v', 'error', '-nostdin', ...pick.input, '-i', file, '-vf', [...pick.filter, `scale=${W}:${H}:flags=area`].join(','), '-frames:v', String(b - a), '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1'];
  const child = spawn(FF(), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), end = new Promise((yes, no) => { child.once('error', no); child.once('close', yes); });
  let bad = null, err = '', buf = new Uint8Array(size), have = 0, n = 0;
  end.catch(() => {}); children.add(child); child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-1000); });
  const read = async () => {
    for await (const chunk of child.stdout) for (let at = 0; at < chunk.length;) {
      const take = Math.min(size - have, chunk.length - at);
      buf.set(chunk.subarray(at, at + take), have); have += take; at += take;
      if (have < size) continue;
      if (bad) throw bad;
      const f = a + n, w = pool.reduce((x, y) => (y.busy < x.busy ? y : x)), full = buf, first = n === 0 || f === b - 1;
      buf = new Uint8Array(size); have = 0; n++; w.busy++;
      const job = w.run(f, { buf: full, width: W, height: H, tiles: first || f % TILE_EVERY === 0, sign: first || f % SIGN_EVERY === 0 }).then(faces => { out.push({ f, faces: faces.map(d => ({ ...d, box: [d.box[0] / W, d.box[1] / H, d.box[2] / W, d.box[3] / H] })) }); onFrame(out.length); }).finally(() => { w.busy--; jobs.delete(job); });
      jobs.add(job); job.catch(e => { bad ||= e; });   // 有一帧没找成，这一截就不能算找过
      if (jobs.size >= pool.length * 2) await Promise.race(jobs);
    }
    await Promise.all(jobs);
    if (bad) throw bad;
    if (await end) throw new Error(`画面解不出来：${err.trim().split('\n').pop()}`);
  };
  try { await watching(read(), { stall, sign: () => `${n}|${out.length}`, what: '找脸卡住不动' }); } finally { child.kill('SIGKILL'); children.delete(child); }
  out.sort((x, y) => x.f - y.f);
  if (n !== b - a) throw new Error(`画面只解出 ${n} 帧，应该有 ${b - a} 帧`);
  return out;
}

// 找脸：clips 不给就是时间轴上全部画面。again 重找找过的。回 { rev, people, look（要人看一眼的地方） }
export async function findFaces(doc, clips = [], { again = false, log = () => {}, progress = () => {}, stall = STALL_MS } = {}) {
  const { project: p } = await readDoc(doc), want = new Map();
  for (const id of clips) if (!findItem(p, id)) throw new Error(`没有这一段：${id}`);
  // 贴在原片上的图片、视频也要找；说过不用找的跳过，点名要找的照找
  for (const c of allItems(spread(p)).filter(x => visual(p, x) && (clips.length ? clips.includes(x.id) || clips.includes(x.id.split('~')[0]) : !skipsFaces(p, x.media)))) {
    const id = rootOf(p, c.media), m = p.media[id], [a, b] = usedRange(p, c), top = still(m) ? 1 : m.duration;
    if (!want.has(id)) want.set(id, []);
    want.get(id).push(still(m) ? [0, 1] : [Math.max(0, a - Math.round(p.fps)), Math.min(Math.max(top, b), b + Math.round(p.fps))]);
  }
  const size = new Map();
  for (const id of want.keys()) size.set(id, (await stat(mediaFile(p, id))).size);
  // 文件换过、工程帧率换过的从头找
  const fresh = id => { const f = p.media[id].faces; return !f || (f.size && f.size !== size.get(id)) || (f.fps && f.fps !== p.fps); };
  const jobs = [...want].map(([id, r]) => ({ id, m: p.media[id], ranges: again || fresh(id) ? mergeRanges(r) : minusRanges(r, p.media[id].faces?.scanned || []) })).filter(j => j.ranges.length);
  if (!jobs.length) return { rev: (await readDoc(doc)).rev, ...await report(doc) };
  for (const j of jobs) if (!(j.m.width > 0 && j.m.height > 0)) throw new Error(`素材 ${j.id} 不知道多大，重新加一次`);
  const total = jobs.reduce((n, j) => n + j.ranges.reduce((s, [a, b]) => s + b - a, 0), 0), pool = await finders(log), found = [];
  let done = 0;
  try {
    for (const j of jobs) for (const r of j.ranges) {
      const frames = await tries(() => scan(mediaFile(p, j.id), j.m, r, p.fps, pool, n => progress((done + n) / total), stall), '找脸');
      done += r[1] - r[0];
      for (const t of link(frames, { fps: p.fps, range: r })) found.push({ media: j.id, ...t });
    }
  } finally { for (const w of pool) w.close(); }
  const doubt = found.filter(t => t.maybe);
  found.splice(0, found.length, ...found.filter(t => !t.maybe));
  // 以前认过的人的特征：只存在本机缓存里
  const book = bookOf(doc), saved = JSON.parse(await readFile(book, 'utf8').catch(() => '{}')), sigs = {}, marks = new Map();
  for (const m of Object.values(p.media)) for (const t of m.faces?.tracks || []) marks.set(markOf(t), t.who);
  for (const [id, x] of Object.entries(saved)) if (x.marks?.some(k => marks.get(k) === id)) sigs[id] = x.sigs;
  const who = group(found, Object.keys(p.people || {}).filter(id => sigs[id]).map(id => ({ who: id, sigs: sigs[id] })));
  const { rev, result } = await edit(doc, now => {
    let q = now;
    const names = new Map();
    const nameOf = w => { if (typeof w === 'string' && q.people?.[w]) return w; const key = JSON.stringify(w); if (!names.has(key)) { const r = apply(q, { type: 'person' }); q = r.project; names.set(key, r.result); } return names.get(key); };
    const ids = found.map((_, i) => nameOf(who[i]));
    for (const j of jobs) {
      if (!q.media[j.id] || q.media[j.id].url !== j.m.url) throw new Error('找脸的时候素材换过，再做一次');
      q = apply(q, { type: 'faces', media: j.id, size: size.get(j.id), scanned: j.ranges, tracks: found.flatMap((t, i) => (t.media === j.id ? [{ who: ids[i], runs: t.runs }] : [])) }).project;
    }
    return { project: q, result: ids };
  }, { what: '找脸' });
  found.forEach((t, i) => { sigs[result[i]] = [...t.sigs, ...(sigs[result[i]] || [])].slice(0, 40); });
  const after = {};
  for (const m of Object.values((await readDoc(doc)).project.media)) for (const t of m.faces?.tracks || []) if (sigs[t.who]?.length) (after[t.who] ||= { sigs: sigs[t.who], marks: [] }).marks.push(markOf(t));
  await mkdir(cacheDir(doc), { recursive: true }); await writeFile(book, JSON.stringify(after));
  return { rev, ...await report(doc, [...found, ...doubt]) };
}

// 现在各人的情况：{ people: [{ id, name, cover, clips, first（时间轴第几帧）, picture }], look: [{ clip, from, to, why }], problems }
export async function report(doc, found = []) {
  const { project: p } = await readDoc(doc), people = [], clips = allItems(spread(p)).filter(c => visual(p, c) && c.enabled), at = (c, s) => Math.round(c.start + (still(p.media[c.media]) || c.freeze ? 0 : (s - sourceFrame(p, c, 0)) / c.speed));
  for (const [id, x] of Object.entries(p.people || {})) {
    const on = [];
    let first = null;
    for (const c of clips) { const m = p.media[rootOf(p, c.media)], [a, b] = usedRange(p, c); for (const t of m.faces?.tracks || []) if (t.who === id) for (const r of t.runs) { const s = Math.max(a, r[0][0]), e = Math.min(b, r.at(-1)[0] + 1); if (e <= s) continue; on.push(c.id); const f = at(c, s), big = r.filter(k => k[0] >= s && k[0] < e).reduce((x, k) => (!x || k[3] * k[4] > x[3] * x[4] ? k : x), null); if (!first || f < first.f) first = { ...first, f }; if (!first.t || (big && big[3] * big[4] > first.size)) first = { ...first, t, m, s: big ? big[0] : s, size: big ? big[3] * big[4] : 0 }; } }
    people.push({ id, name: x.name, cover: coverOf(p, { who: id }), clips: [...new Set(on)], first: first?.f ?? null, ...(first ? { picture: await crop(doc, p, id, first).catch(e => { if (process.env.DBG) console.error(e.message); return null; }) } : {}) });
  }
  // 要人看一眼的：同一处原片在好几段里用到的只说头一段
  const look = [], tell = (t, a, b, why) => { for (const c of [...clips].sort((x, y) => x.start - y.start)) { const [x, y] = usedRange(p, c); if (rootOf(p, c.media) !== t.media || a >= y || b <= x) continue; look.push({ clip: c.id, from: Math.max(c.start, at(c, a)), to: Math.min(c.start + c.duration, at(c, b)), why }); return; } };
  for (const t of found) if (t.maybe) tell(t, t.runs[0][0][0], t.runs[0].at(-1)[0] + 1, '有个大的，像脸又拿不准，没挡：真是脸就用 cover-box 挡上'); else for (const [a, b] of t.weak) tell(t, a, b, '这一截脸没看清，是照前后补的');
  look.sort((x, y) => x.from - y.from);
  // 只在前后多找的那一秒里出现、成片里看不到的不列
  return { people: people.filter(x => x.clips.length || x.name), look, problems: clips.map(c => ({ clip: c.id, why: decorProblem(p, c) })).filter(x => x.why) };
}
async function crop(doc, p, id, { t, m, s }) {
  const [x, y, w, h] = boxAt(t, s) || boxAt(t, t.runs[0][0][0]), out = path.join(cacheDir(doc), `${id}.jpg`), side = Math.max(w * m.width, h * m.height) * 1.8, X = Math.max(0, Math.round(x * m.width - side / 2)), Y = Math.max(0, Math.round(y * m.height - side / 2)), S = Math.round(Math.min(side, m.width - X, m.height - Y));
  await mkdir(cacheDir(doc), { recursive: true });
  await new Promise((yes, no) => execFile(FF(), ['-y', '-v', 'error', ...(still(m) ? [] : ['-ss', String(s / p.fps)]), '-i', mediaFile(p, Object.keys(p.media).find(k => p.media[k] === m)), '-frames:v', '1', '-vf', `scale=${m.width}:${m.height},crop=${S}:${S}:${X}:${Y},scale=200:200`, out], { windowsHide: true }, e => (e ? no(e) : yes())));
  return out;
}

// 说好这几份不用找脸（undo 收回）：ids 是素材或片段编号，记在原片上。回 { rev, media, problems }
export async function skipFaces(doc, ids, { undo = false } = {}) {
  const { rev, result } = await edit(doc, p => {
    const list = [...new Set(ids.map(id => { const media = p.media[id] ? id : allItems(spread(p)).find(c => c.id === id)?.media; if (!media) throw new Error(`没有这个素材或片段：${id}`); return rootOf(p, media); }))];
    for (const media of list) p = apply(p, { type: 'noFaces', media, value: !undo }).project;
    return { project: p, result: list };
  }, { what: '记下不用找脸的' });
  return { rev, media: result, problems: (await report(doc)).problems };
}

// 定怎么挡：who 是人的编号、名字，或 all（全部）、others（没起名字、没定过的）。sticker 是图片文件
export async function setCover(doc, who, kind, { sticker = '', scale, name, addMedia } = {}) {
  let media = null;
  if (kind === 'sticker') { if (!sticker) throw new Error('贴纸要给图片'); media = await addMedia(sticker); }
  const { rev, result } = await edit(doc, p => {
    const ids = Object.entries(p.people || {}).filter(([id, x]) => who === 'all' || (who === 'others' ? !x.name && !x.cover : id === who || (x.name && x.name === who))).map(([id]) => id);
    if (!ids.length && who !== 'all' && who !== 'others') throw new Error(`没有这个人：${who}`);
    if (name && ids.length > 1) throw new Error('起名字一次只能一个人');
    for (const id of ids) p = apply(p, { type: 'person', id, ...(name != null ? { name } : {}), ...(kind ? { cover: { kind, ...(media ? { media } : {}), ...(scale ? { scale } : {}) } } : {}) }).project;
    return { project: p, result: ids };
  });
  return { rev, people: result };
}

// 手画一块：片段 clip 在时间轴 [from, to) 帧上的几个位置 boxes [{ at, x, y, w, h }]（画布像素，x、y 是左上角），中间直线补
export async function coverBox(doc, clip, { from, to, boxes, who }) {
  const { rev, result } = await edit(doc, p => {
    const c = findItem(p, clip)?.item;
    if (!c || !visual(p, c)) throw new Error(`没有这一段画面：${clip}`);
    from ??= c.start; to ??= c.start + c.duration;
    if (!(from >= c.start && to <= c.start + c.duration && to > from) || !boxes?.length) throw new Error('这一块的时间或位置不对');
    const id = rootOf(p, c.media), at = f => Math.floor(sourceFrame(p, c, f - c.start) + 1e-6), list = [...boxes].sort((a, b) => (a.at ?? from) - (b.at ?? from));
    const key = (f, b) => { const four = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(q => toSource(p, c, ...q)), side = i => { const v = four.map(q => q[i]); return [Math.min(...v), Math.max(...v)]; }, [x1, x2] = side(0), [y1, y2] = side(1); return [f, (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1].map(v => Math.round(v * 1e5) / 1e5); };
    const run = new Map([[at(from), key(at(from), list[0])], ...list.map(b => { const f = at(Math.min(to - 1, Math.max(from, b.at ?? from))); return [f, key(f, b)]; }), [at(to - 1) + Math.ceil(c.speed), key(at(to - 1) + Math.ceil(c.speed), list.at(-1))]]);
    if (!who) { const r = apply(p, { type: 'person', name: '手画的', cover: { kind: 'blur', scale: 1.42 } }); p = r.project; who = r.result; }   // 椭圆正好盖住整个框
    const r = apply(p, { type: 'faces', media: id, scanned: [], tracks: [{ who, hand: true, runs: [[...run.values()].sort((a, b) => a[0] - b[0])] }] });
    return { project: r.project, result: { who, track: r.result[0] } };
  });
  return { rev, ...result };
}
