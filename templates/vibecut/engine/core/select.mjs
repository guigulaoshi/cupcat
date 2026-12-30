// 剪辑的选择和跳转：[ ] 选中播放头左边、右边的全部片段，↑ ↓ 跳到上一个、下一个剪切点，Shift+M 跳到下一个标记。纯函数，界面按键时调。
// 锁定的轨道上的片段不选。
import { beatsIn } from './model.mjs';

const pick = (p, keep) => p.tracks.filter(t => !t.locked).flatMap(t => t.items.filter(keep).map(c => c.id));
// [：起点在播放头左边的（播放头压着的那段也算）
export const leftOf = (p, at) => pick(p, c => c.start < at);
// ]：终点在播放头右边的（播放头压着的那段也算）
export const rightOf = (p, at) => pick(p, c => c.start + c.duration > at);

// 剪切点：主轨每段的头和尾（剪映的 ↑ ↓ 只看主轨）
export function cutPoints(p) {
  const main = p.tracks.find(t => t.role === 'main');
  return [...new Set(main.items.flatMap(c => [c.start, c.start + c.duration]))].sort((a, b) => a - b);
}
// 标记的位置：时间轴上的，加上片段上的标记和节拍（换成时间轴上的位置）
export function markerPoints(p) {
  const out = new Set(p.markers.map(m => m.at));
  for (const t of p.tracks) for (const c of t.items) { for (const m of c.markers) out.add(c.start + m.at); for (const k of beatsIn(c)) out.add(c.start + k); }
  return [...out].sort((a, b) => a - b);
}
// 从 at 往后（dir 为 1）或往前（dir 为 -1）最近的一个点；没有就原地不动
export function step(points, at, dir) {
  const hit = dir > 0 ? points.find(x => x > at) : points.findLast(x => x < at);
  return hit ?? at;
}

// 复制时要带上的素材：片段用的、换上的声音，和它们靠着的（来处、贴在上面的图、人的贴纸），还有画面里的人
export function carry(p, items) {
  const media = {}, people = {}, take = id => {
    const m = id && !media[id] && p.media[id];
    if (!m) return;
    media[id] = m; take(m.from);
    for (const d of m.attach || []) take(d.media);
    for (const t of m.faces?.tracks || []) if (p.people?.[t.who]) { people[t.who] = p.people[t.who]; take(people[t.who].cover?.media); }
  };
  for (const c of items) { take(c.media); take(c.props?.sound); }
  return JSON.parse(JSON.stringify({ media, people }));
}
