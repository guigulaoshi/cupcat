// 资料页读文档：图片说明里带网址也不会拼坏标签、插进别的属性；看大图是能用返回关掉的弹窗。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CHROME, browser, web } from './browser.mjs';
import { until } from './until.mjs';

test('资料文档：文稿与 PDF 页内打开；一处只替换一次；粗体里的链接照样认；大图用 dialog', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const md = '![看 https://a.example/x" onerror="window.hacked=1](p.png)\n\n**[名字](https://b.example/)** 和 https://c.example/d 与 `https://e.example`\n';
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/edit/materials/data') return send('application/json', JSON.stringify({ id: 'p:x', scripts: [{ path: 'project/文稿/大纲.md', name: '大纲.md', kind: 'doc', size: 20, at: Date.now() }], links: [{ name: '笔记', where: 'n.md', path: 'n.md', kind: 'doc' }], docs: [{ path: 'sources/brief.pdf', name: 'brief.pdf', kind: 'pdf', size: 10, at: Date.now() }], images: [] }));
    if (p === '/edit/materials/doc') return send('text/plain', u.searchParams.get('path') === 'project/文稿/大纲.md' ? '# 大纲\n内容' : md);
    if (p === '/edit/materials/file') return send('application/pdf', '%PDF-1.4');
    if (p.startsWith('/edit/')) { res.writeHead(404); return res.end(); }
    return send({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'text/plain', await readFile(path.join(web, path.basename(p))).catch(() => ''));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    await ed.open(`http://127.0.0.1:${server.address().port}/materials.html?id=p%3Ax&lang=zh`, 900, 700, `!!document.querySelector('.mat-docrow')`);
    assert.equal(await ed.run(`document.querySelector('.mat-sec h2').firstChild.textContent`), '文稿');
    await ed.run(`document.querySelector('.mat-docrow').click()`);
    for (let i = 0; i < 100 && !(await ed.run(`document.querySelector('#doc')?.textContent?.includes('大纲')`)); i++) await new Promise(r => setTimeout(r, 30));
    assert.match(await ed.run(`document.querySelector('#doc').textContent`), /大纲/);
    await ed.run(`document.getElementById('back').click()`);
    await ed.run(`[...document.querySelectorAll('.mat-docrow')].find(b => b.textContent.includes('brief.pdf')).click()`);
    for (let i = 0; i < 100 && !(await ed.run(`!!document.querySelector('#doc iframe')`)); i++) await new Promise(r => setTimeout(r, 30));
    assert.match(await ed.run(`document.querySelector('#doc iframe.mat-pdf')?.getAttribute('src') || ''`), /\/edit\/materials\/file\?.*brief\.pdf/);
    assert.equal(await ed.run(`document.getElementById('doc-open').hidden`), false);
    await ed.run(`document.getElementById('back').click()`);
    await ed.run(`document.querySelector('.mat-link').click()`);
    for (let i = 0; i < 100 && !(await ed.run(`!!document.querySelector('#doc img')`)); i++) await new Promise(r => setTimeout(r, 30));
    const got = await ed.run(`({ attrs: document.querySelector('#doc img').getAttributeNames().sort(), alt: document.querySelector('#doc img').alt, links: [...document.querySelectorAll('#doc a')].map(a => a.getAttribute('href')), bold: document.querySelector('#doc b a')?.textContent, code: document.querySelector('#doc code').innerHTML, hacked: window.hacked || 0 })`);
    assert.deepEqual(got, { attrs: ['alt', 'class', 'data-path', 'loading', 'src'], alt: '看 https://a.example/x" onerror="window.hacked=1', links: ['https://b.example/', 'https://c.example/d'], bold: '名字', code: 'https://e.example', hacked: 0 });
    await ed.run(`document.querySelector('#doc img').click()`);
    assert.equal(await ed.run(`document.querySelector('dialog[open]')?.id`), 'zoom');
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); }
});

test('资料页：网址后面紧跟链接也拼不出别的属性；文件没了写中文说明，不露报错；HEIC 大图用转好的；列不全说一声', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const md = 'https://a.example/[点这里](https://x.example/onmouseover=window.hacked=1//x)\n\n[字`https://y.example/onclick=1`](https://z.example/q)\n';
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/edit/materials/data') return send('application/json', JSON.stringify({ id: 'p:x', cut: true, scripts: [], links: [], docs: [{ path: 'a.md', name: 'a.md', kind: 'doc', at: 1 }, { path: 'b.pdf', name: 'b.pdf', kind: 'pdf', at: 1 }, { path: 'c.zip', name: 'c.zip', kind: 'file', at: 1 }], images: [{ dir: 'sources', items: [{ path: 'sources/p.heic', name: 'p.heic' }] }] }));
    if (p === '/edit/materials/doc') return send('text/plain', md);
    if (p.startsWith('/edit/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"没有这个文件"}'); }
    return send({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'text/plain', await readFile(path.join(web, path.basename(p))).catch(() => ''));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  const until = async cond => { for (let i = 0; i < 100; i++) { if (await ed.run(cond)) return; await new Promise(r => setTimeout(r, 30)); } assert.fail(`等不到 ${cond}`); };
  const open = async name => { await ed.run(`[...document.querySelectorAll('.mat-docrow')].find(b => b.textContent.includes('${name}')).click()`); };
  try {
    ed = await browser();
    await ed.open(`http://127.0.0.1:${server.address().port}/materials.html?id=p%3Ax&lang=zh`, 900, 700, `!!document.querySelector('.mat-docrow')`);
    assert.match(await ed.run(`document.getElementById('list').textContent`), /文档与附件3.*只列了一部分/s);
    await open('a.md');
    await until(`document.querySelectorAll('#doc a').length > 1`);
    assert.deepEqual(await ed.run(`[...new Set([...document.querySelectorAll('#doc [translate="no"] *')].flatMap(a => a.getAttributeNames()))].sort()`), ['href', 'rel', 'target']);
    for (const name of ['b.pdf', 'c.zip']) {
      await ed.run(`document.getElementById('back').click()`);
      await open(name);
      await until(`document.getElementById('doc').textContent === '这篇文档打不开了'`);
      assert.equal(await ed.run(`document.querySelectorAll('#doc iframe').length`), 0);
    }
    await ed.run(`document.getElementById('back').click(), document.querySelector('.mat-pic').click()`);
    assert.match(await ed.run(`document.getElementById('zoom-img').getAttribute('src')`), /files\/thumb\?.*size=big/);
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); }
});

