// 剪辑的核心库：场景（剪映的规则一条一个场景）、工程存成 OTIO 再读回来、官方 OpenTimelineIO 读得懂、随机连做几千步不变量都成立。
// 官方 OpenTimelineIO 装在仓库主目录 .local/vibecut/otio-venv（Python 3.12）；没装就跳过那一条，跳过不等于过了。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMainRoot } from '../common/paths.mjs';
import http from 'node:http';
import { createProject, makeItem, EditError } from '../../../vibecut/engine/core/model.mjs';
import { toOtio, toOtioString, fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { check, roundTrip } from '../../../vibecut/engine/core/invariants.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { parse, run } from '../../../vibecut/engine/core/scenario.mjs';
import { fuzz, MOVES } from '../../../vibecut/engine/core/random.mjs';
import { snapPoints, snap } from '../../../vibecut/engine/core/snap.mjs';
import { leftOf, rightOf, cutPoints, markerPoints, step } from '../../../vibecut/engine/core/select.mjs';
import { validate } from '../../../vibecut/engine/core/schema.mjs';
import { createHistory, perform, undo, redo, view } from '../../../vibecut/engine/core/history.mjs';
import { handle, handleFile } from '../../../vibecut/engine/serve.mjs';
import { parseSrt, formatSrt } from '../../../vibecut/engine/core/srt.mjs';
import { chmod } from 'node:fs/promises';

const BEE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'vibecut', 'engine');
const SCENARIOS = path.join(BEE, 'core', 'scenarios');
const PY = path.join(findMainRoot(), '.local', 'vibecut', 'otio-venv', 'bin', 'python');
const noPy = !existsSync(PY) && '没装官方 OpenTimelineIO（.local/vibecut/otio-venv），跳过';

