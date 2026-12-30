// 手机预览分段：整条切成一小段一小段分别编码、存着，改了哪儿只重出那几段，再接起来（tools/export.mjs 的 chunks）。纯函数。
// 切口跟着内容走，不跟着时间走：前面插一段、剪短一段，后面的切口还落在原来那些画面上，存着的照用。
import { end, mainTrack } from './model.mjs';
import { totalFrames, videoClips } from './render.mjs';

const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
// 长镜头里每隔几秒（按素材自己的时间）也切一刀；两刀至少隔一秒
const EVERY_S = 4, LEAST_S = 1;

// 回 [{ from, to }]（帧），接满整条
export function chunks(p) {
  const total = totalFrames(p), every = Math.round(EVERY_S * p.fps), least = Math.round(LEAST_S * p.fps), at = new Map(), out = [];
  let last = 0;
  for (const c of mainTrack(p).items) {
    // 片段头上的刀：三段里挑一段，看片段自己（不看它排第几）
    if (c.start > 0) at.set(c.start, hash(`${c.id}`) % 3 === 0);
    if (c.freeze || c.kind !== 'video') continue;
    for (let m = Math.floor(c.in / every) * every + every; ; m += every) { const f = c.start + Math.ceil((m - c.in) / c.speed); if (f >= end(c)) break; if (f - c.start >= least && end(c) - f >= least) at.set(f, true); }
  }
  if (!mainTrack(p).items.length) for (let f = every; f < total; f += every) at.set(f, true);
  for (const f of [...at.keys()].sort((a, b) => a - b)) {
    if (f >= total || f - last < least || (!at.get(f) && f - last < every)) continue;
    out.push({ from: last, to: f }); last = f;
  }
  // 主轨后面还有别的（只剩上层画面、声音）：接着按时间切
  for (const e = mainTrack(p).items.length ? end(mainTrack(p).items.reduce((a, b) => (end(b) > end(a) ? b : a))) : total; e < total && total - last > 2 * every;) { const f = Math.max(last + every, last === 0 ? e : 0); if (total - f < least) break; out.push({ from: last, to: f }); last = f; }
  if (total > last) out.push({ from: last, to: total });
  return out;
}

// 这一段画面由什么定（时间都从这一段的开头算）：一样就能用存着的。fileKey(素材编号) 给那个文件的样子；words 是要画进去的字
export function chunkContent(p, { from: a, to: b }, fileKey, words = []) {
  const hits = c => c.start < b && end(c) > a, look = ({ transform = null, opacity = 1 }) => [transform, opacity];
  return [p.fps, p.width, p.height, b - a,
    videoClips(p).filter(hits).map(c => { const m = p.media[c.media]; return [fileKey(c.media), c.kind, m.duration, m.width, m.height, !!m.alpha, m.graphic ? m.requirements || 0 : 0, c.start - a, c.duration, c.in, c.speed, !!c.freeze, look(c.props)]; }),
    words.filter(hits).map(c => [p.tracks.findIndex(t => t.items.includes(c)), c.start - a, c.duration, c.name, c.props])];
}
