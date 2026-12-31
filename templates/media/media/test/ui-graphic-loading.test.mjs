// 慢网下看 HTML 动画：没载好不露黑、有加载动画，载好换上；看过的跳回来不重新下；闲着时把没看到的先载好。手机预览、电脑剪辑页都用真浏览器看颜色
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CHROME, browser } from './browser.mjs';
import { editor } from './engine-page.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { createEditStream } from '../edit/edit-stream.mjs';
import { handle } from '../../../vibecut/engine/serve.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';
import { addGraphic } from '../../../vibecut/engine/tools/graphics.mjs';
import { findChrome } from '../../../vibecut/engine/tools/chrome.mjs';
import { badPage } from '../../../vibecut/test/_graphics.mjs';
import { until as waitFor } from './until.mjs';
import { pageFile } from './film-page.mjs';

const skip = (!CHROME && '这台机器上没有 chrome-headless-shell') || (!findChrome() && '这台机器没有 Chrome');
const run = promisify(execFile), SLOW = 120;

// 主轨：白图 0–2 秒、绿的动画 2–5 秒、白图 5–7 秒、红的动画 7–10 秒；动画底下没有别的画面
async function project(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ui-slow-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const doc = path.join(dir, 'project', '剪辑.otio'), white = path.join(dir, 'w.png'); await mkdir(path.dirname(doc));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=400x300', '-frames:v', '1', white]);
  const r = apply(createProject({ width: 400, height: 300, fps: 30 }), { type: 'addMedia', media: { name: '白', url: `file://${white}`, duration: 0, video: true, audio: false, width: 400, height: 300 } });
  await writeDoc(doc, r.project, { rev: null });
  const ids = []; for (const [n, color] of [['绿', '#0f0'], ['红', '#f00']]) ids.push((await addGraphic(doc, await badPage(path.join(dir, n), `function seek(){g.fillStyle='${color}';g.fillRect(0,0,400,200)}`), { seconds: 3 })).media);
  const now = await readDoc(doc); let p = now.project;
  for (const [kind, media, at, duration] of [['image', r.result, 0, 60], ['video', ids[0], 60, 90], ['image', r.result, 150, 60], ['video', ids[1], 210, 90]]) p = apply(p, { type: 'add', at, track: 't1', item: { kind, media, duration } }).project;
  await writeDoc(doc, p, { rev: now.rev });
  return { dir, doc };
}
// 画面正中偏上那一点的颜色
async function look(ed, box) {
  const [x, y] = JSON.parse(await ed.run(`JSON.stringify((() => { const b = document.querySelector('${box}').getBoundingClientRect(); return [b.left + b.width * 0.2, b.top + b.height * 0.2]; })())`)), shot = (await ed.send('Page.captureScreenshot', { format: 'png' })).result.data;
  return ed.run(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode(); const g = new OffscreenCanvas(i.width, i.height).getContext('2d'), s = i.width / innerWidth; g.drawImage(i, 0, 0); const [r, G, b] = g.getImageData(Math.round(${x} * s), Math.round(${y} * s), 1, 1).data; return r > 200 && G < 60 ? '红' : G > 200 && r < 60 ? '绿' : r + G + b > 600 ? '白' : r + G + b < 90 ? '黑' : [r, G, b].join(); })()`);
}
// 动画的文件先全扣着，let() 以后每个慢半拍
function slow(seen) { const gate = Promise.withResolvers(); return { let: gate.resolve, lag: async url => { if (!url.pathname.startsWith('/vibecut/graphic/')) return; seen.push(url.pathname); await gate.promise; await new Promise(r => setTimeout(r, SLOW)); } }; }

// 加进工程以后红的那段坏了：一画就出错
async function spoil(dir) {
  const top = path.join(dir, 'project', 'graphics'); let n = 0;
  for (const e of await readdir(top, { recursive: true, withFileTypes: true })) if (e.isFile()) { const f = path.join(e.parentPath, e.name), s = await readFile(f, 'utf8'); if (s.includes("g.fillStyle='#f00'")) { await writeFile(f, s.replace("g.fillStyle='#f00'", "throw new Error('坏了')")); n++; } }
  assert.ok(n > 0);
}
// 手机预览页：起一份慢网服务，开页面。init 是页面脚本之前先跑的
async function phone(t, init = '', ruin = false) {
  const { dir, doc } = await project(t); if (ruin) await spoil(dir);
  const streams = createEditStream(), seen = [], net = slow(seen);
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: async () => {}, dirFor: async () => ({ dir: path.dirname(path.dirname(doc)) }), versions: async () => [{ id: '', label: '', file: doc }], streams });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (c, b) => { if (res.headersSent) return; res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (await pageFile(res, url)) return;
    if (net.cut && url.pathname.startsWith('/vibecut/graphic/')) { net.cut++; return req.socket.destroy(); }
    await net.lag(url);
    if (await handle(req, res, url)) return;
    if (!(await cut.handle({ req, res, url, send: json, body: async () => ({}) }))) json(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(); t.after(async () => { await ed.close(); await streams.close(); server.closeAllConnections(); server.close(); });
  if (init) await ed.send('Page.addScriptToEvaluateOnNewDocument', { source: init });
  const until = (cond, what) => waitFor(() => ed.run(cond), what);
  return { ed, until, seen, net, at: `http://127.0.0.1:${server.address().port}/edit/cut/film?id=x&lang=zh` };
}