// 三段的工程：主轨两段（第二段从素材第 10 帧起、两倍速），上面一条文字轨一段字幕跟着第一段，字幕上一个标记，时间轴上一个标记
function threeClips() {
  const p = createProject({ name: '三段' });
  p.media.m9 = { name: '红', url: 'file:///test/red.mp4', duration: 90, video: true, audio: true, width: 1080, height: 1440 };
  p.seq = 9;
  const main = p.tracks[0];
  main.items.push(makeItem(p, { name: 'A', start: 0, duration: 30, media: 'm9' }), makeItem(p, { name: 'B', start: 30, duration: 45, media: 'm9', in: 10, speed: 2 }));
  p.tracks.unshift({ id: 't20', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', name: '字', start: 5, duration: 20, props: { text: '你好', size: 64 }, link: { to: main.items[0].id, offset: 5 }, markers: [{ id: 'k21', at: 3, name: '', color: 'RED' }] })], extra: {} });
  p.markers.push({ id: 'k22', at: 12, name: '这里', color: 'GREEN' });
  p.seq = 22;
  return p;
}

for (const file of readdirSync(SCENARIOS).filter(f => f.endsWith('.txt')).sort()) {
  test(`场景：${file}`, async t => {
    for (const sc of parse(readFileSync(path.join(SCENARIOS, file), 'utf8'))) {
      await t.test(sc.title, () => {
        const r = run(sc);
        assert.equal(r.error, undefined, r.error);
        if (sc.want[0]?.startsWith('出错')) assert.ok(r.ok, `报的是：${r.got.join()}`);
        else assert.deepEqual(r.got, r.want);
        assert.deepEqual(check(r.project), []);
      });
    }
  });
}

test('空工程和三段的工程：存成 OTIO 再读回来一字不差，格式检查和不变量都过', () => {
  for (const p of [createProject(), threeClips()]) {
    assert.deepEqual(check(p), []);
    assert.deepEqual(roundTrip(p), []);
    assert.deepEqual(fromOtio(toOtioString(p)), p);
  }
});

test('官方 OpenTimelineIO 读得懂，照它的写法另存一份再读回来，工程还是原样', { skip: noPy }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-'));
  try {
    for (const [p, want] of [[createProject(), { tracks: 1, clips: 0, seconds: 0 }], [threeClips(), { tracks: 2, clips: 3, seconds: 2.5 }]]) {
      const file = path.join(dir, 'a.otio'), again = path.join(dir, 'b.otio');
      await writeFile(file, toOtioString(p));
      const got = JSON.parse(execFileSync(PY, [path.join(BEE, 'tools', 'otio_check.py'), file, again], { encoding: 'utf8' }));
      assert.deepEqual({ tracks: got.tracks, clips: got.clips, seconds: got.seconds }, want);
      assert.deepEqual(fromOtio(await readFile(again, 'utf8')), p);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('别的软件存的 .otio（没有 metadata.vibecut）也读得进来：最底下的视频轨当主轨，空隙换成片段的起点，不认识的东西原样留着', () => {
  const doc = toOtio(threeClips());
  doc.metadata = { other_app: { x: 1 } };
  for (const t of doc.tracks.children) { t.metadata = { other_app: { lane: 2 } }; for (const c of t.children) if (c.metadata) c.metadata = { other_app: { tag: 'y' } }; }
  doc.tracks.children[0].children.splice(1, 0, { OTIO_SCHEMA: 'Transition.1', metadata: {}, name: '', in_offset: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 5 }, out_offset: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 5 }, transition_type: 'SMPTE_Dissolve' });
  const p = fromOtio(doc);
  assert.deepEqual(check(p), []);
  assert.equal(p.tracks.find(t => t.role === 'main').items.map(c => c.name).join(), 'A,B');
  assert.deepEqual(p.tracks[0].items.map(c => c.start), [5]);
  const back = toOtio(p);
  assert.deepEqual(back.metadata.other_app, { x: 1 });
  assert.equal(back.tracks.children[0].children[1].OTIO_SCHEMA, 'Transition.1');
  assert.deepEqual(back.tracks.children[0].children[0].metadata.other_app, { tag: 'y' });
});

test('比这一版新的工程格式不认，不去改它', () => {
  const doc = toOtio(createProject()); doc.metadata.vibecut.version = 99;
  assert.throws(() => fromOtio(doc), /新版/);
});

test('不变量查得出问题：主轨有空隙、片段重叠、联动没跟上、引用的素材不在', () => {
  const p = threeClips();
  p.tracks[1].items[1].start = 40;
  assert.match(check(p).join(), /空隙/);
  p.tracks[1].items[1].start = 20;
  assert.match(check(p).join(), /重叠/);
  const q = threeClips(); q.tracks[0].items[0].start = 9;
  assert.match(check(q).join(), /没跟上/);
  const r = threeClips(); r.tracks[1].items[0].media = 'nope';
  assert.match(check(r).join(), /不在素材表里/);
});

test('操作不改原来的工程，回新的一份', () => {
  const p = threeClips(), before = JSON.stringify(p);
  const { project } = apply(p, { type: 'delete', ids: [p.tracks[1].items[0].id] });
  assert.equal(JSON.stringify(p), before);
  assert.equal(project.tracks.find(t => t.role === 'main').items.length, 1);
});

test('随机连做一万步（各种操作都有），每一步不变量都成立，也没改过做之前的工程', () => {
  const r = fuzz(threeClips(), { seed: 1, steps: 10000, every: 100 });
  assert.ok(r.ok, JSON.stringify(r.failure));
});

test('随机测试抓得住程序的毛病：操作抛的不是“做不成”的错，算失败', () => {
  const r = fuzz(threeClips(), { seed: 1, steps: 20, moves: { ...MOVES, add: () => ({ type: 'speed', id: 'nope', value: 2 }) } });
  assert.ok(r.ok, '做不成的（EditError）照样跳过');
  const broken = fuzz(threeClips(), { seed: 1, steps: 20, moves: { boom: () => ({ type: 'setting', get key() { throw new TypeError('程序的毛病'); } }) } });
  assert.equal(broken.ok, false);
});

test('撤销、重做：撤到底再重做回来，工程一模一样；做了新操作就不能重做了', () => {
  const p = threeClips(), main = p.tracks[1].items;
  let h = createHistory(p);
  h = perform(h, { type: 'delete', ids: [main[0].id] });
  h = perform(h, { type: 'speed', id: main[1].id, value: 1 });
  const done = h.present;
  h = undo(undo(h));
  assert.equal(h.present, p);
  h = redo(redo(h));
  assert.equal(h.present, done);
  h = perform(undo(h), { type: 'setting', key: 'snap', value: false });
  assert.equal(redo(h), h);
  const same = perform(h, { type: 'split', ids: [main[1].id], at: 0 });
  assert.equal(same.past.length, h.past.length, '什么都没变的一步不记');
});

test('吸附：离片段的头尾、标记、播放头够近就贴上，太远不贴，被拖的那段自己的点不算', () => {
  const p = threeClips(), b = p.tracks[1].items[1];
  const pts = snapPoints(p, { playhead: 50, skip: [b.id] });
  assert.ok(pts.includes(30) && pts.includes(50) && pts.includes(12) && pts.includes(8));
  assert.ok(!pts.includes(75));
  assert.deepEqual(snap(pts, [47, 92], 4), { delta: 3, at: 50 });
  assert.deepEqual(snap(pts, [40], 4), { delta: 0, at: null });
  const g = threeClips(), [t] = g.tracks[0].items, [a] = g.tracks[1].items;
  assert.ok(!snapPoints(g, { skip: [a.id] }).includes(25), '跟着被拖片段的字幕不算');
  g.groups.push({ id: 'g30', items: [t.id, g.tracks[1].items[1].id] }); g.seq = 30;
  assert.ok(!snapPoints(g, { skip: [g.tracks[1].items[1].id] }).includes(5), '同组的不算');
});

test('选择和跳转：[ ] 选播放头左右的片段（压着的那段两边都算、锁定的不选），上一个下一个剪切点、标记', () => {
  const p = threeClips(), [text, main] = p.tracks, [a, b] = main.items, t = text.items[0];
  assert.deepEqual(leftOf(p, 30), [t.id, a.id]);
  assert.deepEqual(rightOf(p, 20), [t.id, a.id, b.id]);
  text.locked = true;
  assert.deepEqual(rightOf(p, 20), [a.id, b.id]);
  const cuts = cutPoints(p);
  assert.deepEqual(cuts, [0, 30, 75]);
  assert.equal(step(cuts, 30, 1), 75);
  assert.equal(step(cuts, 30, -1), 0);
  assert.equal(step(cuts, 75, 1), 75);
  assert.deepEqual(markerPoints(p), [8, 12]);
});

// —— 审查找出来的毛病，一条一个，别再犯 ——

test('慢放和定格的片段上的标记，存几次都不挪位', () => {
  const p = threeClips(), b = p.tracks[1].items[1];
  b.speed = 0.5; b.markers = [{ id: 'k30', at: 1, name: '', color: 'RED' }];
  p.seq = 30;
  assert.deepEqual(roundTrip(p), []);
  b.speed = 1; b.freeze = true; b.markers[0].at = 7;
  assert.deepEqual(roundTrip(p), []);
});

test('联动：打开磁吸时字幕跟着主轨走；删主轨时跟着删的字幕从组合里去掉；跟过去撞上别的字幕就挪到新轨道；跟到 0 前面就停在 0', () => {
  const p = threeClips(), main = p.tracks[1], text = p.tracks[0];
  p.settings.magnet = false;
  main.items[1].start = 60;
  text.items[0].link = { to: main.items[1].id, offset: 0 }; text.items[0].start = 60;
  let q = apply(p, { type: 'setting', key: 'magnet', value: true }).project;
  assert.deepEqual(check(q), []);
  assert.equal(q.tracks[0].items[0].start, 30);

  const g = threeClips();
  g.tracks[0].items.push(makeItem(g, { kind: 'text', name: '二', start: 40, duration: 5 }));
  g.groups.push({ id: 'g99', items: [g.tracks[0].items[0].id, g.tracks[0].items[1].id] }); g.seq = 99;
  q = apply(g, { type: 'delete', ids: [g.tracks[1].items[0].id] }).project;
  assert.deepEqual(check(q), []);
  assert.deepEqual(q.groups, []);

  const c = threeClips(), a = c.tracks[1].items[0], b = c.tracks[1].items[1];
  c.tracks[0].items = [makeItem(c, { kind: 'text', name: '甲', start: 0, duration: 10 }), makeItem(c, { kind: 'text', name: '乙', start: 30, duration: 10, link: { to: b.id, offset: 0 } })];
  q = apply(c, { type: 'delete', ids: [a.id] }).project;
  assert.deepEqual(check(q), []);
  assert.equal(q.tracks.filter(t => t.type === 'text').length, 2);

  const n = threeClips();
  n.tracks[0].items[0].link = { to: n.tracks[1].items[0].id, offset: 5 };
  q = apply(n, { type: 'trim', id: n.tracks[1].items[0].id, edge: 'start', delta: 20 }).project;
  assert.deepEqual(check(q), []);
  assert.equal(q.tracks[0].items[0].start, 0);
});

test('别的软件的 .otio：主轨有空隙就关上磁吸；素材带时间码起点、帧率按视频不按音频采样率、片段长度不是整帧也不越加越偏、文件名带 % 都读得对', () => {
  const RT = (value, rate) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value }), TR = (s, d, rate) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: RT(s, rate), duration: RT(d, rate) });
  const clip = (name, s, d, rate, url, zero = 86400) => ({ OTIO_SCHEMA: 'Clip.2', metadata: {}, name, source_range: TR(s, d, rate), effects: [], markers: [], enabled: true, color: null, media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', metadata: {}, name: '', available_range: TR(zero, 2400, 24), available_image_bounds: null, target_url: url } }, active_media_reference_key: 'DEFAULT_MEDIA' });
  const gap = (d, rate) => ({ OTIO_SCHEMA: 'Gap.1', metadata: {}, name: '', source_range: TR(0, d, rate), effects: [], markers: [], enabled: true, color: null });
  const pieces = Array.from({ length: 100 }, (_, i) => clip(`v${i}`, 86400 + 2 * i, 1.85, 24, 'file:///m/100%.mov'));
  const doc = { OTIO_SCHEMA: 'Timeline.1', metadata: {}, name: '外来', global_start_time: null, tracks: { OTIO_SCHEMA: 'Stack.1', metadata: {}, name: '', source_range: null, effects: [], markers: [], enabled: true, color: null, children: [
    { OTIO_SCHEMA: 'Track.1', metadata: {}, name: 'V1', source_range: null, effects: [], markers: [], enabled: true, color: null, kind: 'Video', children: [clip('A', 86400, 48, 24, 'file:///m/a.mov'), gap(24, 24), clip('B', 86448, 24, 24, 'file:///m/a.mov')] },
    { OTIO_SCHEMA: 'Track.1', metadata: {}, name: 'V2', source_range: null, effects: [], markers: [], enabled: true, color: null, kind: 'Video', children: pieces },
    { OTIO_SCHEMA: 'Track.1', metadata: {}, name: 'A1', source_range: null, effects: [], markers: [], enabled: true, color: null, kind: 'Audio', children: [clip('S', 0, 96000, 48000, 'file:///m/a.wav', 0)] },
  ] } };
  const p = fromOtio(doc);
  assert.equal(p.fps, 24);
  assert.equal(p.settings.magnet, false);
  assert.deepEqual(check(p), []);
  const main = p.tracks.find(t => t.role === 'main');
  assert.deepEqual(main.items.map(c => [c.start, c.in]), [[0, 0], [72, 48]]);
  assert.equal(p.media[main.items[0].media].start, 86400);
  const v2 = p.tracks.find(t => t.name === 'V2').items;
  assert.equal(v2.at(-1).start + v2.at(-1).duration, 185);
  assert.equal(p.media[v2[0].media].name, '100%.mov');
  const back = toOtio(p).tracks.children.find(t => t.name === 'V1').children[0];
  assert.equal(back.source_range.start_time.value, 86400);
  assert.equal(back.media_references.DEFAULT_MEDIA.available_range.start_time.value, 86400);
});

test('别的软件的 .otio：转场跟在空隙后面、多份素材引用、引用的 metadata、轨道上的标记和效果、片段颜色、标记备注，读进来再存都原样留着', () => {
  const doc = toOtio(threeClips());
  const v = doc.tracks.children[0];
  v.children.splice(0, 0, { OTIO_SCHEMA: 'Gap.1', metadata: {}, name: '', source_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 }, duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 } }, effects: [], markers: [], enabled: true, color: null });
  const tr = { OTIO_SCHEMA: 'Transition.1', metadata: {}, name: '叠化', in_offset: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 5 }, out_offset: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 5 }, transition_type: 'SMPTE_Dissolve' };
  const a = v.children[1];
  a.color = 'PINK';
  a.media_references.proxy = { OTIO_SCHEMA: 'ExternalReference.1', metadata: {}, name: '', available_range: null, available_image_bounds: null, target_url: 'file:///proxy.mp4' };
  a.media_references.DEFAULT_MEDIA.metadata.other = { reel: 7 };
  v.markers = [{ OTIO_SCHEMA: 'Marker.2', metadata: {}, name: '轨', color: 'RED', marked_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 3 }, duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 0 } }, comment: '' }];
  doc.tracks.markers[0].comment = '备注'; doc.tracks.markers[0].marked_range.duration.value = 15;
  doc.global_start_time = { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 108000 };
  const b = v.children[2];
  v.children.splice(2, 0, { ...v.children[0], source_range: { ...v.children[0].source_range, duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 10 } } }, tr);
  b.start = undefined;
  const p = fromOtio(doc);
  p.tracks[1].items[1].start += 0;
  const out = toOtio(p), w = out.tracks.children[0];
  assert.deepEqual(w.children.map(c => c.OTIO_SCHEMA.split('.')[0]), ['Clip', 'Gap', 'Transition', 'Clip']);
  assert.equal(w.children[0].color, 'PINK');
  assert.equal(w.children[0].media_references.proxy.target_url, 'file:///proxy.mp4');
  assert.deepEqual(w.children[0].media_references.DEFAULT_MEDIA.metadata.other, { reel: 7 });
  assert.equal(w.markers[0].name, '轨');
  assert.equal(out.tracks.markers[0].comment, '备注');
  assert.equal(out.tracks.markers[0].marked_range.duration.value, 15);
  assert.equal(out.global_start_time.value, 108000);
});

