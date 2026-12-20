// 剪辑的波形：一个素材一串峰值（服务的 /vibecut/wave 用 ffmpeg 算，每 1/RATE 秒一个字节），时间轴上的音频片段和重选时段窗口照着画。
// 时间轴上的波形跟着片段的音量和淡入淡出变高变低（跟剪映一样），从片段底边往上画。
import { sourceSeconds, fades, gainAt } from '../core/render.mjs';
import { localPath } from './preview.js';

// 一秒几个峰值（跟 serve.mjs 的 WAVE_RATE 一样）
const RATE = 100;
const loaded = new Map();

// 素材波形的地址；没有声音或者不在本机的回 null
export function wave(m) {
  const file = m?.audio ? localPath(m) : null;
  return file ? `/vibecut/wave?path=${encodeURIComponent(file)}` : null;
}

// 拿峰值：载好了回 Uint8Array，载不出来回 null，还在载回 undefined（载好了调 ready）
export function peaksOf(url, ready) {
  let got = loaded.get(url);
  if (!got) {
    got = { peaks: undefined, waiting: new Set() };
    loaded.set(url, got);
    fetch(url).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null).then(buf => {
      got.peaks = buf ? new Uint8Array(buf) : null;
      // 没载出来的过一会儿可以再试
      if (!buf) setTimeout(() => { if (loaded.get(url) === got) loaded.delete(url); }, 5000);
      const waiting = [...got.waiting];
      got.waiting.clear();
      for (const f of waiting) f();
    });
  }
  if (got.peaks === undefined && ready) got.waiting.add(ready);
  return got.peaks;
}

// 素材第 a 秒到第 b 秒里最响的（0 到 1）
function loudest(peaks, a, b) {
  const i = Math.max(0, Math.floor(a * RATE)), j = Math.min(peaks.length, Math.max(i + 1, Math.ceil(b * RATE)));
  let top = 0;
  for (let k = i; k < j; k++) if (peaks[k] > top) top = peaks[k];
  return top / 255;
}
// 波形条的高（0 到 1）：开方，小声的也看得出起伏
const bar = v => Math.sqrt(Math.min(1, v));

// 时间轴片段上的波形：canvas 只画 [from, to]（片段里的像素）这一段，height 是画的高，ppf 一帧几像素
export function paintWave(canvas, p, c, peaks, { height, ppf, from, to }) {
  const a = Math.max(0, Math.floor(from)), b = Math.min(Math.ceil(c.duration * ppf), Math.ceil(to));
  const sound = { volume: c.props.volume ?? 1, seconds: c.duration / p.fps, ...fades(p, c) };
  const key = [a, b, height, ppf, c.in, c.speed, c.duration, sound.volume, sound.fadeIn, sound.fadeOut, peaks.length].join(' ');
  if (canvas.dataset.range === key) return;
  canvas.dataset.range = key;
  const dpr = window.devicePixelRatio || 1, w = Math.max(0, b - a);
  canvas.style.left = `${a}px`; canvas.style.width = `${w}px`; canvas.style.height = `${height}px`;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(height * dpr);
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.fillStyle = getComputedStyle(canvas).color;
  for (let x = a; x < b; x++) {
    const f0 = c.start + x / ppf, f1 = c.start + (x + 1) / ppf;
    const s0 = sourceSeconds(p, c, f0), s1 = sourceSeconds(p, c, f1);
    const v = bar(loudest(peaks, Math.min(s0, s1), Math.max(s0, s1)) * gainAt(sound, (x + .5) / ppf / p.fps));
    const hh = Math.max(v > 0 ? 1 : 0, v * height);
    g.fillRect(x - a, height - hh, 1, hh);
  }
}

// 整条素材的波形（重选时段窗口、素材格）：seconds 秒画满 canvas，上下对称
export function paintWhole(canvas, peaks, seconds = peaks.length / RATE) {
  const g = canvas.getContext('2d'), w = canvas.width, hh = canvas.height;
  g.clearRect(0, 0, w, hh);
  g.fillStyle = getComputedStyle(canvas).color;
  for (let x = 0; x < w; x++) {
    const v = bar(loudest(peaks, x / w * seconds, (x + 1) / w * seconds)), bh = Math.max(1, v * (hh - 4));
    g.fillRect(x, (hh - bh) / 2, 1, bh);
  }
}
