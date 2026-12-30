// 成片分成哪几个镜头（core/shots.mjs）：手机预览进度条照着分段上色
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../engine/core/ops.mjs';
import { createProject, mainTrack } from '../engine/core/model.mjs';
import { shots } from '../engine/core/shots.mjs';

const media = (p, more) => { const r = apply(p, { type: 'addMedia', media: { name: 'v', duration: 9000, video: true, audio: false, width: 1080, height: 1440, ...more } }); return [r.project, r.result]; };
test('一条素材一个镜头：接着放的切口不算；上层盖住大半才算换，小图和抠出来的不算；没画面的地方空着', () => {
  let p = createProject({ width: 1080, height: 1440, fps: 30 }), a, b, small, matte;
  [p, a] = media(p, { url: 'file:///a.mp4' }); [p, b] = media(p, { url: 'file:///b.mp4' }); [p, small] = media(p, { url: 'file:///s.mp4', width: 1920, height: 300 }); [p, matte] = media(p, { url: 'file:///m.webm', alpha: true });
  const main = mainTrack(p), clip = (id, m, start, duration, from = 0, more = {}) => ({ id, kind: 'video', media: m, name: id, start, duration, in: from, speed: 1, enabled: true, props: {}, ...more });
  const view = (items, over = []) => shots({ ...p, tracks: [{ id: 'up', type: 'video', name: '', items: over }, { ...main, items }] }).map(s => [s.from, s.to]);
  assert.deepEqual(view([clip('1', a, 0, 60), clip('2', a, 60, 30, 60), clip('3', a, 90, 30, 300), clip('4', b, 120, 60)]), [[0, 90], [90, 120], [120, 180]], '切开接着放的是一个，跳了一截的是两个');
  assert.deepEqual(view([clip('1', a, 0, 60), clip('2', b, 90, 30)]), [[0, 60], [90, 120]], '中间空着');
  const base = [clip('1', a, 0, 120)];
  assert.deepEqual(view(base, [clip('o', b, 30, 30)]), [[0, 30], [30, 60], [60, 120]], '整屏配图盖上去算换');
  assert.deepEqual(view(base, [clip('o', small, 30, 30)]), [[0, 120]]);
  assert.deepEqual(view(base, [clip('o', matte, 30, 30)]), [[0, 120]]);
  assert.deepEqual(view(base, [clip('o', b, 30, 30, 0, { enabled: false })]), [[0, 120]]);
  assert.deepEqual(view([]), []);
});
