// 剪辑的功能和它们的实现：功能是固定的（engine/functions.json，只列靠外部的库、模型、服务做的），怎么实现能换。设置页、命令行 functions 和各个命令（denoise、matte、captions……）都认这一份。
// 实现从哪来：插件（plugin.json 的 functions 写着它是哪个功能的，自带的和用户自己的一样）；Agent 自己跑的工具、写在程序里的，登记在功能表的 tools 里。
// 大小、许可、装没装不另抄：从模型清单（models.json）和功能清单（features/registry.json）取。
// 用户选了哪种记在 userDir（core/root.mjs）下面的 functions.json：{ picked: { 功能编号: 实现编号 } }，没选过的用功能表的 default。选的那种没了就报错，不悄悄换成别的。
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { userDir } from '../core/root.mjs';
import { depsOf, which } from '../../features/check.mjs';
import { findChrome } from './chrome.mjs';
import { loadModels, modelPath, ownModels } from './models.mjs';
import { ownPlugins, scanPlugins } from './plugins.mjs';
import { renameRetry, withFileLock } from './portable.mjs';
import { toolPath } from './tool-dirs.mjs';

const TABLE = JSON.parse(await readFile(new URL('../functions.json', import.meta.url), 'utf8'));
export const CATEGORIES = TABLE.categories, FUNCTIONS = TABLE.functions;
const pickFile = () => path.join(userDir(), 'functions.json');
const nameOf = f => `「${f.name}」`;
export function functionOf(id) {
  const f = FUNCTIONS.find(x => x.id === id);
  if (!f) throw new Error(`没有这个功能：${id}（有 ${FUNCTIONS.map(x => x.id).join('、')}）`);
  return f;
}

