// 版本树：历史（past.mjs）记的是每一步，这里记的是用户看得懂的几个点——执行一批批注、选一次版、退回一次各算一个点，跟 Git 的历史一样有分支。
// 存在 历史/<工程名>/tree.json：{ seq, head, nodes: [{ id, parent, at, label, kind, note?, past?, notes?, base? }], making?, ask? }。
//   head 是现在在的那个点，它的样子就是工程文件；离开时才把样子留进历史、编号记在 past。kind：start 最早、notes 执行批注、option 选版里的一版、back 从以前的一版接着剪
//   notes 是这一批批注 [{ time（秒，按说的时候看的那个版本 rev）, rev?, text }]，base 是执行之前的样子（历史编号）：时间轴上照着标「我说的那几条改在哪」
//   ask：Agent 做好几版等用户选，{ id, base, text, from, to（帧）, options: [点的编号], rec }；making 是还在做、没端出来的，多一个 past：分出去之前的样子（历史编号）。
//   选版做到一半时工程里是半成品，不能拿它当 base 那个点的样子：每一版都跟 past 比、回到 past
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { keepPast, pastDir, readPast } from './past.mjs';
import { exclusive, LockedError, lockState, replaceFile, revOf } from './store.mjs';

const treeFile = file => path.join(pastDir(file), 'tree.json');
const LETTERS = 'ABCDEFGH';
export async function readTree(file) {
  try { const t = JSON.parse(await readFile(treeFile(file), 'utf8')); if (Array.isArray(t.nodes) && t.nodes.some(n => n.id === t.head)) { if (t.making) t.making.past ||= t.nodes.find(n => n.id === t.making.base)?.past; return t; } } catch { /* 还没有 */ }
  return { seq: 1, head: 'n1', nodes: [{ id: 'n1', parent: null, at: Date.now(), label: '最早留下的', kind: 'start' }] };
}
const save = async (file, tree) => { await mkdir(pastDir(file), { recursive: true }); await replaceFile(treeFile(file), JSON.stringify(tree, null, 1)); return tree; };
const nodeOf = (tree, id) => { const n = tree.nodes.find(x => x.id === id); if (!n) throw new Error(`版本树上没有 ${id}`); return n; };
const grow = (tree, node) => { const n = { id: `n${++tree.seq}`, at: Date.now(), ...node }; tree.nodes.push(n); return n; };
const kids = (tree, id) => tree.nodes.filter(n => n.parent === id);
// 那个点的样子（文字）
export async function nodeText(file, tree, id) {
  const n = nodeOf(tree, id);
  if (id === tree.head) return readFile(file, 'utf8');
  if (!n.past) throw new Error('这一版没留下来');
  return readPast(file, n.past);
}
// 选版分出去之前的样子（文字）
const baseText = (file, m) => readPast(file, m.past);
// 还停在选版分出去的那个点上：工程里跟它不一样的是半成品
const midway = tree => !!tree.making && tree.head === tree.making.base;
// 离开现在的点：样子留进历史
async function freeze(file, tree) {
  const text = await readFile(file, 'utf8');
  if (midway(tree)) return text;   // 分出去的那个点早留好了，半成品不往上盖
  const n = nodeOf(tree, tree.head);
  n.rev = revOf(text); n.past = await keepPast(file, text, { rev: n.rev, who: 'mark', what: `离开「${n.label}」`, mark: true });
  return text;
}
// 不接着选版了：改到一半没 add 的留成一个点，做好的几版也都在树上
async function stopMaking(file, tree) {
  const m = tree.making;
  if (midway(tree)) {
    const text = await readFile(file, 'utf8');
    if (text !== await baseText(file, m)) {
      const n = grow(tree, { parent: m.base, label: '选版没做完的', kind: 'option', rev: revOf(text) });
      n.past = await keepPast(file, text, { rev: n.rev, who: 'mark', what: `离开「${n.label}」`, mark: true });
      tree.head = n.id;
    }
  }
  delete tree.making;
}
// 站到那个点上接着剪；它后面已经有别的点了，就另起一支，不改动它
function stand(tree, id) {
  const n = nodeOf(tree, id), at = kids(tree, id).length ? grow(tree, { parent: id, label: `从「${n.label}」接着剪`, kind: 'back' }) : n;
  tree.head = at.id;
  return at;
}
// 工程换成那个点的样子；那个点后面已经接着剪过了，就从它另起一支，不改动它
async function go(file, tree, id, why) {
  const target = nodeOf(tree, id);
  // 已经在这个点上：不用换；选版改到一半的，点回来就是要原来的样子
  if (id === tree.head && !(midway(tree) && await readFile(file, 'utf8') !== await baseText(file, tree.making))) { await freeze(file, tree); return target; }
  if (tree.making) await stopMaking(file, tree);
  const from = tree.head, now = await freeze(file, tree);
  const text = await nodeText(file, { ...tree, head: '' }, id);
  const at = stand(tree, id);
  // 离开的那个点是为了接着剪才起的、却什么都没改：不留空点
  const left = nodeOf(tree, from), up = left.parent && nodeOf(tree, left.parent);
  if (left.kind === 'back' && !kids(tree, from).length && up?.rev === left.rev) tree.nodes = tree.nodes.filter(n => n.id !== from);
  if (text !== now) { await keepPast(file, now, { rev: revOf(now), to: revOf(text), who: 'tree', what: why || `换到「${target.label}」` }); await replaceFile(file, text); }
  return at;
}
// 一次改动从头到尾占着写入的闸门。byUser 时 Agent 正占着就不让换
const change = (file, fn, { byUser = false } = {}) => exclusive(file, async () => {
  const lock = byUser ? await lockState(file) : null;
  if (lock) throw new LockedError(lock);
  const tree = await readTree(file), out = await fn(tree);
  await save(file, tree);
  return { tree, node: out };
});

