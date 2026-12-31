// 手机预览页「导入素材」在 CatBox 安卓 App 里：交给 App 的原生后台上传（假的桥），进度照画、传完加进素材表；页面重开时认回 App 里传完的
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';
import { until as waitFor } from './until.mjs';
import { pageFile } from './film-page.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { signOf, wholeOf } from '../edit/same.mjs';

const skip = !CHROME && '这台机器上没有 chrome-headless-shell';

// 假的 App 桥：记下每次调用；start 之后由测试用 window.__emit 发进度和结果
const BRIDGE = `(() => {
  const calls = window.__calls = [], tasks = window.__tasks = new Map();
  window.__listed = [];
  window.catboxNativeHas = m => m.startsWith('upload.');
  window.catboxNative = async (m, a = {}) => {
    calls.push([m, a]);
    if (m === 'upload.picked') return { items: window.__picked || [] };
    if (m === 'upload.start') return { tasks: a.items.map((it, i) => { const t = { id: 't' + (tasks.size + 1), tag: it.tag, data: it.data, name: 'x', size: 1000, loaded: 0, state: 'queued', url: it.url }; tasks.set(t.id, t); return t; }) };
    if (m === 'upload.list') return { tasks: [...window.__listed, ...tasks.values()].filter(t => t.tag === a.tag) };
    if (m === 'upload.remove' || m === 'upload.cancel') return { task: { id: a.id } };
    throw new Error('not found');
  };
  window.__emit = (id, patch) => { const t = Object.assign(window.__tasks.get(id) || { id }, patch); window.__tasks.set(id, t); dispatchEvent(new CustomEvent('catbox-upload', { detail: t })); };
})();`;

async function open(t, listed = [], same = async () => null, uploaded = null) {
  const added = [];
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (await pageFile(res, url)) return;
    if (url.pathname === '/edit/cut/assets' && req.method === 'POST') { let b = ''; for await (const d of req) b += d; added.push(...JSON.parse(b).names); return json({ added: 1 }); }
    if (url.pathname === '/edit/cut/assets/same') { let b = ''; for await (const d of req) b += d; const r = await same(JSON.parse(b)); return json(r?.check ? { same: null, check: true } : { same: r }); }
    if (url.pathname === '/edit/cut/assets') return json({ media: [] });
    if (url.pathname === '/api/edit/upload' && uploaded) { let n = 0; for await (const d of req) n += d.length; uploaded.push([url.searchParams.get('name'), n]); return json({ name: url.searchParams.get('name') }); }
    if (url.pathname === '/api/edit/upload') { req.resume(); return json({ error: '不该走网页上传' }, 500); }
    req.resume(); json({}, 404);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); });
  await ed.send('Page.addScriptToEvaluateOnNewDocument', { source: `${BRIDGE}; window.__listed = ${JSON.stringify(listed)};` });
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run(`document.getElementById('a-up').innerText`)}`);
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}&lang=zh`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
  return { ed, until, added };
}

test('App 里导入：交给原生后台上传（带清理地址和分组），进度照画；传完加进素材表、收掉任务；照片选择器给的数字名换成好认的', { skip }, async t => {
  const { ed, until, added } = await open(t);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await ed.run(`(() => { const f = new File([new Uint8Array(1000)], '1000000026.mp4', { type: 'video/mp4', lastModified: Date.UTC(2026, 0, 2, 3, 4, 5) }); window.__picked = [{ ref: 'r1', name: f.name, size: f.size, mime: f.type }]; const d = new DataTransfer(); d.items.add(f); const p = document.getElementById('pick'); p.files = d.files; p.dispatchEvent(new Event('change')); })()`);
  await until(`window.__calls.some(c => c[0] === 'upload.start')`, '交给 App');
  const start = await ed.run(`window.__calls.find(c => c[0] === 'upload.start')[1].items[0]`);
  assert.equal(start.ref, 'r1');
  assert.equal(start.tag, 'film:p:样片');
  assert.match(start.url, /\/api\/edit\/upload\?id=p%3A%E6%A0%B7%E7%89%87&name=%E6%89%8B%E6%9C%BA%E8%A7%86%E9%A2%91-2026010[12]-\d{6}\.mp4&up=\{nonce\}$/);
  assert.match(start.abort.url, /\/api\/edit\/upload\?drop=\{nonce\}$/);
  assert.equal(start.headers['X-Cupcat'], '1');
  assert.match(await ed.run(`document.querySelector('#a-up .a-name').textContent`), /^手机视频-2026010[12]-\d{6}\.mp4$/);
  await ed.run(`window.__emit('t1', { state: 'uploading', loaded: 500 })`);
  await until(`/正在上传 50%/.test(document.getElementById('a-up').innerText)`, '进度');
  await ed.run(`window.__emit('t1', { state: 'done', loaded: 1000, status: 200, response: JSON.stringify({ name: '手机视频.mp4' }) })`);
  await until(`document.querySelectorAll('#a-up .a-row').length === 0`, '传完收起');
  assert.deepEqual(added, ['手机视频.mp4']);
  assert.ok(await ed.run(`window.__calls.some(c => c[0] === 'upload.remove' && c[1].id === 't1')`), '传完收掉 App 里的任务');
});

