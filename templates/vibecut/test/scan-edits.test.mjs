// 去掉原素材后版本不散、换过素材的照新的存、别家工程里重复的编号和先见音轨的视频
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, rootOf, offsetOf } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { toOtio, fromOtio } from '../engine/core/otio.mjs';

const media = (extra = {}) => ({ name: 'm', url: 'file:///a.mp4', duration: 90, video: true, audio: true, width: 0, height: 0, ...extra });

test('去掉原素材：从它做出来的几个还算同一个素材的版本，对位不变', () => {
  const p = createProject();
  p.media = { m1: media(), m2: media({ from: 'm1', offset: 10 }), m3: media({ from: 'm1', offset: 25 }) };
  const next = apply(p, { type: 'removeMedia', ids: ['m1'] }).project;
  assert.equal(rootOf(next, 'm3'), 'm2');
  assert.equal(offsetOf(next, 'm3'), 15);
});

test('别家工程：复制出来的重复编号另编；同一个文件先在音轨见到，画面轨道用上就算有画面', () => {
  const range = { start_time: { value: 0, rate: 30 }, duration: { value: 30, rate: 30 } };
  const clip = () => ({ OTIO_SCHEMA: 'Clip.2', name: 'a', source_range: range, metadata: { vibecut: { id: 'c9' } }, media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///x.mp4', available_range: range } }, active_media_reference_key: 'DEFAULT_MEDIA' });
  const track = (kind, children) => ({ OTIO_SCHEMA: 'Track.1', kind, name: '', children });
  const p = fromOtio({ OTIO_SCHEMA: 'Timeline.1', name: 't', tracks: { OTIO_SCHEMA: 'Stack.1', children: [track('Video', [clip(), clip()]), track('Audio', [clip()])] } });
  const items = p.tracks.flatMap(t => t.items);
  assert.equal(new Set(items.map(c => c.id)).size, items.length);
  assert.deepEqual(Object.values(p.media).map(m => m.video), [true]);
});

test('换过素材的片段照新素材存，不再写原来那种引用', () => {
  const p = createProject();
  p.media = { m1: media() };
  p.tracks[0].items.push({ id: 'c1', kind: 'video', name: '', start: 0, duration: 30, media: 'm1', in: 0, speed: 1, enabled: true, props: {}, markers: [], extra: { ref: { OTIO_SCHEMA: 'ImageSequenceReference.1' } } });
  const saved = JSON.stringify(toOtio(p));
  assert.ok(saved.includes('ExternalReference'));
  assert.ok(!saved.includes('ImageSequenceReference'));
});