test('加片段先查输入：素材不在、位置是负的或不是整帧、联动和编号乱给的，做不成或者不认', () => {
  const p = threeClips(), main = p.tracks[1].id;
  for (const op of [{ item: { duration: 10, media: 'nope' }, at: 0 }, { item: { duration: 10 }, at: -10 }, { item: { duration: 10 }, at: 1.5 }]) assert.throws(() => apply(p, { type: 'add', track: main, ...op }), EditError);
  const { project, result } = apply(p, { type: 'add', track: main, at: 0, item: { duration: 10, id: 't20', link: { to: 'zz', offset: 0 } } });
  assert.notEqual(result, 't20');
  assert.deepEqual(check(project), []);
});

test('操作对象做完就跟工程无关：事后改操作里的东西，工程不跟着变', () => {
  const p = threeClips(), op = { type: 'add', track: p.tracks[0].id, at: 60, item: { kind: 'text', duration: 10, props: { x: 1 } } };
  const { project, result } = apply(p, op);
  op.item.props.x = 999;
  assert.equal(project.tracks[0].items.find(c => c.id === result).props.x, 1);
});

test('开关只认那四个，原型链上的名字（toString）不认', () => {
  assert.throws(() => apply(threeClips(), { type: 'setting', key: 'toString', value: true }), EditError);
});

