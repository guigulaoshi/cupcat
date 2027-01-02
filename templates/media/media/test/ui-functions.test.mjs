// 剪辑的功能清单（vibecut/engine/web/functions.js）：列功能、点开详情、「更改」发给这条视频的对话；没连上、没有对话、正忙各说各的；英文、深色、手机宽度都能用
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CHROME, browser } from './browser.mjs';
import { editor, sample } from './engine-page.mjs';
import { pageFile } from './film-page.mjs';
import { until } from './until.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { toOtioString } from '../../../vibecut/engine/core/otio.mjs';
import { tmpdir } from 'node:os';
import { FUNCTIONS, handleFunctions, useImpl, resetImpl } from '../../../vibecut/engine/tools/functions.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试';
const own = process.env.VIBECUT_USER_DIR;
let page, sent, answer = async () => ({ sent: true }), down = false, gate = null;
const text = sel => page.run(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
const has = (sel, want) => until(async () => (await text(sel)).includes(want), `${sel} 里出现「${want}」`);
const shot = async name => { if (process.env.SHOT) { await mkdir(process.env.SHOT, { recursive: true }); await writeFile(path.join(process.env.SHOT, `${name}.png`), Buffer.from((await page.b.send('Page.captureScreenshot', {})).result.data, 'base64')); } };
// 真的从界面上点进去
// 刚换了窗口宽度，版面还在排，头一下可能点偏：没打开就再点
const openFeatures = async () => { await until(async () => { if (await page.run(`!!document.querySelector('#fn-dialog')`)) return true; await page.clickOn('#toolbar [data-action="features"]'); return page.run(`!!document.querySelector('#fn-dialog')`); }, '功能清单打开'); await until(() => page.run(`!!document.querySelector('#fn-dialog .fn-row, #fn-dialog .fn-fail')`), '功能列出来'); };
const size = (width, height, mobile = false) => page.b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
// 横着超出去的、按钮折行的
const BROKEN = `(() => { const box = document.querySelector('#fn-dialog .fns'), out = []; if (box.scrollWidth > box.clientWidth + 1) out.push('横着能滚'); for (const e of box.querySelectorAll('button:not(.fn-row)')) { const r = document.createRange(); r.selectNodeContents(e); if (new Set([...r.getClientRects()].map(x => Math.round(x.top))).size > 1) out.push('折行：' + e.innerText); } return out; })()`;

test.before(async () => {
  if (skip) return;
  page = await editor();
  page.answer(async (req, res, url) => {
    if (!url.pathname.startsWith('/edit/cut/functions')) return false;
    if (down) { req.socket.destroy(); return true; }
    if (gate) await gate;
    return handleFunctions({ req, url, send: (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); },
      body: async () => { let t = ''; for await (const c of req) t += c; return JSON.parse(t); }, ask: answer && (async x => { sent = x; return answer(x); }) });
  });
});
test.after(async () => { await page?.close(); });
test.beforeEach(async () => { sent = null; down = false; gate = null; answer = async () => ({ sent: true }); await rm(own, { recursive: true, force: true }); });

test('从工具条的「功能」进得去：先转圈，再按类别一行一个功能，写着现在用哪个、装没装；点开有怎么做的、用了什么、还能换成哪几种', { skip }, async () => {
  await page.open();
  let go; gate = new Promise(r => { go = r; });
  await page.clickOn('#toolbar [data-action="features"]');
  assert.ok(await page.run(`!!document.querySelector('#fn-dialog .cb-loading')`), '等的时候有加载动画');
  assert.equal(await text('#fn-dialog .fn-head b'), '功能', '弹窗标题叫「功能」不与平台设置混淆');
  gate = null; go();
  await until(() => page.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), '功能列出来');
  assert.equal(await page.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), FUNCTIONS.length);
  assert.deepEqual(await page.run(`[...document.querySelectorAll('#fn-dialog h3')].map(x => x.textContent)`), ['声音', '文字', '画面', '生成']);
  assert.match(await text('[data-fn="denoise"]'), /降噪[\s\S]*DeepFilterNet3\s*(已装|没装好)/);
  assert.deepEqual(await page.run(BROKEN), []);
  await shot('电脑-列表');
  await page.clickOn('[data-fn="denoise"]');
  await has('#fn-dialog .fns', '怎么做的');
  const one = await text('#fn-dialog .fns');
  for (const t of ['音量还回原来那么响', 'MIT OR Apache-2.0', '能商用', '还能换成', 'MossFormer2']) assert.ok(one.includes(t), `详情里有「${t}」：${one}`);
  assert.match(one, /\b\d+\s*MB\b/, `详情里有体积大小：${one}`);
  assert.deepEqual(await page.run(BROKEN), []);
  await shot('电脑-详情');
  // 刷新后还开着、还在这一项
  await page.run(`location.reload()`);
  await has('#fn-dialog .fn-top', '降噪');
  await page.clickOn('#fn-dialog .fn-back');
  await until(() => page.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), '退回列表');
  await page.clickOn('#fn-dialog .fn-x');
  await until(() => page.run(`!document.getElementById('fn-dialog')`), '关上');
});

