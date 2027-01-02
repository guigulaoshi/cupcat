// 剪辑的成片版本和交付（vibecut/engine/tools/export.mjs、deliver.mjs，cli.mjs 的 export / deliver / verify）：
// 正式导出在成片里记工程版本（手机预览不记）；verify 对得上零退出，工程导出后改过、旧成片拷进来、导出后另外处理过、不是视频都非零退出并说原因；
// deliver 没有响度目标不导，导到 final/ 逐项检查全过才换上，同一版本跳过，检查不过原有 final 不动；成片名照版本名。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { picture, solid } from '../../../vibecut/engine/tools/media.mjs';
import { readDoc } from '../../../vibecut/engine/store.mjs';
import { encodeArgs, exportProject, STAMP_KEY } from '../../../vibecut/engine/tools/export.mjs';
import { checkDelivery, finalPath, measure, readStamp } from '../../../vibecut/engine/tools/deliver.mjs';
import { createProject } from '../../../vibecut/engine/core/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), CLI = path.resolve(here, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs');
const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
const skip = ffmpeg ? false : '没有 ffmpeg';
// 跑命令行：回 { code, out, err }，不因非零退出抛错
const cli = (...args) => new Promise(resolve => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, out, err) => resolve({ code: e ? e.code : 0, out: String(out).trim(), err: String(err).trim() })));
const ok = async (...args) => { const r = await cli(...args); assert.equal(r.code, 0, `${args[0]}：${r.err}`); return r.out; };
const revOfShow = async doc => /版本 ([0-9a-f]+)/.exec(await ok('show', doc))[1];

// 一个视频项目：videos/样片/{sources,project,final}，主轨放一段 2 秒的口播
async function project() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'engine-deliver-')));
  const home = path.join(root, 'videos', '样片'), doc = path.join(home, 'project', '剪辑.otio');
  for (const d of ['sources', 'project', 'final', 'drafts']) await mkdir(path.join(home, d), { recursive: true });
  const src = await solid({ dir: path.join(home, 'sources'), seconds: 2, width: 240, height: 320, name: '口播.mp4' });
  await ok('new', doc, '--width', '240', '--height', '320');
  const { media: [m] } = JSON.parse(await ok('media', doc, src));
  const { results: [clip] } = JSON.parse(await ok('do', doc, JSON.stringify({ type: 'add', item: { kind: 'video', media: m, duration: 60 }, at: 0 })));
  return { root, home, doc, clip };
}

