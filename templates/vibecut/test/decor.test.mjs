// 贴在原片上的修饰（engine/DECOR.md）：轨迹跟着原片走、挡全才出片、贴图跟着剪；手机预览分段
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as D from '../engine/core/decor.mjs';
import { chunks, chunkContent } from '../engine/core/chunks.mjs';
import { check as invariants } from '../engine/core/invariants.mjs';
import { createProject } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { fromOtio, toOtio } from '../engine/core/otio.mjs';
import { carry } from '../engine/core/select.mjs';
import { frameLayers, geometry, totalFrames } from '../engine/core/render.mjs';
import { group, link, thin } from '../engine/core/tracks.mjs';
import { exportProject, lastOf, pickArgs, seekPoint, timesOf } from '../engine/tools/export.mjs';
import { coverBox, findFaces, setCover } from '../engine/tools/faces.mjs';
import { toolPath } from '../engine/tools/tool-dirs.mjs';
import { flatten } from '../engine/tools/graphics.mjs';
import { bakeCovers, checkCovers } from '../engine/tools/covers.mjs';
import { IS_WIN } from '../engine/tools/portable.mjs';
import { TRIES } from '../engine/tools/stall.mjs';
import { readDoc, writeDoc } from '../engine/store.mjs';

const run = promisify(execFile), json = v => JSON.parse(JSON.stringify(v));
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'decor-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };
const steps = (p, ...ops) => { let r; for (const op of ops) { r = apply(p, op); p = r.project; } return { p, r: r.result }; };
const clip = (p, id) => p.tracks.flatMap(t => t.items).find(c => c.id === id);
const film = (more = {}, id) => ({ type: 'addMedia', id, media: { name: '片', url: 'file:///a.mp4', duration: 900, video: true, audio: true, width: 400, height: 300, ...more } });
// 一段 0～300 帧的片子；脸在原片 100～200 帧，从左边走到右边
function base() {
  let { p, r: m } = steps(createProject({ width: 400, height: 300, fps: 30 }), film()), who, id;
  ({ p, r: id } = steps(p, { type: 'add', at: 0, item: { media: m, duration: 300 } }));
  ({ p, r: who } = steps(p, { type: 'person' }));
  ({ p } = steps(p, { type: 'faces', media: m, scanned: [[0, 330]], tracks: [{ who, runs: [[[100, 0.2, 0.5, 0.1, 0.2], [200, 0.8, 0.5, 0.1, 0.2]]] }] }));
  return { p, m, id, who };
}
const at = (p, f) => frameLayers(p, f).flatMap(l => l.covers.map(c => [l.id, c.kind, Math.round(c.x * 1000) / 1000]));

test('脸跟着原片走：切开、挪开、换入点、变速、放大以后，同一帧原片挡的是同一处；不用重找', () => {
  const { p, id, m } = base();
  assert.deepEqual([at(p, 99), at(p, 150)], [[], [[id, 'blur', 0.5]]]);
  let q = steps(p, { type: 'split', ids: [id], at: 140 }).p; const right = q.tracks[0].items[1];
  assert.deepEqual(at(q, 150), [[right.id, 'blur', 0.5]]);
  q = steps(p, { type: 'slip', id, in: 50 }).p; assert.deepEqual(at(q, 100), [[id, 'blur', 0.5]]);
  q = steps(p, { type: 'speed', id, value: 2 }).p; assert.deepEqual(at(q, 75), [[id, 'blur', 0.5]]);
  q = steps(p, { type: 'props', ids: [id], props: { transform: { x: 30, y: 0, scale: 2, rotation: 0 } } }).p; const l = frameLayers(q, 150)[0];
  assert.deepEqual([Math.round(l.cx + (l.covers[0].x - 0.5) * l.width), l.width], [230, 800]);
  q = steps(p, { type: 'freeze', id, at: 150 }).p; const still = q.tracks[0].items.find(c => c.freeze); assert.deepEqual(at(q, still.start + 60).map(x => x[2]), [0.5]);
  assert.deepEqual(invariants(q), []);
  assert.equal(D.decorProblem(p, clip(p, id)), '');
  q = steps(p, { type: 'slip', id, in: 200 }).p; assert.match(D.decorProblem(q, clip(q, id)), /还没找过脸/);
  void m;
});

test('存成 OTIO：读回来一样，格式写第 3 版（旧程序不许打开）；素材表被弄丢时认得出挡脸没了，不当成不用挡', () => {
  const { p } = base(), doc = json(toOtio(p));
  assert.equal(doc.metadata.vibecut.version, 3); assert.deepEqual(fromOtio(doc), p);
  assert.equal(toOtio(createProject()).metadata.vibecut.version, 1);
  doc.metadata.vibecut.media = {}; const q = fromOtio(doc), c = q.tracks[0].items[0]; assert.ok(D.decorOf(q, c.media).decorLost);
  assert.match(D.decorProblem(q, c), /丢了/); assert.match(D.decorProblem(fromOtio(json(toOtio(q))), c), /丢了/, '再存一趟也还记得');
});

