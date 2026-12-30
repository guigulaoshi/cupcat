// 字幕跟声音对时间：逐字对上、记着对着哪段声音、剪过声音查得出、realign 对回去、交付前拦下
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOP, alignCaptions, levelsOf, snapAll, toFrames, voiced } from '../engine/core/caption-align.mjs';
import { captionDrift, captionItems } from '../engine/core/caption-voice.mjs';
import { createProject } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { fromOtio, toOtio } from '../engine/core/otio.mjs';
import { checkCaptions, realign, withMix } from '../engine/tools/captions.mjs';
import { works } from '../engine/tools/plugins.mjs';
import { deliver, measureAudio } from '../engine/tools/deliver.mjs';
import { IS_WIN } from '../engine/tools/portable.mjs';
import { readDoc, writeDoc } from '../engine/store.mjs';

const trackOf = (p, id) => p.tracks.find(t => t.items.some(c => c.id === id)).id;
const run = promisify(execFile), step = (p, op) => apply(p, op).project, chars = (text, from, each = 200) => [...text].map((ch, i) => ({ text: ch, from: from + i * each, to: from + (i + 1) * each }));

test('逐字对上：认错几个字、标点、大小写都不碍事；声音里没有的说找不着；头尾靠到真开口、收声的地方', () => {
  const words = [...chars('今天去看大铺布，', 1000), ...chars('ihop吃早饭', 5000)], caps = [{ id: 'a', text: '今天去看大瀑布' }, { id: 'b', text: '这句已经剪掉了' }, { id: 'c', text: 'IHOP 吃早饭' }];
  const got = alignCaptions(caps, words, [[1080, 2500], [4900, 6500]]);
  assert.deepEqual(got.map(x => [x.id, x.from, x.to]), [['a', 1080, 2500], ['b', null, null], ['c', 4900, 6500]]);
  assert.deepEqual(alignCaptions(caps, words).map(x => x.from), [1000, null, 5000]);
  // 同一句说两遍，字幕也有两条：各对各的
  assert.deepEqual(alignCaptions([{ id: 'a', text: '好的好的' }, { id: 'b', text: '好的好的' }], [...chars('好的好的', 0), ...chars('好的好的', 3000)]).map(x => x.from), [0, 3000]);
  assert.deepEqual(toFrames([{ id: 'a', from: 0, to: 900 }, { id: 'b', from: 1000, to: 1900 }, { id: 'c', from: 4000, to: 4001 }], 30, 121).map(x => [x.start, x.end]), [[0, 30], [30, 60], [120, 121]]);
  const pcm = new Int16Array(16000 * 2); for (let i = 8000; i < 16000; i++) pcm[i] = Math.sin(i) * 9000; const on = voiced(levelsOf(pcm, 16000)); assert.equal(on.length, 1); assert.ok(Math.abs(on[0][0] - 500) <= HOP && Math.abs(on[0][1] - 1000) <= HOP, String(on));
});

test('开口的地方只归离它最近的那条：短句挨着时前一条不会只剩一帧，先后不颠倒', () => {
  const at = (sounds, ...from) => snapAll(from.map((f, i) => ({ id: String(i), from: f, to: (from[i + 1] ?? f + 900) })), sounds).map(x => x.from);
  assert.deepEqual(at([[1050, 3000]], 1000, 1200), [1050, 1200]); assert.deepEqual(at([[1050, 3000]], 900, 1040), [900, 1050]);
  assert.deepEqual(at([[1190, 3000]], 1000, 1150, 1180), [1000, 1150, 1190]); assert.deepEqual(at([[500, 900], [1100, 3000]], 700, 980), [500, 1100]);
  const words = [...chars('对，', 1000, 180), ...chars('然后我们就出发了', 1200)], got = alignCaptions([{ id: 'a', text: '对' }, { id: 'b', text: '然后我们就出发了' }], words, [[1060, 2900]]);
  assert.deepEqual(got.map(x => x.from), [1060, 1200]); assert.ok(toFrames(got, 30).every(x => x.end - x.start >= 4), JSON.stringify(toFrames(got, 30)));
});