test('导出记工程版本：verify 对得上零退出；工程改过、旧成片拷进来、导出后另外处理过、不是视频都非零退出并说原因；手机预览不记', { skip }, async () => {
  const { root, home, doc } = await project();
  try {
    const a = path.join(home, 'drafts', 'a.mp4');
    await ok('export', doc, a);
    const rev = await revOfShow(doc);
    assert.equal(await readStamp(a), rev, '成片里记的就是 show 打的版本');
    assert.match(await ok('verify', doc, a), new RegExp(`当前版本（${rev}）`));
    // 导出后另外用 ffmpeg 处理过：标记没了
    const b = path.join(home, 'drafts', 'b.mp4');
    await new Promise((r, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-i', a, '-af', 'volume=2', '-c:v', 'copy', b], e => e ? no(e) : r()));
    let r = await cli('verify', doc, b);
    assert.equal(r.code, 1); assert.match(r.err, /没有版本标记/);
    // 不是视频
    const c = path.join(home, 'drafts', 'c.mp4');
    await writeFile(c, '不是视频');
    r = await cli('verify', doc, c);
    assert.equal(r.code, 1); assert.match(r.err, /读不出成片里的版本标记/);
    r = await cli('verify', doc, path.join(home, 'drafts', '没有.mp4'));
    assert.equal(r.code, 1); assert.match(r.err, /没有这个成片/);
    // 工程导出后改过；旧成片拷进 final 也一样不认
    await ok('do', doc, '{"type":"setting","key":"snap","value":false}');
    const old = path.join(home, 'final', '样片.mp4');
    await copyFile(a, old);
    for (const f of [a, old]) {
      r = await cli('verify', doc, f);
      assert.equal(r.code, 1); assert.match(r.err, /不是从工程当前版本导出的.*工程导出后改过/);
    }
    // 手机预览（HLS）不记版本
    const p = createProject({ name: 'x', width: 240, height: 320 });
    p.media.m1 = { name: 'v', url: '/tmp/v.mp4', duration: 30, video: true, audio: true, width: 240, height: 320 };
    p.tracks[0].items.push({ id: 'c1', kind: 'video', name: '', start: 0, duration: 30, media: 'm1', in: 0, speed: 1, enabled: true, props: {}, markers: [], extra: {} });
    assert.ok(!encodeArgs(p, '/tmp/x/index.m3u8', { preview: true, rev: 'abc' }).some(x => String(x).includes(STAMP_KEY)));
    assert.ok(encodeArgs(p, '/tmp/x.mp4', { rev: 'abc' }).includes(`${STAMP_KEY}=abc`));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('交付：没有响度目标不导；做了响度导到 final/、检查全过才换上；同一版本跳过；检查不过原有 final 不动、临时文件不留', { skip }, async () => {
  const { root, home, doc, clip } = await project();
  const final = path.join(home, 'final', '样片.mp4');
  try {
    let r = await cli('deliver', doc);
    assert.equal(r.code, 1); assert.match(r.err, /没做响度/);
    assert.deepEqual(await readdir(path.join(home, 'final')), []);
    await ok('run', doc, 'loudness', clip, '--lufs', '-16', '--tp', '-1.5');
    const out = await ok('deliver', doc);
    for (const name of ['版本标记', '画幅', '帧率', '时长', '音轨', '声音没截短', '完整解码', '响度', '真峰值']) assert.match(out, new RegExp(`过 +${name}：`), out);
    assert.doesNotMatch(out, /不过/);
    const rev = await revOfShow(doc);
    assert.equal(await readStamp(final), rev);
    assert.equal((await cli('verify', doc, final)).code, 0);
    // 工程没变：跳过不重导
    const before = (await stat(final)).mtimeMs;
    assert.match(await ok('deliver', doc), /跳过不重导/);
    assert.equal((await stat(final)).mtimeMs, before);
    // 交付清单写的目标优先；量出来对不上就不换上
    await ok('do', doc, '{"type":"setting","key":"snap","value":false}');
    await writeFile(path.join(home, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, loudness: { lufs: -30, tp: -1 } }));
    r = await cli('deliver', doc);
    assert.equal(r.code, 1);
    assert.match(r.err, /交付检查没过，final 没换：响度/);
    assert.match(r.out, /不过 +响度：.*目标 -30±1（交付清单）/);
    assert.equal(await readStamp(final), rev, '原有的成片没动');
    assert.deepEqual(await readdir(path.join(home, 'final')), ['样片.mp4'], '临时文件收掉了');
    await writeFile(path.join(home, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, loudness: { lufs: '大声' } }));
    assert.match((await cli('deliver', doc)).err, /loudness 要写成/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('第 0 帧封面：交付清单没要求的不查；要求了的，第 0 帧跟封面不一致时 deliver 与 verify 都拦下，放对后通过', { skip }, async () => {
  const { root, home, doc, clip } = await project();
  const final = path.join(home, 'final', '样片.mp4');
  const cover = path.join(home, 'final', '封面-3x4.png');
  try {
    await ok('run', doc, 'loudness', clip, '--lufs', '-16', '--tp', '-1.5');
    // 先生成一张与口播画面完全不同的竖版成品封面（testsrc2 彩条图）
    await new Promise((res, rej) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=240x320:duration=1', '-frames:v', '1', cover], e => e ? rej(e) : res()));
    // 做好了封面、清单没要求放第 0 帧：照常交付
    assert.match(await ok('deliver', doc), /过 +第 0 帧封面：交付清单没要求/);
    assert.equal((await cli('verify', doc, final)).code, 0);
    await rm(final);
    // 清单要求了、工程第 0 帧还没放：拦下，不生成成片
    await writeFile(path.join(home, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, coverFrame0: true }));
    let r = await cli('deliver', doc);
    assert.equal(r.code, 1);
    assert.match(r.err, /第 0 帧与封面不一致/);
    assert.match(r.out, /不过 +第 0 帧封面：第 0 帧与封面不一致/);
    assert.deepEqual((await readdir(path.join(home, 'final'))).sort(), ['封面-3x4.png']);

    // 把封面放到覆盖轨第 0 帧（时长 1 帧）：deliver 与 verify 均通过
    const { media: [coverId] } = JSON.parse(await ok('media', doc, cover));
    await ok('do', doc, JSON.stringify({ type: 'add', item: { kind: 'image', media: coverId, duration: 1 }, newTrack: { type: 'video' }, at: 0 }));
    const out = await ok('deliver', doc);
    assert.match(out, /过 +第 0 帧封面：与 final\/封面-3x4\.png 一致（SSIM 0\.9/);
    assert.equal((await cli('verify', doc, final)).code, 0);

    // 覆盖更新同名封面但未重导：verify 立刻拦下
    await new Promise((res, rej) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=yellow:size=240x320:duration=1', '-frames:v', '1', cover], e => e ? rej(e) : res()));
    r = await cli('verify', doc, final);
    assert.equal(r.code, 1);
    assert.match(r.err, /第 0 帧与封面不一致/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('导到一半被杀、取消：原来的成片一个字节不动，不留半截；标记对但帧数不够的不认；同时交付两次都成', { skip }, async () => {
  const { root, home, doc, clip } = await project();
  const dir = path.join(home, 'final'), final = path.join(dir, '样片.mp4');
  try {
    // 加长到一分钟，好在半路打断
    await ok('do', doc, JSON.stringify({ type: 'add', item: { kind: 'text', duration: 1800, props: { text: '长' } }, newTrack: { type: 'text' }, at: 0 }));
    await writeFile(path.join(home, 'project', 'deliverables.json'), JSON.stringify({ loudness: { lufs: -20, tp: 5, tolerance: 60 } }));
    await writeFile(final, '旧片');
    for (const sig of ['SIGTERM', 'SIGKILL']) {
      const child = spawn(process.execPath, [CLI, 'export', doc, final], { stdio: ['ignore', 'ignore', 'pipe'] });
      const over = once(child, 'close');
      for await (const d of child.stderr) if (/[1-9]\d%/.test(String(d))) { child.kill(sig); break; }
      await over;
      assert.equal(await readFile(final, 'utf8'), '旧片', sig);
      assert.equal((await cli('verify', doc, final)).code, 1);
      if (sig === 'SIGTERM' && process.platform !== 'win32') assert.deepEqual(await readdir(dir), ['样片.mp4'], '被打断的收干净');
    }
    // 看进度的那头先走了：照样导完
    const alone = path.join(root, '没人看.mp4'), quiet = spawn(process.execPath, [CLI, 'export', doc, alone], { stdio: ['ignore', 'ignore', 'pipe'] });
    quiet.stderr.once('data', () => quiet.stderr.destroy());
    assert.equal((await once(quiet, 'exit'))[0], 0);
    assert.equal((await cli('verify', doc, alone)).code, 0);
    const { project: p, rev } = await readDoc(doc), stop = new AbortController();
    await assert.rejects(exportProject(p, final, { rev, signal: stop.signal, progress: f => { if (f > 0.2) stop.abort(); } }));
    assert.equal(await readFile(final, 'utf8'), '旧片', '取消');
    // 标记对、帧数不够
    await exportProject({ ...p, tracks: p.tracks.filter(t => t.type !== 'text') }, final, { rev });
    const r = await cli('verify', doc, final);
    assert.equal(r.code, 1); assert.match(r.err, /成片不完整/);
    const both = await Promise.all([cli('deliver', doc), cli('deliver', doc)]);
    assert.deepEqual(both.map(x => x.code), [0, 0], both.map(x => x.err).join('\n'));
    assert.equal((await cli('verify', doc, final)).code, 0);
    assert.ok(clip);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('没有声音的工程能交付；画幅是奇数的按偶数出', { skip }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'engine-silent-')));
  const home = path.join(root, 'videos', '静片'), doc = path.join(home, 'project', '剪辑.otio');
  try {
    for (const d of ['sources', 'project']) await mkdir(path.join(home, d), { recursive: true });
    const png = await picture({ dir: path.join(home, 'sources'), width: 241, height: 159 });
    await ok('new', doc);
    const { media: [m] } = JSON.parse(await ok('media', doc, png));
    await ok('do', doc, JSON.stringify({ type: 'add', item: { kind: 'image', media: m, duration: 15 }, at: 0 }));
    const fit = (await readDoc(doc)).project;
    assert.equal(fit.width % 2 + fit.height % 2, 0, '自动画幅取偶数');
    assert.match(await ok('deliver', doc), /没有声音，不查/);
    const odd = path.join(root, 'odd.mp4');
    await exportProject({ ...fit, width: 241, height: 159 }, odd);
    assert.equal((await measure(odd)).width % 2, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('交付规则：成片名照版本名（剪辑版本.json，没起名用版本编号）；不在视频项目 project/ 里的工程不认；逐项检查哪项不对报哪项', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'engine-deliver-name-')));
  try {
    const dir = path.join(root, 'videos', '样片', 'project');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '剪辑版本.json'), JSON.stringify([{ file: '剪辑.otio', label: '中文版' }, { file: '剪辑.en.otio', label: '英文版' }]));
    assert.equal(await finalPath(path.join(dir, '剪辑.otio')), path.join(root, 'videos', '样片', 'final', '样片.mp4'));
    assert.equal(await finalPath(path.join(dir, '剪辑.en.otio')), path.join(root, 'videos', '样片', 'final', '样片-英文版.mp4'));
    assert.equal(await finalPath(path.join(dir, '剪辑.landscape.otio')), path.join(root, 'videos', '样片', 'final', '样片-landscape.mp4'));
    // 两个版本起了一样的名（清掉不能用的字后才一样的也算）：带上编号，不互相盖掉
    for (const f of ['剪辑.otio', '剪辑.a.otio', '剪辑.b.otio']) await writeFile(path.join(dir, f), '{}');
    await writeFile(path.join(dir, '剪辑版本.json'), JSON.stringify([{ file: '剪辑.a.otio', label: '横/屏' }, { file: '剪辑.b.otio', label: '横:屏' }]));
    assert.deepEqual((await Promise.all(['a', 'b'].map(v => finalPath(path.join(dir, `剪辑.${v}.otio`))))).map(f => path.basename(f)), ['样片-横-屏-a.mp4', '样片-横-屏-b.mp4']);
    await assert.rejects(finalPath(path.join(root, '剪辑.otio')), /不是视频项目的工程/);
    const p = createProject({ name: 'x', width: 240, height: 320, fps: 30 });
    p.media.m1 = { name: 'v', url: '/tmp/v.mp4', duration: 60, video: true, audio: true, width: 240, height: 320 };
    p.tracks[0].items.push({ id: 'c1', kind: 'video', start: 0, duration: 60, media: 'm1', in: 0, speed: 1, enabled: true, props: {}, markers: [] });
    const good = { video: true, audio: true, width: 240, height: 320, fps: 30, frames: 60, videoSeconds: 2, audioSeconds: 2.01, lufs: -14.3, tp: -1.2, decodeError: '' };
    const target = { lufs: -14, tp: -1, tolerance: 1, from: '交付清单' };
    assert.ok(checkDelivery(p, 'r1', 'r1', good, target).every(c => c.ok));
    const failed = (m, stamp = 'r1') => checkDelivery(p, 'r1', stamp, { ...good, ...m }, target).filter(c => !c.ok).map(c => c.name);
    assert.deepEqual(failed({}, 'r0'), ['版本标记']);
    assert.deepEqual(failed({ width: 1080 }), ['画幅']);
    assert.deepEqual(failed({ fps: 25 }), ['帧率']);
    assert.deepEqual(failed({ frames: 58 }), ['时长']);
    assert.deepEqual(failed({ frames: 61 }), []);
    assert.deepEqual(failed({ audio: false, audioSeconds: 0, lufs: NaN, tp: NaN }), ['音轨', '声音没截短', '响度', '真峰值']);
    assert.deepEqual(failed({ audioSeconds: 1.5 }), ['声音没截短']);
    assert.deepEqual(failed({ decodeError: 'error while decoding' }), ['完整解码']);
    assert.deepEqual(failed({ lufs: -16 }), ['响度']);
    assert.deepEqual(failed({ tp: -0.5 }), ['真峰值']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('纯音频响度预检（cli check-audio）：不渲染画面即可测出未做响度、偏离目标或达标', { skip }, async () => {
  const { root, home, doc, clip } = await project();
  try {
    let r = await cli('check-audio', doc, '--json');
    assert.equal(r.code, 1);
    let j = JSON.parse(r.out);
    assert.equal(j.ok, false);
    assert.equal(j.why, 'loudness');

    await ok('run', doc, 'loudness', clip, '--lufs', '-16', '--tp', '-1.5');
    r = await cli('check-audio', doc, '--json');
    assert.equal(r.code, 0, r.err);
    j = JSON.parse(r.out);
    assert.equal(j.ok, true);
    assert.ok(Number.isFinite(j.lufs) && Math.abs(j.lufs - (-16)) <= 1);
    assert.ok(Number.isFinite(j.tp) && j.tp <= -1.5);

    // 人为给清单设一个达不到的目标：check-audio 立即拦截并给出实测数值
    await writeFile(path.join(home, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, loudness: { lufs: -30, tp: -1 } }));
    r = await cli('check-audio', doc, '--json');
    assert.equal(r.code, 1);
    j = JSON.parse(r.out);
    assert.equal(j.ok, false);
    assert.equal(j.why, 'loud');
    assert.match(j.detail, /实测 .* LUFS.*目标 -30±1 LUFS/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
