// 听一段说话的声音（纯计算，不跑命令）：照逐字时间找换气、量这段录音什么情况、处理完查有没有断字。
// samples 是 16 kHz 单声道（-1～1 的 Float32Array 或 16 位整数的 Int16Array），words 是 [{ from, to, text }]（毫秒，tools/listen.mjs 听出来的）。
import { fft } from './beats.mjs';

export const RATE = 16000;
const HOP = 160, WIN = 320, N = 512, HZ = RATE / N;
const db = power => 10 * Math.log10(power + 1e-14);
const sorted = list => Float32Array.from(list).sort();
export const percentile = (list, q) => { const s = sorted(list); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : NaN; };
const median = list => percentile(list, 0.5);

// 每 10 毫秒一格：level 多响（dB）；flat 频谱有多平（气声平，嗓音不平）；low 300 Hz 以下占几成；high 重心在多高（Hz）
export function framesOf(samples) {
  const scale = samples instanceof Int16Array ? 1 / 32768 : 1, n = Math.max(0, Math.floor((samples.length - WIN) / HOP) + 1);
  const level = new Float32Array(n), flat = new Float32Array(n), low = new Float32Array(n), high = new Float32Array(n), re = new Float64Array(N), im = new Float64Array(N);
  const win = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1)));
  const a = Math.ceil(300 / HZ), b = Math.floor(7000 / HZ);
  for (let i = 0; i < n; i++) {
    let sum = 0; re.fill(0); im.fill(0);
    for (let j = 0; j < WIN; j++) { const v = samples[i * HOP + j] * scale; sum += v * v; re[j] = v * win[j]; }
    level[i] = db(sum / WIN);
    fft(re, im);
    let all = 0, under = 0, mean = 0, logs = 0, sum1 = 0;
    for (let k = 1; k <= N / 2; k++) { const p = re[k] * re[k] + im[k] * im[k] + 1e-14; all += p; sum1 += p * k * HZ; if (k < a) under += p; if (k >= a && k <= b) { mean += p; logs += Math.log(p); } }
    low[i] = under / all; high[i] = sum1 / all; flat[i] = Math.exp(logs / (b - a + 1)) / (mean / (b - a + 1));
  }
  return { level, flat, low, high };
}

// 去掉 160 Hz 以下（四阶高通）：风声、震动是慢慢晃的，不去掉会当成有调子
function trimLow(samples) {
  const out = Float32Array.from(samples), w = 2 * Math.PI * 160 / RATE, cos = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha, b = (1 + cos) / 2 / a0, a1 = -2 * cos / a0, a2 = (1 - alpha) / a0;
  for (let pass = 0; pass < 2; pass++) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < out.length; i++) { const x = out[i], y = b * (x - 2 * x1 + x2) - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; out[i] = y; }
  }
  return samples instanceof Int16Array ? out.map(v => v / 32768) : out;
}

// 有没有嗓音：40 毫秒一截看自相关，声带在振的接近 1，气声接近 0。from、to 是秒
export function pitched(samples, from, to) {
  const size = 640, out = [];
  for (let at = Math.round(from * RATE); at + size <= Math.min(samples.length, Math.round(to * RATE)); at += 320) {
    let mean = 0; for (let i = 0; i < size; i++) mean += samples[at + i]; mean /= size;
    let whole = 0; for (let i = 0; i < size; i++) whole += (samples[at + i] - mean) ** 2;
    let best = 0;
    for (let lag = 40; lag < 230; lag++) { let c = 0; for (let i = 0; i + lag < size; i++) c += (samples[at + i] - mean) * (samples[at + i + lag] - mean); if (c > best) best = c; }
    out.push(whole > 0 ? best / whole : 0);
  }
  return out.length ? median(out) : 0;
}

// 字和字之间的空当（秒）：开头到第一个字、每两个字之间、最后一个字到结尾
export function gapsOf(words, seconds) {
  const list = [...words].sort((a, b) => a.from - b.from), out = [];
  let at = 0;
  for (const w of list) { if (w.from / 1000 > at) out.push([at, w.from / 1000]); at = Math.max(at, w.to / 1000); }
  if (seconds > at) out.push([at, seconds]);
  return out;
}

