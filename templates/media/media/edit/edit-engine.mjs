// 剪辑页右栏的时间轴：每个视频项目的工程文件在 videos/<项目>/project/ 下，打开时没有就建——剪辑后台（FableCut）里有同名工程的单向转过来（原工程不动），没有就建空的。
//   一个版本一个文件：剪辑.otio 是默认那一版，别的版本是 剪辑.<版本编号>.otio（编号是字母数字和减号）；版本叫什么记在 project/剪辑版本.json：
//   [{ file: '剪辑.otio', label: '中文版' }, { file: '剪辑.en.otio', label: '中英双语版' }]。剪辑后台给工程记了几个版本（reviewVariants）就转成几个文件。
// 挂在本机服务上：GET /api/edit/engine?id=<项目编号> 回 { file, url, versions: [{ label, file, url }] }（url 是右栏打开的地址，versions 每个版本一个标签）；
//   /vibecut/ 下的页面、工程读写、素材、缩略图、波形、封面和文案交给 engine/serve.mjs。
// create: false 时不建新的工程文件（测试里打开的是真项目清单）。
// busy()：回 Map(项目编号 → 中栏 Agent 最后一次出字的时刻)；Agent 在忙（8 秒内出过字）的整段时间替它占着这条的工程锁（跟命令行同一个名字 agent），
//   剪辑页那时能看不能改；停下来几秒后解开。只管打开过的项目。
// 只放行 videos/ 下各项目的 project/剪辑.otio，素材只放行这些工程里引用的文件；手机、平板入口不给（由调用的人挡）。
import { readFile, writeFile, readdir, stat, mkdir, realpath, access } from 'node:fs/promises';
import path from 'node:path';
import { handle, handleFile, handleThumbs, handleWave, handleDoc, handleDeliver, mediaPaths } from '../../../vibecut/engine/serve.mjs';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { check } from '../../../vibecut/engine/core/invariants.mjs';
import { writeDoc, hold } from '../../../vibecut/engine/store.mjs';
import { readFableCut, versionsOf } from '../../../vibecut/engine/tools/fablecut.mjs';
import { nameOk } from '../common/paths.mjs';
import { isMobileReq } from './edit-cut.mjs';

export const DOC_NAME = '剪辑.otio', LABELS = '剪辑版本.json';
const DOC = /^剪辑(\.[A-Za-z0-9-]{1,32})?\.otio$/;

export const BUSY_MS = 8000, WATCH_MS = 2000;

