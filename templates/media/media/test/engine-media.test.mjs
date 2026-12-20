// 剪辑的验片工具自己先验对：生成的纯色素材，抽出来的颜色、量出来的音高、时长和音视频轨都对得上。以后验成片靠这几样。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { solid, colorAt, nearest, pitchAt, probe } from '../../../vibecut/engine/tools/media.mjs';

test('纯色测试素材：红 1 秒带 440 Hz、蓝 2 秒带 880 Hz；颜色、音高、时长、音视频轨都量得对', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'engine-media-'));
  try {
    const red = await solid({ dir, color: 'red', seconds: 1, hz: 440, width: 320, height: 240 });
    const blue = await solid({ dir, color: 'blue', seconds: 2, hz: 880, width: 320, height: 240 });
    assert.equal(nearest(await colorAt(red, .5)), 'red');
    assert.equal(nearest(await colorAt(blue, 1.5)), 'blue');
    assert.ok(Math.abs(await pitchAt(red, .3) - 440) < 15);
    assert.ok(Math.abs(await pitchAt(blue, 1) - 880) < 15);
    const info = await probe(blue);
    assert.ok(Math.abs(info.seconds - 2) < .1, String(info.seconds));
    assert.deepEqual(info.streams.map(s => s.type).sort(), ['audio', 'video']);
    assert.equal(info.streams.find(s => s.type === 'video').width, 320);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
