#!/usr/bin/env node
// VibeCut 独立剪辑服务（零 CatBox / cupcat 依赖）：在原生 Codex / Claude 下可直接通过 --dir 与 --port 启动完整时间轴、手机低清预览与录音室。
// 用法：node server.mjs --dir <视频项目目录> [--port 4370] [--host 127.0.0.1]
//       node server.mjs --multi [--port 4372]   CatBox 里用：一个服务管多个剪辑项目，/open?dir=<项目目录> 打开那个项目（只认有 .catbox/ 的 CatBox 对话目录）
import http from 'node:http';
import { createReadStream, existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject } from './engine/core/model.mjs';
import { fromOtio } from './engine/core/otio.mjs';
import { writeDoc } from './engine/store.mjs';
import { fromHere, handle, handleFile, handleThumbs, handleWave, handleDoc, handleDeliver, mediaPaths } from './engine/serve.mjs';
import { createRecorderServer } from './src/voice-recorder.mjs';
import { withToolPath } from './compat/deps.mjs';
import { handleFunctions } from './engine/tools/functions.mjs';
import { IS_WIN, strayNetPath, tagResponse } from './engine/tools/portable.mjs';

withToolPath();

const appDir = path.dirname(fileURLToPath(import.meta.url));

const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile/i;

function parseArgs(argv) {
  const opts = { dir: process.cwd(), port: 4370, host: '127.0.0.1', multi: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--multi') opts.multi = true;
  }
  return opts;
}

async function resolveProjectDir(rootDir) {
  const abs = path.resolve(rootDir);
  if (existsSync(path.join(abs, 'project', '剪辑.otio')) || existsSync(path.join(abs, 'sources')) || existsSync(path.join(abs, 'project'))) {
    return abs;
  }
  const videosDir = path.join(abs, 'videos');
  if (existsSync(videosDir)) {
    const entries = await readdir(videosDir, { withFileTypes: true }).catch(() => []);
    const first = entries.find(d => d.isDirectory() && !d.name.startsWith('.'));
    if (first) return path.join(videosDir, first.name);
  }
  return abs;
}

async function ensureDoc(projectDir) {
  const doc = path.join(projectDir, 'project', '剪辑.otio');
  if (!existsSync(doc)) {
    await mkdir(path.dirname(doc), { recursive: true });
    await writeDoc(doc, createProject({ name: path.basename(projectDir), autoSize: true }), { who: 'init' });
  }
  return doc;
}

async function findPreviewVideo(projectDir) {
  const realRoot = await realpath(projectDir).catch(() => '');
  if (!realRoot) return '';
  const same = IS_WIN ? v => v.toLowerCase() : v => v;
  const prefix = same(realRoot + path.sep);
  for (const sub of ['final', path.join('project', '.cache'), 'drafts']) {
    const dir = path.join(projectDir, sub);
    const names = await readdir(dir).catch(() => []);
    for (const n of names) {
      if (!/\.mp4$/i.test(n) || n.startsWith('.')) continue;
      const full = await realpath(path.join(dir, n)).catch(() => '');
      if (full && same(full).startsWith(prefix)) return full;
    }
  }
  return '';
}

// 服务端拼的页面用哪种语言：网址的 ?lang= 先算，没有就看浏览器语言（zh 开头走中文，其余英文）
const pageLang = (req, url) => { const q = url.searchParams.get('lang'); return q === 'zh' || q === 'en' ? q : /^\s*zh/i.test(req.headers['accept-language'] || '') ? 'zh' : 'en'; };
// 网址没写语言的照本域记着的来；外壳换语言时换成那种语言重开这一页
const LANG_SWITCH = `<script>(()=>{const go=l=>{if((l==='zh'||l==='en')&&l!==document.documentElement.lang.slice(0,2)){const u=new URL(location.href);u.searchParams.set('lang',l);location.replace(u)}};addEventListener('message',e=>{if(e.data&&e.data.catbox==='lang')go(e.data.lang)});try{if(!new URL(location.href).searchParams.get('lang'))go(localStorage.getItem('catbox.lang'))}catch{}})()</script>`;

// 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
const SAFE = `<script>addEventListener('message',e=>{if(e.data&&e.data.catbox==='safe')for(const k of ['top','right','bottom','left','exit'])document.documentElement.style.setProperty('--safe-'+k,(Number(e.data[k])||0)+'px')})</script>`;

