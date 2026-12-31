// HTML 动画（规范见 engine/GRAPHICS.md）在电脑上要做的：
//   scaffold 给普通网页配清单和外壳；readPackage 读包、核对清单、算指纹；store 把包、图片复制进工程的 graphics/（按指纹，之后不变）；
//   check 检查画面是不是只由参数、动作安排和时间决定；bake 导出时逐帧截成带透明的视频。
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCHEMA_V1, FILE_URL, checkInputs, engineOk, graphicProblem, mapFiles, defaultFrames, defaultSchedule, defaultsOf, filesIn, graphicSpec, isGraphic, mapAllFiles, mergeData, safeUrl, swapFiles, timestampAt, validate } from '../core/graphics.mjs';
import { HOST_VERSION, characteristicsOf } from '../core/graphic-host.mjs';
import { graphicPath } from '../serve.mjs';
import { geometry, videoClips } from '../core/render.mjs';
import { allItems, findItem } from '../core/model.mjs';
import { apply } from '../core/ops.mjs';
import { needsCover, spread } from '../core/decor.mjs';
import { edit, readDoc, writeDoc } from '../store.mjs';
import { claim, sweepOld } from './cached.mjs';
import { BIG, canShrink, smallOf } from './small-images.mjs';
import { openPage } from './chrome.mjs';
import { dropWork, workDir, works } from './plugins.mjs';
import { ffmpeg } from './stall.mjs';
import { fileOf, renameRetry } from './portable.mjs';

const OGRAF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ograf');
const refs = new Map(['graphics/schema', 'lib/action', 'lib/constraints/boolean', 'lib/constraints/number', 'lib/constraints/string', 'gdd/object', 'gdd/gdd-types', 'gdd/basic-types']
  .map(n => [`https://ograf.ebu.io/v1/specification/json-schemas/${n}.json`, JSON.parse(readFileSync(path.join(OGRAF, 'v1', `${n}.json`), 'utf8'))]));
// OGraf 引用 JSON Schema 自己的规范来管参数说明的写法：只核对会用到的那几样
const strings = { type: 'array', items: { type: 'string' } }, self = { $ref: '#' }, group = { type: 'object', additionalProperties: self }, list = { type: 'array', items: self };
refs.set('https://json-schema.org/draft/2020-12/schema', { type: ['object', 'boolean'], properties: { type: { type: ['string', 'array'] }, properties: group, patternProperties: group, $defs: group, additionalProperties: self, propertyNames: self, items: self, contains: self, not: self, if: self, then: self, else: self,
  prefixItems: list, allOf: list, anyOf: list, oneOf: list, enum: { type: 'array' }, required: strings, dependentRequired: { type: 'object', additionalProperties: strings }, $ref: { type: 'string' }, pattern: { type: 'string' }, multipleOf: { type: 'number', exclusiveMinimum: 0 } } });
const MAX_FILES = 2000, MAX_BYTES = 100 << 20, LOAD_MS = 20000, FRAME_MS = 10000;
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain' };
const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif'];
const sha = data => createHash('sha256').update(data).digest('hex');
const mimeOf = f => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';
const dataUrl = (type, body) => `data:${type};base64,${Buffer.from(body).toString('base64')}`;

// —— 包 ——
// 普通网页目录：配上清单和外壳（已经有清单的不动）。hold：有进场、停留、退场的（人名条、进度条），exit 是退场多少秒
export async function scaffold(dir, { name = '', seconds = 0, exit = null, schema = null } = {}) {
  const at = path.resolve(dir), have = (await readdir(at)).find(n => n.endsWith('.ograf.json'));
  if (have) return path.join(at, have);
  if (!existsSync(path.join(at, 'index.html'))) throw new Error(`${dir} 里没有 index.html，也没有 *.ograf.json`);
  const base = path.basename(at), slug = base.normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'graphic';
  const manifest = { $schema: SCHEMA_V1, id: `catbox-${slug}-${createHash('sha256').update(`${at}${Date.now()}`).digest('hex').slice(0, 8)}`, version: '1', name: name || base, main: 'graphic.mjs', supportsRealTime: false, supportsNonRealTime: true,
    stepCount: exit == null ? 0 : 1, actionDurations: exit == null ? (seconds > 0 ? [{ type: 'playAction', duration: Math.round(seconds * 1000) }] : []) : [{ type: 'stopAction', duration: Math.round(exit * 1000) }], schema: schema || { type: 'object', properties: {} } };
  await copyFile(path.join(OGRAF, 'graphic.mjs'), path.join(at, 'graphic.mjs'));
  const file = path.join(at, `${slug}.ograf.json`);
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return file;
}

