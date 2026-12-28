// 剪辑整片验收（M8）：三份剧本从头做到导出。剪、排、拖在界面上做（无界面 Chrome 真点真拖、按键），加素材、字幕、降噪、踩点、调位置音量由 Agent 的命令行做，
// 两边改的是同一个工程文件；最后导出成片，抽帧看颜色、量时长和音高，对上才算过。素材全是生成的纯色片、正弦音、合成语音，不用真素材。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { editor } from './engine-page.mjs';
import { readDoc } from '../../../vibecut/engine/store.mjs';
import { mainTrack, beatsIn } from '../../../vibecut/engine/core/model.mjs';
import { solid, picture, colorAt as rgbAt, colorIn as rgbIn, whiteIn, pitchAt, probe, nearest } from '../../../vibecut/engine/tools/media.mjs';
import { findMainRoot } from '../common/paths.mjs';
import { existsSync } from 'node:fs';
import { CHROME } from './browser.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';

const CLI = fileURLToPath(new URL('../../../vibecut/engine/tools/cli.mjs', import.meta.url));
const W = 270, H = 360;
let dir, ed;
const sh = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { maxBuffer: 1 << 26 }, (e, out, err) => (e ? no(new Error(err || e.message)) : ok(out))));
const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(stdout.trim()))));
const colorAt = async (f, t) => nearest(await rgbAt(f, t));
const colorIn = async (f, t, r) => nearest(await rgbIn(f, t, r));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 等工程文件变成想要的样子（界面每一步都存进文件）
async function until(file, ok, what) {
  for (let i = 0; i < 100; i++) { const { project } = await readDoc(file); if (ok(project)) return project; await sleep(50); }
  throw new Error(`工程没变成：${what}`);
}
// 界面里等页面上的工程跟文件一样（命令行改了文件，页面读回来）
const caught = async (file, n = 100) => { const want = JSON.stringify((await readDoc(file)).project.tracks); for (let i = 0; i < n; i++) { if (await ed.run(`JSON.stringify(vibecut.project.tracks)`) === want) return; await sleep(50); } throw new Error('页面没跟上工程文件'); };
const mainIds = p => mainTrack(p).items.map(c => c.id);
// 命令行刚放下锁时界面还亮着锁、改不了：等锁灭、存完
const free = () => ed.run(`new Promise((r, no) => { const end = Date.now() + 5000; const t = setInterval(() => { if (!vibecut.locked) { clearInterval(t); r(true); } else if (Date.now() > end) { clearInterval(t); no(new Error('锁一直没解开')); } }, 20); })`);
const open = async file => { await ed.openFile(file, (await readDoc(file)).project); await free(); };