test('怎么挡记在人身上：贴纸底下垫模糊、盖得住整张脸，用着的贴纸删不掉；认错的并到一起；重找只换找过的那截，手画的不动', () => {
  let { p, who, m, id } = base(), pic, other;
  ({ p, r: pic } = steps(p, { type: 'addMedia', media: { name: '贴纸', url: 'file:///s.png', duration: 0, video: true, audio: false, width: 100, height: 100 } }));
  p = steps(p, { type: 'person', id: who, name: '甲', cover: { kind: 'sticker', media: pic } }).p;
  const [under, top] = frameLayers(p, 150)[0].covers;
  assert.deepEqual([under.kind, top.kind], ['blur', 'sticker']); assert.ok(top.w * 400 >= 0.1 * 400 * 1.5 - 1e-9 && top.h * 300 >= 0.2 * 300 * 1.5 - 1e-9 && Math.abs(top.w * 400 - top.h * 300) < 1e-6);
  assert.throws(() => apply(p, { type: 'removeMedia', ids: [pic] }), /还在用/);
  assert.throws(() => apply(p, { type: 'person', id: who, cover: { kind: '别的' } }), /挡法只有/);
  ({ p, r: other } = steps(p, { type: 'person', name: '乙' }));
  p = steps(p, { type: 'faces', media: m, scanned: [], tracks: [{ who: other, hand: true, runs: [[[0, 0.1, 0.1, 0.1, 0.1], [300, 0.1, 0.1, 0.1, 0.1]]] }] }).p;
  p = steps(p, { type: 'faces', media: m, scanned: [[150, 400]], tracks: [] }).p;
  assert.deepEqual(p.media[m].faces.tracks.map(t => [t.who, t.runs[0][0][0], t.runs[0].at(-1)[0]]), [[who, 100, 149], [other, 0, 300]]); assert.deepEqual(p.media[m].faces.scanned, [[0, 400]]);
  p = steps(p, { type: 'who', person: other, to: who }).p; assert.deepEqual([Object.keys(p.people), invariants(p)], [[who], []]);
  p = steps(p, { type: 'person', id: who, cover: { kind: 'none' } }).p; assert.equal(D.needsCover(p, clip(p, id)), false);
});

test('原片上记着挡脸、还有版本靠着它：不许从素材表去掉；复制版本再贴回来，原片、脸、人、贴纸都跟着', () => {
  let { p, m, id, who } = base(), v, pic, r;
  ({ p, r: pic } = steps(p, { type: 'addMedia', media: { name: '贴纸', url: 'file:///s.png', duration: 0, video: true, audio: false, width: 100, height: 100 } }));
  p = steps(p, { type: 'person', id: who, cover: { kind: 'sticker', media: pic } }).p;
  ({ p, r: v } = steps(p, film({ url: 'file:///b.mp4', duration: 300, from: m, offset: 50 })));
  p = steps(p, { type: 'faces', media: m, scanned: [[330, 360]], tracks: [] }, { type: 'replace', id, media: v }).p; assert.deepEqual(at(p, 100)[0], [id, 'blur', 0.5]);
  assert.throws(() => apply(p, { type: 'removeMedia', ids: [m] }), /记着挡脸/);
  const had = carry(p, [clip(p, id)]); assert.deepEqual([Object.keys(had.media).sort(), Object.keys(had.people)], [[m, v, pic].sort(), [who]]);
  // 贴进一份什么都没有的工程：编号重新发，照样挡
  const items = [{ item: clip(p, id), track: 't1' }]; let q = createProject({ width: 400, height: 300, fps: 30 }); q = steps(q, { type: 'person', name: '别人', cover: { kind: 'none' } }, film({ url: 'file:///other.mp4' })).p;
  ({ p: q, r } = steps(q, { type: 'paste', at: 0, items, ...had })); assert.deepEqual([at(q, 100).map(x => x[1]), D.decorProblem(q, clip(q, r[0])), invariants(q)], [['blur', 'sticker'], '', []]);
  // 那边已经有同一个文件、没找过脸或者说了不挡：不沿用，另登记一份，那边原来的片段不动；再贴一次不再多登记；在同一份工程里贴的照旧用现在的
  for (const mark of [[], [{ type: 'faces', media: 'm1', scanned: [[0, 900]], tracks: [] }]]) {
    let o = steps(createProject({ width: 400, height: 300, fps: 30 }), film({}, 'm1'), { type: 'add', at: 0, item: { media: 'm1', duration: 60, in: 90 } }, ...mark).p; assert.ok(o.media.m1); const before = json(o.media.m1), n = Object.keys(o.media).length;
    ({ p: o, r } = steps(o, { type: 'paste', at: 60, items, ...had })); assert.deepEqual([D.needsCover(o, clip(o, r[0])), D.decorProblem(o, clip(o, r[0])), o.media.m1, invariants(o)], [true, '', before, []]); assert.equal(Object.keys(o.media).length, n + 3);
    const back = fromOtio(toOtio(o)), again = steps(o, { type: 'paste', at: 0, items, ...had }); assert.ok(D.needsCover(back, clip(back, r[0]))); assert.equal(Object.keys(again.p.media).length, n + 3); assert.ok(D.needsCover(again.p, clip(again.p, again.r[0])));
  }
  // 两边的人、贴纸编号碰巧一样，图不一样：贴过来的还是自己那张；再贴一次不再多登记
  const [one, two] = ['a', 'b'].map(n => steps(createProject({ width: 400, height: 300, fps: 30 }), film({}, 'm1'), { type: 'addMedia', id: 'm2', media: { url: `file:///${n}.png`, duration: 0, width: 100, height: 100 } }, { type: 'person', id: 'p3', cover: { kind: 'sticker', media: 'm2' } }, { type: 'add', at: 0, item: { media: 'm1', duration: 60 } }, { type: 'faces', media: 'm1', scanned: [[0, 90]], tracks: [{ who: 'p3', runs: [[[0, 0.5, 0.5, 0.1, 0.1], [50, 0.5, 0.5, 0.1, 0.1]]] }] }).p), src = one.tracks[0].items[0];
  let to = two; for (let i = 0; i < 2; i++) { ({ p: to, r } = steps(to, { type: 'paste', at: 0, items: [{ item: src, track: 't1' }], ...carry(one, [src]) })); assert.equal(to.media[D.clipCovers(to, clip(to, r[0]), clip(to, r[0]).start + 5).find(x => x.media).media].url, 'file:///a.png'); assert.equal(Object.keys(to.media).length, 4); }
  const off = steps(p, { type: 'person', id: who, cover: { kind: 'none' } }).p, mine = steps(off, { type: 'paste', at: 0, items, ...had, own: true }); assert.deepEqual([Object.keys(mine.p.media).length, D.needsCover(mine.p, clip(mine.p, mine.r[0]))], [Object.keys(p.media).length, false]);
  // 来处没带过来：当成记录丢了，不当成不用挡
  ({ p: q, r } = steps(createProject({ width: 400, height: 300, fps: 30 }), { type: 'paste', at: 0, items, media: { [v]: had.media[v] }, people: {} })); assert.match(D.decorProblem(q, clip(q, r[0])), /丢了/);
});

