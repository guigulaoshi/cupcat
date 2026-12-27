// 读写本机的小 JSON 文件：没有就给默认值；内容坏了的先另存一份 .bad 再给默认值（之后写回去不会把原来的盖没）；
// 这会儿读不了的（没权限、磁盘出错）也给默认值，strict 时抛错（读完要改了写回去的用这个）。写的时候先写临时文件再改名，写到一半断电不会留下半截文件。
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry } from './portable.mjs';

export async function readJson(file, fallback, { strict = false } = {}) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (e) { if (strict && e.code !== 'ENOENT') throw e; return fallback; }
  try { return JSON.parse(text); } catch {
    if (text.trim()) await copyFile(file, `${file}.bad`).then(() => console.error(`${path.basename(file)} 内容坏了，另存成 ${path.basename(file)}.bad`), () => {});
    return fallback;
  }
}

// 同一个文件的写排队（后写的落在最后），临时文件名各不相同：两处同时写不会撞
const queues = new Map();
let seq = 0;
export function writeJson(file, value, { mode = 0o600 } = {}) {
  const text = JSON.stringify(value);
  const next = (queues.get(file) || Promise.resolve()).then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++seq}.tmp`;
    try { await writeFile(tmp, text, { mode }); await renameRetry(tmp, file); }
    catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
  });
  const tail = next.catch(() => {});
  queues.set(file, tail);
  tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
  return next;
}