test.before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'vibecut-scripts-')); if (!skip) ed = await editor(); });
test.after(async () => { await ed?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

async function project(name, files) {
  const file = path.join(dir, `${name}.otio`);
  await cli('new', file, '--width', String(W), '--height', String(H), '--fps', '30');
  const ids = files.length ? JSON.parse(await cli('media', file, ...files)).media : [];
  return { file, ids };
}

const model = path.join(findMainRoot(), '.local', 'media', 'models', 'ggml-large-v3-turbo-q5_0.bin');
const hearing = await Promise.all([sh('ls', [model]), sh('whisper-cli', ['--help']), sh('say', ['-v', '?']).then(out => { if (!/^Tingting /m.test(out)) throw new Error('没有中文语音'); })]).then(() => true, () => false);

test('剧本一 口播：界面上切两刀删掉中间那句废话，Agent 降噪、加字幕；导出 5 秒，剪口两边颜色对、字幕画上了', { skip }, async () => {
  // 口播原片：6 秒，前 3 秒红、后 3 秒蓝；声音是合成的中文（本机没有就是正弦音，字幕改用 SRT 进来）
  const pic = await solid({ dir, color: 'red', then: 'blue', seconds: 6, hz: 0, width: W, height: H, name: 'talk-video.mp4' });
  const talk = path.join(dir, '口播.mp4');
  if (hearing) {
    const aiff = path.join(dir, 'talk.aiff');
    await sh('say', ['-v', 'Tingting', '-o', aiff, '大家好，欢迎来到我的频道。今天聊聊怎么剪视频。']);
    await sh('ffmpeg', ['-y', '-v', 'error', '-i', pic, '-i', aiff, '-filter_complex', '[1:a]aresample=48000,apad[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-t', '6', talk]);
  } else await sh('ffmpeg', ['-y', '-v', 'error', '-i', pic, '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-t', '6', talk]);
  const { file, ids: [m] } = await project('口播', [talk]);
  await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'video', media: m, duration: 180 }, track: 't1', at: 0 }));
  // 界面：2 秒、3 秒处各切一刀，删掉中间那一秒
  await open(file);
  await ed.seek(60); await ed.key('Mod+KeyB');
  await ed.seek(90); await ed.key('Mod+KeyB');
  let p = await until(file, q => mainTrack(q).items.length === 3, '切成三段');
  const mid = mainIds(p)[1];
  await ed.click(await ed.clip(mid, 75));
  await ed.key('Delete');
  p = await until(file, q => mainTrack(q).items.length === 2, '删掉中间那段');
  assert.deepEqual(mainTrack(p).items.map(c => [c.start, c.duration, c.in]), [[0, 60, 0], [60, 90, 90]]);
  // Agent：降噪（假工具，把声音压一半）、加字幕
  process.env.VIBECUT_DENOISE = `"${process.execPath}" "${path.join(dir, 'fake-denoise.mjs')}"`;
  await writeFile(path.join(dir, 'fake-denoise.mjs'), `import { execFileSync } from 'node:child_process'; import { writeFileSync } from 'node:fs'; const a = process.argv.slice(2), opt = k => a[a.indexOf(k) + 1]; execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', opt('--input'), '-af', 'volume=.5', '-ar', '48000', opt('--output')]); writeFileSync(opt('--report'), '{}');\n`);
  const models = path.join(dir, 'models.json'), fakeModel = path.join(dir, 'df3.bin');
  await writeFile(fakeModel, '假模型');
  const { createHash } = await import('node:crypto');
  await writeFile(models, JSON.stringify([{ id: 'deepfilternet3', path: fakeModel, url: 'https://example.com/m', sha256: createHash('sha256').update('假模型').digest('hex'), size: Buffer.byteLength('假模型'), license: 'MIT', commercial: true }]));
  process.env.VIBECUT_MODELS = models;
  await cli('denoise', file, ...mainIds(p));
  delete process.env.VIBECUT_MODELS; delete process.env.VIBECUT_DENOISE;
  if (hearing) await cli('captions', file);
  else { const srt = path.join(dir, 'talk.srt'); await writeFile(srt, '1\n00:00:00,200 --> 00:00:04,800\n大家好\n'); await cli('srt-in', file, srt); }
  p = (await readDoc(file)).project;
  assert.ok(mainTrack(p).items.every(c => c.props.sound), '两段都换成降过噪的声音');
  const subs = p.tracks.find(t => t.role === 'captions');
  assert.ok(subs?.items.length >= 1, '有字幕轨');
  if (hearing) assert.match(subs.items.map(c => c.props.text).join(''), /大家好/);
  await caught(file);
  // 导出
  const out = path.join(dir, '口播.mp4.out.mp4');
  await cli('export', file, out);
  const info = await probe(out);
  assert.ok(Math.abs(info.seconds - 5) < .1, String(info.seconds));
  assert.equal(await colorAt(out, 1.5), 'red');
  // 剪口后面是原片第 3 秒以后（蓝）
  assert.equal(await colorAt(out, 2.5), 'blue');
  const first = subs.items[0], at = (first.start + first.duration / 2) / 30;
  assert.ok(await whiteIn(out, at, { x: 30, y: 280, w: 210, h: 40 }), '字幕画进了成片');
});

