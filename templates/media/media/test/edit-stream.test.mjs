// 手机「成片」：剪辑工程出 720p 串流（edit/edit-stream.mjs）、剪辑接口里的版本、串流、稿子（edit/edit-cut.mjs）。素材是 ffmpeg 现做的纯色，不用真素材。
import test from 'node:test';
import { scriptRev } from '../../../vibecut/src/script-file.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toOtioString } from '../../../vibecut/engine/core/otio.mjs';
import { previewSize } from '../../../vibecut/engine/tools/export.mjs';
import { probe } from '../../../vibecut/engine/tools/media.mjs';
import { edit, readDoc } from '../../../vibecut/engine/store.mjs';
import { readPast } from '../../../vibecut/engine/past.mjs';
import { createEditStream } from '../edit/edit-stream.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { cuts, captions } from './engine-solid.mjs';
import { makeItem } from '../../../vibecut/engine/core/model.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 一个项目目录：project/剪辑.otio，加一个双语版
async function project(make) {
  const dir = await mkdtemp(path.join(tmpdir(), 'edit-stream-')), proj = path.join(dir, 'project');
  await mkdir(proj, { recursive: true });
  const p = await make(dir);
  await writeFile(path.join(proj, '剪辑.otio'), toOtioString(p));
  await writeFile(path.join(proj, '剪辑.en.otio'), toOtioString(p));
  const versions = [{ id: '', label: '中文版', file: path.join(proj, '剪辑.otio') }, { id: 'en', label: '中英双语版', file: path.join(proj, '剪辑.en.otio') }];
  return { dir, p, versions };
}
async function until(get, ok, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = await get(); if (ok(v) || Date.now() > end) return v; await sleep(200); }
}

test('导出的手机预览：短边缩到 720、两秒一段的 HLS，段写在清单旁边', () => {
  const p = { width: 1080, height: 1920, fps: 30, media: {}, tracks: [] };
  assert.deepEqual(previewSize(p), { width: 720, height: 1280 });
  assert.deepEqual(previewSize({ width: 270, height: 360 }), { width: 270, height: 360 });
});

