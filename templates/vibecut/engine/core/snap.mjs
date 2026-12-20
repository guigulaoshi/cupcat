// 剪辑的自动吸附：拖片段、拖片段的边、拖播放头时，离哪个点够近就贴上去。纯函数，界面拖拽时每一帧调一次。
// 吸附点：所有片段的头和尾、片段上的标记和节拍、时间轴上的标记、播放头、0。被拖着的那几段（连同同组的、联动跟着的）自己的点不算。
// 多近算够近由界面给（一般是屏幕上 8 像素折成的帧数）；吸附开关关着、或者按着 Cmd 拖，界面就不调这里。
import { beatsIn } from './model.mjs';

export function snapPoints(p, { playhead, skip = [] } = {}) {
  const out = new Set([0]), no = new Set(skip);
  // 跟着一起动的也不算：同组的，和联动开着时跟着被拖的主轨片段的
  for (const g of p.groups) if (g.items.some(id => no.has(id))) g.items.forEach(id => no.add(id));
  if (p.settings.link) for (const t of p.tracks) for (const c of t.items) if (c.link && no.has(c.link.to)) no.add(c.id);
  for (const t of p.tracks) for (const c of t.items) {
    if (no.has(c.id)) continue;
    out.add(c.start); out.add(c.start + c.duration);
    for (const m of c.markers) out.add(c.start + m.at);
    for (const k of beatsIn(c)) out.add(c.start + k);
  }
  for (const m of p.markers) out.add(m.at);
  if (Number.isInteger(playhead)) out.add(playhead);
  return [...out].sort((a, b) => a - b);
}

// edges 是被拖的东西的几条边（拖整段就是头和尾），哪条边离某个吸附点最近、又在 range 帧以内，就整体挪过去。
// 回 { delta: 要再挪多少帧, at: 贴上的那个点（没贴上是 null） }
export function snap(points, edges, range) {
  let best = null;
  for (const e of edges) for (const x of points) {
    const d = x - e;
    if (Math.abs(d) <= range && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: x };
  }
  return best || { delta: 0, at: null };
}
