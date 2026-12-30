// 字幕和声音对时间（纯函数）：字幕的字不动，照识别出来的逐字时间和声音的起落，算出每条该从哪儿到哪儿。
// words：[{ from, to, text }]（毫秒）；captions：[{ id, text }]，按先后；sounds：有声音的几截 [[起, 止], …]（毫秒，voiced 给）。
export const HOP = 10;
const letters = s => [...String(s ?? '').toLowerCase()].filter(ch => /[\p{L}\p{N}]/u.test(ch));

// 16 位单声道的采样 → 每 HOP 毫秒的响度（分贝）
export function levelsOf(samples, rate) {
  const n = Math.round(rate * HOP / 1000), out = new Float32Array(Math.floor(samples.length / n));
  for (let i = 0; i < out.length; i++) { let sum = 0; for (let j = i * n; j < (i + 1) * n; j++) sum += samples[j] * samples[j]; out[i] = 10 * Math.log10(sum / n / 32768 ** 2 + 1e-10); }
  return out;
}
// 说话的起落：连着安静 80 毫秒以上才算停。回 [[起, 止], …]（毫秒），是有声音的几截
export function voiced(levels) {
  if (!levels?.length) return [];
  const sorted = Float32Array.from(levels).sort(), loud = sorted[Math.floor(sorted.length * 0.9)], floor = sorted[Math.floor(sorted.length * 0.05)];
  // 比说话的声音低 30 分贝、又比底噪高一点的才算静
  const line = Math.max(loud - 30, Math.min(floor + 8, loud - 18)), out = [];
  let from = -1, quiet = 0;
  for (let i = 0; i <= levels.length; i++) {
    if (i < levels.length && levels[i] > line) { if (from < 0) from = i; quiet = 0; continue; }
    if (from >= 0 && (++quiet >= 8 || i === levels.length)) { out.push([from * HOP, (i - quiet + 1) * HOP]); from = -1; quiet = 0; }
  }
  return out.filter(([a, b]) => b - a >= 40);
}

// 两串字对上：回 a 的第几个字 ↔ b 的第几个字（只有一样的才算）
function matchLetters(a, b) {
  const n = a.length, m = b.length, w = m + 1, score = new Int32Array((n + 1) * w), step = new Uint8Array((n + 1) * w);
  for (let i = 1; i <= n; i++) { score[i * w] = -i; step[i * w] = 1; }
  for (let j = 1; j <= m; j++) { score[j] = -j; step[j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const same = score[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 3 : -1), up = score[(i - 1) * w + j] - 1, left = score[i * w + j - 1] - 1, best = Math.max(same, up, left);
    score[i * w + j] = best; step[i * w + j] = best === same ? 0 : best === up ? 1 : 2;
  }
  const out = new Int32Array(n).fill(-1);
  for (let i = n, j = m; i > 0 || j > 0;) { const s = step[i * w + j]; if (s === 0) { if (a[i - 1] === b[j - 1]) out[i - 1] = j - 1; i--; j--; } else if (s === 1) i--; else j--; }
  return out;
}

// 每条字幕在声音里从哪儿说到哪儿：[{ id, from, to, sure }]（毫秒）。对不上的 from 是 null（声音里没有这句，或字差太多）。sure 是对上的字占几成
export function alignCaptions(captions, words, sounds = []) {
  const heard = words.flatMap(w => { const list = letters(w.text), step = (w.to - w.from) / (list.length || 1); return list.map((ch, i) => ({ ch, from: w.from + i * step, to: w.from + (i + 1) * step })); });
  const lists = captions.map(c => letters(c.text)), map = matchLetters(lists.flat(), heard.map(h => h.ch)), out = [];
  let at = 0;
  for (const [n, c] of captions.entries()) {
    const list = lists[n], hits = list.map((_, i) => map[at + i]); at += list.length;
    const got = hits.filter(h => h >= 0), sure = list.length ? got.length / list.length : 0;
    if (!got.length || sure < 0.4) { out.push({ id: c.id, from: null, to: null, sure }); continue; }
    // 头尾几个字没认对的，按这一句说话的快慢往外推
    const first = hits.findIndex(h => h >= 0), last = hits.findLastIndex(h => h >= 0), pace = Math.min(300, Math.max(120, (heard[hits[last]].to - heard[hits[first]].from) / (last - first + 1)));
    let from = heard[hits[first]].from - first * pace, to = heard[hits[last]].to + (list.length - 1 - last) * pace;
    out.push({ id: c.id, from: Math.max(0, from), to, sure });
  }
  snapAll(out, sounds);
  // 后一条开口了前一条就到头
  for (let i = 0; i + 1 < out.length; i++) { const next = out.slice(i + 1).find(x => x.from != null); if (out[i].from != null && next && out[i].to > next.from && next.from > out[i].from) out[i].to = next.from; }
  return out;
}
// 附近正好有开口、收声的地方就用它：逐字时间差个零点一两秒，停顿两边的起落是准的。一个开口的地方只归离它最近的那条，别的用自己的逐字时间；先后不能颠倒。直接改 list
const REACH = 250;
export function snapAll(list, sounds) {
  const mine = list.filter(x => x.from != null), near = (t, all) => all.filter(x => Math.abs(x - t) <= REACH).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0], said = mine.map(x => [x.from, x.to]);
  for (const [k, side] of [[0, 'from'], [1, 'to']]) {
    const all = sounds.map(s => s[k]), want = said.map(w => near(w[k], all)), owner = new Map();
    want.forEach((t, i) => { if (t != null && !(owner.has(t) && Math.abs(said[owner.get(t)][k] - t) <= Math.abs(said[i][k] - t))) owner.set(t, i); });
    mine.forEach((x, i) => { if (owner.get(want[i]) === i) x[side] = want[i]; });
  }
  // 挪完倒了个儿的退回逐字时间
  mine.forEach((x, i) => { if (x.to <= x.from) [x.from, x.to] = said[i]; });
  for (let again = true; again;) { again = false; for (let i = 1; i < mine.length; i++) if (mine[i].from <= mine[i - 1].from && said[i][0] > said[i - 1][0]) for (const n of [i - 1, i]) if (mine[n].from !== said[n][0]) { mine[n].from = said[n][0]; again = true; } }
  return list;
}

// 几条字幕的起止（毫秒）落到帧上：至少一帧、不重叠；跟下一条离得近的（JOIN_S 秒内）一直留到下一条，免得一闪一闪；后面空着的多留一点再收
const JOIN_S = 0.35, TAIL_S = 0.1;
export function toFrames(list, fps, total = Infinity) {
  const f = ms => Math.round(ms / 1000 * fps), out = [];
  for (const [i, x] of list.entries()) {
    const start = Math.max(f(x.from), out.at(-1)?.start + 1 || 0), next = list[i + 1] ? Math.max(start + 1, f(list[i + 1].from)) : total;
    const end = next - f(x.to) <= JOIN_S * fps && next !== total ? next : Math.min(next, f(x.to + TAIL_S * 1000));
    if (start < total) out.push({ ...x, start, end: Math.max(start + 1, Math.min(end, total)) });
  }
  return out;
}