test('「更改」变成用户自己的一句话，带着这条视频和给 Agent 的细节；「换成它」写明换成哪个；Agent 换好了回来看得到', { skip }, async t => {
  const file = path.join(tmpdir(), `设置-${process.pid}.otio`);
  t.after(() => rm(file, { force: true }));
  await writeFile(file, toOtioString(sample()));
  await page.openFile(file); await openFeatures();
  await page.clickOn('[data-fn="denoise"]'); await page.clickOn('#fn-dialog .fn-go');
  await has('#fn-dialog .fn-say', '已发给对话');
  assert.equal(sent.file, file);
  assert.match(sent.text, /^更改「降噪」的实现，现在用的是 DeepFilterNet3。/);
  assert.match(sent.note, /功能编号 denoise/); assert.match(sent.note, /functions use denoise/); assert.match(sent.note, /denoise-mossformer2/);
  assert.ok(!sent.text.includes('functions use'), '命令只写给 Agent，不放进用户的话里');
  await shot('电脑-已发');
  answer = async () => ({ sent: true, busy: true });
  await page.clickOn('[data-impl="denoise-mossformer2"] .fn-alt');
  await has('#fn-dialog .fn-say', '已排进对话');
  assert.equal(sent.text, '把「降噪」换成 MossFormer2（ClearerVoice）。');
  await useImpl('denoise', 'denoise-mossformer2');
  await page.run(`dispatchEvent(new Event('focus'))`);
  await until(() => page.run(`document.querySelector('[data-impl="denoise-df3"]') !== null`), '现在用的换成了 MossFormer2');
  await resetImpl('denoise');
});

test('没连上、没有对话、没发出去各说各的；列表读不到给重试', { skip }, async () => {
  await page.open(); await openFeatures(); await page.clickOn('[data-fn="matte"]');
  down = true; await page.clickOn('#fn-dialog .fn-go'); await has('#fn-dialog .fn-say', '没连上，没发出去');
  down = false; answer = async () => ({ why: 'failed' }); await page.clickOn('#fn-dialog .fn-go'); await has('#fn-dialog .fn-say', '对话可能在等你回答');
  answer = null; await page.clickOn('#fn-dialog .fn-go'); await has('#fn-dialog .fn-say', '复制给你的 Agent');
  assert.ok(await page.run(`[...document.querySelectorAll('.fn-say button')].some(x => x.textContent === '复制')`));
  await page.clickOn('#fn-dialog .fn-x');
  down = true; await page.clickOn('#toolbar [data-action="features"]'); await has('#fn-dialog .fn-fail', '没连上');
  await shot('电脑-没连上');
  down = false; await page.clickOn('#fn-dialog .fn-fail button'); await until(() => page.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), '重试以后列出来');
});

test('选的实现没了：那一行标红，详情里说清楚，照样能点更改', { skip }, async () => {
  await mkdir(own, { recursive: true }); await writeFile(path.join(own, 'functions.json'), JSON.stringify({ picked: { denoise: 'my-denoise' } }));
  await page.open(); await openFeatures();
  assert.match(await text('[data-fn="denoise"]'), /my-denoise\s*不在了/);
  await page.clickOn('[data-fn="denoise"]'); await has('#fn-dialog .fns', '选的实现 my-denoise 不在了');
  await page.clickOn('#fn-dialog .fn-go'); await has('#fn-dialog .fn-say', '已发给对话');
});

test('英文、深色、手机宽度：不剩中文、不横着溢出、按钮不折行', { skip }, async () => {
  try {
    await page.open(sample(), '&lang=en&tone=dark'); await size(390, 800, true); await openFeatures();
    assert.equal(await text('#fn-dialog .fn-head b'), 'Features', '英文弹窗标题为 Features');
    await shot('手机-英文深色-列表');
    for (const f of ['', ...FUNCTIONS.map(x => x.id)]) {
      if (f) { await page.clickOn(`[data-fn="${f}"]`); await until(() => page.run(`!!document.querySelector('.fn-top')`), f); }
      if (['denoise', 'voice', 'matte'].includes(f)) await shot(`手机-英文深色-${f}`);
      assert.deepEqual(await page.run(BROKEN), [], f || '列表');
      assert.deepEqual(await page.run(`(() => { const cn = /[\\u4e00-\\u9fff]/, w = document.createTreeWalker(document.querySelector('#fn-dialog'), NodeFilter.SHOW_TEXT), out = []; for (let n; (n = w.nextNode());) if (cn.test(n.data)) out.push(n.data); return out; })()`), [], f || '列表');
      if (f) await page.clickOn('.fn-back');
    }
  } finally { await page.b.send('Emulation.clearDeviceMetricsOverride', {}); }
});

test('手机预览页：卡片那一排最右边的「功能」打开同一个功能清单，占满整屏；外壳的返回先退回列表、再关上；「更改」带着这条视频', { skip }, async () => {
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} }), got = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send, body: async () => ({}) });
    if (await pageFile(res, url)) return;
    if (await handleFunctions({ req, url, send, body: async () => { let t = ''; for await (const c of req) t += c; return JSON.parse(t); }, ask: async x => { got.push(x); return { sent: true }; } })) return;
    req.resume(); send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const was = page, b = await browser();
  try {
    page = { b, run: x => b.run(x) };
    await b.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 760, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
    await shot('手机-预览页');
    await b.run(`document.getElementById('features-open').click()`);
    await until(() => b.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), '功能列出来');
    assert.deepEqual(await b.run(`(() => { const r = document.getElementById('fn-dialog').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`), [0, 0, 390, 760]);
    assert.deepEqual(await b.run(BROKEN), []);
    await shot('手机-列表');
    await b.run(`document.querySelector('[data-fn=steady]').click()`); await has('#fn-dialog .fn-top', '防抖'); await shot('手机-详情');
    await b.run(`document.querySelector('#fn-dialog .fn-go').click()`); await has('#fn-dialog .fn-say', '已发给对话');
    assert.equal(got[0].id, 'p:样片');
    const back = () => b.run(`document.getElementById('fn-dialog').dispatchEvent(new Event('catboxback'))`);
    await back(); await until(() => b.run(`document.querySelectorAll('#fn-dialog .fn-row').length`), '先退回列表');
    await back(); await until(() => b.run(`!document.getElementById('fn-dialog')`), '再关上');
  } finally { page = was; await b.close(); server.closeAllConnections(); server.close(); }
});
