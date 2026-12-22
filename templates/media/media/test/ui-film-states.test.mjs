// 手机预览页（/edit/cut/film）的不顺当的时候：换版本后旧版本的回话晚到不算数；断网点导出能再点；导出没成写明原因、不露命令和路径；
// 预览接口出错说连不上；英文界面各状态不剩中文。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = !CHROME && '这台机器上没有 chrome-headless-shell';

// answers：路径 → (url, req) => 回什么；回 null 就断开
async function open(t, answers, query = '&lang=zh') {
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    const file = /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    req.resume();
    const make = answers[url.pathname], got = make ? await make(url, req) : { code: 404 };
    if (got === null) return req.socket.destroy();
    json(got.code ? {} : got, got.code || 200);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 160; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}${query}`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
  return { ed, until, text: s => ed.run(`document.querySelector('${s}').textContent`) };
}
const two = { variants: [{ id: '', label: '横屏' }, { id: 'tall', label: '竖屏' }] };
const ready = key => ({ key, status: 'complete', available: true, mp4: true, mp4Url: `/${key}.mp4`, segments: 1, duration: 6, width: 320, height: 240 });

test('换了版本：旧版本晚到的预览、导出状态都不算数', { skip }, async t => {
  let release;
  const held = new Promise(r => { release = r; });
  const slow = (url, b) => (url.searchParams.get('variant') ? b('tall') : held.then(() => b('wide')));
  const { ed, until, text } = await open(t, {
    '/edit/cut/api/variants': () => two,
    '/edit/cut/stream': url => slow(url, ready),
    '/edit/cut/export': url => slow(url, k => (k === 'tall' ? { status: 'idle' } : { status: 'done', name: '横.mp4', url: '/wide-final.mp4' })),
  });
  await until(`document.querySelectorAll('#vtabs button').length === 2`, '两个版本');
  await ed.run(`document.querySelector('#vtabs button:last-child').click()`);
  await until(`document.getElementById('v').src.endsWith('/tall.mp4') && !document.getElementById('export').hidden`, '竖屏的预览和导出');
  release();
  // 旧的两个回话都到了页面以后再看
  await until(`performance.getEntriesByType('resource').filter(e => /cut\\/(stream|export)/.test(e.name) && /variant=$/.test(e.name) && e.responseEnd > 0).length >= 2`, '旧回话到了');
  await ed.run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(await ed.run(`document.getElementById('v').src.endsWith('/tall.mp4')`), true);
  assert.equal(await text('#export'), '导出高清版');
});

test('导出：断网能再点；没成写明原因；预览接口出错说连不上，不当成正在生成', { skip }, async t => {
  let down = true, why = 'loudness', broken = false;
  const { ed, until, text } = await open(t, {
    '/edit/cut/stream': () => (broken ? { code: 500 } : { key: 'k', status: 'failed', message: '没出来' }),
    '/edit/cut/export': (_u, req) => (req.method === 'GET' ? { status: 'idle' } : down ? null : { status: 'failed', why }),
  });
  await until(`!document.getElementById('export').hidden`, '导出按钮');
  await ed.run(`document.getElementById('export').click()`);
  await until(`document.getElementById('export-why').textContent === '没连上电脑' && !document.getElementById('export').disabled`, '断网说一声、按钮能再点');
  down = false;
  for (const [code, say] of [['loudness', /还没做响度/], ['别的', /导出没成/]]) {
    why = code;
    await ed.run(`document.getElementById('export').click()`);
    await until(`${say}.test(document.getElementById('export-why').textContent)`, code);
  }
  assert.match(await text('#note'), /点这里再试一次/);
  broken = true;
  await ed.run(`document.getElementById('note').click()`);
  await until(`/连不上电脑/.test(document.getElementById('note').textContent)`, '接口 500');
});

test('英文界面：生成中、出好、失败、素材、上传、导出各状态不剩中文，用户起的名不翻', { skip }, async t => {
  let stream = { key: 'k', status: 'rendering', message: '正在出 37%', segments: 2 }, exp = { status: 'running', progress: 12 };
  const { ed, until } = await open(t, {
    '/edit/cut/api/variants': () => two,
    '/edit/cut/stream': () => stream, '/edit/cut/export': () => exp,
    '/edit/cut/assets': () => ({ media: [{ id: 'm', name: '预览', kind: 'video', duration: 75, used: true }, { id: 'n', name: '素材', kind: 'image', missing: true }] }),
    '/api/edit/upload': () => ({ code: 400 }),
  }, '&lang=en');
  const left = () => ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (/[\\u4e00-\\u9fff]/.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`);
  await until(`/Making the preview/.test(document.getElementById('note').textContent)`, '生成中');
  await until(`/Exporting/.test(document.getElementById('export').textContent)`, '导出中');
  assert.deepEqual(await left(), []);
  stream = ready('k'); exp = { status: 'done', name: 'x.mp4', url: '/x.mp4' };
  await until(`/6 s/.test(document.getElementById('note').textContent) && /Save to phone/.test(document.getElementById('export').textContent)`, '出好了');
  assert.deepEqual(await left(), []);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await until(`document.querySelectorAll('#a-list .a-row').length === 2`, '素材');
  await ed.run(`(() => { const d = new DataTransfer(); d.items.add(new File(['x'], '外拍.mp4')); const p = document.getElementById('pick'); p.files = d.files; p.dispatchEvent(new Event('change')); })()`);
  await until(`/Not uploaded/.test(document.getElementById('a-up').textContent)`, '没传上');
  assert.deepEqual(await left(), []);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#a-list .a-name')].map(n => n.textContent)`), ['预览', '素材']);
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true);
});