test('出串流：剪辑工程出成 HLS，出完记下；同一版直接用，改了工程换一版；取段只认自己的键和文件名', async () => {
  const { dir, p, versions } = await project(cuts);
  const streams = createEditStream();
  const server = http.createServer((req, res) => { const [, key, name] = req.url.split('/'); streams.serve(req, res, versions[0].file, key, name); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const get = async u => { const r = await fetch(`http://127.0.0.1:${server.address().port}${u}`); return { status: r.status, text: await r.text() }; };
  try {
    const first = await streams.status(versions[0].file);
    assert.ok(['queued', 'rendering'].includes(first.status));
    assert.match(first.key, /^[a-f0-9]{64}$/);
    // 边出边读清单（手机就是这么看的）：Windows 上正读着时 ffmpeg 换不上新清单，出完也要补上
    const list = path.join(versions[0].file, '..', '.cache', 'mobile-stream', first.key, 'index.m3u8');
    let watching = true;
    const watchers = Array.from({ length: 4 }, async () => { while (watching) { await readFile(list).catch(() => {}); await new Promise(r => setImmediate(r)); } });
    const done = await until(() => streams.status(versions[0].file), s => s.status !== 'queued' && s.status !== 'rendering');
    watching = false; await Promise.all(watchers);
    assert.equal(done.status, 'complete', done.message);
    assert.equal(done.key, first.key); assert.equal(done.duration, 3); assert.ok(done.segments >= 2, String(done.segments));
    assert.equal(done.mp4, true, '同步封装出 faststart MP4 给不支持原生 HLS 的手机端播');
    const m3u8 = await get(`/${done.key}/index.m3u8`);
    assert.equal(m3u8.status, 200); assert.match(m3u8.text, /#EXT-X-START:TIME-OFFSET=0/); assert.match(m3u8.text, /#EXT-X-ENDLIST/);
    const part = path.join(versions[0].file, '..', '.cache', 'mobile-stream', done.key, 'part-000000.ts');
    const v = (await probe(part)).streams.find(s => s.type === 'video');
    assert.deepEqual([v.codec, v.width, v.height], ['h264', p.width, p.height]);
    assert.equal((await get(`/${done.key}/part-000000.ts`)).status, 200);
    // preview.mp4 支持全量与 Range 206 请求
    const mp4Full = await fetch(`http://127.0.0.1:${server.address().port}/${done.key}/preview.mp4`);
    assert.equal(mp4Full.status, 200);
    assert.equal(mp4Full.headers.get('content-type'), 'video/mp4');
    assert.equal(mp4Full.headers.get('accept-ranges'), 'bytes');
    const mp4Bytes = Buffer.from(await mp4Full.arrayBuffer());
    assert.ok(mp4Bytes.length > 1000);
    const mp4Range = await fetch(`http://127.0.0.1:${server.address().port}/${done.key}/preview.mp4`, { headers: { Range: 'bytes=0-127' } });
    assert.equal(mp4Range.status, 206);
    assert.deepEqual(Buffer.from(await mp4Range.arrayBuffer()), mp4Bytes.subarray(0, 128));
    for (const bad of [`/${'0'.repeat(64)}/index.m3u8`, `/${done.key}/complete.json`, `/../index.m3u8`]) assert.equal((await get(bad)).status, 404, bad);
    // 双语版内容一样：同一个键，直接用
    assert.equal((await streams.status(versions[1].file)).status, 'complete');
    // 改了工程：换一个键重出
    const doc = JSON.parse(await readFile(versions[0].file, 'utf8'));
    doc.name = '改过';
    await writeFile(versions[0].file, JSON.stringify(doc));
    const again = await streams.status(versions[0].file);
    assert.notEqual(again.key, done.key);
  } finally { await streams.close(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('剪辑接口：版本照剪辑的几个工程，串流按版本出，稿子没有文案就拿字幕轨的字；没有工程的照旧说没有', async () => {
  // 字幕那条文字轨标成字幕轨
  const { dir, versions } = await project(async d => { const p = await captions(d); p.tracks.find(t => t.type === 'text').role = 'captions'; return p; });
  const asked = [];
  const streams = { status: async (file, o) => { asked.push([path.basename(file), o.retry]); return { key: 'a'.repeat(64), status: 'rendering', available: false }; }, serve: async () => {} };
  const has = id => (id === 'p1' ? versions : []);
  const cut = createEditCut({ vibecutFor: async () => null, versions: async id => has(id), dirFor: async id => (id === 'p1' ? { dir } : null), sendFile: () => {}, streams });
  const call = async u => { let got = null; let html = ''; const res = { writeHead() {}, setHeader() {}, end(x) { html = String(x ?? ''); } }; await cut.handle({ req: { method: 'GET', headers: {} }, res, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => ({}) }); return got || { html }; };
  try {
    const v = await call('/edit/cut/api/variants?id=p1');
    assert.deepEqual(v.variants, [{ id: '', label: '中文版' }, { id: 'en', label: '中英双语版' }]); assert.equal(v.source, 'vibecut');
    const s = await call('/edit/cut/stream?id=p1&variant=en&retry=1');
    assert.equal(s.url, `/edit/cut/stream/p1/${'a'.repeat(64)}/index.m3u8`);
    assert.deepEqual(asked, [['剪辑.en.otio', true]]);
    assert.equal((await call('/edit/cut/stream?id=p2')).status, 'none');
    // 稿子：没有 文案.txt 时拿字幕轨（role: captions）的字；有就用文案
    assert.equal((await call('/edit/cut/script?id=p1')).text, '大家好\n王小明');
    const otio = await readFile(versions[0].file, 'utf8');
    await writeFile(versions[0].file, otio.replace('大家好', '字'.repeat(200001)));
    const longScript = await call('/edit/cut/script?id=p1');
    assert.deepEqual([longScript.text.length, longScript.partial], [200000, true]);
    await writeFile(path.join(dir, 'project', '文案.txt'), '我写的稿子\n');
    assert.deepEqual(await call('/edit/cut/script?id=p1'), { code: 200, text: '我写的稿子\n', from: 'project/文案.txt', rev: scriptRev('我写的稿子\n') });
    // 成片网页：地址里的参数不进页面（换成脚本自己读），带上只许本站脚本的 CSP
    const headers = {};
    let html = '';
    await cut.handle({ req: { method: 'GET', headers: {} }, res: { writeHead(c, h) { Object.assign(headers, h); }, setHeader() {}, end(x) { html = String(x); } }, url: new URL(`http://x/edit/cut/film?id=${encodeURIComponent("'-alert(1)-'")}&variant=%3C/script%3E`), send: () => {}, body: async () => ({}) });
    assert.match(html, /<video[^>]*playsinline[\s\S]*\/edit\/cut\/web\/film\.js/); assert.doesNotMatch(html.replace(/<style>[\s\S]*?<\/style>/g, ''), /alert|<\/script><\/script>|variant/);
    assert.match(headers['Content-Security-Policy'], /script-src 'self'/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('两版差在哪的接口：版本树上的点跟现在比；认不得的点、没有工程的说没有。串流带着每个镜头从第几秒到第几秒', async () => {
  const { dir, versions } = await project(captions);
  const streams = createEditStream({ run: async () => {} });
  const cut = createEditCut({ vibecutFor: async () => null, versions: async id => (id === 'p1' ? versions : []), dirFor: async () => ({ dir }), sendFile: () => {}, streams, sendToChat: async () => true });
  const call = async (u, payload) => { let got = null; await cut.handle({ req: { method: payload ? 'POST' : 'GET', headers: {} }, res: {}, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => payload }); return got; };
  try {
    assert.equal((await call('/edit/cut/changes?id=p1&from=last&to=now')).changes, null, '没看过、也没执行过批注：没有上一版');
    const first = (await streams.status(versions[0].file)).rev; assert.match(first, /^[a-f0-9]{16}$/);
    await call('/edit/cut/cues', { id: 'p1', base: '', cues: [{ id: 'c1', time: 1, note: '改字' }] });
    assert.equal((await call('/edit/cut/cues/apply', { id: 'p1' })).code, 200);
    await edit(versions[0].file, p => { p.tracks.find(t => t.type === 'text').items[0].props.text = '各位好'; return p; });
    const old = (await call('/edit/cut/tree?id=p1')).nodes[0].id, got = (await call(`/edit/cut/changes?id=p1&from=node:${old}&to=now`)).changes;
    assert.deepEqual(got.map(c => c.text), ['字改成「各位好」']);
    assert.ok(got[0].to > got[0].from && got[0].to < 60, '时间是秒');
    // 上一版到这一版：执行过批注的，说了一条就标一处、写着说的话；这台手机看过执行前那一版的一样
    const last = seen => call(`/edit/cut/changes?id=p1&from=last&to=now&seen=${seen}`).then(r => r.changes);
    assert.deepEqual([(await last('')).map(c => c.notes), await last(first)], [[['改字']], await last('')]);
    // 看过这一版以后 Agent 又存了一次、画面没变（找脸、调响度这类）：蓝条还在，不会自己跟自己比成空的
    const second = (await streams.status(versions[0].file)).rev; assert.deepEqual((await last(second)).map(c => c.notes), [['改字']]);
    await edit(versions[0].file, p => { p.name = `${p.name}·`; return p; }); assert.notEqual((await streams.status(versions[0].file)).rev, second); assert.deepEqual((await last(second)).map(c => c.notes), [['改字']]);
    // 看过这一版以后又在对话里改了一处：只标新改的，不再带着批注那条
    await edit(versions[0].file, p => { p.tracks.find(t => t.type === 'text').items[1].props.text = '再改一句'; return p; });
    assert.deepEqual((await last(second)).map(c => [c.text, c.notes]), [['字改成「再改一句」', undefined]]);
    assert.equal(await last('0'.repeat(16)).then(l => l[0].notes[0]), '改字', '认不得的那一版：照最近一批批注');
    for (const from of ['node:none', 'batch', '']) assert.equal((await call(`/edit/cut/changes?id=p1&from=${from}&to=now`)).changes, null);
    assert.equal((await call(`/edit/cut/changes?id=p2&from=node:${old}&to=now`)).code, 404);
    const { shots, duration } = await streams.status(versions[0].file);
    assert.ok(Array.isArray(shots) && shots.every(([a, b], i) => b > a && b <= duration + 0.01 && (!i || a >= shots[i - 1][1])));
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});

test('批注带着对着哪个版本提的：发给 Agent 的话写明历史编号，工程后来改过的算好现在在第几秒；时间轴照那一版去比', async () => {
  const { dir, versions } = await project(captions), sent = [];
  const streams = createEditStream({ run: async () => {} }), cut = createEditCut({ vibecutFor: async () => null, versions: async () => versions, dirFor: async () => ({ dir }), sendFile: () => {}, streams, sendToChat: async x => { sent.push(x.text); return true; } });
  const call = async (u, payload) => { let got = null; await cut.handle({ req: { method: payload ? 'POST' : 'GET', headers: {} }, res: {}, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => payload }); return got; };
  const file = versions[0].file, rev = async () => (await streams.status(file)).rev, note = (...cues) => call('/edit/cut/cues', { id: 'p1', base: '', cues }), texts = p => p.tracks.find(t => t.type === 'text').items;
  try {
    const old = await rev(), first = texts((await readDoc(file)).project)[0], fps = (await readDoc(file)).project.fps, sec = (first.start + 3) / fps;
    // 对着现在这一版提的
    await note({ id: 'c1', time: sec, note: '改字', rev: old }); assert.equal((await call('/edit/cut/cues?id=p1')).cues[0].rev, old); await call('/edit/cut/cues/apply', { id: 'p1' });
    const id = /看的版本 ([\w-]+) 算，就是你动手前的样子/.exec(sent[0])[1]; assert.equal(await readPast(file, id), await readFile(file, 'utf8')); assert.ok(!/现在在/.test(sent[0])); assert.match(sent[0], /show project\/剪辑\.otio --at/);
    // 工程后来整个往后挪了两秒，手机上看的还是老的一版：写明版本和现在的位置
    await edit(file, p => { for (const t of p.tracks) for (const c of t.items) c.start += 2 * fps; return p; });
    await note({ id: 'c2', time: sec, note: '再改', rev: old }, { id: 'c3', time: 1, note: '没版本的' }); await call('/edit/cut/cues/apply', { id: 'p1' });
    const said = sent[1].split('\n').filter(l => /^\d\./.test(l)), two = said.find(l => l.includes('再改')), three = said.find(l => l.includes('没版本的')); assert.match(two, /（对着版本 [\w-]+）（现在在 \d\d:/); { const [, m, s] = /现在在 (\d+):([\d.]+)/.exec(two); assert.ok(Math.abs(Number(m) * 60 + Number(s) - sec - 2) < 0.11, two); } assert.ok(!three.includes('版本 ')); assert.match(sent[1], /没写版本的/);
    // 改了那条字：照提的时候看的那一版的时间，标在现在的位置
    await edit(file, p => { texts(p)[0].props.text = '各位好'; return p; });
    const marks = (await call('/edit/cut/changes?id=p1&from=last&to=now')).changes, hit = marks.find(c => c.notes.includes('再改')), now = texts((await readDoc(file)).project)[0];
    assert.ok(hit.from <= (now.start + now.duration) / fps && hit.to >= now.start / fps, JSON.stringify(marks));
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});

test('出串流：同一个工程又改了，上一版没出完的就不出了，只出最新的；工程正写到一半读不全时当还在排着，一直读不了算出错', async () => {
  const { dir, versions } = await project(cuts);
  const started = [];
  // 假的出片：记下出的是哪一版，等到被叫停
  const run = ({ dir: out, signal }) => { started.push(path.basename(out)); return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('停了')))); };
  const streams = createEditStream({ run });
  try {
    const a = await streams.status(versions[0].file);
    await until(() => streams.status(versions[0].file), s => s.status === 'rendering', 5000);
    const doc = JSON.parse(await readFile(versions[0].file, 'utf8'));
    doc.name = '第二版';
    await writeFile(versions[0].file, JSON.stringify(doc));
    const b = await streams.status(versions[0].file);
    assert.notEqual(b.key, a.key);
    await until(() => streams.status(versions[0].file), s => s.status === 'rendering', 5000);
    assert.deepEqual(started, [a.key, b.key], '旧的那版叫停以后接着出新的');
    await writeFile(versions[0].file, '{"OTIO_SCHEMA":');
    assert.equal((await streams.status(versions[0].file)).status, 'queued');
    // 放了一阵还读不了：算出错
    const long = new Date(Date.now() - 60000);
    await utimes(versions[0].file, long, long);
    assert.equal((await streams.status(versions[0].file)).status, 'failed');
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});

test('出串流：挡脸没做完出不来的，把原因带给手机；别的错不带', async () => {
  const { dir, versions } = await project(cuts), file = versions[0].file; let error = Object.assign(new Error('挡脸没做完，不能导出'), { cover: true });
  const streams = createEditStream({ run: async () => { throw error; } });
  try {
    const got = await until(() => streams.status(file), s => s.status === 'failed', 5000); assert.deepEqual([got.why, got.message], ['cover', '没出来']);
    error = new Error('/Users/x 坏了'); await streams.status(file, { retry: true }); assert.equal((await until(() => streams.status(file), s => s.status === 'failed' && !s.why, 5000)).message, '没出来');
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});

test('出串流：一台手机要整条、一台要底层（动画自己画），轮着来问也各出各的，不互相掐掉', async () => {
  const { dir, versions } = await project(async at => {
    const p = await cuts(at), media = p.tracks[0].items[0].media;
    p.media.g1 = { ...p.media[media], name: '动画', graphic: { id: 'x', params: {} } };
    p.tracks.unshift({ ...structuredClone(p.tracks[0]), id: 't9', role: '', items: [makeItem(p, { kind: 'video', media: 'g1', duration: 30, id: 'c99' })] });
    return p;
  });
  const started = [], free = new Map();
  const run = ({ dir: out, signal }) => new Promise((ok, no) => { const k = path.basename(out); started.push(k); free.set(k, async () => { await writeFile(path.join(out, 'index.m3u8'), '#EXTM3U\n#EXTINF:2,\n#EXT-X-ENDLIST\n'); ok(); }); signal.addEventListener('abort', () => no(new Error('停了'))); });
  const streams = createEditStream({ run }), file = versions[0].file, ask = whole => streams.status(file, { whole });
  try {
    const a = await ask(false), b = await ask(true); assert.notEqual(a.key, b.key);
    for (const [k, whole] of [[a.key, false], [b.key, true]]) {
      await until(async () => { await ask(!whole); return ask(whole); }, s => s.status === 'rendering' && free.has(k), 10000);
      await free.get(k)?.();
      assert.equal((await until(async () => { await ask(!whole); return ask(whole); }, s => s.status === 'complete', 10000)).status, 'complete');
    }
    assert.deepEqual(started, [a.key, b.key], '各出一次');
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});

test('Agent 还在剪：没出过的先不出，剪完才出一次；出好的、正在出的照给；点「重新生成」照出', async () => {
  const { dir, versions } = await project(cuts), started = [], file = versions[0].file;
  const run = ({ dir: out, signal }) => { started.push(path.basename(out)); return new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('停了')))); };
  const streams = createEditStream({ run });
  let on = true; const hold = async () => on;
  try {
    for (let i = 0; i < 2; i++) assert.equal((await streams.status(file, { hold })).status, 'working');
    assert.deepEqual(started, []);
    on = false;
    await until(() => streams.status(file, { hold }), s => s.status === 'rendering', 5000);
    on = true;
    assert.equal((await streams.status(file, { hold })).status, 'rendering', '正在出的不停');
    const doc = JSON.parse(await readFile(file, 'utf8')); doc.name = '又改了'; await writeFile(file, JSON.stringify(doc));
    assert.equal((await streams.status(file, { hold })).status, 'working', '又改了一版：先不出');
    assert.equal(started.length, 1);
    await until(() => streams.status(file, { hold, retry: true }), s => s.status === 'rendering', 5000);
    assert.equal(started.length, 2);
  } finally { await streams.close(); await rm(dir, { recursive: true, force: true }); }
});
