// 自媒体页面跨域嵌在 CatBox 里（普通浏览器）：外壳发 { catbox: 'tone' } 就跟着换深浅色
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { web, CHROME, sleep, browser } from './browser.mjs';

test('外壳发深色、浅色消息，嵌着的自媒体页面跟着换', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const topbar = await readFile(path.join(web, 'topbar.js'), 'utf8');
  const page = http.createServer((req, res) => {
    if (req.url === '/topbar.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(topbar); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>页</title><script src="/topbar.js"></script>');
  });
  await new Promise(r => page.listen(0, '127.0.0.1', r));
  const shell = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><iframe id="f" src="http://127.0.0.1:${page.address().port}/"></iframe>`); });
  await new Promise(r => shell.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.open(`http://127.0.0.1:${shell.address().port}/`, 800, 600, `document.getElementById('f')?.contentWindow && true`);
    await sleep(800);
    const ask = async tone => {
      await b.run(`document.getElementById('f').contentWindow.postMessage({ catbox: 'tone', tone: '${tone}' }, '*'); true`);
      await sleep(200);
    };
    await ask('dark');
    const frameMode = async () => {
      const { result } = await b.send('Page.getFrameTree');
      const child = result.frameTree.childFrames?.[0]?.frame?.id;
      const world = (await b.send('Page.createIsolatedWorld', { frameId: child })).result.executionContextId;
      return (await b.send('Runtime.evaluate', { expression: 'document.documentElement.dataset.mode || "light"', contextId: world, returnByValue: true })).result.result.value;
    };
    assert.equal(await frameMode(), 'dark');
    await ask('light');
    assert.equal(await frameMode(), 'light');
  } finally { await b.close(); page.close(); shell.close(); }
});