test('变速时照真放出来的那一帧挡，用到哪几帧算到最后半格；文件、工程帧率换过以后以前找的作废，手画的留着', () => {
  const { p, m, id, who } = base(), q = steps(p, { type: 'trim', id, edge: 'end', delta: 270 }, { type: 'speed', id, value: 20 }).p, c = clip(q, id);
  assert.deepEqual(D.coverFrames(q, c, 1), [28, 28.17, 29]); assert.deepEqual(D.coverFrames(p, clip(p, id), 7), [7]); assert.equal(D.usedRange(q, c)[1], Math.ceil((c.duration - 1) * 20 + 10));
  let x = steps(p, { type: 'faces', media: m, size: 10, scanned: [], tracks: [{ who, hand: true, runs: [[[0, 0.5, 0.5, 0.1, 0.1]]] }] }).p; x = steps(x, { type: 'faces', media: m, size: 11, scanned: [[0, 9]], tracks: [] }).p;
  assert.deepEqual([x.media[m].faces.scanned, x.media[m].faces.tracks.map(t => t.hand)], [[[0, 9]], [true]]);
  assert.match(D.decorProblem({ ...p, fps: 25 }, clip(p, id)), /帧率换过/);
});

test('用了挡脸的工程：看得见的画面都得找过脸，新加的、防抖出来的、贴在原片上的图也算；说了不用找的放行，再找过就收回；没用挡脸的不管', async t => {
  let { p, m, id } = base(), other, add, moved, arrow;
  ({ p, r: other } = steps(p, film({ name: '新加的', url: 'file:///new.mp4' }))); ({ p, r: add } = steps(p, { type: 'add', at: 300, item: { media: other, duration: 60 } }));
  const why = (q, c) => D.decorProblem(q, clip(q, c)); assert.deepEqual([why(p, id), /还没找过脸/.test(why(p, add))], ['', true]);
  await assert.rejects(checkCovers(p, x => x), /新加的」还没找过脸/); await checkCovers(steps(p, { type: 'toggleEnabled', ids: [add] }).p, x => x);
  let q = steps(p, { type: 'noFaces', media: other }).p; assert.equal(why(q, add), ''); assert.deepEqual([invariants(q), fromOtio(json(toOtio(q)))], [[], q]);
  assert.match(why(steps(q, { type: 'noFaces', media: other, value: false }).p, add), /还没找过脸/); assert.match(why(steps(q, { type: 'faces', media: other, scanned: [[0, 10]], tracks: [] }).p, add), /还没找过脸/, '找过了就照找过的范围算');
  // 防抖过的是另一份素材，早先做好、放在素材表里的也一样：原片找过脸不算它找过
  ({ p: q, r: moved } = steps(p, { type: 'delete', ids: [add] }, film({ url: 'file:///steady.mp4', duration: 300, made: 'steady-raft', was: { url: 'file:///a.mp4', in: 0 } }))); q = steps(q, { type: 'replace', id, media: moved, in: 0 }).p; assert.match(why(q, id), /还没找过脸/);
  // 原片说过不用找的，防抖出来的也不用；原片上手画着要挡的（车牌）就得重来
  let plain = steps(createProject({ width: 400, height: 300, fps: 30 }), { type: 'person' }, film({}, 'm1'), film({ url: 'file:///steady.mp4', was: { url: 'file:///a.mp4', in: 0 } }, 'm2'), { type: 'noFaces', media: 'm1' }), c; ({ p: plain, r: c } = steps(plain.p, { type: 'add', at: 0, item: { media: 'm2', duration: 60 } })); assert.equal(why(plain, c), '');
  const plate = steps(plain, { type: 'faces', media: 'm1', scanned: [], tracks: [{ who: 'p1', hand: true, runs: [[[0, 0.5, 0.5, 0.1, 0.1], [60, 0.5, 0.5, 0.1, 0.1]]] }] }).p; assert.match(why(plate, c), /还没找过脸/); q = steps(plate, { type: 'replace', id: c, media: 'm1', in: 0 }).p; assert.deepEqual([why(q, c), D.needsCover(q, clip(q, c))], ['', true], '不用找脸，画着的照样挡');
  // 贴在原片上的图；没用挡脸的工程一概不拦
  ({ p: q, r: arrow } = steps(p, { type: 'delete', ids: [add] }, { type: 'addMedia', media: { name: '箭头', url: 'file:///s.png', duration: 0, video: true, audio: false, width: 10, height: 10 } })); q = steps(q, { type: 'attach', media: m, item: { media: arrow, from: 0, to: 60, x: 0.5, y: 0.5, width: 0.1 } }).p;
  await assert.rejects(checkCovers(D.spread(q), x => x), /箭头」还没找过脸/); await checkCovers(D.spread(steps(q, { type: 'noFaces', media: arrow }).p), x => x);
  ({ p: q, r: add } = steps(createProject(), film({}, 'm1'), { type: 'add', at: 0, item: { media: 'm1', duration: 60 } })); assert.equal(why(q, add), '');
  // 命令行：给片段、素材编号都行，回还差哪几段
  const doc = path.join(await temp(t), 'a.otio'), cli = async (...a) => JSON.parse((await run(process.execPath, [fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url)), ...a], { env: { ...process.env, VIBECUT_GRACE_MS: '10' } })).stdout); await writeDoc(doc, p, { rev: null });
  const last = p.tracks[0].items.at(-1).id, got = await cli('no-faces', doc, last); assert.deepEqual([got.media, got.problems], [[other], []]); assert.deepEqual((await cli('no-faces', doc, other, '--undo')).problems.map(x => x.clip), [last]);
});