test('导入重复的：电脑上有一样的不交给 App 传，说一声；同一批里选了两份一样的只传一份', { skip }, async t => {
  const { ed, until, added } = await open(t, [], async q => (q.size === 5 ? { name: '外拍.mp4', at: 'sources/外拍.mp4' } : q.size === 6 ? { name: '深.mp4', at: 'sources/手机/深.mp4' } : null));
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  const pick = list => ed.run(`(() => { const fs = ${JSON.stringify(list)}.map(([n, s, c]) => new File([new Uint8Array(s).fill(c)], n, { type: 'video/mp4' })); window.__picked = fs.map((f, i) => ({ ref: 'r' + i + f.name, name: f.name, size: f.size, mime: f.type })); const d = new DataTransfer(); for (const f of fs) d.items.add(f); const i = document.getElementById('pick'); i.files = d.files; i.dispatchEvent(new Event('change')); })()`);
  const starts = () => ed.run(`window.__calls.filter(c => c[0] === 'upload.start').length`), toast = `document.getElementById('cue-toast').textContent`;
  await pick([['a.mp4', 5, 1], ['b.mp4', 6, 1]]); await until(`${toast} === '2 个素材已经有了，没重复导入'`, '说一声'); assert.equal(await starts(), 0); assert.deepEqual(added, ['外拍.mp4'], '别处登记过的不用再加');
  assert.equal(await ed.run(`document.querySelectorAll('#a-up .a-row').length`), 0);
  await pick([['c.mp4', 9, 1], ['d.mp4', 9, 1], ['e.mp4', 9, 2]]); await until(`window.__calls.filter(c => c[0] === 'upload.start').length === 2`, '一样的只交一份');
  for (const id of ['t1', 't2']) await ed.run(`window.__emit('${id}', { state: 'done', loaded: 9, status: 200, response: JSON.stringify({ name: '${id}.mp4' }) })`);
  await until(`document.querySelectorAll('#a-up .a-row').length === 0`, '都完了'); assert.equal(await starts(), 2); assert.equal(await ed.run(toast), '1 个素材已经有了，没重复导入');
});

test('页面重开：App 里这条视频传完的直接加进素材表，没传成的列出来写明原因；别的视频的不碰', { skip }, async t => {
  const listed = [
    { id: 'a', tag: 'film:p:样片', data: JSON.stringify({ id: 'p:样片', name: '外拍.mp4' }), name: 'x', size: 10, loaded: 10, state: 'done', status: 200, response: JSON.stringify({ name: '外拍.mp4' }) },
    { id: 'b', tag: 'film:p:样片', data: JSON.stringify({ id: 'p:样片', name: '坏的.mp4' }), name: 'x', size: 10, loaded: 0, state: 'failed', error: 'file' },
    { id: 'c', tag: 'film:p:别的', data: '{}', name: 'x', size: 10, loaded: 10, state: 'done', response: '{"name":"别的.mp4"}' },
  ];
  const { ed, until, added } = await open(t, listed);
  await until(`window.__calls.filter(c => c[0] === 'upload.remove').length >= 2`, '认回并收掉');
  await waitFor(async () => added.length);
  assert.deepEqual(added, ['外拍.mp4']);
  await until(`/坏的\\.mp4/.test(document.getElementById('a-up').innerText) && /没传上/.test(document.getElementById('a-up').innerText)`, '没传成的留一行');
  assert.deepEqual((await ed.run(`window.__calls.filter(c => c[0] === 'upload.remove').map(c => c[1].id)`)).sort(), ['a', 'b']);
});

test('小文件在页面挂上监听前就传完了（事件没收到）：对一遍清单，照样收尾', { skip }, async t => {
  const { ed, until, added } = await open(t);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await ed.run(`(() => { const call = window.catboxNative; window.catboxNative = async (m, a) => { const r = await call(m, a); if (m === 'upload.start') { const t = r.tasks[0]; window.__tasks.set(t.id, { ...t, state: 'done', loaded: 1000, status: 200, response: JSON.stringify({ name: '短.mp4' }) }); } return r; };
    const f = new File([new Uint8Array(1000)], '短.mp4', { type: 'video/mp4' }); window.__picked = [{ ref: 'r1', name: f.name, size: f.size, mime: f.type }]; const d = new DataTransfer(); d.items.add(f); const p = document.getElementById('pick'); p.files = d.files; p.dispatchEvent(new Event('change')); })()`);
  await until(`document.querySelectorAll('#a-up .a-row').length === 0`, '传完收起');
  assert.deepEqual(added, ['短.mp4']);
});

