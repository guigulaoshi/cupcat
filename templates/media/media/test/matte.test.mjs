import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { venvPython } from '../lib/portable.mjs';
import { createMatte } from '../live/matte.mjs';
import { until } from './until.mjs';

// 假的 Python 进程：记下怎么起的，测试往它的标准输出里写报告、让它退出
function fakeSpawn() {
  const runs = [];
  const spawnImpl = (cmd, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stdout.setEncoding = () => {}; p.stderr = new EventEmitter(); p.killed = false;
    p.kill = () => { p.killed = true; queueMicrotask(() => p.emit('exit', 0)); };
    p.say = obj => p.stdout.emit('data', JSON.stringify(obj) + '\n');
    runs.push({ cmd, args, p }); return p;
  };
  return { runs, spawnImpl };
}
async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'matte-'));
  await mkdir(path.join(dir, 'venv', 'bin'), { recursive: true }); await mkdir(path.join(dir, 'dl', 'rvm'), { recursive: true });
  await mkdir(path.dirname(venvPython(path.join(dir, 'venv'))), { recursive: true }); await writeFile(venvPython(path.join(dir, 'venv')), ''); await writeFile(path.join(dir, 'dl', 'rvm_mobilenetv3.pth'), ''); await writeFile(path.join(dir, 'matte.py'), '');
  return dir;
}
// 手动的定时：记下要隔多久做什么，测试说放才放
function manualTimers() {
  const due = [];
  return { due, later: (f, ms) => { const t = { f, ms }; due.push(t); return t; }, cancel: t => { const i = due.indexOf(t); if (i >= 0) due.splice(i, 1); }, fire: () => due.splice(0).forEach(t => t.f()) };
}

test('RVM 抠像器：照摄像头起、读帧率、换摄像头重起、崩了重起、不用就停', async () => {
  const dir = await setup(), { runs, spawnImpl } = fakeSpawn();
  let t = 1000;
  const timers = manualTimers();
  const m = createMatte({ dir, script: path.join(dir, 'matte.py'), spawnImpl, now: () => t, backoff: [10], later: timers.later, cancel: timers.cancel });
  m.use({ id: 'cam-1', name: '罗技', server: '自媒体抠像' });
  await until(() => runs.length === 1, '起了一个');   // 起之前要先查本机装没装好（读文件），查完才起
  assert.deepEqual(runs[0].args.slice(-6), ['--name', '自媒体抠像', '--device-id', 'cam-1', '--device-name', '罗技'], '带着摄像头编号和名字');
  assert.equal(m.healthy(), false, '还没报帧率：不算在送');
  runs[0].p.say({ camera: '罗技' }); runs[0].p.say({ fps: 29.5, ms: 21 });
  assert.equal(m.healthy(), true, '报了像样的帧率：在送');
  assert.deepEqual([m.status().fps, m.status().camera], [29.5, '罗技']);
  t += 7000; assert.equal(m.healthy(), false, '7 秒没报：不算在送');
  // 同一个摄像头：use 当场比对、当场返回，不会再去起
  m.use({ id: 'cam-1', name: '罗技', server: '自媒体抠像' }); assert.equal(m.status().running, true); assert.equal(runs[0].p.killed, false, '同一个摄像头不重起');
  m.use({ id: 'cam-2', name: '大疆', server: '自媒体抠像' });
  assert.equal(runs[0].p.killed, true, '换摄像头：旧的停掉');
  await until(() => runs.length === 2, '新的起来');
  runs[1].p.emit('exit', 1);
  assert.deepEqual([timers.due.length, timers.due[0]?.ms, runs.length], [1, 10, 2], '崩了：照退避隔 10 毫秒排一次重起，还没起');
  timers.fire();
  await until(() => runs.length === 3, '崩了自己重起');
  m.use(null); assert.equal(runs[2].p.killed, true, '不要了就停'); assert.equal(m.status().running, false);
  m.close(); await rm(dir, { recursive: true, force: true });
});

test('RVM 抠像器：本机没装好（缺 Python 环境或模型）不起，写明原因', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'matte-')), { runs, spawnImpl } = fakeSpawn();
  const m = createMatte({ dir, script: path.join(dir, 'matte.py'), spawnImpl });
  m.use({ id: 'cam-1' });
  await until(() => m.status().error, '查完本机装没装好');
  assert.equal(runs.length, 0); assert.match(m.status().error, /没装好/);
  m.close(); await rm(dir, { recursive: true, force: true });
});

test('认得出抠像遮罩全黑全透明（有尺寸、画面却全是 0，人会被整个抠没）', async () => {
  const { blankPng } = await import('../live/obs.mjs');
  const { deflateSync } = await import('node:zlib');
  const png = (w, h, fill) => {
    const crc = b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 255] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([y % 2]), Buffer.alloc(w * 4, fill)])));   // 有的行用过滤 1：过滤字节不算画面
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  };
  assert.equal(blankPng(png(32, 18, 0)), true, '全 0：收不到画面');
  assert.equal(blankPng(png(32, 18, 7)), false, '有画面');
});

test('自动取景量人在哪（抠像后人要铺满画面、下边接住画框）：从带透明度的小图里量出人的上下左右', async () => {
  const { pngAlpha, personBox } = await import('../live/obs.mjs');
  const { deflateSync } = await import('node:zlib');
  const crc = b => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 255] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const W = 40, H = 30, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  // 人在 x 10–29、y 6–29（贴着底边）；有的行用 Sub 过滤
  const rows = []; for (let y = 0; y < H; y++) { const px = Buffer.alloc(W * 4); for (let x = 0; x < W; x++) if (x >= 10 && x < 30 && y >= 6) px[x * 4 + 3] = 255; if (y % 2) { const f = Buffer.alloc(W * 4); for (let i = 0; i < f.length; i++) f[i] = (px[i] - (i >= 4 ? px[i - 4] : 0)) & 255; rows.push(Buffer.from([1]), f); } else rows.push(Buffer.from([0]), px); }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  const box = personBox(pngAlpha(png));
  assert.deepEqual(box, { left: .25, right: .75, top: .2, bottom: 1 });
  assert.deepEqual(personBox(pngAlpha(png), true), { left: .25, right: .75, top: 0, bottom: .8 }, '上下反着的图（Syphon）翻回来');
});

test('抠像器起不来（只发 error）：记成没在跑、过一会儿再试，不让服务退出', async () => {
  const dir = await setup(), f = fakeSpawn(), timers = manualTimers();
  const matte = createMatte({ dir, script: path.join(dir, 'matte.py'), spawnImpl: f.spawnImpl, later: timers.later, cancel: timers.cancel });
  matte.use({ id: 'cam' });
  await until(() => f.runs.length === 1, '起进程');
  f.runs[0].p.emit('error', new Error('EACCES'));
  assert.equal(matte.status().running, false);
  assert.equal(timers.due.length, 1);
  matte.close();
  await rm(dir, { recursive: true, force: true });
});