test('格式检查：extra 不是对象、标记表不是数组、轨道是空的、主轨片段带联动、一段在两个组合里、流水号比编号小，都查得出、自己不崩', () => {
  const bad = [
    p => { p.tracks[1].items[0].extra = undefined; },
    p => { p.markers = null; },
    p => { p.tracks.push(null); },
    p => { p.tracks[1].items[0].link = { to: p.tracks[1].items[1].id, offset: 0 }; },
    p => { const [a, b, c] = p.tracks.flatMap(t => t.items).map(x => x.id); p.groups.push({ id: 'g30', items: [a, b] }, { id: 'g31', items: [b, c] }); p.seq = 31; },
    p => { p.seq = 3; },
  ];
  for (const f of bad) { const p = threeClips(); f(p); assert.notDeepEqual(validate(p), [], f.toString()); }
});

test('页面服务：地址里百分号写坏了回 400，不会把服务打挂；路径穿越回 404', async () => {
  const server = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!(await handle(req, res, url))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/vibecut/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${base}/vibecut/..%2f..%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/vibecut/core/model.mjs`)).status, 200);
  } finally { await new Promise(r => server.close(r)); }
});

test('素材服务：只送放行名单里的文件；Range 跳着读；看不懂的 Range 送整个文件；读不了的文件、中途断开都不会把服务打挂', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-file-')), ok = path.join(dir, 'a.mp4'), locked = path.join(dir, 'b.mp4');
  await writeFile(ok, '0123456789'); await writeFile(locked, 'xx'); await chmod(locked, 0);
  const allowed = new Set([ok, locked]);
  const server = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!(await handleFile(req, res, url, f => allowed.has(f)))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const get = (file, range) => fetch(`http://127.0.0.1:${server.address().port}/vibecut/file?path=${encodeURIComponent(file)}`, range ? { headers: { Range: range } } : {});
  try {
    assert.equal((await get(path.join(dir, 'c.mp4'))).status, 404);
    let r = await get(ok, 'bytes=2-4');
    assert.deepEqual([r.status, await r.text()], [206, '234']);
    r = await get(ok, 'bytes=-3');
    assert.deepEqual([r.status, await r.text()], [206, '789']);
    for (const bad of ['bytes=-', 'bytes=5-2']) { r = await get(ok, bad); assert.deepEqual([r.status, await r.text()], [200, '0123456789'], bad); }
    assert.equal((await get(ok, 'bytes=20-')).status, 416);
    await get(locked).then(x => x.text()).catch(() => {});
    r = await get(ok);
    assert.deepEqual([r.status, await r.text()], [200, '0123456789']);
  } finally { await new Promise(r => server.close(r)); await chmod(locked, 0o644); await rm(dir, { recursive: true, force: true }); }
});

test('预览轴、自动吸附只管看：开关不进撤销，撤销、重做也不把它们改回去', () => {
  let h = createHistory(createProject());
  h = perform(h, { type: 'setting', key: 'magnet', value: false });
  h = view(h, 'preview', true); h = view(h, 'snap', false);
  assert.equal(h.past.length, 1);
  h = undo(h);
  assert.deepEqual([h.present.settings.magnet, h.present.settings.preview, h.present.settings.snap], [true, true, false]);
  h = redo(h);
  assert.deepEqual([h.present.settings.magnet, h.present.settings.preview, h.present.settings.snap], [false, true, false]);
  assert.throws(() => view(h, 'magnet', true));
});

test('字幕：改字；回车拆两条，时间按字数分、两边去掉空白，联动跟着；拆不开的报错；锁定轨道改不了', () => {
  const p = createProject();
  p.media.m1 = { name: 'a', url: 'file:///a.mp4', duration: 900, video: true, audio: true, width: 1080, height: 1440 };
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 300, media: 'm1' }));
  let q = apply(p, { type: 'add', newTrack: { type: 'text' }, at: 30, item: { kind: 'text', duration: 90, props: { text: '大家好 我是王小明' } } }).project;
  const t = q.tracks.find(x => x.type === 'text'), id = t.items[0].id;
  q = apply(q, { type: 'text', id, value: '大家好，我是王小明' }).project;
  assert.equal(q.tracks.find(x => x.type === 'text').items[0].props.text, '大家好，我是王小明');
  const { project: r, result } = apply(q, { type: 'splitText', id, at: 4 });
  const [a, b] = r.tracks.find(x => x.type === 'text').items;
  assert.deepEqual([a.start, a.duration, a.props.text, b.id, b.start, b.duration, b.props.text], [30, 40, '大家好，', result, 70, 50, '我是王小明']);
  assert.ok(a.link && b.link, '拆开的两条都跟着主轨');
  assert.throws(() => apply(q, { type: 'splitText', id, at: 0 }), /中间/);
  assert.throws(() => apply(q, { type: 'splitText', id, at: 9 }), /中间/);
  const locked = structuredClone(q); locked.tracks.find(x => x.type === 'text').locked = true;
  assert.throws(() => apply(locked, { type: 'text', id, value: 'x' }), /锁定/);
});

test('字幕：SRT 读进来放到新建的文字轨（重叠的截短、空的跳过），写出去跟读进来的一样', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n大家好\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,000\r\n我是\r\n王小明\r\n\r\n3\r\n00:00:05,000 --> 00:00:06,000\r\n\r\n';
  const items = parseSrt(srt, 30);
  assert.deepEqual(items, [{ start: 30, end: 75, text: '大家好' }, { start: 60, end: 120, text: '我是\n王小明' }]);
  const p = createProject();
  const { project: q, result } = apply(p, { type: 'captions', items });
  const t = q.tracks.find(x => x.id === result);
  assert.deepEqual(t.items.map(c => [c.start, c.duration, c.props.text]), [[30, 30, '大家好'], [60, 60, '我是\n王小明']]);
  assert.equal(formatSrt(q), '1\n00:00:01,000 --> 00:00:02,000\n大家好\n\n2\n00:00:02,000 --> 00:00:04,000\n我是\n王小明\n');
  assert.deepEqual(parseSrt(formatSrt(q), 30), [{ start: 30, end: 60, text: '大家好' }, { start: 60, end: 120, text: '我是\n王小明' }]);
  assert.throws(() => apply(p, { type: 'captions', items: [] }), /没有字幕/);
});

