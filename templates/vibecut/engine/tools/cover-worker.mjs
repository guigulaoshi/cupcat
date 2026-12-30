// 挡一段画面（在单独的线程里跑，不卡住剪辑服务）：ffmpeg 解出裸画面，一帧帧挡好，再交给 ffmpeg 编码。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import { coverFrame } from '../core/pixels.mjs';

const { ffmpeg, decode, encode, width: W, height: H, alpha, covers, stickers } = workerData, live = new Set();
let stopped = false;
const start = (args, stdio) => {
  if (stopped) throw new Error('停了');
  const child = spawn(ffmpeg, args, { stdio, windowsHide: true });
  child.err = ''; live.add(child); if (child.pid) parentPort.postMessage({ pid: child.pid });
  child.stderr.setEncoding('utf8').on('data', d => { child.err = (child.err + d).slice(-2000); });
  child.done = new Promise((yes, no) => { child.once('error', no); child.once('close', code => { live.delete(child); code === 0 ? yes() : no(new Error(child.err.trim().split('\n').slice(-2).join(' ') || `退出码 ${code}`)); }); });
  child.done.catch(() => {});
  return child;
};
parentPort.on('message', () => { stopped = true; for (const c of live) c.kill('SIGKILL'); });
try {
  const pics = new Map();
  for (const s of stickers) {
    const c = start(['-v', 'error', '-nostdin', '-i', s.file, '-frames:v', '1', '-vf', `scale=${s.width}:${s.height}:flags=area,format=rgba`, '-f', 'rawvideo', 'pipe:1'], ['ignore', 'pipe', 'pipe']), parts = [];
    for await (const d of c.stdout) parts.push(d);
    await c.done;
    pics.set(s.media, { width: s.width, height: s.height, data: Buffer.concat(parts) });
  }
  const input = start(decode, ['ignore', 'pipe', 'pipe']), output = start(encode, ['pipe', 'ignore', 'pipe']), size = W * H * (alpha ? 5 : 3) / 2;
  output.stdin.on('error', () => {});
  let frame = Buffer.allocUnsafe(size), have = 0, n = 0;
  for await (const chunk of input.stdout) for (let at = 0; at < chunk.length;) {
    const take = Math.min(size - have, chunk.length - at);
    chunk.copy(frame, have, at, at + take); have += take; at += take;
    if (have < size) continue;
    if (n < covers.length) coverFrame(frame, W, H, covers[n], pics, alpha);
    n++; have = 0;
    if (!output.stdin.write(frame)) await Promise.race([once(output.stdin, 'drain'), output.done]);
    frame = Buffer.allocUnsafe(size);
    if (n % 10 === 0) parentPort.postMessage({ n });
  }
  await input.done;
  output.stdin.end();
  await output.done;
  if (n !== covers.length) throw new Error(`应该有 ${covers.length} 帧，只解出 ${n} 帧`);
  parentPort.postMessage({ done: true });
} catch (e) { for (const c of live) c.kill('SIGKILL'); parentPort.postMessage({ error: stopped ? '停了' : e.message }); }
parentPort.close();
