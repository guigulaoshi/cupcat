// 剪辑插件口的规矩（纯函数，浏览器和 Node 都能用）：plugin.json 怎么写、参数怎么取、插件交回来的操作怎么验了再收。
//
// 一个插件一个目录，目录里一份 plugin.json：
//   { id, name（给人看的名字，没有就用 id）, version, apiVersion（照 API_VERSION）, kind, entry（目录里的入口文件）, params, models?, license, ... }
//   kind 两种：
//   tool 工具：Agent 自己跑的脚本（念稿、听写这类不直接改片段的），usage 写命令怎么跑，宿主只登记、不跑它；
//   process 处理：entry 是脚本，子进程跑（.mjs/.js 用 node、.py 用 python（Windows）或 python3、别的直接执行）。标准输入读一个 JSON，往标准输出最后一行写一个 JSON：
//     读到 { input（要处理的文件）, work（工作目录，文件做在这里）, params, models: { 模型编号: 路径 }, fps, range?: { from, seconds }, project? }
//     写回 { files?: { 名字: 工作目录里的文件 }, data?: …, ops?: [改工程的操作…] }
//     另写：input 处理什么——clip 是片段的素材（一个素材只做一遍）、range 是片段用到的那一截素材、mix 是成片的声音、project 是整个工程（不给文件）；
//           audio { rate, stereo }：宿主先把声音解成这样的 wav 再给它（input 是 clip、mix 时）；
//           words：写 true，宿主先把声音逐字听写一遍（tools/listen.mjs），连同每个字的起止一起给它：words [{ from, to, text }]（毫秒）（input 是 clip 时）；
//           apply 结果怎么用——sound 片段的声音换成 files 里的一份、picture 片段的画面换成 files.video、beats 把 data.beats（秒）记成节拍、
//                 captions 把 data.words（[{ from, to, text }]，毫秒）断成字幕、ops 照它交回的操作做；
//           outputs { 文件名字: 给人看的名字 }（sound 有几份时用，比如人声、伴奏，第一份是默认的）；
//           badge：做出来的素材在片段上显示的角标（抠像这类看得出来的写，降噪这类不写）；
//           moves：换画面的插件挪过画面里的位置（防抖、裁画幅）写 true：做出来的当一份新素材，不沿用原片上挡脸的位置，原片找过脸的要在新的上重找；
//           refuse：[插件编号]，这些插件做出来的素材不再给它处理。
//   params：{ 参数名: { type, default, min?, max?, options?, name? } }，type 是 float、int、bool、string；options 是只能填的几个值。
//   models：要用的模型编号（engine/models.json 里的），用之前宿主查好、没有就下。license：许可证名，收进来的都要能商用。
//   是某个功能（engine/functions.json，降噪、抠像这些）的一种实现时另写，设置页和 cli.mjs functions 照它列：
//     functions：[功能编号]；by：用的是什么（给人看的，没写用 name）；how：[怎么做的，一步一句]；speed：快慢；feature：功能清单 features/registry.json 里的编号（依赖和装法从那里取）；
//     needs：还要哪些东西在（命令名、chrome、tool:<工具名/路径>）；en：{ name, by, about, how, speed }。
//     同一个功能的几种实现做出来的素材互相不再处理，refuse 里写了一种就算写了那个功能的全部。
//
// 插件不直接写工程：做出来的新素材由宿主登记进素材表，改工程的操作（core/ops.mjs 的）由 applyPatch 在一份拷贝上一步步做，做完查格式、不变量和 OTIO 往返，
// 哪一条不过整串不收、工程不变；过了算一步（界面里能撤销）。插件自己的数据只能用 pluginData 写自己编号那一格（工程的 plugins.<编号>）。
// 插件没了：它写的数据、做的素材都留着。
import { apply } from './ops.mjs';
import { check, roundTrip } from './invariants.mjs';
import { EditError } from './model.mjs';

export const API_VERSION = 1;
export const KINDS = ['process', 'tool'];
export const PARAM_TYPES = { float: 1, int: 1, bool: 1, string: 1 };
export const INPUTS = ['clip', 'range', 'mix', 'project'];
export const APPLIES = ['sound', 'picture', 'beats', 'captions', 'ops'];

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const ID = /^[A-Za-z0-9][\w.-]{0,79}$/;
// 目录里的相对路径：不许往上跳、不许绝对路径
export const safeRel = f => typeof f === 'string' && !!f && !f.startsWith('/') && !f.includes('\\') && f.split('/').every(x => x && x !== '..' && x !== '.');

// 插件交回来的东西不对：整串不收
export class PluginError extends Error {}

// 一个参数的值合不合它的类型
function valueOk(type, v) {
  if (type === 'bool') return typeof v === 'boolean';
  if (type === 'string') return typeof v === 'string';
  return type === 'int' ? Number.isInteger(v) : Number.isFinite(v);
}

