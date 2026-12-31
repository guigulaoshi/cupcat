// 剪辑页右栏的时间轴：FableCut 工程单向导入（片段数、时长、次序、轨道、字幕、位置）、打开项目时没有工程就建（转剪辑后台的、或空的，已有的不覆盖）、
// 只放行 videos/ 下各层视频对话的 project/剪辑.otio 和它们引用的素材；对话在忙不锁。
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromFableCut } from '../../../vibecut/engine/core/fablecut.mjs';
import { check, roundTrip } from '../../../vibecut/engine/core/invariants.mjs';
import { makeItem } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { createEditEngine, DOC_NAME } from '../edit/edit-engine.mjs';

const fable = () => ({
  name: '样例', width: 1080, height: 1440, fps: 30, revision: 3,
  media: [
    { id: 'ma', name: 'a.mp4', kind: 'video', duration: 10, width: 1080, height: 1920, audioChannels: 2 },
    { id: 'mb', name: 'b.mp4', kind: 'video', duration: 8, width: 1080, height: 1920, audioChannels: 0 },
    { id: 'mi', name: '图.png', kind: 'image', width: 540, height: 720 },
    { id: 'mm', name: '乐.wav', kind: 'audio', duration: 30 },
  ],
  clips: [
    { id: 'c1', kind: 'video', mediaId: 'ma', track: 'V1', start: 0, in: 1, duration: 3.1666667, props: { fit: 'cover', volume: 0.5 } },
    { id: 'c2', kind: 'video', mediaId: 'mb', track: 'V1', start: 3.1666667, in: 0, duration: 2.5, props: { fit: 'cover', speed: 2 } },
    { id: 'c3', kind: 'image', mediaId: 'mi', track: 'V3', start: 1, in: 0, duration: 2, props: { fit: 'none', x: 100, y: -50, scale: 1 } },
    ...[0, 1, 2].map(i => ({ id: `s0${i}`, kind: 'text', mediaId: null, track: 'V2', start: i * 2, in: 0, duration: 1.5, props: { text: `第${i}句`, fontSize: 64, y: 432, bold: true, strokeWidth: 5, strokeColor: '#000000', color: '#ffffff' } })),
    { id: 't1', kind: 'text', mediaId: null, track: 'V4', start: 0, in: 0, duration: 2, props: { text: '标题', fontSize: 96, y: -500 } },
    { id: 'a1', kind: 'audio', mediaId: 'mm', track: 'A1', start: 0, in: 2, duration: 5.6666667, props: { volume: 0.8 }, keyframes: { volume: [{ t: 0, v: 0 }] } },
  ],
});

test('FableCut 工程导入：片段数、时长、次序对得上；V1 是主轨、首尾相接不出缝；文字轨分字幕和文字；fit 折成缩放；没有的东西放 props.fablecut 不丢', () => {
  const p = fromFableCut(fable(), { fileOf: id => `/素材/${id}` });
  assert.deepEqual(check(p), []);
  assert.deepEqual(roundTrip(p), []);
  assert.ok(p.tracks.every(t => !Object.keys(t.extra).length));
  const kinds = p.tracks.map(t => `${t.role || t.type}:${t.items.length}`);
  assert.deepEqual(kinds, ['text:1', 'captions:3', 'video:1', 'main:2', 'audio:1']);
  assert.equal(p.settings.magnet, true);
  const [a, b] = p.tracks.find(t => t.role === 'main').items;
  assert.deepEqual([a.start, a.duration, a.in, a.media, a.props.volume], [0, 95, 30, 'ma', 0.5]);
  assert.deepEqual([b.start, b.duration, b.speed, b.media], [95, 75, 2, 'mb']);
  // 1080×1920 放进 1080×1440：contain 是 0.75，cover 要放大到 1 → scale 1/0.75
  assert.ok(Math.abs(a.props.transform.scale - 4 / 3) < 1e-4);
  const pic = p.tracks.find(t => t.type === 'video' && !t.role).items[0];
  // none：原尺寸 540×720，contain 会放大两倍，所以 scale 0.5
  assert.deepEqual([pic.start, pic.duration, pic.props.transform], [30, 60, { x: 100, y: -50, scale: 0.5 }]);
  const subs = p.tracks.find(t => t.role === 'captions').items;
  assert.deepEqual(subs.map(c => [c.start, c.props.text]), [[0, '第0句'], [60, '第1句'], [120, '第2句']]);
  assert.equal(subs[0].props.style.weight, 700);
  assert.ok(Math.abs(subs[0].props.style.size - 64 / 1440) < 1e-4);
  const song = p.tracks.find(t => t.type === 'audio').items[0];
  assert.deepEqual([song.in, song.duration, song.props.volume], [60, 170, 0.8]);
  assert.deepEqual(song.props.fablecut.keyframes, { volume: [{ t: 0, v: 0 }] });
  assert.equal(p.media.ma.url, 'file:///%E7%B4%A0%E6%9D%90/ma');
  assert.equal(p.media.mi.duration, 0);
  assert.equal(p.media.mb.audio, false);
});