// 用户选过的：{ 功能编号: 实现编号 }
export async function picked() {
  let text;
  try { text = await readFile(pickFile(), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  try {
    const got = JSON.parse(text)?.picked;
    if (!got || typeof got !== 'object' || Array.isArray(got)) throw new Error('里面没有 picked');
    return got;
  } catch (e) { throw new Error(`记着选了哪种实现的文件读不了（${pickFile()}）：${e.message}`); }
}
async function pick(id, impl) {
  const file = pickFile();
  await mkdir(path.dirname(file), { recursive: true });
  await withFileLock(file, async () => {
    const all = { ...await picked() };
    if (impl) all[id] = impl; else delete all[id];
    const part = `${file}.${process.pid}.part`;
    await writeFile(part, `${JSON.stringify({ picked: all }, null, 2)}\n`);
    await renameRetry(part, file);
  });
}

// 这个插件当不当得了这个功能：不行的说为什么
function misfit(f, m) {
  if (f.fixed) return `${nameOf(f)}写在剪辑程序里，不能用插件换`;
  if (!f.apply) return m.kind === 'tool' ? '' : `${nameOf(f)}要的是工具（kind: tool）`;
  if (m.kind !== 'process') return `${nameOf(f)}要的是处理插件（kind: process）`;
  if (m.apply !== f.apply) return `${nameOf(f)}的结果要是 ${f.apply}，它是 ${m.apply}`;
  if (!!m.moves !== !!f.moves) return f.moves ? `${nameOf(f)}会挪画面，要写 moves: true` : `${nameOf(f)}不该挪画面`;
  const out = (f.outputs || []).filter(k => !m.outputs?.[k]), par = (f.params || []).filter(k => !m.params?.[k]);
  return out.length ? `没写 outputs 的 ${out.join('、')}` : par.length ? `没写参数 ${par.join('、')}` : '';
}
const implsOf = (f, plugins) => {
  const mine = plugins.filter(m => m.functions?.includes(f.id)).map(m => ({ id: m.id, plugin: m, problem: misfit(f, m) })), all = [...(f.tools || []).map(t => ({ id: t.id, tool: t, problem: '' })), ...mine.filter(x => !f.tools?.some(t => t.id === x.id))];
  return all.sort((a, b) => (b.id === f.default) - (a.id === f.default));
};
const gone = (f, id, broken) => {
  const why = broken.find(b => path.basename(b.dir) === id)?.errors.join('；');
  return `${nameOf(f)}选的实现 ${id} ${why ? `用不了：${why}` : '不在了'}。换一种：functions use ${f.id} <编号>，或用回默认的：functions reset ${f.id}`;
};

// 这个功能现在用哪个处理插件；only 是这一次指定的。没了、不合适的抛错
export async function pluginFor(id, only = '') {
  const f = functionOf(id), want = only || (await picked())[id] || f.default, { plugins, broken } = await scanPlugins(), hit = implsOf(f, plugins).find(x => x.id === want);
  if (!hit) throw new Error(only ? `${nameOf(f)}没有 ${only} 这种实现（functions show ${id} 看有哪些）` : gone(f, want, broken));
  if (hit.problem) throw new Error(`${want} 当不了这个功能的实现：${hit.problem}`);
  return hit.plugin;
}
// 换成哪种、用回默认
export async function useImpl(id, impl) {
  const f = functionOf(id), { plugins, broken } = await scanPlugins(), list = implsOf(f, plugins), hit = list.find(x => x.id === impl);
  if (!hit) { const why = broken.find(b => path.basename(b.dir) === impl); throw new Error(`${nameOf(f)}没有 ${impl} 这种实现${why ? `，它用不了：${why.errors.join('；')}` : `（有 ${list.map(x => x.id).join('、')}）`}`); }
  if (hit.problem) throw new Error(`${impl} 当不了这个功能的实现：${hit.problem}`);
  await pick(id, impl);
}
export async function resetImpl(id) { functionOf(id); await pick(id, ''); }

// 插件做出来的素材，另一个插件还处理不处理：refuse 写了的、同一个功能的（不管哪种实现做的）都不再处理
export function refuses(plugin, made, plugins) {
  const fns = id => plugins.find(x => x.id === id)?.functions || [], no = new Set([...(plugin.functions || []), ...(plugin.refuse || []).flatMap(fns)]);
  return (plugin.refuse || []).includes(made) || fns(made).some(x => no.has(x));
}

// —— 列出来给人看 ——
const NEEDS = { ffmpeg: ['FFmpeg', 'GPL / LGPL'], chrome: ['Chrome', ''] };
const needOf = n => {
  const here = n === 'chrome' ? (c => !!c && existsSync(c))(findChrome()) : n.startsWith('tool:') ? existsSync(toolPath(n.slice(5))) : !!which(n);
  return { name: NEEDS[n]?.[0] || n.replace(/^tool:/, ''), en: '', license: NEEDS[n]?.[1] || '', licenseEn: '', size: 0, here, commercial: true };
};
const NOT_FOR_SALE = /非商业|non-?commercial/i;
// 一种实现的全部：用了什么（各自的许可、大小、在不在）、合起来多大、缺什么。here：全在 true、缺了 false、看不出来 null
async function detail(f, x, models) {
  const d = x.plugin || x.tool, uses = [], has = k => uses.some(u => (k.sha256 && u.sha256 === k.sha256) || u.name === k.name);
  const add = u => { if (!has(u)) uses.push(u); };
  let note = '';
  for (const id of d.models || []) {
    const m = models.find(y => y.id === id);
    if (!m) { add({ name: id, en: '', license: '', size: 0, here: false, commercial: true }); continue; }
    const size = await stat(modelPath(m)).then(s => s.size, () => 0);
    add({ name: m.name || id, en: m.en || '', license: m.license, size: m.size || 0, sha256: m.sha256, here: !m.unsupported && size === m.size, commercial: m.commercial === true, model: true });
  }
  try { if (d.feature) for (const u of depsOf(d.feature)) add({ ...u, commercial: !NOT_FOR_SALE.test(u.license), model: !!u.sha256 }); } catch (e) { note = e.message; }
  for (const n of d.needs || []) add(needOf(n));
  const missing = uses.filter(u => u.here === false), known = uses.some(u => u.here != null);
  return {
    id: x.id, by: d.by || d.name, name: d.name || d.by, about: d.about || '', how: d.how || [], speed: d.speed || '', license: d.license || [...new Set(uses.map(u => u.license).filter(Boolean))].join('、'), en: d.en || {},
    uses: uses.map(({ sha256, ...u }) => u), size: uses.reduce((n, u) => n + u.size, 0), commercial: uses.every(u => u.commercial), service: !!d.service,
    here: note ? false : missing.length ? false : known ? true : null, missing: missing.map(u => u.name), problem: x.problem || note,
    own: !!x.plugin && path.resolve(x.plugin.dir).startsWith(path.resolve(ownPlugins()) + path.sep), kind: x.plugin ? 'plugin' : 'tool', ...(d.feature ? { feature: d.feature } : {}), ...(d.usage ? { usage: d.usage } : {}), ...(x.plugin ? { version: x.plugin.version, dir: x.plugin.dir } : {}),
  };
}
// 全部功能：{ categories, functions: [{ …功能表, chosen, own（用户选过）, problem, impls }], broken（放错了用不了的）, error }。only 只看一个
export async function listFunctions(only = '') {
  let error = '', models = [], mine = {};
  const say = e => { error = [error, e.message || e].filter(Boolean).join('；'); };
  try { mine = await picked(); } catch (e) { say(e); }
  try { models = await loadModels(); const own = await ownModels(); if (own.error) say(own.error); } catch (e) { say(e); }
  const { plugins, broken } = await scanPlugins();
  const functions = await Promise.all((only ? [functionOf(only)] : FUNCTIONS).map(async f => {
    const impls = await Promise.all(implsOf(f, plugins).map(x => detail(f, x, models))), chosen = mine[f.id] || f.default, hit = impls.find(x => x.id === chosen), { tools, ...rest } = f;
    return { ...rest, chosen, changed: !!mine[f.id] && mine[f.id] !== f.default, problem: hit ? hit.problem : gone(f, chosen, broken), impls };
  }));
  return { categories: CATEGORIES, functions, broken: broken.map(b => ({ dir: b.dir, errors: b.errors })), ...(error ? { error } : {}) };
}

// —— 命令行 ——
const mb = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n ? `${Math.max(1, Math.round(n / 1e3))} KB` : '');
const stateOf = x => (x.problem ? `用不了：${x.problem}` : x.service ? '在线服务' : x.here === false ? `没装好，缺 ${x.missing.join('、')}` : x.here ? '已装' : '没法自动查');
const line = x => [`${x.id}「${x.by}」`, stateOf(x), mb(x.size), x.commercial ? '' : '不能商用', x.own ? '自己做的' : ''].filter(Boolean).join('，');
export function printList({ categories, functions, broken, error }) {
  const out = [];
  for (const c of categories) {
    out.push(c.name);
    for (const f of functions.filter(x => x.category === c.id)) { const now = f.impls.find(x => x.id === f.chosen); out.push(`  ${f.id}  ${f.name}：${f.problem && !now ? f.problem : line(now)}${f.changed ? '  （用户选的）' : ''}${f.impls.length > 1 ? `  另有 ${f.impls.filter(x => x !== now).map(x => x.id).join('、')}` : ''}`); }
  }
  if (broken.length) { out.push('用不了的插件'); for (const b of broken) out.push(`  ${b.dir}：${b.errors.join('；')}`); }
  if (error) out.push(error);
  return out.join('\n');
}
export function printOne({ functions: [f], error }) {
  const out = [`${f.name}（${f.id}）：${f.about}`];
  if (f.command) out.push(`命令 ${f.command}${f.fixed ? '' : '，单次换一种加 --with <编号>'}`);
  if (f.fixed) out.push(`写在程序里，没有能换的位置：${f.fixed}`);
  if (f.problem) out.push(f.problem);
  for (const x of f.impls) {
    out.push(`${x.id === f.chosen ? '●' : '○'} ${line(x)}${x.id === f.default ? '，默认' : ''}`);
    for (const t of [x.about, x.usage && `怎么跑：${x.usage}`, x.speed && `快慢：${x.speed}`, x.license && `许可：${x.license}`, x.feature && `装法和检查：node templates/vibecut/features/check.mjs show ${x.feature}`, x.dir && `目录：${x.dir}`].filter(Boolean)) out.push(`    ${t}`);
    x.how.forEach((t, i) => out.push(`    ${i + 1}. ${t}`));
    if (x.uses.length) out.push(`    用到 ${x.uses.map(u => [u.name, u.license, mb(u.size), u.here === false ? '没装' : ''].filter(Boolean).join(' ')).join('；')}`);
  }
  if (error) out.push(error);
  return out.join('\n');
}
// functions [show|use|reset] …；回退出码
export async function functionsCommand([what = '', id = '', impl = ''], { json = false, log = t => console.log(t) } = {}) {
  if (!what) { const all = await listFunctions(); log(json ? JSON.stringify(all, null, 2) : printList(all)); return 0; }
  if (!['show', 'use', 'reset'].includes(what) || !id || (what === 'use' && !impl)) throw new Error('functions 后面不写是全部列出来，或写 show <功能>、use <功能> <实现>、reset <功能>');
  if (what === 'use') await useImpl(id, impl);
  if (what === 'reset') await resetImpl(id);
  const one = await listFunctions(id);
  log(json ? JSON.stringify(one.functions[0], null, 2) : printOne(one));
  return 0;
}

// —— 设置页点「更改」：变成用户自己的一句话发给对话，给 Agent 的细节另写 ——
export async function askWords(id, { to = '', lang = 'zh' } = {}) {
  const { functions: [f] } = await listFunctions(id), now = f.impls.find(x => x.id === f.chosen), want = to ? f.impls.find(x => x.id === to) : null, en = lang === 'en';
  if (to && !want) throw new Error(`${nameOf(f)}没有 ${to} 这种实现`);
  const name = en ? f.en.name : f.name, by = x => (en ? x.en.by : '') || x.by;
  const text = en
    ? want ? `Switch “${name}” to ${by(want)}.` : `Change how “${name}” is done${now ? ` (now ${by(now)})` : ''}. Tell me the options and how they differ, and I’ll choose; I may also want it done my own way.`
    : want ? `把「${name}」换成 ${by(want)}。` : `更改「${name}」的实现${now ? `，现在用的是 ${by(now)}` : ''}。先说说能换成哪几种、各有什么不同，我来定；也可能照我说的另做一种。`;
  const cli = `node "${fileURLToPath(new URL('./cli.mjs', import.meta.url))}"`, docs = fileURLToPath(new URL('../../docs/functions.md', import.meta.url));
  const note = [
    `用户在剪辑的功能页点了「${want ? '换成它' : '更改'}」。功能编号 ${f.id}（${f.name}：${f.about}）。`,
    `现在用：${now ? line(now) : f.problem}`,
    `能选的：${f.impls.map(x => `${line(x)}${x.id === f.default ? '，默认' : ''}`).join('；')}`,
    `看详情：${cli} functions show ${f.id}`,
    ...(f.fixed ? [`这一项写在程序里，没有能直接换的位置：${f.fixed}。先跟用户说清楚，问他想改成什么样；要改剪辑程序的，照「CatBox 自身的问题」那条规矩派给负责剪辑模板的对话，不在这条视频里改。`] : [
      `换一种：${cli} functions use ${f.id} <编号>；用回默认：${cli} functions reset ${f.id}。选择对全部视频生效；已经做过的不受影响，不用重做，除非用户要。`,
      `照用户的想法另做一种：放 ${path.join(ownPlugins(), '<编号>')}，做法先读 ${docs}「自己做一种」；不改自带的插件。`,
      `没装的照功能清单的 setup 装，要下大文件先告诉用户多大。`,
      f.apply ? `换完怎么验：在这条视频里挑一小段跑一次 ${f.id} 命令（或先用 --with <编号> 试，不改选择），给用户听或看，认可了再定；不合适就换回去。` : '换完怎么验：照新的做法出一小段样品给用户听或看，认可了再定。',
    ]),
  ].join('\n');
  return { text, note };
}

// —— 页面的接口：GET /edit/cut/functions 列出来；POST /edit/cut/functions/ask { function, to?, file?, id?, lang? } 把「更改」发给对话 ——
// ask({ file, id, text, note }) 由调用的服务给：回 { sent: true, busy } 或 { why }（none 没有对话、failed 没发出去）；不给就是没有对话的地方（单独用的剪辑服务），把话交回页面让用户自己贴给 Agent
export async function handleFunctions({ req, url, send, body, ask = null }) {
  if (url.pathname === '/edit/cut/functions' && req.method === 'GET') { send(200, await listFunctions()); return true; }
  if (url.pathname !== '/edit/cut/functions/ask' || req.method !== 'POST') return false;
  const got = await body() || {};
  let words;
  try { words = await askWords(String(got.function || ''), { to: String(got.to || ''), lang: got.lang === 'en' ? 'en' : 'zh' }); } catch (e) { send(404, { error: e.message }); return true; }
  const r = ask ? await ask({ file: String(got.file || ''), id: String(got.id || ''), ...words }) : { why: 'none' };
  if (r.sent) send(200, { ok: true, busy: !!r.busy });
  else send(r.why === 'none' ? 409 : 502, { why: r.why, ...(r.why === 'none' ? { words: `${words.text}\n\n${words.note}` } : {}) });
  return true;
}
