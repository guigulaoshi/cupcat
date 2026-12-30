// 手机预览放着放着断了要自己接上：连接掐断从断的地方接着放；生成中先等着、出好了自己放；Chrome 系内核不碰还在变长的 HLS 片单。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
const skip = !CHROME ? '这台机器上没有 chrome-headless-shell' : !ffmpeg ? '没有 ffmpeg' : false;

test('预览断了自己接上；生成中等着、出好自己放', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-back-')), clip = path.join(dir, 'a.webm');
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30', '-t', '12', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '6M', '-minrate', '6M', '-g', '30', clip], e => (e ? no(e) : ok())));
  const data = await readFile(clip), asked = [];
  let stream = { key: 'k', status: 'rendering', message: '正在出 40%', available: true, segments: 3, url: '/live.m3u8', mp4: false, duration: 12, width: 640, height: 480 }, cut = 0, mode = 'ok';
  const page = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    asked.push(url.pathname);
    if (url.pathname === '/edit/cut/film') return page.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (url.pathname === '/edit/cut/stream') return json(stream);
    if (url.pathname !== '/a.webm') return json({}, 404);
    if (mode === 'down') return req.socket.destroy();
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
    res.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Length': data.length - from, 'Content-Range': `bytes ${from}-${data.length - 1}/${data.length}`, 'Accept-Ranges': 'bytes' });
    // 第一次只给前三分之一就掐断，之后断网，直到测试放行
    if (!cut++) { mode = 'down'; return res.write(data.subarray(from, Math.round(data.length / 3)), () => req.socket.destroy()); }
    res.end(data.subarray(from));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(), V = `document.getElementById('v')`;
  const until = async (cond, what) => { for (let i = 0; i < 300; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${JSON.stringify(await ed.run(`({ t: ${V}.currentTime, p: ${V}.paused, e: ${V}.error?.message, s: ${V}.src, note: document.getElementById('note').textContent })`))}`); };
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `document.readyState === 'complete' && !document.body.classList.contains('empty')`);
    // 生成中：没有播放键，点一下记着想看，遮罩写着进度；出好了播放键才出来
    const ready = () => ed.run(`document.querySelector('.stage').classList.contains('ready')`);
    assert.equal(await ready(), false);
    await until(`/正在出 40%/.test(document.getElementById('buf-text').textContent) && !document.getElementById('buf').hidden`, '生成中');
    await ed.run(`${V}.muted = true; ${V}.click()`);
    await until(`!document.getElementById('buf').hidden && document.getElementById('buf-text').textContent.includes('正在出 40%')`, '生成中的进度');
    stream = { ...stream, status: 'complete', mp4: true, mp4Url: '/a.webm' };
    await until(`!${V}.paused && ${V}.currentTime > 1`, '出好了自己放');
    assert.deepEqual([await ready(), await ed.run(`${V}.controls`)], [true, false], '不用播放器自带的控件，免得多一条进度条');
    // 掐断：报错以后放行，从断的地方接着放，不从头来
    await until(`!!${V}.error || !${V}.getAttribute('src') || document.getElementById('buf').hidden === false`, '断了');
    const at = await ed.run(`${V}.currentTime`);
    mode = 'ok';
    await until(`!${V}.error && !${V}.paused && ${V}.currentTime > 6 && document.getElementById('buf').hidden`, '接上了');
    assert.ok(at > 1, `断在 ${at} 秒`);
    assert.ok(!asked.includes('/live.m3u8'), '没去放还在变长的片单');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('预览一直放不了：试几次就停下，不没完没了地重接；点一下再试，好了就放', { skip }, async () => {
  let asks = 0;
  const page = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return page.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (url.pathname === '/edit/cut/web/film.js') {
      // 重接的间隔调短，不改次数
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end((await readFile(path.join(root, 'cut', 'film.js'), 'utf8')).replace('Math.min(8000, 500 *', 'Math.min(20, 5 *'));
    }
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (url.pathname === '/edit/cut/stream') return json({ key: 'k', status: 'complete', available: true, mp4: true, mp4Url: '/bad.mp4', segments: 1, duration: 6, width: 320, height: 240 });
    if (url.pathname === '/bad.mp4') { asks++; res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end('坏的'); }
    json({}, 404);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(), until = async (cond, what) => { for (let i = 0; i < 200; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${await ed.run('document.getElementById("note").textContent')}`); };
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `!!document.getElementById('v').getAttribute('src')`);
    // 静音才许脚本自己放；刚露出来时「不在屏幕里就暂停」还会来一下：按到开始取视频为止
    for (let i = 0; i < 100 && !asks; i++) { await ed.run(`(v => { v.muted = true; v.play().catch(() => {}); return 1; })(document.getElementById('v'))`); await new Promise(r => setTimeout(r, 50)); }
    await until(`/放不出来，点这里再试一次/.test(document.getElementById('note').textContent)`, '停下来说一声');
    assert.equal(await ed.run(`document.getElementById('buf').hidden`), true, '停下了就不转圈');
    const had = asks;
    assert.ok(had >= 3 && had <= 20, `试了 ${had} 次`);
    await ed.run(`document.getElementById('note').click()`);
    for (let i = 0; i < 200 && asks <= had; i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(asks > had, '点一下又去取了');
    await until(`/放不出来/.test(document.getElementById('note').textContent)`, '再试还是不行又停下');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); }
});