// plugin.json 的毛病，回一串，空的就是没毛病
export function checkManifest(m) {
  const out = [], say = t => out.push(t);
  if (!isObj(m)) return ['plugin.json 不是一个对象'];
  if (typeof m.id !== 'string' || !ID.test(m.id)) say('id 要是字母数字开头、只含字母数字和 . _ - 的一串');
  if (m.name != null && typeof m.name !== 'string') say('name 要是文字');
  if (typeof m.version !== 'string' || !m.version) say('没写 version');
  if (!Number.isInteger(m.apiVersion)) say('没写 apiVersion');
  else if (m.apiVersion > API_VERSION) say(`要的接口版本 ${m.apiVersion} 比这一版剪辑的 ${API_VERSION} 新`);
  if (!KINDS.includes(m.kind)) say(`kind 只认 ${KINDS.join('、')}`);
  if (!safeRel(m.entry)) say('entry 要是插件目录里的文件');
  if (typeof m.license !== 'string' || !m.license) say('没写 license');
  if (m.params != null && !isObj(m.params)) say('params 要是对象');
  for (const [k, d] of Object.entries(isObj(m.params) ? m.params : {})) {
    if (!/^[A-Za-z_]\w*$/.test(k)) { say(`参数名 ${k} 不对`); continue; }
    if (!isObj(d) || !PARAM_TYPES[d.type]) { say(`参数 ${k} 的 type 不认识`); continue; }
    if (!valueOk(d.type, d.default)) say(`参数 ${k} 的 default 不是 ${d.type}`);
    if (d.options != null && !(Array.isArray(d.options) && d.options.includes(d.default))) say(`参数 ${k} 的 options 要是一串值，default 在里面`);
  }
  if (m.models != null && !(Array.isArray(m.models) && m.models.every(x => typeof x === 'string'))) say('models 要是模型编号的数组');
  for (const k of ['functions', 'how', 'needs']) if (m[k] != null && !(Array.isArray(m[k]) && m[k].every(x => typeof x === 'string' && x))) say(`${k} 要是文字的数组`);
  for (const k of ['by', 'speed', 'feature', 'about', 'usage']) if (m[k] != null && typeof m[k] !== 'string') say(`${k} 要是文字`);
  if (m.en != null && !isObj(m.en)) say('en 要是对象');
  if (m.kind === 'tool' && !m.usage) say('工具要写 usage（命令怎么跑）');
  if (m.kind === 'process') {
    if (!INPUTS.includes(m.input)) say(`input 只认 ${INPUTS.join('、')}`);
    if (!APPLIES.includes(m.apply)) say(`apply 只认 ${APPLIES.join('、')}`);
    if (m.audio != null && !(isObj(m.audio) && (m.audio.rate == null || Number.isInteger(m.audio.rate)) && (m.audio.stereo == null || typeof m.audio.stereo === 'boolean'))) say('audio 要写 { rate?: 采样率, stereo?: 是否双声道 }');
    if (m.words != null && (typeof m.words !== 'boolean' || (m.words && m.input !== 'clip'))) say('words 要是 true 或 false，input 是 clip 才能要');
    if (m.outputs != null && !(isObj(m.outputs) && Object.keys(m.outputs).length && Object.entries(m.outputs).every(([k, v]) => /^\w+$/.test(k) && typeof v === 'string'))) say('outputs 要写 { 文件名字: 给人看的名字 }');
    if (m.badge != null && (typeof m.badge !== 'string' || !m.badge)) say('badge 要是文字');
    if (m.moves != null && typeof m.moves !== 'boolean') say('moves 要是 true 或 false');
    if (m.refuse != null && !(Array.isArray(m.refuse) && m.refuse.every(x => typeof x === 'string'))) say('refuse 要是插件编号的数组');
    if ((m.apply === 'sound' || m.apply === 'picture') && !['clip', 'range'].includes(m.input)) say('换声音、换画面的插件 input 要是 clip 或 range');
  }
  return out;
}

// 参数：没给的用默认值，给了的要合类型、在 min～max 里，不认识的参数名不收
export function paramValues(m, given = {}) {
  if (!isObj(given)) throw new EditError('参数要是对象');
  const spec = m.params || {}, out = {};
  for (const k of Object.keys(given)) if (!Object.hasOwn(spec, k)) throw new EditError(`插件 ${m.id} 没有参数 ${k}`);
  for (const [k, d] of Object.entries(spec)) {
    const v = Object.hasOwn(given, k) ? given[k] : d.default;
    if (!valueOk(d.type, v)) throw new EditError(`参数 ${k} 要是 ${d.type}`);
    if (d.options && !d.options.includes(v)) throw new EditError(`参数 ${k} 只能是 ${d.options.join('、')}`);
    const each = Array.isArray(v) ? v : [v];
    if ((d.min != null && each.some(x => x < d.min)) || (d.max != null && each.some(x => x > d.max))) throw new EditError(`参数 ${k} 要在 ${d.min ?? '…'} 到 ${d.max ?? '…'} 之间`);
    out[k] = v;
  }
  return out;
}

// 收插件交回来的一串操作：回 { project, results }；哪里不对抛 PluginError，原工程不动
export function applyPatch(p, ops, plugin) {
  if (!Array.isArray(ops)) throw new PluginError(`插件 ${plugin} 交回来的不是一串操作`);
  let q = p;
  const results = [];
  for (const [i, op] of ops.entries()) {
    if (!isObj(op)) throw new PluginError(`插件 ${plugin} 的第 ${i + 1} 步不是操作`);
    if (op.type === 'pluginData' && op.id !== plugin) throw new PluginError(`插件 ${plugin} 只能写自己的数据（plugins.${plugin}），不能写 ${op.id}`);
    try { const r = apply(q, op); q = r.project; results.push(r.result); } catch (e) {
      if (e instanceof EditError) throw new PluginError(`插件 ${plugin} 的第 ${i + 1} 步（${op.type}）做不成：${e.message}`);
      throw new PluginError(`插件 ${plugin} 的第 ${i + 1} 步（${op.type}）出错：${e.message}`);
    }
  }
  const bad = [...check(q), ...roundTrip(q)];
  if (bad.length) throw new PluginError(`插件 ${plugin} 改出来的工程不合规：${bad.slice(0, 3).join('；')}`);
  return { project: q, results };
}
