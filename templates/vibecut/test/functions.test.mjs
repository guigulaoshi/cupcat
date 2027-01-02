// 功能和它们的实现（engine/functions.json、engine/tools/functions.mjs）：表写得全、中英文都有；选了哪种存在用户自己的目录里，命令照选的找；
// 用户自己做的实现照同一套规矩认，不盖自带的；选的那种没了说清楚、不悄悄换；做过的不因改选择重算
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FUNCTIONS, CATEGORIES, askWords, handleFunctions, listFunctions, pluginFor, refuses, resetImpl, useImpl } from '../engine/tools/functions.mjs';
import { loadModels, ownModels } from '../engine/tools/models.mjs';
import { findPlugin, scanPlugins } from '../engine/tools/plugins.mjs';
import { loadRegistry } from '../features/check.mjs';
import { readDoc } from '../engine/store.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { steadyFrom } from '../engine/in-use.mjs';
import { loudnessTarget } from '../engine/tools/deliver.mjs';

const own = process.env.VIBECUT_USER_DIR, CLI = fileURLToPath(new URL('../engine/tools/cli.mjs', import.meta.url));
const cli = (...args) => new Promise((ok, no) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '0' } }, (e, out, err) => (e ? no(new Error(err || e.message)) : ok(out.trim()))));
// 用户自己的一个降噪：把声音原样交回，跑一次记一笔
const runs = path.join(own, 'runs.txt');
async function make(id, more = {}, code) {
  const dir = path.join(own, 'plugins', id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: '降噪', by: `${id} 模型`, version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'clip', apply: 'sound', audio: { rate: 48000 }, license: 'MIT', functions: ['denoise'], ...more }));
  await writeFile(path.join(dir, 'run.mjs'), code || `import { appendFile, copyFile } from 'node:fs/promises';
const { read, done, path } = await import(process.env.VIBECUT_PLUGIN_LIB);
const { input, work } = await read();
await appendFile(${JSON.stringify(runs)}, '${id}\\n'); await copyFile(input, path.join(work, 'sound.wav')); done({ files: { sound: 'sound.wav' } });`);
  return dir;
}
test.beforeEach(async () => { await rm(own, { recursive: true, force: true }); await mkdir(own, { recursive: true }); });

test('功能表：默认的实现都在、都合适，没有用不了的；每样名字、说明、步骤都有中英文；功能清单的编号都对得上', async () => {
  const { functions, broken, error } = await listFunctions(), HAN = /[㐀-鿿]/, bad = [], reg = new Set(loadRegistry().features.map(f => f.id));
  assert.deepEqual([broken, error], [[], undefined]);
  assert.equal(new Set(FUNCTIONS.map(f => f.id)).size, FUNCTIONS.length);
  const both = (who, zh, en) => { if (!zh || !(en || !HAN.test(zh)) || HAN.test(en || '')) bad.push(`${who}：${zh} / ${en}`); };
  for (const f of functions) {
    assert.ok(CATEGORIES.some(c => c.id === f.category), f.id);
    assert.equal(f.problem, '', f.id); assert.equal(f.chosen, f.default);
    both(f.id, f.name, f.en.name); both(f.id, f.about, f.en.about);
    for (const x of f.impls) {
      const who = `${f.id}/${x.id}`;
      assert.equal(x.problem, '', who); assert.ok(x.how.length > 1, `${who} 没写怎么做的`);
      if (x.feature) assert.ok(reg.has(x.feature), who);
      both(who, x.by, x.en.by); both(who, x.about, x.en.about); if (x.speed) both(who, x.speed, x.en.speed);
      assert.equal(x.en.how?.length, x.how.length, `${who} 的步骤中英文要一样多`); x.how.forEach((t, i) => both(who, t, x.en.how[i]));
      for (const u of x.uses) { both(who, u.name, u.en); if (u.license) both(who, u.license, u.licenseEn); }
    }
  }
  assert.deepEqual(bad, []);
  const voice = functions.find(f => f.id === 'voice').impls[0];
  assert.equal(voice.commercial, false, '许可写着非商业的标出来');
  // 写了功能的插件都在表里
  for (const p of (await scanPlugins()).plugins) for (const id of p.functions || []) assert.ok(functions.some(f => f.id === id && f.impls.some(x => x.id === p.id)), `${p.id} → ${id}`);
});

