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
import { createEditStream } from '../edit/edit-stream.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { cuts, captions } from './engine-solid.mjs';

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
    assert.match(html, /<video[^>]*playsinline[\s\S]*\/edit\/cut\/web\/film\.js/); assert.doesNotMatch(html, /alert|<\/script><\/script>|variant/);
    assert.match(headers['Content-Security-Policy'], /script-src 'self'/);
  } finally { await rm(dir, { recursive: true, force: true }); }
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
