// 剪辑的导出：三个纯色工程导出成片，抽帧看颜色、量音高、看时长和音视频轨，对得上工程才算对。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { colorAt, colorIn, levelAt, nearest, pitchAt, probe, whiteIn } from '../../../vibecut/engine/tools/media.mjs';
import { frameLayers } from '../../../vibecut/engine/core/render.mjs';
import { exportProject } from '../../../vibecut/engine/tools/export.mjs';
import { cuts, pip, speedFreeze, oddCuts, still, captions, audioMain, manyCaptions, fades, CAPTION, TOP_CAPTION, PIP_CENTER, PIP_CORNER } from './engine-solid.mjs';

const near = (hz, want) => Math.abs(hz - want) < 20;

async function exported(make, check) {
  const dir = await mkdtemp(path.join(tmpdir(), 'engine-export-'));
  try {
    const p = await make(dir), out = path.join(dir, 'out.mp4');
    let last = 0;
    await exportProject(p, out, { progress: f => { last = f; } });
    assert.equal(last, 1);
    await check(out, p);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('单轨剪接：红、绿、蓝各一秒，声音跟着画面换，成片 3 秒、H.264 加 AAC、画幅照工程', () => exported(cuts, async out => {
  for (const [t, color, hz] of [[.5, 'red', 440], [1.5, 'green', 660], [2.5, 'blue', 880]]) {
    assert.equal(nearest(await colorAt(out, t)), color, `${t} 秒`);
    assert.ok(near(await pitchAt(out, t - .1), hz), `${t} 秒的音高`);
  }
  const info = await probe(out);
  assert.ok(Math.abs(info.seconds - 3) < .1, String(info.seconds));
  const v = info.streams.find(s => s.type === 'video');
  assert.deepEqual([v.codec, v.width, v.height, v.fps], ['h264', 270, 360, '30/1']);
  assert.equal(info.streams.find(s => s.type === 'audio').codec, 'aac');
}));

test('视频轨：缩小、挪开的红块盖在蓝的主轨上，只在它那一秒；隐藏的轨道不画，静音的轨道不出声', () => exported(pip, async out => {
  assert.equal(nearest(await colorIn(out, .2, PIP_CENTER)), 'blue');
  assert.equal(nearest(await colorIn(out, 1, PIP_CENTER)), 'red');
  assert.equal(nearest(await colorIn(out, 1, PIP_CORNER)), 'blue');
  assert.equal(nearest(await colorIn(out, 1.8, PIP_CENTER)), 'blue');
  assert.ok(near(await pitchAt(out, .9), 880));
}));

test('变速、定格、多轨声音：2 倍速的音高不变，定格那一秒画面停在取的那一帧、没有原声，只有音频轨的声音', () => exported(speedFreeze, async out => {
  assert.equal(nearest(await colorAt(out, .3)), 'green');
  assert.equal(nearest(await colorAt(out, .75)), 'cyan');
  assert.ok(near(await pitchAt(out, .4), 440));
  assert.equal(nearest(await colorAt(out, 1.2)), 'magenta');
  assert.equal(nearest(await colorAt(out, 1.8)), 'magenta');
  assert.ok(near(await pitchAt(out, 1.4), 880));
  const info = await probe(out);
  assert.ok(Math.abs(info.seconds - 2) < .1, String(info.seconds));
}));

test('剪切点不在整秒上：每一段从它的第一帧起、到最后一帧止，跟核心库算的一帧不差', () => exported(oddCuts, async (out, p) => {
  const colorOf = f => p.media[frameLayers(p, f).at(-1).media].name;
  for (const f of [6, 7, 9, 10, 22, 23, 29]) assert.equal(nearest(await colorAt(out, Math.max(0, (f - .2) / p.fps))), colorOf(f), `第 ${f} 帧`);
}));

test('图片片段：在视频轨上盖住主轨，只在它那几帧', () => exported(still, async out => {
  assert.equal(nearest(await colorAt(out, .1)), 'red');
  assert.equal(nearest(await colorAt(out, .5)), 'green');
  assert.equal(nearest(await colorAt(out, .9)), 'red');
}));

test('字幕：成片里只有字幕那几帧画面下方有白字（后台 Chrome 画的透明图叠上去），前后没有', () => exported(captions, async out => {
  const at = f => Math.max(0, (f - .2) / 30);
  for (const f of [5, 9, 50, 55]) assert.equal(await whiteIn(out, at(f), CAPTION), 0, `第 ${f} 帧不该有字`);
  for (const f of [10, 25, 39, 40, 49]) assert.ok(await whiteIn(out, at(f), CAPTION) > .03, `第 ${f} 帧该有字`);
  assert.equal(nearest(await colorIn(out, at(25), { x: 10, y: 10, w: 20, h: 20 })), 'blue');
}));

test('音频当主轨：没有画面的地方是黑的，上面视频轨的画面照样叠出来，主轨两段音频一段接一段', () => exported(audioMain, async out => {
  for (const [t, color] of [[.2, 'black'], [1, 'red'], [1.8, 'black']]) assert.equal(nearest(await colorAt(out, t)), color, `${t} 秒`);
  assert.ok(near(await pitchAt(out, .4), 660));
  assert.ok(near(await pitchAt(out, 1.4), 440));
  assert.ok(Math.abs((await probe(out)).seconds - 2) < .1);
}));

test('很多条字幕：每条从它那一帧起、到它最后一帧止，一帧不差；两条文字轨叠着都画出来（每条文字轨只占一个输入）', () => exported(manyCaptions, async out => {
  const at = f => Math.max(0, (f - .2) / 30);
  for (const f of [0, 1, 40, 41, 116, 117]) assert.ok(await whiteIn(out, at(f), CAPTION) > .03, `第 ${f} 帧该有字`);
  for (const f of [2, 3, 42, 43, 118, 119]) assert.equal(await whiteIn(out, at(f), CAPTION), 0, `第 ${f} 帧不该有字`);
  for (const f of [3, 60, 119]) assert.ok(await whiteIn(out, at(f), TOP_CAPTION) > .03, `第 ${f} 帧上面该有字`);
}));

test('音量和淡入淡出：中间那一秒是原声的一半响，淡入、淡出到一半再减一半，开头结尾几乎没声', () => exported(fades, async (out, p) => {
  const at = t => levelAt(out, t - .025), src = await levelAt(fileURLToPath(p.media.m1.url), 1.475);
  const flat = await at(1.5);
  assert.ok(Math.abs(flat / src - .5) < .05, `音量 ${flat / src}`);
  assert.ok(await at(.05) < flat * .15, '开头');
  assert.ok(Math.abs(await at(.5) / flat - .5) < .1, '淡入一半');
  assert.ok(Math.abs(await at(2.5) / flat - .5) < .1, '淡出一半');
  assert.ok(await at(2.95) < flat * .15, '结尾');
}));

// 一个音频素材的工程：主轨一段，从素材头用到 seconds 秒
async function soundOnly(dir, file, seconds, extra = {}) {
  const { createProject, makeItem } = await import('../../../vibecut/engine/core/model.mjs');
  const p = createProject({ name: '声音', width: 270, height: 360 });
  p.media.m1 = { name: 's', url: pathToFileURL(file).href, duration: seconds * 30, video: false, audio: true, width: 0, height: 0, ...extra };
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { kind: 'audio', start: 0, duration: seconds * 30, media: 'm1' }));
  return p;
}
const ff = args => new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', ...args], e => e ? reject(e) : resolve()));

