// 一个素材文件还有谁在用：各版工程现在的样子、版本树（tree.mjs）上以后还能换回去的每个点。删素材、标「用没用上」都照这一份算，别处不另写。
// 算在用：时间轴上的片段、片段单独配的声音、贴在原片上的图和动画、挡脸的贴纸；从它做出来的（降噪、分离、防抖）在用，它也算在用。
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { allItems } from './core/model.mjs';
import { fromOtio } from './core/otio.mjs';
import { readPast } from './past.mjs';
import { fileOf, foldPath } from './tools/portable.mjs';
import { readTree } from './tree.mjs';

// 防抖做出来的素材是从哪条原片来的（素材编号）：照记着的地址找，没记的照名字找；不是防抖的回 ''
export const steadyFrom = (p, k) => { const m = p.media[k]; return !m?.was && m?.made !== 'steady-raft' ? '' : Object.keys(p.media).find(x => x !== k && !p.media[x].from && (m.was ? p.media[x].url === m.was.url : `${p.media[x].name}（${m.label || '防抖'}）` === m.name)) || ''; };
const sourceOf = (p, k) => (p.media[p.media[k]?.from] ? p.media[k].from : steadyFrom(p, k));
// 这些素材的来处，一直往上找到头
function withSources(p, ids) {
  const out = new Set();
  for (let k of ids) while (k && !out.has(k)) { out.add(k); k = sourceOf(p, k); }
  return out;
}
// 时间轴上放着的；贴着、挡着的。都连同来处
export const onTimeline = p => withSources(p, allItems(p).flatMap(c => [c.media, c.props?.sound]).filter(Boolean));
export const usedIds = p => withSources(p, [...onTimeline(p), ...Object.values(p.media).flatMap(m => (m.attach || []).map(d => d.media)), ...Object.values(p.people || {}).map(x => x.cover?.media).filter(Boolean)]);

// 真实路径。文件已经没了的，解开它最近还在的那层目录再拼上：项目目录经过软链时，删掉前后算出来的是同一个
export async function realFile(f) {
  if (!f) return '';
  const full = path.resolve(f), up = path.dirname(full);
  return realpath(full).catch(async () => (up === full ? full : path.join(await realFile(up), path.basename(full))));
}
// 这份工程里指着这个文件（真实路径）的素材，连同从它做出来的；从后往前删得掉：做出来的排在来处前面
export async function idsOf(p, target, real = realFile) {
  const want = foldPath(target), own = new Set();
  for (const [k, m] of Object.entries(p.media)) if (m && foldPath(await real(fileOf(m.url))) === want) own.add(k);
  const chain = k => [...withSources(p, [k])];
  return Object.keys(p.media).filter(k => chain(k).some(x => own.has(x))).sort((a, b) => chain(b).length - chain(a).length);
}
// 哪几份工程（docs 是工程文件）在用这个文件：[{ doc, how, node?, label? }]，how 是 timeline 时间轴上、decor 贴着或挡脸用着、tree 版本树上的一个点（label 是那个点的名字）。
// 有一份现在的样子读不出来就抛错：说不准，不当成没用
export async function usersOf(docs, target) {
  const out = [], had = new Map(), real = f => { if (!had.has(f)) had.set(f, realFile(f)); return had.get(f); };
  for (const doc of docs) {
    const p = fromOtio(JSON.parse(await readFile(doc, 'utf8'))), ids = await idsOf(p, target, real), line = onTimeline(p), all = usedIds(p);
    if (ids.some(k => line.has(k))) out.push({ doc, how: 'timeline' });
    else if (ids.some(k => all.has(k))) out.push({ doc, how: 'decor' });
    const tree = await readTree(doc);
    for (const n of tree.nodes) {
      if (n.id === tree.head || !n.past) continue;
      // 历史里没有这一份了：换不回去，不算
      const text = await readPast(doc, n.past).catch(() => null);
      if (!text) continue;
      const was = fromOtio(JSON.parse(text)), used = usedIds(was);
      if ((await idsOf(was, target, real)).some(k => used.has(k))) out.push({ doc, how: 'tree', node: n.id, label: n.label });
    }
  }
  return out;
}