test('FableCut 主轨中间空着：磁吸关上；找不到文件的素材和用到它的片段不转', () => {
  const doc = fable();
  doc.clips[1].start = 4;
  const p = fromFableCut(doc, { fileOf: id => (id === 'mi' ? null : `/素材/${id}`) });
  assert.equal(p.settings.magnet, false);
  assert.deepEqual(check(p), []);
  assert.equal(p.tracks.some(t => t.type === 'video' && !t.role), false);
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-cupcat-'));
  await mkdir(path.join(root, 'videos', '项目甲', 'sources'), { recursive: true });
  await mkdir(path.join(root, 'videos', '项目乙'), { recursive: true });
  await mkdir(path.join(root, 'videos', '项目丙'), { recursive: true });
  await mkdir(path.join(root, '.local', 'ai-cut'), { recursive: true });
  const media = id => path.join(root, 'videos', '项目甲', 'sources', `${id}.bin`);
  for (const id of ['ma', 'mb', 'mi', 'mm']) await writeFile(media(id), id);
  await writeFile(path.join(root, '别处.txt'), '不给看');
  const db = new DatabaseSync(path.join(root, '.local', 'ai-cut', 'workspace.sqlite'));
  db.exec('create table projects(id text primary key, name text, latest integer, settings text); create table revisions(project text, number integer, document text); create table assets(id text primary key, project text, file text, info text)');
  db.prepare('insert into projects values (?, ?, ?, ?)').run('u1', '项目甲', 3, '{}');
  db.prepare('insert into revisions values (?, ?, ?)').run('u1', 3, JSON.stringify(fable()));
  for (const id of ['ma', 'mb', 'mi', 'mm']) db.prepare('insert into assets values (?, ?, ?, ?)').run(id, 'u1', media(id), '{}');
  // 项目丙在剪辑后台记了两个版本：中文版第 1 版（没有标题字）、双语版第 2 版
  db.prepare('insert into projects values (?, ?, ?, ?)').run('u2', '项目丙', 2, JSON.stringify({ reviewVariants: { default: 'zh', variants: [{ id: 'zh', label: '中文版', revision: 1 }, { id: 'en', label: '中英双语版', revision: 2 }] } }));
  // 素材编号全库唯一：这个工程的素材编号后面带 2
  const own = d => { for (const m of d.media) m.id += '2'; for (const c of d.clips) if (c.mediaId) c.mediaId += '2'; return d; };
  const zh = own(fable()); zh.clips = zh.clips.filter(c => c.id !== 't1');
  db.prepare('insert into revisions values (?, ?, ?)').run('u2', 1, JSON.stringify(zh));
  db.prepare('insert into revisions values (?, ?, ?)').run('u2', 2, JSON.stringify(own(fable())));
  for (const id of ['ma', 'mb', 'mi', 'mm']) db.prepare('insert into assets values (?, ?, ?, ?)').run(`${id}2`, 'u2', media(id), '{}');
  db.close();
  const bee = createEditEngine({ mainRoot: root, dirFor: async id => (id.startsWith('p:') ? { dir: path.join(root, 'videos', id.slice(2)) } : null) });
  return { root, bee, media };
}

test('剪辑页打开项目：没有工程就从剪辑后台的同名工程转（原库不动），没有同名的建空的；已经有的不覆盖', async () => {
  const { root, bee } = await setup();
  const a = await bee.open('p:项目甲');
  assert.equal(a.file, path.join(await import('node:fs/promises').then(f => f.realpath(root)), 'videos', '项目甲', 'project', DOC_NAME));
  assert.equal(a.url, `/vibecut/?file=${encodeURIComponent(a.file)}`);
  const p = fromOtio(JSON.parse(await readFile(a.file, 'utf8')));
  assert.equal(p.tracks.reduce((n, t) => n + t.items.length, 0), 8);
  assert.equal(p.name, '项目甲');
  const b = await bee.open('p:项目乙');
  const q = fromOtio(JSON.parse(await readFile(b.file, 'utf8')));
  assert.deepEqual([q.name, q.tracks.length, q.tracks[0].items.length], ['项目乙', 1, 0]);
  // 已有的不覆盖
  const before = await readFile(a.file, 'utf8');
  await bee.open('p:项目甲');
  assert.equal(await readFile(a.file, 'utf8'), before);
  assert.equal(await bee.open('v:0123456789ab'), null);
  assert.deepEqual(a.versions.map(v => v.label), ['剪辑']);
});

test('新建的空工程画幅照设置：默认跟第一段画面走、只跟这一次；选了固定的就用那个，不再变', async () => {
  const { root } = await setup(), dirFor = async id => ({ dir: path.join(root, 'videos', id.slice(2)) }), read = async f => fromOtio(JSON.parse(await readFile(f, 'utf8')));
  const lay = (p, width, height) => { const r = apply(p, { type: 'addMedia', media: { name: 'a', url: pathToFileURL(path.join(root, 'a.mp4')).href, duration: 30, video: true, audio: false, width, height } }); return apply(r.project, { type: 'add', item: makeItem(r.project, { kind: 'video', media: r.result, duration: 30 }), track: 't1', at: 0 }).project; };
  const made = async (name, canvas) => { await mkdir(path.join(root, 'videos', name)); return read((await createEditEngine({ mainRoot: root, dirFor, ...(canvas && { canvas }) }).open(`p:${name}`)).file); };
  const auto = await made('默认的'), one = lay(auto, 1920, 1080); assert.deepEqual([one.width, one.height], [1920, 1080], '存进文件再读出来也还跟');
  const two = lay(one, 1080, 1920); assert.deepEqual([two.width, two.height], [1920, 1080], '第二段不再改');
  const tall = await made('竖的', async () => '3:4'), kept = lay(tall, 1920, 1080); assert.deepEqual([tall.width, tall.height, kept.width, kept.height], [1080, 1440, 1080, 1440]);
  const wide = await made('横的', async () => '16:9'); assert.deepEqual([wide.width, wide.height], [1920, 1080]);
  for (const [i, bad] of [async () => '没有的', async () => { throw new Error('读不出'); }].entries()) assert.equal((await made(`坏的${i}`, bad)).settings.autoSize, true);
});

test('剪辑后台记了几个版本（中文版、双语版）就转成几个工程文件，默认那版是 剪辑.otio，每版一个标签', async () => {
  const { bee } = await setup();
  const c = await bee.open('p:项目丙');
  assert.deepEqual(c.versions.map(v => [v.label, path.basename(v.file)]), [['中文版', DOC_NAME], ['中英双语版', '剪辑.en.otio']]);
  const count = async f => fromOtio(JSON.parse(await readFile(f, 'utf8'))).tracks.filter(t => t.type === 'text').map(t => `${t.role || '文字'}:${t.items.length}`);
  assert.deepEqual(await count(c.versions[0].file), ['captions:3']);
  assert.deepEqual(await count(c.versions[1].file), ['文字:1', 'captions:3']);
  // 第二个版本也能读写
  const server = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://127.0.0.1'); if (!(await bee.handle({ req, res, url, send: () => {} }))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { assert.equal((await fetch(`http://127.0.0.1:${server.address().port}${c.versions[1].url.replace('/vibecut/?file=', '/vibecut/doc?path=')}`)).status, 200); } finally { server.close(); }
});

test('剪辑页的工程接口：只认各项目的 project/剪辑.otio 和它引用的素材', async () => {
  const { root, bee, media } = await setup();
  const { file } = await bee.open('p:项目甲');
  const real = await import('node:fs/promises').then(f => f.realpath(root));
  // 一个合法的工程放在项目外面，项目丁的 project/ 里用软链指过去：地址看着对，也不给
  const outside = path.join(real, '外面.otio'), linked = path.join('videos', '项目丁', 'project', DOC_NAME);
  await copyFile(file, outside);
  await mkdir(path.join(real, 'videos', '项目丁', 'project'), { recursive: true });
  await symlink(outside, path.join(real, linked));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, v) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (!(await bee.handle({ req, res, url, send }))) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const code = u => fetch(base + u).then(r => r.status);
  try {
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(file)}`), 200);
    assert.equal(await code(`/api/edit/engine?id=${encodeURIComponent('p:项目乙')}`), 200);
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(path.join(real, linked))}`), 404, 'project/ 里的软链不认');
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(outside)}`), 404, '项目外的工程不认');
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(`${real}/videos/项目甲/project/../project/${DOC_NAME}`)}`), 404);
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(path.join(real, '别处.txt'))}`), 404);
    const realMedia = await import('node:fs/promises').then(f => f.realpath(media('ma')));
    assert.equal(await code(`/vibecut/file?path=${encodeURIComponent(realMedia)}`), 200);
    assert.equal(await code(`/vibecut/file?path=${encodeURIComponent(path.join(real, '别处.txt'))}`), 404);
    assert.equal(await code('/vibecut/'), 200);
    // 对话目录经过软链登记的（videos 外面那一段是软链）照样认；videos 里面的软链还是不认
    const alias = path.join(await mkdtemp(path.join(tmpdir(), 'edit-alias-')), 'root');
    await symlink(real, alias, 'junction');
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(path.join(alias, 'videos', '项目甲', 'project', DOC_NAME))}`), 200);
    assert.equal(await code(`/vibecut/doc?path=${encodeURIComponent(path.join(alias, linked))}`), 404);
  } finally { server.close(); }
});

