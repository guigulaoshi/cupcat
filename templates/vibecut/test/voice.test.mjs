// 听声音和定做法的纯计算：换气只在字和字之间找、分不清的不动；两次听写怎么比；规则表（core/sound-plan.mjs）怎么定、没过怎么退。声音都是造的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { breathLevel, chops, findBreaths, hush, measureVoice, pitched } from '../engine/tools/voice.mjs';
import { compareWords, damage, shakyAt } from '../engine/core/words.mjs';
import { decide, lighter, problemOf, summary } from '../engine/core/sound-plan.mjs';
import { checkManifest, paramValues } from '../engine/core/plugins.mjs';
import { refuses } from '../engine/tools/functions.mjs';
import { scanPlugins } from '../engine/tools/plugins.mjs';
import { noise, script, speak, tone } from './_voice.mjs';

const { words, gaps, seconds } = script(12, [3, 7]), breath = (at, db = -42, seed = 7) => ({ at, part: noise(4800, { seed }), db });

test('找换气：停顿里的气声找得出来，位置和轻重都对；字里的气声、开头结尾之外的字一个都不碰', () => {
  const s = speak(seconds, words, { extra: [breath(gaps[0] + 0.2), breath(gaps[1] + 0.2, -46), { at: words[5].from / 1000, part: noise(3200), db: -40 }] }), got = findBreaths(s, words);
  assert.equal(got.length, 2, JSON.stringify(got));
  got.forEach((x, i) => { assert.ok(Math.abs(x.from - gaps[i] - 0.2) < 0.05 && Math.abs(x.to - gaps[i] - 0.5) < 0.05, JSON.stringify(x)); assert.ok(x.peak < -15 && x.peak > -32, String(x.peak)); });
  for (const x of got) for (const w of words) assert.ok(x.to * 1000 <= w.from || x.from * 1000 >= w.to, `${w.text} 被碰到了`);
});

test('分不清的不动：漏认的字（有嗓音）、跟说话差不多响的、尖的擦音、紧贴着下一个字没有落下去的那一截', () => {
  const at = gaps[0] + 0.2, none = extra => findBreaths(speak(seconds, words, { extra: [extra] }), words);
  assert.deepEqual(none({ at, part: tone(0.3, 180), db: -42 }), [], '嗓音');
  const air = noise(4800), rough = Float32Array.from(tone(0.3, 180), (v, i) => v * 0.5 + air[i] * 0.45);
  assert.deepEqual(none({ at, part: rough, db: -42 }), [], '带气声的嗓音');
  assert.deepEqual(none(breath(at, -24)), [], '太响');
  assert.deepEqual(none({ at, part: noise(4800, { hiss: true }), db: -42 }), [], '太尖');
  const next = words[4].from / 1000, [x] = none({ at: next - 0.4, part: noise(6400), db: -42 });
  assert.ok(x && next - x.to >= 0.1, `字头的擦音留着：${JSON.stringify(x)}`);
  assert.deepEqual(findBreaths(speak(seconds, words, { extra: [breath(at)] }), []), [], '没听出字就不找');
  assert.ok(pitched(speak(1, [{ from: 0, to: 1000, text: '啊' }]), 0.2, 0.8) > 0.8);
});

test('压换气的增益：两头从原样渐变过去，中间正好压那么多', () => {
  const g = hush(4800, 48000, -14);
  assert.ok(g[0] === 1 && g.at(-1) === 1 && Math.abs(20 * Math.log10(g[2400]) + 14) < 0.01);
  for (let i = 1; i < g.length; i++) assert.ok(Math.abs(g[i] - g[i - 1]) < 0.01, '没有一下子跳的地方');
});