// —— 音频当主轨 ——
function audioProject() {
  const p = createProject({ name: '音频主轨' });
  p.media.m1 = { name: '歌', url: 'file:///test/song.mp3', duration: 900, video: false, audio: true, width: 0, height: 0 };
  p.media.m2 = { name: '画面', url: 'file:///test/pic.mp4', duration: 900, video: true, audio: false, width: 1080, height: 1440 };
  p.seq = 5;
  return p;
}
test('音频能进主轨：要明说放主轨；进了以后工程照样合规，存成 OTIO 再读回来一样', () => {
  let p = audioProject();
  assert.throws(() => apply(p, { type: 'add', item: { kind: 'audio', media: 'm1', duration: 90 }, at: 0 }), /音频要说放进哪条轨道/);
  p = apply(p, { type: 'add', item: { kind: 'audio', media: 'm1', duration: 90 }, track: 't1', at: 0 }).project;
  assert.deepEqual(p.tracks[0].items.map(c => [c.kind, c.start, c.duration]), [['audio', 0, 90]]);
  assert.deepEqual(validate(p), []);
  assert.deepEqual(check(p), []);
  assert.equal(JSON.stringify(fromOtio(JSON.parse(toOtioString(p)))), JSON.stringify(p));
});
test('音频当主轨：叠在它上面的画面跟着它走——主轨两段音频换了先后，各自上面的画面跟着换；主轨是视频时上面的视频轨照旧不跟', () => {
  let p = audioProject();
  const add = op => { const r = apply(p, op); p = r.project; return r.result; };
  const a = add({ type: 'add', item: { kind: 'audio', media: 'm1', duration: 90 }, track: 't1', at: 0 });
  const b = add({ type: 'add', item: { kind: 'audio', media: 'm1', duration: 60, in: 90 }, track: 't1', at: 90 });
  const onA = add({ type: 'add', item: { kind: 'video', media: 'm2', duration: 30 }, newTrack: { type: 'video' }, at: 10 });
  const top = p.tracks.find(t => t.items.some(c => c.id === onA)).id;
  const onB = add({ type: 'add', item: { kind: 'video', media: 'm2', duration: 30 }, track: top, at: 100 });
  const find = id => p.tracks.flatMap(t => t.items).find(c => c.id === id);
  assert.equal(find(onA).link.to, a);
  assert.equal(find(onB).link.to, b);
  // 把后一段音频挪到最前面：它上面的画面跟到前面，原来第一段和它的画面往后让
  add({ type: 'move', ids: [b], track: 't1', at: 0 });
  assert.deepEqual([find(b).start, find(a).start], [0, 60]);
  assert.deepEqual([find(onB).start, find(onA).start], [10, 70]);
  assert.deepEqual(check(p), []);
  // 主轨是视频的：上面视频轨的片段不跟（联动设置里没勾视频）
  let q = audioProject();
  const v = apply(q, { type: 'add', item: { kind: 'video', media: 'm2', duration: 90 }, at: 0 }); q = v.project;
  const over = apply(q, { type: 'add', item: { kind: 'video', media: 'm2', duration: 30 }, newTrack: { type: 'video' }, at: 10 }); q = over.project;
  assert.equal(q.tracks.flatMap(t => t.items).find(c => c.id === over.result).link, undefined);
});
test('先摆了画面、后把音频放进主轨：落在它身上的画面从这时起跟着它', () => {
  let p = audioProject();
  const pic = apply(p, { type: 'add', item: { kind: 'video', media: 'm2', duration: 30 }, newTrack: { type: 'video' }, at: 20 }); p = pic.project;
  assert.equal(p.tracks.flatMap(t => t.items).find(c => c.id === pic.result).link, undefined);
  const song = apply(p, { type: 'add', item: { kind: 'audio', media: 'm1', duration: 90 }, track: 't1', at: 0 }); p = song.project;
  assert.deepEqual(p.tracks.flatMap(t => t.items).find(c => c.id === pic.result).link, { to: song.result, offset: 20 });
});
test('磁吸关着，音频挪进主轨撞上别的片段：去主轨下面新建的音频轨，工程照样合规', () => {
  let p = audioProject();
  p = apply(p, { type: 'setting', key: 'magnet', value: false }).project;
  p = apply(p, { type: 'add', item: { kind: 'audio', media: 'm1', duration: 100 }, track: 't1', at: 0 }).project;
  const b = apply(p, { type: 'add', item: { kind: 'audio', media: 'm1', duration: 100 }, newTrack: { type: 'audio' }, at: 300 }); p = b.project;
  p = apply(p, { type: 'move', ids: [b.result], track: 't1', at: 20 }).project;
  const where = p.tracks.find(t => t.items.some(c => c.id === b.result));
  assert.equal(where.type, 'audio');
  assert.equal(p.tracks.indexOf(where), p.tracks.findIndex(t => t.role === 'main') + 1);
  assert.deepEqual(check(p), []);
  assert.deepEqual(validate(p), []);
});
test('画面跟哪段主轨看它起点落在哪：挪到主轨视频上面就不跟了（删掉原来那段音频它还在）；主轨视频删了、音频滑到它下面，从此跟着音频', () => {
  let p = audioProject();
  const r = op => { const x = apply(p, op); p = x.project; return x.result; };
  const find = id => p.tracks.flatMap(t => t.items).find(c => c.id === id);
  const a = r({ type: 'add', item: { kind: 'audio', media: 'm1', duration: 100 }, track: 't1', at: 0 });
  const v = r({ type: 'add', item: { kind: 'video', media: 'm2', duration: 100 }, at: 100 });
  const x = r({ type: 'add', item: { kind: 'video', media: 'm2', duration: 30 }, newTrack: { type: 'video' }, at: 20 });
  assert.equal(find(x).link?.to, a);
  r({ type: 'move', ids: [x], track: p.tracks.find(t => t.items.some(c => c.id === x)).id, at: 120 });
  assert.equal(find(x).link, undefined);
  r({ type: 'delete', ids: [a] });
  assert.ok(find(x), '原来那段音频删了，挪走的画面还在');
  // 主轨现在 [V 0-100]，再接一段音频 [B 100-200]；画面 Y 在 V 上面不跟；删掉 V，B 滑到 0，Y 落在 B 上面，从此跟着 B
  const b = r({ type: 'add', item: { kind: 'audio', media: 'm1', duration: 100 }, track: 't1', at: 100 });
  const y = r({ type: 'add', item: { kind: 'video', media: 'm2', duration: 20 }, newTrack: { type: 'video' }, at: 10 });
  assert.equal(find(y).link, undefined);
  r({ type: 'delete', ids: [v] });
  assert.equal(find(y).link?.to, b);
  r({ type: 'move', ids: [b], track: 't1', at: 500 });
  assert.equal(find(y).start - find(b).start, 10);
  assert.deepEqual(check(p), []);
});

