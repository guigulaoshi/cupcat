// 量素材晃不晃：分成稳、抖、晃几段的规矩（core/steady.mjs），和一次量几条、存着不重复量（tools/look.mjs、cli look）
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createProject } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { fitParts } from '../engine/core/fit.mjs';
import { steadyParts } from '../engine/core/steady.mjs';
import { writeDoc } from '../engine/store.mjs';
import { lookAll, lookDir, looked, raw } from '../engine/tools/look.mjs';
import { cleanNote, notesFile, readNote, writeNote } from '../engine/tools/notes.mjs';

const say = (half, seconds) => steadyParts(half, seconds).map(p => `${p.kind} ${p.from}-${p.to}`);
test('分段：头尾晃、中间稳分得开；半秒刚过线的抖不算；夹在晃中间不到一秒的稳不单算；从头接满到尾', () => {
  assert.deepEqual(say([26, 29, 8, 7, 1, 1, 2, 1, 1, 9, 9], 5.4), ['wild 0-1', 'shaky 1-2', 'steady 2-4.5', 'shaky 4.5-5.4']);
  assert.deepEqual(say([1, 1, 3.4, 1, 1, 1]), ['steady 0-3']);
  assert.deepEqual(say([1, 1, 9, 1, 1, 1]), ['steady 0-1', 'shaky 1-1.5', 'steady 1.5-3']);
  assert.deepEqual(say([20, 20, 1, 8, 8]), ['wild 0-1.5', 'shaky 1.5-2.5']);
  assert.deepEqual(say([1]), ['steady 0-0.5']); assert.deepEqual(say([]), []);
});

test('一次量几条，量好一条存一条，存着的不再量；坏的一条不耽误别的；命令行照素材编号列出来，不改工程', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'look-')), f = n => path.join(dir, n), log = f('log.txt'), had = process.env.VIBECUT_STEADY;
  t.after(async () => { if (had === undefined) delete process.env.VIBECUT_STEADY; else process.env.VIBECUT_STEADY = had; await rm(dir, { recursive: true, force: true }); });
  await writeFile(f('fake.mjs'), `import { appendFileSync } from 'node:fs'; const a = process.argv.slice(2); appendFileSync(${JSON.stringify(log)}, a.slice(1).map(x => x.split(/[\\\\/]/).at(-1)).join(' ') + '\\n'); console.log('别的话');
for (const file of a.slice(1)) console.log(JSON.stringify(file.includes('bad') ? { file, error: '读不出画面' } : { file, seconds: 2, half: [9, 9, 1, 1], sharp: [1, 1, 0.9, 0.2] }));`);
  process.env.VIBECUT_STEADY = `"${process.execPath}" "${f('fake.mjs')}"`;
  for (const n of ['a.mp4', 'b.mp4', 'bad.mp4']) await writeFile(f(n), n);
  const at = lookDir(dir), got = {}, on = { onDone: (x, p) => { got[path.basename(x)] = p; } }, parts = [{ from: 0, to: 1, kind: 'shaky' }, { from: 1, to: 2, kind: 'steady' }];
  assert.equal(await looked(f('a.mp4'), at), null);
  await lookAll([f('a.mp4'), f('bad.mp4'), f('a.mp4')], at, on);
  assert.deepEqual(got, { 'a.mp4': parts, 'bad.mp4': [] });
  assert.deepEqual([await looked(f('a.mp4'), at), await looked(f('bad.mp4'), at)], [parts, []]);
  assert.deepEqual(await raw(f('a.mp4'), at), { half: [9, 9, 1, 1], sharp: [1, 1, 0.9, 0.2], seconds: 2 });
  await mkdir(f('project'), { recursive: true });
  let p = createProject({ width: 100, height: 100, fps: 30 });
  for (const n of ['a.mp4', 'b.mp4']) p = apply(p, { type: 'addMedia', media: { name: n, url: pathToFileURL(f(n)).href, duration: 60, video: true, audio: false, width: 100, height: 100 } }).project;
  const doc = f('project/剪辑.otio'); await writeDoc(doc, p, { rev: null }); const before = await readFile(doc, 'utf8');
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url)), 'look', doc]);
  assert.deepEqual(stdout.trim().split('\n').map(l => l.replace(/^m\d+\s+/, '')), ['a.mp4  抖 0–1 · 稳 1–2', 'b.mp4  抖 0–1 · 稳 1–2']);
  assert.equal(await readFile(doc, 'utf8'), before);
  assert.equal(await readFile(log, 'utf8'), 'a.mp4 bad.mp4\nb.mp4\n', '量过的不再量');
});