test('量录音：底噪、换气、低频、调子都量得出来', () => {
  const m = (extra, floor) => measureVoice(speak(seconds, words, { extra, floor }), words), quiet = m([breath(gaps[0] + 0.2)]), loud = m([], -40);
  assert.ok(quiet.loud === 1 && quiet.noise < -50 && quiet.tonal === 0, JSON.stringify(quiet));
  assert.ok(Math.abs(loud.noise + 20) < 5, String(loud.noise));
  const all = Math.floor(seconds * 10) / 10, rumble = m([{ at: 0, part: Float32Array.from({ length: all * 16000 }, (_, i) => Math.sin(2 * Math.PI * 45 * i / 16000)), db: -32 }]);
  assert.equal(rumble.tonal, 0, '低频晃动不当成音乐');
  assert.ok(rumble.rumble > -20 && quiet.rumble < -40, `${rumble.rumble} ${quiet.rumble}`);
  const music = m([{ at: 0, part: tone(all, 220), db: -40 }]);
  assert.ok(music.tonal > 0.5 && Math.abs(music.tone + 20) < 5, JSON.stringify(music));
});

test('回声：停顿前收声拖得长的折成秒数，干脆的接近没有，停顿太少的量不出', () => {
  const far = script(16, [2, 5, 8, 11]), tail = Float32Array.from(tone(0.6), (v, i) => v * 10 ** (-3 * i / 16000 / 0.9)), echo = extra => measureVoice(speak(far.seconds, far.words, { extra }), far.words).echo;
  const wet = echo(far.gaps.map(g => ({ at: g, part: tail, db: -28 }))), dry = echo([]);
  assert.ok(wet > 0.6 && wet < 1.4, String(wet)); assert.ok(dry < 0.3, String(dry));
  const run = script(12); assert.equal(measureVoice(speak(run.seconds, run.words), run.words).echo, null);
});

test('断字：说到一半忽然死静的找得出来；整体变小声、字本来就停的不算', () => {
  const s = speak(seconds, words), cut = s.slice(), half = s.map(v => Math.round(v / 2)), k = Math.round((words[6].from / 1000 + 0.1) * 16000);
  cut.fill(0, k, k + 1600);
  assert.deepEqual(chops(s, cut, words).map(x => x.text), [words[6].text]);
  assert.deepEqual(chops(s, half, words), []);
});

test('同几处换气前后比低了多少', () => {
  const spots = [{ from: gaps[0] + 0.2, to: gaps[0] + 0.5 }], a = breathLevel(speak(seconds, words, { extra: [breath(gaps[0] + 0.2, -40)] }), words, spots), b = breathLevel(speak(seconds, words, { extra: [breath(gaps[0] + 0.2, -54)] }), words, spots);
  assert.ok(Math.abs(a - b - 14) < 1, `${a} ${b}`);
});

const w = (text, at = 0, step = 200) => [...text].map((ch, i) => ({ text: ch, from: at + i * step, to: at + i * step + 150 }));
test('两次听写对着比：少的、变的、多的各是各的；重复的字按时间对；本来就拿不准的地方不算', () => {
  const pick = c => [c.gone, c.changed, c.added].map(l => l.map(x => x.text + (x.to || '')).join());
  assert.deepEqual(pick(compareWords(w('今天天气很好'), w('今天天气很好'))), ['', '', '']);
  const was = w('今天天气很好我们走吧');
  assert.deepEqual(pick(compareWords(was, was.filter((_, i) => i !== 2))), ['天', '', '']);
  assert.deepEqual(pick(compareWords(was, was.map((x, i) => (i === 4 ? { ...x, text: '真' } : x)))), ['', '很真', '']);
  assert.deepEqual(pick(compareWords(was, [...was.slice(0, 6), { text: '啊', from: 1160, to: 1190 }, ...was.slice(6)])), ['', '', '啊']);
  assert.deepEqual(pick(compareWords(was, [])), [was.map(x => x.text).join(), '', '']);
  assert.equal(compareWords(w('好'), w('好', 5000)).gone.length, 1, '隔了几秒的不是同一个字');
  const after = was.map((x, i) => (i === 4 ? { ...x, text: '真' } : x)).filter((_, i) => i !== 8), shaky = shakyAt(was, [was.map((x, i) => (i === 4 ? { ...x, text: '狠' } : x))]);
  assert.deepEqual(shaky, [0.8]);
  const real = damage(was, after, shaky);
  assert.deepEqual([real.gone.map(x => x.text), real.changed, real.unsure], [['走'], [], 1]);
});

