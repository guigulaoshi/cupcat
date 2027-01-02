// 手机纯录音页的上传：卡住时能取消，取消后录好的这一段还在、点「重新上传」能传上；英文界面不漏中文。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';
import { until as untilTrue, until as waitFor } from './until.mjs';

const cutDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cut');

test('录音页：上传卡住能取消，留着的这一段能重新上传', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-up-'));
  let hang = true, drops = 0, saved = 0;
  const addedAssets = [];
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') { req.headers['user-agent'] = 'Android Mobile'; return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) }); }
    if (url.pathname === '/edit/cut/assets' && req.method === 'POST') {
      let b = ''; for await (const d of req) b += d;
      addedAssets.push(JSON.parse(b));
      return json({ added: 1 });
    }
    if (url.pathname === '/api/edit/upload') {
      if (url.searchParams.has('drop')) { drops++; return json({ dropped: true }); }
      if (req.headers['x-cupcat'] !== '1') return json({}, 403);
      if (hang) return;
      for await (const d of req) void d;
      saved++; return json({ name: 'take.m4a' });
    }
    req.resume(); json({ files: [], text: '', from: '', rev: '' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run('document.body.innerText')}`);
  const shown = i => `(e => !e.hidden && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right <= innerWidth)(document.getElementById('${i}'))`;
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=${encodeURIComponent('p:x')}&lang=en`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
    await ed.run(`(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext();
        return ctx.createMediaStreamDestination().stream;
      };
      window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable({ data: new Blob(['audio'], { type: 'audio/webm' }) });
          this.onstop();
        }
      };
      document.getElementById('toggle').click();
    })()`);
    await until(`document.getElementById('status').textContent === 'Recording'`, '开始录音');
    await ed.run(`document.getElementById('toggle').click()`);
    await until(shown('up-cancel'), '取消按钮');
    await ed.run(`document.getElementById('up-cancel').click()`);
    await until(shown('up-retry'), '重新上传按钮');
    assert.equal(await ed.run(`document.getElementById('toggle').disabled`), false);
    assert.doesNotMatch(await ed.run(`document.getElementById('deck').innerText + document.getElementById('status').innerText`), /[\u4e00-\u9fff]/);
    await waitFor(() => drops === 1, '告诉电脑别留');
    hang = false;
    // 取消过的不自己传；另一个窗口打开同一条视频，也不去传、不去删这个窗口手上的录音
    await ed.run(`dispatchEvent(new Event('online'))`);
    await ed.run(`(() => { const f = document.createElement('iframe'); f.id = 'other'; f.src = location.href; document.body.append(f); })()`);
    await until(`document.getElementById('other').contentWindow.takesReady === true`, '另一个窗口看过设备上的录音');
    assert.equal(await ed.run(`document.getElementById('other').contentDocument.getElementById('up-retry').hidden`), true);
    assert.equal(saved, 0);
    await ed.run(`document.getElementById('up-retry').click()`);
    await until(`document.getElementById('status').textContent === 'Saved'`, '重新上传存好了');
    await until(`!document.getElementById('toast').hidden && document.getElementById('toast').textContent === 'Saved to edit media'`, '弹出已存到剪辑素材提示');
    assert.equal(await ed.run(`document.getElementById('tab-takes')`), null, '不再有已录音频页签');
    assert.equal(saved, 1);
    assert.equal(await ed.run(`document.getElementById('up-retry').hidden`), true);
    await waitFor(async () => addedAssets.length);
    assert.deepEqual(addedAssets, [{ id: 'p:x', names: ['take.m4a'] }], '录完上传后自动调用 /edit/cut/assets 登记进剪辑素材');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音页的稿子：没读到不能写、能重试；在别处改过不盖、让人选；录音键连点只开一路麦', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-script-')), file = path.join(dir, 'project', '文案.txt');
  await mkdir(path.dirname(file)); await writeFile(file, '原稿');
  let down = true, rejectSave = false;
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') req.headers['user-agent'] = 'Android Mobile';
    const body = async () => { let t = ''; for await (const d of req) t += d; return JSON.parse(t); };
    if (url.pathname === '/edit/cut/script' && down) return json({}, 502);
    if (url.pathname === '/edit/cut/script' && req.method === 'POST') {
      const data = await body();
      if (rejectSave) return json({});
      return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => data });
    }
    if (url.pathname.startsWith('/edit/cut/')) return cut.handle({ req, res, url, send: (c, b) => json(b, c), body });
    req.resume(); json({ files: [] });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run('document.body.innerText')}`);
  const write = text => ed.run(`(() => { const b = document.getElementById('script-body'); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input')); })()`);
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=p%3Ax&lang=zh`, 390, 700, `document.readyState === 'complete'`);
    await until(`/没连上/.test(document.getElementById('script-note').textContent) && !document.getElementById('script-a').hidden`, '没读到说一声');
    assert.equal(await ed.run(`document.getElementById('script-body').readOnly`), true);
    down = false;
    await ed.run(`document.getElementById('script-a').click()`);
    await until(`document.getElementById('script-body').value === '原稿' && !document.getElementById('script-body').readOnly`, '重试读到');
    await writeFile(file, 'Agent 的新稿');
    await write('原稿加字');
    await until(`!document.getElementById('script-b').hidden`, '问用哪份');
    assert.equal(await readFile(file, 'utf8'), 'Agent 的新稿');
    await ed.run(`document.getElementById('script-b').click()`);
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '留自己写的');
    assert.equal(await readFile(file, 'utf8'), '原稿加字');
    // 自己接连存几次不算撞上
    await write('再改一次');
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '接着存');
    assert.equal(await readFile(file, 'utf8'), '再改一次');
    // 保存失败时保留输入并允许手动重试
    rejectSave = true;
    await write('待重试新稿');
    await ed.run(`document.getElementById('script-save').click()`);
    await until(`document.getElementById('script-note').textContent.includes('保存失败') && !document.getElementById('script-save').disabled`, '没有保存确认时提示重试');
    assert.equal(await ed.run(`document.getElementById('script-body').value`), '待重试新稿');
    rejectSave = false;
    await ed.run(`document.getElementById('script-save').click()`);
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '手动重试保存成功');
    assert.equal(await readFile(file, 'utf8'), '待重试新稿');
    // 问麦克风的工夫连点两下
    await ed.run(`(() => { window.opens = 0; navigator.mediaDevices.getUserMedia = () => { opens++; return new Promise(() => {}); }; const b = document.getElementById('toggle'); b.click(); b.click(); })()`);
    assert.equal(await ed.run('opens'), 1);
    // 报错正亮着时切换语言：它和麦克风那一行也跟着换
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=p%3Ax&lang=en`, 390, 700, `document.readyState === 'complete'`);
    await ed.run(`navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; document.getElementById('toggle').click()`);
    await until(`!document.getElementById('error').hidden`, '麦克风没许，报出来');
    const shown = () => ed.run(`['error', 'mic-label', 'mic-ask', 'toggle'].map(k => document.getElementById(k).textContent)`), chinese = /[\u4e00-\u9fff]/, en = await shown();
    for (const x of en) assert.doesNotMatch(x, chinese);
    const to = lang => ed.run(`postMessage({ catbox: 'lang', lang: '${lang}' }, '*')`).then(() => until(`document.documentElement.lang === '${lang === 'en' ? 'en' : 'zh-CN'}'`, `换成 ${lang}`));
    await to('zh'); for (const x of await shown()) assert.match(x, chinese);
    await to('en'); assert.deepEqual(await shown(), en);
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音页存稿：长稿不带 keepalive；断网没存上的，回到页面或恢复联网再存；有冲突不硬存；读回来的旧稿不盖刚改的', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-flush-')), file = path.join(dir, 'project', '文案.txt');
  await mkdir(path.dirname(file)); await writeFile(file, '原稿');
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') req.headers['user-agent'] = 'Android Mobile';
    if (url.pathname.startsWith('/edit/cut/')) return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => { const parts = []; for await (const d of req) parts.push(d); return JSON.parse(Buffer.concat(parts).toString()); } });
    req.resume(); json({ files: [] });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run(`document.getElementById('script-note').textContent + JSON.stringify(window.posts?.slice(-3))`)}`);
  // 页面手头的事做完：真去服务器走一个来回
  const settled = async () => { await ed.run(`window.idle = false; fetch('/idle').then(r => r.json()).then(() => { window.idle = true; }); 0`); await until('idle', '走一个来回'); };
  const note = text => `document.getElementById('script-note').textContent === '${text}'`;
  const write = text => ed.run(`(() => { const b = document.getElementById('script-body'); b.value = ${text}; b.dispatchEvent(new Event('input')); })()`);
  const show = on => ed.run(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: ${!on} }); document.dispatchEvent(new Event('visibilitychange')); })()`);
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=p%3Ax&lang=zh`, 390, 700, `document.readyState === 'complete'`);
    await until(`document.getElementById('script-body').value === '原稿'`, '读到稿子');
    // 记下每次存稿带没带 keepalive；down 时当断网，hold 时读稿的回应先扣着
    await ed.run(`(() => {
      window.posts = []; window.reads = 0; window.arrived = 0; window.given = 0; window.down = false; window.hold = null;
      const real = window.fetch;
      window.fetch = async (u, init = {}) => {
        if (!String(u).includes('/edit/cut/script')) return real(u, init);
        if (init.method === 'POST') { posts.push({ keepalive: !!init.keepalive, bytes: new Blob([init.body]).size }); if (down) throw new TypeError('断网'); return real(u, init); }
        reads++;
        const r = await real(u, init);
        arrived++;
        if (hold) { await hold; setTimeout(() => { given++; }); }
        return r;
      };
    })()`);
    // 切走时短稿带 keepalive，超过 60000 字节的不带（按字节算，不按字数）
    await write(`'短稿'`); await show(false);
    await until(note('已保存到电脑'), '短稿存好');
    assert.equal(await ed.run('posts.at(-1).keepalive'), true);
    await write(`'长'.repeat(21000)`); await show(false);
    await until(note('已保存到电脑'), '长稿存好');
    assert.equal(await ed.run('posts.at(-1).bytes > 60000'), true);
    assert.equal(await ed.run('posts.at(-1).keepalive'), false);
    assert.equal(await readFile(file, 'utf8'), '长'.repeat(21000));
    // 断网没存上：回到页面再存；恢复联网再存
    for (const [text, back] of [['回到页面再存', () => show(true)], ['联网了再存', () => ed.run(`window.dispatchEvent(new Event('online'))`)]]) {
      await ed.run('down = true'); await write(`'${text}'`); await show(false);
      await until(note('保存失败，可再试'), '断网没存上');
      await ed.run('down = false'); await back();
      await until(note('已保存到电脑'), text);
      assert.equal(await readFile(file, 'utf8'), text);
    }
    // 没有未存改动：联网不多存一次
    const sent = await ed.run('posts.length');
    await ed.run(`window.dispatchEvent(new Event('online'))`);
    assert.equal(await ed.run('posts.length'), sent);
    // 读稿的回应回来前改过、也存完了：旧回应不盖
    await ed.run(`document.getElementById('script-body').blur(); window.hold = new Promise(r => { window.letGo = r; }); window.readsWas = reads`);
    await show(true);
    await until('reads > readsWas', '开始读');
    await until('arrived >= reads', '旧稿已经读到、压着没给');
    await write(`'读的时候改的'`);
    await until(note('已保存到电脑'), '改的存好');
    await ed.run('hold = null; letGo()');
    await until('given > 0', '旧回应给回去了');
    await settled();
    assert.equal(await ed.run(`document.getElementById('script-body').value`), '读的时候改的');
    // 有冲突：回到页面、联网都不硬存，等人选
    await writeFile(file, '别处改的'); await write(`'我写的'`);
    await until(note('这份稿子刚在别处改过'), '说有冲突');
    const clashed = await ed.run('posts.length');
    await show(true); await ed.run(`window.dispatchEvent(new Event('online'))`);
    await settled();
    assert.equal(await ed.run('posts.length'), clashed);
    assert.equal(await ed.run(`document.getElementById('script-body').value`), '我写的');
    assert.equal(await readFile(file, 'utf8'), '别处改的');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音页在猫窝里：稿子先存进设备的待交箱，不自己存；录到一半页面没了，再打开还在、连上就传', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-held-')), file = path.join(dir, 'project', '文案.txt');
  await mkdir(path.dirname(file)); await writeFile(file, '原稿');
  let up = false, posts = 0; const got = [];
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/shell') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><script>const row = { path: "project/文案.txt", text: "原稿", dirty: false }; window.edits = []; window.catboxOutbox = { offline: false, uidOf: id => id === "v" ? "u" : "", docs: () => [row], doc: () => row, adopt: async () => true, edit: async (d, text, from) => { edits.push([d.path, text, from]); Object.assign(row, { text, dirty: true }); } };</script><body style="margin:0"><script>const f = document.createElement("iframe"); f.nodeId = "v"; f.style = "width:390px;height:700px;border:0"; f.src = "/edit/cut/recorder?id=p%3Ax&lang=zh"; document.body.append(f); window.w = () => f.contentWindow; window.d = () => f.contentDocument;</script>'); }
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') req.headers['user-agent'] = 'Android Mobile';
    if (url.pathname === '/edit/cut/script' && req.method === 'POST') posts++;
    if (url.pathname === '/api/edit/upload') { let n = 0; for await (const d of req) n += d.length; if (!up) return json({}, 502); got.push([decodeURIComponent(url.search), n]); return json({ name: '配音-1.webm' }); }
    if (url.pathname.startsWith('/edit/cut/')) return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    req.resume(); json({ files: [] });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(), at = `http://127.0.0.1:${server.address().port}/shell`;
  const until = (cond, what) => waitFor(() => ed.run(cond), what);
  try {
    await ed.open(at, 390, 700, `document.readyState === 'complete'`);
    await until(`d().getElementById('script-body')?.value === '原稿'`, '读到稿子');
    await ed.run(`(() => { const b = d().getElementById('script-body'); b.value = '飞机上改的'; b.dispatchEvent(new (w().Event)('input')); })()`);
    await until(`d().getElementById('script-note').textContent === '已存在这台设备上，连上自动交'`, '说存在设备上');
    assert.deepEqual(await ed.run('edits'), [['project/文案.txt', '飞机上改的', '原稿']]);
    assert.equal(posts, 0, '不走第二条存稿的路');
    // 上一次录到一半：设备上只有一块一块的声音
    await ed.run(`(() => { const r = w().indexedDB.open('catbox-takes', 1); r.onsuccess = () => { const tx = r.result.transaction(['takes', 'chunks'], 'readwrite'); tx.objectStore('takes').put({ take: 't1', project: 'p:x', filename: '配音-1.webm', type: 'audio/webm' }); tx.objectStore('chunks').put(new Blob(['abc']), ['t1', 0]); tx.objectStore('chunks').put(new Blob(['de']), ['t1', 1]); tx.oncomplete = () => { r.result.close(); window.put = 1; }; }; })()`);
    await until('window.put', '放好');
    await ed.open(at, 390, 700, `document.readyState === 'complete'`);
    await until(`d().getElementById('up-retry')?.hidden === false`, '没传上去的留着');
    up = true;
    await ed.run(`w().dispatchEvent(new (w().Event)('online'))`);
    await until(`d().getElementById('status').textContent === '已保存'`, '连上就传');
    assert.equal(got.length, 1);
    assert.match(got[0][0], /配音-1\.webm/);
    assert.ok(got[0][1] >= 5);
    await until(`(async () => { const r = await new Promise(ok => { const q = w().indexedDB.open('catbox-takes', 1); q.onsuccess = () => ok(q.result); }); window.leftN = await new Promise(ok => { const g = r.transaction('chunks').objectStore('chunks').count(); g.onsuccess = () => ok(g.result); }); r.close(); })(), window.leftN === 0`, '传好了设备上的删掉');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音没存进设备：录着、上传中、上传失败都提醒别关页，传好了才收起', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-keep-'));
  let held = null;
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') { req.headers['user-agent'] = 'Android Mobile'; return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) }); }
    if (url.pathname === '/api/edit/upload') { if (url.searchParams.has('drop')) return json({ dropped: true }); for await (const d of req) void d; held = json; return; }
    req.resume(); json({ files: [], text: '', from: '', rev: '' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    const until = (js, what) => untilTrue(() => ed.run(js), what), warned = `(e => !e.hidden && e.innerText.includes('Keep this page open'))(document.getElementById('error'))`;
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=p%3Ax&lang=en`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
    await ed.run(`(() => {
      IDBObjectStore.prototype.put = () => { throw new DOMException('满了', 'QuotaExceededError'); };
      navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
      window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        start() { this.state = 'recording'; this.ondataavailable({ data: new Blob(['au']) }); }
        stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['dio']) }); this.onstop(); }
      };
      document.getElementById('toggle').click();
    })()`);
    await until(warned, '录着就提醒');
    await ed.run(`document.getElementById('toggle').click()`);
    await untilTrue(() => held, '开始上传');
    assert.equal(await ed.run(`document.getElementById('status').textContent`), 'Uploading…');
    assert.equal(await ed.run(warned), true, '上传中');
    held({}, 500); held = null;
    await until(`document.getElementById('status').textContent === 'Upload failed'`, '上传失败');
    assert.equal(await ed.run(warned), true, '失败了');
    assert.match(await ed.run(`document.getElementById('error').innerText`), /Upload failed \(500\)\n/, '失败的原因也在');
    await ed.run(`document.getElementById('up-retry').click()`);
    await untilTrue(() => held, '重新上传');
    held({ name: 'take.m4a' });
    await until(`document.getElementById('status').textContent === 'Saved'`, '存好了');
    assert.equal(await ed.run(`document.getElementById('error').hidden`), true);
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音页选麦克风：没有「自动」，框里一直是正在用的那个；插着 USB 的总用它，没插的默认上次用的，新接上的换过去，拔掉了换到还接着的；录着不能换', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-mic-'));
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') { req.headers['user-agent'] = 'Android Mobile'; return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) }); }
    req.resume(); json(url.pathname === '/api/edit/upload' ? { name: 'take.m4a' } : { files: [], text: '', from: '', rev: '' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(), at = lang => `http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=${encodeURIComponent('p:x')}&lang=${lang}`;
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run('document.getElementById("deck").innerText')}`);
  // 假设备：准过麦克风以后才有名字，和浏览器一样
  await ed.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.plugged = { builtin: 'Phone microphone', wireless: 'Wireless receiver with a very long product name USB Audio' }; window.asked = [];
    window.ok = localStorage.getItem('granted') === '1';
    const m = navigator.mediaDevices;
    m.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: ok ? 'default' : '', label: ok ? 'Default' : '' }, ...(ok ? Object.entries(plugged).map(([deviceId, label]) => ({ kind: 'audioinput', deviceId, label })) : []), { kind: 'videoinput', deviceId: 'cam', label: 'Camera' }];
    m.getUserMedia = async ({ audio }) => { asked.push(audio.deviceId?.exact || ''); if (audio.deviceId && !plugged[audio.deviceId.exact]) throw new DOMException('', 'OverconstrainedError'); ok = true; localStorage.setItem('granted', '1'); return new AudioContext().createMediaStreamDestination().stream; };
    window.MediaRecorder = class { static isTypeSupported() { return true; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['a']) }); this.onstop(); } };
  })()` });
  const $ = i => `document.getElementById('${i}')`, ready = `typeof window.sendFile === 'function' && document.readyState === 'complete'`;
  const options = () => ed.run(`[...${$('mic')}.options].map(o => o.textContent)`), choose = v => ed.run(`(() => { const s = ${$('mic')}; s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
  const record = async () => { await ed.run(`${$('toggle')}.click()`); await until(`document.body.classList.contains('recording')`, '开始录'); }, finish = async () => { await ed.run(`${$('toggle')}.click()`); await until(`!${$('toggle')}.disabled && !document.body.classList.contains('recording')`, '录完存好'); };
  try {
    await ed.open(at('zh'), 360, 700, ready);
    await until(`!${$('mic-ask')}.hidden && ${$('mic')}.hidden`, '没准过：只有「选择麦克风」');
    assert.deepEqual(await ed.run('asked'), [], '打开页面不主动问麦克风');
    await ed.run(`${$('mic-ask')}.click()`);
    await until(`!${$('mic')}.hidden && ${$('mic-ask')}.hidden`, '问过了，出下拉框');
    assert.deepEqual(await options(), ['手机自带', 'Wireless receiver with a very long product name USB Audio']);
    assert.equal(await ed.run(`${$('mic')}.value`), 'wireless', '头一回：接着外面的就用它');
    await choose('phone'); await record(); assert.equal(await ed.run('asked.at(-1)'), 'builtin'); await finish(); assert.equal(await ed.run(`${$('mic')}.value`), 'phone', '自己挑了手机自带的，接着别的也不换');
    assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth && ${$('mic-pick')}.getBoundingClientRect().right <= innerWidth`), true, '名字再长也不挤出屏幕');
    // 自绘选麦抽屉：点击自绘按钮弹出底部抽屉（不用系统原生 select 弹窗），可选麦克风、点遮罩或 Esc 关闭
    await ed.run(`${$('mic-pick')}.click()`);
    await until(`!${$('mic-menu')}.hidden && !${$('mic-back')}.hidden && ${$('mic-menu')}.querySelectorAll('.item').length >= 2`, '自绘选麦抽屉弹出');
    const sheetCheck = await ed.run(`(() => {
      const items = [...${$('mic-menu')}.querySelectorAll('.item')];
      const cur = items.find(i => i.getAttribute('aria-selected') === 'true');
      return { selected: cur?.dataset.value || '', count: items.length, text: ${$('mic-text')}.textContent };
    })()`);
    assert.ok(sheetCheck.count >= 2 && sheetCheck.selected, '抽屉列出麦克风并标出当前选中项');
    await ed.run(`${$('mic-menu')}.querySelector('.item[data-value="wireless"]').click()`);
    await until(`${$('mic-menu')}.hidden && ${$('mic')}.value === 'wireless'`, '点选后关闭抽屉并切到无线麦');
    await record();
    assert.equal(await ed.run('asked.at(-1)'), 'wireless');
    assert.equal(await ed.run(`${$('mic')}.disabled && ${$('mic-pick')}.disabled`), true, '录着不能换');
    if (process.env.SHOT) await writeFile(process.env.SHOT, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
    await finish();
    assert.equal(await ed.run(`${$('mic')}.disabled`), false);
    // 重开后浏览器又没给权限（每次都问的那种）：先开一下拿到名字，再用选的那个录，不说没接上
    await ed.run(`localStorage.removeItem('granted')`);
    await ed.open(at('zh'), 360, 700, ready);
    await until(`!${$('mic-ask')}.hidden && ${$('mic')}.hidden`, '又要问了');
    await record();
    assert.deepEqual(await ed.run('asked'), ['', 'wireless']);
    assert.equal(await ed.run(`${$('toast')}.hidden`), true, '接着的不说没接上');
    await finish();
    // 重开还记得；编号变了按名字认
    await ed.open(at('en'), 360, 700, ready);
    await until(`${$('mic')}.value === 'wireless'`, '重开还记得');
    assert.doesNotMatch(await ed.run(`${$('deck')}.innerText`), /[\u4e00-\u9fff]/);
    await ed.run(`plugged = { builtin: plugged.builtin, moved: plugged.wireless }; navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`);
    await until(`${$('mic')}.value === 'moved'`, '编号变了按名字认');
    // 拔掉：换到还接着的，框里跟着变；没录过就不算用过，插回来又是它
    const plug = v => ed.run(`plugged = ${v}; navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`), mic = () => ed.run(`${$('mic')}.value`), toast = () => ed.run(`${$('toast')}.hidden ? '' : ${$('toast')}.textContent`);
    await ed.run(`window.was = plugged`); await plug('{ builtin: plugged.builtin }'); await until(`${$('mic')}.value === 'phone'`, '换到手机自带的');
    assert.deepEqual(await options(), ['Phone microphone']);
    await plug('was'); await until(`${$('mic')}.value === 'moved'`, '插回来换回它'); assert.match(await toast(), /^Switched to Wireless/);
    // 开着的时候新接上一个：换成新的；录过就是上次用的
    await plug(`{ builtin: plugged.builtin }`); await until(`${$('mic')}.value === 'phone'`, 'USB 拔了'); await plug(`{ ...plugged, lav: 'Lavalier' }`); await until(`${$('mic')}.value === 'lav'`, '新接上的'); await record(); assert.equal(await ed.run('asked.at(-1)'), 'lav'); await finish();
    await ed.open(at('zh'), 360, 700, ready); await ed.run(`plugged = { builtin: plugged.builtin, moved: plugged.wireless, lav: 'Lavalier' }; navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`); await until(`[...${$('mic')}.options].some(o => o.value === 'lav')`, '都列出来');
    // 列表上有、真打开时却打不开：换别的、写明换成了哪个，录着的时候框里就是它
    await choose('moved'); await ed.run(`(() => { const real = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async c => { if (c.audio.deviceId) throw new DOMException('', 'NotReadableError'); return real(c); }; })()`);
    await record(); assert.deepEqual([await ed.run('asked.at(-1)'), await mic(), await toast()], ['', 'phone', '换成「手机自带」收音']); await finish();
    // 安卓 App 里（外壳有 catboxHeadset）：老的外壳要开了才知道有没有耳机，开了以后框里换成它、记住；录完放掉
    await ed.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 16; Phone) Chrome/140 Mobile' });
    await ed.send('Page.addScriptToEvaluateOnNewDocument', { source: `plugged = { builtin: 'Phone microphone' }; window.held = []; window.blue = '示例耳机'; window.catboxHeadset = async () => { if (!blue) return null; held.push('on'); return { name: blue, release: () => held.push('off') }; };` });
    await ed.run(`localStorage.removeItem('mobile-audio-mic')`); await ed.open(at('zh'), 360, 700, ready); await until(`${$('mic')}.options.length === 1`, '只有手机自带');
    await record(); assert.deepEqual([await mic(), await options(), await toast()], ['headset', ['手机自带', '示例耳机'], '换成「示例耳机」收音']); await finish(); assert.deepEqual(await ed.run('held.splice(0)'), ['on', 'off']);
    await ed.open(at('zh'), 360, 700, ready); await until(`${$('mic')}.value === 'headset'`, '重开还是上次的耳机');
    await ed.run(`blue = ''`); await record(); assert.deepEqual([await mic(), await toast()], ['phone', '换成「手机自带」收音'], '耳机没连'); await finish();
    await choose('phone'); await ed.run(`blue = '示例耳机'`); await record(); await finish(); assert.deepEqual(await ed.run('held.splice(0)'), [], '自己选了手机自带的不去连耳机');
    // 新的外壳说得出连着哪个耳机：不用录就显示，连上、断开跟着变
    await ed.run(`localStorage.removeItem('mobile-audio-mic')`); await ed.open(at('zh'), 360, 700, ready);
    await ed.run(`blue = ''; window.catboxHeadsetName = async () => blue; document.dispatchEvent(new Event('visibilitychange'))`); await until(`${$('mic')}.value === 'phone'`, '没连');
    await ed.run(`blue = '示例耳机'; document.dispatchEvent(new Event('visibilitychange'))`); await until(`${$('mic')}.value === 'headset'`, '连上就换'); assert.equal(await ed.run('held.length'), 0, '只是看，不切线路');
    await ed.run(`blue = ''; document.dispatchEvent(new Event('visibilitychange'))`); await until(`${$('mic')}.value === 'phone' && ${$('mic')}.options.length === 1`, '断开换回来');
    // 外壳说得出接着哪些：网页自己列不出的 USB 接收器也有，插上就换成它；录的时候不指定设备开，也不去连蓝牙耳机；没给过麦克风权限也列得出
    const say = (list, now = null) => ed.run(`window.catboxMics = async () => ${JSON.stringify(list)}; window.catboxMicNow = async () => (${JSON.stringify(now)}); document.dispatchEvent(new Event('visibilitychange'))`), own = { kind: 'own', name: '' }, usb = { kind: 'wire', name: '示例无线麦' }, buds = { kind: 'blue', name: '示例耳机' };
    await say([own]); await until(`${$('mic')}.options.length === 1`, '只有自带'); await say([own, usb], usb); await until(`${$('mic')}.value === 'wire:示例无线麦'`, '插上就换'); assert.deepEqual([await options(), await toast()], [['手机自带（拔掉外接的才能用）', '示例无线麦'], '换成「示例无线麦」收音']);
    await ed.run(`blue = '示例耳机'; held.length = 0`); await record(); assert.deepEqual([await ed.run('asked.at(-1)'), await mic(), await ed.run('held.length')], ['', 'wire:示例无线麦', 0]); await finish();
    // USB 总是最先：又连上耳机不换；上次选了别的也一样
    await say([own, usb, buds], usb); await until(`${$('mic')}.options.length === 3`, '耳机也列着'); assert.deepEqual([await mic(), await ed.run(`${$('toast')}.textContent.includes('示例耳机')`)], ['wire:示例无线麦', false]);
    // App 里插着时系统只用插着的：别的选不了，写明怎么才能用
    const off = () => ed.run(`[...${$('mic')}.options].map(o => [o.textContent, o.disabled])`);
    assert.deepEqual(await off(), [['手机自带（拔掉外接的才能用）', true], ['示例耳机（拔掉外接的才能用）', true], ['示例无线麦', false]]);
    await ed.run(`localStorage.setItem('mobile-audio-mic', JSON.stringify({ id: 'headset', label: '示例耳机', by: 'user' }))`); await ed.open(at('zh'), 360, 700, ready); await say([own, usb, buds], usb); await until(`${$('mic')}.value === 'wire:示例无线麦'`, '上次选了耳机，插着 USB 还是用 USB');
    await say([own, buds]); await until(`${$('mic')}.value === 'headset'`, '拔掉了换到还接着的'); assert.deepEqual(await options(), ['手机自带', '示例耳机']);
    await say([own, usb], own); await until(`${$('mic')}.value === 'wire:示例无线麦'`, '又插上'); await record(); await until(`${$('mic')}.value === 'phone'`, '没用上的不说用了'); await finish();
    await ed.run(`localStorage.removeItem('granted'); localStorage.removeItem('mobile-audio-mic')`); await ed.open(at('en'), 360, 700, ready); await say([own, { kind: 'wire', name: '' }]); await until(`!${$('mic')}.hidden && [...${$('mic')}.options].map(o => o.textContent).join() === 'Phone microphone (unplug the external mic to use),External microphone'`, '没名字的写外接麦克风');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('手机稿子页：下部布局紧凑（麦克风小胶囊不占整行），按住说话松手转写、上滑取消、轻点持续听写并同步存稿', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-dict-'));
  await mkdir(path.join(dir, 'project'), { recursive: true });
  await writeFile(path.join(dir, 'project', '文案.txt'), '开场白。');
  const voiceCalls = [];
  let nextReply = '第一句语音';
  const cut = createEditCut({
    dirFor: async () => ({ dir }),
    vibecutFor: async () => null,
    sendFile: () => {},
    voice: async ({ partial }) => {
      voiceCalls.push({ partial });
      return { status: 200, body: { text: nextReply } };
    },
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder' || url.pathname === '/edit/cut/script' || url.pathname === '/edit/cut/voice') {
      if (req.method === 'POST' && req.headers['x-cupcat'] !== '1') { req.resume(); return json({ error: '缺少本机请求标记' }, 403); }
      req.headers['user-agent'] = 'Android Mobile';
      const body = async () => { let s = ''; for await (const d of req) s += d; return s ? JSON.parse(s) : {}; };
      return cut.handle({ req, res, url, send: (c, b) => json(b, c), body });
    }
    req.resume(); json({});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run('document.body.innerText')}`);
  try {
    await ed.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'own1', label: 'Phone microphone' }];
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {}, getSettings: () => ({ deviceId: 'own1' }) }], getAudioTracks: () => [{ stop() {}, getSettings: () => ({ deviceId: 'own1' }) }] });
      window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([new Uint8Array(512)], { type: 'audio/webm' }) }); this.onstop?.(); }
      };
      window.CatboxAndroid = { capabilities: () => JSON.stringify({ methods: ['overlay.show'] }) };
    })()` });
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=${encodeURIComponent('p:x')}&lang=zh`, 390, 700, `document.readyState === 'complete'`);
    await until(`!document.getElementById('script-body').hidden && document.getElementById('script-body').value === '开场白。'`, '提词稿读出来');
    await until(`!document.getElementById('mic').hidden && !document.getElementById('float').hidden`, '麦克风胶囊和浮窗按钮都显示');

    // 1. 布局核验：底栏左侧为 .rec-group（红键内置麦克风图标 + 麦克风选择）紧挨带摄像机图标的浮窗按钮，右侧为 36×36 语音输入圆钮（对齐对话页右下角布局）
    const layout = await ed.run(`(() => {
      const flEl = document.getElementById('float');
      const fl = flEl.getBoundingClientRect();
      const micEl = document.querySelector('.rec-group .mic');
      const mic = micEl.getBoundingClientRect();
      const dict = document.getElementById('dictate').getBoundingClientRect();
      const togEl = document.getElementById('toggle');
      const tog = togEl.getBoundingClientRect();
      const group = document.querySelector('.rec-group');
      const groupRect = group.getBoundingClientRect();
      const time = getComputedStyle(document.getElementById('time')).display;
      const meter = getComputedStyle(document.getElementById('meter')).display;
      const recIcon = getComputedStyle(togEl, '::before');
      const floatIcon = getComputedStyle(flEl, '::before');
      return {
        floatNextToMic: !!flEl.closest('.deck-row') && fl.left >= groupRect.right - 1 && (fl.left - groupRect.right) <= 20 && fl.right <= dict.left,
        recGrouped: !!group && group.contains(micEl) && group.contains(togEl),
        micNextToRec: mic.left >= tog.right - 1 && (mic.left - tog.right) <= 24,
        deckSameRow: Math.abs(dict.top + dict.height / 2 - (tog.top + tog.height / 2)) < 4 && Math.abs(mic.top + mic.height / 2 - (tog.top + tog.height / 2)) < 4 && Math.abs(fl.top + fl.height / 2 - (tog.top + tog.height / 2)) < 4,
        recLeftOfDict: fl.right <= dict.left,
        recHasMicIcon: /svg/.test(recIcon.maskImage || recIcon.webkitMaskImage || '') && recIcon.opacity !== '0',
        recRing: getComputedStyle(togEl).borderTopWidth,
        floatHasCamIcon: /svg/.test(floatIcon.maskImage || floatIcon.webkitMaskImage || ''),
        dictW: Math.round(dict.width),
        dictH: Math.round(dict.height),
        time,
        meter,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);
    assert.equal(layout.floatNextToMic, true, '浮窗按钮应紧挨在底栏麦克风选择右侧、语音输入左侧');
    assert.equal(layout.recRing, '0px', '录音红键外面不描圈');
    assert.equal(layout.recGrouped, true, '麦克风选择与录口播圆键应在同一个 .rec-group 分组胶囊内');
    assert.equal(layout.micNextToRec, true, '麦克风选择应紧挨在录口播圆键右侧');
    assert.equal(layout.deckSameRow, true, '底栏红键、麦克风选择、浮窗按钮与语音听写钮应在单行对齐');
    assert.equal(layout.recLeftOfDict, true, '录音组与浮窗按钮应在底栏左侧，语音听写圆钮在右侧对齐对话页布局');
    assert.equal(layout.recHasMicIcon, true, '红键空闲态内部应显示麦克风图标表示纯录音');
    assert.equal(layout.floatHasCamIcon, true, '浮窗按钮应带摄像机图标表示录像入口');
    assert.deepEqual([layout.dictW, layout.dictH], [36, 36], '语音输入按钮应与对话页一致为 36×36 圆形图标钮');
    assert.equal(layout.time, 'none', '平时隐藏计时');
    assert.equal(layout.meter, 'none', '平时隐藏音量条');
    assert.equal(layout.overflow, false, '窄屏不应横向溢出');

    // 2. 按住说话（>= 300ms）：右侧录音组收起、展开蜂蜜黄波形与计时，松手自动转文字并插入光标处
    await ed.run(`(() => {
      const b = document.getElementById('script-body');
      b.setSelectionRange(b.value.length, b.value.length);
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
    })()`);
    await until(`document.getElementById('dictate').dataset.rec === '1' && !document.getElementById('dict-wave').hidden && !document.getElementById('dict-time').hidden && getComputedStyle(document.querySelector('.deck-left')).display === 'none'`, '按住开始听写，展开波形计时并收起左侧录音组与浮窗按钮');
    const heldAt = Date.now();
    await untilTrue(() => Date.now() - heldAt >= 350, '按住满 350ms');
    await ed.run(`(() => {
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
    })()`);
    await until(`document.getElementById('script-body').value === '开场白。第一句语音'`, '松手后文字插入提词稿');
    assert.equal(voiceCalls.length, 1);

    // 3. 按住上滑超过 48px 松手取消：显示取消态、不发语音转写、稿子不变
    await ed.run(`(() => {
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
      d.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: r.left + 18, clientY: r.top - 50 }));
    })()`);
    await until(`document.getElementById('dictate').dataset.cancel === '1' && document.getElementById('dict-time').textContent.includes('取消')`, '上滑显示取消态');
    await ed.run(`(() => {
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, button: 0, clientX: r.left + 18, clientY: r.top - 50 }));
    })()`);
    await until(`!document.getElementById('dictate').dataset.rec`, '松手取消后回到空闲');
    assert.equal(voiceCalls.length, 1, '取消不应调用转写');
    assert.equal(await ed.run(`document.getElementById('script-body').value`), '开场白。第一句语音');

    // 4. 轻点（< 300ms）进入持续听写模式，再点一次停止并插入第二句
    nextReply = '第二句听写';
    await ed.run(`(() => {
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
      d.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
    })()`);
    await until(`document.getElementById('dictate').dataset.rec === '1' && document.getElementById('dictate').getAttribute('aria-label').includes('再点停止')`, '轻点进入持续听写');
    await ed.run(`(() => {
      const d = document.getElementById('dictate'), r = d.getBoundingClientRect();
      d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 4, button: 0, clientX: r.left + 18, clientY: r.top + 18 }));
    })()`);
    await until(`document.getElementById('script-body').value === '开场白。第一句语音第二句听写'`, '再点停止后文字插入');
    assert.equal(voiceCalls.length, 2);
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});