export function createEditEngine({ mainRoot, dirFor, busy = null, now = Date.now, create: creating = true, fablecutDb = path.join(mainRoot, '.local', 'ai-cut', 'workspace.sqlite'), log = () => {} }) {
  let videosReal = '';
  const videos = async () => (videosReal ||= await realpath(path.join(mainRoot, 'videos')).catch(() => path.join(mainRoot, 'videos')));
  // 是不是某个项目的工程文件：videos/<项目>/project/剪辑.otio，路径里不许绕（.. 和软链出去的都不认）
  async function docOk(file) {
    if (!path.isAbsolute(file) || path.resolve(file) !== file || !DOC.test(path.basename(file))) return false;
    const proj = path.dirname(file);
    if (path.basename(proj) !== 'project') return false;
    const home = path.dirname(proj);
    if (path.dirname(home) !== await videos() || !nameOk(path.basename(home))) return false;
    const real = await realpath(home).catch(() => null);
    return real === home;
  }
  // 工程里引用的素材：按工程文件的修改时间缓存
  const seen = new Map();
  async function mediaOf(file) {
    const info = await stat(file).catch(() => null);
    if (!info) { seen.delete(file); return new Set(); }
    const mark = `${info.size}:${info.mtimeMs}`, hit = seen.get(file);
    if (hit?.mark === mark) return hit.paths;
    try {
      const paths = mediaPaths(fromOtio(JSON.parse(await readFile(file, 'utf8'))));
      seen.set(file, { mark, paths });
      return paths;
    } catch {
      // 写到一半的临时沿用上次的，但不缓存这次的 mark，下次请求立刻重读
      return hit?.paths || new Set();
    }
  }
  async function scanProjectDocs(home) {
    const dir = path.join(home, 'project');
    const files = (await readdir(dir).catch(() => [])).filter(f => DOC.test(f));
    for (const name of files) {
      const doc = path.join(dir, name);
      if (await docOk(doc)) await mediaOf(doc);
    }
  }
  async function mediaOk(f) {
    for (const file of seen.keys()) if ((await mediaOf(file)).has(f)) return true;
    // 服务重启后内存里的 seen 是空的，但开着的剪辑页面还会来读素材：按素材所在项目（再兜底扫 videos/ 下的工程）补登记一次
    const root = await videos();
    const rel = path.relative(root, f);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const top = rel.split(path.sep)[0];
      if (nameOk(top)) {
        await scanProjectDocs(path.join(root, top));
        for (const file of seen.keys()) if ((await mediaOf(file)).has(f)) return true;
      }
    }
    // 有些素材在项目目录之外（例如直播录像、共享素材）：补扫一遍 videos/ 下的工程文件
    for (const name of await readdir(root).catch(() => [])) {
      if (!nameOk(name)) continue;
      await scanProjectDocs(path.join(root, name));
      for (const file of seen.keys()) if ((await mediaOf(file)).has(f)) return true;
    }
    return false;
  }
  const exists = f => access(f).then(() => true, () => false);
  // 写一个新工程文件（已经有了就算了）
  async function create(file, project) {
    try { await writeDoc(file, project, { rev: null }); } catch (error) { if (!(await exists(file))) throw error; }
  }
  // 第一次打开：剪辑后台记了几个版本就转几个，没记就转最新版，剪辑后台里没有就建空的
  async function first(dir, name) {
    const fromFable = revision => { try { const got = readFableCut({ project: name, revision, db: fablecutDb }); return check(got.project).length ? null : got.project; } catch { return null; } };
    let versions = [];
    try { versions = versionsOf({ project: name, db: fablecutDb }); } catch { /* 没有剪辑后台的库 */ }
    if (versions.length) {
      const main = versions.find(v => v.default) || versions[0], labels = [];
      for (const v of [main, ...versions.filter(v => v !== main)]) {
        const project = fromFable(v.revision);
        if (!project) continue;
        const file = v === main ? DOC_NAME : `剪辑.${v.id}.otio`;
        await create(path.join(dir, file), project);
        labels.push({ file, label: v.label });
      }
      if (labels.length) {
        if (!(await exists(path.join(dir, DOC_NAME)))) await create(path.join(dir, DOC_NAME), fromFable(versions[0].revision) || createProject({ name }));
        await writeFile(path.join(dir, LABELS), JSON.stringify(labels, null, 2) + '\n');
        log(`剪辑：${name} 从剪辑后台转过来 ${labels.length} 个版本`);
        return;
      }
    }
    const project = fromFable();
    await create(path.join(dir, DOC_NAME), project || createProject({ name }));
    log(`剪辑：建好 ${name} 的工程${project ? '（从剪辑后台转过来）' : ''}`);
  }
  // 项目的几个版本：剪辑版本.json 里记的、文件在的，加上目录里别的 剪辑*.otio
  async function versionsIn(dir) {
    let labels = [];
    try { labels = JSON.parse(await readFile(path.join(dir, LABELS), 'utf8')); } catch { /* 没记 */ }
    const files = (await readdir(dir).catch(() => [])).filter(f => DOC.test(f));
    const out = [], named = new Map((Array.isArray(labels) ? labels : []).filter(l => l && DOC.test(l.file || '')).map(l => [l.file, String(l.label || '')]));
    const order = [...new Set([...named.keys(), DOC_NAME, ...files.sort()])].filter(f => files.includes(f));
    for (const f of order) out.push({ label: named.get(f) || (f === DOC_NAME ? '剪辑' : f.slice(3, -5)), file: path.join(dir, f) });
    return out;
  }
  // 项目的工程文件；没有就建
  async function open(id) {
    const where = await dirFor(id);
    if (!where) return null;
    const home = await realpath(where.dir).catch(() => null);
    if (!home) return null;
    const dir = path.join(home, 'project'), file = path.join(dir, DOC_NAME);
    if (!(await docOk(file))) return null;
    if (!(await exists(file))) {
      // 不许建（测试里）就当没有，右栏还用 FableCut
      if (!creating) return null;
      await mkdir(dir, { recursive: true });
      await first(dir, path.basename(home));
    }
    const versions = (await versionsIn(dir)).map(v => ({ ...v, url: `/vibecut/?file=${encodeURIComponent(v.file)}` }));
    for (const v of versions) await mediaOf(v.file);
    opened.set(id, versions.map(v => v.file));
    start();
    return { file, url: `/vibecut/?file=${encodeURIComponent(file)}`, versions };
  }
  // 只读：这一条现有的几个版本（不建工程），id 是文件名中间那段（剪辑.otio 是空的，剪辑.en.otio 是 en）；手机「成片」、录音室用
  async function versions(id) {
    const where = await dirFor(id);
    const home = where ? await realpath(where.dir).catch(() => null) : null;
    if (!home) return [];
    const dir = path.join(home, 'project');
    if (!(await docOk(path.join(dir, DOC_NAME)))) return [];
    return (await versionsIn(dir)).map(v => ({ id: path.basename(v.file).slice(3, -5).replace(/^\./, ''), label: v.label, file: v.file }));
  }
  // Agent 在忙时替它占锁：每条打开过的项目记下它的几个版本文件
  const opened = new Map(), leases = new Map();
  async function watch() {
    const on = busy ? await busy().catch(() => null) : null;
    const want = new Set();
    for (const [id, files] of opened) if (on && now() - (on.get(id) || 0) < BUSY_MS) for (const f of files) want.add(f);
    for (const [f, lease] of leases) if (!want.has(f)) { leases.delete(f); await lease.release().catch(() => {}); }
    for (const f of want) if (!leases.has(f)) { leases.set(f, null); try { leases.set(f, await hold(f, 'agent')); } catch { leases.delete(f); } }
  }
  let timer = null;
  const start = () => { if (!busy || timer) return; timer = setInterval(() => { watch().catch(() => {}); }, WATCH_MS); timer.unref?.(); };
  const stop = async () => { clearInterval(timer); timer = null; for (const [f, lease] of leases) { leases.delete(f); await lease?.release().catch(() => {}); } };
  async function serve({ req, res, url, send }) {
    if (url.pathname === '/api/edit/engine' && req.method === 'GET') {
      try { const got = await open(url.searchParams.get('id') || ''); send(got ? 200 : 404, got || { error: '这条没有本机的项目目录' }); return true; }
      catch (error) { send(500, { error: error.message }); return true; }
    }
    if (!url.pathname.startsWith('/vibecut/')) return false;
    // 手机端打开「剪辑」不进桌面多轨时间轴，直接跳到极简低清预览页（/edit/cut/film）
    if (req.method === 'GET' && url.pathname === '/vibecut/' && isMobileReq(req, url)) {
      const file = url.searchParams.get('file') || '';
      if (await docOk(file)) {
        const name = path.basename(path.dirname(path.dirname(file)));
        const base = path.basename(file), variant = base === DOC_NAME ? '' : base.slice(3, -5).replace(/^\./, '');
        const q = new URLSearchParams({ id: `p:${name}`, ...(variant ? { variant } : {}), phone: '1' });
        const tone = url.searchParams.get('tone');
        if (tone === 'dark' || tone === 'light') q.set('tone', tone);
        res.writeHead(302, { Location: `/edit/cut/film?${q}`, 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }
    }
    const doc = async f => {
      if (!(await docOk(f))) return false;
      if (req.method === 'GET' && url.pathname === '/vibecut/doc' && creating && path.basename(f) === DOC_NAME && !(await exists(f)) && await stat(path.dirname(f)).then(s => s.isDirectory(), () => false)) {
        await first(path.dirname(f), path.basename(path.dirname(path.dirname(f))));
      }
      await mediaOf(f);
      return true;
    };
    if (await handleDoc(req, res, url, doc)) return true;
    if (await handleDeliver(req, res, url, doc)) return true;
    if (await handleFile(req, res, url, mediaOk)) return true;
    if (await handleThumbs(req, res, url, mediaOk)) return true;
    if (await handleWave(req, res, url, mediaOk)) return true;
    return handle(req, res, url);
  }
  return { open, versions, handle: serve, docOk, watch, stop };
}
