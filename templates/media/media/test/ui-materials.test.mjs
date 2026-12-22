// 资料页读文档：图片说明里带网址也不会拼坏标签、插进别的属性；看大图是能用返回关掉的弹窗。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CHROME, browser, web } from './browser.mjs';

test('资料文档：一处只替换一次；粗体里的链接照样认；大图用 dialog', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const md = '![看 https://a.example/x" onerror="window.hacked=1](p.png)\n\n**[名字](https://b.example/)** 和 https://c.example/d 与 `https://e.example`\n';
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname, send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/edit/materials/data') return send('application/json', JSON.stringify({ id: 'p:x', links: [{ name: '笔记', where: 'n.md', path: 'n.md', kind: 'doc' }], docs: [], images: [] }));
    if (p === '/edit/materials/doc') return send('text/plain', md);
    if (p.startsWith('/edit/')) { res.writeHead(404); return res.end(); }
    return send({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'text/plain', await readFile(path.join(web, path.basename(p))).catch(() => ''));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let ed;
  try {
    ed = await browser();
    await ed.open(`http://127.0.0.1:${server.address().port}/materials.html?id=p%3Ax&lang=zh`, 900, 700, `!!document.querySelector('.mat-link')`);
    await ed.run(`document.querySelector('.mat-link').click()`);
    for (let i = 0; i < 100 && !(await ed.run(`!!document.querySelector('#doc img')`)); i++) await new Promise(r => setTimeout(r, 30));
    const got = await ed.run(`({ attrs: document.querySelector('#doc img').getAttributeNames().sort(), alt: document.querySelector('#doc img').alt, links: [...document.querySelectorAll('#doc a')].map(a => a.getAttribute('href')), bold: document.querySelector('#doc b a')?.textContent, code: document.querySelector('#doc code').innerHTML, hacked: window.hacked || 0 })`);
    assert.deepEqual(got, { attrs: ['alt', 'class', 'data-path', 'loading', 'src'], alt: '看 https://a.example/x" onerror="window.hacked=1', links: ['https://b.example/', 'https://c.example/d'], bold: '名字', code: 'https://e.example', hacked: 0 });
    await ed.run(`document.querySelector('#doc img').click()`);
    assert.equal(await ed.run(`document.querySelector('dialog[open]')?.id`), 'zoom');
  } finally { await ed?.close(); server.closeAllConnections(); server.close(); }
});
