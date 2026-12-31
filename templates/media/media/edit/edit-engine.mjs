// 剪辑页右栏的时间轴：每个视频项目的工程文件在 videos/<项目>/project/ 下（下级视频对话在 videos/<项目>/<下级>/project/ 下），打开时没有就建——剪辑后台（FableCut）里有同名工程的单向转过来（原工程不动），没有就建空的。
//   一个版本一个文件：剪辑.otio 是默认那一版，别的版本是 剪辑.<版本编号>.otio（编号是字母数字和减号）；版本叫什么记在 project/剪辑版本.json：
//   [{ file: '剪辑.otio', label: '中文版' }, { file: '剪辑.en.otio', label: '中英双语版' }]。剪辑后台给工程记了几个版本（reviewVariants）就转成几个文件。
// 挂在本机服务上：GET /api/edit/engine?id=<项目编号> 回 { file, url, versions: [{ label, file, url }] }（url 是右栏打开的地址，versions 每个版本一个标签）；
//   /vibecut/ 下的页面、工程读写、素材、缩略图、波形、封面和文案交给 engine/serve.mjs。
// create: false 时不建新的工程文件（测试里打开的是真项目清单）。
// 工程锁只在剪辑命令行（vibecut/engine/tools/cli.mjs）真正改工程时占着（store.mjs 的 hold），对话在忙不锁：剪辑页平时都能改。
// 只放行 videos/ 下各层视频对话的 project/剪辑*.otio（视频对话下面再挂的下级视频对话也算），素材只放行这些工程里引用的文件；手机、平板入口不给（由调用的人挡）。
import { readFile, writeFile, readdir, stat, lstat, mkdir, realpath, access } from 'node:fs/promises';
import path from 'node:path';
import { handle, handleFile, handleThumbs, handleWave, handleDoc, handleDeliver, handleGraphic, mediaPaths } from '../../../vibecut/engine/serve.mjs';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { check } from '../../../vibecut/engine/core/invariants.mjs';
import { writeDoc } from '../../../vibecut/engine/store.mjs';
import { readFableCut, versionsOf } from '../../../vibecut/engine/tools/fablecut.mjs';
import { nameOk, nestedVideoDirs, projectKeyFromDir } from '../common/paths.mjs';
import { isMobileReq } from './edit-cut.mjs';
import { foldPath, nativePath, strayNetPath } from '../lib/portable.mjs';

export const DOC_NAME = '剪辑.otio', LABELS = '剪辑版本.json';
const DOC = /^剪辑(\.[A-Za-z0-9-]{1,32})?\.otio$/;

// 新视频的画幅（设置「剪辑」里选）：auto 跟第一段画面走，别的是固定的宽高
export const CANVAS = { auto: { autoSize: true }, '3:4': { width: 1080, height: 1440 }, '9:16': { width: 1080, height: 1920 }, '16:9': { width: 1920, height: 1080 }, '1:1': { width: 1080, height: 1080 } };