// 一段 10 秒的录音，三条字幕各对着第 1、4、7 秒
const voice = () => {
  let p = createProject({ width: 320, height: 240, fps: 30 }), r = apply(p, { type: 'addMedia', media: { name: '录音', url: 'file:///a.wav', duration: 300, video: false, audio: true } }); const media = r.result;
  r = apply(r.project, { type: 'add', at: 0, newTrack: { type: 'audio' }, item: { kind: 'audio', media, duration: 300 } }); const clip = r.result;
  return { p: step(r.project, { type: 'captions', items: [{ start: 30, end: 60, text: '第一句话在这里' }, { start: 120, end: 150, text: '第二句话在这里' }, { start: 210, end: 240, text: '第三句话在这里' }] }), clip, media };
};

test('字幕记着对着哪段声音：只动了声音的查得出、说得出差几秒；一起动的不算；单独挪字幕是认它；存盘再读还在', () => {
  let { p, clip } = voice(); const ids = captionItems(p).map(c => c.id), drift = q => captionDrift(q).drift.map(d => [ids.indexOf(d.id), d.late == null ? null : Math.round(d.late * 10) / 10]);
  assert.deepEqual([captionItems(p).map(c => c.voice.at), captionDrift(p)], [[1, 4, 7], { drift: [], unknown: [] }]);
  const back = fromOtio(JSON.parse(JSON.stringify(toOtio(p)))); assert.deepEqual(captionItems(back).map(c => c.voice), captionItems(p).map(c => c.voice));
  // 声音开头剪掉 2 秒、整段往前挪：第一句没了，后面两句字幕晚了 2 秒
  const cut = step(step(p, { type: 'trim', id: clip, edge: 'start', delta: 60 }), { type: 'move', ids: [clip], track: trackOf(p, clip), at: 0 });
  assert.deepEqual(drift(cut), [[0, null], [1, 2], [2, 2]]);
  // 换成降过噪的那份、变小声：还是那段声音
  const m = apply(p, { type: 'addMedia', media: { name: '降噪', url: 'file:///b.wav', duration: 300, video: false, audio: true, from: p.tracks.flatMap(t => t.items).find(c => c.id === clip).media, made: 'denoise-df3' } });
  assert.deepEqual(drift(step(m.project, { type: 'replace', id: clip, media: m.result, in: 0 })), []);
  // 一起往后挪；单独挪一条字幕（用户就要它在那）
  assert.deepEqual(drift(step(p, { type: 'move', ids: [clip, ...ids], track: trackOf(p, clip), at: 30 })), []); assert.deepEqual(drift(step(p, { type: 'move', ids: [ids[1]], track: trackOf(p, ids[1]), at: 135 })), []);
  // 垫了音乐：认响的那层
  const bgm = apply(p, { type: 'addMedia', media: { name: '音乐', url: 'file:///m.mp3', duration: 900, video: false, audio: true } }), q = apply(bgm.project, { type: 'add', at: 0, newTrack: { type: 'audio' }, item: { kind: 'audio', media: bgm.result, duration: 300, props: { volume: 0.1 } } });
  const again = step(q.project, { type: 'captions', items: [{ start: 30, end: 60, text: '又一句' }] }); assert.ok(captionItems(again).every(c => c.voice.media !== bgm.result));
  // 改起止：不能叠到没列的那条上
  assert.throws(() => step(p, { type: 'retime', items: [{ id: ids[1], start: 220, end: 260 }] }), /重叠/); assert.deepEqual(captionItems(step(p, { type: 'retime', items: [{ id: ids[0], start: 40, end: 70 }] })).map(c => c.start), [40, 120, 210]);
});