test('App 里一次选几个：马上全交给 App（页面关了一个不丢）；切回前台不把自己交出去的再列一遍', { skip }, async t => {
  const { ed, until, added } = await open(t);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await ed.run(`(() => { const d = new DataTransfer(), list = []; for (const n of ['甲.mp4', '乙.mp4', '丙.mp4']) { const f = new File([new Uint8Array(1000).fill(list.length)], n, { type: 'video/mp4' }); d.items.add(f); list.push({ ref: n, name: n, size: f.size, mime: f.type }); } window.__picked = list; const p = document.getElementById('pick'); p.files = d.files; p.dispatchEvent(new Event('change')); })()`);
  await until(`window.__calls.filter(c => c[0] === 'upload.start').length === 3`, '三个都交给 App');
  assert.equal(await ed.run(`[...document.querySelectorAll('#a-up .a-row')].filter(r => /等着上传/.test(r.innerText)).length`), 3, '还没轮到的写等着上传');
  const lists = await ed.run(`window.__calls.filter(c => c[0] === 'upload.list' && c[1].tag).length`);
  await ed.run(`document.dispatchEvent(new Event('visibilitychange'))`);
  await until(`window.__calls.filter(c => c[0] === 'upload.list' && c[1].tag).length > ${lists}`, '回到前台对一遍');
  await ed.run(`new Promise(r => requestAnimationFrame(() => r(1)))`);
  assert.equal(await ed.run(`document.querySelectorAll('#a-up .a-row').length`), 3, '没有重复的行');
  for (const n of [1, 2, 3]) await ed.run(`window.__emit('t${n}', { state: 'done', loaded: 1000, status: 200, response: JSON.stringify({ name: '${n}.mp4' }) })`);
  await until(`document.querySelectorAll('#a-up .a-row').length === 0`, '都收起');
  assert.deepEqual(added.sort(), ['1.mp4', '2.mp4', '3.mp4']);
});

test('认回来还没轮到接着看的任务点「取消」：告诉 App 停掉，不会过后又冒出来传进素材', { skip }, async t => {
  const task = (id, name) => ({ id, tag: 'film:p:样片', data: JSON.stringify({ id: 'p:样片', name }), name: 'x', size: 1000, loaded: 10, state: 'uploading' });
  const { ed, until } = await open(t, [task('a', '甲.mp4'), task('b', '乙.mp4')]);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await until(`document.querySelectorAll('#a-up .a-row').length === 2`, '认回两个');
  await ed.run(`[...document.querySelectorAll('#a-up .a-row')].find(r => r.textContent.includes('乙.mp4')).querySelectorAll('.a-act')[1].click()`);
  await until(`window.__calls.some(c => c[0] === 'upload.cancel' && c[1].id === 'b')`, '叫 App 停掉');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#a-up .a-name')].map(n => n.textContent)`), ['甲.mp4']);
});

test('大文件去重：头中尾一样只算像，再把整个算一遍，对上才不传；中间不同的照传；同一批里两个这样的各传各的，真一样的只传一份', { skip }, async t => {
  const asked = [], uploaded = []; let there = '';
  const { ed } = await open(t, [], async q => { asked.push(q); return !there ? null : !q.whole ? { check: true } : q.whole === there ? { name: '已有.mp4', at: 'sources/已有.mp4' } : null; }, uploaded);
  // 9 MB 多一点（跨两段）：b 只有摘要没抽到的地方差一个字节
  const bytes = Buffer.alloc((9 << 20) + 5, 7), dir = await mkdtemp(path.join(tmpdir(), 'whole-')), f = path.join(dir, 'a.bin'); t.after(() => rm(dir, { recursive: true, force: true })); await writeFile(f, bytes);
  await ed.run(`window.mk = (name, odd) => { const b = new Uint8Array(${bytes.length}).fill(7); if (odd) b[${2 << 20}] = 8; return new File([b], name); }; window.go = (...fs) => Promise.all(fs.map(file => sendFile({ id: 'p:样片', file, name: file.name }).done)).then(r => r.map(x => [x.ok, x.name, !!x.same]))`);
  there = await wholeOf(f);
  assert.deepEqual(await ed.run(`go(mk('一样.mp4'))`), [[true, '已有.mp4', true]]); assert.deepEqual([asked.map(q => !!q.whole), asked[0].sign, uploaded], [[false, true], await signOf(f), []]);
  assert.deepEqual(await ed.run(`go(mk('不同.mp4', true))`), [[true, '不同.mp4', false]]); assert.deepEqual(uploaded, [['不同.mp4', bytes.length]]);
  there = ''; uploaded.length = 0;
  // 先选的那份压到另两份的摘要都算完才读，也还是它算第一份
  await ed.run(`(() => { const read = Blob.prototype.arrayBuffer, sum = crypto.subtle.digest.bind(crypto.subtle); let n = 0, done = 0, free; const rest = new Promise(r => { free = r; });
    Blob.prototype.arrayBuffer = async function () { if (!n++) await rest; return read.call(this); };
    crypto.subtle.digest = async (...a) => { const got = await sum(...a); if (++done === 2) free(); return got; }; })()`);
  assert.deepEqual(await ed.run(`go(mk('甲.mp4'), mk('乙.mp4', true), mk('丙.mp4'))`), [[true, '甲.mp4', false], [true, '乙.mp4', false], [true, '甲.mp4', true]]);
  assert.deepEqual(uploaded.map(x => x[0]).sort(), ['甲.mp4', '乙.mp4'].sort());
});
