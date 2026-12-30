// 工程里的 HTML 动画：规范见 engine/GRAPHICS.md。这里是纯函数（时间、画幅、参数、动作安排怎么算），浏览器和 Node 都能用。
import { videoTracksBottomUp } from './render.mjs';

export const KIND = 'OGraf';
export const SCHEMA_V1 = 'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json';
export const isGraphic = m => !!m?.graphic;

// 包、图片在工程目录里的地址：解开百分号、整理以后还要在 graphics/ 里面。不合规矩的回 null
export function safeUrl(url) {
  if (typeof url !== 'string' || /[\\\0?#]/.test(url)) return null;
  let parts;
  try { parts = url.split('/').map(decodeURIComponent); } catch { return null; }
  if (parts[0] !== 'graphics' || parts.length < 3 || parts.some(x => !x || x === '.' || x === '..' || /[/\\:\0]/.test(x))) return null;
  return parts;
}
export const FILE_URL = /^graphics\/files\/[0-9a-f]{12}\.[a-z0-9]{1,5}$/;

// —— 时间 ——
// 片段第 k 帧画动画的哪一刻（毫秒，不取整）
export function timestampAt(p, c, k) {
  const ms = 1000 * (c.in + (c.freeze ? 0 : k * c.speed)) / p.fps, own = graphicSpec(p.media[c.media]?.requirements, p)?.fps;
  return own && own !== p.fps ? Math.floor(ms * own / 1000 + 1e-6) * 1000 / own : ms;   // 动画要别的帧率的，落到它自己的帧上
}
// 源里走了 k 帧（时间轴上的）是多少：动画不取整，别的素材按整帧
export const sourceStep = (p, c, k) => isGraphic(p.media[c.media]) ? k * c.speed : Math.round(k * c.speed);

const stepDuration = d => { const list = Array.isArray(d?.steps) ? d.steps : []; return (list.find(s => s.step === 0) || list.find(s => s.step == null) || d)?.duration; };
const durationOf = (manifest, type) => { const d = (manifest.actionDurations || []).find(x => x.type === type); return type === 'playAction' ? stepDuration(d) : d?.duration; };
export const DEFAULT_SECONDS = 5;
// 建片段时没给长度的：几帧
export function defaultFrames(manifest, fps) {
  const ms = manifest.stepCount === 0 ? durationOf(manifest, 'playAction') : 0;
  return Math.max(1, ms > 0 ? Math.ceil(ms * fps / 1000 - 1e-6) : Math.round(DEFAULT_SECONDS * fps));
}
// 建片段时没给动作安排的
export function defaultSchedule(manifest, frames, fps) {
  const out = [{ timestamp: 0, action: { type: 'playAction', params: {} } }], stop = durationOf(manifest, 'stopAction');
  if (manifest.stepCount !== 0 && stop >= 0) out.push({ timestamp: Math.max(0, frames * 1000 / fps - stop), action: { type: 'stopAction', params: {} } });
  return out;
}
// 从素材栏拖进时间轴（或 add 没给）的：用加进工程时记的长度、参数、动作安排（fresh），退场挪到末尾
export function fillFresh(p, item) {
  const m = p.media[item.media], f = m?.fresh || { frames: Math.round(DEFAULT_SECONDS * p.fps), data: {}, schedule: [{ timestamp: 0, action: { type: 'playAction', params: {} } }] };
  if (!isGraphic(m)) return item;
  const props = { ...item.props }, own = !props.schedule, duration = item.duration ?? f.frames;
  props.data ??= structuredClone(f.data); props.schedule ??= structuredClone(f.schedule);
  const c = { ...item, kind: 'video', duration, speed: item.speed ?? 1, props };
  if (own && item.in == null) holdMore(p, c, duration - f.frames);
  return { ...item, duration, props: c.props };
}
// 右边拉长（正）或缩短（负）了 frames 帧：最后的退场跟着挪，最早到前一个动作那里
export function holdMore(p, c, frames) {
  const list = c.props.schedule;
  if (!isGraphic(p.media[c.media]) || c.freeze || !Array.isArray(list) || list.at(-1)?.action?.type !== 'stopAction') return;   // 存的时候就按时间排好了（checkInputs 把关）
  const last = list.at(-1), floor = Math.max(0, ...list.slice(0, -1).map(x => x.timestamp));
  c.props = { ...c.props, schedule: [...list.slice(0, -1), { ...last, timestamp: Math.max(floor, last.timestamp + 1000 * frames * c.speed / p.fps) }] };
}

// 这一段画不了的原因（读写时原样留着，不出错的画面）；画得了的回 ''
export function graphicProblem(p, c) {
  if (!isGraphic(p.media[c.media])) return '';
  if (!(c.speed > 0)) return '倒放的动画画不了';
  const odd = (c.extra?.effects || []).filter(e => e?.enabled !== false && /^(?:LinearTimeWarp|FreezeFrame|TimeEffect)\./.test(e?.OTIO_SCHEMA || ''));
  if (odd.length) return odd.length === 1 && odd[0].time_scalar < 0 ? '倒放的动画画不了' : '叠了好几个变速、或者变速曲线的动画画不了';
  return '';
}

// —— 参数 ——
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// 只认 #/… 这种指路的写法，别的（$anchor）算找不到
const pointer = (root, frag) => (frag && !frag.startsWith('/')) ? undefined : frag.split('/').slice(1).reduce((x, k) => x?.[decodeURIComponent(k).replaceAll('~1', '/').replaceAll('~0', '~')], root);
// 一处 schema 摊开：连同它 $ref 到的（同一份清单里的）、allOf 里的；every 时 anyOf、oneOf、then、else 里的也算
function spread(schema, root, every, seen = new Set()) {
  if (!isObj(schema) || seen.has(schema)) return [];
  seen.add(schema);
  const next = [...(typeof schema.$ref === 'string' && schema.$ref.startsWith('#') ? [pointer(root, schema.$ref.slice(1))] : []), ...(schema.allOf || []), ...(every ? [...(schema.anyOf || []), ...(schema.oneOf || []), schema.then, schema.else] : [])];
  return [schema, ...next.flatMap(s => spread(s, root, every, seen))];
}
// 清单 schema 里的默认值：对象逐层，数组整个
export function defaultsOf(schema, root = schema, up = []) {
  if (up.includes(schema)) return undefined;   // 自己套自己的到这为止
  const all = spread(schema, root, false), own = all.find(s => s.default !== undefined)?.default, out = isObj(own) ? structuredClone(own) : {};
  if (own !== undefined && !isObj(own)) return structuredClone(own);
  for (const s of all) for (const [k, v] of Object.entries(s.properties || {})) if (out[k] === undefined) { const d = defaultsOf(v, root, [...up, schema]); if (d !== undefined) out[k] = d; }
  return Object.keys(out).length || own !== undefined ? out : undefined;
}
// 用给的盖默认的：对象逐层，别的整个换
export function mergeData(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = mergeData(base[k], v);
  return out;
}
// 把 schema 里是文件路径的值换一遍（fn 可以是 async），回新的一份
export async function mapFiles(schema, value, fn, root = schema) {
  const all = spread(schema, root, true);
  if (typeof value === 'string') return value && all.some(s => /^file-path(?:\/|$)/.test(s.gddType || '')) ? fn(value) : value;
  const into = (list, v) => mapFiles({ allOf: list.filter(isObj) }, v, fn, root);
  if (Array.isArray(value)) return Promise.all(value.map((v, i) => into(all.map(s => (i < (s.prefixItems?.length || 0) ? s.prefixItems[i] : s.items)), v)));
  if (!isObj(value)) return value;
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await into(all.flatMap(s => {
    const own = [s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : null, ...Object.entries(s.patternProperties || {}).filter(([re]) => new RegExp(re, 'u').test(k)).map(x => x[1])].filter(isObj);
    return own.length ? own : [s.additionalProperties];
  }), v)])));
}
// 参数和动作安排里的都换
export async function mapAllFiles(manifest, { data, schedule }, fn) {
  const action = async a => a.type === 'updateAction' ? { ...a, params: { ...a.params, data: await mapFiles(manifest.schema, a.params?.data, fn) } }
    : a.type === 'customAction' ? { ...a, params: { ...a.params, payload: await mapFiles((manifest.customActions || []).find(x => x.id === a.params?.id)?.schema, a.params?.payload, fn) } } : a;
  return { data: await mapFiles(manifest.schema, data, fn), schedule: await Promise.all((schedule || []).map(async x => ({ ...x, action: await action(x.action) }))) };
}
// 工程里存着的（图片已经是 graphics/files/ 的地址）里提到的图片
export function filesIn(value, out = new Set()) {
  if (typeof value === 'string') { if (FILE_URL.test(value)) out.add(value); } else if (value && typeof value === 'object') for (const v of Object.values(value)) filesIn(v, out);
  return out;
}
export function swapFiles(value, map) {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map(v => swapFiles(v, map));
  return isObj(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swapFiles(v, map)])) : value;
}