test('服务重启后（未先调 open / doc）直接读工程引用的素材依然放行，未引用的仍拒绝', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'edit-engine-restart-'));
  const home = path.join(root, 'videos', '项目丁');
  await mkdir(path.join(home, 'project'), { recursive: true });
  const clip = path.join(home, '素材.mp4'), secret = path.join(home, '未引用.mp4');
  await writeFile(clip, 'video-bytes');
  await writeFile(secret, 'secret-bytes');
  const { createProject } = await import('../../../vibecut/engine/core/model.mjs');
  const { toOtioString } = await import('../../../vibecut/engine/core/otio.mjs');
  const p = createProject({ name: '项目丁' });
  p.media.m1 = { name: '素材.mp4', url: clip, duration: 30, video: true, audio: true, width: 1080, height: 1920 };
  await writeFile(path.join(home, 'project', DOC_NAME), toOtioString(p));

  // 全新实例模拟服务刚重启，seen 是空的
  const bee = createEditEngine({ mainRoot: root, dirFor: async () => null, fablecutDb: path.join(root, 'no.db') });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await bee.handle({ req, res, url, send: (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } });
    if (!handled) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await fetch(`${base}/vibecut/file?path=${encodeURIComponent(clip)}`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'video-bytes');
    const no = await fetch(`${base}/vibecut/file?path=${encodeURIComponent(secret)}`);
    assert.equal(no.status, 404);

    // 工程写到一半读失败后，补写完整的新素材也能立刻放行（不锁死在旧缓存）
    const clip2 = path.join(home, '新版本.mp4');
    await writeFile(clip2, 'new-video-bytes');
    await writeFile(path.join(home, 'project', DOC_NAME), '{写到一半');
    assert.equal((await fetch(`${base}/vibecut/file?path=${encodeURIComponent(clip2)}`)).status, 404);
    p.media.m2 = { name: '新版本.mp4', url: clip2, duration: 30, video: true, audio: true, width: 1080, height: 1920 };
    await writeFile(path.join(home, 'project', DOC_NAME), toOtioString(p));
    const ok2 = await fetch(`${base}/vibecut/file?path=${encodeURIComponent(clip2)}`);
    assert.equal(ok2.status, 200);
    assert.equal(await ok2.text(), 'new-video-bytes');
  } finally {
    server.close();
  }
});

