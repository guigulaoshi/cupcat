// 手机预览的小段（tools/pieces.mjs）：画面、声音切在一样的地方，每段单独能放；改一处只多出那几段；还用着的片单里的不清
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createProject } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { totalFrames } from '../engine/core/render.mjs';
import { exportProject } from '../engine/tools/export.mjs';
import { LEAD_S, piecesWhole, sweepPieces } from '../engine/tools/pieces.mjs';

const run = promisify(execFile);
const step = (p, op) => { const r = apply(p, op); return { p: r.project, r: r.result }; };
const probe = async (f, kind) => (await run('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', kind, '-show_entries', 'stream=nb_read_packets,duration', '-of', 'csv=p=0', f])).stdout.trim().split(',').map(Number);

test('每段单独能放、接满整条；改一处只多出附近几段；用着的不清，没人用的过几天清掉', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pieces-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const src = path.join(dir, 'v.mp4'), pieces = path.join(dir, 'pieces');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=30', '-f', 'lavfi', '-i', 'sine=d=30', '-pix_fmt', 'yuv420p', '-g', '30', src]);
  let { p, r: media } = step(createProject({ width: 320, height: 240, fps: 30 }), { type: 'addMedia', media: { name: '片', url: `file://${src}`, duration: 900, video: true, audio: true, width: 320, height: 240 } });
  for (let i = 0; i < 9; i++) ({ p } = step(p, { type: 'add', at: totalFrames(p), item: { media, duration: 60, in: i * 90 } }));
  const go = async (name, q) => { const d = path.join(dir, name); await mkdir(d); await exportProject(q, path.join(d, 'index.m3u8'), { preview: true, chunks: path.join(dir, 'chunks'), pieces }); return path.join(d, 'pieces.json'); };
  const one = await go('one', p), got = JSON.parse(await readFile(one, 'utf8'));
  assert.equal(got.lead, LEAD_S); assert.equal(got.seconds, totalFrames(p) / 30); assert.equal(await piecesWhole(one, pieces), true);
  let at = 0, frames = 0;
  for (const x of got.list) {
    assert.equal(x.from, at); at = x.to;
    const [seconds, n] = await probe(path.join(pieces, `${x.v}.mp4`), 'v'); frames += n;
    assert.ok(Math.abs(seconds - (x.to - x.from)) < 0.01 && n === Math.round((x.to - x.from) * 30), `画面 ${x.from}–${x.to}：${seconds} 秒 ${n} 帧`);
    const [heard] = await probe(path.join(pieces, `${x.a}.m4a`), 'a'); assert.ok(heard >= x.to - x.from + LEAD_S, `声音 ${x.from}–${x.to} 两头有多的：${heard}`);
  }
  assert.equal(at, got.seconds); assert.equal(frames, totalFrames(p));
  const had = new Set(await readdir(pieces)); assert.ok([...had].every(n => /^[a-f0-9]{32}\.(mp4|m4a)$/.test(n)), '没留下临时文件');
  const { p: q } = step(p, { type: 'props', ids: [p.tracks[0].items[4].id], props: { transform: { x: 30 } } }), two = await go('two', q), more = (await readdir(pieces)).filter(n => !had.has(n));
  assert.ok(more.length >= 1 && more.length <= 2 && more.every(n => n.endsWith('.mp4')), `只多出改了的画面，声音照用：${more}`);
  // 都放旧了：片单还在的留着，只有没了片单的那几段清掉
  const old = new Date(Date.now() - 5 * 864e5); for (const n of await readdir(pieces)) await utimes(path.join(pieces, n), old, old);
  await sweepPieces(pieces, [one]); assert.deepEqual(new Set(await readdir(pieces)), had); assert.equal(await piecesWhole(two, pieces), false);
});