test('音量和淡入淡出：值不对的不收；切开时淡入留左半、淡出留右半；分离音频时跟着声音走；两样加起来超过片段长时按比例缩', async () => {
  const { audioClips, gainAt } = await import('../../../vibecut/engine/core/render.mjs');
  let p = threeClips();
  const a = p.tracks[1].items[0].id;
  for (const bad of [{ volume: -1 }, { volume: 11 }, { volume: 'x' }, { fadeIn: 1.5 }, { fadeOut: -3 }]) assert.throws(() => apply(p, { type: 'props', ids: [a], props: bad }), EditError, JSON.stringify(bad));
  p = apply(p, { type: 'props', ids: [a], props: { volume: .5, fadeIn: 6, fadeOut: 9 } }).project;
  const sound = audioClips(p).find(s => s.id === a);
  assert.deepEqual([sound.volume, sound.fadeIn, sound.fadeOut], [.5, .2, .3]);
  assert.equal(gainAt(sound, 0), 0);
  assert.equal(gainAt(sound, .1), .25);
  assert.equal(gainAt(sound, .5), .5);
  assert.ok(Math.abs(gainAt(sound, 1 - .15) - .25) < 1e-9);
  const split = apply(p, { type: 'split', ids: [a], at: 15 }), right = split.project.tracks[1].items[1];
  const left = split.project.tracks[1].items[0];
  assert.deepEqual([left.props.fadeIn, left.props.fadeOut, right.props.fadeIn, right.props.fadeOut], [6, undefined, undefined, 9]);
  const d = apply(p, { type: 'detachAudio', id: a }), audio = d.project.tracks.flatMap(t => t.items).find(c => c.id === d.result);
  assert.deepEqual([audio.props.volume, audio.props.fadeIn, audio.props.fadeOut], [.5, 6, 9]);
  p = apply(p, { type: 'props', ids: [a], props: { fadeIn: 40, fadeOut: 20 } }).project;
  const squeezed = audioClips(p).find(s => s.id === a);
  assert.ok(Math.abs(squeezed.fadeIn + squeezed.fadeOut - 1) < 1e-9 && Math.abs(squeezed.fadeIn / squeezed.fadeOut - 2) < 1e-9);
  assert.doesNotThrow(() => apply(p, { type: 'props', ids: [a], props: { fadeIn: null, volume: null } }));
});

test('声音：加片段不给名字用素材的名字；视频换上的声音要是素材表里有声音的素材、只有视频能换；节拍是素材第几帧，跟着入点、变速、切开走；换素材以后换上的声音和节拍都不算了', async () => {
  const { audioClips } = await import('../../../vibecut/engine/core/render.mjs');
  const { beatsIn } = await import('../../../vibecut/engine/core/model.mjs');
  let p = threeClips();
  p.media.m7 = { name: '无声', url: 'file:///test/mute.mp4', duration: 90, video: true, audio: false, width: 1080, height: 1440 };
  p.media.m8 = { name: '降噪的', url: 'file:///test/a.wav', duration: 90, video: false, audio: true, width: 0, height: 0 };
  const added = apply(p, { type: 'add', item: { kind: 'video', media: 'm9', duration: 10 }, at: 0 });
  assert.equal(findIn(added.project, added.result).name, '红');
  const [a, b] = p.tracks[1].items.map(c => c.id);
  assert.throws(() => apply(p, { type: 'props', ids: [a], props: { sound: 'm404' } }), EditError);
  assert.throws(() => apply(p, { type: 'props', ids: [a], props: { sound: 'm7' } }), EditError);
  assert.throws(() => apply(p, { type: 'props', ids: [p.tracks[0].items[0].id], props: { sound: 'm8' } }), EditError);
  p = apply(p, { type: 'props', ids: [a], props: { sound: 'm8' } }).project;
  assert.deepEqual(audioClips(p).filter(s => s.clip === a).map(s => [s.id, s.media]), [[`${a}~sound`, 'm8']]);
  p = apply(p, { type: 'beats', id: b, frames: [10, 20, 30, 50, 200] }).project;
  // B 从素材第 10 帧起、2 倍速、45 帧长：素材 10、20、30、50 帧 → 片段里 0、5、10、20
  assert.deepEqual(beatsIn(findIn(p, b)), [0, 5, 10, 20]);
  const cut = apply(p, { type: 'split', ids: [b], at: 30 + 8 });
  assert.deepEqual(cut.project.tracks[1].items.map(beatsIn), [[], [0, 5], [2, 12]]);
  assert.throws(() => apply(p, { type: 'beats', id: b, frames: [-1] }), EditError);
  const swapped = apply(p, { type: 'replace', id: a, media: 'm9', in: 0 }).project;
  assert.equal(findIn(swapped, a).props.sound, undefined);
  const bad = structuredClone(p);
  findIn(bad, a).props.sound = 'm404';
  assert.match(validate(bad).join(' '), /换上的声音/);
});
const findIn = (p, id) => p.tracks.flatMap(t => t.items).find(c => c.id === id);

