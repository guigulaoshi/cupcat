// HTML 动画（vibecut/engine/GRAPHICS.md）在两处现画：电脑剪辑页的播放器、手机预览页；都用真浏览器截图看颜色
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, browser } from './browser.mjs';
import { editor } from './engine-page.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { createEditStream, render } from '../edit/edit-stream.mjs';
import { handle } from '../../../vibecut/engine/serve.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { lockState, readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';
import { addOption, askChoice, readTree, startChoice } from '../../../vibecut/engine/tree.mjs';
import { addGraphic, setGraphic } from '../../../vibecut/engine/tools/graphics.mjs';
import { findChrome } from '../../../vibecut/engine/tools/chrome.mjs';
import { native, page } from '../../../vibecut/test/_graphics.mjs';

const skip = (!CHROME && '这台机器上没有 chrome-headless-shell') || (!findChrome() && '这台机器没有 Chrome');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), run = promisify(execFile);

// 主轨白底图，上面网页动画、卡片两层，最上面一条字；400×300
async function project(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ui-graphics-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const doc = path.join(dir, 'project', '剪辑.otio'), white = path.join(dir, 'w.png'); await mkdir(path.dirname(doc));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=400x300', '-frames:v', '1', white]);
  let r = apply(createProject({ width: 400, height: 300, fps: 30 }), { type: 'addMedia', media: { name: '白', url: `file://${white}`, duration: 0, video: true, audio: false, width: 400, height: 300 } });
  await writeDoc(doc, apply(r.project, { type: 'add', at: 0, item: { kind: 'image', media: r.result, duration: 90 } }).project, { rev: null });
  const src = await page(path.join(dir, '网页')), a = await addGraphic(doc, src, { seconds: 3 }), b = await addGraphic(doc, await native(path.join(dir, '卡片')), { seconds: 3 }), now = await readDoc(doc), ids = [];
  let p = now.project;
  for (const m of [a.media, b.media]) { r = apply(p, { type: 'add', at: 0, newTrack: { type: 'video' }, item: { media: m, duration: 90 } }); p = r.project; ids.push(r.result); }
  p = apply(p, { type: 'add', at: 0, newTrack: { type: 'text' }, item: { kind: 'text', duration: 90, props: { text: '██', style: { size: 0.2, color: '#ff00ff', strokeWidth: 0 }, transform: { x: 100, y: 0 } } } }).project;
  await writeDoc(doc, p, { rev: now.rev });
  return { dir, doc, src, ids };
}
// 画面上几处（工程像素）现在的颜色；box 是画面占的框
async function look(ed, box, spots) {
  const r = JSON.parse(await ed.run(`JSON.stringify((() => { const b = document.querySelector('${box}').getBoundingClientRect(); return [b.left, b.top, b.width]; })())`)), k = r[2] / 400;
  const shot = (await ed.send('Page.captureScreenshot', { format: 'png' })).result.data;
  return ed.run(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode(); const g = new OffscreenCanvas(i.width, i.height).getContext('2d'), s = i.width / innerWidth; g.drawImage(i, 0, 0);
    return ${JSON.stringify(spots)}.map(([x, y]) => { const [r, G, b] = g.getImageData(Math.round((${r[0]} + x * ${k}) * s), Math.round((${r[1]} + y * ${k}) * s), 1, 1).data; return r > 150 && G < 110 && b > 150 ? 'm' : r > 150 && G < 100 && b < 100 ? 'r' : G > 150 && r < 100 && b < 100 ? 'g' : b > 150 && r < 100 && G < 100 ? 'b' : r + G + b > 600 ? 'w' : r + G + b < 60 ? 'k' : [r, G, b].join(); }).join(''); })()`);
}
// 红块（1 秒起右移）、它后来到的地方、蓝块、卡片的图、绿格、字
const SPOTS = [[20, 20], [120, 20], [120, 120], [320, 20], [20, 220], [300, 235]];

test('电脑剪辑页：动画按先后叠在画面和字中间，跳到哪画哪；改参数、撤销当场变；框是隔离的；画的时候出错的不画、说一声，别的照常', { skip }, async t => {
  const { doc, ids } = await project(t), page = await editor(); t.after(() => page.close());
  const ed = page.b;
  await page.openFile(doc, (await readDoc(doc)).project);
  // 工程刚由工具写过，锁还留一会儿：解开了再看画面
  const free = () => page.run('new Promise(r => (function w() { vibecut.locked ? requestAnimationFrame(w) : r(1); })())');
  const at = async f => { await free(); await page.run(`vibecut.seek(${f})`); await page.run(`vibecut.painted(${f})`); return look(ed, '#screen', SPOTS); };
  assert.equal(await at(30), 'rwbrgm'); assert.equal(await at(63), 'wrwrgm'); assert.equal(await at(30), 'rwbrgm', '往回跳');
  assert.deepEqual(JSON.parse(await page.run(`JSON.stringify([...document.querySelectorAll('#screen iframe')].map(f => [f.getAttribute('sandbox'), f.contentDocument]))`)), [['allow-scripts', null], ['allow-scripts', null]]);
  // 跳出这一段再跳回来（重新载入）：CSS 动画也在该在的地方，不停在开头
  await page.run(`vibecut.act({ type: 'trim', id: ${JSON.stringify(ids[0])}, edge: 'end', delta: 30 })`);
  for (let i = 0; i < 4; i++) { await at(80); assert.equal((await at(55))[0], 'w', '第 55 帧红块已经挪开了'); }
  await page.run(`vibecut.act({ type: 'trim', id: ${JSON.stringify(ids[0])}, edge: 'end', delta: -30 })`); await page.run('vibecut.saved()');
  await setGraphic(doc, ids[0], { color: '#00ff00' });
  const until = async (want, f) => { for (let i = 0; i < 60; i++) { if (await at(f) === want) return; await new Promise(r => setTimeout(r, 100)); } assert.equal(await at(f), want); };
  await until('rwgrgm', 30);
  await setGraphic(doc, ids[0], { boom: 1 });
  await until('wwwrgm', 30);
  await page.run(`new Promise(r => (function w() { /动画「.+」画不出来/.test(document.body.innerText) ? r(1) : requestAnimationFrame(w); })())`);
});

test('手机预览页：底下放视频流，动画和字现画；停在哪、拖到哪都对；改参数和动画不重出视频流；画不了的手机改放整条的', { skip }, async t => {
  const { doc, ids, src } = await project(t), streams = createEditStream(), asked = []; let texts = 0, most = 0, lost = 1;
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async () => {}, dirFor: async () => ({ dir: path.dirname(path.dirname(doc)) }), versions: async () => [{ id: '', label: '', file: doc }], streams });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (c, b) => { if (res.headersSent) return; res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/stream') asked.push(url.search);
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (url.pathname === '/edit/cut/text' && lost-- > 0) { res.writeHead(404); return res.end(); }   // 头一次没取到：自己再取，字不能一直缺着
    if (url.pathname === '/edit/cut/text') { most = Math.max(most, ++texts); res.on('close', () => { texts--; }); }
    if (await handle(req, res, url)) return;
    if (!(await cut.handle({ req, res, url, send: json, body: async () => ({}) }))) json(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(); t.after(async () => { await ed.close(); await streams.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}`); };
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=x&lang=zh`, 390, 700, `document.readyState === 'complete'`);
  await until(`cupcatLive.on() && document.getElementById('v').readyState >= 1`, '视频流和现画的那层');
  await ed.run(`document.querySelectorAll('.v-play,.v-low,#buf,.tl-track,.v-new').forEach(e => { e.style.display = 'none'; })`);   // 按钮挡着颜色
  const at = async s => { await ed.run(`document.getElementById('v').currentTime = ${s}`); let got = ''; for (let i = 0; i < 80; i++) { got = await look(ed, '#live', SPOTS); if (got === want) return got; await new Promise(r => setTimeout(r, 100)); } return got; };
  let want = 'rwbrgm'; assert.equal(await at(1), want); want = 'wrwrgm'; assert.equal(await at(2.1), want); want = 'rwbrgm'; assert.equal(await at(1), want);
  const flow = await ed.run(`key`);
  await setGraphic(doc, ids[0], { color: '#00ff00' }); await ed.run('tick(false)'); await until(`fresh`, '有新的'); assert.equal(await at(1), want, '没点刷新，画面不变'); await ed.run('reload.onclick()'); await until(`!refreshing && !fresh`, '换上'); want = 'rwgrgm'; assert.equal(await at(1), want);
  await page(src, '#f0f'); await setGraphic(doc, ids[0], { color: '' }); await addGraphic(doc, src); await ed.run('reload.onclick()'); await until(`!refreshing && !fresh`, '换上'); want = 'rwmrgm'; assert.equal(await at(1), want);
  assert.equal(await ed.run(`key`), flow, '视频流还是原来那条');
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true);
  assert.ok(most >= 1 && most <= 3, `字的图不一下全放出去，免得堵住视频：最多同时 ${most} 张`);
  // 正放着的时候动画坏了：等整条的出好，在原来的地方换过去接着放；点重试再试现画
  await ed.run(`(document.getElementById('v').muted = true, document.getElementById('v').playbackRate = 0.1, document.getElementById('v').defaultPlaybackRate = 0.1, document.getElementById('v').play(), 1)`); await until(`!document.getElementById('v').paused`, '放起来');
  await ed.run(`document.dispatchEvent(new CustomEvent('live-bad'))`); assert.deepEqual(JSON.parse(await ed.run(`JSON.stringify([document.getElementById('v').paused, document.getElementById('buf').hidden])`)), [true, false], '缺动画的不接着放，转圈');
  await until(`!cupcatLive.on() && key && key !== ${JSON.stringify(flow)}`, '换成整条的'); assert.ok(asked.at(-1).includes('whole=1'));
  await until(`!document.getElementById('v').paused && document.getElementById('v').currentTime >= 1`, '在原来的地方接着放');
  await ed.run(`(document.getElementById('v').pause(), reload.onclick())`); await until(`cupcatLive.on() && key === ${JSON.stringify(flow)}`, '又现画');
  // 浏览器太旧画不了的，也改要整条的
  const { project: p, rev } = await readDoc(doc); for (const m of Object.values(p.media)) if (m.graphic) m.requirements = [{ engine: [{ type: 'CEF', version: { min: '9999' } }] }]; await writeDoc(doc, p, { rev });
  await ed.run('reload.onclick()'); await until(`!cupcatLive.on() && key && key !== ${JSON.stringify(flow)}`, '整条的视频流'); assert.ok(asked.at(-1).includes('whole=1'));
});

test('手机预览页：底下的画面改了、新的还没出好，重开页面放旧的那一版，字和动画也是旧的那一份', { skip }, async t => {
  const { doc, ids } = await project(t); let stuck = false, streams = createEditStream({ run: o => (stuck ? new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('停了')), { once: true })) : render(o)) });
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async () => {}, dirFor: async () => ({ dir: path.dirname(path.dirname(doc)) }), versions: async () => [{ id: '', label: '', file: doc }], streams });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (c, b) => { if (res.headersSent) return; res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (await handle(req, res, url)) return;
    if (!(await cut.handle({ req, res, url, send: json, body: async () => ({}) }))) json(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(); t.after(async () => { await ed.close(); await streams.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}`); };
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=x&lang=zh`, 390, 700, `document.readyState === 'complete'`); await until(`cupcatLive.on() && v.readyState >= 1`, '第一版');
  const first = await ed.run('shownKey');
  // 字的图几版共用一个目录：旧版的放了十天、另一版来清，也还在
  { const texts = path.join(path.dirname(doc), '.cache', 'mobile-stream-texts'), had = (await readdir(texts)).filter(n => n.endsWith('.png')), old = new Date(Date.now() - 10 * 864e5), other = path.join(path.dirname(doc), '剪辑.en.otio'), now = await readDoc(doc); assert.ok(had.length); await writeFile(path.join(texts, `${'0'.repeat(64)}.png`), 'x');
    for (const n of await readdir(texts)) await utimes(path.join(texts, n), old, old); const t = now.project.tracks.find(t => t.type === 'text'); await writeDoc(other, apply(now.project, { type: 'text', id: t.items[0].id, value: '另一版' }).project, { rev: null }); await streams.live(other); const left = await readdir(texts); assert.ok(had.every(n => left.includes(n)) && !left.includes(`${'0'.repeat(64)}.png`), left.join());
    // 两版底下的画面一样、共用一份视频流：旧版的字各是各的，后来的那版不盖掉前一版的
    const words = async f => (await streams.live(f, first))?.project.tracks.find(t => t.type === 'text').items[0].props.text; await streams.status(other); await streams.live(other); assert.deepEqual([await words(doc), await words(other)], ['██', '另一版']); }
  // 动画换颜色、底下的画面加长：新的出不来
  stuck = true; await setGraphic(doc, ids[0], { color: '#00ff00' }); const now = await readDoc(doc); await writeDoc(doc, apply(now.project, { type: 'trim', id: now.project.tracks.find(x => x.type === 'video' && x.items[0]?.kind === 'image').items[0].id, edge: 'end', delta: 30 }).project, { rev: now.rev });
  await ed.run('window.before = 1; location.reload()').catch(() => {}); await until(`!window.before && cupcatLive.on() && v.readyState >= 1 && !document.getElementById('v-new').hidden`, '放旧的');
  await ed.run(`document.querySelectorAll('.v-play,.v-low,#buf,.tl-track,.v-new').forEach(e => { e.style.display = 'none'; }); v.currentTime = 1`);
  let got = ''; for (let i = 0; i < 80 && got !== 'rwbrgm'; i++) { got = await look(ed, '#live', SPOTS); await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual([got, await ed.run('shownKey') === first, await ed.run('Math.round(v.duration)')], ['rwbrgm', true, 3], '颜色也是旧的那一份');
});

// 两版只差动画颜色（绿、紫，紫是推荐）：端给用户选
async function choices(doc, id) {
  await startChoice(doc, { text: '方块用什么颜色？', from: 0, to: 30 });
  await setGraphic(doc, id, { color: '#00ff00' }); await addOption(doc, { name: '绿', note: '清爽' });
  await setGraphic(doc, id, { color: '#ff00ff' }); await addOption(doc, { name: '紫', rec: true });
  const { tree } = await askChoice(doc);
  while (await lockState(doc)) await new Promise(r => setTimeout(r, 50));
  return tree.ask.options;
}
const picture = async (ed, name) => { if (process.env.SHOT) { const { writeFile } = await import('node:fs/promises'); await writeFile(`${process.env.SHOT}-${name}.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')); } };