test('换实现、用回默认：存在用户自己的目录里；没有的、当不了的不让选', async () => {
  assert.equal((await pluginFor('denoise')).id, 'denoise-df3');
  await useImpl('denoise', 'denoise-mossformer2');
  assert.deepEqual(JSON.parse(await readFile(path.join(own, 'functions.json'), 'utf8')), { picked: { denoise: 'denoise-mossformer2' } });
  assert.equal((await pluginFor('denoise')).id, 'denoise-mossformer2');
  assert.equal((await pluginFor('denoise', 'denoise-df3')).id, 'denoise-df3', '单次指定的不看选择');
  assert.equal((await pluginFor('repair')).id, 'repair-clearvoice', '别的功能不受影响');
  await resetImpl('denoise');
  assert.equal((await pluginFor('denoise')).id, 'denoise-df3');
  await assert.rejects(useImpl('denoise', 'nope'), /「降噪」没有 nope 这种实现/);
  await assert.rejects(useImpl('denoise', 'loudness'), /没有 loudness 这种实现/);
  await assert.rejects(useImpl('nope', 'x'), /没有这个功能/);
  await make('my-cut', { functions: ['matte'] });
  await assert.rejects(useImpl('matte', 'my-cut'), /结果要是 picture，它是 sound/);
});

test('选的那种没了、写坏了、记着选择的文件坏了：都说清楚，不悄悄用回默认的', async () => {
  await make('mine'); await useImpl('denoise', 'mine');
  await writeFile(path.join(own, 'plugins', 'mine', 'plugin.json'), '{');
  await assert.rejects(pluginFor('denoise'), /「降噪」选的实现 mine 用不了：plugin\.json 读不了[\s\S]*functions reset denoise/);
  await rm(path.join(own, 'plugins', 'mine'), { recursive: true });
  await assert.rejects(pluginFor('denoise'), /「降噪」选的实现 mine 不在了/);
  const f = (await listFunctions('denoise')).functions[0];
  assert.deepEqual([f.chosen, /不在了/.test(f.problem), f.impls.some(x => x.id === 'denoise-df3')], ['mine', true, true]);
  await writeFile(path.join(own, 'functions.json'), 'x');
  await assert.rejects(pluginFor('denoise'), /记着选了哪种实现的文件读不了/);
  assert.match((await listFunctions()).error, /记着选了哪种实现的文件读不了/);
});

test('用户自己做的实现：放进去就列得出来；跟自带的同名时自带的照用、那个列进用不了的；自己的模型清单坏了不耽误自带的', async () => {
  await make('mine'); await make('denoise-df3');
  await make('reader', { kind: 'tool', functions: ['voice'], usage: 'node run.mjs <稿子>', input: undefined, apply: undefined });
  const all = await listFunctions(), mine = all.functions.find(f => f.id === 'denoise').impls.find(x => x.id === 'mine');
  assert.deepEqual([mine.own, mine.by, mine.problem], [true, 'mine 模型', '']);
  assert.ok(!(await findPlugin('denoise-df3')).dir.startsWith(own));
  assert.match(all.broken[0].errors.join(), /编号 denoise-df3 跟别的插件重了/);
  await useImpl('voice', 'reader');
  await assert.rejects(findPlugin('reader', 'process'), /不是处理插件，照它写的命令跑：node run\.mjs/);
  await writeFile(path.join(own, 'models.json'), '[{"id":"deepfilternet3"}]');
  assert.ok((await loadModels()).some(m => m.id === 'deepfilternet3'));
  assert.match((await ownModels()).error, /自己的模型清单不对[\s\S]*跟自带的重了/);
  await writeFile(path.join(own, 'models.json'), JSON.stringify([{ id: 'own-model', name: '自己的', path: path.join(own, 'm.bin'), url: 'https://example.com/m.bin', sha256: 'a'.repeat(64), size: 5, license: 'MIT', commercial: true }]));
  assert.ok((await loadModels()).some(m => m.id === 'own-model'));
});