test('手机预览：慢网跳进动画那一段先转圈、写着在载入，画好换上；跳走再跳回不重新下、不转圈；闲着时没看到的那段也先载好', { skip }, async t => {
  const { ed, until, seen, net, at: page } = await phone(t);
  const spin = `(() => { const b = document.getElementById('buf'), c = b.querySelector('.cb-loading').getBoundingClientRect(); return !b.hidden && c.width > 0 && document.getElementById('buf-text').textContent === '正在载入动画…'; })()`, quiet = `document.getElementById('buf').hidden && !document.getElementById('v').seeking`;
  await ed.open(page, 390, 700, `document.readyState === 'complete'`);
  await until(`cupcatLive.on() && document.getElementById('v').readyState >= 1 && key`, '视频流和现画的那层');
  await ed.run(`document.querySelectorAll('.v-play,.v-low,.tl-track,.v-new').forEach(e => { e.style.display = 'none'; }); window.go = s => { document.getElementById('v').currentTime = s; }`);
  await ed.run('go(3)'); await until(spin, '没载好先转圈'); if (process.env.SHOT) await import('node:fs').then(async f => f.writeFileSync(`${process.env.SHOT}-phone.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')));
  net.let(); await until(quiet, '画好了圈收起'); assert.equal(await look(ed, '#live'), '绿');
  // 闲着：红的那段也载好了，跳过去不转圈
  await until(`document.querySelectorAll('#live iframe').length === 2 && !cupcatLive.waiting()`, '提前载'); await waitFor(() => new Set(seen.map(x => x.split('/')[3])).size >= 2, '两个动画都去要过');
  let was = -1; while (was !== seen.length) { was = seen.length; await new Promise(r => setTimeout(r, SLOW * 3)); }
  await ed.run(`window.spun = 0; document.addEventListener('live-wait', () => { if (cupcatLive.waiting()) spun++; })`);
  for (const [at, want] of [[8, '红'], [1, '白'], [3, '绿'], [6, '白'], [8.5, '红']]) { await ed.run(`go(${at})`); await until(quiet, `到 ${at}`); let got = ''; for (let i = 0; i < 40 && got !== want; i++) got = await look(ed, '#live'); assert.equal(got, want, `第 ${at} 秒`); }
  assert.deepEqual([seen.length, await ed.run('spun')], [was, 0], '没有重新下，也没再转圈');
});

test('手机预览：放着时浏览器不给「出了新一帧」的通知，动画照样跟着走，不等暂停；视频跟叠着的那层一起画，不单独交给硬件', { skip }, async t => {
  const { ed, until, net, at } = await phone(t, `HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1; HTMLVideoElement.prototype.cancelVideoFrameCallback = () => {};`); net.let();
  await ed.open(at, 390, 700, `document.readyState === 'complete'`); await until(`cupcatLive.on() && document.getElementById('v').readyState >= 2`, '能放了');
  assert.equal(await ed.run(`getComputedStyle(document.getElementById('v')).filter`), 'opacity(0.999)');
  await ed.run(`document.querySelectorAll('.v-play,.v-low,.tl-track,.v-new').forEach(e => { e.style.display = 'none'; }); document.getElementById('v').muted = true; document.getElementById('v').currentTime = 1; void document.getElementById('v').play(); 1`);
  await until(`document.getElementById('v').currentTime > 2.4`, '放进动画那一段'); let got = ''; for (let i = 0; i < 20 && got !== '绿'; i++) got = await look(ed, '#live');
  assert.deepEqual([got, await ed.run(`document.getElementById('v').paused`)], ['绿', false]);
});

test('电脑剪辑页：慢的时候跳进动画那一段，留着原来的画面转圈、不露黑，画好换上；跳走再跳回不重新下；闲着时把没看到的先载好', { skip }, async t => {
  const { doc } = await project(t), page = await editor(), ed = page.b, seen = []; t.after(() => page.close());
  const net = slow(seen); page.slow(net.lag);
  await page.openFile(doc, (await readDoc(doc)).project); await page.run('new Promise(r => (function w() { vibecut.locked ? requestAnimationFrame(w) : r(1); })())');
  const until = (cond, what) => waitFor(() => page.run(cond), what);
  const go = f => page.run(`void vibecut.seek(${f})`), spin = `(() => { const b = document.getElementById('picture-loading'); return !b.hidden && b.getBoundingClientRect().width > 0; })()`, quiet = `document.getElementById('picture-loading').hidden`;
  await go(10); await page.run('vibecut.painted(10)'); assert.equal(await look(ed, '#screen'), '白');
  await go(100); await until(spin, '没载好先转圈'); assert.equal(await look(ed, '#screen'), '白', '留着原来的画面，不露黑');
  if (process.env.SHOT) await import('node:fs').then(async f => f.writeFileSync(`${process.env.SHOT}-desk.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')));
  net.let(); await page.run('vibecut.painted(100)'); await until(quiet, '画好了圈收起'); assert.equal(await look(ed, '#screen'), '绿');
  await until(`document.querySelectorAll('#screen iframe').length === 2`, '闲着时载另一段');
  let was = -1; while (was !== seen.length) { was = seen.length; await new Promise(r => setTimeout(r, SLOW * 3)); }
  assert.equal(new Set(seen.map(x => x.split('/')[3])).size, 2);
  await page.run(`window.spun = 0; new MutationObserver(() => { if (!document.getElementById('picture-loading').hidden) spun++; }).observe(document.getElementById('picture-loading'), { attributes: true })`);
  for (const [f, want] of [[250, '红'], [10, '白'], [100, '绿'], [160, '白'], [260, '红']]) { await go(f); await page.run(`vibecut.painted(${f})`); assert.equal(await look(ed, '#screen'), want, `第 ${f} 帧`); }
  assert.deepEqual([seen.length, await page.run('spun')], [was, 0], '没有重新下，也没再转圈');
});

const HIDE = `document.querySelectorAll('.v-play,.v-low,.tl-track,.v-new').forEach(e => { e.style.display = 'none'; }); window.go = s => { document.getElementById('v').currentTime = s; }; window.bads = 0; document.addEventListener('live-bad', () => bads++); 1`;
test('手机预览：提前载的那段没载成（断网、服务重启）就先放下；网好了放到那里重新载，画得出来；正要看时没载成的自己接着试', { skip }, async t => {
  const { ed, until, net, at } = await phone(t); net.let(); net.cut = 1;
  await ed.open(at, 390, 700, `document.readyState === 'complete'`); await until(`cupcatLive.on() && document.getElementById('v').readyState >= 1 && key`, '视频流和现画的那层');
  // 停在开头、断着：绿的两秒后就要，接着试；红的还远，是提前载的
  await ed.run(HIDE); await until(`document.querySelectorAll('#live iframe').length === 2`, '提前去载远处那段'); await until(`document.querySelectorAll('#live iframe').length === 1`, '没载成的放下，不留着错误页'); assert.equal(await ed.run('bads'), 0);
  // 正要看的：断着时转圈，通了自己画出来
  const was = net.cut; await ed.run('go(3)'); await waitFor(() => net.cut > was + 1, '自己接着试'); assert.equal(await ed.run(`document.getElementById('buf').hidden`), false, '等着时转圈');
  net.cut = 0; await until(`document.getElementById('buf').hidden && !document.getElementById('v').seeking`, '通了就画好'); assert.equal(await look(ed, '#live'), '绿');
  await ed.run('go(8.5)'); await until(`document.getElementById('buf').hidden && !document.getElementById('v').seeking`, '另一段'); let got = ''; for (let i = 0; i < 40 && got !== '红'; i++) got = await look(ed, '#live'); assert.deepEqual([got, await ed.run('bads')], ['红', 0]);
});

test('坏的动画：提前载的时候不吭声、不改要整条视频，也不反复去载；放到那一段才报', { skip }, async t => {
  const { ed, until, seen, net, at } = await phone(t, '', true); net.let();
  await ed.open(at, 390, 700, `document.readyState === 'complete'`); await until(`cupcatLive.on() && document.getElementById('v').readyState >= 1 && key`, '视频流和现画的那层'); await ed.run(HIDE);
  await ed.run('go(3)'); await until(`document.querySelectorAll('#live iframe').length === 2 && document.getElementById('buf').hidden`, '远处那段也提前载了');
  let was = -1; while (was !== seen.length) { was = seen.length; await new Promise(r => setTimeout(r, SLOW * 8)); }   // 坏的那段载完、出过错了，再没有新请求
  for (const x of [1, 3.5, 1, 3]) { await ed.run(`go(${x})`); await until(`!document.getElementById('v').seeking && document.getElementById('buf').hidden`, `到 ${x}`); await new Promise(r => setTimeout(r, SLOW * 8)); }
  assert.deepEqual([await ed.run('bads'), await ed.run('whole'), seen.length], [0, false, was], '停停走走都不报、不重复载');
  await ed.run('go(8)'); await until('bads === 1 && whole', '放到那段才报、改要整条');
});

test('电脑剪辑页：远处的坏动画不弹提示，停到那一段才说一次', { skip }, async t => {
  const { dir, doc } = await project(t), page = await editor(), seen = []; await spoil(dir); t.after(() => page.close());
  const net = slow(seen); net.let(); page.slow(net.lag); await page.openFile(doc, (await readDoc(doc)).project);
  const until = (cond, what) => waitFor(() => page.run(cond), what), went = async f => { await page.run(`void vibecut.seek(${f})`); await page.run(`vibecut.painted(${f})`); };
  await page.run(`window.said = []; new MutationObserver(() => { const x = document.getElementById('toast').textContent; if (x.includes('画不出来')) said.push(x); }).observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true }); 1`);
  await went(100); await until(`document.querySelectorAll('#screen iframe').length === 2`, '远处那段也提前载了');
  let was = -1; while (was !== seen.length) { was = seen.length; await new Promise(r => setTimeout(r, SLOW * 8)); }
  for (const f of [10, 100, 20, 101]) { await went(f); await new Promise(r => setTimeout(r, SLOW * 8)); }
  assert.deepEqual([await page.run('said.length'), seen.length], [0, was]);
  await page.run('void vibecut.seek(250)'); await until('said.length === 1', '停到那段说一次');
});
