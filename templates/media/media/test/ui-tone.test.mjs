// 深浅色：外壳换就跟着换；开页、刷新第一帧就是对的颜色，不先闪一下白；设置里换了记得住，以前记的认得
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { CHROME, browser, serve } from './browser.mjs';
import { until } from './until.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试', DARK = 'rgb(22, 23, 28)';
// <head> 刚读完、正文还没画的时候，根上就得定好深浅；之后每一帧看 body 的底色，白过就记着
const WATCH = `(() => { window.__first = null; window.__white = 0;
  new MutationObserver((_l, me) => { if (!document.body) return; me.disconnect(); const r = document.documentElement; window.__first = [r.dataset.mode || '', r.style.colorScheme || '']; }).observe(document, { childList: true, subtree: true });
  const see = () => { if (document.body && getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)') window.__white++; requestAnimationFrame(see); }; requestAnimationFrame(see); })()`;

test('深色时开页、刷新：第一帧就是深色，从头到尾没白过（系统是浅色的，全靠外壳给）', { skip }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
    for (const p of ['/accounts', '/lives', '/studio', '/edit', '/settings', '/live', '/materials?id=p%3Ax', '/series?id=p%3Ax', '/files?id=p%3Ax', '/m/edit', '/edit/cut/film?id=p%3Ax']) {
      await b.open(`${base}${p}${p.includes('?') ? '&' : '?'}tone=dark`, 1280, 860, `document.readyState === 'complete'`);
      for (const how of ['开页', '刷新']) {
        if (how === '刷新') { await b.run('window.__old = 1; location.reload()').catch(() => {}); await until(() => b.run(`!window.__old && document.readyState === 'complete'`), `${p} 刷新完`); }
        await b.run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const got = await b.run(`({ first: window.__first, white: window.__white, now: getComputedStyle(document.body).backgroundColor })`);
        assert.deepEqual([got.first, got.white, got.now], [['dark', 'dark'], 0, DARK], `${p} ${how}`);
      }
    }
    // 外壳开着时换：消息先到、主题广播晚一步，不能又按网址里旧的改回去
    await b.open(`${base}/accounts?tone=dark`, 1280, 860, `document.readyState === 'complete'`);
    await b.run(`window.postMessage({ catbox: 'tone', tone: 'light' }, '*'); new BroadcastChannel('catbox-theme').postMessage('mode')`);
    await b.run(`new Promise(r => { const c = new BroadcastChannel('catbox-theme'); c.onmessage = () => {}; let n = 0; const t = () => (++n > 12 ? r() : requestAnimationFrame(t)); requestAnimationFrame(t); })`);
    assert.equal(await b.run('document.documentElement.dataset.mode'), 'light');
  } finally { await b.close(); await site.done(); }
});

test('单独打开：设置里换的颜色记得住，别的页也认；以前记在老键里的换成共用的', { skip }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, ''), mode = () => b.run('document.documentElement.dataset.mode');
  try {
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await b.open(`${base}/lives`, 1280, 860, `typeof window.cupcatOpenSettings === 'function'`); assert.equal(await mode(), 'light');
    await b.run(`localStorage.setItem('cupcat-studio-mode', 'dark')`); await b.open(`${base}/accounts`, 1280, 860, `document.readyState === 'complete'`);
    assert.deepEqual([await mode(), await b.run(`[localStorage.getItem('catbox.tone'), localStorage.getItem('cupcat-studio-mode')]`)], ['dark', ['dark', null]]);
    await b.open(`${base}/m/edit`, 390, 800, `document.readyState === 'complete'`); assert.equal(await mode(), 'dark'); assert.equal(await b.run(`document.querySelector('meta[name="theme-color"]').content`), '#16171c');
    await b.run(`setTone('light')`); assert.equal(await b.run(`document.querySelector('meta[name="theme-color"]').content`), '#ffffff');
    await b.open(`${base}/accounts`, 1280, 860, `document.readyState === 'complete'`); assert.equal(await mode(), 'light');
    // 应用叫的老名字还在，页面一开始设好的也认
    await b.run(`window.cupcatTone('dark')`); assert.equal(await mode(), 'dark');
  } finally { await b.close(); await site.done(); }
});

test('外壳跨域嵌着（普通浏览器里打开）：发深色、浅色消息就跟着换', { skip }, async () => {
  const site = await serve(), base = site.url.replace(/\/studio$/, ''), shell = http.createServer((_q, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><iframe id="f" src="${base}/accounts"></iframe>`); });
  await new Promise(r => shell.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.open(`http://localhost:${shell.address().port}/`, 800, 600, `document.getElementById('f')?.contentWindow && true`);
    // 嵌着的页面跨域，只能在它那一帧里另开一个隔离环境看它的文档
    const inFrame = async expression => {
      const child = (await b.send('Page.getFrameTree')).result.frameTree.childFrames?.[0]?.frame?.id, world = (await b.send('Page.createIsolatedWorld', { frameId: child })).result.executionContextId;
      return (await b.send('Runtime.evaluate', { expression, contextId: world, returnByValue: true })).result.result.value;
    };
    await until(() => inFrame('location.pathname === "/accounts" && document.readyState === "complete" && !!document.documentElement.dataset.mode'), '嵌着的页面载完');   // 框里先是一张空白页，它也算载完：要等到真的那页
    for (const tone of ['dark', 'light']) { await b.run(`document.getElementById('f').contentWindow.postMessage({ catbox: 'tone', tone: '${tone}' }, '*'); true`); await until(async () => await inFrame('document.documentElement.dataset.mode') === tone, `换成 ${tone}`); }
  } finally { await b.close(); shell.close(); await site.done(); }
});
