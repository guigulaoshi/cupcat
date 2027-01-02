// 造一段说话：字是 150 Hz 带谐波的嗓音，换气是一小段气声（窄带噪声），底噪另给。测声音处理用，不用真人录音。
const RATE = 16000;
// 固定种子的白噪声，过一遍低通再减掉更低的：中心大约在 2 kHz 的气声
export function noise(n, { seed = 7, hiss = false } = {}) {
  let s = seed, a = 0, b = 0, c = 0;
  return Float32Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const w = s / 0x3fffffff - 1;
    if (hiss) { const d = w - c; c = w; const e = d - b; b = d; return e * 0.35; }   // 只剩高频
    a += 0.55 * (w - a); b += 0.15 * (a - b);
    return (a - b) * 1.6;
  });
}
const gain = db => 10 ** (db / 20);
const put = (out, part, at, db) => { const k = Math.round(at * RATE), e = 160; let sum = 0; for (const v of part) sum += v * v; const g = gain(db) / Math.sqrt(sum / part.length); for (let i = 0; i < part.length; i++) out[k + i] += part[i] * g * Math.min(1, i / e, (part.length - i) / e); };
export const tone = (seconds, hz = 150) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => { let v = 0; for (let k = 1; k <= 12; k++) v += Math.sin(2 * Math.PI * hz * k * i / RATE) / k; return v; });
// words：[{ from, to, text, db? }]（毫秒）；extra：[{ at, part, db }]；floor 是底噪多响（dB）
export function speak(seconds, words, { extra = [], floor = -75 } = {}) {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (const w of words) put(out, tone((w.to - w.from) / 1000), w.from / 1000, w.db ?? -20);
  for (const x of extra) put(out, x.part, x.at, x.db);
  put(out, noise(out.length, { seed: 99 }), 0, floor);
  return Int16Array.from(out, v => Math.max(-32768, Math.min(32767, Math.round(v * 32768))));
}
// 每 0.4 秒一个字，每字 0.25 秒；rest 里的第几个字后面多停 0.6 秒。回 { words, seconds, gaps: [停顿从哪开始（秒）] }
export function script(count, rest = []) {
  const words = [], gaps = [];
  let at = 300;
  for (let i = 0; i < count; i++) { words.push({ from: at, to: at + 250, text: String.fromCharCode(0x4e00 + i) }); at += 400; if (rest.includes(i)) { gaps.push((at - 150) / 1000); at += 600; } }
  return { words, gaps, seconds: (at + 300) / 1000 };
}
// 16 位单声道 wav
export function wav(samples, rate = RATE) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(v, 44 + i * 2));
  return b;
}