test('贴在原片上的图片：只在原片那几帧出现，跟着切、变速、缩放走；没有的工程原样回', () => {
  let { p, m, id } = base(), pic;
  assert.equal(D.spread(p), p);
  ({ p, r: pic } = steps(p, { type: 'addMedia', media: { name: '箭头', url: 'file:///s.png', duration: 0, video: true, audio: false, width: 100, height: 100 } }, ));
  p = steps(p, { type: 'attach', media: m, item: { media: pic, from: 60, to: 120, x: 0.75, y: 0.5, width: 0.1 } }).p;
  const see = q => D.spread(q).tracks.flatMap(t => t.items.filter(c => c.media === pic).map(c => { const g = geometry(q, c); return [c.start, c.duration, Math.round(g.cx), Math.round(g.width)]; }));
  assert.deepEqual(see(p), [[60, 60, 300, 40]]);
  assert.deepEqual(see(steps(p, { type: 'speed', id, value: 2 }).p), [[30, 30, 300, 40]]);
  assert.deepEqual(see(steps(p, { type: 'split', ids: [id], at: 90 }, { type: 'props', ids: [id], props: { transform: { x: 0, y: 0, scale: 0.5, rotation: 0 } } }).p), [[60, 30, 250, 20], [90, 30, 300, 40]]);
  assert.equal(D.spread(p), D.spread(p)); assert.deepEqual(fromOtio(json(toOtio(p))), p);
  assert.throws(() => apply(p, { type: 'removeMedia', ids: [pic] }), /还在用/);
});

test('连成轨迹：断一小会儿补上并放大、头尾多留；只闪一下拿不准的不要；很大却一直没把握的交给人看；两人交错不串', () => {
  const face = (x, more = {}) => ({ box: [x - 0.05, 0.4, 0.1, 0.2], score: 0.9, ...more }), F = (a, b, fn) => Array.from({ length: b - a }, (_, i) => ({ f: a + i, faces: fn(a + i) }));
  let [t, ...rest] = link(F(0, 90, f => (f < 30 || (f > 45 && f < 80) ? [face(0.3 + f * 0.002)] : [])), { fps: 30, range: [0, 90] });
  assert.equal(rest.length, 0); assert.deepEqual([t.runs[0][0][0], t.runs[0].at(-1)[0], t.weak], [0, 84, [[29, 46]]]);
  const mid = D.boxAt(t, 38); assert.ok(Math.abs(mid[0] - (0.3 + 0.076)) < 0.01 && mid[2] > 0.12);
  assert.equal(link([{ f: 0, faces: [face(0.5, { score: 0.6, box: [0.5, 0.5, 0.01, 0.02] })] }], { fps: 30, range: [0, 10] }).length, 0); assert.equal(link([{ f: 0, faces: [face(0.5, { score: 0.6 })] }], { fps: 30, range: [0, 10] })[0].maybe, true); assert.equal(link([{ f: 0, faces: [face(0.5, { score: 0.6, box: [0.5, 0.5, 0.05, 0.08] })] }], { fps: 30, range: [0, 1] })[0].maybe, undefined, '照片上有就算');
  assert.equal(link(F(0, 20, () => [face(0.5, { score: 0.62 })]), { fps: 30, range: [0, 20] })[0].maybe, true);
  const two = link(F(0, 61, f => [face(0.2 + f * 0.01), face(0.8 - f * 0.01, { box: [0.75 - f * 0.01, 0.62, 0.1, 0.2] })]), { fps: 30, range: [0, 61] });
  assert.equal(two.length, 2); assert.ok(two.every(x => x.seen === 61));
  assert.equal(thin(F(0, 50, () => 0).map(({ f }) => [f, f * 0.01, 0.5, 0.1, 0.1])).length, 2);
});

test('认人：像的归一起，同时出现的不是同一个，拿不到特征的各算各的，以前认过的接着用', () => {
  const v = (a, b) => { const n = Math.hypot(a, b); return [a / n, b / n]; }, T = (media, a, b, ...sigs) => ({ media, runs: [[[a, 0, 0, 1, 1], [b, 0, 0, 1, 1]]], sigs, seen: 9 });
  const who = group([T('m1', 0, 10, v(1, 0)), T('m1', 20, 30, v(1, 0.1)), T('m1', 5, 25, v(1, 0.05)), T('m2', 0, 9, v(0, 1)), T('m2', 0, 9)], [{ who: 'p7', sigs: [v(0.05, 1)] }]);
  assert.deepEqual(who[0], who[1]); assert.notDeepEqual(who[2], who[0]); assert.equal(who[3], 'p7'); assert.ok(who[4].fresh >= 0);
});