test('剧本二 短剧：界面上用＋排三段、拖图片到主轨上面当画中画、加配乐、拖动换顺序；Agent 缩小画中画、压低配乐；导出颜色、画中画、音高都对', { skip }, async () => {
  const a = await solid({ dir, color: 'red', hz: 440, seconds: 3, width: W, height: H, name: '甲.mp4' });
  const b = await solid({ dir, color: 'green', hz: 660, seconds: 3, width: W, height: H, name: '乙.mp4' });
  const c = await solid({ dir, color: 'blue', hz: 880, seconds: 3, width: W, height: H, name: '丙.mp4' });
  const img = await picture({ dir, color: 'yellow', width: W, height: H, name: '图.png' });
  const music = path.join(dir, '配乐.wav');
  await sh('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=330:d=9', '-ar', '48000', music]);
  const { file, ids: [ma, mb, mc, mi, mm] } = await project('短剧', [a, b, c, img, music]);
  // 时间轴一段都没有时剪辑页只写「还没有视频」：Agent 先把甲放进主轨，界面上再排乙、丙
  await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'video', media: ma, duration: 90 }, track: 't1', at: 0 }));
  await open(file);
  // ＋ 加到播放头处：乙、丙接着排进主轨
  for (const [m, at] of [[mb, 90], [mc, 180]]) { await ed.seek(at); await ed.clickOn(`[data-media="${m}"] .tile-add`); await until(file, q => mainTrack(q).items.length === (at / 90) + 1, `加 ${m}`); }
  // 配乐从头
  await ed.seek(0); await ed.clickOn(`[data-media="${mm}"] .tile-add`);
  let p = await until(file, q => q.tracks.some(t => t.type === 'audio' && t.items.length), '加配乐');
  // 图片拖到主轨上面第 1 秒处：新开一条视频轨
  const lane = await ed.lane('t1', 30);
  const top = await ed.run(`document.querySelector('.tl-row[data-track="t1"] .tl-lane').getBoundingClientRect().top`);
  await ed.drag(await ed.rect(`[data-media="${mi}"]`), { x: lane.x, y: top - 12 }, { steps: 12 });
  p = await until(file, q => q.tracks.some(t => t.type === 'video' && !t.role && t.items.length), '画中画');
  const pipClip = p.tracks.find(t => t.type === 'video' && !t.role).items[0];
  assert.equal(pipClip.start, 30);
  // 把乙拖到甲前面
  const [ida, idb] = mainIds(p);
  await ed.drag(await ed.clip(idb), await ed.clip(ida, 10), { steps: 12 });
  p = await until(file, q => mainIds(q)[0] === idb, '乙换到最前');
  assert.deepEqual(mainTrack(p).items.map(x => [x.media, x.start]), [[mb, 0], [ma, 90], [mc, 180]]);
  // Agent：画中画缩到一半、往右上挪；配乐压到 0.2
  const song = p.tracks.find(t => t.type === 'audio').items[0];
  await cli('do', file, JSON.stringify({ type: 'props', ids: [pipClip.id], props: { transform: { x: 60, y: -80, scale: .5 } } }), JSON.stringify({ type: 'props', ids: [song.id], props: { volume: .2 } }));
  await caught(file);
  const out = path.join(dir, '短剧.out.mp4');
  await cli('export', file, out);
  assert.ok(Math.abs((await probe(out)).seconds - 9) < .1);
  assert.equal(await colorAt(out, .5), 'green');
  assert.equal(await colorAt(out, 4.5), 'red');
  assert.equal(await colorAt(out, 7.5), 'blue');
  // 画中画：中心挪到 (195, 100)，1～4 秒是黄的；之前那里是主轨的绿
  const spot = { x: W / 2 + 60 - 8, y: H / 2 - 80 - 8, w: 16, h: 16 };
  assert.equal(await colorIn(out, 2, spot), 'yellow');
  assert.equal(await colorIn(out, .5, spot), 'green');
  assert.equal(await colorIn(out, 2, { x: 10, y: 330, w: 16, h: 16 }), 'green');
  // 声音：主轨的音高盖过压低的配乐
  assert.ok(Math.abs(await pitchAt(out, 1.5) - 660) < 30);
  assert.ok(Math.abs(await pitchAt(out, 4.5) - 440) < 30);
});

test('剧本三 踩点：Agent 给配乐踩点，界面上 ⇧M 跳到下一拍、⌘B 切，剪口正好在拍上；删掉一拍那段，成片的换色点挪到拍上', { skip }, async () => {
  const clicks = path.join(dir, 'click.wav');
  await sh('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=sin(2*PI*1000*t)*exp(-mod(t\\,0.5)*60):s=44100:d=6', clicks]);
  const v = await solid({ dir, color: 'red', then: 'green', seconds: 4, hz: 0, width: W, height: H, name: '踩点画面.mp4' });
  const { file, ids: [mc, mv] } = await project('踩点', [clicks, v]);
  await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'video', media: mv, duration: 120 }, track: 't1', at: 0 }), JSON.stringify({ type: 'add', item: { kind: 'audio', media: mc, duration: 120 }, newTrack: { type: 'audio' }, at: 0 }));
  let p = (await readDoc(file)).project;
  const music = p.tracks.find(t => t.type === 'audio').items[0];
  const got = JSON.parse(await cli('beats', file, music.id));
  assert.ok(Math.abs(got.beats[music.id].bpm - 120) < 1);
  p = (await readDoc(file)).project;
  const beats = beatsIn(p.tracks.find(t => t.type === 'audio').items[0]);
  assert.deepEqual(beats.slice(0, 4), [0, 15, 30, 45]);
  await open(file);
  await ed.seek(0);
  await ed.key('Shift+KeyM'); assert.equal(await ed.playhead(), 15);
  await ed.key('Mod+KeyB');
  await ed.key('Shift+KeyM'); assert.equal(await ed.playhead(), 30);
  await ed.key('Mod+KeyB');
  p = await until(file, q => mainTrack(q).items.length === 3, '在两拍上切了两刀');
  assert.deepEqual(mainTrack(p).items.map(x => x.start), [0, 15, 30]);
  await ed.click(await ed.clip(mainIds(p)[1], 22));
  await ed.key('Delete');
  p = await until(file, q => mainTrack(q).items.length === 2, '删掉一拍');
  const out = path.join(dir, '踩点.out.mp4');
  await cli('export', file, out);
  // 原片第 2 秒换绿；删掉半秒以后换色点在成片 1.5 秒（第 45 帧），正好一拍上
  assert.equal(await colorAt(out, 1.4), 'red');
  assert.equal(await colorAt(out, 1.6), 'green');
});