test('字幕比开口早一点的刚建好就算跟上，之后声音再动照样查得出；换成防抖过的那份还认得是同一段声音', () => {
  // 声音从第 1.25 秒开始，字幕第 1 秒就出
  let p = createProject({ width: 320, height: 240, fps: 30 }), r = apply(p, { type: 'addMedia', media: { name: '片', url: 'file:///v.mp4', duration: 300, video: true, audio: true, width: 320, height: 240 } }); const raw = r.result;
  r = apply(r.project, { type: 'setting', key: 'magnet', value: false }); r = apply(r.project, { type: 'add', at: 37, newTrack: { type: 'audio' }, item: { kind: 'audio', media: raw, duration: 200, in: 30 } }); const clip = r.result;
  p = step(r.project, { type: 'captions', items: [{ start: 30, end: 90, text: '第一句' }, { start: 120, end: 150, text: '第二句' }] });
  assert.ok(captionItems(p)[0].voice.lead > 0.2); assert.deepEqual(captionDrift(p).drift, []); assert.deepEqual(captionDrift(fromOtio(JSON.parse(JSON.stringify(toOtio(p))))).drift, []);
  assert.deepEqual(captionDrift(step(p, { type: 'move', ids: [clip], track: trackOf(p, clip), at: 67 })).drift.map(d => Math.round(d.late * 10) / 10), [-1, -1]);
  // 防抖出来的是另登记的一份：从原片第 20 帧做起
  const m = apply(p, { type: 'addMedia', media: { name: '片（防抖）', url: 'file:///s.mp4', duration: 280, video: true, audio: true, width: 320, height: 240, made: 'steady-raft', was: { url: 'file:///v.mp4', in: 20 } } }), q = step(m.project, { type: 'replace', id: clip, media: m.result, in: 10 });
  assert.deepEqual(captionDrift(q), { drift: [], unknown: [] });
  // 防抖以后才建的字幕，换回原片也认得
  const again = step(q, { type: 'captions', items: [{ start: 60, end: 90, text: '又一句' }] }); assert.deepEqual(captionDrift(step(again, { type: 'replace', id: clip, media: raw, in: 30 })).drift, []);
});