test('导出：手画的一块、贴纸真的盖住，别处不动；半速、定格、图片都对；没找全的不出片；一样的不重做', async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'), f = n => path.join(dir, n); await mkdir(path.dirname(doc));
  // 左半红右半绿，中间一条细白线，挡住就看不出白线
  const paint = ['-f', 'lavfi', '-i', 'color=red:s=400x300:r=30:d=4', '-vf', 'drawbox=x=200:w=200:h=300:color=lime:t=fill,drawbox=x=196:w=8:h=300:color=white:t=fill'];
  await run('ffmpeg', ['-v', 'error', ...paint, '-pix_fmt', 'yuv420p', '-g', '15', f('v.mp4')]); await run('ffmpeg', ['-v', 'error', ...paint, '-frames:v', '1', f('i.png')]); await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=60x60', '-frames:v', '1', f('s.png')]);
  let { p, r: v } = steps(createProject({ width: 400, height: 300, fps: 30 }), film({ url: `file://${f('v.mp4')}`, duration: 120, audio: false })), a, b, c, img;
  ({ p, r: img } = steps(p, film({ url: `file://${f('i.png')}`, duration: 0, audio: false })));
  ({ p, r: a } = steps(p, { type: 'add', at: 0, item: { media: v, duration: 60, speed: 0.5 } })); ({ p, r: b } = steps(p, { type: 'add', at: 60, item: { kind: 'image', media: img, duration: 30 } }));
  await writeDoc(doc, p, { rev: null });
  // 转了 45 度的画面上画一个正方形，不会变成一条线
  const turned = path.join(dir, 'project', 'b.otio'); await writeDoc(turned, steps(p, { type: 'props', ids: [a], props: { transform: { x: 0, y: 0, scale: 1, rotation: 45 } } }).p, { rev: null }); await coverBox(turned, a, { boxes: [{ x: 150, y: 100, w: 100, h: 100 }] });
  const k = (await readDoc(turned)).project.media[v].faces.tracks[0].runs[0][0]; assert.ok(Math.abs(k[3] * 400 - 141.4) < 1 && Math.abs(k[4] * 300 - 141.4) < 1);
  await coverBox(doc, a, { from: 0, to: 60, boxes: [{ x: 160, y: 100, w: 80, h: 80, at: 0 }, { x: 160, y: 200, w: 80, h: 80, at: 59 }] });
  const { who } = await coverBox(doc, b, { boxes: [{ x: 160, y: 100, w: 80, h: 80 }] });
  await assert.rejects(setCover(doc, '没这个人', 'blur'), /没有这个人/);
  await setCover(doc, who, 'sticker', { sticker: f('s.png'), addMedia: async file => { const now = await readDoc(doc), r = apply(now.project, { type: 'addMedia', media: { name: '贴', url: `file://${file}`, duration: 0, video: true, audio: false, width: 60, height: 60 } }); await writeDoc(doc, r.project, { rev: now.rev }); return r.result; } });
  await assert.rejects(flatten(doc, f('别的.otio')), /还没找过脸/);
  p = (await readDoc(doc)).project; await assert.rejects(exportProject(p, f('no.mp4'), { doc }), /还没找过脸/);
  p = steps(p, { type: 'faces', media: v, scanned: [[0, 120]], tracks: [] }, { type: 'faces', media: img, scanned: [[0, 1]], tracks: [] }).p;
  await exportProject(p, f('o.mp4'), { doc });
  const full = path.join(dir, 'project', 'c.otio'); await writeDoc(full, p, { rev: null }); await assert.rejects(flatten(full, f('别的.otio')), /会露出来/);
  const pixels = async (file, n) => { const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 }); return (x, y) => { const i = (y * 400 + x) * 3, [r, g, bl] = stdout.subarray(i, i + 3); return bl > 180 && r < 90 ? 'b' : r > 200 && g > 200 && bl > 180 ? 'w' : r > 180 && g < 90 ? 'r' : g > 180 && r < 90 ? 'g' : '~'; }; };
  let px = await pixels(f('o.mp4'), 2); assert.deepEqual([px(200, 140), px(200, 240), px(20, 140), px(380, 140)], ['~', 'w', 'r', 'g'], '开头挡上面那块');
  px = await pixels(f('o.mp4'), 57); assert.deepEqual([px(200, 80), px(200, 240)], ['w', '~'], '挪到下面了');
  px = await pixels(f('o.mp4'), 75); assert.deepEqual([px(200, 140), px(200, 20), px(20, 140)], ['b', 'w', 'r'], '图片上是贴纸');
  const cache = path.join(dir, 'project', '.cache', 'covers'), had = (await readdir(cache)).sort(); assert.equal(had.length, 2);
  await exportProject(steps(p, { type: 'props', ids: [a], props: { opacity: 1 } }).p, f('o2.mp4'), { doc }); assert.deepEqual((await readdir(cache)).sort(), had);
  void c;
});

