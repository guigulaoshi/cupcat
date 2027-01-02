// 自动处理声音和去气口的命令（engine/tools/sound.mjs、plugins/breaths-funasr）：声音是造的，听写是假的（固定几处该有字，那里响着才算听见），降噪是自己放的假实现，不用装模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDoc } from '../engine/store.mjs';
import { findPlugin, runProcess } from '../engine/tools/plugins.mjs';
import { listPast } from '../engine/past.mjs';
import { noise, script, speak, wav } from './_voice.mjs';

const own = process.env.VIBECUT_USER_DIR, CLI = fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url)), dir = path.join(tmpdir(), `声音-${process.pid}`), ears = path.join(dir, '假听写.mjs'), heard = path.join(dir, 'heard.txt'), runs = path.join(dir, 'runs.txt');
const env = { ...process.env, VIBECUT_GRACE_MS: '0', VIBECUT_LISTEN: `"${process.execPath}" "${ears}"` };
const cli = (args, more = {}) => new Promise((ok, no) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...env, ...more } }, (e, out, err) => (e ? no(new Error(err || e.message)) : ok(out.trim()))));
const { words, gaps, seconds } = script(40, [5, 15, 25]), breath = at => ({ at, part: noise(4800), db: -42 });

test.before(async () => {
  await rm(own, { recursive: true, force: true }); await mkdir(path.join(own, 'plugins', 'my-denoise'), { recursive: true }); await mkdir(dir, { recursive: true });
  // 假听写：给好的那几处，够响的才回这个字
  await writeFile(ears, `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const words = ${JSON.stringify(words)}, a = process.argv.slice(2);
appendFileSync(${JSON.stringify(heard)}, 'x');
for (let i = 0; i < a.length; i += 2) {
  const b = readFileSync(a[i]), at = b.indexOf('data', 12, 'latin1') + 8, bytes = b.readUInt16LE(34) / 8, late = i === 4 ? 37 : 0;
  const loud = w => { let s = 0, n = 0; if (at + (w.to + late) * 16 * bytes > b.length) return false; for (let k = (w.from + late) * 16; k < (w.to + late) * 16; k++, n++) s += (b.readIntLE(at + k * bytes, bytes) / 2 ** (8 * bytes - 1)) ** 2; return Math.sqrt(s / n) > .05; };
  writeFileSync(a[i + 1], JSON.stringify({ words: words.filter(loud).map(w => ({ ...w, from: w.from + late, to: w.to + late })) }));
}`);
  // 自己放的降噪：EATS 写着压多少 dB 以上会吃字（把三个字抹掉）；跑一次记一笔
  await writeFile(path.join(own, 'plugins', 'my-denoise', 'plugin.json'), JSON.stringify({ id: 'my-denoise', name: '降噪', by: '我的降噪', version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'clip', apply: 'sound', audio: { rate: 48000 }, license: 'MIT', functions: ['denoise'], params: { limit: { type: 'float', default: 100 } } }));
  await writeFile(path.join(own, 'plugins', 'my-denoise', 'run.mjs'), `import { appendFile } from 'node:fs/promises';
const { read, done, path, run } = await import(process.env.VIBECUT_PLUGIN_LIB);
const { input, work, params } = await read(), words = ${JSON.stringify(words)};
await appendFile(${JSON.stringify(runs)}, params.limit + '\\n');
const eat = params.limit > Number(process.env.EATS || 1000) ? words.slice(10, 13).map(w => "volume=0:enable='between(t," + (w.from / 1000 - .03) + ',' + (w.to / 1000 + .03) + ")'").join(',') : 'anull';
await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-af', eat, '-c:a', 'pcm_s24le', path.join(work, 'sound.wav')]); done({ files: { sound: 'sound.wav' } });`);
  await cli(['functions', 'use', 'denoise', 'my-denoise']);
});
test.after(() => rm(dir, { recursive: true, force: true }));