async function filesOf(dir) {
  const out = [], walk = async rel => {
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'Thumbs.db' || e.name === 'desktop.ini') continue;
      const to = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw new Error(`动画包里不能有符号链接：${to}`);
      if (e.isDirectory()) await walk(to); else if (e.isFile()) out.push(to);
      if (out.length > MAX_FILES) throw new Error(`动画包里的文件太多（最多 ${MAX_FILES} 个）：只放动画用到的`);
    }
  };
  await walk('');
  return out;
}

// 读一个包：src 是目录或清单。回 { dir, file（清单在包里的名字）, manifest, files, hash }
export async function readPackage(src) {
  const at = path.resolve(src), dir = (await stat(at).catch(() => { throw new Error(`没有这个动画：${src}`); })).isDirectory() ? at : path.dirname(at);
  const files = await filesOf(dir), found = files.filter(f => f.endsWith('.ograf.json'));
  if (found.length !== 1) throw new Error(found.length ? `一个动画包只能有一份清单，这里有 ${found.length} 份：${found.join('、')}` : `${src} 里没有 *.ograf.json 清单`);
  if (found[0].includes('/')) throw new Error(`清单要放在包的最外层：${found[0]}`);
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(dir, found[0]), 'utf8')); } catch (e) { throw new Error(`清单 ${found[0]} 不是合法的 JSON：${e.message}`); }
  const schema = refs.get(manifest?.$schema);
  if (manifest?.$schema !== SCHEMA_V1) throw new Error(`清单 ${found[0]} 的 $schema 不是 OGraf v1（${SCHEMA_V1}）`);
  const bad = validate(schema, manifest, { refs });
  if (bad.length) throw new Error(`清单 ${found[0]} 不合 OGraf：${bad.slice(0, 5).join('；')}`);
  // 参数里要文件的只认单张图片
  const odd = s => { if (!s || typeof s !== 'object') return ''; const t = String(s.gddType || ''); if (/^file-path(?:\/|$)/.test(t) && (!/^file-path(?:\/image-path)?$/.test(t) || (s.gddOptions?.extensions || []).some(x => !IMAGES.includes(`.${String(x).replace(/^\./, '').toLowerCase()}`)))) return t; for (const v of Object.values(s)) { const x = typeof v === 'object' ? odd(v) : ''; if (x) return x; } return ''; };
  const file = odd(manifest.schema) || odd(manifest.customActions);
  if (file) throw new Error(`「${manifest.name}」的参数要图片以外的文件（${file}），剪辑里用不了`);
  if (!manifest.supportsNonRealTime) throw new Error(`「${manifest.name}」只支持实时播放（supportsNonRealTime 是 false），跳不到指定的时刻，剪辑里用不了`);
  if (!graphicSpec(manifest.renderRequirements, { width: 1920, height: 1080, fps: 30 })) throw new Error(`「${manifest.name}」必须联网才能画，剪辑里用不了`);
  const main = path.posix.normalize(manifest.main);
  if (!files.includes(main)) throw new Error(`清单 main 指的脚本不在：${manifest.main}`);
  let bytes = 0;
  const lines = [];
  for (const f of files) { const body = await readFile(path.join(dir, f)); bytes += body.length; if (bytes > MAX_BYTES) throw new Error('动画包太大（最多 100 MB）'); lines.push([Buffer.from(f.normalize('NFC')), sha(body)]); }
  lines.sort((a, b) => Buffer.compare(a[0], b[0]));
  const h = createHash('sha256');
  for (const [name, x] of lines) h.update(name).update('\0').update(x).update('\n');
  return { dir, file: found[0], manifest, main, files, hash: h.digest('hex') };
}