const talk = { words: 400, spoken: 0.8, noise: -37, gap: 5, breaths: 9, loud: 8, rumble: -50, tonal: 0, tone: null, echo: null, lufs: -24, tp: -5 };
const plan = (more, ask) => { const p = decide({ ...talk, ...more }, ask); return p.steps.map(s => `${s.fn}${s.params.limit ?? s.params.level ?? ''}`).join(' '); };
test('怎么定：底噪、风声、音乐、现场声、没人说话各走各的；顺序总是降噪 → 去气口 → 响度；不让做的不做', () => {
  assert.equal(plan(), 'denoise100 breathssoft loudness');
  assert.equal(plan({ noise: -50 }), 'denoise30 breathssoft loudness');
  assert.equal(plan({ noise: -60 }), 'breathssoft loudness', '本来就干净的不降噪');
  assert.equal(plan({ noise: -60, loud: 0 }), 'loudness');
  assert.equal(plan({ noise: -20, loud: 0 }), 'denoise100 breathssoft loudness', '底噪盖着的换气降完噪再找');
  const field = { noise: -12, spoken: 0.3, loud: 0 };
  assert.equal(plan(field), 'loudness', '现场声默认留着环境声');
  assert.equal(plan({ ...field, rumble: -14 }), 'loudness', '现场的风声也留着');
  assert.equal(plan({ noise: -12, loud: 0 }), 'loudness', '一直在说话、但环境声很大的，也当现场');
  assert.match(decide({ ...talk, ...field }).skipped[0].why, /环境声留着；想让说话更清楚就说一声/);
  assert.equal(plan(field, { ambience: 'less' }), 'denoise12 loudness', '用户要压低一点');
  assert.equal(plan({ ...field, noise: -45 }, { ambience: 'less' }), 'loudness', '本来就很轻的不压');
  assert.equal(plan(field, { ambience: 'clear' }), 'denoise100 breathssoft loudness', '用户要听清说话');
  assert.equal(plan({}, { ambience: 'keep' }), 'breathssoft loudness', '口播也能留着环境声');
  assert.equal(plan({ noise: -12, rumble: -14 }, { ambience: 'clear' }), 'repair breathssoft loudness');
  assert.equal(plan({ noise: -5, rumble: -14 }, { ambience: 'clear' }), 'denoise100 breathssoft loudness', '低频不是大头的不算风声');
  assert.equal(plan({ noise: -20, tonal: 0.3, tone: -20 }), 'separate breathssoft loudness');
  assert.equal(plan({ noise: -32, tonal: 0.3, tone: -31 }), 'denoise100 breathssoft loudness', '很小声的音乐降噪就够');
  assert.equal(plan({ noise: -5, tonal: 0.3, tone: -3 }), '', '像唱歌的不动');
  assert.equal(plan({ noise: -5, tonal: 0.3, tone: -20, spoken: 0.3 }), '');
  assert.equal(plan({ words: 0, spoken: 0 }), '');
  assert.equal(plan({ lufs: -14.2, tp: -1.5 }), 'denoise100 breathssoft');
  assert.equal(plan({}, { skip: ['denoise'], level: 'strong', lufs: -16 }), 'breathsstrong loudness');
  assert.equal(plan({ noise: -12, rumble: -14 }, { skip: ['repair'], ambience: 'clear' }), 'denoise100 breathssoft loudness', '不让去风声的照常降噪');
  assert.equal(decide({ ...talk, noise: -12, rumble: -14 }, { ambience: 'clear' }).steps[0].params.breath, false, '去风声时不顺带压换气，后面单独去气口');
  assert.match(decide({ ...talk, echo: 0.9 }).notes.join(), /回声/);
});

