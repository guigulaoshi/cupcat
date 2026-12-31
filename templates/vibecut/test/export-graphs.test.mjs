// 导出：同时开着的 ffmpeg 和打开的素材跟片段总数没关系；长片段被分到几截里，接缝处不多不少一帧；一截卡在半路从断的那一帧接着来
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { captionList, encodeArgs, exportProject, seekPoint, settleList, windowArgs, windows, WINDOW_CLIPS } from '../engine/tools/export.mjs';
import { mixSounds, RATE } from '../engine/tools/mix.mjs';
import { stallClock } from './_stall-clock.mjs';
import { until } from './_until.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skip = !hasFfmpeg && '没有 ffmpeg';
const inputs = args => args.filter(x => x === '-i').length;
const dummyUrl = pathToFileURL(path.join(tmpdir(), '画面.mp4')).href;

function project(url, count = 4, frames = 10, step = 12) {
  const p = createProject({ name: '示例', width: 160, height: 120 });
  p.media.m1 = { id: 'm1', kind: 'video', name: '画面', url, duration: 300, width: 160, height: 120, video: true, audio: true };
  for (let i = 0; i < count; i++) p.tracks[0].items.push(makeItem(p, { kind: 'video', media: 'm1', start: i * frames, duration: frames, in: (i * step) % 200 }));
  return p;
}
// 每一帧画面都不一样的素材（10 秒，30 帧）
function source(dir) {
  const src = path.join(dir, '画面.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=30:duration=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:v', 'libx264', '-g', '45', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  return src;
}
const temp = async run => { const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-export-')); try { return await run(dir); } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
const frames = out => Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', out])).streams[0].nb_read_frames);
const raw = args => execFileSync('ffmpeg', args, { maxBuffer: 1 << 30 });

async function trackChildren(t, run) {
  const live = new Set(), spawn = childProcess.spawn;
  let peak = 0;
  const observed = t.mock.method(childProcess, 'spawn', (...args) => {
    const child = spawn(...args);
    live.add(child);
    peak = Math.max(peak, live.size);
    child.once('close', () => live.delete(child));
    return child;
  });
  syncBuiltinESMExports();
  try { return await run(() => ({ peak, live: live.size })); }
  finally { observed.mock.restore(); syncBuiltinESMExports(); }
}

test('片段再多，一截里打开的素材也不超过上限；几截首尾相接盖满整条', () => {
  for (const count of [1, 4, 5, 300]) {
    const p = project(dummyUrl, count), plan = windows(p);
    assert.equal(plan[0].from, 0);
    assert.equal(plan.at(-1).to, count * 10);
    plan.forEach((w, i) => { assert.ok(w.to > w.from); if (i) assert.equal(w.from, plan[i - 1].to); assert.ok(inputs(windowArgs(p, w)) <= WINDOW_CLIPS); });
  }
  assert.equal(inputs(encodeArgs(project(dummyUrl, 300), path.join(tmpdir(), 'o.mp4'), { sound: path.join(tmpdir(), 'a.f32') })), 2);
});

test('盖满整条的一段加很多短片段：长的那段每截都在，短的不超过上限；叠得比上限还多时照叠着的来', () => {
  const p = project(dummyUrl, 40);
  p.tracks.unshift({ ...structuredClone(p.tracks[0]), id: 'up', role: undefined, items: [makeItem(p, { kind: 'video', media: 'm1', start: 0, duration: 300, in: 0 })] });
  for (const w of windows(p)) assert.ok(inputs(windowArgs(p, w)) <= WINDOW_CLIPS);
  const q = project(dummyUrl, 1, 50);
  for (let i = 0; i < 7; i++) q.tracks.unshift({ ...structuredClone(q.tracks[0]), id: `u${i}`, role: undefined, items: [makeItem(q, { kind: 'video', media: 'm1', start: 0, duration: 50, in: i })] });
  assert.deepEqual(windows(q), [{ from: 0, to: 50 }]);
});

test('一段被分到几截里：原速、变速，每一帧都跟不分的一样', { skip }, () => temp(async dir => {
  const url = pathToFileURL(source(dir)).href;
  for (const speed of [1, 1.05, 1.5, 2, 3, 0.5]) {
    const p = project(url, 0);
    p.tracks[0].items.push(makeItem(p, { kind: 'video', media: 'm1', start: 0, duration: 90, in: 7, speed }));
    const size = 160 * 120 * 3 / 2, whole = raw(windowArgs(p, { from: 0, to: 90 }));
    const cut = Buffer.concat([[0, 31], [31, 32], [32, 77], [77, 90]].map(([from, to]) => raw(windowArgs(p, { from, to }))));
    assert.equal(cut.length, 90 * size);
    const bad = [];
    for (let f = 0; f < 90; f++) if (!whole.subarray(f * size, (f + 1) * size).equals(cut.subarray(f * size, (f + 1) * size))) bad.push(f);
    assert.deepEqual(bad, [], `${speed} 倍速`);
  }
}));

test('字幕在任意一截里都从它那一帧起、到它最后一帧止', { skip }, () => temp(async dir => {
  const img = (name, c) => { const f = path.join(dir, `${name}.png`); raw(['-v', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=16x16`, '-frames:v', '1', f]); return f; };
  const blank = img('空', 'black'), clips = [{ id: 'a', start: 3, duration: 5 }, { id: 'b', start: 8, duration: 1 }, { id: 'c', start: 20, duration: 33 }], texts = new Map(clips.map(c => [c.id, img(c.id, 'white')]));
  for (const fps of [24, 30, 60]) for (const [from, to] of [[0, 60], [4, 21], [7, 9], [19, 54], [30, 40]]) {
    const list = path.join(dir, 'l.ffconcat');
    await writeFile(list, captionList(clips, texts, blank, fps, { from, to }));
    const out = raw(['-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', `fps=${fps},format=gray`, '-frames:v', String(to - from), '-f', 'rawvideo', 'pipe:1']);
    for (let f = from; f < to; f++) assert.equal((out[(f - from) * 256] ?? 0) > 128, clips.some(c => f >= c.start && f < c.start + c.duration), `${fps} 帧率，${from}～${to} 里的第 ${f} 帧`);
  }
}));

test('好几截接起来导出：帧数对、有声音、标着 bt709；同时开着的 ffmpeg 不随片段数变多', { skip }, t => temp(async dir => {
  const url = pathToFileURL(source(dir)).href;
  for (const [count, length] of [[12, 10], [48, 10], [48, 1]]) {
    const out = path.join(dir, `${count}-${length}.mp4`);
    await trackChildren(t, async stats => {
      await exportProject(project(url, count, length), out);
      const { live, peak } = stats();
      assert.equal(live, 0, '导出完成时子进程都已退出');
      assert.ok(peak <= 6, `${count} 段，每段 ${length} 帧：同时打开 ${peak} 个 ffmpeg`);
      assert.equal(frames(out), count * length);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,color_space', '-of', 'json', out]));
      assert.equal(probe.streams.find(s => s.codec_type === 'video').color_space, 'bt709');
      assert.ok(probe.streams.some(s => s.codec_type === 'audio'));
    });
  }
}));

test('混音只预读少量短片段，重叠的声音全保留', { skip }, t => temp(async dir => {
  const src = source(dir), out = path.join(dir, 'mix.f32');
  const clip = { media: 'm1', from: 0.4, speed: 1, volume: 0.06 };
  const short = Array.from({ length: 36 }, (_, i) => ({ ...clip, start: i / 30, seconds: 1 / 30 }));
  const reference = { ...clip, start: 1.5, seconds: 0.2 };
  const overlap = Array.from({ length: 6 }, () => ({ ...reference, start: 1.8 }));
  await trackChildren(t, async stats => {
    await mixSounds([...short, reference, ...overlap], 2, out, { media: () => ({ channels: 1 }), file: () => src });
    const { live, peak } = stats();
    assert.equal(live, 0);
    assert.ok(peak <= overlap.length, `同时打开 ${peak} 个解码器`);
  });
  const pcm = await readFile(out);
  assert.equal(pcm.length, 2 * RATE * 8);
  const energy = start => {
    let sum = 0;
    for (let i = 0; i < RATE / 10; i++) sum += Math.abs(pcm.readFloatLE((Math.round(start * RATE) + i) * 8));
    return sum;
  };
  const one = energy(1.54), all = energy(1.84);
  assert.ok(one > 0);
  assert.ok(Math.abs(all / one - overlap.length) < 0.01);
}));

test('一截卡在半路：停掉，从断的那一帧接着来，成片跟没卡过的一模一样；中途取消不留 ffmpeg', { skip: skip || (process.platform === 'win32' && '假 ffmpeg 是脚本，要能直接执行') }, t => temp(async dir => {
  const url = pathToFileURL(source(dir)).href, p = project(url, 9), good = path.join(dir, 'good.mp4'), out = path.join(dir, 'out.mp4');
  await exportProject(p, good);
  const before = process.env.VIBECUT_FFMPEG, fake = path.join(dir, 'ffmpeg.mjs'), log = path.join(dir, 'log');
  // 出画面的头一个（抢到标记的那个）：吐一帧半就不动了；别的都交给真的 ffmpeg
  await writeFile(fake, `#!${process.execPath}
import { appendFileSync, openSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2), raw = args.includes('rawvideo') && args.at(-1) === 'pipe:1';
if (raw) appendFileSync(${JSON.stringify(log)}, 'x');
let hang = false;
if (raw) try { openSync(${JSON.stringify(log + '-hang')}, 'wx'); hang = true; } catch { /* 有人卡过了 */ }
const child = spawn('ffmpeg', args, { stdio: ['inherit', hang ? 'pipe' : 'inherit', 'inherit'] });
process.on('SIGTERM', () => child.kill());
if (hang) { let left = 43200; child.stdout.on('data', d => { process.stdout.write(d.subarray(0, left)); left = Math.max(0, left - d.length); }); setInterval(() => {}, 1000); }
else child.on('close', code => process.exit(code ?? 1));
`);
  await chmod(fake, 0o755);
  process.env.VIBECUT_FFMPEG = fake;
  try {
    // 那一个吐的一帧半都编进去了、还在等它，才过一次时限；没卡的再慢也不会被当成卡
    const STALL = 54321, clock = stallClock(t, STALL); let sent = 0; const made = exportProject(p, out, { stall: STALL, progress: x => { sent = x * 90; } });
    await Promise.race([made, until(() => clock.waiting() && windows(p).some(w => Math.abs(sent - w.from - 1.5) < 1e-6), () => `卡在半路，现在编了 ${sent} 帧`)]);
    clock.pass(STALL); await made;
    assert.equal((await readFile(log, 'utf8')).length, windows(p).length + 1);
    const md5 = f => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v', '-f', 'md5', '-']).toString();
    assert.equal(md5(out), md5(good));
  } finally { if (before === undefined) delete process.env.VIBECUT_FFMPEG; else process.env.VIBECUT_FFMPEG = before; }
  const stop = new AbortController();
  await assert.rejects(exportProject(project(url, 200), out, { signal: stop.signal, progress: () => stop.abort() }));
  assert.equal(process.getActiveResourcesInfo().filter(x => x === 'ProcessWrap').length, 0);
}));

test('画面有长间隔的素材：入点落在间隔里取的是间隔前那一帧，整段、分截、变速、定格都一样', { skip }, () => temp(async dir => {
  const src = path.join(dir, '静屏.mp4'), out = path.join(dir, 'out.mp4');
  // 3～6 秒没有新帧，之前黑、之后白
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x120:r=30:d=9', '-vf', "select='lt(t,3)+gte(t,6)',drawbox=enable='gte(t,6)':color=white:t=fill", '-fps_mode', 'vfr', '-c:v', 'libx264', '-g', '300', src]);
  const lights = async (over, frames) => {
    const p = createProject({ name: 'x', width: 160, height: 120 });
    p.media.m = { name: 'm', url: pathToFileURL(src).href, duration: 270, video: true, width: 160, height: 120 };
    p.tracks[0].items.push({ id: 'c', kind: 'video', name: '', start: 0, duration: frames, media: 'm', in: 0, speed: 1, enabled: true, props: {}, markers: [], extra: {}, ...over });
    await exportProject(p, out);
    return [...execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-'])].map(x => (x > 128 ? 1 : 0)).join('');
  };
  assert.equal(await lights({ in: 120 }, 120), '0'.repeat(60) + '1'.repeat(60), '跨间隔');
  assert.equal(await lights({ in: 105 }, 60), '0'.repeat(60), '全在间隔里');
  assert.equal(await lights({ in: 60 }, 150), '0'.repeat(120) + '1'.repeat(30), '入点在间隔前');
  assert.equal(await lights({ in: 120, speed: 2 }, 60), '0'.repeat(30) + '1'.repeat(30), '变速');
  assert.equal(await lights({ in: 120, freeze: true }, 10), '0'.repeat(10), '定格');
  const times = { step: 1 / 30, frames: [{ at: 0, key: true }, { at: 1 / 30, key: false }, { at: 5, key: true }] };
  assert.equal(seekPoint(times, 3), 0);
  assert.equal(seekPoint(times, 1 / 30), null);
  assert.equal(seekPoint(null, 3), null);
}));

test('画面比声音短的素材：末尾停在最后一帧，不露黑', { skip }, () => temp(async dir => {
  const src = path.join(dir, '短画面.mp4'), out = path.join(dir, 'out.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=160x120:r=30:d=1', '-f', 'lavfi', '-i', 'sine=d=1.2', '-c:v', 'libx264', src]);
  const p = createProject({ name: 'x', width: 160, height: 120 });
  p.media.m = { name: 'm', url: pathToFileURL(src).href, duration: 36, video: true, audio: true, width: 160, height: 120 };
  p.tracks[0].items.push({ id: 'c', kind: 'video', name: '', start: 0, duration: 36, media: 'm', in: 0, speed: 1, enabled: true, props: {}, markers: [], extra: {} });
  await exportProject(p, out);
  const light = [...execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-'])];
  assert.equal(light.length, 36);
  assert.ok(light.every(x => x > 128));
}));

test('编码器收完画面不退出：期限内报错，不一直挂着，原来的成片不动', { skip: skip || (process.platform === 'win32' && '假 ffmpeg 是脚本，要能直接执行') }, t => temp(async dir => {
  const p = project(pathToFileURL(source(dir)).href, 2), out = path.join(dir, 'out.mp4'), fake = path.join(dir, 'ffmpeg.mjs'), before = process.env.VIBECUT_FFMPEG;
  await writeFile(out, '旧片');
  await writeFile(fake, `#!${process.execPath}
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('libx264')) { process.stdin.resume().on('end', () => writeFileSync(${JSON.stringify(path.join(dir, 'fed'))}, '')); setInterval(() => {}, 1000); }
else spawn('ffmpeg', args, { stdio: 'inherit' }).on('close', code => process.exit(code ?? 1));
`);
  await chmod(fake, 0o755);
  process.env.VIBECUT_FFMPEG = fake;
  // 画面全喂给它了才开始过时间
  const STALL = 54321, clock = stallClock(t, STALL); let over = false;
  try {
    const stuck = assert.rejects(exportProject(p, out, { stall: STALL }), /编码卡住不动/).finally(() => { over = true; });
    await Promise.race([stuck, until(() => existsSync(path.join(dir, 'fed')), '画面全喂完')]);
    while (!over) { await Promise.race([stuck, until(() => over || clock.waiting(), '在等编码器退出')]); clock.pass(STALL); }
    await stuck;
  } finally { if (before === undefined) delete process.env.VIBECUT_FFMPEG; else process.env.VIBECUT_FFMPEG = before; }
  assert.equal(await readFile(out, 'utf8'), '旧片');
}));

test('预览出完：清单换不上（Windows 上正被人读着）留下的 .tmp 补换上；没有结束标记的算没导成', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-list-')), out = path.join(dir, 'index.m3u8');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(out, '#EXTM3U\n#EXTINF:2,\npart-000000.ts\n');
  await assert.rejects(settleList(out), /没写完整/);
  await writeFile(`${out}.tmp`, '#EXTM3U\n#EXTINF:2,\npart-000000.ts\n#EXTINF:1,\npart-000001.ts\n#EXT-X-ENDLIST\n');
  await settleList(out);
  assert.match(await readFile(out, 'utf8'), /part-000001\.ts\n#EXT-X-ENDLIST/);
  assert.equal(await stat(`${out}.tmp`).then(() => true, () => false), false);
});