test('量到一半进程没了、有一条没回话：都报没量成，量好的那条留着', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'look-')), f = n => path.join(dir, n), had = process.env.VIBECUT_STEADY, at = lookDir(dir);
  t.after(async () => { if (had === undefined) delete process.env.VIBECUT_STEADY; else process.env.VIBECUT_STEADY = had; await rm(dir, { recursive: true, force: true }); });
  for (const n of ['a.mp4', 'b.mp4', 'c.mp4']) await writeFile(f(n), n);
  await writeFile(f('fake.mjs'), `const [file, next] = process.argv.slice(3); process.stdout.write(JSON.stringify({ file, seconds: 1, half: [1, 1] }) + '\\n', () => { if (next?.includes('b.mp4')) process.kill(process.pid, 'SIGKILL'); });`);
  process.env.VIBECUT_STEADY = `"${process.execPath}" "${f('fake.mjs')}"`;
  await assert.rejects(lookAll([f('a.mp4'), f('b.mp4')], at), /没量成/); assert.equal((await looked(f('a.mp4'), at)).length, 1); assert.equal(await looked(f('b.mp4'), at), null);
  await assert.rejects(lookAll([f('b.mp4'), f('c.mp4')], at), /1 条没回话.*c\.mp4/);
});

test('哪几秒适合用：AI 说了算，没说到的照晃动分，大幅晃动的不适合；夹在中间的零碎并掉；文件换过的旧话不算；什么都不知道回空', () => {
  const g = (...a) => fitParts(...a)?.map(p => `${p.ok ? '绿' : '红'} ${p.from}-${p.to}`) ?? null, steady = [{ from: 0, to: 1, kind: 'wild' }, { from: 1, to: 4, kind: 'steady' }, { from: 4, to: 8, kind: 'shaky' }, { from: 8, to: 10, kind: 'wild' }];
  assert.deepEqual(g(10, { steady }), ['红 0-1', '绿 1-8', '红 8-10']);
  assert.deepEqual(g(10, { steady, note: { parts: [{ from: 0, to: 2, good: true }, { from: 5, to: 7, good: false }, { from: 7, to: 9, text: '一般' }] } }), ['绿 0-5', '红 5-7', '绿 7-8', '红 8-10']);
  assert.deepEqual(g(10, { note: { parts: [{ from: 0, to: 6, good: true }, { from: 6, to: 6.2, good: false }, { from: 6.2, to: 10, good: true }] } }), ['绿 0-10']);
  assert.deepEqual(g(14.33, { note: { parts: [{ from: 0, to: 14, good: true }, { from: 14, to: 14.3, good: false }] } }), ['绿 0-14', '红 14-14.33'], '末尾差一丝的不多出一段');
  assert.deepEqual(g(10, { steady, note: { old: true, parts: [{ from: 0, to: 10, good: false }] } }), g(10, { steady })); assert.deepEqual([g(10, {}), g(0, { steady })], [null, null]);
});

test('AI 看过写下的话：照文件存、读得回；文件换过标旧的；写得不对不收、原来的还在；命令行能写能读', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'notes-')), clip = path.join(dir, 'sources', 'a.mp4'), doc = path.join(dir, 'project', '剪辑.otio');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.dirname(clip), { recursive: true }); await mkdir(path.dirname(doc), { recursive: true }); await writeFile(clip, 'one');
  assert.equal(await readNote(dir, clip), null);
  await writeNote(dir, clip, { summary: ' 海边散步 ', parts: [{ from: 3, to: 99, text: '转身', good: false }, { from: 0, to: 3, text: '走路', good: true }] }, 5);
  const { at, ...got } = await readNote(dir, clip); assert.ok(at > 0);
  assert.deepEqual(got, { summary: '海边散步', parts: [{ from: 0, to: 3, text: '走路', good: true }, { from: 3, to: 5, text: '转身', good: false }] });
  assert.deepEqual(Object.keys(JSON.parse(await readFile(notesFile(dir), 'utf8')).items), ['sources/a.mp4']);
  for (const bad of [null, {}, { summary: '' }, { summary: 'x', parts: [{ from: 2, to: 1, text: 'y' }] }, { summary: 'x', parts: [{ from: 0, to: 1 }] }, { summary: 'x', parts: [{ from: 0, to: 1, text: 'y', good: 'no' }] }]) assert.throws(() => cleanNote(bad, 5));
  assert.deepEqual(cleanNote({ summary: 'x', use: ' 开头 ', warn: '有人露脸', sound: '', extra: 1 }), { summary: 'x', use: '开头', warn: '有人露脸', parts: [] });
  await assert.rejects(writeNote(dir, clip, { summary: '' }, 5)); assert.equal((await readNote(dir, clip)).summary, '海边散步');
  const p = apply(createProject({ width: 100, height: 100, fps: 30 }), { type: 'addMedia', id: 'm1', media: { name: 'a', url: pathToFileURL(clip).href, duration: 150, video: true, audio: false, width: 100, height: 100 } }).project; await writeDoc(doc, p, { rev: null });
  const cli = (...a) => promisify(execFile)(process.execPath, [fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url)), ...a]).then(r => JSON.parse(r.stdout));
  await cli('describe', doc, 'm1', '{"summary":"改写"}'); assert.equal((await cli('describe', doc, 'm1')).summary, '改写');
  await writeFile(clip, 'two!'); assert.equal((await readNote(dir, clip)).old, true);
});
