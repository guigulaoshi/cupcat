// 音乐踩点：找出一段声音的节拍（第几秒），不用装别的库。做法跟 librosa 的 beat_track 一样（Ellis 2007 的动态规划）：
// 先边解码边算每一小段比上一小段新冒出来多少声音（频谱通量），再从它的自相关里挑最像的速度，最后用动态规划排出一串间隔接近这个速度、又落在声音冒头处的拍子。
// 同一个文件每次算出来一样。
import { spawn } from 'node:child_process';

const SR = 22050, N = 1024, HOP = 512, FPS = SR / HOP;
// 速度先验：120 BPM 附近最可能，标准差一个八度；只在 40 到 240 BPM 里找
const START_BPM = 120, STD_OCT = 1, MIN_BPM = 40, MAX_BPM = 240, TIGHTNESS = 100;

// 原地基 2 FFT（re、im 长度 N）
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// 声音冒头的强度：每 HOP 个采样一个数。samples 一块一块地喂（Float32Array），最后 finish() 回 Float32Array
export function onsetMeter() {
  const win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const buf = new Float32Array(N), re = new Float64Array(N), im = new Float64Array(N), bins = N / 2 + 1;
  // 前面垫半个窗口的静音（窗口以每个时刻为中心，开头就响的那一拍也算冒头）；第一小段之前当它是静的
  let fill = N / 2, prev = new Float64Array(bins);
  const out = [];
  function frame() {
    for (let i = 0; i < N; i++) { re[i] = buf[i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float64Array(bins);
    for (let k = 0; k < bins; k++) mag[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]));
    let flux = 0;
    for (let k = 0; k < bins; k++) { const d = mag[k] - prev[k]; if (d > 0) flux += d; }
    out.push(flux / bins);
    prev = mag;
  }
  return {
    push(samples) {
      for (let i = 0; i < samples.length; i++) {
        buf[fill++] = samples[i];
        if (fill === N) { frame(); buf.copyWithin(0, HOP); fill = N - HOP; }
      }
    },
    finish() { return Float32Array.from(out); },
  };
}

// 第 i 个强度值对应的秒数（窗口正中）
const timeOf = i => i * HOP / SR;

// 最像的速度（每拍几个强度值）：自相关乘速度先验，挑最大的
export function period(env) {
  const lo = Math.max(1, Math.floor(FPS * 60 / MAX_BPM)), hi = Math.ceil(FPS * 60 / MIN_BPM);
  let best = 0, at = Math.round(FPS * 60 / START_BPM);
  for (let lag = lo; lag <= hi && lag < env.length; lag++) {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag];
    const bpm = FPS * 60 / lag, prior = Math.exp(-0.5 * (Math.log2(bpm / START_BPM) / STD_OCT) ** 2);
    if (s * prior > best) { best = s * prior; at = lag; }
  }
  return at;
}

// 一串强度值 → { beats: 节拍在第几个值上, strength: 每拍多响 }
export function track(env) {
  if (env.length < 8) return { beats: [], strength: [] };
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const sd = Math.sqrt(env.reduce((a, b) => a + (b - mean) ** 2, 0) / env.length) || 1;
  const P = period(env), w = Math.round(P);
  // 强度先按拍长平滑一下
  const local = new Float64Array(env.length);
  for (let i = 0; i < env.length; i++) {
    let s = 0;
    for (let k = -w; k <= w; k++) { const j = i + k; if (j >= 0 && j < env.length) s += (env[j] / sd) * Math.exp(-0.5 * (32 * k / P) ** 2); }
    local[i] = s;
  }
  const score = new Float64Array(env.length), back = new Int32Array(env.length).fill(-1);
  for (let i = 0; i < env.length; i++) {
    let best = -Infinity, from = -1;
    for (let j = i - Math.round(2 * P); j <= i - Math.round(P / 2); j++) {
      if (j < 0) continue;
      const s = score[j] - TIGHTNESS * Math.log((i - j) / P) ** 2;
      if (s > best) { best = s; from = j; }
    }
    score[i] = local[i] + (from >= 0 ? Math.max(0, best) : 0);
    back[i] = from >= 0 && best > 0 ? from : -1;
  }
  // 最后一拍：得分的局部最大里，最后一个超过它们中位数一半的
  const peaks = [];
  for (let i = 1; i < score.length - 1; i++) if (score[i] >= score[i - 1] && score[i] > score[i + 1]) peaks.push(i);
  if (!peaks.length) return { beats: [], strength: [] };
  const sorted = peaks.map(i => score[i]).sort((a, b) => a - b), median = sorted[sorted.length >> 1];
  let last = peaks[peaks.length - 1];
  for (let k = peaks.length - 1; k >= 0; k--) if (score[peaks[k]] >= median / 2) { last = peaks[k]; break; }
  const beats = [];
  for (let i = last; i >= 0; i = back[i]) beats.unshift(i);
  // 开头、结尾没什么声音的拍子去掉
  const rms = Math.sqrt(beats.reduce((a, i) => a + local[i] ** 2, 0) / beats.length), weak = i => local[i] < rms / 2;
  while (beats.length && weak(beats[0])) beats.shift();
  while (beats.length && weak(beats[beats.length - 1])) beats.pop();
  return { beats, strength: beats.map(i => env[i] / sd) };
}

// 一个文件的节拍：{ bpm, beats: [秒…], strength: [每拍多响…] }
export function beatsOf(file) {
  return new Promise((resolve, reject) => {
    // 从素材第 0 秒算起（声音晚开头的前面补静音）
    const meter = onsetMeter(), ff = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', ['-v', 'error', '-i', file, '-vn', '-af', `aresample=${SR}:async=1:first_pts=0`, '-ac', '1', '-f', 'f32le', '-']);
    let rest = Buffer.alloc(0), err = '';
    ff.stdout.on('data', chunk => {
      const all = rest.length ? Buffer.concat([rest, chunk]) : chunk, whole = all.length - (all.length % 4);
      const samples = new Float32Array(whole / 4);
      new Uint8Array(samples.buffer).set(all.subarray(0, whole));
      meter.push(samples);
      rest = Buffer.from(all.subarray(whole));
    });
    ff.stderr.setEncoding('utf8');
    ff.stderr.on('data', d => { err += d; });
    ff.on('error', reject);
    ff.on('close', code => {
      if (code !== 0) return reject(new Error(`读不出声音：${err.trim().split('\n').pop() || file}`));
      const env = meter.finish(), found = track(env), beats = found.beats.map(timeOf);
      const bpm = beats.length > 1 ? Math.round(600 * (beats.length - 1) / (beats.at(-1) - beats[0])) / 10 : 0;
      resolve({ bpm, beats: beats.map(b => Math.round(b * 1000) / 1000), strength: found.strength.map(x => Math.round(x * 1000) / 1000) });
    });
  });
}