test('新建项目第一次直接进 /vibecut/?file=.../project/剪辑.otio：project/ 存在时自动建空工程，不存在的目录仍 404', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'edit-engine-new-'));
  const real = await import('node:fs/promises').then(f => f.realpath(root));
  await mkdir(path.join(real, 'videos', '刚建的项目', 'project'), { recursive: true });
  const bee = createEditEngine({ mainRoot: real, dirFor: async () => null, fablecutDb: path.join(real, 'no.db') });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await bee.handle({ req, res, url, send: (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } });
    if (!handled) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const doc = path.join(real, 'videos', '刚建的项目', 'project', DOC_NAME);
    const r = await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(doc)}`);
    assert.equal(r.status, 200);
    const p = fromOtio(JSON.parse(await r.text()));
    assert.equal(p.name, '刚建的项目');
    // 没有 project/ 的目录不乱建工程
    const missing = path.join(real, 'videos', '不存在的项目', 'project', DOC_NAME);
    assert.equal((await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(missing)}`)).status, 404);
    // 手机端打开 /vibecut/?file=... 直接 302 跳极简低清预览页（/edit/cut/film），桌面端照旧给完整剪辑页
    const mobileRes = await fetch(`${base}/vibecut/?file=${encodeURIComponent(doc)}`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36' } });
    assert.equal(mobileRes.status, 302);
    assert.equal(mobileRes.headers.get('location'), `/edit/cut/film?id=${encodeURIComponent('p:刚建的项目')}&phone=1`);
    const desktopRes = await fetch(`${base}/vibecut/?file=${encodeURIComponent(doc)}`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CatboxApp' } });
    assert.equal(desktopRes.status, 200);
    assert.match(await desktopRes.text(), /id="timeline"/);
  } finally {
    server.close();
  }
});

