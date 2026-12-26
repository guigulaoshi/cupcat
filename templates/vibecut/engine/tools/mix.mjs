// 混成片的声音：时间轴走到哪一段才打开哪一段（提前 LEAD 秒），放完就关，边读边混。
// 同时开着几段只看同一刻叠了几层，跟一共有几段、有多长没关系。出 48k 双声道 f32le 的裸数据（不削顶，交给后面编码）。
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { readPipe } from './pipe.mjs';
import { children } from './plugins.mjs';

export const RATE = 48000;
const CH = 2, BYTES = 4 * CH, BLOCK = 9600, LEAD = 1, PREFETCH_LIMIT = 4;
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

// 一段声音怎么取：切出来、变速、调音量、淡入淡出。
// 单声道素材（素材表里记着 channels: 1）两边都放原样响（跟浏览器一样，不按 ffmpeg 默认减 3 dB），别的照 ffmpeg 的标准混成双声道；
// 声音晚于素材开头的，前面补静音（跟浏览器放的一样对齐画面）
export function soundArgs(a, media, file) {
  const chain = [`aresample=${RATE}:async=1:first_pts=0`, media?.channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo', ...atempo(a.speed), `volume=${num(a.volume)}`, `atrim=duration=${num(a.seconds)}`,
    ...(a.fadeIn > 0 ? [`afade=t=in:st=0:d=${num(a.fadeIn)}`] : []), ...(a.fadeOut > 0 ? [`afade=t=out:st=${num(a.seconds - a.fadeOut)}:d=${num(a.fadeOut)}`] : [])];
  return ['-v', 'error', '-nostdin', '-ss', num(a.from), '-t', num(a.seconds * a.speed + 0.05), '-i', file, '-map', '0:a:0', '-af', chain.join(','), '-f', 'f32le', '-ar', String(RATE), '-ac', String(CH), 'pipe:1'];
}

// 开着的一段：take(n) 取接下来 n 个采样点，不够的（素材比片段短）补静音
function openSound(a, media, file, { signal, stall }) {
  const child = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', soundArgs(a, media, file), { stdio: ['ignore', 'pipe', 'pipe'], signal });
  children.add(child);
  let err = '', failure, buf = Buffer.alloc(0), over = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { err += d; });
  child.on('error', error => { failure = error; });
  const closed = new Promise(resolve => child.once('close', code => { children.delete(child); resolve(code); }));
  const read = readPipe(child.stdout);
  const next = async () => {
    let timer;
    try { return await Promise.race([read(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('取声音失败：ffmpeg 卡住不动')), stall); })]); } finally { clearTimeout(timer); }
  };
  return {
    async take(n) {
      const want = n * BYTES, parts = [buf];
      let have = buf.length;
      while (have < want && !over) {
        const r = await next();
        if (r.done) {
          over = true;
          const code = await closed;
          if (failure) throw failure;
          if (code !== 0) throw new Error(`取声音失败：${err.trim().split('\n').slice(-3).join(' ') || '解码中断'}`);
        } else { parts.push(r.value); have += r.value.length; }
      }
      const all = parts.length > 1 ? Buffer.concat(parts) : buf, cut = Math.min(want, all.length - all.length % BYTES);
      buf = all.subarray(cut);
      // 拷一份，凑齐 4 字节对齐
      return new Float32Array(Uint8Array.from(all.subarray(0, cut)).buffer);
    },
    close() {
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      return closed;
    },
  };
}

// sounds 是 core/render.mjs 的 audioClips(p)；seconds 是整条多长；写进 out
export async function mixSounds(sounds, seconds, out, { media, file, signal, stall = 120000 }) {
  const total = Math.round(seconds * RATE), open = new Map(), sink = createWriteStream(out);
  const wait = sounds.map(a => ({ a, from: Math.round(a.start * RATE), to: Math.min(total, Math.round((a.start + a.seconds) * RATE)) })).filter(x => x.to > x.from).sort((x, y) => x.from - y.from);
  const start = ({ a }) => openSound(a, media(a.media), file(a.media), { signal, stall });
  const written = finished(sink, { cleanup: true });
  written.catch(() => {});
  let next = 0;
  try {
    for (let at = 0; at < total; at += BLOCK) {
      signal?.throwIfAborted();
      const n = Math.min(BLOCK, total - at), to = at + n, mix = new Float32Array(n * CH);
      while (next < wait.length && wait[next].from < to) open.set(wait[next++], null);
      for (const [x, reader] of open) {
        const a = Math.max(x.from, at), b = Math.min(x.to, to);
        if (b <= a) continue;
        const s = reader || start(x);
        if (!reader) open.set(x, s);
        const got = await s.take(b - a), off = (a - at) * CH;
        for (let i = 0; i < got.length; i++) mix[off + i] += got[i];
        if (x.to <= to) { await s.close(); open.delete(x); }
      }
      // 提前开少量后续片段。当前要混的重叠声音仍全部读到。
      while (next < wait.length && open.size < PREFETCH_LIMIT && wait[next].from < to + LEAD * RATE) {
        const x = wait[next++];
        open.set(x, start(x));
      }
      // 等写完再混下一块；once 自己会摘掉监听，写坏了（磁盘满）会抛出来
      if (!sink.write(Buffer.from(mix.buffer))) await Promise.race([once(sink, 'drain', { signal }), written]);
    }
    sink.end();
    await written;
  } finally {
    sink.destroy();
    await Promise.all([written.catch(() => {}), ...[...open.values()].filter(Boolean).map(s => s.close())]);
  }
}
