// 手机录音页的「浮窗提词」：只在猫窝安卓 App 里（桥上有 prompterReady）出现；点了先把稿子存好，再把稿子发给最外层的外壳（同源），外壳交给 App 浮在相机上
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CHROME, browser, settle } from './browser.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';

test('录音页「浮窗提词」：安卓 App 里才有；点了存稿并把稿子发给外壳；普通浏览器里不出现', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'float-prompter-'));
  await mkdir(path.join(dir, 'project'), { recursive: true });
  await writeFile(path.join(dir, 'project', '文案.txt'), '第一句\n第二句');
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async id => (id === 'p1' ? { dir } : null), sendFile: (req, res, file, type) => { res.writeHead(200, { 'Content-Type': type }); createReadStream(file).pipe(res); } });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    // 外壳：嵌录音页，收它发上来的消息
    if (url.pathname === '/shell') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><script>window.got=[];addEventListener("message",e=>{if(e.data&&e.data.catbox==="prompter")got.push({origin:e.origin,data:e.data})})</script><iframe id="f" src="/edit/cut/recorder?id=p1&lang=zh&phone=1" style="width:390px;height:800px;border:0"></iframe>'); return; }
    const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    const body = async () => { let b = ''; for await (const c of req) b += c; return JSON.parse(b || '{}'); };
    if (!(await cut.handle({ req, res, url, send, body }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const b = await browser();
  try {
    const frame = `document.getElementById('f').contentDocument`;
    const ready = `!!${frame}?.getElementById('script-body') && !${frame}.getElementById('script-body').hidden`;
    // 普通浏览器：没有按钮
    await b.open(`${base}/shell`, 420, 860, ready);
    assert.equal(await b.run(`${frame}.getElementById('float').hidden`), true, '不在安卓 App 里不出现');
    // 安卓 App：桥注入到每一层框
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ["overlay.show"] }), callSync: () => JSON.stringify({ ok: true }) };' });
    await b.open(`${base}/shell`, 420, 860, ready);
    assert.equal(await b.run(`${frame}.getElementById('float').hidden`), false, '安卓 App 里有浮窗提词');
    assert.equal(await b.run(`${frame}.getElementById('float').textContent`), '浮窗提词');
    // 改一句不等自动存，直接点：先存回文案，再发给外壳
    await b.run(`(() => { const t = ${frame}.getElementById('script-body'); t.value = '改过的第一句\\n第二句'; t.dispatchEvent(new Event('input')); ${frame}.getElementById('float').click(); })()`);
    const got = await settle(() => b.run('window.got'), g => g?.length === 1);
    assert.equal(got[0].origin, base, '只发给同源的外壳');
    assert.deepEqual(got[0].data, { catbox: 'prompter', text: '改过的第一句\n第二句', title: 'p1' });
    assert.equal(await readFile(path.join(dir, 'project', '文案.txt'), 'utf8'), '改过的第一句\n第二句', '发之前已经存回文案');
    assert.equal(await b.run(`${frame}.getElementById('float').closest('#deck') !== null`), true);
    await b.run(`${frame}.getElementById('tab-en').click()`);
    await settle(() => b.run(`${frame}.getElementById('script-body').lang + ':' + ${frame}.getElementById('script-body').hidden`), value => value === 'en:false');
    await b.run(`(() => { const t = ${frame}.getElementById('script-body'); t.value = 'English script'; t.dispatchEvent(new Event('input')); ${frame}.getElementById('float').click(); })()`);
    const both = await settle(() => b.run('window.got'), g => g?.length === 2);
    assert.equal(both[1].data.text, 'English script');
    assert.equal(await readFile(path.join(dir, 'project', '英文文案.txt'), 'utf8'), 'English script');
    // 英文界面按钮是英文
    await b.open(`${base}/shell`, 420, 860, ready);
    await b.run(`document.getElementById('f').contentWindow.postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
    assert.equal(await settle(() => b.run(`${frame}.getElementById('float').textContent`), t => t === 'Float prompter'), 'Float prompter');
  } finally {
    await b.close();
    server.closeAllConnections?.(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('录音页没打开哪个视频（地址没带 id）：点开始录音不录、说清楚为什么，按钮不卡住', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rec-noid-'));
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir }), sendFile: (req, res, file, type) => { res.writeHead(200, { 'Content-Type': type }); createReadStream(file).pipe(res); } });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (!(await cut.handle({ req, res, url, send, body: async () => ({}) }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?lang=zh&phone=1`, 420, 860, `!!document.getElementById('toggle')`);
    await b.run(`document.getElementById('toggle').click()`);
    const err = await settle(() => b.run(`document.getElementById('error').hidden ? '' : document.getElementById('error').textContent`), t => !!t);
    assert.match(err, /没打开哪个视频/);
    assert.equal(await b.run(`document.getElementById('toggle').disabled`), false, '按钮还能点');
    assert.equal(await b.run(`document.body.classList.contains('recording')`), false, '没进录音状态');
  } finally {
    await b.close();
    server.closeAllConnections?.(); server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