test('下级视频对话（videos/<项目>/<下级>/project/）的工程能开能写、引用的素材能读；对话在忙也不锁，越界的照样挡', async () => {
  const { lockState } = await import('../../../vibecut/engine/store.mjs');
  const { createProject } = await import('../../../vibecut/engine/core/model.mjs');
  const { toOtioString } = await import('../../../vibecut/engine/core/otio.mjs');
  const real = await import('node:fs/promises').then(async f => f.realpath(await mkdtemp(path.join(tmpdir(), 'edit-engine-nested-'))));
  const home = path.join(real, 'videos', '上级视频', '英文版');
  await mkdir(path.join(home, 'project'), { recursive: true });
  await mkdir(path.join(home, '.catbox'), { recursive: true });
  await writeFile(path.join(home, '.catbox', 'chat.json'), JSON.stringify({ id: '英文版', template: 'vibecut', name: '英文版' }));
  await mkdir(path.join(home, 'sources'), { recursive: true });
  const clip = path.join(home, 'sources', 'a.bin');
  await writeFile(clip, 'a');
  const p = createProject({ name: '英文版' });
  p.media.m1 = { name: 'a.bin', url: clip, duration: 5, video: true, audio: true, width: 1080, height: 1440 };
  const doc = path.join(home, 'project', DOC_NAME);
  await writeFile(doc, toOtioString(p));
  await writeFile(path.join(real, '别处.txt'), '不给看');
  const bee = createEditEngine({ mainRoot: real, dirFor: async id => (id === 'p:英文版' ? { dir: home } : null), fablecutDb: path.join(real, 'no.db') });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await bee.handle({ req, res, url, send: (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } });
    if (!handled) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, q = f => encodeURIComponent(f);
  try {
    // 还没打开过任何工程（服务刚重启）：素材按下级视频对话的工程认出来
    assert.equal((await fetch(`${base}/vibecut/file?path=${q(clip)}`)).status, 200);
    assert.equal(await bee.docOk(doc), true);
    assert.equal((await fetch(`${base}/api/edit/engine?id=${q('p:英文版')}`)).status, 200);
    const g = await fetch(`${base}/vibecut/doc?path=${q(doc)}`);
    assert.equal(g.status, 200);
    assert.ok(!g.headers.get('x-vibecut-lock'), '对话在不在忙都不锁');
    const put = await fetch(`${base}/vibecut/doc?path=${q(doc)}`, { method: 'PUT', headers: { 'If-Match': g.headers.get('etag') }, body: await g.text() });
    assert.ok(put.status < 300, `界面写得进（${put.status}）`);
    assert.equal(await lockState(doc), null);
    // 越界：.. 绕出去、videos 外面、太深的都不认
    assert.equal(await bee.docOk(`${real}/videos/上级视频/英文版/../英文版/project/${DOC_NAME}`), false);
    assert.equal(await bee.docOk(path.join(real, 'project', DOC_NAME)), false);
    assert.equal(await bee.docOk(path.join(real, 'videos', 'a', 'b', 'c', 'd', 'e', 'project', DOC_NAME)), false);
    assert.equal((await fetch(`${base}/vibecut/file?path=${q(path.join(real, '别处.txt'))}`)).status, 404);
  } finally { server.close(); }
});

