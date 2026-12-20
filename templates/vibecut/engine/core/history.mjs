// 剪辑的撤销、重做：记下每一步之前的工程。工程本身不可变（apply 回新的），所以存的就是那几个工程对象。
// 历史：{ past: [更早的工程…], present: 现在的工程, future: [撤销掉的工程…], result }。result 只在 perform 之后有（这一步回的东西，比如新片段编号），撤销重做后没有。
// 什么都没变的一步（比如在片段边上切）不记，免得按撤销没反应。
import { apply } from './ops.mjs';

// 最多记多少步
export const LIMIT = 200;

export const createHistory = project => ({ past: [], present: project, future: [] });

// 只管看的开关（预览轴、自动吸附）不算一步：不进撤销，撤销、重做也不把它们改回去
export const VIEW_SETTINGS = ['preview', 'snap'];
const keepView = (from, to) => VIEW_SETTINGS.every(k => to.settings[k] === from.settings[k]) ? to
  : { ...to, settings: { ...to.settings, ...Object.fromEntries(VIEW_SETTINGS.map(k => [k, from.settings[k]])) } };
export function view(h, key, value) {
  if (!VIEW_SETTINGS.includes(key)) throw new Error(`${key} 不是只管看的开关`);
  return { ...h, present: { ...h.present, settings: { ...h.present.settings, [key]: !!value } } };
}

// 做一步：做完以后就不能重做撤销掉的那些了
export function perform(h, op) {
  const { project, result } = apply(h.present, op);
  if (JSON.stringify(project) === JSON.stringify(h.present)) return { ...h, result };
  return { past: [...h.past, h.present].slice(-LIMIT), present: project, future: [], result };
}
export function undo(h) {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: keepView(h.present, h.past.at(-1)), future: [h.present, ...h.future] };
}
export function redo(h) {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: keepView(h.present, h.future[0]), future: h.future.slice(1) };
}