// 从现在往下起一个新点（执行一批批注之前叫一次）；parent 给了就挂在那个点下面
export const turn = (file, { label, kind = 'notes', parent = '', notes = [] }) => change(file, async tree => {
  const text = await freeze(file, tree);
  // 批注说的是现在的样子：选版做到一半的，这份半成品另留
  const past = midway(tree) ? await keepPast(file, text, { rev: revOf(text), who: 'mark', what: '选版做到一半', mark: true }) : nodeOf(tree, tree.head).past;
  const n = grow(tree, { parent: parent && tree.nodes.some(x => x.id === parent) ? parent : tree.head, label, kind, ...(notes.length ? { notes: notes.slice(0, 60).map(n => ({ time: n.time, ...(n.rev ? { rev: n.rev } : {}), text: String(n.text || '').slice(0, 200) })), base: past } : {}) });
  tree.head = n.id;
  return n;
});
// 刚起的点没用上（批注没发出去）：收回
export const unturn = (file, id) => change(file, async tree => { const n = nodeOf(tree, id); if (tree.head === id && !kids(tree, id).length) { tree.nodes = tree.nodes.filter(x => x !== n); tree.head = n.parent; } });
export const goTo = (file, id, opts) => change(file, tree => { nodeOf(tree, id); return go(file, tree, id); }, opts);

// —— 选版：start 记下从哪分出去；做好一版就 add（留成一个点，工程回到分出去之前）；都做好了 ask 端给用户，工程先放在推荐的那版。
// 做的时候用户交了批注（turn）照样接着做；换到了别的点（go）就算不选了 ——
const NO_MAKING = '没有正在做的选版（中途换过版本就算收掉了，做好的几版还在树上）：先 choice start';
export const startChoice = (file, { text, from = 0, to = 0 }) => change(file, async tree => {
  if (tree.making?.options.length) throw new Error('上一次选版还没端出来：接着 choice add，或者 choice drop 不要了');
  if (tree.making) await stopMaking(file, tree);
  await freeze(file, tree);
  tree.making = { base: tree.head, past: nodeOf(tree, tree.head).past, text, from, to, options: [], rec: '' };
});
export const addOption = (file, { name, note = '', rec = false }) => change(file, async tree => {
  const m = tree.making;
  if (!m) throw new Error(NO_MAKING);
  if (m.options.length >= LETTERS.length) throw new Error('太多版了');
  const text = await readFile(file, 'utf8'), base = await baseText(file, m);
  if (text === base) throw new Error('这一版跟原来一模一样，先改好再 add');
  const n = grow(tree, { parent: m.base, label: `${LETTERS[m.options.length]} ${name}`, kind: 'option', ...(note ? { note } : {}), rev: revOf(text) });
  n.past = await keepPast(file, text, { rev: n.rev, to: revOf(base), who: 'mark', what: `选版「${n.label}」`, mark: true });
  m.options.push(n.id); if (rec) m.rec = n.id;
  await replaceFile(file, base);
  return n;
});
export const askChoice = file => change(file, async tree => {
  const m = tree.making;
  if (!m) throw new Error(NO_MAKING);
  if (m.options.length < 2) throw new Error('至少要有两版才能让用户选');
  if (await readFile(file, 'utf8') !== await baseText(file, m)) throw new Error('还有改动没 add 成一版：add 了再 ask，或者退掉');
  const { past, ...ask } = m;
  delete tree.making;
  tree.ask = { id: `a${++tree.seq}`, ...ask, rec: m.rec || m.options[0], at: Date.now() };
  return go(file, tree, tree.ask.rec, `先放上「${nodeOf(tree, tree.ask.rec).label}」`);
});
// 不选了：做好的几版和做到一半的都留在树上，工程回到分出去之前；已经端出来的只收起问题，停在现在这版
export const dropChoice = file => change(file, async tree => {
  const m = tree.making;
  delete tree.ask;
  if (!m) return;
  if (!midway(tree)) { delete tree.making; return; }   // 中间交过批注：已经在做别的了，工程不动
  await stopMaking(file, tree);
  const text = await baseText(file, m), now = await readFile(file, 'utf8');
  stand(tree, m.base);
  if (text === now) return;
  await keepPast(file, now, { rev: revOf(now), to: revOf(text), who: 'tree', what: '不选了' });
  await replaceFile(file, text);
});
export const pickOption = (file, id, opts) => change(file, async tree => {
  if (!tree.ask?.options.includes(id)) throw new Error('这次选版已经选过了');
  const text = tree.ask.text; delete tree.ask;
  const n = await go(file, tree, id, `选了「${nodeOf(tree, id).label}」`);
  return { ...n, ask: text };
}, opts);
// 树上每个点用着的素材（收拾时不能移走）
export async function treeTexts(file) {
  const tree = await readTree(file), out = [];
  for (const n of tree.nodes) if (n.past) { const t = await readPast(file, n.past).catch(() => null); if (t) out.push(t); }
  return out;
}
