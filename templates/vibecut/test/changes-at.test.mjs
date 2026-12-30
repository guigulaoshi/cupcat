// 说了几条批注就标几处（core/changes.mjs 的 changesAt）：照旧的一版上说的时间，找到新的一版里改的那一处
import test from 'node:test';
import assert from 'node:assert/strict';
import { changes, changesAt } from '../engine/core/changes.mjs';
import { createProject, mainTrack } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';

// 十个 3 秒的镜头，各放一份素材；edit 改几处
function film(edit = x => x) {
  let p = createProject({ width: 100, height: 100, fps: 30 });
  for (let i = 1; i <= 14; i++) p = apply(p, { type: 'addMedia', id: `m${i}`, media: { name: `片${i}`, url: `file:///${i}.mp4`, duration: 900, video: true, audio: false, width: 100, height: 100 } }).project;
  const list = edit(Array.from({ length: 10 }, (_, i) => ({ media: `m${i + 1}`, long: 90 }))); let at = 0;
  mainTrack(p).items = list.map((x, i) => { const c = { id: `c${100 + i}`, kind: 'video', name: '', start: at, duration: x.long, media: x.media, in: 0, speed: 1, enabled: true, props: {}, markers: [], extra: {} }; at += x.long; return c; });
  return p;
}
test('说了三条只标三处：顺带改的不标；前面长了后面的跟着挪；两条说的同一处并成一处；没找到改动的标在说的那一刻', () => {
  const before = film(), after = film(l => { l[1] = { media: 'm11', long: 120 }; l[4].media = 'm12'; l[7].media = 'm13'; l[9].media = 'm14'; return l; }), list = changes(before, after);
  assert.equal(list.length, 4);
  const say = notes => changesAt(list, notes.map(([sec, text]) => ({ at: sec * 30, text })), after).map(c => [c.from / 30, c.to / 30, c.notes, !!c.text]);
  assert.deepEqual(say([[4, '换这个'], [13, '换海边'], [22, '换掉']]), [[3, 7, ['换这个'], true], [13, 16, ['换海边'], true], [22, 25, ['换掉'], true]]);
  assert.deepEqual(say([[4, '甲'], [5, '乙']]), [[3, 7, ['甲', '乙'], true]]);
  assert.deepEqual(say([[11, '早说了一点']]), [[13, 16, ['早说了一点'], true]], '三秒里最近的');
  assert.deepEqual(changesAt(list.slice(0, 1), [{ at: 600, text: '声音大点' }], after).map(c => [c.from, c.to, c.notes, c.text]), [[630, 630, ['声音大点'], '']], '前面长了一秒，跟着往后挪');
  assert.deepEqual(changesAt([], [{ at: 60, text: '没改' }], after).map(c => [c.from, c.to]), [[60, 60]]);
});