// 说话多响、空当里的底多响（dB）。字里的格子取响的那一头，没听出字的拿整段凑
function levels(f, words) {
  const inside = [];
  for (const w of words) for (let i = Math.floor(w.from / 10); i < Math.min(f.level.length, Math.ceil(w.to / 10)); i++) inside.push(f.level[i]);
  return { voice: percentile(inside.length ? inside : f.level, inside.length ? 0.75 : 0.85), floor: percentile(f.level, 0.05) };
}

// 换气在哪：[{ from, to（秒）, peak（比说话低多少，负的 dB） }]。只在字和字之间找，要有声、频谱平、低频少、没有嗓音。
// 分不清的不算：跟说话差不多响的；重心太高的（多半是漏认的擦音）；贴着字、中间没有落下去的那一点（可能是字头的擦音、字尾的气）
const EDGE = 0.03, LEAST = 9, HEAD = 12, TAIL = 6, TOO_LOUD = -10, TOO_HIGH = 4200, JOIN = 4;
export function findBreaths(samples, words, f = framesOf(samples)) {
  if (!words.length) return [];
  const { voice, floor } = levels(f, words), line = Math.max(floor + 9, voice - 42), seconds = samples.length / RATE, out = [];
  for (const [a, b] of gapsOf(words, seconds)) {
    const from = Math.ceil((a + EDGE) * 100), to = Math.min(f.level.length, Math.floor((b - EDGE) * 100));
    let start = -1, last = -1;
    for (let i = from; i <= to; i++) {
      if (i < to && f.level[i] > line && f.flat[i] > 0.12 && f.low[i] < 0.6) { if (start < 0) start = i; last = i; continue; }
      if (start < 0 || (i < to && i - last < JOIN)) continue;
      let s = start, e = last + 1; start = -1;
      // 一直连到字上：只到最后一处落下去的地方为止，没有就给字留出一截
      if (e >= to && b < seconds) { const dip = lowest(f.level, Math.max(s, e - 20), e); e = dip >= 0 ? dip : e - HEAD; }
      if (s <= from && a > 0) { const dip = lowest(f.level, s, Math.min(e, s + 12)); s = dip >= 0 ? dip : s + TAIL; }
      if (e - s < LEAST) continue;
      const peak = Math.max(...f.level.subarray(s, e)) - voice;
      if (peak > TOO_LOUD || median(f.high.subarray(s, e)) > TOO_HIGH || pitched(samples, s / 100, e / 100) >= 0.55) continue;
      out.push({ from: s / 100, to: e / 100, peak: Math.round(peak * 10) / 10 });
    }
  }
  return out;
}
// 这一截里落得最低、两边都至少高出 6 dB 的那一格；没有回 -1
function lowest(level, from, to) {
  let at = -1;
  for (let i = from + 1; i < to - 1; i++) if (at < 0 || level[i] < level[at]) at = i;
  if (at < 0) return -1;
  return Math.max(...level.subarray(from, at)) - level[at] >= 6 && Math.max(...level.subarray(at + 1, to)) - level[at] >= 6 ? at : -1;
}

// 低频（100 Hz 以下）在空当里比说话低多少、一秒里起伏多大：每 0.1 秒一格
function rumble(samples, clear) {
  const size = 1600, n = 2048, out = [], re = new Float64Array(n), im = new Float64Array(n), scale = samples instanceof Int16Array ? 1 / 32768 : 1;
  for (let at = 0; at + size <= samples.length; at += size) {
    if (!clear(at / RATE, (at + size) / RATE)) continue;
    re.fill(0); im.fill(0);
    for (let i = 0; i < size; i++) re[i] = samples[at + i] * scale * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
    fft(re, im);
    let p = 0; for (let k = 3; k * RATE / n < 100; k++) p += re[k] * re[k] + im[k] * im[k];
    out.push(db(p * 2 / (n * size * 0.375)));
  }
  return out;
}

// 换气那几处比说话低多少（dB，负的）：处理前后拿同几处比
export function breathLevel(samples, words, breaths) {
  const f = framesOf(samples), { voice } = levels(f, words);
  return breaths.length ? median(breaths.map(x => 10 * Math.log10(f.level.subarray(Math.round(x.from * 100) + 2, Math.round(x.to * 100) - 2).reduce((n, v) => n + 10 ** (v / 10), 0) / Math.max(1, Math.round(x.to * 100) - Math.round(x.from * 100) - 4) + 1e-14) - voice)) : null;
}