test('拖两段中间的线（roll）：左段变长、右段变短，剪切点挪过去，两段的画面内容不挪、别的不动；拉不过素材头尾，最短留 1 帧', () => {
  const p = createProject({ name: '挪剪切点' });
  p.media.m1 = { name: '甲', url: 'file:///a.mp4', duration: 1800, video: true, audio: true, width: 1080, height: 1440 };
  p.seq = 5;
  // B 从素材第 1700 帧用起（素材 1800 帧），往后最多再长 40 帧
  for (const [a, b, at] of [[0, 90, 0], [90, 150, 1700], [150, 270, 150]]) p.tracks[0].items.push(makeItem(p, { start: a, duration: b - a, media: 'm1', in: at }));
  const [A, B, C] = p.tracks[0].items.map(c => c.id);
  const look = q => q.tracks[0].items.map(c => [c.start, c.duration, c.in]);
  assert.deepEqual(look(apply(p, { type: 'roll', id: B, delta: 20 }).project), [[0, 110, 0], [110, 40, 1720], [150, 120, 150]]);
  assert.deepEqual(look(apply(p, { type: 'roll', id: B, delta: -30 }).project), [[0, 60, 0], [60, 90, 1670], [150, 120, 150]]);
  assert.deepEqual(look(apply(p, { type: 'roll', id: B, delta: -500 }).project), [[0, 1, 0], [1, 149, 1611], [150, 120, 150]], '左段最短 1 帧');
  assert.deepEqual(look(apply(p, { type: 'roll', id: B, delta: 500 }).project), [[0, 149, 0], [149, 1, 1759], [150, 120, 150]], '右段最短 1 帧');
  assert.deepEqual(look(apply(p, { type: 'roll', id: C, delta: 100 }).project).slice(1), [[90, 100, 1700], [190, 80, 190]], '左段拉不过素材尾');
  const q = structuredClone(p);
  q.tracks[0].items[2].in = 30;
  assert.deepEqual(look(apply(q, { type: 'roll', id: C, delta: -100 }).project).slice(1), [[90, 30, 1700], [120, 150, 0]], '右段往前拉到素材头为止');
  assert.throws(() => apply(p, { type: 'roll', id: A, delta: 5 }), EditError, '最左边那段前面没有');
});

test('字幕和文字是两种轨道：识别字幕、导入 SRT 放进字幕轨（role: captions），存成 OTIO 再读回来还是；SRT 只写字幕轨；别的 role 不认', async () => {
  const { formatSrt } = await import('../../../vibecut/engine/core/srt.mjs');
  let p = createProject();
  p.media.m1 = { name: '口播', url: 'file:///x.mp4', duration: 300, video: true, audio: true, width: 1080, height: 1440 };
  p = apply(p, { type: 'add', item: { kind: 'video', media: 'm1', duration: 300 }, track: 't1', at: 0 }).project;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 60, props: { text: '标题字' } }, newTrack: { type: 'text' }, at: 0 }).project;
  p = apply(p, { type: 'captions', items: [{ start: 0, end: 30, text: '第一句' }, { start: 30, end: 60, text: '第二句' }] }).project;
  const back = fromOtio(JSON.parse(toOtioString(p)));
  assert.deepEqual(back.tracks.map(t => [t.type, t.role ?? '']), [['text', 'captions'], ['text', ''], ['video', 'main']]);
  assert.deepEqual(validate(back), []);
  assert.equal(formatSrt(back).match(/第.句/g).join(), '第一句,第二句');
  back.tracks[1].role = 'captions2';
  assert.ok(validate(back).some(x => x.includes('role')));
});

test('字幕、文字、图片没有素材时间：左边往外拉、挪剪切点都不受入点限制，拉到前一段为止；视频照样受素材限制', () => {
  let p = createProject();
  p.media.m1 = { name: '口播', url: 'file:///x.mp4', duration: 600, video: true, audio: true, width: 1080, height: 1440 };
  p = apply(p, { type: 'add', item: { kind: 'video', media: 'm1', duration: 400, in: 10 }, track: 't1', at: 0 }).project;
  p = apply(p, { type: 'captions', items: [{ start: 0, end: 60, text: '一' }, { start: 150, end: 240, text: '二' }, { start: 240, end: 300, text: '三' }] }).project;
  const subs = () => p.tracks[0].items.map(c => [c.start, c.duration, c.in]);
  const [, b, c] = p.tracks[0].items.map(x => x.id);
  p = apply(p, { type: 'trim', id: b, edge: 'start', delta: -200 }).project;
  assert.deepEqual(subs(), [[0, 60, 0], [60, 180, 0], [240, 60, 0]]);
  p = apply(p, { type: 'roll', id: c, delta: -100 }).project;
  assert.deepEqual(subs(), [[0, 60, 0], [60, 80, 0], [140, 160, 0]]);
  const v = p.tracks.find(t => t.role === 'main').items[0].id;
  p = apply(p, { type: 'trim', id: v, edge: 'start', delta: -50 }).project;
  assert.deepEqual(p.tracks.find(t => t.role === 'main').items.map(x => [x.start, x.duration, x.in]), [[0, 410, 0]]);
});

// 素材的版本（降噪、抠像这些从原片做出来的）：换版本按各自从原片第几帧做起换算入点；从素材表去掉；去掉片段里的几截并合拢
function versioned() {
  const p = createProject({ width: 270, height: 360 });
  p.media.m1 = { name: '口播', url: 'file:///t/a.mp4', duration: 300, video: true, audio: true, width: 270, height: 360 };
  p.media.m2 = { name: '口播（降噪）', url: 'file:///t/a.wav', duration: 300, video: false, audio: true, from: 'm1', made: 'denoise-df3', label: '降噪' };
  p.media.m3 = { name: '口播（抠像）', url: 'file:///t/b.webm', duration: 100, video: true, audio: true, width: 270, height: 360, from: 'm1', offset: 50, made: 'matte-birefnet', label: '抠像' };
  p.media.m4 = { name: '别的', url: 'file:///t/c.mp4', duration: 300, video: true, audio: true, width: 270, height: 360 };
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { kind: 'video', start: 0, duration: 100, media: 'm1', in: 50, props: { beats: [60, 90] } }));
  return p;
}
const clipOf = (p, id) => p.tracks.flatMap(t => t.items).find(c => c.id === id);

