// 手机端「剪辑」预览页（/edit/cut/film）：生成中按播放显示缓冲进度，出好后从头放；视频贴顶，使用原生进度条。
// 外壳说页面切走了（{ catbox: 'shown', on: false }）就暂停。在无界面 Chrome 里真放一段视频。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, box, browser } from './browser.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
const skip = !CHROME ? '这台机器上没有 chrome-headless-shell' : !ffmpeg ? '没有 ffmpeg' : false;

test('预览页：生成中按播放显示缓冲进度，出好后从头放；画面贴顶，原生进度条能拖；切走就暂停', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-ui-'));
  const sample = (name, size) => new Promise((ok, no) => execFile('ffmpeg', [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=15`,
    '-t', '6', '-c:v', 'libvpx-vp9', '-b:v', '200k', path.join(dir, name),
  ], e => (e ? no(e) : ok())));
  await Promise.all([sample('clip.webm', '320x240'), sample('portrait.webm', '180x320')]);
  let stream = { key: 'k1', status: 'running', message: '排队中', available: false, mp4: false, segments: 0, duration: 6 };
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/edit/cut/film') {
      return cut.handle({ req, res, url, send: (c, b) => { res.writeHead(c); res.end(JSON.stringify(b)); }, body: async () => ({}) });
    }
    if (/^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)))); }
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', 'cut', path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/api/variants') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ variants: [{ id: '', label: '横屏' }, { id: 'portrait', label: '竖屏' }] }));
    }
    if (url.pathname === '/edit/cut/stream') {
      const preview = url.searchParams.get('variant') === 'portrait'
        ? { ...stream, key: 'portrait', mp4Url: '/portrait.webm', width: 180, height: 320 }
        : stream;
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(preview));
    }
    if (url.pathname === '/clip.webm' || url.pathname === '/portrait.webm') {
      const clip = path.join(dir, url.pathname.slice(1));
      const size = (await stat(clip)).size, m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (!m) { res.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': size, 'Accept-Ranges': 'bytes' }); return createReadStream(clip).pipe(res); }
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : size - 1;
      res.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${size}`, 'Accept-Ranges': 'bytes' });
      return createReadStream(clip, { start: a, end: b }).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`等不到：${what}`); };
    const page = `http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}`;
    await ed.open(page, 390, 700, `!!document.getElementById('v') && !document.body.classList.contains('empty')`);
    await until(`!document.getElementById('buf').hidden && /电脑正在生成预览/.test(document.getElementById('buf-text').textContent)`, '还没有能看的：没按播放也在画面正中写着进度');
    await ed.run(`(() => { const v = document.getElementById('v'); v.muted = true; v.play().catch(() => {}); })()`);
    await until(`!document.getElementById('buf').hidden`, '按了播放、还没视频：显示缓冲');
    assert.match(await ed.run(`document.getElementById('buf-text').textContent`), /电脑正在生成预览/);
    // 出好了：自动换上、从头放、遮罩收起
    stream = { key: 'k1', status: 'complete', available: true, mp4: true, mp4Url: '/clip.webm', url: '/none.m3u8', segments: 3, duration: 6, width: 320, height: 240 };
    await until(`(() => { const v = document.getElementById('v'); return !v.paused && v.currentTime > 0.3 && document.getElementById('buf').hidden; })()`, '出好后自动开放');
    assert.ok(await ed.run(`document.getElementById('v').currentTime < 3`), '从头放');
    assert.equal(await ed.run(`document.querySelectorAll('input[type="range"]').length`), 0, '只用播放器原生进度条');
    const video = await ed.run(box('#v'));
    assert.equal(video.y, (await ed.run(box('#vtabs'))).bottom, '横屏视频贴顶');
    const bar = await ed.run(box('.rail'));
    assert.equal(bar.y, video.bottom, '按钮排在视频下面');
    assert.ok(bar.bottom < 700, '剩余空间留在下方');
    // 下载暂时没动静（stalled）或等过数据没补发 playing：画面在走就收起遮罩，不一直显示「正在缓冲」
    await ed.run(`document.getElementById('v').dispatchEvent(new Event('stalled'))`);
    assert.equal(await ed.run(`document.getElementById('buf').hidden`), true, 'stalled 不当缓冲');
    await ed.run(`document.getElementById('v').dispatchEvent(new Event('waiting'))`);
    await until(`document.getElementById('buf').hidden`, '等过数据、画面接着走就收起遮罩');
    // 暂停后把原生滑块从左侧拖到右侧，再核对暂停时的播放位置。
    await ed.run(`(() => { const v = document.getElementById('v'); v.pause(); v.currentTime = 1; })()`);
    await until(`!document.getElementById('v').seeking`, '回到第 1 秒');
    const { nodes } = (await ed.send('Accessibility.getFullAXTree')).result;
    const timeline = nodes.find(node => node.role.value === 'slider' && node.name?.value !== 'volume');
    assert.ok(timeline, '能找到原生播放进度滑块');
    const { model } = (await ed.send('DOM.getBoxModel', { backendNodeId: timeline.backendDOMNodeId })).result;
    const [left, top, right, , , bottom] = model.content;
    await ed.drag(left + (right - left) * 0.2, (top + bottom) / 2, (right - left) * 0.55);
    await until(`document.getElementById('v').currentTime > 3.5`, '原生进度条拖到视频后半段');
    await ed.run(`document.getElementById('v').play()`);
    await until(`!document.getElementById('v').paused`, '拖动后继续播放');
    // 外壳说切走了：暂停，不再想放
    await ed.run(`window.postMessage({ catbox: 'shown', on: false }, '*')`);
    await until(`document.getElementById('v').paused`, '切走就暂停');
    assert.equal(await ed.run(`document.getElementById('buf').hidden`), true, '暂停了不压遮罩');
    await ed.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 520, deviceScaleFactor: 1, mobile: false });
    await ed.run(`document.querySelector('#vtabs button:last-child').click()`);
    await until(`document.getElementById('v').src.endsWith('/portrait.webm')`, '切换到竖屏版本');
    await ed.run(`(() => { const v = document.getElementById('v'); v.muted = true; v.play().catch(() => {}); })()`);
    await until(`document.getElementById('v').videoHeight === 320`, '竖屏视频加载');
    const portrait = await ed.run(box('#v'));
    const actions = await ed.run(box('.rail'));
    assert.equal(portrait.y, (await ed.run(box('#vtabs'))).bottom, '竖屏视频贴顶');
    assert.equal(actions.y, portrait.bottom, '操作栏紧跟视频');
    assert.ok(portrait.h < portrait.w * 320 / 180 && actions.bottom <= 520, '短屏手机上视频缩到按钮上方');
    assert.deepEqual(ed.errors, []);
  } finally {
    await ed?.close(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('素材卡片：列出素材和用没用，导入素材的文件传上去再加进素材表；导出：导出中显示进度，导好了自己带 download=1 取成片、不用再按', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-ui2-'));
  const pickFile = path.join(dir, '外拍.png');
  await writeFile(pickFile, 'png');
  const media = [{ id: 'm1', name: '口播', kind: 'video', duration: 75, used: true, missing: false }, { id: 'm2', name: '配图', kind: 'image', duration: 0, used: false, missing: false }];
  const hits = [];
  let exp = { status: 'idle' };
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const body = async () => { let t = ''; for await (const d of req) t += d; return t; };
    hits.push(`${req.method} ${url.pathname}${url.searchParams.get('download') ? '?download=1' : ''}`);
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (/^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)))); }
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', 'cut', path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/stream') return json({ key: 'k1', status: 'complete', available: true, mp4: false, url: '/none.m3u8', segments: 1, duration: 6 });
    if (url.pathname === '/edit/cut/assets' && req.method === 'GET') return json({ media });
    // 和真服务一样：改东西的请求没带标记就不收
    if (req.method === 'POST' && req.headers['x-cupcat'] !== '1') return json({ error: '缺少本机请求标记' }, 403);
    if (url.pathname === '/api/edit/upload') { await body(); media.push({ id: 'm3', name: '外拍', kind: 'image', duration: 0, used: false, missing: false }); return json({ name: url.searchParams.get('name'), size: 3 }); }
    if (url.pathname === '/edit/cut/assets' && req.method === 'POST') { const j = JSON.parse(await body()); return json({ added: j.names.length }); }
    if (url.pathname === '/edit/cut/export' && req.method === 'POST') { exp = { status: 'running', progress: 40 }; return json(exp); }
    if (url.pathname === '/edit/cut/export') { const now = exp; if (exp.status === 'running') exp = { status: 'done', name: '样片.mp4', size: 100, url: '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/final/x.mp4' }; return json(now); }
    if (url.pathname.startsWith('/edit/cut/file/')) { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="x.mp4"' }); return res.end('x'); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`等不到：${what}`); };
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}`, 390, 700, `!!document.getElementById('v') && !document.body.classList.contains('empty')`);
    await ed.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    // 导出：按下开始，导出中显示进度，导好了接着存，按钮还叫「导出」
    await until(`!document.getElementById('export').hidden && document.getElementById('export').textContent === '导出'`, '导出按钮');
    assert.ok((await ed.run(box('#export'))).bottom <= 700, '导出按钮在屏幕内');
    await ed.run(`document.getElementById('export').click()`);
    await until(`/^导出中/.test(document.getElementById('export').textContent)`, '在导');
    await until(`document.getElementById('export').textContent === '导出' && exportState.status === 'done'`, '导好了');
    for (let i = 0; i < 50 && !hits.includes('GET /edit/cut/file/p%3A%E6%A0%B7%E7%89%87/final/x.mp4?download=1'); i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(hits.some(h => h.endsWith('/final/x.mp4?download=1')), `导好了带 download=1 去取：${hits.join(', ')}`);
    // 素材卡片
    await ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
    await until(`document.querySelectorAll('#a-list .a-row').length === 2`, '素材列出来');
    assert.equal(await ed.run(`getComputedStyle(document.querySelector('.film')).display`), 'none', '素材卡片不显示播放器');
    // 外壳换深浅色，页面跟着换
    const paper = () => ed.run(`getComputedStyle(document.body).backgroundColor`);
    for (const [tone, want] of [['dark', 'rgb(22, 23, 28)'], ['light', 'rgb(255, 255, 255)']]) {
      await ed.run(`window.postMessage({ catbox: 'tone', tone: '${tone}' }, '*')`);
      await until(`getComputedStyle(document.body).backgroundColor === '${want}'`, `换成 ${tone}（现在是 ${await paper()}）`);
    }
    assert.deepEqual(await ed.run(`[...document.querySelectorAll('#a-list .a-row')].map(r => [r.querySelector('.a-name').textContent, r.querySelector('.a-badge').getAttribute('aria-label')])`), [['口播', '已用上'], ['配图', '没用上']]);
    assert.match(await ed.run(`document.getElementById('a-sum').textContent`), /2 个素材 · 时间轴上用了 1 个/);
    // 导入素材：选一个文件，传上去、加进素材表、清单刷新
    const { root } = (await ed.send('DOM.getDocument')).result;
    const { nodeId } = (await ed.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#pick' })).result;
    await ed.send('DOM.setFileInputFiles', { nodeId, files: [pickFile] });
    await until(`document.querySelectorAll('#a-list .a-row').length === 3`, '导入后清单多一条');
    assert.ok(hits.includes('POST /api/edit/upload') && hits.includes('POST /edit/cut/assets'), hits.join(', '));
    assert.equal(await ed.run(`document.getElementById('import').disabled`), false);
    assert.deepEqual(ed.errors, []);
  } finally {
    await ed?.close(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('导入素材：卡住时能取消，取消后接着传下一个；一直没进度自己报出来、能重试；电脑拒收显示原因', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-ui3-'));
  const files = ['卡住.mp4', '第二个.mp4'].map(n => path.join(dir, n));
  await writeFile(files[0], Buffer.alloc(30 * 1024 * 1024)); await writeFile(files[1], 'ok');
  const dropped = [], added = [], ups = new Map();
  let mode = 'hang';
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const body = async () => { let t = ''; for await (const d of req) t += d; return t; };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (/^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)))); }
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', 'cut', path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/assets' && req.method === 'GET') return json({ media: [] });
    if (url.pathname === '/edit/cut/assets') { added.push(...JSON.parse(await body()).names); return json({ added: 1 }); }
    if (url.pathname === '/api/edit/upload') {
      const drop = url.searchParams.get('drop'), name = url.searchParams.get('name');
      if (drop) { dropped.push(ups.get(drop)); return json({ dropped: true }); }
      ups.set(url.searchParams.get('up'), name);
      if (mode === 'hang' && name === '卡住.mp4') return;   // 一个字节也不读、也不回话
      await body();
      return mode === 'refuse' ? json({ error: '文件太大了' }, 400) : json({ name });
    }
    json({}, 404);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run(`document.getElementById('a-up').innerText`)}`); };
    const choose = async list => {
      const { root } = (await ed.send('DOM.getDocument')).result;
      const { nodeId } = (await ed.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#pick' })).result;
      await ed.send('DOM.setFileInputFiles', { nodeId, files: list });
    };
    const rows = `[...document.querySelectorAll('#a-up .a-row')]`;
    const press = text => ed.run(`${rows}[0].querySelectorAll('button').forEach(b => { if (!b.hidden && b.textContent === '${text}') b.click(); })`);
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
    await ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
    // 两个一起选：每行都有取消，都在屏幕里、不挤出去
    await choose(files);
    await until(`${rows}.length === 2 && ${rows}[0].innerText.includes('正在上传')`, '两行，第一个在传');
    // 每行写大小，列表上面一行写总进度（第几个、一共多少）
    assert.match(await ed.run(`${rows}[0].querySelector('.a-detail').textContent`), /MB/);
    assert.match(await ed.run(`${rows}[1].querySelector('.a-detail').textContent`), /^\d+ KB$/);
    assert.match(await ed.run(`document.querySelector('.a-upsum').hidden ? '' : document.querySelector('.a-upsum').textContent`), /^第 1\/2 个 · 共 \d+%/);
    assert.equal(await ed.run(`${rows}.every(r => { const b = [...r.querySelectorAll('button')].find(x => !x.hidden && x.textContent === '取消').getBoundingClientRect(); return b.width > 0 && b.right <= innerWidth; })`), true);
    await press('取消');
    await until(`${rows}.length === 0`, '取消了卡住的，第二个传完');
    assert.equal(await ed.run(`document.querySelector('.a-upsum').hidden`), true, '传完了总进度收起');
    assert.deepEqual(dropped, ['卡住.mp4']); assert.deepEqual(added, ['第二个.mp4']);
    // 没有进度：自己报出来，点重试传上
    await ed.run(`window.sendFile.limits.stall = 1000`);
    await choose([files[0]]);
    await until(`${rows}[0]?.innerText.includes('一直没有进度')`, '自己报没有进度');
    assert.equal(dropped.length, 2, '停下的也告诉电脑别留');
    mode = 'ok';
    await press('重试');
    await until(`${rows}.length === 0`, '重试传上了');
    assert.deepEqual(added, ['第二个.mp4', '卡住.mp4']);
    mode = 'refuse';
    await choose([files[1]]);
    await until(`${rows}[0]?.innerText.includes('文件太大了')`, '拒收的原因');
    await press('取消');
    assert.equal(await ed.run(`${rows}.length`), 0);
  } finally {
    await ed?.close(); server.closeAllConnections(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('导入入口：主按钮只要图片和视频（安卓直接开照片选择器），「导入其他文件」不限类型；照片、视频、音频都传得上，用不了的说一声，取消选择什么都不发生', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-ui-pick-')), at = n => path.join(dir, n);
  for (const n of ['照片.jpg', '视频.mp4', '配乐.mp3', '说明.pdf']) await writeFile(at(n), 'x');
  const added = [];
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const body = async () => { let t = ''; for await (const d of req) t += d; return t; };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (/^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)))); }
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', 'cut', path.basename(url.pathname)))); }
    if (/^\/lang(-en)?\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(here, '..', 'web', path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/assets' && req.method === 'GET') return json({ media: [] });
    if (url.pathname === '/edit/cut/assets') { added.push(...JSON.parse(await body()).names); return json({ added: 1 }); }
    if (url.pathname === '/api/edit/upload') { await body(); return json({ name: url.searchParams.get('name') }); }
    json({}, 404);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await cond()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`等不到：${what}`); };
    const choose = async (selector, names) => {
      const { root } = (await ed.send('DOM.getDocument')).result;
      const { nodeId } = (await ed.send('DOM.querySelector', { nodeId: root.nodeId, selector })).result;
      await ed.send('DOM.setFileInputFiles', { nodeId, files: names.map(at) });
    };
    for (const lang of ['zh', 'en']) {
      await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?lang=${lang}&id=${encodeURIComponent('p:样片')}`, 360, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
      await ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
      const [other, main] = await ed.run(`['import-other', 'import'].map(i => { const r = document.getElementById(i).getBoundingClientRect(); return { left: r.left, right: r.right }; })`);
      assert.ok(other.left > 0 && other.right <= main.left && main.right <= 360, `${lang} 两个入口并排、不挤出屏幕`);
      assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true);
    }
    // 点哪个按钮开哪个选择器，都是一步
    await ed.run(`window.opened = []; for (const i of document.querySelectorAll('input[type=file]')) i.click = () => opened.push([i.id, i.accept, i.multiple]); document.getElementById('import').click(); document.getElementById('import-other').click()`);
    assert.deepEqual(await ed.run('opened'), [['pick', 'image/*,video/*', true], ['pick-other', '', true]]);
    await choose('#pick', ['照片.jpg', '视频.mp4']);
    await until(() => added.length === 2, '照片和视频传上去');
    await choose('#pick-other', ['配乐.mp3', '说明.pdf']);
    await until(() => added.length === 3, '音频传上去');
    assert.deepEqual(added, ['照片.jpg', '视频.mp4', '配乐.mp3'], '用不了的不传');
    assert.match(await ed.run(`document.getElementById('cue-toast').textContent`), /^1 skipped/);
    assert.equal(await ed.run(`(() => { const t = document.getElementById('cue-toast'); return t.scrollWidth <= t.clientWidth; })()`), true, '提示没被截掉');
    // 取消选择：没有文件回来
    await ed.run(`for (const i of document.querySelectorAll('input[type=file]')) { i.dispatchEvent(new Event('cancel')); i.dispatchEvent(new Event('change')); }`);
    assert.deepEqual([added.length, await ed.run(`document.querySelectorAll('#a-up .a-row').length`), await ed.run(`document.getElementById('import').disabled`)], [3, 0, false]);
    assert.deepEqual(ed.errors, []);
    if (process.env.SHOT) { const r = await ed.send('Page.captureScreenshot', {}); await writeFile(process.env.SHOT, Buffer.from(r.result.data, 'base64')); }
  } finally {
    await ed?.close(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
