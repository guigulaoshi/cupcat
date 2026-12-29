// 涨粉曲线和转粉率（「数据」页的两张可选卡片，打开了才来要）：都用自己存的粉丝、播放历史算，不用各平台后台给的近期数（周期各不一样）。
const DAY = 864e5, WIN = 10, SLACK = 5, SPAN = 30, LEAST_DAYS = 7;
const LEAST_FANS = 5, LEAST_PLAYS = 500;   // 涨得太少、播放太少，算出来的比例没有意义
export const dayOf = at => Math.floor((at - new Date(at).getTimezoneOffset() * 6e4) / DAY);   // 本地日期的第几天，和页面上的时序图一样

// 涨粉：fans 是 { 平台: [{ from, to, value }] }（一段时间里数没变算一条，从早到晚）。
// 每个有读数的日子一个点：跟 10 天前比，平均每天净增多少；10 天前那天没读，就用再往前 5 天以内最近的一次；还没有就不出点
export function growth(fans) {
  const out = {};
  for (const [p, rows] of Object.entries(fans)) {
    // on：那天的数（数没变的一段，中间几天也是这个数，能拿来比）；read：真读过的日子，只在这些天出点
    const on = new Map(), read = new Set();
    for (const r of rows) { for (let d = dayOf(r.from); d <= dayOf(r.to); d++) on.set(d, r.value); read.add(dayOf(r.from)).add(dayOf(r.to)); }
    const points = [];
    for (const [d, value] of [...on].filter(([d]) => read.has(d)).sort((a, b) => a[0] - b[0])) {
      for (let k = WIN; k <= WIN + SLACK; k++) if (on.has(d - k)) { points.push({ d, net: value - on.get(d - k), days: k }); break; }
    }
    if (points.length) out[p] = points;
  }
  return out;
}

const lastBefore = (rows, t) => rows.findLast(r => r.from <= t);
// 从 end 往前约 30 天：那时没有读数就用最近 5 天内的一次，再没有用之后最早的一次（至少隔 7 天）
function startOf(rows, end) {
  const want = end - SPAN * DAY, r = lastBefore(rows, want);
  if (r && want - Math.min(r.to, want) <= SLACK * DAY) return { at: Math.min(r.to, want), value: r.value };
  const next = rows.find(x => x.from > want);
  return next && end - next.from >= LEAST_DAYS * DAY ? { at: next.from, value: next.value } : null;
}
// 这段时间新增的播放：每条视频结束时减开始时；开始以后才发的从 0 算；早就发了、却是后来才第一次读到的，从第一次读到的数算起
// 播放是这段开始很久以后才开始记的（那时已经有视频了）：前面的播放漏了，算出来虚好，回 null
function plays(videos, from, to) {
  if (videos.some(v => v.at < from) && !videos.some(v => v.rows[0].from <= from + SLACK * DAY)) return null;
  let n = 0;
  for (const { at, rows } of videos) {
    const end = lastBefore(rows, to);
    if (!end) continue;
    const start = lastBefore(rows, from)?.value ?? (at >= from ? 0 : rows[0].value);
    n += Math.max(0, end.value - start);
  }
  return n;
}
// 转粉率：{ 平台: { now, before } }，每段 { days, fans, plays, per }；per 是每涨 1 个粉丝约多少次播放，数据不够是 null。只跟这个平台自己的上一段比
export function conversion(fans, views) {
  const out = {};
  for (const [p, rows] of Object.entries(fans)) {
    if (!rows.length) continue;
    const part = end => {
      const start = end && startOf(rows, end.at);
      if (!start) return null;
      const got = { from: start, days: Math.round((end.at - start.at) / DAY), fans: end.value - start.value, plays: plays(views[p] || [], start.at, end.at) };
      return { ...got, per: got.fans >= LEAST_FANS && got.plays != null && got.plays >= LEAST_PLAYS ? got.plays / got.fans : null };
    };
    const last = rows.at(-1), now = part({ at: last.to, value: last.value }), before = part(now?.from);
    const clean = x => x && { days: x.days, fans: x.fans, plays: x.plays, per: x.per };
    out[p] = { now: clean(now), before: clean(before) };
  }
  return out;
}