// —— JSON Schema：用到的那部分（清单、参数都拿它验） ——
// refs：地址 → 别处的 schema。回问题的清单，空的是没问题
const UNKNOWN = ['unevaluatedProperties', 'unevaluatedItems', 'dependentSchemas', 'dependencies', 'additionalItems', '$dynamicRef', '$recursiveRef'];
export function validate(schema, value, { refs = new Map(), at = '', root = schema, via = [] } = {}) {
  if (via.includes(schema)) return [];   // $ref 绕回自己，验的还是同一个值：没有新的可验
  const bad = [], say = why => { bad.push(`${at || '整个'}：${why}`); };
  const sub = (s, v, where) => validate(s, v, { refs, at: where, root });
  if (schema === true || schema == null) return bad;
  if (schema === false) { say('不该有'); return bad; }
  if (schema.$ref) {
    const [file, frag] = String(schema.$ref).split('#'), target = file ? refs.get(file) : root, to = target && frag ? pointer(target, frag) : target;
    if (to === undefined) say(`清单里的 $ref 找不到：${schema.$ref}`); else bad.push(...validate(to, value, { refs, at, root: target, via: [...via, schema] }));
  }
  // 没做的写法不当成通过
  for (const k of UNKNOWN) if (k in schema) say(`清单用了这里验不了的写法 ${k}`);
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (schema.type) {
    const ok = [].concat(schema.type).some(t => t === kind || (t === 'integer' && Number.isInteger(value)));
    if (!ok) { say(`要是 ${[].concat(schema.type).join(' 或 ')}`); return bad; }
  }
  const sorted = v => (Array.isArray(v) ? v.map(sorted) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v), same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  if ('const' in schema && !same(schema.const, value)) say(`只能是 ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some(x => same(x, value))) say(`只能是 ${schema.enum.map(x => JSON.stringify(x)).join('、')}`);
  if (kind === 'number') {
    if (value < schema.minimum) say(`不小于 ${schema.minimum}`);
    if (value > schema.maximum) say(`不大于 ${schema.maximum}`);
    if (value <= schema.exclusiveMinimum) say(`大于 ${schema.exclusiveMinimum}`);
    if (value >= schema.exclusiveMaximum) say(`小于 ${schema.exclusiveMaximum}`);
    if (schema.multipleOf > 0) { const n = value / schema.multipleOf; if (Math.abs(n - Math.round(n)) > 1e-9 * Math.max(1, Math.abs(n))) say(`要是 ${schema.multipleOf} 的倍数`); }
  }
  if (kind === 'string') {
    if ([...value].length < schema.minLength) say(`至少 ${schema.minLength} 个字`);
    if ([...value].length > schema.maxLength) say(`最多 ${schema.maxLength} 个字`);
    if (schema.pattern) { let re = null; try { re = new RegExp(schema.pattern, 'u'); } catch { say(`清单里的 pattern 写得不对：${schema.pattern}`); } if (re && !re.test(value)) say(`不合 ${schema.pattern}`); }
  }
  if (kind === 'array') {
    if (value.length < schema.minItems) say(`至少 ${schema.minItems} 项`);
    if (value.length > schema.maxItems) say(`最多 ${schema.maxItems} 项`);
    if (schema.uniqueItems && value.some((v, i) => value.slice(0, i).some(x => same(x, v)))) say('有重复的');
    const first = schema.prefixItems || [];
    value.forEach((v, i) => { const s = i < first.length ? first[i] : schema.items; if (s != null) bad.push(...sub(s, v, `${at}[${i}]`)); });
    if (schema.contains != null) { const n = value.filter(v => !sub(schema.contains, v, at).length).length; if (n < (schema.minContains ?? 1) || n > (schema.maxContains ?? Infinity)) say('合要求的项数不对'); }
  }
  if (kind === 'object') {
    for (const k of schema.required || []) if (!Object.hasOwn(value, k)) say(`缺 ${k}`);
    for (const [k, list] of Object.entries(schema.dependentRequired || {})) if (Object.hasOwn(value, k)) for (const x of list) if (!Object.hasOwn(value, x)) say(`有 ${k} 就要有 ${x}`);
    const size = Object.keys(value).length;
    if (size < schema.minProperties) say(`至少 ${schema.minProperties} 样`);
    if (size > schema.maxProperties) say(`最多 ${schema.maxProperties} 样`);
    if (schema.propertyNames != null) for (const k of Object.keys(value)) bad.push(...sub(schema.propertyNames, k, `${at ? `${at}.` : ''}${k} 这个名字`));
    for (const [k, v] of Object.entries(value)) {
      const where = at ? `${at}.${k}` : k, own = schema.properties && Object.hasOwn(schema.properties, k), pats = Object.entries(schema.patternProperties || {}).filter(([re]) => new RegExp(re, 'u').test(k));
      if (own) bad.push(...sub(schema.properties[k], v, where));
      for (const [, s] of pats) bad.push(...sub(s, v, where));
      if (!own && !pats.length && schema.additionalProperties != null) { if (schema.additionalProperties === false) bad.push(`${where}：不认识`); else bad.push(...sub(schema.additionalProperties, v, where)); }
    }
  }
  for (const s of schema.allOf || []) bad.push(...validate(s, value, { refs, at, root, via: [...via, schema] }));
  const fits = list => list.filter(s => !validate(s, value, { refs, at, root, via: [...via, schema] }).length).length;
  if (schema.anyOf && !fits(schema.anyOf)) say('哪一种写法都不合');
  if (schema.oneOf && fits(schema.oneOf) !== 1) say('要正好合其中一种写法');
  if (schema.not && !validate(schema.not, value, { refs, at, root, via: [...via, schema] }).length) say('不能这样写');
  if (schema.if) { const s = validate(schema.if, value, { refs, at, root, via: [...via, schema] }).length ? schema.else : schema.then; if (s) bad.push(...validate(s, value, { refs, at, root, via: [...via, schema] })); }
  return bad;
}
// 只给一部分也行的 schema：一层层去掉「必须有」
const partial = s => (Array.isArray(s) ? s.map(partial) : isObj(s) ? Object.fromEntries(Object.entries(s).filter(([k, v]) => !(k === 'required' && Array.isArray(v))).map(([k, v]) => [k, ['default', 'enum', 'const'].includes(k) ? v : partial(v)])) : s);
// 参数和动作安排合不合这份清单：回问题的清单
export function checkInputs(manifest, { data, schedule }) {
  const bad = manifest.schema ? validate(manifest.schema, data ?? {}).map(x => `参数 ${x}`) : [];
  if (!Array.isArray(schedule)) return [...bad, '动作安排要是一个数组'];
  schedule.forEach((x, i) => {
    const where = `动作安排第 ${i + 1} 项`, a = x?.action;
    if (!(Number.isFinite(x?.timestamp) && x.timestamp >= 0)) bad.push(`${where} 的时间不对`);
    if (i && x?.timestamp < schedule[i - 1]?.timestamp) bad.push(`${where} 的时间比前一项早`);
    if (!['playAction', 'updateAction', 'stopAction', 'customAction'].includes(a?.type)) bad.push(`${where} 没有这种动作：${a?.type}`);
    if (a?.type === 'updateAction' && manifest.schema) bad.push(...validate(partial(manifest.schema), a.params?.data ?? {}).map(y => `${where} ${y}`));   // 更新可以只给一部分
    if (a?.type === 'customAction') { const c = (manifest.customActions || []).find(y => y.id === a.params?.id); if (!c) bad.push(`${where} 用的动作没有了：${a.params?.id}`); else if (c.schema) bad.push(...validate(c.schema, a.params?.payload).map(y => `${where} ${y}`)); }
  });
  return bad;
}

// —— 画多大 ——
const fitsNumber = (c, v) => !c || ((c.exact === undefined || c.exact === v) && !(v < c.min) && !(v > c.max));
const clampSide = (c, v) => { if (!c) return v; if (c.exact !== undefined) return c.exact; return Math.min(c.max ?? Infinity, Math.max(c.min ?? 0, c.ideal ?? v)); };
// 照工程和清单的 renderRequirements 定按多大、每秒几帧画：{ width, height, fps }；必须联网的回 null。一条全满足的就照工程；不然取第一条能凑的
export function graphicSpec(requirements, p) {
  const same = { width: p.width, height: p.height, fps: p.fps }, list = (requirements || []).filter(r => r.accessToPublicInternet?.exact !== true);
  if (!requirements?.length || list.some(r => fitsNumber(r.resolution?.width, p.width) && fitsNumber(r.resolution?.height, p.height) && fitsNumber(r.frameRate, p.fps))) return same;
  if (!list.length) return null;
  const { resolution, frameRate } = list[0];
  return { width: Math.round(clampSide(resolution?.width, p.width)), height: Math.round(clampSide(resolution?.height, p.height)), fps: clampSide(frameRate, p.fps) };
}
// 浏览器版本够不够：chrome 是 Chromium 的大版本（0 是不知道、不是 Chromium）
export function engineOk(requirements, chrome) {
  const list = (requirements || []).filter(r => r.accessToPublicInternet?.exact !== true), need = list.filter(r => r.engine?.length);
  if (!requirements?.length || need.length < list.length) return true;
  return need.some(r => r.engine.some(e => { const v = e.version || {}, n = x => parseInt(x, 10); return /^(?:cef|chrom|blink)/i.test(e.type) && chrome > 0 && !(chrome < n(v.min)) && !(chrome > n(v.max)) && (v.exact === undefined || chrome === n(v.exact)); }));
}

// —— 哪一端画 ——
const shown = p => c => c.enabled && c.media && (c.kind === 'video' || c.kind === 'image');
// 画面能不能交给放的那一端现画（手机的预览）：动画上面没有压着别的视频、图片。回只剩动画和字的工程；没有动画的、叠不对的回 null
export function liveOf(p) {
  const up = videoTracksBottomUp(p).filter(t => !t.hidden).map(t => t.items.filter(shown(p)));
  const g = c => isGraphic(p.media[c.media]);
  if (!up.some(l => l.some(g))) return null;
  for (const [i, list] of up.entries()) for (const c of list.filter(g)) for (const x of up.slice(i + 1).flat()) if (!g(x) && x.start < c.start + c.duration && c.start < x.start + x.duration) return null;
  return { fps: p.fps, width: p.width, height: p.height, media: Object.fromEntries(Object.entries(p.media).filter(([, m]) => isGraphic(m))),
    tracks: p.tracks.filter(t => t.type === 'text' || t.type === 'video').map(t => ({ ...t, items: t.items.filter(c => t.type === 'text' || g(c)) })) };
}