// 量这段录音：说话多响、底噪比说话低多少、换气几处、低频多大、空当里有没有带调子的声音（音乐、别人在远处说话）、收声拖多长
export function measureVoice(samples, words) {
  const clean = trimLow(samples);
  const f = framesOf(samples), seconds = samples.length / RATE, { voice, floor } = levels(f, words), breaths = findBreaths(samples, words, f);
  const gaps = gapsOf(words, seconds).map(([a, b]) => [a + 0.08, b - 0.08]).filter(([a, b]) => b - a >= 0.1);
  const inGap = (a, b) => gaps.some(([x, y]) => a >= x && b <= y), inBreath = (a, b) => breaths.some(x => a < x.to + 0.03 && b > x.from - 0.03);
  const quiet = [], tonal = [];
  for (let i = 0; i < f.level.length; i++) { const a = i / 100, b = a + 0.02; if (inGap(a, b) && !inBreath(a, b)) quiet.push(f.level[i]); }
  for (const [a, b] of gaps) for (let t = a; t + 0.1 <= b; t += 0.1) { if (inBreath(t, t + 0.1)) continue; const part = clean.subarray(Math.round(t * RATE), Math.round((t + 0.1) * RATE)), l = db(part.reduce((n, v) => n + v * v, 0) / part.length); tonal.push(l > voice - 35 && pitched(clean, t, t + 0.1) > 0.6 ? l - voice : -99); }
  const noise = quiet.length >= 20 ? median(quiet) : floor, under = rumble(samples, inGap), spoken = words.reduce((n, w) => n + w.to - w.from, 0) / 1000;
  // 收声拖多长：停顿前最后一个响的地方起，掉到比说话低 32 dB 要多久，折成掉 60 dB 的秒数；底噪太高、换气挡着的停顿不算
  const tails = [];
  if (floor - voice < -38) for (const [a, b] of gapsOf(words, seconds)) {
    if (b - a < 0.4) continue;
    let i = Math.min(f.level.length - 1, Math.round(a * 100) + 20);
    while (i > a * 100 - 30 && i > 0 && f.level[i] < voice - 12) i--;
    let j = i; while (j < Math.min(f.level.length, b * 100) && f.level[j] > voice - 32) j++;
    if (j < b * 100 - 5 && !inBreath(i / 100, j / 100)) tails.push((j - i) / 100 * 3);
  }
  const tones = tonal.filter(x => x > -99);
  return {
    seconds, words: words.length, spoken: seconds ? spoken / seconds : 0, voice, noise: noise - voice, gap: quiet.length / 100,
    breaths: breaths.length, loud: breaths.filter(x => x.peak > -28).length, breath: breaths.length ? median(breaths.map(x => x.peak)) : null,
    rumble: under.length ? percentile(under, 0.75) - voice : null, swing: under.length > 4 ? percentile(under, 0.9) - percentile(under, 0.1) : 0,
    tonal: tonal.length ? tones.length / tonal.length : 0, tone: tones.length ? median(tones) : null, echo: tails.length >= 3 ? median(tails) : null,
  };
}

// 压一处换气的增益：n 个采样，中间压 down dB，两头各 18 毫秒余弦渐变
export function hush(n, rate, down) {
  const low = 10 ** (down / 20), edge = Math.min(Math.round(rate * 0.018), n >> 1);
  return Float32Array.from({ length: n }, (_, i) => { const k = Math.min(i, n - 1 - i); return k >= edge ? low : 1 + (low - 1) * (0.5 - 0.5 * Math.cos(Math.PI * k / edge)); });
}

// 比处理前多断了几处：说话的地方（比说话低不到 30 dB）忽然掉进死静（一下子低了 50 dB 以上）、又很快接上。before、after 是同一段的两份，一样长
export function chops(before, after, words) {
  const a = framesOf(before), b = framesOf(after), va = levels(a, words).voice, vb = levels(b, words).voice, n = Math.min(a.level.length, b.level.length), out = [];
  for (const w of words) for (let i = Math.floor(w.from / 10), end = Math.min(n, Math.ceil(w.to / 10)), from = -1; i <= end; i++) {
    const cut = i < end && a.level[i] - va > -30 && b.level[i] - vb < -55;
    if (cut) { if (from < 0) from = i; continue; }
    if (from >= 0 && i - from >= 3) out.push({ at: from / 100, text: w.text });
    from = -1;
  }
  return out;
}