// 一份工程，放两段同一份声音；回 { doc, a, b, src }
async function seed(name, samples) {
  const src = path.join(dir, `${name}.wav`), doc = path.join(dir, `${name}.otio`);
  await writeFile(src, wav(samples)); await writeFile(runs, ''); await writeFile(heard, '');
  await cli(['new', doc]); const { media: [m] } = JSON.parse(await cli(['media', doc, src]));
  const add = at => cli(['do', doc, JSON.stringify({ type: 'add', item: { kind: 'audio', media: m, duration: 60 }, newTrack: { type: 'audio' }, at })]).then(t => JSON.parse(t).results[0]);
  return { doc, src, a: await add(0), b: await add(60), m };
}
const playing = async (doc, id) => { const { project: p } = await readDoc(doc); const c = p.tracks.flatMap(t => t.items).find(x => x.id === id), chain = []; for (let k = c.media; k; k = p.media[k].from) chain.unshift(p.media[k].made || '原声'); return { chain, media: p.media[c.media], duration: c.duration }; };
const pcm = (file, rate = 48000) => new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-i', file, '-ar', String(rate), '-ac', '1', '-f', 's32le', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 }, (e, out) => (e ? no(e) : ok(new Int32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length))))));
const rms = (x, from, to) => { let s = 0; for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) s += (x[i] / 2 ** 31) ** 2; return 10 * Math.log10(s / ((to - from) * 48000)); };
const talk = speak(seconds, words, { floor: -60, extra: gaps.map(g => breath(g + 0.2)) });

test('去气口：只有换气那几处变小声，压低约 14 dB、几乎去掉约 32 dB；别的采样一个不差、长度不变；同一份只听一遍', async () => {
  const { doc, a, b, src } = await seed('气口', talk), soft = JSON.parse(await cli(['breaths', doc, a])), strong = JSON.parse(await cli(['breaths', doc, b, '--level', 'strong']));
  assert.equal(soft.data[a].breaths.length, gaps.length);
  assert.equal(await readFile(heard, 'utf8'), 'x', '第二次用听好的那份');
  const was = await pcm(src), down = async r => {
    const now = await pcm(r.files[0]), spots = r.data[r.clips[0]].breaths;
    assert.equal(now.length, was.length);
    let moved = 0; for (let i = 0; i < now.length; i++) if (Math.abs(now[i] - was[i]) > 2 ** 9 && !spots.some(x => i >= x.from * 48000 - 1 && i <= x.to * 48000 + 1)) moved++;
    assert.equal(moved, 0, '换气以外的地方动了');
    for (const x of spots) assert.ok(!words.some(w => x.from * 1000 < w.to && x.to * 1000 > w.from), '碰到字了');
    return rms(was, spots[0].from + 0.05, spots[0].to - 0.05) - rms(now, spots[0].from + 0.05, spots[0].to - 0.05);
  };
  assert.ok(Math.abs(await down(soft) - 14) < 0.5); assert.ok(Math.abs(await down(strong) - 32) < 1);
  await assert.rejects(cli(['breaths', doc, a]), /「去气口」做出来的素材/);
  await assert.rejects(cli(['breaths', doc, b, '--level', 'x']), /level 只能是 soft、strong/);
});

