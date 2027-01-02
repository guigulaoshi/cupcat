// 电脑剪辑页的批注：在播放头那一帧添加，侧栏底下出对话框（跟对话页一样的输入框），画面冻住（时间轴、播放、快捷键都不动），直接在画面上圈，发送进列表和时间轴，再一起交给 Agent；
// 走真的批注接口（edit-cut.mjs），文件里存的、交给对话的话都对得上。没有这组接口的剪辑服务里整个不出现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { editor, sample } from './engine-page.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { edit, writeDoc } from '../../../vibecut/engine/store.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { CHROME } from './browser.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';
let ed, dir, file, answer, mine = [], sent = [], heard = 0;
const cuesFile = () => path.join(dir, 'project', 'cues.json'), saved = async () => JSON.parse(await readFile(cuesFile(), 'utf8')).cues;
const until = cond => ed.run(`new Promise((r, no) => { const end = Date.now() + 20000; const t = setInterval(() => { if (${cond}) { clearInterval(t); r(true); } else if (Date.now() > end) { clearInterval(t); no(new Error(${JSON.stringify(`等不到：${cond}`)} + ' ' + JSON.stringify([vibecut.notes?.on, document.querySelectorAll('.cue-row').length, document.querySelectorAll('.tl-cue').length, vibecut.notes?.state.cues.length]) + document.getElementById('cues').innerText + ' / ' + document.getElementById('toast').textContent)); } }, 20); })`);
const shot = async name => { if (process.env.SHOT) await writeFile(`${process.env.SHOT}-${name}.png`, Buffer.from((await ed.b.send('Page.captureScreenshot', {})).result.data, 'base64')); };
test.before(async () => {
  if (skip) return;
  dir = await mkdtemp(path.join(tmpdir(), 'vibecut-cues-')); file = path.join(dir, 'project', '剪辑.en.otio');
  await mkdir(path.dirname(file));
  const p = sample(); p.seq = 20; p.tracks[0].role = 'captions'; p.tracks[1].items[2].name = p.media.m1.name;   // 没改过名的片段
  await writeDoc(file, p, { rev: null });
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async id => (id === 'p:样片' ? { id, dir } : null), idForDir: d => (d === dir ? 'p:样片' : ''), versions: async () => [{ id: 'en', label: '英文版', file }],
    tools: { media: async () => [{ id: 'm1', name: '对比图.png', kind: 'image', title: { zh: '两台手机并排对比夜景', en: 'Two phones side by side' } }] }, sendToChat: async x => { sent.push(x.note || x.text); mine.push(x); return true; }, sendFile: async (req, res, f, type) => { res.writeHead(200, { 'Content-Type': type }); res.end(await readFile(f)); },
    voice: async ({ bytes }) => { heard = bytes.length; return { status: 200, body: { text: '放大特写' } }; } });
  ed = await editor();
  answer = (req, res, url) => (url.pathname.startsWith('/edit/cut/') ? cut.handle({ req, res, url, send: (c, b) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); }, body: async () => { let t = ''; for await (const d of req) t += d; return JSON.parse(t || '{}'); } }) : false);
  ed.answer(answer);
  await ed.openFile(file, p);
});
test.after(async () => { await ed?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

test('批注：冻住这一帧、圈画、选素材、说话，发送进列表和时间轴，执行交给 Agent', { skip }, async () => {
  await until(`!document.getElementById('cue-add').hidden && vibecut.notes.state.ready`);
  await ed.seek(45);
  await ed.clickOn('#cue-add');
  await until(`vibecut.notes.on && !document.getElementById('cues').hidden && !document.querySelector('.say').hidden`);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.cue-when span')].map(x => x.textContent)`), ['00:01.5', '字'], '写在哪一秒、那一秒的字幕');
  // 画面冻住：点时间轴、按播放键、快捷键、改工程都不动
  await ed.run('document.activeElement.blur()');
  await ed.click(await ed.lane('t8', 200)); await ed.click(await ed.rect('#play')); await ed.key('ArrowRight'); await ed.key('Space'); await ed.key('Mod+KeyB');
  const before = await ed.project();
  assert.deepEqual([await ed.playhead(), await ed.run('vibecut.rate'), await ed.run(`vibecut.act({ type: 'split', ids: [], at: 45 })`), await ed.project() === before], [45, 0, null, true]);
  assert.deepEqual(await ed.run(`[document.querySelector('.ink-hint').hidden, document.querySelector('.ink-hint').textContent, document.querySelector('.cue-bar').hidden]`), [false, '在画面上圈出要改的地方', true], '没画过的人先演示能圈');
  // 在画面上圈一笔
  const s = await ed.rect('#screen');
  await ed.drag({ x: s.x - 40, y: s.y - 40 }, { x: s.x + 40, y: s.y + 40 });
  assert.deepEqual(await ed.run(`[vibecut.notes.ink.marks.length, document.querySelector('.sendbtn').disabled]`), [1, true]);
  await ed.key('Escape');
  assert.equal(await ed.run('vibecut.notes.on'), true, '圈了东西按 Esc 不丢');
  await ed.run(`document.querySelector('.tbtn.add').click()`);
  await until(`!!document.querySelector('.menu .pk')`);
  await shot('desk-pick');
  assert.equal(await ed.run(`document.querySelector('.pk-name').textContent`), '两台手机并排对比夜景', '格子上写内容，不写文件名');
  await ed.run(`document.querySelector('.pk-tick').click(); document.querySelector('.pk-done').click()`);
  // 说话，录着直接发送
  await ed.run(`navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    window.MediaRecorder = class { constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; } static isTypeSupported() { return true; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob([new Uint8Array(500)]) }); this.onstop(); } };
    document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`);
  await shot('desk-write');
  assert.deepEqual(await ed.run(`(() => { document.querySelector('.sendbtn').click(); return [vibecut.notes.on, document.querySelectorAll('.cue-row').length, !!document.querySelector('.cue-wait .cb-loading'), document.querySelectorAll('.tl-cue').length]; })()`), [false, 1, true, 1], '点下去那一刻就在列表里');
  await until(`document.querySelectorAll('.cue-row').length === 1 && !document.querySelector('.cue-wait')`);
  const [cue] = await saved();
  assert.match(cue.rev, /^[a-f0-9]{16}$/, '记着对着哪个版本提的');
  assert.deepEqual([heard, cue.time, cue.variant, cue.note, cue.media.map(m => m.name).join(), cue.after, cue.marks.length, cue.shot], [500, 1.5, 'en', '放大特写', '对比图.png', '字', 1, `project/批注画面/${cue.id}.jpg`]);
  assert.deepEqual([...(await readFile(path.join(dir, cue.shot))).subarray(0, 2)], [0xff, 0xd8], '画面加圈画存成图');
  assert.equal(await ed.run(`document.querySelector('.cue-sub').textContent`), '两台手机并排对比夜景'); assert.equal(cue.media[0].title, '两台手机并排对比夜景');
  await shot('desk-list');
  // 走开再点时间：跳回去，圈的画出来；点开能改
  await ed.seek(200);
  assert.equal(await ed.run('vibecut.notes.ink.marks.length'), 0);
  await ed.clickOn('.cue-at');
  assert.deepEqual([await ed.playhead(), await ed.run('vibecut.notes.ink.marks.length')], [45, 1]);
  await ed.clickOn('.cue-open');
  assert.deepEqual(await ed.run(`[vibecut.notes.say.field.value, vibecut.notes.ink.marks.length]`), ['放大特写', 1]);
  await ed.run('vibecut.notes.stop()');
  // 执行：发给对话、列表和时间轴上的标记当场没了；那一刻的画面另留一份给消息指着
  await ed.run(`[...document.querySelectorAll('.cue-bar button')].find(b => b.textContent.startsWith('执行')).click()`);
  await until(`document.getElementById('toast').textContent === '已交给 Agent，改好了这里跟着变' && !document.querySelector('.cue-row') && !document.querySelector('.tl-cue')`);
  assert.deepEqual(await saved(), []);
  assert.match(sent[0], /project\/剪辑\.en\.otio（英文版）/); assert.match(sent[0], /圈出来的地方（占画面宽、高的百分比）：横 \d+–\d+、竖 \d+–\d+/);
  assert.deepEqual([mine[0].page, mine[0].text], ['剪辑', '[00:01.5] 放大特写 「对比图.png」'], '对话里露出来的只有用户写的');
  const kept = /当时的画面：(project\/批注画面\/已发\/[\w-]+\.jpg)/.exec(sent[0])[1];
  assert.deepEqual([...(await readFile(path.join(dir, kept))).subarray(0, 2)], [0xff, 0xd8]);
});

test('执行完改了哪几处：时间轴刻度上一条线标出来', { skip }, async () => {
  await edit(file, p => apply(p, { type: 'text', id: p.tracks[0].items[0].id, value: '换了字' }), { what: '改字幕' });
  await until(`document.querySelectorAll('.tl-chg').length === 1`);
  await until(`!vibecut.locked`);   // 刚才那条命令占的锁放开
});

test('点开一条能改能删；删掉时那一刻的画面一起删', { skip }, async () => {
  await ed.run(`vibecut.notes.start(); vibecut.notes.say.field.value = '换个字体'; vibecut.notes.say.field.dispatchEvent(new Event('input')); document.querySelector('.sendbtn').click()`);
  await until(`document.querySelectorAll('.cue-row').length === 1 && !document.querySelector('.cue-wait')`);
  assert.equal((await readdir(path.join(dir, 'project', '批注画面'))).filter(n => n.endsWith('.jpg')).length, 1, '没圈也带着画面');
  await ed.clickOn('.cue-open');
  await ed.run(`[...document.querySelectorAll('.cue-when button')].find(b => b.textContent === '删除').click()`);
  await until(`!vibecut.notes.on && !document.querySelector('.cue-row') && !document.querySelector('.tl-cue') && vibecut.notes.outbox.saved.length === 0`);
  assert.deepEqual([await saved(), (await readdir(path.join(dir, 'project', '批注画面'))).filter(n => n.endsWith('.jpg'))], [[], []]);
});

test('素材栏和片段上写后台起的内容名字，切英文跟着换；改过名的片段照改的写', { skip }, async () => {
  await until(`vibecut.notes.state.ready && [...document.querySelectorAll('.tl-name')].some(e => e.textContent === '两台手机并排对比夜景')`);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tl-clip.video .tl-name')].map(e => e.textContent).slice(0, 2)`), ['A', 'B']);
  const tiles = `[...document.querySelectorAll('[data-media="m1"] .tile-name')].map(e => e.textContent)`;
  await ed.run(`document.querySelector('#side-tabs [data-tab="media"]').click()`);
  assert.deepEqual(await ed.run(tiles), ['两台手机并排对比夜景']);
  await shot('desk-names');
  await ed.run(`window.postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
  await until(`${tiles}[0] === 'Two phones side by side'`);
  await ed.run(`window.postMessage({ catbox: 'lang', lang: 'zh' }, '*')`);
  await until(`${tiles}[0] === '两台手机并排对比夜景'`);
});

test('英文界面不剩中文、按钮不出框；没有批注接口的服务里不出现', { skip }, async () => {
  await ed.b.open((await ed.run('location.href')) + '&lang=en', 1440, 900, `document.body.dataset.ready === '1'`);
  await until(`vibecut.notes.state.ready`);
  await ed.run('vibecut.notes.start()');
  await until(`document.querySelector('.cue-when button:last-child').textContent === 'Cancel'`);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#cues, #transport, #side-tabs')].flatMap(r => [...r.querySelectorAll('*')]).filter(e => !e.closest('[translate="no"]')).flatMap(e => [...[...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data), e.getAttribute('placeholder') || '', e.getAttribute('aria-label') || '', e.title || '']).filter(t => /[\\u4e00-\\u9fff]/.test(t))`), []);
  assert.equal(await ed.run(`[...document.querySelectorAll('#cues button, #cue-add')].filter(b => b.offsetParent).every(b => b.getBoundingClientRect().right <= innerWidth && b.scrollWidth <= b.clientWidth + 1)`), true);
  await shot('desk-en');
  ed.answer(null);
  await ed.openFile(file);
  await ed.run('vibecut.notes.load()');
  assert.deepEqual(await ed.run(`[document.getElementById('cue-add').hidden, document.querySelector('[data-tab="cues"]').hidden]`), [true, true]);
});

test('批注没写完翻到别的页：空的收掉、画面解冻；写了字的留在批注页，不丢', { skip }, async () => {
  ed.answer(answer);
  await ed.openFile(file);
  await until(`vibecut.notes?.state.ready`);
  await ed.clickOn('#cue-add'); await until('vibecut.notes.on');
  await ed.clickOn('#side-tabs [data-tab="publish"]');
  await until(`!vibecut.notes.on && !document.body.classList.contains('noting') && !document.getElementById('publish').hidden`);
  await ed.clickOn('#cue-add'); await until('vibecut.notes.on');
  await ed.run(`(() => { const t = document.querySelector('.say textarea, .say [contenteditable]'); if ('value' in t) t.value = '这里慢一点'; else t.textContent = '这里慢一点'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await ed.clickOn('#side-tabs [data-tab="publish"]');
  assert.deepEqual(await ed.run(`[vibecut.notes.on, document.getElementById('cues').hidden, vibecut.notes.say.text]`), [true, false, '这里慢一点']);
  await ed.run('vibecut.notes.stop()');
});

test('桌面「发布」页能导出这一版：点了看得到进度、能取消，没成说原因，导好了收掉', { skip }, async () => {
  let job = { status: 'idle' }; const asked = [], was = answer;
  ed.answer(async (req, res, url) => {
    if (!url.pathname.startsWith('/edit/cut/export')) return was(req, res, url);
    if (req.method === 'POST') { req.resume(); asked.push(url.pathname); job = url.pathname.endsWith('cancel') ? { status: 'idle' } : { status: 'running', progress: 12 }; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(job)); return true;
  });
  const has = t => `[...document.querySelectorAll('.pub-final button, .pub-final span')].some(x => x.textContent === ${JSON.stringify(t)})`;
  const press = t => ed.run(`[...document.querySelectorAll('.pub-final button')].find(x => x.textContent === ${JSON.stringify(t)}).click()`);
  try {
    await ed.openFile(file);
    await until(`vibecut.notes?.state.ready`);
    await ed.clickOn('#side-tabs [data-tab="publish"]');
    await until(has('导出')); await press('导出');
    await until(has('导出中 12%')); await press('取消');
    await until(has('导出')); await press('导出'); await until(has('导出中 12%'));
    job = { status: 'failed', why: 'captions' }; await until(has('有几句字幕在声音里对不上，让 Agent 对一遍再导'));
    await press('导出'); await until(has('导出中 12%'));
    job = { status: 'done', url: '/x' }; await until(`!${has('导出')} && !${has('导出中 12%')}`);
    assert.deepEqual(asked, ['/edit/cut/export', '/edit/cut/export/cancel', '/edit/cut/export', '/edit/cut/export']);
  } finally { ed.answer(was); }
});

test('还没有视频：能导入素材（传进 sources/、登记进素材表）、把要说的话填进对话框；没传成的说出来', { skip }, async () => {
  const empty = path.join(dir, 'project', '空.otio'), p = sample(), got = []; let refuse = false;
  for (const t of p.tracks) t.items = [];
  p.seq = 20;
  await writeDoc(empty, p, { rev: null });
  ed.answer(async (req, res, url) => {
    const json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); return true; };
    if (url.pathname === '/edit/cut/cues') return json({ id: 'p:样片', variant: '', cues: [], rev: 0 });
    if (url.pathname === '/edit/cut/web/send-file.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(`window.sendFile = ({ name }) => ({ done: Promise.resolve(${refuse} ? { ok: false, why: 'offline' } : { ok: true, name }) });`); return true; }
    if (url.pathname === '/edit/cut/assets') { let t = ''; for await (const d of req) t += d; got.push(JSON.parse(t)); return json({ added: 1 }); }
    return false;
  });
  const choose = () => ed.run(`(() => { const i = document.querySelector('#no-video input[type=file]'), d = new DataTransfer(); d.items.add(new File(['x'], '甲.mp4')); i.files = d.files; i.dispatchEvent(new Event('change')); })()`);
  const go = async () => { await ed.b.open(`${await ed.run('location.origin')}/vibecut/?file=${encodeURIComponent(empty)}`, 900, 700, `!!document.querySelector('#no-video input[type=file]')`); await choose(); };
  try {
    await go(); await until(`document.querySelector('.nv-say').textContent === '已导入 1 个素材，接着在对话里说想怎么剪'`);
    assert.deepEqual(got, [{ id: 'p:样片', names: ['甲.mp4'] }]);
    refuse = true; await go(); await until(`document.querySelector('.nv-say').textContent === '1 个文件没导入，再试一次'`);
    assert.equal(got.length, 1);
  } finally { ed.answer(null); }
});