// canvas()：现在选的是哪种画幅
export function createEditEngine({ mainRoot, dirFor, canvas = async () => 'auto', create: creating = true, fablecutDb = path.join(mainRoot, '.local', 'ai-cut', 'workspace.sqlite'), log = () => {} }) {
  let videosReal = '';
  const videos = async () => (videosReal ||= await realpath(path.join(mainRoot, 'videos')).catch(() => path.join(mainRoot, 'videos')));
  const realOrAbsent = async (p, want) => {
    try { return (await realpath(p)) === want; }
    catch (e) { return e?.code === 'ENOENT' && !(await lstat(p).then(() => true, () => false)); }
  };
  // 是不是某个项目的工程文件：videos/<项目>[/<下级视频>…]/project/剪辑.otio，videos 里面不许绕（.. 和软链出去的都不认），最多四层。
  // videos 外面那一段可以经过软链（对话目录是按登记的写法给页面的）
  async function docOk(file) {
    if (!path.isAbsolute(file) || path.resolve(file) !== file || !DOC.test(path.basename(file))) return false;
    const proj = path.dirname(file);
    if (path.basename(proj) !== 'project') return false;
    const home = path.dirname(proj), root = await videos();
    // 别的主机的网络路径不去碰（下面的 realpath 会先去连那台主机）；videos 自己在网络盘上的照常
    if (strayNetPath(file, [root, path.join(mainRoot, 'videos')])) return false;
    let base = home, parts = [];
    while (parts.length < 4 && base !== path.dirname(base)) {
      parts.unshift(path.basename(base)); base = path.dirname(base);
      if ((await realpath(base).catch(() => null)) === root) break;
    }
    if ((await realpath(base).catch(() => null)) !== root || !parts.length || !parts.every(nameOk)) return false;
    const real = path.join(root, ...parts);
    if ((await realpath(home).catch(() => null)) !== real) return false;
    return (await realOrAbsent(proj, path.join(real, 'project'))) && (await realOrAbsent(file, path.join(real, 'project', path.basename(file))));
  }
  // 工程里引用的素材：按工程文件的修改时间缓存
  const seen = new Map();
  async function mediaOf(file) {
    const info = await stat(file).catch(() => null);
    if (!info) { seen.delete(file); return new Set(); }
    const mark = `${info.size}:${info.mtimeMs}`, hit = seen.get(file);
    if (hit?.mark === mark) return hit.paths;
    try {
      const paths = new Set([...mediaPaths(fromOtio(JSON.parse(await readFile(file, 'utf8'))))].map(p => foldPath(p)));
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
    const key = foldPath(f);
    for (const file of seen.keys()) if ((await mediaOf(file)).has(key)) return true;
    // 服务重启后内存里的 seen 是空的，但开着的剪辑页面还会来读素材：按素材所在项目（再兜底扫 videos/ 下的工程）补登记一次
    const root = await videos();
    const rel = path.relative(root, f);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const top = rel.split(path.sep)[0];
      if (nameOk(top)) {
        await scanProjectDocs(path.join(root, top));
        for (const file of seen.keys()) if ((await mediaOf(file)).has(key)) return true;
      }
    }
    // 有些素材在项目目录之外（例如直播录像、共享素材），或在下级视频对话里：补扫一遍 videos/ 下各层的工程文件
    const homes = [...(await readdir(root).catch(() => [])).filter(nameOk).map(name => path.join(root, name)), ...(await nestedVideoDirs(root)).map(x => x.dir)];
    for (const home of homes) {
      await scanProjectDocs(home);
      for (const file of seen.keys()) if ((await mediaOf(file)).has(key)) return true;
    }
    return false;
  }
  const exists = f => access(f).then(() => true, () => false);
  // 写一个新工程文件（已经有了就算了）
  async function create(file, project) {
    try { await writeDoc(file, project, { rev: null }); } catch (error) { if (!(await exists(file))) throw error; }
  }
  // 第一次打开：剪辑后台记了几个版本就转几个，没记就转最新版，剪辑后台里没有就建空的
  const blank = async name => createProject({ name, ...(CANVAS[await Promise.resolve(canvas()).catch(() => 'auto')] || CANVAS.auto) });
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
        if (!(await exists(path.join(dir, DOC_NAME)))) await create(path.join(dir, DOC_NAME), fromFable(versions[0].revision) || await blank(name));
        await writeFile(path.join(dir, LABELS), JSON.stringify(labels, null, 2) + '\n');
        log(`剪辑：${name} 从剪辑后台转过来 ${labels.length} 个版本`);
        return;
      }
    }
    const project = fromFable();
    await create(path.join(dir, DOC_NAME), project || await blank(name));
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
      // 新建也是写：只认精确编号，免得项目删掉以后，旧页面拿着旧编号给下级同名的那条建工程
      if ((await dirFor(id, { exact: true }))?.dir !== where.dir) return null;
      await mkdir(dir, { recursive: true });
      await first(dir, path.basename(home));
    }
    const versions = [];
    for (const v of await versionsIn(dir)) {
      if (!(await docOk(v.file))) continue;
      await mediaOf(v.file);
      versions.push({ ...v, url: `/vibecut/?file=${encodeURIComponent(v.file)}` });
    }
    return { file, url: `/vibecut/?file=${encodeURIComponent(file)}`, versions };
  }
  // 只读：这一条现有的几个版本（不建工程），id 是文件名中间那段（剪辑.otio 是空的，剪辑.en.otio 是 en）；手机「成片」、录音室用
  async function versions(id, opts) {
    const where = await dirFor(id, opts);
    const home = where ? await realpath(where.dir).catch(() => null) : null;
    if (!home) return [];
    const dir = path.join(home, 'project');
    if (!(await docOk(path.join(dir, DOC_NAME)))) return [];
    return (await versionsIn(dir)).map(v => ({ id: path.basename(v.file).slice(3, -5).replace(/^\./, ''), label: v.label, file: v.file }));
  }
  async function serve({ req, res, url, send }) {
    if (url.pathname === '/api/edit/engine' && req.method === 'GET') {
      try { const got = await open(url.searchParams.get('id') || ''); send(got ? 200 : 404, got || { error: '这条没有本机的项目目录' }); return true; }
      catch (error) {
        // 系统层的报错带着本机路径：只进日志
        console.error(`剪辑：开工程出错：${error.message}`);
        send(500, { error: error.code ? '工程没开起来，稍后再试' : error.message }); return true;
      }
    }
    if (!url.pathname.startsWith('/vibecut/')) return false;
    // 手机端打开「剪辑」不进桌面多轨时间轴，直接跳到极简低清预览页（/edit/cut/film）
    if (req.method === 'GET' && url.pathname === '/vibecut/' && isMobileReq(req, url)) {
      const file = nativePath(url.searchParams.get('file'));
      if (await docOk(file)) {
        const key = projectKeyFromDir(await videos(), path.dirname(path.dirname(await realpath(file).catch(() => file))));
        const base = path.basename(file), variant = base === DOC_NAME ? '' : base.slice(3, -5).replace(/^\./, '');
        const q = new URLSearchParams({ id: `p:${key}`, ...(variant ? { variant } : {}), phone: '1' });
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
    if (await handleGraphic(req, res, url, doc)) return true;
    if (await handleFile(req, res, url, mediaOk)) return true;
    if (await handleThumbs(req, res, url, mediaOk)) return true;
    if (await handleWave(req, res, url, mediaOk)) return true;
    return handle(req, res, url);
  }
  return { open, versions, handle: serve, docOk };
}