test('四声道素材只有后面两个声道有声：导出照样有声音（不丢声道）', () => exported(async dir => {
  const file = path.join(dir, 'quad.wav');
  await ff(['-f', 'lavfi', '-i', 'sine=f=440:d=2', '-filter_complex', '[0]pan=quad|FL=0*c0|FR=0*c0|BL=c0|BR=c0', file]);
  return soundOnly(dir, file, 2, { channels: 4 });
}, async out => assert.ok(await levelAt(out, 1) > .05)));

test('声音比画面晚开头的视频：导出的声音跟素材里的时间对得上（前面补静音）', () => exported(async dir => {
  const file = path.join(dir, 'late.mp4');
  // 声音从素材第 0.5 秒才开始；声音里第 0.5 秒起响，也就是素材第 1 秒起响
  await ff(['-f', 'lavfi', '-i', 'color=red:s=270x360:r=30:d=2', '-itsoffset', '0.5', '-f', 'lavfi', '-i', 'aevalsrc=if(gte(t\\,0.5)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  const p = await soundOnly(dir, file, 2);
  Object.assign(p.media.m1, { video: true, width: 270, height: 360 });
  p.tracks[0].items[0].kind = 'video';
  return p;
}, async out => {
  assert.ok(await levelAt(out, .8) < .01, '素材第 0.8 秒还没响');
  assert.ok(await levelAt(out, 1.2) > .05, '素材第 1.2 秒响了');
}));