test('同一个功能的几种实现互相不再处理；refuse 写了一种就算那个功能的全部', async () => {
  await make('mine');
  const { plugins } = await scanPlugins(), p = id => plugins.find(x => x.id === id);
  assert.equal(refuses(p('denoise-df3'), 'mine', plugins), true);
  assert.equal(refuses(p('mine'), 'denoise-df3', plugins), true);
  assert.equal(refuses(p('repair-clearvoice'), 'mine', plugins), true, 'refuse 里写着 denoise-df3');
  assert.equal(refuses(p('loudness'), 'mine', plugins), false);
});

test('命令照选的跑：denoise 用选的那种，--with 单次换一种；改了选择，做过的不动也不重算；选的没了工程不变', async t => {
  const dir = path.join(tmpdir(), `命令-${process.pid}`), wav = path.join(dir, 'a.wav'), doc = path.join(dir, '剪辑.otio');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=2', wav], e => (e ? no(e) : ok())));
  await cli('new', doc); const { media: [m] } = JSON.parse(await cli('media', doc, wav));
  const add = async at => JSON.parse(await cli('do', doc, JSON.stringify({ type: 'add', item: { kind: 'audio', media: m, duration: 30 }, newTrack: { type: 'audio' }, at }))).results[0];
  const a = await add(0), b = await add(0), c = await add(0), madeBy = async id => { const { project: p } = await readDoc(doc); return p.media[p.tracks.flatMap(t => t.items).find(x => x.id === id).media].made; };
  await make('mine'); await make('other');
  await cli('functions', 'use', 'denoise', 'mine');
  const first = JSON.parse(await cli('denoise', doc, a));
  assert.equal(await madeBy(a), 'mine');
  await cli('denoise', doc, b, '--with', 'other');
  assert.equal(await madeBy(b), 'other');
  await cli('functions', 'use', 'denoise', 'other');
  assert.equal(await madeBy(a), 'mine', '换了选择，做过的还是原来那份');
  await cli('functions', 'use', 'denoise', 'mine');
  assert.deepEqual(JSON.parse(await cli('denoise', doc, c)).files, first.files);
  assert.equal(await readFile(runs, 'utf8'), 'mine\nother\n', '同一份素材同样的做法不重跑');
  await assert.rejects(cli('denoise', doc, a, '--with', 'other'), /「降噪」做出来的素材/);
  const before = await readFile(doc, 'utf8'), d = await stat(doc);
  await rm(path.join(own, 'plugins', 'mine'), { recursive: true });
  await assert.rejects(cli('denoise', doc, c), /「降噪」选的实现 mine 不在了/);
  assert.equal(await readFile(doc, 'utf8'), before); assert.equal((await stat(doc)).mtimeMs, d.mtimeMs);
  // 缺东西的说缺什么
  await make('lack', { needs: ['tool:没有这个/模型.bin'] }, 'process.exit(1)');
  await assert.rejects(cli('denoise', doc, b, '--with', 'lack').catch(e => { throw e; }), /做出来的素材/);
  const e = await add(60);
  await assert.rejects(cli('denoise', doc, e, '--with', 'lack'), /「降噪」用的 lack 模型 没装好，缺 没有这个\/模型\.bin/);
});

