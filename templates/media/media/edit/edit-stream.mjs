// 手机「成片」：把剪辑的工程（project/剪辑.otio、剪辑.en.otio 这些版本）用它自己的导出（engine/tools/export.mjs 的 preview）出成 720p HLS，2 秒一段，出一段手机就能看一段；出完再零重编码封装一份 preview.mp4（+faststart，安卓 WebView 也能直接拖着放）。
// 一次只出一个，不堵住服务的别的事；同一版（工程文件和它用到的素材都没变）出过就直接用缓存：工程旁边的 .cache/mobile-stream/<键>/，每个项目留最近几份。
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { textClips, totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { liveOf as drawable } from '../../../vibecut/engine/core/graphics.mjs';
import { spread } from '../../../vibecut/engine/core/decor.mjs';
import { fillIndex } from '../../../vibecut/engine/tools/graphics.mjs';
import { renderTexts } from '../../../vibecut/engine/tools/text-images.mjs';
import { revOf } from '../../../vibecut/engine/store.mjs';
import { shots } from '../../../vibecut/engine/core/shots.mjs';
import { exportProject, mediaFile, previewSize } from '../../../vibecut/engine/tools/export.mjs';
import { HDR_VERSION, TO_JPEG, hdrOf } from '../../../vibecut/engine/tools/hdr.mjs';
import { claim, namesIn, sweepOld } from '../../../vibecut/engine/tools/cached.mjs';
import { piecesWhole, sweepPieces } from '../../../vibecut/engine/tools/pieces.mjs';

const KEEP = 6;
// 贴在原片上的图片、动画先摊成普通片段再看哪些由手机现画
const liveOf = p => drawable(spread(p));
const piecesOf = doc => path.join(path.dirname(doc), '.cache', 'mobile-stream-pieces');
export const render = ({ p, dir, doc, under, signal, progress }) => exportProject(p, path.join(dir, 'index.m3u8'), { preview: true, chunks: path.join(path.dirname(doc), '.cache', 'mobile-stream-chunks'), pieces: piecesOf(doc), doc, under, signal, progress });
const sha = text => createHash('sha256').update(text).digest('hex');
// 动画和字由手机现画时（core/graphics.mjs 的 liveOf），底下那条视频流只跟这些有关：改动画、改字不用重出
const underneath = (p, live) => { const media = Object.fromEntries(Object.entries(p.media).filter(([id]) => !live.media[id])); return JSON.stringify([p.fps, p.width, p.height, totalFrames(p), p.people || {}, media, p.tracks.filter(t => t.type !== 'text').map(t => [t.id, t.type, t.role, t.hidden, t.muted, t.items.filter(c => !live.media[c.media])])]); };
const exists = f => stat(f).then(s => s.isFile(), () => false);
// 把出好的 HLS 零重编码封装成 faststart MP4（通常几十毫秒）：安卓 WebView / Chrome 不原生播 m3u8 时直接播它
async function remuxMp4(dir) {
  const m3u8 = path.join(dir, 'index.m3u8'), out = path.join(dir, 'preview.mp4'), tmp = path.join(dir, 'preview.tmp.mp4');
  if (await exists(out)) return true;
  if (!(await exists(m3u8))) return false;
  try {
    const bin = process.env.VIBECUT_FFMPEG || process.env.FFMPEG || 'ffmpeg';
    await new Promise((resolve, reject) => execFile(bin, ['-y', '-v', 'error', '-i', m3u8, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', tmp], { timeout: 60000, windowsHide: true }, e => e ? reject(e) : resolve()));
    await renameRetry(tmp, out);
    return true;
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    return false;
  }
}
// 抽一张首帧封面图（几十毫秒）：未播放前直接显示当前工程这一版的真实画面，避免黑屏塌缩
async function makePoster(dir) {
  const out = path.join(dir, 'poster.jpg'), tmp = path.join(dir, 'poster.tmp.jpg');
  if (await exists(out)) return true;
  const mp4 = path.join(dir, 'preview.mp4'), seg = path.join(dir, 'part-000000.ts');
  const src = (await exists(mp4)) ? mp4 : (await exists(seg)) ? seg : '';
  if (!src) return false;
  try {
    const bin = process.env.VIBECUT_FFMPEG || process.env.FFMPEG || 'ffmpeg';
    await new Promise((resolve, reject) => execFile(bin, ['-y', '-v', 'error', '-i', src, '-frames:v', '1', '-vf', TO_JPEG, '-q:v', '4', tmp], { timeout: 15000, windowsHide: true }, e => e ? reject(e) : resolve()));
    await renameRetry(tmp, out);
    return true;
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    return false;
  }
}

export function createEditStream({ run = render } = {}) {
  // jobs：缓存目录 → 这一次出片；latest：工程文件加出的是整条还是底层 → 它现在这一版的缓存目录（同一个工程又改了，旧的那次没出完就不出了；两种要法各出各的，两台手机不互相掐）
  const jobs = new Map(), latest = new Map(), abort = new AbortController();
  let tail = Promise.resolve();
  const cacheOf = file => path.join(path.dirname(file), '.cache', 'mobile-stream');
  // 这一版的键：工程文件的内容，加上用到的每个素材的大小和修改时间
  // whole：手机画不了动画的，整条都出成视频流
  async function keyOf(file, whole) {
    const text = await readFile(file, 'utf8'), p = fromOtio(JSON.parse(text)), live = whole ? null : liveOf(p);
    const media = await Promise.all(Object.keys(p.media).sort().map(async id => {
      try { const f = mediaFile(p, id), s = await stat(f), hdr = p.media[id].video ? await hdrOf(f) : ''; return [id, f, s.size, s.mtimeMs, ...(hdr ? [hdr, HDR_VERSION] : [])]; } catch { return [id, '']; }
    }));
    return { p, live, rev: revOf(text), key: sha(JSON.stringify(live ? ['bee-stream-under-v4', underneath(p, live), media.filter(x => !live.media[x[0]])] : ['bee-stream-v4', text, media])) };
  }
  // mine：问的这个版本自己的 rev、live（几个版本共用一份时各是各的）
  async function view(job, mine) {
    let segments = 0;
    try { segments = ((await readFile(path.join(job.dir, 'index.m3u8'), 'utf8')).match(/#EXTINF:/g) || []).length; } catch { /* 还没出第一段 */ }
    const mp4 = await exists(path.join(job.dir, 'preview.mp4'));
    // 小段出了几段：手机见它变了就重取片单
    let pieces = 0;
    try { pieces = JSON.parse(await readFile(path.join(job.dir, 'pieces.json'), 'utf8')).list.filter(x => x.v).length; } catch { /* 还没有片单 */ }
    const poster = await exists(path.join(job.dir, 'poster.jpg'));
    return { ...(job.why ? { why: job.why } : {}), key: job.key, rev: mine.rev, shots: job.shots, ...(mine.live ? { live: mine.live } : {}), status: job.status, message: job.message, available: segments > 0, mp4, pieces, poster, segments, duration: job.duration, width: job.width, height: job.height };
  }
  // 几个版本底下的画面一样时共用一份视频流（同一个 key、同一个目录），各自的字不一样：跟着版本走的（是哪一版、现画的动画和字）一个版本一个文件，不互相盖掉
  const own = (file, what) => `${what}-${sha(path.basename(file)).slice(0, 16)}.json`;
  // 出好的在旁边记下是哪个工程的哪一版：工程或做法变了、新的还没出好时，页面先放它（lastGood）
  async function writeAtomic(filePath, data) {
    const tmp = `${filePath}.${process.hrtime.bigint()}.tmp`;
    await writeFile(tmp, data);
    await renameRetry(tmp, filePath);
  }
  async function note(file, job, rev) {
    await writeAtomic(path.join(job.dir, 'complete.json'), JSON.stringify({ key: job.key, pieces: job.pieces }));
    await writeAtomic(path.join(job.dir, own(file, 'doc')), JSON.stringify({ key: job.key, pieces: job.pieces, under: job.under, rev, shots: job.shots, duration: job.duration, width: job.width, height: job.height }));
    (job.noted ||= new Map()).set(file, rev);
  }
  // 同一个工程以前出好、现在还能放的最近一份；要现画动画和字的，那一份也得留着（live-*.json）。没有回 null
  async function lastGood(file, whole, not) {
    const root = cacheOf(file), found = [];
    for (const n of await readdir(root).catch(() => [])) {
      if (!/^[a-f0-9]{64}$/.test(n) || n === not) continue;
      const dir = path.join(root, n), read = f => readFile(path.join(dir, f), 'utf8').then(JSON.parse).catch(() => null), done = await read(own(file, 'doc'));
      if (done?.key !== n || (whole && done.under)) continue;
      found.push({ dir, done, read, at: (await stat(dir).catch(() => null))?.mtimeMs || 0 });
    }
    for (const { dir, done, read } of found.sort((a, b) => b.at - a.at)) {
      const live = done.under ? (await read(own(file, 'live')))?.rev : '', pieces = done.pieces && await piecesWhole(path.join(dir, 'pieces.json'), piecesOf(file)), mp4 = await exists(path.join(dir, 'preview.mp4'));
      if ((done.under && !live) || !(pieces || mp4)) continue;
      return { key: done.key, rev: done.rev, shots: done.shots, ...(live ? { live } : {}), status: 'complete', message: '出好了', available: true, mp4, pieces: pieces ? 1 : 0, poster: await exists(path.join(dir, 'poster.jpg')), duration: done.duration, width: done.width, height: done.height };
    }
    return null;
  }
  // 出完了的留最近几份，别的删掉
  async function prune(root) {
    const all = await Promise.all((await readdir(root).catch(() => [])).filter(n => /^[a-f0-9]{64}$/.test(n)).map(async n => ({ n, at: (await stat(path.join(root, n)).catch(() => null))?.mtimeMs || 0 })));
    // 删到哪一份才看它有没有人要：前面删着的工夫里可能又用上了
    const using = d => [...latest.values()].includes(d) || [...jobs.values()].some(j => j.dir === d && (j.status === 'queued' || j.status === 'rendering'));
    for (const { n } of all.sort((a, b) => b.at - a.at).slice(KEEP)) if (!using(path.join(root, n))) await rm(path.join(root, n), { recursive: true, force: true });
    await sweepPieces(path.join(path.dirname(root), 'mobile-stream-pieces'), (await readdir(root).catch(() => [])).map(n => path.join(root, n, 'pieces.json')));
  }
  // 这一版的预览：还没出就排上出；retry 是上次出错了再来一次。file 是工程文件。
  // hold()：回真就先不出（Agent 还在剪），回 working；已经出好的、正在出的照给
  // 现在这一版还没出好的，带上 old：以前出好的最近一份，页面不用干等
  async function status(file, opts = {}) {
    const got = await now(file, opts);
    if (['complete', 'none'].includes(got.status)) return got;
    const old = await lastGood(file, !!opts.whole, got.key);
    return old ? { ...got, old } : got;
  }
  // 用户不等了：现在这一版不出了（出到一半且别的版本没在共用才收掉），以前出好的照看。工程再改、或点了接着生成才再出
  async function stop(file) {
    const mine = [];
    for (const [want, dir] of [...latest]) {
      if (!want.endsWith(`\n${file}`)) continue;
      latest.delete(want);
      const j = jobs.get(dir);
      if (!j || !['queued', 'rendering'].includes(j.status)) continue;
      // 别的版本还共用这一份视频流时不中止，避免误杀其他版本的预览
      if ([...latest.values()].includes(dir)) continue;
      mine.push(j);
    }
    for (const j of mine) { j.stopped = true; j.ctl.abort(); }
    await Promise.all(mine.map(j => j.over));
    return mine.length;
  }
  async function now(file, { retry = false, whole = false, hold = async () => false } = {}) {
    let p, key, live, at;
    // 工程正写到一半读不全：当还在排着，下回再问
    try { ({ p, key, live, rev: at } = await keyOf(file, whole)); } catch (e) {
      // 刚改过（十秒内）多半是正存到一半，当还在排着；放了一阵还读不了就是坏了
      const fresh = Date.now() - ((await stat(file).catch(() => null))?.mtimeMs || 0) < 10000;
      if (fresh && await hold()) return { status: 'working' };
      return fresh ? { status: 'queued', message: '工程正在存', available: false, segments: 0 } : { status: 'failed', why: 'doc', message: '工程读不懂' };
    }
    if (!totalFrames(p)) return await hold() ? { status: 'working' } : { status: 'none', message: '工程是空的' };
    const dir = path.join(cacheOf(file), key), want = `${live ? 'under' : 'whole'}\n${file}`, was = latest.get(want);
    latest.set(want, dir);
    // 这个工程又改了：上一版还没出完、也不是别的工程现在要的，就不出了
    const prev = was && was !== dir ? jobs.get(was) : null;
    if (prev && (prev.status === 'queued' || prev.status === 'rendering') && ![...latest.values()].includes(was)) prev.ctl.abort();
    const old = jobs.get(dir);
    // 现画的那部分现在是哪一版：变了手机重取 live()
    const mine = { rev: at, live: live ? sha(JSON.stringify(live)) : '' };
    // 出好的缓存被删了（留最近几份）就重出
    const gone = old?.status === 'complete' && !(await stat(path.join(dir, 'index.m3u8')).catch(() => null));
    const stale = old?.status === 'failed' && old.ctl.signal.aborted && !old.stopped;   // 用户停下的不自己再出，点了接着生成才出
    if (old && !gone && !stale && !(retry && old.status === 'failed')) {
      // 另一个版本用上了这一份，或者只改了字：也记下来
      if (old.status === 'complete' && old.noted?.get(file) !== at) await note(file, old, at).catch(() => {});
      return view(old, mine);
    }
    const job = { key, dir, under: !!live, shots: shots(p).map(s => [s.from / p.fps, s.to / p.fps]), duration: totalFrames(p) / p.fps, ...previewSize(p), status: 'queued', message: '排着', ctl: new AbortController() };
    jobs.set(dir, job);
    try {
      const done = JSON.parse(await readFile(path.join(dir, 'complete.json'), 'utf8'));
      if (done.key === key && (!done.pieces || await piecesWhole(path.join(dir, 'pieces.json'), piecesOf(file))) && (await readFile(path.join(dir, 'index.m3u8'), 'utf8')).includes('#EXT-X-ENDLIST')) {
        await remuxMp4(dir);
        await makePoster(dir);
        job.status = 'complete'; job.message = '出好了'; job.pieces = !!done.pieces;
        await note(file, job, at).catch(() => {});
        // 用上了就算新的，清缓存时排在前面
        const t = new Date(); await utimes(dir, t, t).catch(() => {});
        return view(job, mine);
      }
    } catch { /* 没出过 */ }
    if (!retry && await hold()) { if (jobs.get(dir) === job) jobs.delete(dir); return { status: 'working' }; }
    tail = job.over = tail.catch(() => {}).then(async () => {
      if (abort.signal.aborted || job.ctl.signal.aborted) { job.status = 'failed'; job.message = '有新的一版了'; if (job.stopped) job.why = 'stopped'; return; }
      try {
        await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
        job.status = 'rendering'; job.message = '正在出';
        await run({ p, dir, doc: file, under: !!live, signal: AbortSignal.any([abort.signal, job.ctl.signal]), progress: f => { job.message = `正在出 ${Math.round(f * 100)}%`; } });
        await remuxMp4(dir);
        await makePoster(dir);
        job.pieces = await exists(path.join(dir, 'pieces.json'));
        await note(file, job, at);
        // 现画的那份也留一份在旁边：下回新的没出好时，旧的画面配旧的字。留好了才算出好，一出好就改工程的也有旧的可放
        if (live) await liveFor(file, p, dir).catch(e => console.error('剪辑：现画的那份没留下：', e.message));
        job.status = 'complete'; job.message = '出好了';
        await prune(cacheOf(file));
      } catch (e) {
        job.status = 'failed'; job.message = job.ctl.signal.aborted ? '有新的一版了' : '没出来'; job.why = job.stopped ? 'stopped' : e.cover ? 'cover' : '';   // 挡脸没做完的不是坏了：说清楚要先找脸
        if (!job.ctl.signal.aborted && !abort.signal.aborted) console.error('剪辑：手机预览没出来：', e.message);
        await rm(dir, { recursive: true, force: true });
      }
    });
    return view(job, mine);
  }
  // 手机现画的那部分：只剩动画和字的工程，每条字画好的图（跟成片同一个画法、同一台电脑的字体）。没有的回 null
  const textsOf = file => path.join(path.dirname(file), '.cache', 'mobile-stream-texts');
  // key：要以前出好的那一份的（lastGood 给的）
  async function live(file, key = '') {
    if (key) {
      const got = /^[a-f0-9]{64}$/.test(key) ? await readFile(path.join(cacheOf(file), key, own(file, 'live')), 'utf8').then(JSON.parse).catch(() => null) : null;
      await Promise.all(Object.values(got?.texts || {}).map(n => claim(path.join(textsOf(file), `${n}.png`))));   // 页面接着就来取这些图
      return got;
    }
    const { p, live: part, key: at } = await keyOf(file, false), dir = path.join(cacheOf(file), at);
    return part ? liveFor(file, p, await exists(path.join(dir, 'complete.json')) ? dir : '') : null;
  }
  async function liveFor(file, project, keepIn) {
    const p = await fillIndex(file, project), part = liveOf(p);
    if (!part) return null;
    const dir = textsOf(file), names = new Map(textClips(p).map(c => [c.id, sha(JSON.stringify([1, p.width, p.height, c.name, c.props]))])), missing = [];
    for (const c of textClips(p)) if (!await claim(path.join(dir, `${names.get(c.id)}.png`))) missing.push(c);   // 用上了就续时间：这一份还没留下（live-*.json）时，别的版本来清也不会删
    if (missing.length) {
      await mkdir(dir, { recursive: true });
      const work = await mkdtemp(path.join(dir, '.part-'));
      try { for (const [id, f] of await renderTexts(p, missing, work)) await renameRetry(f, path.join(dir, `${names.get(id)}.png`)); } finally { await rm(work, { recursive: true, force: true }); }
    }
    // 几版共用一个目录：各份留着的（live-*.json）还要用的也不删，先放旧版时字才在
    const lists = (await Promise.all((await readdir(cacheOf(file)).catch(() => [])).map(async n => {
      const at = path.join(cacheOf(file), n);
      return (await readdir(at).catch(() => [])).filter(f => /^live-[a-f0-9]+\.json$/.test(f)).map(f => path.join(at, f));
    }))).flat();
    const kept = await namesIn(lists, x => Object.values(x.texts || {}).map(n => `${n}.png`));
    if (kept) await sweepOld(dir, 7 * 864e5, new Set([...[...names.values()].map(n => `${n}.png`), ...kept]));
    const got = { rev: sha(JSON.stringify(part)), project: part, texts: Object.fromEntries(names) };
    if (keepIn) { const tmp = path.join(keepIn, `.live-${process.hrtime.bigint()}`); await writeFile(tmp, JSON.stringify(got)).then(() => renameRetry(tmp, path.join(keepIn, own(file, 'live')))).catch(() => {}); }   // 刚被清掉的那一份不留也罢
    return got;
  }
  async function text(res, file, name) {
    const body = /^[0-9a-f]{64}$/.test(name) ? await readFile(path.join(textsOf(file), `${name}.png`)).catch(() => null) : null;
    if (res.destroyed) return;
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(body);
  }
  // 取片单里的一小段（一份内容一个名字，永远不变）
  async function piece(req, res, file, name) {
    const f = path.join(piecesOf(file), name), info = /^[a-f0-9]{32}\.(mp4|m4a)$/.test(name) ? await stat(f).catch(() => null) : null;
    if (!info) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'audio/mp4', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=31536000, immutable' });
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(f), res).catch(() => {});
  }
  // 取出好的段、封装好的 preview.mp4 或首帧图 poster.jpg：file 是这个项目任一版本的工程文件（缓存在它旁边）
  async function serve(req, res, file, key, name) {
    if (!/^[a-f0-9]{64}$/.test(key) || !/^(index\.m3u8|part-\d{6}\.ts|preview\.mp4|poster\.jpg|pieces\.json)$/.test(name)) { res.writeHead(404); return res.end(); }
    const f = path.join(cacheOf(file), key, name);
    let info;
    try { info = await stat(f); } catch { res.writeHead(404); return res.end(); }
    if (name === 'poster.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=31536000, immutable' });
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(f), res).catch(() => {});
      return;
    }
    if (name === 'pieces.json') {
      const data = await readFile(f);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
    if (name.endsWith('.m3u8')) {
      const data = Buffer.from((await readFile(f, 'utf8')).replace('#EXTM3U\n', '#EXTM3U\n#EXT-X-START:TIME-OFFSET=0,PRECISE=YES\n'));
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
    if (name === 'preview.mp4') {
      const size = info.size;
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      let range = null;
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
        const stop = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
        if (!(m[1] && m[2] && Number(m[2]) < Number(m[1]))) range = { start, stop };
      }
      if (range && (range.start >= size || range.start > range.stop)) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      if (range) {
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': range.stop - range.start + 1, 'Content-Range': `bytes ${range.start}-${range.stop}/${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000, immutable' });
      } else {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(f, range ? { start: range.start, end: range.stop } : {}), res).catch(() => {});
      return;
    }
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=31536000, immutable' });
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(f), res).catch(() => {});
  }
  async function close() { abort.abort(); await tail.catch(() => {}); }
  return { status, stop, live, text, serve, piece, close };
}