test('没装 FunASR：说清怎么装，工程不动，不拿别的凑合', async () => {
  const { doc, a } = await seed('没装', talk), before = await readFile(doc, 'utf8'), none = { VIBECUT_LISTEN: '', VIBECUT_PYTHON: '', CATBOX_TOOLS_DIR: path.join(dir, '空的'), VIBECUT_WORKSPACE: path.join(dir, '空的') };
  for (const c of ['breaths', 'sound']) await assert.rejects(cli([c, doc, a], none), /FunASR 没装[\s\S]*listen_words\.py" --setup/);
  assert.equal(await readFile(doc, 'utf8'), before);
});

test('自动处理：先说打算（工程不动），再做：降噪 → 去气口 → 响度，用选的那种降噪；同一份只做一遍、算一步；处理过的不再处理；能从原声重做、能换回原声', async () => {
  const { doc, a, b } = await seed('口播', talk), before = await readFile(doc, 'utf8');
  assert.match(await cli(['sound', doc, a, '--dry-run']), /打算这样处理声音：降噪（全力） → 去气口（压低） → 响度（-14 LUFS）/);
  assert.equal(await readFile(doc, 'utf8'), before); assert.equal(await readFile(runs, 'utf8'), '');
  const past = (await listPast(doc)).length, text = await cli(['sound', doc, a, b]);
  for (const re of [/「口播」声音处理好了：降噪（全力） → 去气口（压低） → 响度/, /我的降噪/, /压了 3 处，从比说话低 \d+ dB 到低 \d+ dB/, /40 个字都在，没有变，没有断字/]) assert.match(text, re);
  const chain = ['原声', 'my-denoise', 'breaths-funasr', 'loudness'];
  for (const id of [a, b]) { const p = await playing(doc, id); assert.deepEqual([p.chain, p.duration], [chain, 60]); assert.deepEqual(p.media.params, { lufs: -14, tp: -1 }); }
  assert.equal((await listPast(doc)).length, past + 1, '整件事是一步'); assert.equal(await readFile(runs, 'utf8'), '100\n');
  const done = await readFile(doc, 'utf8');
  assert.match(await cli(['sound', doc, a]), /已经处理过/);
  assert.equal(await readFile(doc, 'utf8'), done);
  assert.match(await cli(['sound', doc, a, '--redo', '--skip', 'loudness,denoise', '--breaths', 'strong']), /去气口（几乎去掉）/);
  assert.deepEqual((await playing(doc, a)).chain, ['原声', 'breaths-funasr']); assert.deepEqual((await playing(doc, b)).chain, chain, '别的片段不动');
  await cli(['sound', doc, a, b, '--undo']);
  for (const id of [a, b]) assert.deepEqual((await playing(doc, id)).chain, ['原声']);
  assert.equal(await readFile(runs, 'utf8'), '100\n', '做好的直接用');
  for (const [args, re] of [[['--skip', 'x'], /--skip 只认/], [['--breaths', 'x'], /--breaths 只能是/], [['--limit', '3'], /sound 没有 --limit/]]) await assert.rejects(cli(['sound', doc, a, ...args]), re);
});

test('复核：吃字的那一档退到轻的；都吃字就不降噪，别的照做，小结里写清', async () => {
  const one = await seed('吃字', talk), text = await cli(['sound', one.doc, one.a], { EATS: '30' });
  assert.match(text, /退了一步：降噪（全力），少了 3 个字：「.」「.」「.」，改用降噪（中等）/);
  assert.match(text, /声音处理好了：降噪（中等） → 去气口（压低） → 响度/);
  assert.equal(await readFile(runs, 'utf8'), '100\n30\n');
  assert.deepEqual((await playing(one.doc, one.a)).chain, ['原声', 'my-denoise', 'breaths-funasr', 'loudness']);
  const two = await seed('都吃字', talk), all = await cli(['sound', two.doc, two.a], { EATS: '0' });
  assert.match(all, /降噪（轻），少了 3 个字[^\n]*这一样没做/);
  assert.deepEqual((await playing(two.doc, two.a)).chain, ['原声', 'breaths-funasr', 'loudness']);
});

test('去风声：有低频风声时代替降噪；选的那种自己压换气、关不掉的，不再叠一遍去气口', async () => {
  const own2 = path.join(own, 'plugins', 'my-repair');
  await mkdir(own2, { recursive: true });
  await writeFile(path.join(own2, 'plugin.json'), JSON.stringify({ id: 'my-repair', name: '去风声', version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'clip', apply: 'sound', audio: { rate: 48000 }, license: 'MIT', functions: ['repair'] }));
  await writeFile(path.join(own2, 'run.mjs'), `const { read, done, path, run } = await import(process.env.VIBECUT_PLUGIN_LIB); const { input, work } = await read(); await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-af', 'highpass=f=90', '-c:a', 'pcm_s24le', path.join(work, 'sound.wav')]); done({ files: { sound: 'sound.wav' } });`);
  await cli(['functions', 'use', 'repair', 'my-repair']);
  const rumble = Float32Array.from({ length: Math.floor(seconds * 16000) }, (_, i) => Math.sin(2 * Math.PI * 45 * i / 16000)), { doc, a } = await seed('风声', speak(seconds, words, { extra: [{ at: 0, part: rumble, db: -32 }, ...gaps.map(g => breath(g + 0.2))] }));
  assert.match(await cli(['sound', doc, a, '--ambience', 'clear']), /声音处理好了：去风声 → 响度[\s\S]*没做去气口：[^\n]*不叠两遍/);
  assert.deepEqual((await playing(doc, a)).chain, ['原声', 'my-repair', 'loudness']);
});

test('自带的降噪、去风声：轻重和「不压换气」传得到脚本；没给就照原来的', async () => {
  const log = path.join(dir, 'args.json'), fake = path.join(dir, '记参数.mjs'), cmd = `"${process.execPath}" "${fake}"`;
  await writeFile(fake, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`);
  process.env.VIBECUT_DENOISE = process.env.VIBECUT_REPAIR = cmd;
  try {
    const args = async (id, params) => { await runProcess(await findPlugin(id), { input: 'a.wav', work: dir, params }); return JSON.parse(await readFile(log, 'utf8')).slice(8).join(' '); };
    assert.deepEqual([await args('denoise-df3', { limit: 100 }), await args('denoise-df3', { limit: 12 })], ['', '--atten-lim-db 12']);
    assert.deepEqual([await args('repair-clearvoice', { breath: true }), await args('repair-clearvoice', { breath: false })], ['', '--no-breath']);
  } finally { delete process.env.VIBECUT_DENOISE; delete process.env.VIBECUT_REPAIR; }
});

test('没人说话的、处理不着的：声音原样不动，工程里不多出素材', async () => {
  const { doc, a } = await seed('空镜', speak(6, [], { floor: -30 }));
  assert.match(await cli(['sound', doc, a]), /声音没动\n- 没听出有人在说话/);
  assert.deepEqual((await playing(doc, a)).chain, ['原声']); assert.equal(Object.keys((await readDoc(doc)).project.media).length, 1);
});

test('视频片段：画面不动，声音换成处理好的那份，换回原声就是去掉它', async () => {
  const src = path.join(dir, 'v.wav'), mp4 = path.join(dir, 'v.mp4'), doc = path.join(dir, '视频.otio');
  await writeFile(src, wav(talk));
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=red:s=64x64:r=30:d=${seconds}`, '-i', src, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4], e => (e ? no(e) : ok())));
  await cli(['new', doc]); const { media: [m] } = JSON.parse(await cli(['media', doc, mp4])); await cli(['do', doc, JSON.stringify({ type: 'add', item: { kind: 'video', media: m, duration: 90 }, at: 0 })]);
  const clip = async () => { const { project: p } = await readDoc(doc); const c = p.tracks[0].items[0]; return { id: c.id, media: c.media, made: p.media[c.props.sound]?.made }; }, { id } = await clip();
  await cli(['sound', doc, id]);
  assert.deepEqual(await clip(), { id, media: m, made: 'loudness' });
  await cli(['sound', doc, id, '--undo']);
  assert.deepEqual(await clip(), { id, media: m, made: undefined });
});

test('环境声留多少只认 keep、less、clear；没写对的说清楚，不动工程', async () => {
  const { doc, a } = await seed('环境声', talk);
  await assert.rejects(cli(['sound', doc, a, '--ambience', 'loud']), /--ambience 只能是 keep（环境声留着）、less（压低一点）或 clear（说话清楚为主）/);
  assert.match(await cli(['sound', doc, a, '--dry-run', '--ambience', 'keep']), /没做降噪：你说了留着环境声/);
});