test('没过复核往轻了退；没有更轻的就不做', () => {
  const step = (fn, params) => ({ fn, params });
  assert.deepEqual(lighter(step('denoise', { limit: 100 })), step('denoise', { limit: 30 }));
  assert.deepEqual(lighter(step('denoise', { limit: 30 })), step('denoise', { limit: 12 }));
  assert.equal(lighter(step('denoise', { limit: 12 })), null);
  assert.equal(lighter(step('denoise', { limit: 100 }), { has: () => false }), null, '选的那种没有轻重可调');
  assert.deepEqual(lighter(step('separate', {})), step('denoise', { limit: 30 }));
  assert.deepEqual(lighter(step('breaths', { level: 'strong' })), step('breaths', { level: 'soft' }));
  assert.equal(lighter(step('loudness', {})), null);
  const list = n => Array.from({ length: n }, () => ({ text: '字', at: 1 })), of = (fn, g, c, cut = 0, total = 400) => problemOf(fn, { total, gone: list(g), changed: list(c) }, list(cut));
  assert.equal(of('denoise', 1, 2), '');
  assert.match(of('denoise', 3, 0), /少了 3 个字/); assert.match(of('denoise', 0, 7), /7 个字听着变了/);
  assert.match(of('denoise', 0, 0, 1, 100), /1 处断字/); assert.match(of('breaths', 2, 0, 0, 100), /少了/);
  assert.equal(of('loudness', 0, 20), '', '响度只动音量'); assert.match(of('loudness', 0, 0, 2), /断字/);
});

test('小结：用了什么、为什么、哪步退了、没做什么、核对结果都写上', () => {
  const p = decide({ ...talk, noise: -60 }), text = summary({ name: '旁白', measured: { ...talk, noise: -60 }, plan: p, done: [{ ...p.steps[0], by: '甲', note: '压了 8 处' }], back: [{ step: p.steps[1], why: '2 处断字', to: null }], check: { total: 400, gone: [], changed: [], chops: 0, unsure: 2 } });
  for (const re of [/^「旁白」声音处理好了：去气口（压低）\n/, /去气口（压低）：听得出来的换气 8 处；压了 8 处（甲）/, /退了一步：响度（-14 LUFS），2 处断字，这一样没做/, /没做降噪：底噪比说话低 60 dB/, /400 个字都在，没有变，没有断字；另有 2 处原声自己/]) assert.match(text, re);
  assert.match(summary({ name: '歌', measured: { ...talk, words: 0 }, plan: decide({ ...talk, words: 0 }), done: [] }), /^「歌」声音没动\n- 没听出有人在说话/);
});

test('先后顺序写在拒绝规则里：去气口、响度做过的不再降噪；响度做过的不再去气口；降过噪的能去气口，去过气口的能做响度', async () => {
  const { plugins } = await scanPlugins(), no = (a, b) => refuses(plugins.find(x => x.id === a), b, plugins), denoisers = ['denoise-df3', 'denoise-mossformer2', 'repair-clearvoice'];
  for (const d of denoisers) { assert.ok(no(d, 'breaths-funasr') && no(d, 'loudness'), d); assert.ok(!no('breaths-funasr', d), d); }
  assert.ok(no('breaths-funasr', 'loudness') && no('breaths-funasr', 'breaths-funasr') && no('separate-demucs', 'breaths-funasr'));
  assert.ok(!no('loudness', 'breaths-funasr') && !no('breaths-funasr', 'separate-demucs'));
});

test('插件规矩：参数能写只许填的几个值；要逐字时间的只能处理整条素材', () => {
  const m = { id: 'x', version: '1', apiVersion: 1, kind: 'process', entry: 'a.mjs', license: 'MIT', input: 'clip', apply: 'sound', words: true, params: { level: { type: 'string', default: 'a', options: ['a', 'b'] } } };
  assert.deepEqual(checkManifest(m), []);
  assert.match(checkManifest({ ...m, input: 'mix', apply: 'captions' }).join(), /words/);
  assert.match(checkManifest({ ...m, params: { level: { type: 'string', default: 'c', options: ['a'] } } }).join(), /options/);
  assert.deepEqual(paramValues(m, { level: 'b' }), { level: 'b' });
  assert.throws(() => paramValues(m, { level: 'z' }), /level 只能是 a、b/);
});