test('edit-projects.running() 从 CatBox 对话列表按项目相对路径识别正在运行的视频对话', async () => {
  const { createEditProjects } = await import('../edit/edit-projects.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'edit-running-'));
  const real = await import('node:fs/promises').then(f => f.realpath(root));
  await mkdir(path.join(real, 'videos', '活跃视频'), { recursive: true });
  await mkdir(path.join(real, 'videos', '空闲视频'), { recursive: true });
  const fakeCatbox = http.createServer((req, res) => {
    if (req.url === '/api/chat/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        { id: 'media.活跃视频', name: '活跃视频', phase: 'run', dir: path.join(real, 'videos', '活跃视频') },
        { id: 'media.空闲视频', name: '空闲视频', phase: '', dir: path.join(real, 'videos', '空闲视频') },
        { id: 'media', name: '自媒体', phase: 'run', dir: real },
        { id: 'media.活跃视频.英文版', name: '英文版', phase: 'run', dir: path.join(real, 'videos', '活跃视频', '英文版') },
      ]));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => fakeCatbox.listen(0, '127.0.0.1', r));
  try {
    const edit = createEditProjects({
      mainRoot: real,
      cacheDir: path.join(real, 'cache'),
      ownFile: path.join(real, 'own.json'),
      catboxUrl: `http://127.0.0.1:${fakeCatbox.address().port}`,
      now: () => 123456,
    });
    const map = await edit.running();
    assert.equal(map.get('p:活跃视频'), 123456);
    assert.equal(map.has('p:空闲视频'), false);
    assert.equal(map.has('p:自媒体'), false);
    assert.equal(map.get('p:活跃视频/英文版'), 123456, '视频对话下面的下级视频对话也算');
  } finally {
    fakeCatbox.close();
  }
});

