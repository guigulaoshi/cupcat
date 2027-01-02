// 剪辑的模型清单（engine/models.json）：插件要用的模型各记一行——在哪、下载地址、sha256、大小、许可、能不能商用。
// 用之前 ensureModel 查一遍：文件在、大小对就直接用；不在就下，先下成 .part，大小和 sha256 都对了才改成正式的名字，不对就删掉 .part 报错。
// 许可不允许商用的不收（清单里有一条 commercial 不是 true，整份清单不认）。VIBECUT_MODELS 可以换一份清单（测试用）。
// 位置写 tool 或 path：tool 是「工具名/工具里的路径」，照 tool-dirs.mjs 找（CatBox 里在总目录 tools/<名>/，脱离 CatBox 在工作区的旧目录），下载也落到那里；
// 各系统的文件不一样的（可执行程序）写 builds：{ "系统-芯片": { url, sha256, size, tool? } }，读清单时换成这台电脑那一份；没有这台的，用到时说清楚。
// path 是相对仓库主目录的路径（工作树共用主目录那份），写绝对路径也行。
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readFile, stat, mkdir, rm, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findMainRoot, userDir } from '../core/root.mjs';
import { toolPath, markTool } from './tool-dirs.mjs';
import { renameRetry } from './portable.mjs';

const LIST = fileURLToPath(new URL('../models.json', import.meta.url));
const MACHINE = `${process.platform}-${process.arch}`;
// 有 builds 的换成这台电脑那一份；没有的带上 unsupported
export const forMachine = (m, machine = MACHINE) => { if (!m?.builds) return m; const { builds, ...rest } = m, b = builds[machine]; return b ? { ...rest, ...b } : { ...rest, unsupported: machine }; };
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// 清单的毛病，回一串
export function checkModels(list) {
  const out = [], seen = new Set();
  if (!Array.isArray(list)) return ['模型清单要是一个数组'];
  for (const m of list) {
    const who = `模型 ${m?.id ?? '?'}`;
    if (!isObj(m) || typeof m.id !== 'string' || !/^[\w.-]+$/.test(m.id)) { out.push('有一条没写 id'); continue; }
    if (seen.has(m.id)) out.push(`${who} 重了`);
    seen.add(m.id);
    if ((typeof m.path !== 'string' || !m.path) && (typeof m.tool !== 'string' || !m.tool)) out.push(`${who} 没写 tool 或 path`);
    if (m.builds !== undefined && (!isObj(m.builds) || !Object.keys(m.builds).length)) out.push(`${who} 的 builds 不对`);
    for (const [at, b] of isObj(m.builds) ? Object.entries(m.builds) : [['', m]]) {
      const one = at ? `${who}（${at}）` : who;
      if (typeof b?.url !== 'string' || !/^https:\/\//.test(b.url)) out.push(`${one} 的 url 要是 https 地址`);
      if (typeof b?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) out.push(`${one} 的 sha256 不对`);
      if (!Number.isInteger(b?.size) || b.size <= 0) out.push(`${one} 的 size 不对`);
    }
    if (typeof m.license !== 'string' || !m.license) out.push(`${who} 没写 license`);
    if (m.commercial !== true) out.push(`${who} 的许可不允许商用（或没写 commercial: true），不收`);
  }
  return out;
}

export async function loadModels(file = process.env.VIBECUT_MODELS || LIST) {
  const list = JSON.parse(await readFile(file, 'utf8')), bad = checkModels(list);
  if (bad.length) throw new Error(`模型清单不对：${bad.join('；')}`);
  return [...list, ...(await ownModels()).list].map(m => forMachine(m));
}
// 用户自己做的实现要的模型记在他自己的那份（userDir 下面 models.json，写法和规矩一样）。坏了、跟自带的重名都不算数，不耽误自带的：回 { list, error }
export async function ownModels() {
  const file = path.join(userDir(), 'models.json');
  let list;
  try { list = JSON.parse(await readFile(file, 'utf8')); } catch (e) { return { list: [], error: e.code === 'ENOENT' ? '' : `自己的模型清单读不了（${file}）：${e.message}` }; }
  const builtin = JSON.parse(await readFile(LIST, 'utf8')), bad = [...checkModels(list), ...(Array.isArray(list) ? list.filter(m => builtin.some(x => x.id === m?.id)).map(m => `模型 ${m.id} 跟自带的重了`) : [])];
  return bad.length ? { list: [], error: `自己的模型清单不对（${file}）：${bad.join('；')}` } : { list, error: '' };
}
export const modelPath = m => m.tool ? toolPath(m.tool) : path.isAbsolute(m.path) ? m.path : path.join(findMainRoot(), m.path);

// 模型在不在：在回路径；不在就下、校验、改名，再回路径
export async function ensureModel(id, { list, log = () => {}, get = fetch } = {}) {
  const m = (list || await loadModels()).find(x => x.id === id);
  if (!m) { const { error } = await ownModels(); throw new Error(`模型清单里没有 ${id}${error ? `；${error}` : ''}`); }
  if (m.unsupported) throw new Error(`${m.name || id} 没有这台电脑（${m.unsupported}）能用的版本`);
  const file = modelPath(m), have = await stat(file).catch(() => null);
  if (have) {
    if (have.size !== m.size) throw new Error(`模型 ${id} 的大小不对（${file}：${have.size}，清单上是 ${m.size}）`);
    return file;
  }
  if (m.tool) markTool(file, { name: m.name });
  await mkdir(path.dirname(file), { recursive: true });
  // 每次下载自己一个半成品文件：两处同时下同一个模型不互相盖
  const part = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part`;
  log(`下载模型 ${m.name || id}（${Math.round(m.size / 1e6)} MB）`);
  let out = null;
  try {
    const res = await get(m.url);
    if (!res.ok || !res.body) throw new Error(`下不了（${res.status}）`);
    const hash = createHash('sha256');
    out = createWriteStream(part);
    let writeErr = null;
    const onErr = e => { writeErr = e; };
    out.on('error', onErr);
    let size = 0;
    for await (const chunk of res.body) {
      if (writeErr) throw writeErr;
      hash.update(chunk); size += chunk.length;
      if (!out.write(chunk)) await new Promise((resolve, reject) => {
        const done = () => { out.off('error', fail); resolve(); };
        const fail = e => { out.off('drain', done); reject(e); };
        out.once('drain', done);
        out.once('error', fail);
      });
    }
    if (writeErr) throw writeErr;
    // 写盘出错时 end 的回调也会被叫到：带着错就是没写成
    await new Promise((resolve, reject) => { out.once('error', reject); out.end(err => (err ? reject(err) : resolve())); });
    if (size !== m.size) throw new Error(`大小不对（下到 ${size}，清单上是 ${m.size}）`);
    if (hash.digest('hex') !== m.sha256) throw new Error('sha256 对不上');
    if (m.executable) await chmod(part, 0o755);
    await renameRetry(part, file);
  } catch (e) {
    // 下到一半断了：先关掉写了一半的文件（不然文件一直开着，Windows 上还删不掉），再删
    if (out && !out.closed) await new Promise(r => { out.once('close', r); out.destroy(); });
    await rm(part, { force: true });
    throw new Error(`模型 ${id} 没下成：${e.message}`);
  }
  return file;
}

// 一批模型：回 { 编号: 路径 }
export async function ensureModels(ids = [], opts = {}) {
  if (!ids.length) return {};
  const list = opts.list || await loadModels(), out = {};
  for (const id of ids) out[id] = await ensureModel(id, { ...opts, list });
  return out;
}