test('换版本：视频片段选只有声音的版本是换声音（要跟画面从原片同一帧做起）；选抠像那份按它从原片第几帧做起换算入点、节拍跟着换算，对不上的换上的声音去掉；不是这个原片的、不够长的不让换', () => {
  let p = versioned();
  p.media.m6 = { name: '抠像（降噪）', url: 'file:///t/b.wav', duration: 100, video: false, audio: true, from: 'm3', made: 'denoise-df3', label: '降噪' };
  const id = p.tracks[0].items[0].id;
  assert.throws(() => apply(p, { type: 'version', id, media: 'm6' }), /对不上/);
  p = apply(p, { type: 'version', id, media: 'm2' }).project;
  assert.deepEqual([clipOf(p, id).media, clipOf(p, id).props.sound], ['m1', 'm2']);
  p = apply(p, { type: 'version', id, media: 'm3' }).project;
  assert.deepEqual([clipOf(p, id).media, clipOf(p, id).in, clipOf(p, id).props.sound, clipOf(p, id).props.beats], ['m3', 0, undefined, [10, 40]]);
  p = apply(p, { type: 'version', id, media: 'm6' }).project;
  assert.equal(clipOf(p, id).props.sound, 'm6');
  p = apply(p, { type: 'version', id, media: 'm1' }).project;
  assert.deepEqual([clipOf(p, id).media, clipOf(p, id).in, clipOf(p, id).props.sound, clipOf(p, id).props.beats], ['m1', 50, undefined, [60, 90]]);
  assert.throws(() => apply(p, { type: 'version', id, media: 'm4' }), /不是这个素材的版本/);
  p = apply(p, { type: 'slip', id, in: 0 }).project;
  assert.throws(() => apply(p, { type: 'version', id, media: 'm3' }), /不够长/);
  assert.deepEqual(check(p), []);
});

test('从素材表去掉：还在用的不让去；去掉中间那一份，从它做出来的改记成从原片做的（起点加上）', () => {
  let p = versioned();
  p.media.m5 = { name: '再做一次', url: 'file:///t/d.webm', duration: 50, video: true, audio: true, width: 270, height: 360, from: 'm3', offset: 20 };
  assert.throws(() => apply(p, { type: 'removeMedia', ids: ['m1'] }), /还在用/);
  p = apply(p, { type: 'removeMedia', ids: ['m3'] }).project;
  assert.equal(p.media.m3, undefined);
  assert.deepEqual([p.media.m5.from, p.media.m5.offset], ['m1', 70]);
  assert.deepEqual(check(p), []);
});

test('去掉片段里的几截：主轨磁吸开着整条合上，跟着它的字幕挪到对的地方、整个落在里面的删掉；音频轨只合这一段切出来的几截，同轨后面别的不动；不对的范围不收', () => {
  let p = versioned();
  const id = p.tracks[0].items[0].id;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 10, props: { text: '后' } }, newTrack: { type: 'text' }, at: 70 }).project;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 5, props: { text: '空' } }, track: p.tracks.find(t => t.type === 'text').id, at: 30 }).project;
  p = apply(p, { type: 'drop', id, ranges: [[10, 20], [25, 40]] }).project;
  const main = p.tracks.find(t => t.role === 'main').items.map(c => [c.start, c.duration, c.in]);
  assert.deepEqual(main, [[0, 10, 50], [10, 5, 70], [15, 60, 90]]);
  assert.deepEqual(p.tracks.filter(t => t.type === 'text').flatMap(t => t.items).map(c => [c.props.text, c.start]), [['后', 45]]);
  p = apply(p, { type: 'add', item: { kind: 'audio', media: 'm2', duration: 100 }, newTrack: { type: 'audio' }, at: 0 }).project;
  const audio = p.tracks.find(t => t.type === 'audio');
  p = apply(p, { type: 'add', item: { kind: 'audio', media: 'm2', duration: 20 }, track: audio.id, at: 200 }).project;
  const a = p.tracks.find(t => t.type === 'audio').items[0].id;
  p = apply(p, { type: 'drop', id: a, ranges: [[0, 5], [50, 80]] }).project;
  assert.deepEqual(p.tracks.find(t => t.type === 'audio').items.map(c => [c.start, c.duration, c.in]), [[0, 45, 5], [45, 20, 80], [200, 20, 0]]);
  for (const ranges of [[], [[5, 3]], [[0, 10], [5, 20]], [[0, 999]], [[0, 75]]]) assert.throws(() => apply(p, { type: 'drop', id, ranges }));
  assert.deepEqual(check(p), []);
});

test('去掉片段里的几截：从前面跨进那一截的字幕剪掉重叠的部分、还跟着左半；副轨上联动着主轨的音频去掉一截，后面那半挪过去不被拉回', () => {
  let p = versioned();
  const id = p.tracks[0].items[0].id;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 20, props: { text: '跨' } }, newTrack: { type: 'text' }, at: 5 }).project;
  p = apply(p, { type: 'drop', id, ranges: [[10, 30]] }).project;
  const t = p.tracks.find(x => x.type === 'text').items[0];
  assert.deepEqual([t.start, t.duration, t.link?.to], [5, 5, id]);
  p = apply(p, { type: 'add', item: { kind: 'audio', media: 'm2', duration: 40 }, newTrack: { type: 'audio' }, at: 20 }).project;
  const a = p.tracks.find(x => x.type === 'audio').items[0], under = p.tracks.find(x => x.role === 'main').items.find(c => c.start <= 20 && 20 < c.start + c.duration);
  a.link = { to: under.id, offset: 20 - under.start };
  p = apply(p, { type: 'drop', id: a.id, ranges: [[10, 20]] }).project;
  assert.deepEqual(p.tracks.find(x => x.type === 'audio').items.map(c => [c.start, c.duration, c.in]), [[20, 10, 0], [30, 20, 20]]);
  assert.deepEqual(check(p), []);
});

test('去掉片段里的几截：联动关着时字幕不动、不删', () => {
  let p = versioned();
  const id = p.tracks[0].items[0].id;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 5, props: { text: '里' } }, newTrack: { type: 'text' }, at: 12 }).project;
  p = apply(p, { type: 'add', item: { kind: 'text', duration: 10, props: { text: '后' } }, track: p.tracks.find(t => t.type === 'text').id, at: 70 }).project;
  p.settings.link = false;
  p = apply(p, { type: 'drop', id, ranges: [[10, 20], [25, 40]] }).project;
  assert.deepEqual(p.tracks.filter(t => t.type === 'text').flatMap(t => t.items).map(c => [c.props.text, c.start, c.duration]), [['里', 12, 5], ['后', 70, 10]]);
  assert.deepEqual(check(p), []);
});

test('改名前存的工程（metadata 键和文字片段的 generator_kind 还是旧名）读进来和新存的一样', () => {
  const fresh = toOtioString(threeClips());
  const old = fresh.replace(/"vibecut"/g, '"beeedit"').replace(/"VibecutText"/g, '"BeeEditText"');
  assert.ok(old.includes('"beeedit"') && old.includes('"BeeEditText"'));
  assert.deepEqual(fromOtio(old), fromOtio(fresh));
  assert.deepEqual(fromOtio(old), threeClips());
});
