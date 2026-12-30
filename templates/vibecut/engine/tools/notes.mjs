// AI 看过素材写下的话：这条拍了什么、每一段是什么、哪段好哪段不好。存在项目的 project/素材分析.json（算不可再生的，跟着备份），
// 手机「素材」页的「详情」照着显示，Agent 剪之前也先读它，不用每次重看。按文件认：项目里的写相对路径，外面的写绝对路径；文件换过（大小变了）的标成旧的。
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry, withFileLock } from './portable.mjs';

export const notesFile = home => path.join(home, 'project', '素材分析.json');
const keyOf = (home, file) => { const rel = path.relative(home, file); return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.resolve(file); };
const readAll = async home => { try { return JSON.parse(await readFile(notesFile(home), 'utf8')).items || {}; } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`素材分析读不懂，没动它：${notesFile(home)}`); } };

// 写的合不合规矩：{ summary, use?, warn?, sound?, who?, parts?: [{ from, to, text, good? }] }，时间是素材自己的秒；good 是 true 适合用、false 不适合。
// use 适合用在哪，warn 用的时候要留神的（露脸、隐私、穿帮、糊、曝光），sound 有没有说话、说了什么、原声能不能用，who 有谁
export const FACTS = ['use', 'warn', 'sound', 'who'];
// work 是 Agent 自己剪的时候要用的细节（听写、逐段看到的、量出来的数），页面上不给用户看
const WORK_MAX = 20000;
export function cleanNote(x, seconds = Infinity) {
  const text = (v, n, what) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what}要写字`); return v.trim().slice(0, n); };
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('素材分析要是 { summary, parts }');
  if (x.parts != null && !Array.isArray(x.parts)) throw new Error('parts 要是数组');
  const parts = (x.parts || []).slice(0, 60).map((p, i) => {
    const from = Number(p?.from), to = Math.min(Number(p?.to), seconds);
    if (!(from >= 0 && to > from)) throw new Error(`第 ${i + 1} 段的起止不对：${p?.from}–${p?.to}（这条长 ${Number.isFinite(seconds) ? seconds.toFixed(1) : '?'} 秒）`);
    if (p.good != null && typeof p.good !== 'boolean') throw new Error(`第 ${i + 1} 段的 good 要是 true 或 false`);
    return { from, to, text: text(p.text, 200, `第 ${i + 1} 段的 text `), ...(p.good != null ? { good: p.good } : {}) };
  }).sort((a, b) => a.from - b.from);
  const facts = Object.fromEntries(FACTS.filter(k => x[k] != null && x[k] !== '').map(k => [k, text(x[k], 300, `${k} `)]));
  return { summary: text(x.summary, 500, 'summary '), ...facts, ...(x.work != null && x.work !== '' ? { work: text(typeof x.work === 'string' ? x.work : JSON.stringify(x.work), WORK_MAX, 'work ') } : {}), parts };
}
export async function writeNote(home, file, note, seconds) {
  const clean = cleanNote(note, seconds), size = (await stat(file)).size, at = notesFile(home);
  await mkdir(path.dirname(at), { recursive: true });
  await withFileLock(at, async () => {
    const items = { ...await readAll(home), [keyOf(home, file)]: { ...clean, size, at: Date.now() } }, part = `${at}.${process.pid}.part`;
    await writeFile(part, `${JSON.stringify({ version: 1, items }, null, 1)}\n`); await renameRetry(part, at);
  });
  return clean;
}
// 回 { summary, parts, at, old? }；没写过、读不懂都回 null
export const readNote = async (home, file) => (await notesOf(home))(file);
// 一次读好，挨个文件问
export async function notesOf(home) { const all = await readAll(home).catch(() => ({})); return file => oneNote(all[keyOf(home, file)], file); }
async function oneNote(x, file) {
  if (!x) return null;
  const { size, ...note } = x, now = await stat(file).then(s => s.size, () => -1);
  return { ...note, ...(now !== size ? { old: true } : {}) };
}
