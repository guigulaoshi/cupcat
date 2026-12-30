// 手机预览按小段放（cut/pieces.js）：存进手机，断了网照样跳；重开不再下；换一版只下改了的；小段放不了的退回整条的
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, browser } from './browser.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { createEditStream, render } from '../edit/edit-stream.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';

const skip = !CHROME && '这台机器上没有 chrome-headless-shell', run = promisify(execFile);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), KIT = path.join(root, '..', '..', 'vibecut', 'engine', 'web');

async function open(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ui-pieces-')), doc = path.join(dir, 'project', '剪辑.otio'), src = path.join(dir, 'v.mp4'); await mkdir(path.dirname(doc));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=30', '-f', 'lavfi', '-i', 'sine=d=30', '-pix_fmt', 'yuv420p', '-g', '30', src]);
  let r = apply(createProject({ width: 320, height: 240, fps: 30 }), { type: 'addMedia', media: { name: '片', url: `file://${src}`, duration: 900, video: true, audio: true, width: 320, height: 240 } });
  const media = r.result; let p = r.project;
  for (let i = 0; i < 9; i++) p = apply(p, { type: 'add', at: totalFrames(p), item: { media, duration: 60, in: i * 90 } }).project;
  await writeDoc(doc, p, { rev: null });
  // net.block：电脑出新的一版时卡在这里（出到 43%）
  const run1 = async o => { if (net.block) { o.progress(0.43); await Promise.race([net.block.promise, new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('停了')), { once: true }))]); } return render(o); };
  let streams = createEditStream({ run: run1 }); const asked = [], net = { off: false, bad: false };
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async (_q, res, f, type) => { res.writeHead(200, { 'Content-Type': type }); res.end(await readFile(f)); }, dirFor: async () => ({ dir }), versions: async () => [{ id: '', label: '', file: doc }], streams: { status: (...a) => streams.status(...a), stop: (...a) => streams.stop(...a), live: (...a) => streams.live(...a), text: (...a) => streams.text(...a), serve: (...a) => streams.serve(...a), piece: (...a) => streams.piece(...a) } });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), send = (c, b) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const kit = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.exec(url.pathname);
    if (kit) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(KIT, `${kit[1]}.js`))); }
    const data = /\/piece\/|preview\.mp4/.test(url.pathname);
    if (data) { asked.push(path.basename(url.pathname)); if (net.wait) await net.wait.promise; if (net.off) return req.socket.destroy(); if (net.few !== undefined && url.pathname.includes('/piece/') && net.few-- <= 0) return send(404, {}); if (net.busy && /-\d+$/.test(req.headers.range || '') && net.busy-- > 0) return send(502, {}); if (net.bad && url.pathname.includes('/piece/')) return send(404, {}); }
    if (!await cut.handle({ req, res, url, send, body: async () => ({}) })) send(404, {});
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const ed = await browser();
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); await streams.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(ok => setTimeout(ok, 50)); } assert.fail(`等不到：${what}`); };
  const go = () => ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `typeof v !== 'undefined'`);
  // 服务重启：记在内存里的都没了，只剩盘上的
  const restart = async () => { await streams.close(); streams = createEditStream({ run: run1 }); };
  return { doc, ed, until, go, asked, net, restart, done: () => streams.status(doc) };
}

test('一段一段存进手机：断了网照样跳，重开不再下；改一处只下那几段，点了才换', { skip }, async t => {
  const { doc, ed, until, go, asked, net } = await open(t);
  await go(); await until('v.readyState >= 2 && pcs && local()', '小段都存好');
  const all = new Set(asked); assert.ok(all.size >= 8 && ![...all].some(n => n === 'preview.mp4'), '不取整条的');
  assert.equal(asked.length, all.size, '一段只下一次');
  net.off = true;
  for (const s of [15, 3, 11, 0.5]) { await ed.run(`v.currentTime = ${s}; 1`); await until(`!v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - ${s}) < 0.05`, `断网跳到 ${s} 秒`); }
  await ed.run('v.muted = true; v.currentTime = v.duration - 0.6; v.play(); 1'); await until('v.ended', '放得到头');
  net.off = false; asked.length = 0;
  await ed.run('location.reload()').catch(() => {}); await until(`typeof pcs !== 'undefined' && pcs && v.readyState >= 2 && local()`, '重开');
  assert.deepEqual(asked, [], '重开一段都不用再下');
  const now = await readDoc(doc);
  await writeDoc(doc, apply(now.project, { type: 'props', ids: [now.project.tracks[0].items[4].id], props: { transform: { x: 60 } } }).project, { rev: now.rev });
  const src = await ed.run('v.src');
  await until(`!document.getElementById('v-new').hidden && !document.getElementById('v-new').disabled`, '说有新的一版');
  assert.equal(await ed.run('v.src'), src, '没点就不换');
  await ed.run(`v.currentTime = 9; document.getElementById('v-new').click()`);
  await until(`v.src !== ${JSON.stringify(src)} && pcs && v.readyState >= 2 && local() && Math.abs(v.currentTime - 9) < 0.1`, '换成新的，停在原来的地方');
  assert.ok(asked.length >= 1 && asked.length <= 2 && asked.every(n => !all.has(n)), `只下改了的：${asked}`);
});