test('打开预览就把整条下到手机上：没点播放也下完，之后断了网照样放、照样拖；还没下完就放的，卡住时换成本地那份接着放', { skip }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-hold-')), clip = path.join(dir, 'a.webm');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30', '-t', '20', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '6M', '-minrate', '6M', '-g', '30', clip], e => (e ? no(e) : ok())));
  const data = await readFile(clip), page = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  assert.ok(data.length > 8e6, '够大，播放器自己存不下整条');
  // stuck：播放器自己那条只给开头一截就不动了；held：先不给下整条的，等放行
  for (const stuck of [false, true]) {
    let down = false, held = stuck; const waiting = [];
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (url.pathname === '/edit/cut/film') return page.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
      const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
      if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
      if (url.pathname === '/edit/cut/stream') return json({ key: 'k', status: 'complete', available: true, mp4: true, mp4Url: '/a.webm', segments: 10, duration: 20, width: 640, height: 480 });
      if (url.pathname !== '/a.webm') return json({}, 404);
      if (down) return req.socket.destroy();
      const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '') || [0, 0, ''], from = Number(a), to = b ? Math.min(Number(b), data.length - 1) : data.length - 1;
      const head = () => res.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${data.length}`, 'Accept-Ranges': 'bytes' });
      if (b) { if (held) await new Promise(r => waiting.push(r)); head(); return res.end(data.subarray(from, to + 1)); }
      head();
      if (stuck && from < 4e6) return void res.write(data.subarray(from, 4e6));
      if (stuck && from < data.length - 1e6) return;
      res.end(data.subarray(from));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const ed = await browser(), V = `document.getElementById('v')`, until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${JSON.stringify(await ed.run(`({ t: ${V}.currentTime, p: ${V}.paused, s: ${V}.src, got: held && [held.got, held.total], buf: document.getElementById('buf-text').textContent })`))}`); };
    try {
      await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `document.readyState === 'complete' && !document.body.classList.contains('empty')`);
      await ed.run(`${V}.muted = true`);
      if (stuck) {
        await until(`${V}.readyState >= 2`, '开头到了');
        await ed.run(`${V}.play()`);
        await until(`!document.getElementById('buf').hidden && ${V}.currentTime > 0.3`, '卡住了');
        const at = await ed.run(`${V}.currentTime`);
        held = false; for (const r of waiting.splice(0)) r();
        await until(`${V}.src.startsWith('blob:') && !${V}.paused && ${V}.currentTime > ${at + 1} && document.getElementById('buf').hidden`, '换成本地那份接着放');
        continue;
      }
      await until(`${V}.src.startsWith('blob:') && ${V}.readyState >= 2`, '没点播放也下完了');
      assert.deepEqual(await ed.run(`[${V}.paused, ${V}.currentTime, document.getElementById('tl-buf').style.width]`), [true, 0, '100%']);
      down = true;
      await ed.run(`window.__waits = 0; ${V}.addEventListener('waiting', () => window.__waits++); ${V}.play()`);
      await until(`${V}.currentTime > 1`, '断了网照样放');
      await ed.run(`${V}.currentTime = 17`);
      await until(`${V}.ended`, '拖到后面也能放到完');
      assert.equal(await ed.run(`${V}.error`), null);
    } finally { await ed.close(); server.closeAllConnections(); server.close(); }
  }
});

