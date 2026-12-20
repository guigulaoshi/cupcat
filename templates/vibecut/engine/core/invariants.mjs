// 剪辑工程任何时候都得成立的几条（不变量），每做一步操作都能拿来查。回一串问题，空的就是都成立。
// 格式检查（schema.mjs）之外再查：同一条轨上片段不重叠；磁吸开着时主轨从 0 开始、段段相贴、没有空隙；没有负的时间；联动开着时，联动的片段跟着它的主轨片段；
// 轨道按类型分组排（文字、贴纸、特效、视频轨、主轨、音频）。锁定的轨道不跟着动，不查它的磁吸和联动。
// 存成 OTIO 再读回来必须一字不差（这一条由 roundTrip 单独查）。
import { validate } from './schema.mjs';
import { end, findItem, rankOf } from './model.mjs';
import { toOtio, fromOtio } from './otio.mjs';

export function check(p) {
  const out = validate(p);
  if (out.length) return out;
  for (let i = 1; i < p.tracks.length; i++) if (rankOf(p.tracks[i]) < rankOf(p.tracks[i - 1])) out.push(`轨道 ${p.tracks[i].id} 排错了组`);
  for (const t of p.tracks) {
    const items = [...t.items].sort((a, b) => a.start - b.start);
    for (let i = 1; i < items.length; i++) if (items[i].start < end(items[i - 1])) out.push(`轨道 ${t.id} 上 ${items[i - 1].id} 和 ${items[i].id} 重叠`);
    if (t.role === 'main' && p.settings.magnet && !t.locked) {
      let at = 0;
      for (const c of items) { if (c.start !== at) { out.push(`磁吸开着，主轨在 ${at} 帧处有空隙（${c.id} 从 ${c.start} 开始）`); break; } at = end(c); }
    }
  }
  // 联动关着时附属片段留在原地，不查；再打开联动时按当时的位置重新记偏移（ops.mjs 的 setting）
  if (p.settings.link) for (const t of p.tracks) for (const c of t.items) {
    if (!c.link || t.locked) continue;
    const to = findItem(p, c.link.to);
    if (to && c.start !== to.item.start + c.link.offset) out.push(`联动的 ${c.id} 没跟上 ${c.link.to}：应在 ${to.item.start + c.link.offset}，现在 ${c.start}`);
  }
  return out;
}

// 存成 OTIO、转成文字、再读回来，内容跟原来的一字不差才算对（对象里键的先后不算）
export function roundTrip(p) {
  const back = fromOtio(JSON.parse(JSON.stringify(toOtio(p))));
  return canon(back) === canon(p) ? [] : ['存成 OTIO 再读回来变了'];
}
const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
export const canon = v => JSON.stringify(sorted(v));