test('手机选版：Agent 端出几版自己弹出来，点哪版画面当场换（视频流不重出），选了告诉 Agent；版本树上点以前的一版先看、说得出差在哪，再退回去接着剪', { skip }, async t => {
  const { doc, ids } = await project(t), streams = createEditStream(), sent = [], [green, purple] = await choices(doc, ids[0]);
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async () => {}, dirFor: async () => ({ dir: path.dirname(path.dirname(doc)) }), versions: async () => [{ id: '', label: '', file: doc }], streams, sendToChat: async x => { sent.push(x); return true; } });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (c, b) => { if (res.headersSent) return; res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const file = /^\/edit\/cut\/web\/(cue-kit|cut-tree)\.js$/.test(url.pathname) ? path.join(root, '..', '..', 'vibecut', 'engine', 'web', path.basename(url.pathname)) : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    if (await handle(req, res, url)) return;
    if (!(await cut.handle({ req, res, url, send: json, body: async () => { let x = ''; for await (const d of req) x += d; return JSON.parse(x || '{}'); } }))) json(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(); t.after(async () => { await ed.close(); await streams.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 300; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${await ed.run('document.body.innerText')}`); };
  // 停在第 1 秒看方块（它会动）；换的时候会自己来回放
  const block = async want => { let got = ''; await ed.run(`document.querySelectorAll('.v-play,.v-low,#buf,#v-seen,.v-new').forEach(e => { e.style.opacity = 0; }), span && (span.on = false, span = null), document.getElementById('v').pause(), document.getElementById('v').currentTime = 1`); for (let i = 0; i < 80; i++) { got = (await look(ed, '#live', [[120, 120]])); if (got === want) return got; await new Promise(r => setTimeout(r, 100)); } return got; };
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=x&lang=zh`, 390, 780, `document.readyState === 'complete'`);
  await until(`document.querySelectorAll('.vt-o').length === 2 && document.querySelectorAll('.vt-o video').length === 2 && cupcatLive.on()`, '选版弹出来');
  const say = q => ed.run(`document.querySelector('${q}').textContent`), pressed = () => ed.run(`document.querySelector('.vt-o[aria-pressed=true]').dataset.node`);
  assert.deepEqual([await say('.vt-head b'), await pressed(), await say('.vt-use'), await block('m')], ['方块用什么颜色？', purple, '就用 B 紫', 'm'], '先放推荐的');
  await until(`document.querySelectorAll('.vt-live iframe').length >= 2`, '小画面上的动画'); await picture(ed, 'choice');
  const flow = await ed.run(`key`);
  await ed.run(`document.querySelector('.vt-o[data-node="${green}"]').click()`);
  assert.deepEqual([await block('g'), await pressed(), await ed.run(`key === ${JSON.stringify(flow)} && document.body.classList.contains('peek')`), await say('#v-seen-name')], ['g', green, true, 'A 绿'], '当场换，视频流是同一条');
  // 写一句一起选
  await ed.run(`(() => { const i = document.querySelector('.vt .say textarea'); i.value = '再大一点'; i.dispatchEvent(new Event('input')); document.querySelector('.vt .sendbtn').click(); })()`);
  await until(`document.querySelector('.vt').hidden && !document.body.classList.contains('peek') && document.getElementById('cue-toast').textContent === '选好了，Agent 接着改'`, '选好了');
  assert.deepEqual([(await readTree(doc)).head, (await readTree(doc)).ask, sent.length, sent[0].force], [green, undefined, 1, true]);
  assert.match(sent[0].text, /用户选了「A 绿」（方块用什么颜色？），project\/剪辑\.otio 已经换成这一版。还要改：再大一点/);
  assert.equal(await block('g'), 'g', '换过去以后画面就是它');
  // 版本树
  await ed.run(`document.getElementById('versions').click()`);
  await until(`document.querySelectorAll('.vt-row').length === 3`, '树');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.vt-row')].map(r => [r.querySelector('span').textContent, r.classList.contains('way'), r.querySelector('time').textContent === '现在'])`), [['最早留下的', true, false], ['B 紫', false, false], ['A 绿', true, true]]);
  assert.equal(await ed.run(`document.querySelectorAll('.vt-list circle').length`), 3); await picture(ed, 'tree');
  // 泡泡窗：尖角对着「版本」按钮，整个在屏幕里、不盖住按钮；下面地方不够就往上冒；点别处收起来，不会顺手点到画面
  const bubble = () => ed.run(`(() => { const p = document.querySelector('.vt.pop'), r = p.getBoundingClientRect(), a = document.getElementById('versions').getBoundingClientRect(), up = p.classList.contains('up'); return { fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, clear: up ? r.bottom <= a.top : r.top >= a.bottom, points: Math.abs(r.left + parseFloat(getComputedStyle(p).getPropertyValue('--tail')) - (a.left + a.width / 2)) < 12, up }; })()`);
  assert.deepEqual(await bubble(), { fits: true, clear: true, points: true, up: false });
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 420, deviceScaleFactor: 1, mobile: false });
  await until(`document.querySelector('.vt.pop.up')`, '往上冒'); assert.deepEqual(await bubble(), { fits: true, clear: true, points: true, up: true }); await picture(ed, 'tree-up');
  await ed.run(`document.querySelector('.vt-row[data-node="${purple}"]').click()`); await until(`document.querySelector('.vt.pop .vt-diff li b')`, '说明也在泡泡窗里');
  assert.equal((await bubble()).fits, true); await picture(ed, 'node-up'); await ed.run(`document.querySelector('.vt-back').click()`);
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 1, mobile: false });
  await until(`document.querySelector('.vt.pop:not(.up) .vt-list')`, '又在下面');
  await ed.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 120, button: 'left', buttons: 1, clickCount: 1 }); await ed.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 60, y: 120, button: 'left', clickCount: 1 });
  assert.deepEqual(await ed.run(`[document.querySelector('.vt').hidden, document.getElementById('v').paused]`), [true, true], '点别处收起来');
  await ed.run(`document.getElementById('versions').click()`); await until(`document.querySelectorAll('.vt-row').length === 3 && !document.querySelector('.vt').hidden`, '再点开');
  await ed.run(`document.querySelector('.vt-row[data-node="${purple}"]').click()`);
  await until(`document.querySelectorAll('.vt-diff li b').length >= 1`, '说得出差在哪');
  assert.equal(await block('m'), 'm', '上面放着那一版'); await picture(ed, 'node');
  await ed.run(`document.querySelector('.vt').dispatchEvent(new Event('catboxback'))`);   // 手机的返回：看着一个点时回到树
  await until(`document.querySelectorAll('.vt-row').length === 3`, '返回到树');
  assert.equal(await block('g'), 'g', '返回还是现在的'); assert.equal((await readTree(doc)).head, green);
  await ed.run(`document.querySelector('.vt-row[data-node="${purple}"]').click()`); await until(`!document.querySelector('.vt-use')?.disabled && document.querySelector('.vt-diff b')`, '又点开');
  await ed.run(`document.querySelector('.vt-use').click()`);
  await until(`document.querySelector('.vt').hidden && document.getElementById('cue-toast').textContent === '回到这一版了'`, '退回去');
  assert.deepEqual([(await readTree(doc)).head, sent.length, await block('m')], [purple, 1, 'm'], '只是退回，不惊动 Agent');
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true); assert.deepEqual(ed.errors, []);
});

