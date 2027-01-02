// 剪辑的插件在哪、有哪些、怎么跑：插件目录是 engine/plugins/、用户自己的（core/root.mjs 的 userDir 下面 plugins/）和环境变量 VIBECUT_PLUGINS 里的几个目录（冒号隔开）。
// 排在前面的先算数：用户自己的跟自带的同名时，自带的照用，那一个列进用不了的。
// 目录里每个带 plugin.json 的文件夹是一个插件；没有 plugin.json 的文件夹当成一包，里面每个带 plugin.json 的文件夹各是一个。
// 每次都现扫（放进一个新文件夹，不用重启、不用改别的代码就认得）。plugin.json 写错的、编号重了的、入口文件不在的不算数，另列出来说哪里不对。
// 处理插件（kind: process）是子进程：runProcess 把一个 JSON 写进它的标准输入，读它标准输出最后一行的 JSON（规矩见 core/plugins.mjs）。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkManifest, safeRel, PluginError } from '../core/plugins.mjs';
import { userDir } from '../core/root.mjs';
import { python } from './portable.mjs';

const BUILTIN = fileURLToPath(new URL('../plugins/', import.meta.url));
// 放在别处的插件也要用 plugins/lib.mjs（读输入、跑命令、找 Python 环境）：地址从环境变量给，import(process.env.VIBECUT_PLUGIN_LIB)
const LIB = new URL('../plugins/lib.mjs', import.meta.url).href;
export const ownPlugins = () => path.join(userDir(), 'plugins');
export const pluginRoots = () => [BUILTIN, ownPlugins(), ...(process.env.VIBECUT_PLUGINS || '').split(path.delimiter).filter(Boolean).map(d => path.resolve(d))];

const dirs = async d => (await readdir(d, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => path.join(d, e.name)).sort();
const isFile = f => stat(f).then(s => s.isFile(), () => false);

// 回 { plugins: [{ …plugin.json, dir }], broken: [{ dir, errors }] }
export async function scanPlugins(roots = pluginRoots()) {
  const plugins = [], broken = [], seen = new Set();
  const take = async dir => {
    let m;
    try { m = JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8')); } catch (e) { broken.push({ dir, errors: [`plugin.json 读不了：${e.message}`] }); return; }
    const errors = checkManifest(m);
    if (!errors.length && !(await isFile(path.join(dir, m.entry)))) errors.push(`入口文件 ${m.entry} 不在`);
    if (!errors.length && seen.has(m.id)) errors.push(`编号 ${m.id} 跟别的插件重了`);
    if (errors.length) { broken.push({ dir, errors }); return; }
    seen.add(m.id);
    plugins.push({ ...m, dir });
  };
  for (const root of roots) for (const d of await dirs(root)) {
    if (await isFile(path.join(d, 'plugin.json'))) await take(d);
    else for (const sub of await dirs(d)) if (await isFile(path.join(sub, 'plugin.json'))) await take(sub);
  }
  return { plugins, broken };
}

export async function findPlugin(id, kind) {
  const { plugins } = await scanPlugins(), m = plugins.find(x => x.id === id);
  if (!m) throw new Error(`没有这个插件：${id}`);
  if (kind && m.kind !== kind) throw new Error(`${id} 不是处理插件${m.usage ? `，照它写的命令跑：${m.usage}` : ''}`);
  return m;
}

// 插件目录里的一个文件（给页面读着色器用）：不在插件目录里的回 null
export async function pluginFile(id, rel) {
  const { plugins } = await scanPlugins(), m = plugins.find(x => x.id === id);
  if (!m || !safeRel(rel)) return null;
  const file = path.join(m.dir, rel);
  return (await isFile(file)) ? file : null;
}

// 正在跑的插件进程：命令被打断时一起收掉
export const children = new Set();
// 正在用的工作目录和临时文件：命令被打断时跟子进程一起收掉（process.mjs）
export const works = new Set();
// 建一个临时工作目录（prefix 后面接随机字）：建和登记在同一步里，中间没有能被打断的空当。要用临时目录都走它，不自己 mkdtemp
export function workDir(prefix) { const dir = mkdtempSync(prefix); works.add(dir); return dir; }
// 用完了：删干净了才从名单里划掉；没删掉的（还被占着、正删着被打断）退出时再收一遍
export const dropWork = (...files) => Promise.all(files.map(f => rm(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).then(() => { works.delete(f); }, () => {})));
// 被强杀的命令来不及收的：dir 里 prefix 开头、一天没动过的删掉（新的可能是别的命令正在用）
export async function sweep(dir, prefix) {
  for (const n of await readdir(dir).catch(() => [])) {
    if (!n.startsWith(prefix)) continue;
    const f = path.join(dir, n), s = await stat(f).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 864e5) await rm(f, { recursive: true, force: true }).catch(() => {});
  }
}

// 跑一个处理插件：payload 写进标准输入，回它写在标准输出最后一行的 JSON。退出码不是 0、没写 JSON、写的不是对象都算坏（PluginError）
export function runProcess(plugin, payload, { timeout = (plugin.timeout || 0) * 1000 } = {}) {
  const entry = path.join(plugin.dir, plugin.entry), ext = path.extname(entry).toLowerCase();
  const [cmd, args] = ext === '.mjs' || ext === '.js' ? [process.execPath, [entry]] : ext === '.py' ? (([py, ...pre]) => [py, [...pre, entry]])(python({ override: process.env.VIBECUT_PYTHON })) : [entry, []];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: plugin.dir, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, VIBECUT_PLUGIN_LIB: LIB } });
    children.add(child);
    let out = '', err = '', timer = null, late = false;
    if (timeout > 0) timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; if (out.length > 1 << 26) child.kill('SIGKILL'); });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', e => { children.delete(child); clearTimeout(timer); reject(new PluginError(`插件 ${plugin.id} 跑不起来：${e.message}`)); });
    child.on('close', code => {
      children.delete(child); clearTimeout(timer);
      if (late) return reject(new PluginError(`插件 ${plugin.id} 超过 ${timeout / 1000} 秒没做完`));
      if (code !== 0) return reject(new PluginError(`插件 ${plugin.id} 出错：${err.trim().split('\n').slice(-3).join(' ') || `退出码 ${code}`}`));
      const last = out.trim().split('\n').pop() || '';
      let result;
      try { result = JSON.parse(last); } catch { return reject(new PluginError(`插件 ${plugin.id} 没交回 JSON`)); }
      if (!result || typeof result !== 'object' || Array.isArray(result)) return reject(new PluginError(`插件 ${plugin.id} 交回来的不是对象`));
      resolve(result);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
