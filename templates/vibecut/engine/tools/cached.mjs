// 按「最近用过」留的缓存（字的图、预览小段、分块、动画、挡脸）：用之前先 claim，清旧的一律用 sweepOld。
// 同一个文件的 claim 和清排着队做：claim 说有的，这个进程里不会紧接着被清掉。
import path from 'node:path';
import { readFile, readdir, rm, stat, utimes } from 'node:fs/promises';

const turns = new Map();
function inTurn(file, fn) {
  const mine = (turns.get(file) || Promise.resolve()).then(fn), over = mine.catch(() => {}).then(() => { if (turns.get(file) === over) turns.delete(file); });
  turns.set(file, over);
  return mine;
}
// 要用这一份：续上时间，回它在不在（空文件当不在）。回假的要重做
export const claim = file => inTurn(file, async () => {
  const now = new Date();
  await utimes(file, now, now).catch(() => {});   // 续不上（正被占着）的，只要还在就能用
  return stat(file).then(s => s.isFile() && s.size > 0, () => false);
});
// dir 里 age(文件名) 毫秒没用过的删掉；keep 是还要用的名字
export async function sweepOld(dir, age, keep = new Set()) {
  for (const n of await readdir(dir).catch(() => [])) {
    if (keep.has(n)) continue;
    const f = path.join(dir, n);
    await inTurn(f, async () => {
      const s = await stat(f).catch(() => null);
      if (s && Date.now() - s.mtimeMs > (typeof age === 'function' ? age(n) : age)) await rm(f, { recursive: true, force: true }).catch(() => {});
    });
  }
}
// 几份清单里记着还要用的名字（pick 从一份里取）。文件没了、写坏了的不算；有一份正被占着读不了就回 null：不知道谁在用，这回别清
export async function namesIn(lists, pick) {
  const got = await Promise.all(lists.map(async f => {
    let text; try { text = await readFile(f, 'utf8'); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? [] : null; }
    try { return pick(JSON.parse(text)); } catch { return []; }
  }));
  return got.includes(null) ? null : new Set(got.flat());
}
