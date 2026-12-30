// 成片从头到尾是哪几个镜头：回 [{ from, to }]（帧），从前到后；没画面的地方空着。手机预览的进度条照着分段上色。纯函数。
// 看得见的是哪条素材就算哪个镜头：主轨的都算，上面几层的盖住大半个画面才算（小图、贴片、HTML 动画、抠出来的人不算换镜头）；
// 同一条素材切开了但接着放的，看着还是一个镜头。
import { end, mainTrack } from './model.mjs';
import { geometry, videoClips } from './render.mjs';

const MOST = 0.5;

export function shots(p) {
  const main = new Set(mainTrack(p)?.items || []), area = p.width * p.height;
  const fills = c => { const g = geometry(p, c), side = (at, size, full) => Math.max(0, Math.min(full, at + size / 2) - Math.max(0, at - size / 2)); return side(g.cx, g.width, p.width) * side(g.cy, g.height, p.height) >= area * MOST; };
  const list = videoClips(p).filter(c => main.has(c) || (!p.media[c.media]?.graphic && !p.media[c.media]?.alpha && (c.props.opacity ?? 1) >= 0.5 && fills(c)));
  const cuts = [...new Set(list.flatMap(c => [c.start, end(c)]))].sort((a, b) => a - b), out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [from, to] = [cuts[i], cuts[i + 1]], c = list.findLast(x => x.start <= from && end(x) >= to), was = out.at(-1);
    if (!c) continue;
    const at = c.in + (c.freeze ? 0 : (from - c.start) * c.speed);
    if (was?.to === from && was.media === c.media && was.speed === c.speed && was.freeze === !!c.freeze && Math.abs(was.next - at) <= 1) was.to = to;
    else out.push({ from, to, media: c.media, speed: c.speed, freeze: !!c.freeze });
    out.at(-1).next = at + (c.freeze ? 0 : (to - from) * c.speed);
  }
  return out.map(({ from, to }) => ({ from, to }));
}
