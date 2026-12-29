// 涨粉曲线的后台：用自己存的粉丝历史算，不用各平台后台给的近期数（周期各不一样）
const DAY = 864e5, WIN = 10, SLACK = 5;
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

export const handle = (_req, { shared }) => ({ platforms: growth(shared.followers()) });
