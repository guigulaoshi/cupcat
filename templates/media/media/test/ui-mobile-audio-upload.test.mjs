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
import { until as untilTrue } from './until.mjs';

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
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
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
    assert.equal(drops, 1);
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
    for (let i = 0; i < 40 && !addedAssets.length; i++) await new Promise(r => setTimeout(r, 50));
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
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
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
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run(`document.getElementById('script-note').textContent + JSON.stringify(window.posts?.slice(-3))`)}`); };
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
  const until = async (cond, what) => { for (let i = 0; i < 120; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}`); };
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

test('录音页选麦克风：没准过先问；选了只用那一个、重开还记得；拔掉了用默认的并说一声；录着不能换', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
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
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.getElementById("deck").innerText')}`); };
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
    assert.deepEqual(await options(), ['自动（优先蓝牙耳机）', '手机自带', 'Phone microphone', 'Wireless receiver with a very long product name USB Audio']);
    assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth && ${$('mic')}.getBoundingClientRect().right <= innerWidth`), true, '名字再长也不挤出屏幕');
    await choose('wireless');
    await record();
    assert.equal(await ed.run('asked.at(-1)'), 'wireless');
    assert.equal(await ed.run(`${$('mic')}.disabled`), true, '录着不能换');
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
    // 拔掉：看得出用不了，录的时候用默认的、说一声；插回来又是它
    await ed.run(`window.was = plugged; plugged = { builtin: plugged.builtin }; navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`);
    await until(`${$('mic')}.value === 'gone'`, '标出没接上');
    await record();
    assert.equal(await ed.run('asked.at(-1)'), '');
    assert.match(await ed.run(`${$('toast')}.textContent`), /isn’t connected/);
    await finish();
    await ed.run(`plugged = was; navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`);
    await until(`${$('mic')}.value === 'moved'`, '插回来');
    // 列表上有、真打开时却打不开：也退回默认的
    await ed.run(`(() => { const real = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async c => { if (c.audio.deviceId) throw new DOMException('', 'NotReadableError'); return real(c); }; })()`);
    await record();
    assert.equal(await ed.run('asked.at(-1)'), '');
    await finish();
    await choose('');
    // 安卓 App 里（外壳有 catboxHeadset）：自动就连蓝牙耳机、说一声用的是哪个，录完放掉；选了「手机自带」不去连
    await ed.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 16; Phone) Chrome/140 Mobile' });
    await ed.open(at('zh'), 360, 700, ready);
    await ed.run(`window.held = []; window.catboxHeadset = async () => { held.push('on'); return { name: '示例耳机', release: () => held.push('off') }; }`);
    await record();
    assert.match(await ed.run(`${$('toast')}.textContent`), /用「示例耳机」收音/);
    await finish(); assert.deepEqual(await ed.run('held.splice(0)'), ['on', 'off']);
    await choose('phone'); assert.equal(await ed.run(`${$('mic')}.value`), 'phone');
    await record(); await finish(); assert.deepEqual(await ed.run('held.splice(0)'), []);
    await ed.open(at('zh'), 360, 700, ready); await until(`${$('mic')}.value === 'phone'`, '重开还记得手机自带'); await choose('');
    assert.equal(await ed.run(`localStorage.getItem('mobile-audio-mic')`), null);
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});