test('刚打开、视频信息还没读到就点时间轴：读到以后停在点的那一刻，不回到开头', { skip }, async t => {
  const { until, go, ed, net } = await open(t);
  net.wait = Promise.withResolvers(); await go(); await until('!!pcs && v.readyState === 0 && !document.getElementById("cue-mark").disabled', '放上了、还没读到');
  await ed.run(`(() => { const r = document.querySelector('.tl-track').getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, pointerId: 1, isPrimary: true, button: 0, buttons: 1 }, el = document.elementFromPoint(at.clientX, at.clientY); el.dispatchEvent(new PointerEvent('pointerdown', at)); el.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 })); })()`);
  const want = await ed.run('v.currentTime'); assert.ok(want > 5 && want < 13, `点在中间：${want}`);
  net.wait.resolve(); await until('v.readyState >= 2 && !v.seeking', '读到了'); assert.ok(Math.abs(await ed.run('v.currentTime') - want) < 0.1, '还在点的那一刻');
});

test('工程改了、新的一版还在出：重开页面（服务也重启过）马上放以前出好的那一版，写着是旧版、新的出到多少；出好了点一下换', { skip }, async t => {
  const { doc, ed, until, go, asked, net, restart, done } = await open(t);
  net.block = Promise.withResolvers(); await go(); await until(`document.getElementById('buf-text').textContent.includes('43%') && !document.getElementById('buf-stop').hidden`, '第一回生成也能取消'); await ed.run(`document.getElementById('buf-stop').click()`); await until(`document.getElementById('note').textContent === '预览停下了，点这里接着生成' && document.getElementById('buf').hidden`, '停下了');
  net.block = null; await ed.run(`document.getElementById('note').click(); 1`); await until(`!document.getElementById('buf').hidden`, '接着'); assert.equal(await ed.run(`!document.getElementById('buf').hidden && getComputedStyle(document.querySelector('#buf .cb-loading'), '::before').width`), '22px', '还没有能看的：画面正中转圈，大小是平台那一种');
  await until('v.readyState >= 2 && pcs && local()', '第一版'); while ((await done()).status !== 'complete') await new Promise(ok => setTimeout(ok, 50));   // 小段都到了，电脑那边收完尾才算有旧版可放
  const first = await ed.run('shownKey'), now = await readDoc(doc);
  await writeDoc(doc, apply(now.project, { type: 'props', ids: [now.project.tracks[0].items[4].id], props: { transform: { x: 60 } } }).project, { rev: now.rev });
  await restart(); net.block = Promise.withResolvers(); asked.length = 0;
  await ed.run('window.before = 1; location.reload()').catch(() => {});
  await until(`!window.before && v.readyState >= 2 && pcs && !document.getElementById('v-new').hidden`, '新的卡着也放得出旧的');
  await until(`document.getElementById('v-new').textContent === '你看的是旧版新版正在生成 43%'`, '写着出到多少');
  assert.deepEqual([await ed.run('shownKey'), await ed.run(`document.getElementById('buf').hidden && document.querySelector('.stage').classList.contains('ready') && document.querySelectorAll('#tl-shots i').length > 3`), asked], [first, true, []], '能放能拖，一段都不用再下');
  await ed.run('v.currentTime = 7; 1'); await until('!v.seeking && Math.abs(v.currentTime - 7) < 0.05', '能跳');
  // 不等了：停下来，旧的照看，不自己又开始；点红条接着生成
  await ed.run(`document.getElementById('v-stop').click()`); await until(`document.getElementById('v-new').textContent === '你看的是旧版新版停下了，点此接着' && !document.getElementById('v-new').disabled && document.getElementById('v-stop').hidden`, '停下了'); await ed.run('tick(false)'); await until(`stuck && halted`, '不自己又开始'); assert.equal(await ed.run('shownKey'), first);
  await ed.run(`document.getElementById('v-new').click()`); await until(`document.getElementById('v-new').textContent.includes('43%') && !document.getElementById('v-stop').hidden`, '接着生成');
  net.block.resolve(); net.block = null; await until(`shownKey !== ${JSON.stringify(first)} && document.getElementById('v-new').hidden && v.readyState >= 2 && Math.abs(v.currentTime - 7) < 0.1`, '自己点了接着生成的，出好直接换上，停在原来的地方');
});

test('小段取不到：改放整条的，不停在转圈', { skip }, async t => {
  const { ed, until, go, asked, net } = await open(t);
  net.bad = true; await go();
  await until(`v.readyState >= 2 && !pcs`, '退回整条的'); assert.ok(asked.includes('preview.mp4'));
  await ed.run('v.currentTime = 12; 1'); await until('!v.seeking && Math.abs(v.currentTime - 12) < 0.05', '能跳');
});

test('正放着时小段取不到了：换成整条的接着放，不一直转圈；整条的下到一半电脑重启过，过会儿接着下完', { skip }, async t => {
  const { ed, until, go, net } = await open(t);
  await go(); await until('v.readyState >= 2 && pcs && local()', '电脑出完了');
  await ed.run('new Promise((ok, no) => { indexedDB.databases().then(all => { const q = indexedDB.open(all[0].name); q.onsuccess = () => { const tx = q.result.transaction(["data", "meta"], "readwrite"); tx.objectStore("data").clear(); tx.objectStore("meta").clear(); tx.oncomplete = ok; tx.onerror = no; }; q.onerror = no; }); }).then(() => 1)');
  net.wait = Promise.withResolvers(); net.few = 6; net.busy = 2;
  await ed.run('location.reload()').catch(() => {}); await until(`typeof pcs !== 'undefined' && !!pcs`, '重开');
  const was = await ed.run('v.src'); await ed.run('v.muted = true; v.play().catch(() => {}); 1');
  net.wait.resolve(); net.wait = null;
  await until(`!pcs && v.src !== ${JSON.stringify(was)} && !v.paused && v.currentTime > 1 && buf.hidden`, '换成整条的接着放');
  await until('!!held?.url', '整条的下完了'); assert.equal(net.busy, 0, '中间回过 502');
});
