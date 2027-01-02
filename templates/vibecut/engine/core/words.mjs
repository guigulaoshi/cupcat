// 两次听写对一对（纯函数）：同一段声音处理前后各听一遍，看字少了没有、变了没有。
// words：[{ from, to, text }]（毫秒）；一条算一个字（英文一个词）。长度不变、时间对得上，所以只在前后 REACH 毫秒里找同一个字，长录音也快。
const REACH = 1500;
const units = words => words.map(w => ({ ch: String(w.text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), at: w.from })).filter(w => w.ch);

// 回 { total（原来几个字）, gone（没了的）, changed（变了的）, added（多出来的） }，后三样是 [{ at（秒）, text, to? }]
export function compareWords(before, after) {
  const a = units(before), b = units(after), rows = [], none = { lo: 0, hi: 0, best: new Int32Array(1) };
  // 最多能对上几个字：每个字只跟时间相近的比，一行只存那一小段
  const at = (row, j) => row.best[Math.max(0, Math.min(j, row.hi) - row.lo)];
  let prev = none, lo = 0, hi = 0;
  for (const x of a) {
    while (lo < b.length && b[lo].at < x.at - REACH) lo++;
    hi = Math.max(hi, lo);
    while (hi < b.length && b[hi].at <= x.at + REACH) hi++;
    const best = new Int32Array(hi - lo + 1);
    best[0] = at(prev, lo);
    for (let j = lo + 1; j <= hi; j++) best[j - lo] = Math.max(best[j - lo - 1], at(prev, j), b[j - 1].ch === x.ch ? at(prev, j - 1) + 1 : 0);
    rows.push(prev = { lo, hi, best });
  }
  const pairs = [];
  for (let i = a.length - 1, j = prev.hi; i >= 0;) {
    const row = rows[i];
    j = Math.min(j, row.hi);
    const now = at(row, j);
    if (now === at(rows[i - 1] || none, j)) i--;
    else if (j > row.lo + 1 && now === at(row, j - 1)) j--;
    else pairs.unshift([i--, --j]);
  }
  // 两处对上的字中间剩下的：两边都有的是变了，只有原来有的是没了，只有后来有的是多出来
  const gone = [], changed = [], added = [], sec = w => Math.round(w.at / 10) / 100;
  let i = 0, j = 0;
  for (const [x, y] of [...pairs, [a.length, b.length]]) {
    const now = b.slice(j, y);
    for (const w of a.slice(i, x)) {
      while (now.length && now[0].at < w.at - REACH) { const n = now.shift(); added.push({ at: sec(n), text: n.ch }); }
      if (now.length && now[0].at <= w.at + REACH) changed.push({ at: sec(w), text: w.ch, to: now.shift().ch }); else gone.push({ at: sec(w), text: w.ch });
    }
    for (const n of now) added.push({ at: sec(n), text: n.ch });
    i = x + 1; j = y + 1;
  }
  return { total: a.length, gone, changed, added };
}

// 识别本来就拿不准的地方（秒）：同一份原声稍微变一点再听，听出来不一样的那些
export const shakyAt = (words, again) => again.flatMap(w => { const c = compareWords(words, w); return [...c.gone, ...c.changed, ...c.added].map(x => x.at); });
// 处理前后真正不一样的：去掉本来就拿不准的地方（前后 0.6 秒），去掉了几处记在 unsure
export function damage(before, after, shaky = []) {
  const c = compareWords(before, after), real = list => list.filter(x => !shaky.some(t => Math.abs(t - x.at) <= 0.6));
  const gone = real(c.gone), changed = real(c.changed);
  return { total: c.total, gone, changed, unsure: c.gone.length + c.changed.length - gone.length - changed.length };
}