test('手机预览分段：接起来一帧不少，每段接得上；改一处只重出那几段；前面剪短了后面的照用', async t => {
  const dir = await temp(t), src = path.join(dir, 'v.mp4'), cache = path.join(dir, 'chunks');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=400x300:r=30:d=40', '-f', 'lavfi', '-i', 'sine=d=40', '-pix_fmt', 'yuv420p', '-g', '30', src]);
  let { p, r: m } = steps(createProject({ width: 400, height: 300, fps: 30 }), film({ url: `file://${src}`, duration: 1200 }));
  for (let i = 0; i < 12; i++) p = steps(p, { type: 'add', at: totalFrames(p), item: { media: m, duration: 70, in: i * 90 } }).p;
  const plan = chunks(p); assert.equal(plan[0].from, 0); assert.ok(plan.length > 3 && plan.every((w, i) => w.to > w.from && (i ? w.from === plan[i - 1].to : true)) && plan.at(-1).to === totalFrames(p));
  const out = async (name, q, more = { chunks: cache }) => { const d = path.join(dir, name); await mkdir(d); await exportProject(q, path.join(d, 'index.m3u8'), { preview: true, ...more }); const { stdout } = await run('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', path.join(d, 'index.m3u8')]); assert.equal(parseInt(stdout, 10), totalFrames(q)); return path.join(d, 'index.m3u8'); };
  const one = await out('one', p), old = await out('old', p, {}), first = (await readdir(cache)).length; assert.equal(first, plan.length);
  const { stderr } = await run('ffmpeg', ['-v', 'info', '-i', one, '-i', old, '-lavfi', '[0:v]setpts=N/30/TB[a];[1:v]setpts=N/30/TB[b];[a][b]ssim', '-f', 'null', '-']); assert.ok(Number(/All:([\d.]+)/.exec(stderr)[1]) > 0.97, '跟整条出的是同样的画面');
  // 声音跟着画面分在每一段里（堆到末尾的话，放的时候要两头跳着取）
  const { stdout: list } = await run('ffprobe', ['-v', 'error', '-show_entries', 'packet=codec_type,dts_time', '-of', 'csv=p=0', one]), at = { video: 0, audio: 0 }; let gap = 0;
  for (const [kind, s] of list.trim().split('\n').map(l => l.split(','))) { if (Number.isFinite(Number(s))) at[kind] = Number(s); gap = Math.max(gap, Math.abs(at.video - at.audio)); }
  assert.ok(at.audio > 20 && gap < 3, `音画在文件里最多差 ${gap} 秒`);
  const id = p.tracks[0].items[1].id, q = steps(p, { type: 'trim', id, edge: 'end', delta: -20 }).p; await out('two', q); const added = (await readdir(cache)).length - first; assert.ok(added >= 1 && added <= 3 && added < plan.length / 2, `只重出附近几段，${plan.length} 段里出了 ${added}`);
  const key = w => JSON.stringify(chunkContent(q, w, x => x)); assert.notEqual(key({ from: 0, to: 30 }), key({ from: 1, to: 31 }));
});

const MODELS = existsSync(toolPath('faces/yunet.onnx')) && existsSync(toolPath('faces/sface.onnx')) && existsSync(toolPath('faces/ort-wasm-simd-threaded.wasm'));
test('找脸：没有脸的片子也记下找过哪些帧，画面比记的短一点照最后一帧算；短很多的不算找过；再跑只找新的', { skip: !MODELS && '这台机器没下找脸的模型' }, async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'), src = path.join(dir, 'v.mp4'); await mkdir(path.dirname(doc));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'gradients=s=320x240:r=30:d=2', '-pix_fmt', 'yuv420p', src]);
  const make = async (duration, use) => { let { p, r: m } = steps(createProject({ width: 320, height: 240, fps: 30 }), film({ url: `file://${src}`, duration, audio: false, width: 320, height: 240 })); p = steps(p, { type: 'add', at: 0, item: { media: m, duration: use } }).p; await writeDoc(doc, p, { rev: (await readDoc(doc).catch(() => null))?.rev ?? null }); return m; };
  let m = await make(65, 20); await findFaces(doc); const got = (await readDoc(doc)).project.media[m].faces; assert.deepEqual([got.scanned, got.tracks, got.fps, got.size > 0], [[[0, 50]], [], 30, true]);
  const now = await readDoc(doc); await writeDoc(doc, steps(now.project, { type: 'trim', id: now.project.tracks[0].items[0].id, edge: 'end', delta: -45 }).p, { rev: now.rev }); await findFaces(doc); assert.deepEqual((await readDoc(doc)).project.media[m].faces.scanned, [[0, 65]]);
  m = await make(200, 190); await assert.rejects(findFaces(doc), /画面只到第 2\.0 秒，应该有/); assert.equal((await readDoc(doc)).project.media[m].faces, undefined);
  // 文件尾巴没了、时长还写着完整的：解不够数，不当成找过
  const whole = path.join(dir, 'w.mp4'); await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=6', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', whole]);
  const bytes = await readFile(whole); await writeFile(src, bytes.subarray(0, Math.round(bytes.length * 0.45)));
  m = await make(180, 180); await assert.rejects(findFaces(doc), /只解出|解不出来/); assert.equal((await readDoc(doc)).project.media[m].faces, undefined);
});