test('识别插件用 DTW 的时间；realign 照声音对回去、字不动；剪过声音没对的不出片，记不得的听一遍来比', { skip: IS_WIN && '假 whisper 是带 #! 的脚本' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'captions-')), doc = path.join(dir, 'project', '剪辑.otio'), wav = path.join(dir, 'a.wav'), fake = path.join(dir, 'whisper.mjs'), told = path.join(dir, 'said.json'), log = path.join(dir, 'log'); await mkdir(path.dirname(doc));
  const had = [process.env.VIBECUT_WHISPER, process.env.CUPCAT_WHISPER_MODEL]; t.after(async () => { for (const [i, k] of ['VIBECUT_WHISPER', 'CUPCAT_WHISPER_MODEL'].entries()) if (had[i] === undefined) delete process.env[k]; else process.env[k] = had[i]; await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  // 第 1～2、4～5、7～8 秒有声音
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=10', '-af', "volume='if(between(t,1,2)+between(t,4,5)+between(t,7,8),1,0)':eval=frame", '-ar', '48000', wav]);
  // 假的 whisper：一个汉字拆成两个记号，自己给的时间是错的，DTW 的是对的（晚 0.14 秒）
  await writeFile(fake, `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2), said = JSON.parse(readFileSync(${JSON.stringify(told)}, 'utf8'));
appendFileSync(${JSON.stringify(log)}, a.join(' ') + '\\n');
const tokens = said.flatMap(([text, at]) => [...text].flatMap((ch, i) => { const b = Buffer.from(ch), t = Math.round((at + i * 0.13 + 0.14) * 100); return [b.subarray(0, 1), b.subarray(1)].filter(x => x.length).map(x => ({ text: x.toString('latin1'), offsets: { from: 9000, to: 9100 }, t_dtw: t })); }));
writeFileSync(a[a.indexOf('-of') + 1] + '.json', Buffer.from(JSON.stringify({ transcription: [{ text: '', offsets: { from: 0, to: 9000 }, tokens: [{ text: '[_BEG_]', offsets: { from: 0, to: 0 }, t_dtw: -1 }, ...tokens] }] }), 'latin1'));
`); await chmod(fake, 0o755); process.env.VIBECUT_WHISPER = fake; process.env.CUPCAT_WHISPER_MODEL = path.join(dir, 'ggml-large-v3-turbo-q5_0.bin'); await writeFile(process.env.CUPCAT_WHISPER_MODEL, '');
  await writeFile(told, JSON.stringify([['第一句话在这里，', 1.05], ['第二句话在这里，', 4.08], ['第三句话在这里', 6.93]]));
  let p = createProject({ width: 320, height: 240, fps: 30 }), r = apply(p, { type: 'addMedia', media: { name: '录音', url: `file://${wav}`, duration: 300, video: false, audio: true } });
  r = apply(r.project, { type: 'add', at: 0, newTrack: { type: 'audio' }, item: { kind: 'audio', media: r.result, duration: 300 } }); const clip = r.result; await writeDoc(doc, r.project, { rev: null });
  const cli = fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url)); await run(process.execPath, [cli, 'captions', doc]);
  const same = (p, want, why) => { const got = captionItems(p).map(c => [c.props.text, c.start]); assert.ok(got.length === want.length && got.every(([x, f], i) => x === want[i][0] && Math.abs(f - want[i][1]) <= 1), `${why}：${JSON.stringify(got)}`); };
  let now = await readDoc(doc); same(now.project, [['第一句话在这里', 30], ['第二句话在这里', 120], ['第三句话在这里', 210]], '靠到真开口的那一帧'); assert.match(await readFile(log, 'utf8'), /--dtw large\.v3\.turbo/);
  assert.equal((await checkCaptions(doc, now.project)).ok, true);
  // 改个字；开头剪掉半秒、声音往前挪：没对就不出片，说清哪几条、怎么办
  const first = captionItems(now.project)[0].id; p = step(step(step(now.project, { type: 'text', id: first, value: '第一句话在这儿' }), { type: 'trim', id: clip, edge: 'start', delta: 15 }), { type: 'move', ids: [clip], track: trackOf(now.project, clip), at: 0 });
  p = step(p, { type: 'props', ids: [clip], props: { volume: 1 } }); await writeDoc(doc, p, { rev: now.rev });
  const off = await checkCaptions(doc, p); assert.equal(off.ok, false); assert.match(off.detail, /3 条对不上：c\d+「第一句话在这儿」晚 0\.5 秒.*realign/);
  const { lufs } = await measureAudio(p); await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ loudness: { lufs, tp: 0 } })); let drawn = 0;
  await assert.rejects(deliver(doc, { progress: () => { drawn++; } }), /字幕没跟上声音（3 条对不上/); assert.equal(drawn, 0, '出画面以前就拦下');
  await writeFile(told, JSON.stringify([['第一句话在这里，', 0.55], ['第二句话在这里，', 3.58], ['第三句话在这里', 6.43]]));
  const done = await realign(doc); assert.ok(done.moved === 3 && Math.abs(done.most - 0.5) < 0.05 && !done.lost.length, JSON.stringify(done)); now = await readDoc(doc);
  same(now.project, [['第一句话在这儿', 15], ['第二句话在这里', 105], ['第三句话在这里', 195]], '字是改过的，时间是新的'); assert.equal((await checkCaptions(doc, now.project)).ok, true);
  // 听的工夫里工程改了：重听一遍，照改过的来；一直在改就报错，工程不动。识别字幕也一样
  const slow = async (body, times) => { const real = await readFile(fake, 'utf8'); await writeFile(fake, real.replace("import { appendFileSync", `import { execFileSync } from 'node:child_process';\nimport { appendFileSync`) + `\nif (readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length <= ${times}) execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(body)}]);`); await writeFile(log, ''); return () => writeFile(fake, real); };
  const url = f => new URL(`../engine/${f}`, import.meta.url).href, nudge = `import { edit } from ${JSON.stringify(url('store.mjs'))}; import { apply } from ${JSON.stringify(url('core/ops.mjs'))}; await edit(${JSON.stringify(doc)}, p => { const t = p.tracks.find(t => t.type === 'audio'), c = t.items[0]; return apply(p, { type: 'move', ids: [c.id], track: t.id, at: c.start + 3 }); });`;
  let back = await slow(nudge, 1); await realign(doc); await back(); assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 2, '重听了一遍'); assert.equal((await checkCaptions(doc, (await readDoc(doc)).project)).ok, true);
  back = await slow(nudge, 99); await assert.rejects(realign(doc), /一直在改/); const count = (await readDoc(doc)).project.tracks.length; await assert.rejects(run(process.execPath, [cli, 'captions', doc]), /声音改过/); await back(); assert.equal((await readDoc(doc)).project.tracks.length, count);
  let mix = ''; await assert.rejects(withMix((await readDoc(doc)).project, async wav => { mix = wav; assert.ok(existsSync(wav) && works.has(path.dirname(wav)), '登记着，命令被打断也收得掉'); throw new Error('坏了'); }), /坏了/); assert.deepEqual([existsSync(path.dirname(mix)), works.has(path.dirname(mix))], [false, false], '混出来的声音不留下');
  // 把声音放回开头再接着
  { const n = await readDoc(doc), t = n.project.tracks.find(t => t.type === 'audio'); await writeDoc(doc, step(n.project, { type: 'move', ids: [t.items[0].id], track: t.id, at: 0 }), { rev: n.rev }); await realign(doc); now = await readDoc(doc); }
  // 放不下的留在原处、报出来，别的照样对：第二句的位置让一条找不着的长字幕占着
  { const n = await readDoc(doc), t = n.project.tracks.find(t => t.role === 'captions'), [a, b, c] = t.items; const q = step(step(n.project, { type: 'retime', items: [{ id: c.id, start: 270, end: 290 }] }), { type: 'retime', items: [{ id: b.id, start: 240, end: 260 }] }); const wall = step(q, { type: 'add', at: 100, track: t.id, item: { kind: 'text', duration: 60, props: { text: '画外说明没念出来' } } }); await writeDoc(doc, wall, { rev: n.rev });
    const got = await realign(doc), after = (await readDoc(doc)).project; assert.deepEqual(got.lost.map(x => x.text).sort(), ['画外说明没念出来', '第二句话在这里'].sort()); const at = x => after.tracks.flatMap(t => t.items).find(i => i.id === x.id).start; assert.deepEqual([at(b), Math.abs(at(c) - 195) <= 1, Math.abs(at(a) - 15) <= 1], [240, true, true]);
    await writeDoc(doc, now.project, { rev: (await readDoc(doc)).rev }); now = await readDoc(doc); }
  // 以前做的工程没记过、也没标字幕轨标记不管：听一遍，差半秒以上的拦下；一样的不重听
  const old = structuredClone(now.project); for (const c of captionItems(old)) { delete c.voice; c.start += 25; } await writeFile(log, '');
  const ear = await checkCaptions(doc, old); assert.equal(ear.ok, false); assert.match(ear.detail, /晚 0\.8 秒/); await checkCaptions(doc, old); assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 1);
  // 识别用不了的电脑：不拦，说一声没核对
  await writeFile(told, '坏的'); for (const c of captionItems(old)) c.start -= 1; const none = await checkCaptions(doc, old); assert.equal(none.ok, true); assert.match(none.detail, /没核对成/);
  // 认定现在的时间就是对的
  await writeDoc(doc, old, { rev: now.rev }); await realign(doc, { keep: true }); assert.deepEqual(captionDrift((await readDoc(doc)).project), { drift: [], unknown: [] });
});