// 真实发出来的地址：猫窝照 template.json 拼的工程地址（{dir} 后面接 /project/剪辑.otio，Windows 上正反斜杠混着），页面从 file:// 取的素材路径（Windows 上是 C:/…）
test('照猫窝拼的工程地址、页面取的素材路径来读：工程、存一步、素材、成片信息都认得；别的主机的网络路径不去碰', async () => {
  const { localPath } = await import('../../../vibecut/engine/web/preview.js');
  const { createProject } = await import('../../../vibecut/engine/core/model.mjs');
  const { toOtioString } = await import('../../../vibecut/engine/core/otio.mjs');
  const root = await import('node:fs/promises').then(async f => f.realpath(await mkdtemp(path.join(tmpdir(), 'edit-engine-url-'))));
  const home = path.join(root, 'videos', '项目 戊'), clip = path.join(home, 'sources', '素材 1.mp4');
  await mkdir(path.join(home, 'project'), { recursive: true }); await mkdir(path.dirname(clip), { recursive: true });
  await writeFile(clip, 'video-bytes');
  const p = createProject({ name: '项目 戊' });
  p.media.m1 = { name: '素材 1.mp4', url: pathToFileURL(clip).href, duration: 30, video: true, audio: true, width: 1080, height: 1920 };
  await writeFile(path.join(home, 'project', DOC_NAME), toOtioString(p));
  const bee = createEditEngine({ mainRoot: root, dirFor: async () => null, fablecutDb: path.join(root, 'no.db') });
  const server = http.createServer(async (req, res) => { if (!(await bee.handle({ req, res, url: new URL(req.url, 'http://127.0.0.1'), send: (code, body) => { res.writeHead(code); res.end(JSON.stringify(body)); } }))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, win = process.platform === 'win32';
  try {
    const tab = JSON.parse(await readFile(new URL('../../../vibecut/template.json', import.meta.url), 'utf8')).tabs.find(t => t.id === 'edit');
    for (const dir of win ? [home, home.replace(/^./, c => c.toLowerCase()), home.replaceAll('\\', '/')] : [home]) {
      const file = new URL(tab.url.replace('{dir}', encodeURIComponent(dir))).searchParams.get('file');
      const got = await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(file)}`);
      assert.equal(got.status, 200, file);
      const text = await got.text();
      assert.equal((await fetch(`${base}/vibecut/deliver?path=${encodeURIComponent(file)}`)).status, 200);
      assert.equal((await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(file)}`, { method: 'PUT', headers: { 'If-Match': got.headers.get('etag') }, body: text })).status, 200, '存一步');
      const src = localPath(Object.values(fromOtio(JSON.parse(text)).media)[0]);
      const media = await fetch(`${base}/vibecut/file?path=${encodeURIComponent(src)}`);
      assert.equal(media.status, 200, src); assert.equal(await media.text(), 'video-bytes');
    }
    const at = Date.now();
    for (const bad of ['\\\\192.0.2.1\\share\\a\\project\\剪辑.otio', '//192.0.2.1/share/a/project/剪辑.otio']) for (const api of ['doc', 'deliver', 'file']) assert.equal((await fetch(`${base}/vibecut/${api}?path=${encodeURIComponent(bad)}`)).status, 404);
    assert.ok(Date.now() - at < 5000, '没去连那台主机');
  } finally { server.closeAllConnections?.(); server.close(); }
});
test('页面取素材的本机路径：Windows 盘符、网络盘、Mac 路径都对，网上的地址不算', async () => {
  const { localPath } = await import('../../../vibecut/engine/web/preview.js');
  for (const [url, want] of [['file:///C:/a%20b/%E7%89%87.mp4', 'C:/a b/片.mp4'], ['C:\\a\\b.mp4', 'C:\\a\\b.mp4'], ['file://nas/share/a.mp4', '//nas/share/a.mp4'], ['file:///Users/x/a.mp4', '/Users/x/a.mp4'], ['/Users/x/a.mp4', '/Users/x/a.mp4'], ['https://example.com/a.mp4', null]]) assert.equal(localPath({ url }), want, url);
});
