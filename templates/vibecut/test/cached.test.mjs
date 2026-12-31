// 按「最近用过」留的缓存（engine/tools/cached.mjs）：说有的不会紧接着被清掉；不知道谁在用就不清
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claim, namesIn, sweepOld } from '../engine/tools/cached.mjs';
import { sweepPieces } from '../engine/tools/pieces.mjs';

const DAY = 864e5, old = new Date(Date.now() - 10 * DAY);
async function room(t) { const dir = await mkdtemp(path.join(tmpdir(), 'cached-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return dir; }
const put = async (f, text = 'x', at = old) => { await writeFile(f, text); await utimes(f, at, at); };

test('要用的续上时间、清的时候留下；没有的、空的当不在；没人用的旧的删掉，新的和点名留的不删', async t => {
  const dir = await room(t), at = n => path.join(dir, n);
  for (const n of ['用', '旧', '留']) await put(at(n)); await put(at('空'), ''); await put(at('新'), 'x', new Date());
  assert.deepEqual([await claim(at('用')), await claim(at('空')), await claim(at('没有'))], [true, false, false]);
  await utimes(at('空'), old, old); await sweepOld(dir, 7 * DAY, new Set(['留']));
  assert.deepEqual((await readdir(dir)).sort(), ['新', '用', '留'].sort());
  await put(at('短')); await put(at('长')); await sweepOld(dir, n => (n === '短' ? DAY : 30 * DAY)); assert.deepEqual((await readdir(dir)).includes('短'), false); assert.ok((await readdir(dir)).includes('长'));
});

test('一边清一边用：说有的一定还在，说没有的才是清掉了', async t => {
  const dir = await room(t), files = Array.from({ length: 300 }, (_, i) => path.join(dir, `${i}.png`)); await Promise.all(files.map(f => put(f)));
  const [got] = await Promise.all([Promise.all(files.map(async (f, i) => { for (let n = 0; n < i % 40; n++) await stat(dir); return claim(f); })), sweepOld(dir, 7 * DAY), sweepOld(dir, 7 * DAY)]);
  const left = new Set(await readdir(dir)); files.forEach((f, i) => assert.equal(left.has(path.basename(f)), got[i], f));
});

test('清单正被占着读不了：不知道谁在用，一张都不删；清单没了、写坏了的不拦着', async t => {
  const dir = await room(t), pieces = path.join(dir, 'pieces'), list = path.join(dir, 'a.json'), busy = path.join(dir, 'busy.json'), bad = path.join(dir, 'bad.json'), gone = path.join(dir, 'gone.json');
  await mkdir(pieces); await mkdir(busy);   // 读一个目录：跟被占着一样报错，又不是「没有」
  await writeFile(list, JSON.stringify({ list: [{ v: 'v1', a: 'a1' }] })); await writeFile(bad, '{'); for (const n of ['v1.mp4', 'a1.m4a', 'v2.mp4']) await put(path.join(pieces, n));
  assert.equal(await namesIn([list, busy], x => x.list), null);
  await sweepPieces(pieces, [list, busy]); assert.equal((await readdir(pieces)).length, 3);
  await sweepPieces(pieces, [list, bad, gone]); assert.deepEqual((await readdir(pieces)).sort(), ['a1.m4a', 'v1.mp4']);
});