const projectDir = doc => path.dirname(path.resolve(doc));
const encode = parts => parts.map(encodeURIComponent).join('/');
// 先写在旁边再换上，写到一半断了不留半份；已经有的（指纹一样）不动
async function place(to, write) {
  if (existsSync(to)) return;
  await mkdir(path.dirname(to), { recursive: true });
  const part = workDir(path.join(path.dirname(to), '.part-'));
  try { await write(part); await renameRetry(path.join(part, 'x'), to).catch(e => { if (!existsSync(to)) throw e; }); } finally { await dropWork(part); }
}
// 包复制进工程，回清单的地址
export async function store(doc, pkg) {
  const slug = pkg.file.replace(/\.ograf\.json$/, '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40) || 'graphic', name = `${slug}-${pkg.hash.slice(0, 12)}`;
  await place(path.join(projectDir(doc), 'graphics', name), async part => { for (const f of pkg.files) { const to = path.join(part, 'x', ...f.split('/')); await mkdir(path.dirname(to), { recursive: true }); await copyFile(path.join(pkg.dir, ...f.split('/')), to); } });
  return encode(['graphics', name, pkg.file]);
}
// 参数里的图片复制进工程，回地址
export async function storeFile(doc, file) {
  const ext = path.extname(file).toLowerCase();
  if (!IMAGES.includes(ext)) throw new Error(`动画的参数只收图片（${IMAGES.join(' ')}）：${file}`);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`参数里的图片不在：${file}`);
  if (info.size > MAX_BYTES) throw new Error(`参数里的图片太大：${file}`);
  const body = await readFile(file), url = `graphics/files/${sha(body).slice(0, 12)}${ext}`;
  await place(path.join(projectDir(doc), ...url.split('/')), part => writeFile(path.join(part, 'x'), body));
  return url;
}
// 用户给的参数里的图片：本机路径，存进工程、换成地址（已经是工程里的不动）。只对用户当面给的用：清单、工程里写着的路径不能拿来读本机文件
export const storeGiven = (doc, pkg, data) => mapFiles(pkg.manifest.schema, data, async v => {
  if (FILE_URL.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(v) && !v.startsWith('file://')) throw new Error(`动画不联网，图片先下载到本机再给：${v}`);
  return storeFile(doc, path.resolve(v.startsWith('file://') ? fileURLToPath(v) : v));
});
// 清单里的默认值：图片只许是包里的，存进工程、换成地址
export async function storeDefaults(doc, pkg) {
  const base = defaultsOf(pkg.manifest.schema) ?? {};
  if (filesIn(base).size) throw new Error(`「${pkg.manifest.name}」清单的默认值指着工程里别的图片，不收`);
  return mapFiles(pkg.manifest.schema, base, v => {
    const own = pkg.files.find(f => f === path.posix.normalize(v));
    if (!own) throw new Error(`「${pkg.manifest.name}」清单的默认值指着动画包外面的图片：${v}`);
    return storeFile(doc, path.join(pkg.dir, ...own.split('/')));
  });
}
// 存进工程以前最后核对一遍：参数、动作安排里的图片都得是工程里的、还在
export async function storeInputs(doc, pkg, inputs) {
  return mapAllFiles(pkg.manifest, inputs, async v => {
    if (FILE_URL.test(v)) { if (await resolveUrl(doc, v)) return v; throw new Error(`参数里的图片不在了：${v}`); }
    throw new Error(`「${pkg.manifest.name}」的参数指着工程外面的图片：${v}`);
  });
}

// 工程里的地址在本机哪里：从工程目录往下哪一级都不许是符号链接。不对的回 null
export async function resolveUrl(doc, url) {
  const parts = safeUrl(url);
  if (!parts) return null;
  try {
    const top = await realpath(projectDir(doc)), file = path.join(top, ...parts);
    return (await lstat(file)).isFile() && (await realpath(file)).normalize('NFC') === file.normalize('NFC') ? file : null;
  } catch { return null; }
}