// 每帧用 8 个黑白块写着自己是第几帧的素材；读出一条视频每一帧放的是第几帧
const numbered = (file, { rate = 24, seconds = 9, sound = 17 } = {}) => run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=black:s=400x80:r=${rate}:d=${seconds},format=gray,geq=lum='if(mod(floor(N/pow(2\\,floor(X/50)))\\,2)\\,235\\,16)'`, '-f', 'lavfi', '-i', `sine=d=${sound}`, '-pix_fmt', 'yuv420p', '-g', String(rate), file]);
const readNumbers = async file => { const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=400:80,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 }), n = stdout.length / 32000; return Array.from({ length: n }, (_, f) => Array.from({ length: 8 }, (_, b) => (stdout[f * 32000 + 40 * 400 + b * 50 + 25] > 125 ? 1 << b : 0)).reduce((x, y) => x + y, 0)); };

test('手机预览分段：素材帧率跟工程不一样、变速、画面比声音短，切在哪儿放的都是同一帧，不出黑', async t => {
  const dir = await temp(t); await numbered(path.join(dir, 'v.mp4')); await numbered(path.join(dir, 'v.webm'));
  for (const [speed, name] of [[1, 'v.mp4'], [1.1, 'v.mp4'], [0.7, 'v.mp4'], [1, 'v.webm'], [1.25, 'v.webm']]) {
    const src = path.join(dir, name);
    let { p, r: m } = steps(createProject({ width: 400, height: 80, fps: 30 }), film({ url: `file://${src}`, duration: 510, height: 80 })); p = steps(p, { type: 'add', at: 0, item: { media: m, duration: 370, in: 3, speed } }).p;
    const plan = chunks(p), d = path.join(dir, `o${speed}${name}`); assert.ok(plan.length >= 3); await mkdir(d); await exportProject(p, path.join(d, 'index.m3u8'), { preview: true, chunks: path.join(dir, 'c') });
    const got = await readNumbers(path.join(d, 'index.m3u8')), want = Array.from({ length: 370 }, (_, k) => Math.min(215, Math.ceil((3 + (k + 0.43) * speed) / 30 * 24 - 1e-6) - 1));   // 离这一刻最近的一帧，正好在中间的算前一帧
    const whole = path.join(dir, `w${speed}${name}.mp4`); await exportProject(p, whole); const full = await readNumbers(whole); assert.deepEqual(full.map((n, k) => (n === got[k] ? null : `${k}:${n}≠${got[k]}`)).filter(Boolean).slice(0, 12), [], `${name} ${speed} 倍，成片跟手机预览放的是同一帧`);
    assert.deepEqual(got.map((n, k) => (n === want[k] ? null : `${k}:${n}≠${want[k]}`)).filter(Boolean).slice(0, 12), [], `${name} ${speed} 倍，切在 ${plan.map(w => w.from)}`);
  }
});