// 每次开一篇新的资料页：gone 为真时文件都没了
async function reader({ lang, gone = false }, fn) {
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname, send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/edit/materials/data') return send('application/json', JSON.stringify({ id: 'p:x', scripts: [], links: [], docs: [{ path: 'a.md', name: 'a.md', kind: 'doc', at: 1 }, { path: 'b.pdf', name: 'b.pdf', kind: 'pdf', at: 1 }], images: [] }));
    if (gone && p.startsWith('/edit/')) { res.writeHead(404); return res.end(); }
    if (p === '/edit/materials/doc') return send('text/plain', '# 下载\n\n图片\n');
    if (p === '/edit/materials/file') return send('application/pdf', '%PDF-1.4');
    return send({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'text/plain', await readFile(path.join(web, path.basename(p))).catch(() => ''));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    await ed.open(`http://127.0.0.1:${server.address().port}/materials.html?id=p%3Ax&lang=${lang}`, 900, 700, `!!document.querySelector('.mat-docrow')`);
    await fn({
      run: js => ed.run(js),
      open: name => ed.run(`(document.getElementById('back').click(), [...document.querySelectorAll('.mat-docrow')].find(b => b.textContent.includes('${name}')).click())`),
      until: (js, what) => until(() => ed.run(js), what),
    });
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); }
}
const NO_CHROME = !CHROME && '这台机器上没有 chrome-headless-shell';

test('英文界面：打不开的提示是英文；文档正文照原样不翻', { skip: NO_CHROME }, async () => {
  await reader({ lang: 'en', gone: true }, async p => {
    for (const name of ['a.md', 'b.pdf']) { await p.open(name); await p.until(`document.getElementById('doc').textContent === 'This document can no longer be opened'`, `${name} 的英文提示`); }
  });
  await reader({ lang: 'en' }, async p => {
    await p.open('a.md');
    await p.until(`document.querySelector('#doc h2')?.textContent === '下载' && document.querySelector('#doc p')?.textContent === '图片'`, '正文');
    // 页面自己加的字换成英文以后，同一批里的正文仍是中文
    await p.run(`document.getElementById('doc').append(Object.assign(document.createElement('button'), { textContent: '下载' }))`);
    await p.until(`document.querySelector('#doc > button').textContent === 'Download'`, '正文外面的按钮换成英文');
    assert.equal(await p.run(`document.querySelector('#doc h2').textContent`), '下载');
  });
});

test('断网：设备上有离线缓存的照样打开存着的 PDF，没有的说打不开', { skip: NO_CHROME }, async () => {
  await reader({ lang: 'zh' }, async p => {
    await p.run(`(() => { const real = window.fetch; window.fetch = (u, o) => (o?.method === 'HEAD' ? Promise.reject(new TypeError('断网')) : real(u, o)); })()`);
    await p.open('b.pdf');
    await p.until(`document.getElementById('doc').textContent === '这篇文档打不开了'`, '没有离线缓存：说打不开');
    await p.run(`Object.defineProperty(navigator.serviceWorker, 'controller', { configurable: true, value: {} })`);
    await p.open('b.pdf');
    await p.until(`/b\\.pdf/.test(document.querySelector('#doc iframe.mat-pdf')?.getAttribute('src') || '')`, '有离线缓存：交给它');
  });
});

test('无 id/dir 参数时直接渲染空态，不发无效 404 请求', { skip: NO_CHROME }, async () => {
  let dataHits = 0;
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname, send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/edit/materials/data') { dataHits++; res.writeHead(404); return res.end(); }
    return send({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'text/plain', await readFile(path.join(web, path.basename(p))).catch(() => ''));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    await ed.open(`http://127.0.0.1:${server.address().port}/materials.html?lang=zh`, 900, 700, `!!document.querySelector('.mat-empty')`);
    assert.equal(await ed.run(`document.querySelector('.mat-empty-title')?.textContent`), '还没有收集资料');
    assert.equal(dataHits, 0, '未带 id 或 dir 时不应请求 /edit/materials/data');
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); }
});