test('刚打开就点时间轴：画面马上去取，后台下载让路；久了没到就转圈；取到了后台从断的那块接着下完', { skip }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'film-seek-')), clip = path.join(dir, 'a.webm'); t.after(() => rm(dir, { recursive: true, force: true }));
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30', '-t', '20', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '6M', '-minrate', '6M', '-g', '30', clip], e => (e ? no(e) : ok())));
  const data = await readFile(clip), page = createEditCut({ vibecutFor: async () => null, sendFile: () => {} }), log = []; let slow = null, seekGate = null;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return page.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (url.pathname === '/edit/cut/stream') return json({ key: 'k', status: 'complete', available: true, mp4: true, mp4Url: '/a.webm', segments: 10, duration: 20, width: 640, height: 480 });
    if (url.pathname !== '/a.webm') return json({}, 404);
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '') || [0, 0, ''], from = Number(a), to = b ? Math.min(Number(b), data.length - 1) : data.length - 1;
    const head = () => res.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${data.length}`, 'Accept-Ranges': 'bytes' });
    if (b) { const x = { from, cut: false }; log.push(x); res.on('close', () => { if (!res.writableEnded) x.cut = true; }); if (from >= 2e6 && slow) await slow; if (res.destroyed) return; head(); return res.end(data.subarray(from, to + 1)); }
    // 播放器自己那条：开头给一截，跳过去要的等放行
    if (from > 3e6 && from < data.length - 1e6 && seekGate) await seekGate;
    if (res.destroyed) return; head(); if (from < 1e6) return void res.write(data.subarray(from, from + 2e6)); res.end(data.subarray(from));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(), V = `document.getElementById('v')`, until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${JSON.stringify(log)}`); };
  try {
    let letSlow, letSeek; slow = new Promise(r => { letSlow = r; }); seekGate = new Promise(r => { letSeek = r; });
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `document.readyState === 'complete' && !document.body.classList.contains('empty')`);
    await until(`${V}.readyState >= 2 && held.got === 2e6`, '后台在下第二块');
    await ed.run(`${V}.currentTime = 12`); await until(`!document.getElementById('buf').hidden && ${V}.paused`, '停着跳也转圈');
    for (const end = Date.now() + 8000; !log.at(-1).cut && Date.now() < end;) await ed.run('1'); assert.deepEqual([log.length, log[1].cut], [2, true], '后台那块停下让路，跳的时候不再要新的');
    letSeek(); await until(`!${V}.seeking && document.getElementById('buf').hidden && Math.abs(${V}.currentTime - 12) < 0.1`, '画面到了');
    slow = null; letSlow(); await until(`${V}.src.startsWith('blob:') && Math.abs(${V}.currentTime - 12) < 0.1`, '接着下完、换成本地那份，还停在那里');
    assert.equal(log[2].from, 2e6, '从断的那块接着下');
  } finally { await ed.close(); server.closeAllConnections(); server.close(); }
});