test('快放：真放出来的那一帧上有脸就挡，不只看一段的两头', async t => {
  const pick = (k, speed, rate) => Math.ceil((k + 0.43) * speed / 30 * rate - 1e-6) - 1, shown = (s, rate) => Math.max(0, Math.ceil((s + 0.43) / 30 * rate - 1e-6) - 1);
  for (const speed of [0.5, 1, 1.25, 2, 3.3, 7, 20, 100]) for (const rate of [10, 24, 30, 60]) {
    const { p, r } = steps(createProject({ width: 400, height: 300, fps: 30 }), film({ duration: 9000 }, 'm1'), { type: 'add', at: 0, item: { media: 'm1', duration: 60, speed } }), c = clip(p, r);
    for (let k = 0; k < 60; k++) { const list = D.coverFrames(p, c, k), want = Math.max(0, pick(k, speed, rate)); assert.ok(shown(list[0], rate) <= want && want <= shown(list.at(-1), rate) && list.at(-1) - list[0] <= 1, `${speed} 倍、原片 ${rate} 帧，第 ${k} 帧`); const [from, to] = D.usedRange(p, c); assert.ok(from <= list[0] && to > list.at(-1)); }
  }
  // 真导出：20 倍速，脸只在第 0 帧真放出来的那一帧上
  const dir = await temp(t), src = path.join(dir, 'v.mp4'); await numbered(src);
  let { p, r: id } = steps(createProject({ width: 400, height: 80, fps: 30 }), film({ url: `file://${src}`, duration: 270, height: 80, audio: false }, 'm1'), { type: 'add', at: 0, item: { media: 'm1', duration: 12, speed: 20 } });
  await exportProject(p, path.join(dir, 'a.mp4')); const plain = await readNumbers(path.join(dir, 'a.mp4')); assert.deepEqual(plain, Array.from({ length: 12 }, (_, k) => pick(k, 20, 24)));
  p = steps(p, { type: 'faces', media: 'm1', scanned: [[0, 270]], tracks: [{ who: 'p1', runs: [[[8, 0.5, 0.5, 1, 1], [9, 0.5, 0.5, 1, 1]]] }] }).p; assert.ok(D.needsCover(p, clip(p, id)));
  await exportProject(p, path.join(dir, 'b.mp4'));
  const gray = async f => (await run('ffmpeg', ['-v', 'error', '-i', path.join(dir, f), '-vf', 'format=gray', '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 })).stdout, [x, y] = [await gray('a.mp4'), await gray('b.mp4')];
  const off = Array.from({ length: 12 }, (_, k) => { let n = 0; for (let i = k * 32000; i < (k + 1) * 32000; i++) n += Math.abs(x[i] - y[i]); return n / 32000; }); assert.ok(off[0] > 10 && off.slice(1).every(v => v < 3), off.map(v => v.toFixed(1)).join(' '));
});

test('取帧只有一套：匀的、录屏那种隔几秒才有一帧的，快放、慢放、定格放出来的，都落在找脸时那几帧里', async t => {
  const dir = await temp(t), even = path.join(dir, 'v.mp4'), gaps = path.join(dir, 'gaps.mp4'), far = path.join(dir, 'far.mp4'); await numbered(even);
  // 原片 60 帧、画面 62 帧就没了，声音还有：最后那张也要找过
  const tail = path.join(dir, 'tail.mp4'); await numbered(tail, { rate: 60, seconds: 62 / 60, sound: 1.5 });
  // 隔得有长有短：半秒左右一帧；中间四秒没有
  for (const [f, keep] of [[gaps, 'lt(mod(n\\,14)\\,2)'], [far, 'lt(n\\,60)+gt(n\\,150)']]) await run('ffmpeg', ['-v', 'error', '-i', even, '-an', '-vf', `select=${keep}`, '-fps_mode', 'vfr', '-g', '300', f]);
  await Promise.all([even, gaps, far, tail].map(async src => {
    const long = src === tail ? 45 : 260;
    const times = await timesOf(src); if (src !== tail) assert.equal(!!times, src !== even); const { input, filter } = pickArgs({ at: 0, frames: long, fps: 30, early: seekPoint(times, 0) }), scan = path.join(dir, `${path.basename(src)}.scan.mp4`);
    await run('ffmpeg', ['-v', 'error', ...input, '-i', src, '-vf', filter.join(','), '-an', '-frames:v', String(long), scan]); const seen = await readNumbers(scan); assert.equal(seen.length, long); if (src === tail) assert.equal(seen.at(-1), 61);
    for (const [at, speed, freeze] of src === tail ? [[0, 1], [20, 0.5], [31, 1], [0, 3], [31, 1, true]] : [[0, 20], [65, 7], [90, 0.4], [33, 1], [120, 100], [77, 1, true]]) {
      const { p, r } = steps(createProject({ width: 400, height: 80, fps: 30 }), film({ url: `file://${src}`, duration: long, height: 80, audio: false }, 'm1'), { type: 'add', at: 0, item: { media: 'm1', in: at, speed, ...(freeze ? { freeze } : {}), duration: freeze ? 5 : Math.min(40, Math.floor((Math.min(long, 255) - at) / speed)) } }), c = clip(p, r), out = path.join(dir, `${path.basename(src)}-${at}.mp4`);
      await exportProject(p, out); const got = await readNumbers(out); assert.equal(got.length, c.duration);
      got.forEach((n, k) => { const list = D.coverFrames(p, c, k).map(Math.floor); assert.ok(seen[list[0]] <= n && n <= seen[Math.min(seen.length - 1, list.at(-1))], `${path.basename(src)} 从 ${at} 起 ${freeze ? '定格' : `${speed} 倍`} 第 ${k} 帧放的是 ${n}，找脸时那里是 ${list.map(s => seen[s])}`); });
    }
  }));
});

test('入点落在最后一帧附近、画面放完以后：都停在最后一帧，不出黑', async t => {
  const dir = await temp(t), src = path.join(dir, 'v.mp4'); await numbered(src, { seconds: 25 / 24, sound: 2 });
  await Promise.all([28, 29, 30, 31, 32, 33, 45].flatMap(at => [[at, 1], [at, 0.3], [at, 1, true]]).map(async ([at, speed, freeze], i) => {
    const { p } = steps(createProject({ width: 400, height: 80, fps: 30 }), film({ url: `file://${src}`, duration: 60, height: 80 }, 'm1'), { type: 'add', at: 0, item: { media: 'm1', in: at, speed, ...(freeze ? { freeze } : {}), duration: 5 } }), out = path.join(dir, `${i}.mp4`);
    await exportProject(p, out); assert.deepEqual(await readNumbers(out), Array.from({ length: 5 }, (_, k) => Math.min(24, Math.ceil((at + (freeze ? 0 : k * speed) + 0.43 * (freeze ? 1 : speed)) / 30 * 24 - 1e-6) - 1)), `入点 ${at}，${freeze ? '定格' : `${speed} 倍`}`);
  }));
});

test('ffmpeg 卡住不动：挡脸、找脸都会停掉重来，一直卡就报错，不一直等', async t => {
  const dir = await temp(t), file = path.join(dir, 'v.mp4'), tried = []; await writeFile(file, 'x');
  const { p, id } = base(), hang = ['-e', 'setInterval(() => {}, 1000)'];   // 拿 Node 当 ffmpeg：起来以后什么也不出
  await assert.rejects(bakeCovers(p, path.join(dir, 'covers'), { windowArgs: () => { tried.push(1); return hang; }, file: () => file, seek: () => null, last: () => Infinity, ffmpeg: process.execPath, IS_709: [] }, { stall: 300 }), new RegExp(`${id}.*卡住不动，试了 ${TRIES} 遍`));
  assert.equal(tried.length, TRIES); assert.deepEqual(await readdir(path.join(dir, 'covers')), []);
  if (!MODELS || IS_WIN) return;   // 假的 ffmpeg 是带 #! 的脚本
  const src = path.join(dir, 's.mp4'), doc = path.join(dir, 'a.otio'), fake = path.join(dir, 'ffmpeg.mjs'); await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=30:d=1', src]);
  await writeDoc(doc, steps(createProject({ width: 64, height: 64, fps: 30 }), film({ url: `file://${src}`, duration: 30, width: 64, height: 64, audio: false }, 'm1'), { type: 'add', at: 0, item: { media: 'm1', duration: 30 } }).p, { rev: null });
  await writeFile(fake, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`); await chmod(fake, 0o755);
  const had = process.env.VIBECUT_FFMPEG; process.env.VIBECUT_FFMPEG = fake;
  try { await assert.rejects(findFaces(doc, [], { stall: 300 }), /找脸：ffmpeg 卡住不动/); } finally { if (had === undefined) delete process.env.VIBECUT_FFMPEG; else process.env.VIBECUT_FFMPEG = had; }
  assert.equal((await readDoc(doc)).project.media.m1.faces, undefined);
});

test('量画面放到第几秒：这一次没量成就报错，不记着，下一次照样量得出', async t => {
  const src = path.join(await temp(t), 'v.mp4'); await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=30:d=2', src]);
  const had = process.env.VIBECUT_FFPROBE; process.env.VIBECUT_FFPROBE = path.join(path.dirname(src), 'nope');
  try { await assert.rejects(lastOf(src), /ENOENT/); } finally { if (had === undefined) delete process.env.VIBECUT_FFPROBE; else process.env.VIBECUT_FFPROBE = had; }
  assert.equal(await lastOf(src), 2);
});
