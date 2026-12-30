// 挡脸的那块稳不稳（core/decor.mjs 的 steadyBox、core/pixels.mjs 的贴纸边）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../engine/core/decor.mjs';
import { coverFrame } from '../engine/core/pixels.mjs';

// 一边走一边颤：位置每帧左右跳，大小隔几帧跳一成多，中间猛地跑一段
const noise = i => ((i * 7919) % 13) / 13 - 0.5, keys = Array.from({ length: 120 }, (_, i) => [i + 10, 0.3 + (i < 60 ? i * 0.002 : 0.12 + Math.min(1, (i - 60) / 12) * 0.25) + noise(i) * 0.008, 0.5 + noise(i + 5) * 0.012, 0.12 * (i % 9 < 4 ? 1 : 1.13), 0.09 * (i % 11 < 5 ? 1 : 1.17)]);
const holds = ([X, Y, W, H], [x, y, w, h]) => X - W / 2 <= x - w / 2 + 1e-9 && X + W / 2 >= x + w / 2 - 1e-9 && Y - H / 2 <= y - h / 2 + 1e-9 && Y + H / 2 >= y + h / 2 - 1e-9;

test('不抖、不忽大忽小，原来那帧的框总包得住；手画的照画的来，工程里记的不变', () => {
  const t = { id: 'f1', who: 'p1', runs: [keys] }, kept = structuredClone(t), got = keys.map(k => D.steadyBox(t, k[0]));
  const jerk = v => Math.max(...v.slice(2, 50).map((x, i) => Math.abs(x - 2 * v[i + 1] + v[i]))), step = v => Math.max(...v.slice(1).map((x, i) => Math.abs(Math.log(x / v[i]))));
  for (const k of [0, 1]) { const now = jerk(got.map(b => b[k])), was = jerk(keys.map(b => b[k + 1])); assert.ok(now < was / 8, `不颤：${was} → ${now}`); }
  assert.ok(step(got.slice(0, 40).map(b => b[2])) < 0.01 && step(got.map(b => b[3])) < 0.03, '一帧里大小不跳');
  for (const [i, k] of keys.entries()) assert.ok(holds(got[i], k.slice(1)), `第 ${i} 帧包得住`);
  assert.equal(D.steadyBox(t, 9.9), null); assert.equal(D.steadyBox(t, 130), null); assert.ok(D.steadyBox(t, 129.5)); assert.deepEqual(t, kept);
  assert.deepEqual(D.steadyBox({ ...t, hand: true }, 12.5), D.boxAt(t, 12.5));
});

test('匀速走的不慢半拍，头尾不往里缩，大小不变；一张图也行；换了帧率照新的算', () => {
  const line = { id: 'f2', who: 'p1', runs: [[[0, 0.2, 0.5, 0.1, 0.2], [60, 0.8, 0.5, 0.1, 0.2]]] }, near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  for (const s of [0, 1, 30, 30.5, 59, 60, 60.5]) assert.ok(near(D.steadyBox(line, s), D.boxAt(line, s)), `第 ${s} 帧`);
  assert.ok(near(D.steadyBox({ id: 'f3', runs: [[[0, 0.5, 0.5, 0.1, 0.1]]] }, 0), [0.5, 0.5, 0.1, 0.1]));
  const t = { id: 'f1', runs: [keys] }; assert.notDeepEqual(D.steadyBox(t, 40, 30), D.steadyBox(t, 40, 60));
});

test('真去挡的那几块走平滑过的：模糊、马赛克、贴纸都包得住放大以后的原框', () => {
  const m = { width: 1080, height: 1920, faces: { fps: 30, tracks: [{ id: 'f1', who: 'p1', runs: [keys] }] } };
  for (const kind of ['blur', 'mosaic', 'sticker']) {
    const p = { fps: 30, people: { p1: { cover: { kind, media: 's' } } }, media: { a: m, s: { width: 300, height: 400 } } };
    for (const [f, x, y, w, h] of keys) { const c = D.coversAt(p, m, f).at(-1); assert.equal(c.kind, kind); assert.ok(holds([c.x, c.y, c.w, c.h], [x, y, w * D.COVER_SCALE, h * D.COVER_SCALE]), `${kind} 第 ${f} 帧`); }
  }
});

test('贴纸慢慢挪：边上按盖住多少算，不一格一格地跳', () => {
  const W = 64, H = 64, pic = { width: 20, height: 20, data: new Uint8ClampedArray(1600).fill(255) };
  const middle = dx => { const b = new Uint8Array(W * H * 3 / 2).fill(16); coverFrame(b, W, H, [{ kind: 'sticker', media: 'm', x: (30 + dx) / W, y: 0.5, w: 20 / W, h: 20 / H }], new Map([['m', pic]])); let sum = 0, at = 0; for (let x = 0; x < W; x++) { const v = b[32 * W + x] - 16; sum += v; at += v * (x + 0.5); } return at / sum; };
  for (let i = 0; i <= 10; i++) assert.ok(Math.abs(middle(i / 10) - (30 + i / 10)) < 0.03, `挪 ${i / 10} 像素，画出来在 ${middle(i / 10)}`);
});