// —— 在后台浏览器里画 ——
const within = (p, ms, why) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(why)), ms); })]).finally(() => clearTimeout(t)); };
// file 是清单的本机路径
async function stageOf(file, { spec, inputs }) {
  const page = await openPage({ offline: true }), at = graphicPath(file);
  const must = async (method, args) => { const r = await page.send(method, args); if (r.error) throw new Error(`后台 Chrome：${r.error.message}`); return r.result; };
  try {
    await must('Emulation.setDeviceMetricsOverride', { width: spec.width, height: spec.height, deviceScaleFactor: 1, mobile: false });
    await must('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const open = async () => { await page.go(at); await within(page.run(`window.__graphic.init(${JSON.stringify({ ...inputs, characteristics: characteristicsOf(spec) })})`), LOAD_MS, `动画 ${LOAD_MS / 1000} 秒还没准备好`); };
    await open();
    const seek = t => within(page.run(`window.__graphic.at(${t})`), FRAME_MS, `动画画第 ${Math.round(t)} 毫秒那一帧用了 ${FRAME_MS / 1000} 秒还没画好`);
    const snap = async () => Buffer.from((await must('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64');
    return { open, at: seek, snap, shot: async t => { await seek(t); return snap(); }, run: page.run, send: page.send, close: page.close };
  } catch (e) { await page.close(); throw e; }
}
// 工程里的参数交给动画以前：图片换成内嵌的
export async function inline(doc, inputs) {
  const map = new Map();
  for (const url of filesIn(inputs)) { const f = await resolveUrl(doc, url); if (!f) throw new Error(`参数里的图片不在了：${url}`); map.set(url, dataUrl(mimeOf(f), await readFile(f))); }
  return map.size ? swapFiles(inputs, map) : inputs;
}

// 两张图明显不同的点占几成（0～1）；只给一张时是有画的点占几成
const DIFF = (a, b) => `(async () => {
  const px = async s => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const g = new OffscreenCanvas(i.width, i.height).getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const a = await px(${JSON.stringify(a)}), b = ${b ? `await px(${JSON.stringify(b)})` : 'null'};
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (b ? Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i+1] - b[i+1]), Math.abs(a[i+2] - b[i+2]), Math.abs(a[i+3] - b[i+3])) > 24 : a[i+3] > 0) n++;
  return n / (a.length / 4);
})()`;
const ALLOW = 0.0005;   // 抗锯齿、显卡取整差的几个点不算
const HOW = '每一刻都从给的时间重新算，不自己计时（requestAnimationFrame 循环、定时器、当前时间）、不在上一帧上累加，随机数用固定种子';

// 检查：file 是清单的本机路径，ms 是片段多长（毫秒）。不合格的抛错、说清怎么改；回 { blank：几处都没画东西, forward：只能往后跳, fonts：没放进包的字体 }
export async function check(file, { spec, inputs, ms }) {
  const s = await stageOf(file, { spec, inputs });
  try {
    const same = async (a, b) => a.equals(b) || (await s.run(DIFF(a.toString('base64'), b.toString('base64')))) <= ALLOW;
    // 几处不挑整的时刻（很多动画在整秒上停一下，看不出差别）
    const spots = [0.137, 0.37, 0.81].map(k => k * ms), direct = [];
    for (const t of spots) { await s.open(); direct.push(await s.shot(t)); }
    await new Promise(r => setTimeout(r, 400));
    if (!await same(await s.snap(), direct[2])) throw new Error(`动画自己在走：停在一刻不动，画面还在变。${HOW}`);
    await s.open();
    for (let i = 0; i < 12; i++) await s.at(spots[2] * i / 12);
    if (!await same(await s.shot(spots[2]), direct[2])) throw new Error(`动画跳不准：一路放到第 ${Math.round(spots[2])} 毫秒，和直接跳到那里，画面不一样。${HOW}`);
    // 往回跳不准的也收，记下来：放的时候往回跳就重新载入
    let forward = false;
    for (const i of [0, 1]) if (!await same(await s.shot(spots[i]), direct[i])) forward = true;
    const ink = [];
    for (const d of direct) ink.push(await s.run(DIFF(d.toString('base64'))));
    const chrome = Number(/Chrom(?:e|ium)\/(\d+)/.exec(await s.run('navigator.userAgent'))?.[1]) || 0;
    return { blank: ink.every(x => x === 0), forward, chrome, fonts: await outsideFonts(s) };
  } finally { await s.close(); }
}
// 画面上的字用了哪些没放进包的字体（连同内层 iframe 里的）
async function outsideFonts(s) {
  const out = new Set();
  await s.send('DOM.enable'); await s.send('CSS.enable');
  const { root } = (await s.send('DOM.getDocument', { depth: -1, pierce: true })).result || {}, walk = n => [n, ...(n.children || []).flatMap(walk), ...(n.shadowRoots || []).flatMap(walk), ...(n.contentDocument ? walk(n.contentDocument) : [])];
  const texts = (root ? walk(root) : []).filter(n => n.nodeType === 1 && (n.children || []).some(c => c.nodeType === 3 && c.nodeValue.trim())).slice(0, 200);
  for (const n of texts) for (const f of (await s.send('CSS.getPlatformFontsForNode', { nodeId: n.nodeId })).result?.fonts || []) if (!f.isCustomFont) out.add(f.familyName);
  return [...out];
}

const ff = (args, opt) => ffmpeg(args, { ...opt, what: '动画没装成视频' });

const KEEP_MS = 14 * 864e5;
// 一个动画包里的图加起来超过这么大就提醒
const HEAVY = 4 * 1048576;
// 渲一段：times 是每一帧画动画的哪一刻。几个后台浏览器分着截；挨着的同一刻只截一次
async function render(file, out, { spec, inputs, times, fps, name, signal, stall, progress }) {
  const dir = workDir(`${out}.`), part = `${dir}.mov`, uniq = [...new Set(times)], many = Math.max(1, Math.min(4, Math.floor(cpus().length / 2), Math.ceil(uniq.length / 30)));
  let next = 0, done = 0, broken = false;
  works.add(part);
  try {
    const png = i => path.join(dir, `${i}.png`);
    const one = async () => {
      if (next >= uniq.length) return;
      const s = await stageOf(file, { spec, inputs });
      try { while (next < uniq.length && !broken) { signal?.throwIfAborted(); const i = next++; await writeFile(png(i), await s.shot(uniq[i])); progress?.(++done / uniq.length); } } finally { await s.close(); }
    };
    const got = await Promise.allSettled(Array.from({ length: many }, () => one().catch(e => { broken = true; throw e; }))), lost = got.find(r => r.status === 'rejected');
    if (lost) throw signal?.aborted ? lost.reason : new Error(`动画「${name}」没画出来：${lost.reason.message}`);
    const at = new Map(uniq.map((t, i) => [t, i])), list = path.join(dir, 'list.txt');
    await writeFile(list, ['ffconcat version 1.0', ...times.map(t => `file ${at.get(t)}.png\noption framerate ${fps}\nduration ${1 / fps}`)].join('\n'));
    await ff(['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-frames:v', String(times.length), '-fps_mode', 'passthrough', '-r', String(fps), '-c:v', 'copy', part], { signal, stall });
    await renameRetry(part, out);
  } finally { await dropWork(dir, part); }
}

// 几处同时要同一段的只渲一次：谁不要了只是自己不等，都不要了才停
const making = new Map();
async function together(key, make, { signal, progress }) {
  signal?.throwIfAborted();
  let job = making.get(key), drop;
  if (!job) {
    const stop = new AbortController(), hear = new Set();
    job = { stop, hear, n: 0 };
    making.set(key, job);
    job.p = make(stop.signal, f => { for (const h of hear) h(f); }).finally(() => { job.over = true; if (making.get(key) === job) making.delete(key); });
    job.p.catch(() => {});
  }
  job.n++; job.hear.add(progress);
  try { await Promise.race([job.p, ...(signal ? [new Promise((_, no) => { drop = () => no(signal.reason); signal.addEventListener('abort', drop, { once: true }); })] : [])]); } finally {
    signal?.removeEventListener('abort', drop); job.hear.delete(progress);
    if (!--job.n && !job.over) { if (making.get(key) === job) making.delete(key); job.stop.abort(); }
  }
}
// 素材表里从清单抄来的几样缺了的（别的软件写的、手工写的引用）照清单补上
export async function fillIndex(doc, p) {
  const media = { ...p.media };
  for (const [id, m] of Object.entries(media)) if (isGraphic(m) && !m.graphicId) {
    const file = await resolveUrl(doc, m.url), manifest = file && await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    if (manifest?.id && manifest.$schema === SCHEMA_V1) media[id] = { ...m, name: m.name || manifest.name || '', graphicId: manifest.id, ...(manifest.renderRequirements?.length ? { requirements: manifest.renderRequirements } : {}) };
  }
  return { ...p, media };
}
// 工程里的动画都渲好，回把它们换成渲好的视频的工程（没有动画的原样回）：每段渲成正好那么多帧，变速、定格、裁剪已经算在里面，片段改成从头照原速放。
// doc 是工程文件，cache 是存渲好的目录（两个星期没用到的清掉）
// all：停用的、藏起来的轨道上的也渲
export async function bake(p, doc, cache, { signal, stall, progress = () => {}, all = false } = {}) {
  p = await fillIndex(doc, p);
  const clips = (all ? allItems(p) : videoClips(p)).filter(c => isGraphic(p.media[c.media]));
  if (!clips.length) return p;
  await mkdir(cache, { recursive: true });
  const jobs = [];
  for (const c of clips) {
    const m = p.media[c.media], file = await resolveUrl(doc, m.url);
    if (!file) throw new Error(`动画「${m.name}」的文件不在了：${m.url}`);
    const manifest = await readFile(file, 'utf8').then(JSON.parse).catch(() => null), spec = graphicSpec(m.requirements, p), real = manifest && graphicSpec(manifest.renderRequirements, p);
    const why = manifest?.$schema !== SCHEMA_V1 ? '不是 OGraf v1 的动画' : !real ? '动画必须联网才能画' : JSON.stringify(spec) !== JSON.stringify(real) ? '工程里记的画幅要求跟动画的清单对不上，用 graphic 命令再加一次' : graphicProblem(p, c);
    if (why) throw new Error(`片段 ${c.id}「${m.name}」：${why}`);
    const inputs = { data: c.props.data ?? {}, schedule: c.props.schedule ?? [] }, times = Array.from({ length: c.freeze ? 1 : c.duration }, (_, k) => timestampAt(p, c, k));
    if (c.freeze) while (times.length < c.duration) times.push(times[0]);
    // 地址里带着指纹，图片的地址也是
    jobs.push({ c, m, file, inputs, spec, times, out: path.join(cache, `${sha(JSON.stringify([HOST_VERSION, m.url, inputs, spec, p.fps, times])).slice(0, 32)}.mov`) });
  }
  const total = jobs.reduce((n, j) => n + j.times.length, 0);
  let before = 0;
  for (const j of jobs) {
    if (!await claim(j.out)) await together(j.out, async (stop, tell) => render(j.file, j.out, { ...j, inputs: await inline(doc, j.inputs), fps: p.fps, name: j.m.name, signal: stop, stall, progress: tell }), { signal, progress: f => progress((before + f * j.times.length) / total) });
    before += j.times.length; progress(before / total);
  }
  // 命令被强杀时没渲完的那份（名字是 <键>.mov. 开头的）放一天就清
  await sweepOld(cache, n => (n.includes('.mov.') ? 864e5 : KEEP_MS), new Set(jobs.map(j => path.basename(j.out))));
  const media = { ...p.media }, to = new Map();
  for (const j of jobs) { const id = `${j.c.id}~baked`; media[id] = { name: j.m.name, url: '', baked: j.out, duration: j.times.length, video: true, audio: false, alpha: true, width: j.spec.width, height: j.spec.height }; to.set(j.c.id, id); }
  return { ...p, media, tracks: p.tracks.map(t => ({ ...t, items: t.items.map(c => (to.has(c.id) ? { ...c, media: to.get(c.id), in: 0, speed: 1, freeze: false } : c)) })) };
}

// 建片段、换参数、换新包都要过的：补好默认值，验，图片存进工程。回 { data, schedule }
export async function prepareInputs(doc, pkg, { data, schedule }) {
  const bad = checkInputs(pkg.manifest, { data, schedule });
  if (bad.length) throw new Error(`「${pkg.manifest.name}」的参数不对：${bad.slice(0, 5).join('；')}`);
  return storeInputs(doc, pkg, { data, schedule });
}

// 加进工程的素材表（不放进时间轴）：检查好、复制进 graphics/。这个动画（清单的 id）工程里已经有别的一份的，用那份的片段一起换到新的，参数留着、补上新的默认值；
// 有一段换不了就整步不换。回 { rev, media, clips（换过的片段）, notes（要提醒的） }
export async function addGraphic(doc, src, { data = {}, seconds, exit, name } = {}) {
  await scaffold(src, { name, seconds, exit: exit ?? null }).catch(e => { if (!/\.ograf\.json/.test(String(src))) throw e; });
  const pkg = await readPackage(src), { manifest } = pkg, { project } = await readDoc(doc), { fps } = project;
  const had = Object.values(project.media).find(m => isGraphic(m) && m.graphicId === manifest.id)?.fresh?.frames;
  const frames = seconds > 0 ? Math.max(1, Math.round(seconds * fps)) : had || defaultFrames(manifest, fps), base = await storeDefaults(doc, pkg);
  const fresh = { frames, ...await prepareInputs(doc, pkg, { data: mergeData(base, await storeGiven(doc, pkg, data)), schedule: defaultSchedule(manifest, frames, fps) }) };
  const url = await store(doc, pkg), file = await resolveUrl(doc, url), spec = graphicSpec(manifest.renderRequirements, project);
  const seen = await check(file, { spec, inputs: await inline(doc, fresh), ms: frames * 1000 / fps }), notes = [];
  if (!engineOk(manifest.renderRequirements, seen.chrome)) throw new Error(`「${manifest.name}」要的浏览器版本，这台电脑的 Chrome（${seen.chrome}）对不上，画不准`);
  if (seen.blank) notes.push('抽查的几处都没画出东西：看看参数是不是没给全、动画是不是空的');
  // 图太大：手机预览自动用压小的（先做好，不用等到手机来要），原图多大还是说一声
  const pics = (await Promise.all(pkg.files.filter(canShrink).map(async f => ({ f, size: (await stat(path.join(path.dirname(file), f))).size })))).sort((a, b) => b.size - a.size), heavy = pics.reduce((n, x) => n + x.size, 0), mb = n => `${(n / 1048576).toFixed(1)} MB`;
  await Promise.all(pics.filter(x => x.size >= BIG).map(x => smallOf(path.join(path.dirname(file), x.f), path.dirname(doc)).catch(() => '')));
  if (heavy > HEAVY) notes.push(`包里的图一共 ${mb(heavy)}（最大的 ${pics[0].f} ${mb(pics[0].size)}）：手机预览会自动用压小的，最好还是先缩到画面里用得到的大小再加`);
  if (seen.fonts.length) notes.push(`用了没放进包的字体（${seen.fonts.slice(0, 4).join('、')}）：手机上看到的字会跟成片不一样，最好把字体文件放进包`);
  const old = p => Object.entries(p.media).filter(([, m]) => isGraphic(m) && m.graphicId === manifest.id && m.url !== url).map(([id]) => id);
  // 换过去的每一段照这时最新的工程先都验好，再一步改完；存的时候又有人改了就重来一遍
  const { rev, result } = await edit(doc, async now => {
    let p = await fillIndex(doc, now);
    const was = new Set(old(p)), next = new Map(), bad = [];
    for (const c of allItems(p).filter(x => was.has(x.media))) {
      try { next.set(c.id, await prepareInputs(doc, pkg, { data: mergeData(base, c.props.data ?? {}), schedule: c.props.schedule ?? [] })); } catch (e) { bad.push(`${c.id}：${e.message}`); }
    }
    if (bad.length) throw new Error(`没换：有 ${bad.length} 段用不了新的「${manifest.name}」。${bad.slice(0, 3).join('；')}`);
    const entry = { name: name || manifest.name, url, graphic: true, graphicId: manifest.id, duration: 0, video: true, audio: false, width: 0, height: 0, ...(manifest.renderRequirements?.length ? { requirements: manifest.renderRequirements } : {}), ...(seen.forward ? { forward: true } : {}), fresh };
    let id = Object.entries(p.media).find(([, m]) => isGraphic(m) && m.url === url)?.[0];
    if (id) p = { ...p, media: { ...p.media, [id]: { ...p.media[id], ...entry } } }; else { const r = apply(p, { type: 'addMedia', media: entry }); p = r.project; id = r.result; }
    const gone = old(p), clips = [];
    p = { ...p, tracks: p.tracks.map(t => ({ ...t, items: t.items.map(c => { if (!gone.includes(c.media)) return c; clips.push(c.id); return { ...c, media: id, props: { ...c.props, ...next.get(c.id) } }; }) })) };
    if (gone.length) p = apply(p, { type: 'removeMedia', ids: gone }).project;
    return { project: p, result: { media: id, clips } };
  });
  return { rev, ...result, frames, notes };
}

// 改一段动画的参数：只写要改的
export async function setGraphic(doc, clip, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('参数要是一个 JSON 对象');
  const { rev, result } = await edit(doc, async p => {
    const c = findItem(p, clip)?.item, m = p.media[c?.media];
    if (!isGraphic(m)) throw new Error(`${clip} 不是 HTML 动画`);
    const file = await resolveUrl(doc, m.url);
    if (!file) throw new Error(`动画「${m.name}」的文件不在了：${m.url}`);
    const pkg = await readPackage(file), inputs = await prepareInputs(doc, pkg, { data: mergeData(c.props.data ?? {}, await storeGiven(doc, pkg, data)), schedule: c.props.schedule ?? [] });
    return { project: apply(p, { type: 'props', ids: [clip], props: { data: inputs.data } }).project, result: inputs.data };
  });
  return { rev, clip, data: result };
}

// 另存一份给别的剪辑软件：每段动画连同位置、缩放、旋转、不透明度渲成整幅画面、带透明的 ProRes 4444，换成普通素材，画进去的都恢复成默认的
export async function flatten(doc, out, { signal, progress = () => {} } = {}) {
  if (path.resolve(out) === path.resolve(doc)) throw new Error('要另存成别的文件，不改原来的工程');
  if (existsSync(out)) throw new Error(`已经有这个文件了，不覆盖：${out}`);
  // 贴在原片上的已经摊成了片段，素材上那份记录不带过去：再打开时又会摊一遍
  const flat = spread((await readDoc(doc)).project), project = { ...flat, media: Object.fromEntries(Object.entries(flat.media).map(([id, { attach, ...m }]) => [id, m])) };
  // 别的软件不认识挡脸，引用的又是原片：脸会露出来
  await (await import('./covers.mjs')).checkCovers(project, id => fileOf(project.media[id].url), { all: true });
  if (allItems(project).some(c => c.media && needsCover(project, c))) throw new Error('这个工程有挡脸，交给别的软件会露出来：直接导出成片给它');
  const drawn = allItems(project).filter(c => isGraphic(project.media[c.media])), gone = Object.keys(project.media).filter(id => isGraphic(project.media[id]));
  if (!drawn.length) throw new Error('这个工程里没有 HTML 动画，直接用原来的就行');
  // 渲起来要好一阵：先看动画素材去不去得掉，去不掉的这就报
  apply({ ...project, tracks: project.tracks.map(t => ({ ...t, items: t.items.filter(c => !drawn.includes(c)) })) }, { type: 'removeMedia', ids: gone });
  const baked = await bake(project, doc, path.join(projectDir(doc), '.cache', 'graphics'), { signal, all: true, progress: f => progress(f * 0.7) });
  const dir = path.join(path.dirname(path.resolve(out)), `${path.basename(out, '.otio')}-动画`), list = allItems(baked).filter(c => baked.media[c.media]?.baked), fresh = !existsSync(dir);
  await mkdir(dir, { recursive: true });
  let p = project, n = 0;
  try {
    for (const c of list) {
      const m = baked.media[c.media], g = geometry(baked, c), rad = g.rotation * Math.PI / 180, alpha = c.props.opacity ?? 1, file = path.join(dir, `${c.id}.mov`);
      const look = [`scale=${Math.max(1, Math.round(g.width))}:${Math.max(1, Math.round(g.height))}`, 'format=rgba', ...(alpha < 1 ? [`colorchannelmixer=aa=${alpha}`] : []), ...(rad ? [`rotate=${rad}:ow=rotw(${rad}):oh=roth(${rad}):c=none`] : [])];
      await ff(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black@0:s=${p.width}x${p.height}:r=${p.fps},format=rgba`, '-i', m.baked, '-filter_complex', `[1:v]${look.join(',')}[a];[0:v][a]overlay=x=${g.cx}-overlay_w/2:y=${g.cy}-overlay_h/2:format=auto:shortest=1,format=yuva444p10le[v]`, '-map', '[v]', '-frames:v', String(c.duration), '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-r', String(p.fps), file], { signal });
      const r = apply(p, { type: 'addMedia', media: { name: m.name, url: pathToFileURL(file).href, duration: c.duration, video: true, audio: false, width: p.width, height: p.height, alpha: true } });
      const { data, schedule, transform, opacity, ...props } = c.props;
      p = { ...r.project, tracks: r.project.tracks.map(t => ({ ...t, items: t.items.map(x => { if (x.id !== c.id) return x; const { freeze, ...rest } = x; return { ...rest, media: r.result, in: 0, speed: 1, props }; }) })) };
      progress(0.7 + 0.3 * ++n / list.length);
    }
    p = apply(p, { type: 'removeMedia', ids: gone }).project;
    const { rev } = await writeDoc(path.resolve(out), p, { rev: null });
    return { out: path.resolve(out), rev, videos: list.length, dir };
  } catch (e) { if (fresh) await rm(dir, { recursive: true, force: true }); throw e; }   // 没存成：不留半截的目录
}