function filmHtml(projectName, hasVideo, stream, lang) {
  const en = lang === 'en';
  const title = projectName.replace(/[<>&"]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[s]));
  return `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>${title} · ${en ? 'Preview' : '预览'}</title><script src="/vibecut/web/tone.js"></script><style>
:root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:calc(16px + max(env(safe-area-inset-top, 0px), var(--safe-top, 0px))) calc(16px + max(env(safe-area-inset-right, 0px), var(--safe-right, 0px))) calc(16px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px))) calc(16px + max(env(safe-area-inset-left, 0px), var(--safe-left, 0px)));font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;background:canvas;color:canvastext}
video{max-width:100%;max-height:76dvh;border-radius:12px;background:#000}p{margin:0;opacity:.72}a{color:inherit}
</style></head><body>${hasVideo ? `<video controls playsinline preload="metadata" src="${stream}"></video>` : `<p>${en ? 'No finished video yet. Export one to final/*.mp4, then refresh to play it.' : '暂无可预览成片，导出到 final/*.mp4 后刷新即可播放。'}</p>`}<p translate="no">${title}</p>${LANG_SWITCH}${SAFE}</body></html>`;
}

export async function createStandaloneServer({ dir = process.cwd(), port = 4370, host = '127.0.0.1', multi = false } = {}) {
  // 多项目模式（CatBox）：projectDir / docFile 跟着最近一次 /open 走；开过的项目都记下，它们的文件都能读
  let projectDir = await resolveProjectDir(dir);
  let docFile = multi ? '' : await ensureDoc(projectDir);
  let projectName = path.basename(projectDir);
  const opened = new Map(); // 项目目录 → 工程文件
  if (!multi) opened.set(projectDir, docFile);
  // 只认具体对话目录（含 .catbox/chat.json），拒绝把顶层 chats/（只有 AGENTS.md 和 .catbox/ 里的清单）当项目打开
  // 网络路径不去碰（光看一眼就会连那台主机），已经打开的项目除外
  const isCatboxProject = d => !strayNetPath(path.resolve(d), [...opened.keys()]) && existsSync(path.join(d, '.catbox', 'chat.json'));
  async function openProject(d) {
    const dir = path.resolve(d);
    const doc = await ensureDoc(dir);
    opened.set(dir, doc);
    const realDir = (() => { try { return realpathSync.native(dir); } catch { return dir; } })();
    openedReal.set(realDir, doc);
    projectDir = dir;
    docFile = doc;
    projectName = path.basename(dir);
  }
  const openedReal = new Map();
  if (!multi) openedReal.set((() => { try { return realpathSync.native(projectDir); } catch { return projectDir; } })(), docFile);
  // Windows 的路径不分大小写（盘符常一边 c: 一边 C:），比的时候统一成小写
  const same = IS_WIN ? v => v.toLowerCase() : v => v;
  const hasSecretSeg = rel => rel.split(/[\\/]/).some(seg => seg === '.local' || seg === '.ssh' || seg === '.gnupg' || seg === '.git' || /^\.env(\.|$)/i.test(seg));
  const ownerOf = file => [...openedReal.keys()].find(d => {
    const prefix = same(d + path.sep);
    if (!same(file).startsWith(prefix)) return false;
    return !hasSecretSeg(file.slice(d.length + 1));
  });

  // 录音服务一个项目一份：开了别的项目，这个项目录到一半的不断。几个请求同时进来只起一份，没起成的下次再起；按项目目录算稳定编号挂载在同端口 /recorder/<id>/ 下（经 /svc/ 反代也能直接访问）
  const recorders = new Map();
  const recorderById = new Map();
  function ensureRecorder(dir) {
    if (!recorders.has(dir)) {
      const id = createHash('sha256').update(dir).digest('hex').slice(0, 12);
      const token = randomBytes(16).toString('hex');
      const job = createRecorderServer({ projectDir: dir, token, port: 0 }).then(server => ({ id, server, token }));
      recorders.set(dir, job);
      recorderById.set(id, job);
      job.catch(() => { recorders.delete(dir); recorderById.delete(id); });
    }
    return recorders.get(dir);
  }
  async function proxyRecorder(req, res, url, id, subPath) {
    const job = recorderById.get(id);
    if (!job) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('未找到录音室'); return; }
    const { server: rec } = await job;
    const recPort = rec.address()?.port;
    const upOrigin = `http://127.0.0.1:${recPort}`;
    const headers = { ...req.headers, host: `127.0.0.1:${recPort}` };
    if (headers.origin) headers.origin = upOrigin;
    delete headers['accept-encoding'];
    await new Promise(resolve => {
      const up = http.request({
        hostname: '127.0.0.1',
        port: recPort,
        method: req.method,
        path: `${subPath}${url.search}`,
        headers,
      }, upRes => {
        const outHeaders = { ...upRes.headers };
        if (multi && typeof outHeaders['content-security-policy'] === 'string') {
          outHeaders['content-security-policy'] = outHeaders['content-security-policy'].replace(/frame-ancestors\s+[^;]+/i, "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
        }
        res.writeHead(upRes.statusCode || 502, outHeaders);
        pipeline(upRes, res, () => resolve());
      });
      up.on('error', () => {
        if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('录音室暂时不可用'); }
        else res.destroy();
        resolve();
      });
      req.on('aborted', () => { up.destroy(); resolve(); });
      if (req.method === 'GET' || req.method === 'HEAD') up.end();
      else pipeline(req, up, () => {});
    });
  }
  // 看片、录音这些页的地址带着是哪个项目（dir）：几个项目同时开着各看各的；没带的是最近打开的那个
  const dirOf = url => { const d = url.searchParams.get('dir') || ''; return d && opened.has(path.resolve(d)) ? path.resolve(d) : projectDir; };

  const allowedDoc = async file => {
    if (strayNetPath(path.resolve(file), [...opened.keys(), ...openedReal.keys()])) return false;
    const resolved = await realpath(path.resolve(file)).catch(() => path.resolve(file));
    const owner = ownerOf(resolved);
    return [...opened.values()].includes(resolved) || Boolean(owner && same(resolved).startsWith(same(path.join(owner, 'project') + path.sep)) && resolved.endsWith('.otio'));
  };

  // 开着的工程里引用的素材（照工程里写的）
  const mediaIn = async () => (await Promise.all([...opened.values()].map(doc => readFile(doc, 'utf8').then(t => [...mediaPaths(fromOtio(JSON.parse(t)))], () => []).catch(() => [])))).flat();
  const allowedMedia = async file => {
    // 素材可以放在网络盘上：工程里引用了的照放，别的网络路径不去碰
    if (strayNetPath(path.resolve(file)) && strayNetPath(path.resolve(file), [...opened.keys(), ...openedReal.keys(), ...await mediaIn()])) return false;
    const resolved = await realpath(path.resolve(file)).catch(() => '');
    if (!resolved) return false;
    if (ownerOf(resolved)) return true;
    for (const doc of opened.values()) {
      try {
        for (const p of mediaPaths(fromOtio(JSON.parse(await readFile(doc, 'utf8'))))) {
          const mp = await realpath(p).catch(() => path.resolve(p));
          if (same(mp) === same(resolved)) return true;
        }
      } catch {}
    }
    return false;
  };

  // 哪个请求出了没料到的错都只坏它自己：记日志、回一句话，服务照常
  const server = http.createServer((req, res) => {
    tagResponse(res);
    route(req, res).catch(e => {
      console.error(`请求出错 ${req.method} ${String(req.url).split('?')[0]}：${e?.stack || e}`);
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('这一步没做成，稍后再试');
    });
  });
  async function route(req, res) {
    // 在 CatBox 里用（--multi）：只许本机的页面嵌，别的网站嵌进去就能骗人点；独立用时不设，各家 Agent 的预览栏来源不一
    if (multi) res.setHeader('Content-Security-Policy', "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
    if (!fromHere(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('只给本机用'); return; }
    let url;
    try { url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`); }
    catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad Request'); return; }
    const isPhone = url.searchParams.get('phone') === '1' || MOBILE_UA.test(req.headers['user-agent'] || '');
    const langQ = url.searchParams.get('lang') ? `&lang=${encodeURIComponent(url.searchParams.get('lang'))}` : '';

    if (req.method === 'GET' && url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, mode: 'standalone', project: projectName, dir: projectDir, doc: docFile }));
      return;
    }

    // 独立剪辑模式下没有自媒体排期服务：给空清单避免前端查询排期时刷 404
    if (req.method === 'GET' && (url.pathname === '/api/edit/sessions' || url.pathname === '/api/calendar')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(url.pathname === '/api/calendar' ? { videos: [] } : { sessions: [] }));
      return;
    }

    if (multi && req.method === 'GET' && url.pathname === '/open') {
      const d = url.searchParams.get('dir') || '';
      if (!d || !path.isAbsolute(d) || !isCatboxProject(d)) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('不是 CatBox 项目目录'); return; }
      await openProject(d);
      res.writeHead(302, { Location: isPhone ? `/film?dir=${encodeURIComponent(path.resolve(d))}${langQ}` : `/vibecut/?file=${encodeURIComponent(opened.get(path.resolve(d)))}${langQ}` });
      res.end();
      return;
    }

    if (multi && !docFile && url.pathname !== '/api/health') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      const en = pageLang(req, url) === 'en';
      res.end(`<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><script src="/vibecut/web/tone.js"></script></head><body style="font:14px -apple-system,sans-serif;display:grid;place-items:center;height:90vh;opacity:.7">${en ? 'Open the Edit page of a video project in CatBox' : '在 CatBox 里点开一个剪辑项目的「剪辑」页'}${LANG_SWITCH}</body></html>`);
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const target = isPhone ? `/film${langQ ? `?${langQ.slice(1)}` : ''}` : `/vibecut/?file=${encodeURIComponent(docFile)}${langQ}`;
      res.writeHead(302, { Location: target });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/film') {
      const dir = dirOf(url), video = await findPreviewVideo(dir);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(filmHtml(path.basename(dir), Boolean(video), multi ? `/stream?dir=${encodeURIComponent(dir)}` : '/stream', pageLang(req, url)));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/stream') {
      const video = await findPreviewVideo(dirOf(url));
      if (!video) { res.writeHead(404); res.end('暂无预览视频'); return; }
      const size = (await stat(video)).size;
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      let range = null;
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
        const stop = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
        if (size === 0 || (!m[1] && Number(m[2]) === 0) || start >= size || stop < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}` });
          res.end();
          return;
        }
        range = { start, stop };
      }
      if (range) res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': range.stop - range.start + 1, 'Content-Range': `bytes ${range.start}-${range.stop}/${size}`, 'Accept-Ranges': 'bytes' });
      else res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
      if (!res.destroyed) pipeline(createReadStream(video, range ? { start: range.start, end: range.stop } : {}), res, () => {});
      return;
    }

    if (req.method === 'GET' && url.pathname === '/recorder') {
      const { id, token } = await ensureRecorder(dirOf(url));
      const qs = new URLSearchParams({ key: token });
      if (isPhone) qs.set('phone', '1');
      for (const k of ['lang', 'tone']) {
        const v = url.searchParams.get(k);
        if (v) qs.set(k, v);
      }
      res.writeHead(302, { Location: `/recorder/${id}/?${qs}` });
      res.end();
      return;
    }

    const recMatch = /^\/recorder\/([0-9a-f]{12})(\/.*)?$/.exec(url.pathname);
    if (recMatch) {
      const [, recId, tail] = recMatch;
      if (!tail) {
        res.writeHead(302, { Location: `/recorder/${recId}/${url.search}` });
        res.end();
        return;
      }
      await proxyRecorder(req, res, url, recId, tail);
      return;
    }

    // 剪辑页的界面语言词典由 CupCat 底座提供；同在一个 CatBox 里就直接用，没有就给个空脚本
    if (req.method === 'GET' && (url.pathname === '/lang.js' || url.pathname === '/lang-en.js')) {
      const text = await readFile(path.join(appDir, '..', 'media', 'media', 'web', url.pathname.slice(1)), 'utf8').catch(() => '');   // templates/vibecut 旁边的 templates/media
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Catbox-Live': '1' });
      res.end(text);
      return;
    }

    // 设置页列功能；这里没有对话，「更改」把话交回页面让用户自己贴给 Agent
    if (url.pathname.startsWith('/edit/cut/functions')) {
      if (!fromHere(req)) { res.writeHead(403); res.end(); return; }
      const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
      const body = async () => { let t = ''; for await (const c of req) { t += c; if (t.length > 65536) return {}; } try { return JSON.parse(t); } catch { return {}; } };
      if (await handleFunctions({ req, url, send, body })) return;
    }

    if (await handleDoc(req, res, url, allowedDoc)) return;
    if (await handleDeliver(req, res, url, allowedDoc)) return;
    if (await handleFile(req, res, url, allowedMedia)) return;
    if (await handleThumbs(req, res, url, allowedMedia)) return;
    if (await handleWave(req, res, url, allowedMedia)) return;
    if (await handle(req, res, url)) return;

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('未找到页面');
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  return {
    server,
    port: typeof addr === 'object' && addr ? addr.port : port,
    host,
    projectDir,
    docFile,
    async close() {
      for (const job of recorders.values()) {
        const rec = await job.then(r => r.server, () => null);
        rec?.closeAllConnections?.();
        if (rec) await new Promise(resolve => rec.close(() => resolve()));
      }
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const app = await createStandaloneServer(opts);
  console.log(opts.multi ? `VibeCut 剪辑服务（多项目）已启动：http://${app.host}:${app.port}/open?dir=<项目目录>` : `VibeCut 独立剪辑服务已启动：http://${app.host}:${app.port} （项目：${app.projectDir}）`);
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
