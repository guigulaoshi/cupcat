// 工程的历史：每次有人改工程（界面、Agent 的命令），改之前的样子先留一份，之后能列出来、退回去。
// 存在工程旁边的 历史/<工程名>/：一份一个 <编号>.otio.gz，log.jsonl 一行一条 { id, at, rev, to, who, what, mark?, back? }——what 是紧接着做了什么，退到这一条就是回到做它之前。
// rev 是那时候的版本，to 是做完变成的版本：连起来是一棵树，退回去（back 是退到了哪条）再改就从那里分出一支。
// mark 是特意记的一处（执行一批批注之前），清旧的时候留得久。界面上连着的几步只留第一步之前的。
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import path from 'node:path';
import { renameRetry } from './tools/portable.mjs';

const zip = promisify(gzip), unzip = promisify(gunzip);
export const KEEP = 300, KEEP_MARKS = 60, BURST_MS = 60e3;
export const pastDir = file => path.join(path.dirname(file), '历史', path.basename(file, '.otio'));

// 从旧到新
export async function listPast(file) {
  const text = await readFile(path.join(pastDir(file), 'log.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').flatMap(l => { try { const e = JSON.parse(l); return e?.id ? [e] : []; } catch { return []; } });
}
export async function readPast(file, id) {
  if (!/^[\w-]+$/.test(id)) throw new Error('历史编号不对');
  return String(await unzip(await readFile(path.join(pastDir(file), `${id}.otio.gz`)).catch(() => { throw new Error(`历史里没有 ${id}`); })));
}

// 留一份：text 是改之前的内容，rev 是它的版本。写工程的人占着写入的闸门时调，不会两个一起写
export async function keepPast(file, text, { rev, to = '', back = '', who = 'agent', what = '', mark = false, now = Date.now() }) {
  const dir = pastDir(file), all = await listPast(file), last = all.at(-1);
  if (!mark && who === 'ui' && last?.who === 'ui' && !last.mark && now - (last.till || last.at) < BURST_MS) {
    // 接着上一步的：不另留，把这一串记到现在
    all[all.length - 1] = { ...last, till: now, ...(to ? { to } : {}) };
    return void await rewrite(dir, all);
  }
  const d = new Date(now), p = (n, w = 2) => String(n).padStart(w, '0');
  const id = `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rev.slice(0, 4)}${mark ? 'm' : ''}`;
  if (all.some(e => e.id === id)) return id;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.otio.gz`), await zip(text));
  const node = await readFile(path.join(dir, 'tree.json'), 'utf8').then(t => JSON.parse(t).head, () => '');
  const entry = { id, at: now, rev, ...(node ? { node } : {}), ...(to ? { to } : {}), ...(back ? { back } : {}), who, what: String(what).slice(0, 200), ...(mark ? { mark: true } : {}) };
  await appendFile(path.join(dir, 'log.jsonl'), `${JSON.stringify(entry)}\n`);
  if (all.length >= KEEP) await trim(dir, [...all, entry]);
  return id;
}
async function rewrite(dir, list) {
  const file = path.join(dir, 'log.jsonl');
  await writeFile(`${file}.part`, list.map(e => `${JSON.stringify(e)}\n`).join(''));
  await renameRetry(`${file}.part`, file);
}
// 太多了：平常的留最近 KEEP 份，特意记的留最近 KEEP_MARKS 份
async function trim(dir, all) {
  const tree = await readFile(path.join(dir, 'tree.json'), 'utf8').then(JSON.parse, () => null);   // 版本树上的点（tree.mjs）都留着
  const keep = new Set([...(tree?.nodes || []).flatMap(n => [n.past, n.base]), tree?.making?.past, ...[...all.filter(e => !e.mark).slice(-KEEP), ...all.filter(e => e.mark).slice(-KEEP_MARKS)].map(e => e.id)]);
  await rewrite(dir, all.filter(e => keep.has(e.id)));
  for (const n of await readdir(dir)) if (n.endsWith('.otio.gz') && !keep.has(n.slice(0, -8))) await rm(path.join(dir, n), { force: true });
}
