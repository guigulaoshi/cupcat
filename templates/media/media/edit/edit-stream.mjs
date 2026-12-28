// 手机「成片」：把剪辑的工程（project/剪辑.otio、剪辑.en.otio 这些版本）用它自己的导出（engine/tools/export.mjs 的 preview）出成 720p HLS，2 秒一段，出一段手机就能看一段；出完再零重编码封装一份 preview.mp4（+faststart，安卓 WebView 也能直接拖着放）。
// 一次只出一个，不堵住服务的别的事；同一版（工程文件和它用到的素材都没变）出过就直接用缓存：工程旁边的 .cache/mobile-stream/<键>/，每个项目留最近几份。
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { exportProject, mediaFile, previewSize } from '../../../vibecut/engine/tools/export.mjs';

const KEEP = 4;
const render = ({ p, dir, signal, progress }) => exportProject(p, path.join(dir, 'index.m3u8'), { preview: true, signal, progress });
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
    await new Promise((resolve, reject) => execFile(bin, ['-y', '-v', 'error', '-i', src, '-frames:v', '1', '-q:v', '4', tmp], { timeout: 15000, windowsHide: true }, e => e ? reject(e) : resolve()));
    await renameRetry(tmp, out);
    return true;
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    return false;
  }
}

export function createEditStream({ run = render } = {}) {
  // jobs：缓存目录 → 这一次出片；latest：工程文件 → 它现在这一版的缓存目录（同一个工程又改了，旧的那次没出完就不出了）
  const jobs = new Map(), latest = new Map(), abort = new AbortController();
  let tail = Promise.resolve();
  const cacheOf = file => path.join(path.dirname(file), '.cache', 'mobile-stream');
  // 这一版的键：工程文件的内容，加上用到的每个素材的大小和修改时间
  async function keyOf(file) {
    const text = await readFile(file, 'utf8'), p = fromOtio(JSON.parse(text));
    const media = await Promise.all(Object.keys(p.media).sort().map(async id => {
      try { const f = mediaFile(p, id), s = await stat(f); return [id, f, s.size, s.mtimeMs]; } catch { return [id, '']; }
    }));
    return { p, key: createHash('sha256').update(JSON.stringify(['bee-stream-v1', text, media])).digest('hex') };
  }
  async function view(job) {
    let segments = 0;
    try { segments = ((await readFile(path.join(job.dir, 'index.m3u8'), 'utf8')).match(/#EXTINF:/g) || []).length; } catch { /* 还没出第一段 */ }
    const mp4 = await exists(path.join(job.dir, 'preview.mp4'));
    const poster = await exists(path.join(job.dir, 'poster.jpg'));
    return { key: job.key, status: job.status, message: job.message, available: segments > 0, mp4, poster, segments, duration: job.duration, width: job.width, height: job.height };
  }
  // 出完了的留最近几份，别的删掉
  async function prune(root) {
    const all = await Promise.all((await readdir(root).catch(() => [])).filter(n => /^[a-f0-9]{64}$/.test(n)).map(async n => ({ n, at: (await stat(path.join(root, n)).catch(() => null))?.mtimeMs || 0 })));
    const using = new Set([...latest.values(), ...[...jobs.values()].filter(j => j.status === 'queued' || j.status === 'rendering').map(j => j.dir)]);
    for (const { n } of all.sort((a, b) => b.at - a.at).slice(KEEP)) if (!using.has(path.join(root, n))) await rm(path.join(root, n), { recursive: true, force: true });
  }
  // 这一版的预览：还没出就排上出；retry 是上次出错了再来一次。file 是工程文件
  async function status(file, { retry = false } = {}) {
    let p, key;
    // 工程正写到一半读不全：当还在排着，下回再问
    try { ({ p, key } = await keyOf(file)); } catch (e) {
      // 刚改过（十秒内）多半是正存到一半，当还在排着；放了一阵还读不了就是坏了
      const fresh = Date.now() - ((await stat(file).catch(() => null))?.mtimeMs || 0) < 10000;
      return fresh ? { status: 'queued', message: '工程正在存', available: false, segments: 0 } : { status: 'failed', why: 'doc', message: '工程读不懂' };
    }
    if (!totalFrames(p)) return { status: 'none', message: '工程是空的' };
    const dir = path.join(cacheOf(file), key), was = latest.get(file);
    latest.set(file, dir);
    // 这个工程又改了：上一版还没出完、也不是别的工程现在要的，就不出了
    const prev = was && was !== dir ? jobs.get(was) : null;
    if (prev && (prev.status === 'queued' || prev.status === 'rendering') && ![...latest.values()].includes(was)) prev.ctl.abort();
    const old = jobs.get(dir);
    // 出好的缓存被删了（留最近几份）就重出
    const gone = old?.status === 'complete' && !(await stat(path.join(dir, 'index.m3u8')).catch(() => null));
    const stale = old?.status === 'failed' && old.ctl.signal.aborted;
    if (old && !gone && !stale && !(retry && old.status === 'failed')) return view(old);
    const job = { key, dir, duration: totalFrames(p) / p.fps, ...previewSize(p), status: 'queued', message: '排着', ctl: new AbortController() };
    jobs.set(dir, job);
    try {
      const done = JSON.parse(await readFile(path.join(dir, 'complete.json'), 'utf8'));
      if (done.key === key && (await readFile(path.join(dir, 'index.m3u8'), 'utf8')).includes('#EXT-X-ENDLIST')) {
        await remuxMp4(dir);
        await makePoster(dir);
        job.status = 'complete'; job.message = '出好了';
        // 用上了就算新的，清缓存时排在前面
        const t = new Date(); await utimes(dir, t, t).catch(() => {});
        return view(job);
      }
    } catch { /* 没出过 */ }
    tail = tail.catch(() => {}).then(async () => {
      if (abort.signal.aborted || job.ctl.signal.aborted) { job.status = 'failed'; job.message = '有新的一版了'; return; }
      try {
        await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
        job.status = 'rendering'; job.message = '正在出';
        await run({ p, dir, signal: AbortSignal.any([abort.signal, job.ctl.signal]), progress: f => { job.message = `正在出 ${Math.round(f * 100)}%`; } });
        await remuxMp4(dir);
        await makePoster(dir);
        await writeFile(path.join(dir, 'complete.json'), JSON.stringify({ key }));
        job.status = 'complete'; job.message = '出好了';
        await prune(cacheOf(file));
      } catch (e) {
        job.status = 'failed'; job.message = job.ctl.signal.aborted ? '有新的一版了' : '没出来';
        if (!job.ctl.signal.aborted && !abort.signal.aborted) console.error('剪辑：手机预览没出来：', e.message);
        await rm(dir, { recursive: true, force: true });
      }
    });
    return view(job);
  }
  // 取出好的段、封装好的 preview.mp4 或首帧图 poster.jpg：file 是这个项目任一版本的工程文件（缓存在它旁边）
  async function serve(req, res, file, key, name) {
    if (!/^[a-f0-9]{64}$/.test(key) || !/^(index\.m3u8|part-\d{6}\.ts|preview\.mp4|poster\.jpg)$/.test(name)) { res.writeHead(404); return res.end(); }
    const f = path.join(cacheOf(file), key, name);
    let info;
    try { info = await stat(f); } catch { res.writeHead(404); return res.end(); }
    if (name === 'poster.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=31536000, immutable' });
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(f), res).catch(() => {});
      return;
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
  return { status, serve, close };
}
