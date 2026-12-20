// 剪辑拖进主轨时落在哪：剪映磁吸开着时看鼠标落在哪段的前半还是后半，插到它前面或后面。纯函数，界面拖的时候每一帧调。
// 按拖之前各段在时间轴上的位置看鼠标落在哪段上；落在被拖的那几段自己身上就是原地不动。再换算成拖着的几段拿走、剩下的挨紧以后的插入点（跟核心库 move、add 的算法对得上）。
import { mainTrack } from './model.mjs';

// 回插入点的帧（剩下各段挨紧以后某段的头或尾，交给 move / add 的 at）、插在第几段前面，和剩下各段挨紧以后的位置 { at, index, layout: [{ id, start, duration }] }
export function mainSlot(p, ids, frame) {
  const skip = new Set(ids), all = [...mainTrack(p).items].sort((a, b) => a.start - b.start);
  let x = 0;
  const layout = all.filter(c => !skip.has(c.id)).map(c => { const r = { id: c.id, start: x, duration: c.duration }; x += c.duration; return r; });
  const hit = all.find(c => frame < c.start + c.duration);
  // 前面还剩几段
  const before = c => all.filter(o => !skip.has(o.id) && o.start < c.start).length;
  const index = !hit ? layout.length : skip.has(hit.id) ? before(hit) : before(hit) + (frame < hit.start + hit.duration / 2 ? 0 : 1);
  return { at: index < layout.length ? layout[index].start : x, index, layout };
}