test('电脑选版和版本树：弹窗里点哪版播放器和时间轴就换哪版、只能看不能改；选了、返回都回到能改', { skip }, async t => {
  const { doc, ids } = await project(t), streams = createEditStream(), sent = [], [green, purple] = await choices(doc, ids[0]), page = await editor(), ed = page.b; t.after(async () => { await page.close(); await streams.close(); });
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async () => {}, idForDir: () => 'x', dirFor: async () => ({ id: 'x', dir: path.dirname(path.dirname(doc)) }), versions: async () => [{ id: '', label: '', file: doc }], streams, sendToChat: async x => { sent.push(x); return true; } });
  page.answer((req, res, url) => (url.pathname.startsWith('/edit/cut/') ? cut.handle({ req, res, url, send: (c, b) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); }, body: async () => { let x = ''; for await (const d of req) x += d; return JSON.parse(x || '{}'); } }) : false));
  await page.openFile(doc, (await readDoc(doc)).project);
  const until = async (cond, what) => { for (let i = 0; i < 200; i++) { if (await page.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；${await page.run('document.body.innerText')}`); };
  const color = () => page.run(`(() => { const m = vibecut.project.tracks.flatMap(t => t.items).find(c => c.id === '${ids[0]}'); return m.props.data?.color; })()`);
  await until(`document.querySelectorAll('.vt-o').length === 2 && document.body.hasAttribute('data-viewing') && !vibecut.locked`, '选版弹出来');
  assert.equal(await color(), '#ff00ff');
  await page.run(`document.querySelector('.vt-o[data-node="${green}"]').click()`);
  await until(`vibecut.project.tracks.flatMap(t => t.items).find(c => c.id === '${ids[0]}').props.data.color === '#00ff00' && vibecut.rate === 1`, '换成绿的、自己放');
  assert.equal(await page.run(`vibecut.act({ type: 'delete', ids: ['${ids[0]}'] })`), null, '看的时候不能改'); assert.equal(await color(), '#00ff00');
  if (process.env.SHOT) { await until(`document.querySelectorAll('.vt-live iframe').length >= 2`, '小画面'); }
  await picture(ed, 'desk-choice');
  await page.run(`document.querySelector('.vt .vt-use').click()`);
  await until(`document.querySelector('.vt').hidden && !document.body.hasAttribute('data-viewing')`, '选好了');
  await until(`vibecut.project.tracks.flatMap(t => t.items).find(c => c.id === '${ids[0]}').props.data.color === '#00ff00'`, '工程换过去了');
  assert.deepEqual([(await readTree(doc)).head, sent.length], [green, 1]); assert.match(sent[0].text, /没有别的要求/);
  await page.run(`vibecut.act({ type: 'text', id: vibecut.project.tracks[0].items[0].id, value: '能改了' })`); await page.run('vibecut.saved()');
  assert.equal((await readDoc(doc)).project.tracks[0].items[0].props.text, '能改了');
  // 树：看一眼以前的，返回，刚才改的还在
  await page.run(`vibecut.notes.tree.open()`); await until(`document.querySelectorAll('.vt-row').length === 3`, '树'); await picture(ed, 'desk-tree');
  await page.run(`document.querySelector('.vt-row[data-node="${purple}"]').click()`); await until(`document.querySelectorAll('.vt-diff li b').length >= 1 && document.body.hasAttribute('data-viewing')`, '看以前的');
  await page.run(`document.querySelector('.vt-x').click()`); await until(`!document.body.hasAttribute('data-viewing')`, '返回');
  await page.run(`vibecut.notes.tree.open()`); await until(`document.querySelectorAll('.vt-row').length === 3`, '再开树');
  await page.run(`document.querySelector('.vt[data-overlay]').dispatchEvent(new Event('catboxback'))`); assert.equal(await page.run(`document.querySelector('.vt').hidden`), true, '返回关掉树');
  assert.equal(await page.run(`vibecut.project.tracks[0].items[0].props.text`), '能改了'); assert.deepEqual(ed.errors, []);
});