test('「更改」的话：用户那句里只有功能和实现的名字，命令和位置写给 Agent；写在程序里的说明没有能换的位置；没有对话的地方把话交回页面', async () => {
  const one = await askWords('denoise');
  assert.match(one.text, /^更改「降噪」的实现，现在用的是 DeepFilterNet3。/); assert.doesNotMatch(one.text, /functions|cli\.mjs/);
  for (const re of [/功能编号 denoise/, /denoise-mossformer2/, /functions use denoise <编号>/, /functions reset denoise/, /docs[\\/]functions\.md/, /怎么验/]) assert.match(one.note, re);
  assert.ok(one.note.includes(path.join(own, 'plugins')));
  assert.equal((await askWords('denoise', { to: 'denoise-mossformer2', lang: 'en' })).text, 'Switch “Denoise” to MossFormer2 (ClearerVoice).');
  const fixed = (await askWords('faces')).note;
  assert.match(fixed, /没有能直接换的位置/); assert.doesNotMatch(fixed, /functions use/);
  const call = async (body, ask) => { let got; await handleFunctions({ req: { method: 'POST' }, url: new URL('http://x/edit/cut/functions/ask'), send: (code, data) => { got = [code, data]; }, body: async () => body, ask }); return got; };
  const [code, data] = await call({ function: 'denoise' });
  assert.equal(code, 409); assert.ok(data.words.startsWith(one.text));
  assert.deepEqual(await call({ function: 'denoise' }, async () => ({ sent: true, busy: true })), [200, { ok: true, busy: true }]);
  assert.equal((await call({ function: 'denoise' }, async () => ({ why: 'failed' })))[0], 502);
  assert.equal((await call({ function: 'nope' }, async () => ({ sent: true })))[0], 404);
});

test('换了别的实现做的响度、防抖，后面的步骤照样认：交付取得到目标响度，防抖过的归在原片名下', async () => {
  const p = createProject({ name: '别的实现' });
  p.media.m1 = { name: '原片', url: 'file:///test/a.mp4', duration: 90, video: true, audio: true, width: 270, height: 360 };
  p.media.m2 = { ...p.media.m1, name: '响好的', url: 'file:///test/b.wav', made: 'my-loud', from: 'm1', params: { lufs: -16, tp: -1 } };
  p.media.m3 = { ...p.media.m1, name: '稳过的', url: 'file:///test/c.mp4', made: 'my-steady', was: { url: 'file:///test/a.mp4', in: 0 } };
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 30, media: 'm1', props: { sound: 'm2' } }));
  const { lufs, tp } = await loudnessTarget(path.join(own, 'project', '剪辑.otio'), p);
  assert.deepEqual([lufs, tp], [-16, -1]);
  assert.deepEqual([steadyFrom(p, 'm3'), steadyFrom(p, 'm1')], ['m1', '']);
});

test('识别字幕换了实现：captions 用它听，字幕重新对时间也用它', async t => {
  const dir = path.join(tmpdir(), `字幕-${process.pid}`), wav = path.join(dir, 'a.wav'), doc = path.join(dir, '剪辑.otio');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=4', wav], e => (e ? no(e) : ok())));
  await cli('new', doc); const { media: [m] } = JSON.parse(await cli('media', doc, wav));
  await cli('do', doc, JSON.stringify({ type: 'add', item: { kind: 'audio', media: m, duration: 120 }, newTrack: { type: 'audio' }, at: 0 }));
  await make('ear', { input: 'mix', apply: 'captions', audio: undefined, functions: ['captions'], params: { lang: { type: 'string', default: 'zh' } } }, `import { appendFile } from 'node:fs/promises';
const { read, done } = await import(process.env.VIBECUT_PLUGIN_LIB); await read();
await appendFile(${JSON.stringify(runs)}, 'ear\\n'); done({ data: { words: [...'大家好啊'].map((text, i) => ({ text, from: 1000 + i * 200, to: 1200 + i * 200 })) } });`);
  await cli('functions', 'use', 'captions', 'ear');
  assert.equal(JSON.parse(await cli('captions', doc)).count, 1);
  assert.deepEqual(JSON.parse(await cli('realign', doc)).lost, []);
  assert.equal(await readFile(runs, 'utf8'), 'ear\near\n');
});
