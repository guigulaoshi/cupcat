// 素材的短名字（edit/titles.mjs）：后台抽帧、一批一批问 Agent、存进 project/素材名字.json；素材清单带上它，不挡别的。
import './isolate.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { askFor, BATCH, cleanTitle, createTitles, framesOf, titlesFile, TRIES } from '../edit/titles.mjs';
import { memorySetting } from '../common/settings.mjs';
import { withFileLock } from '../lib/portable.mjs';
import { fakeCli, onPath } from './fake-cli.mjs';
import { until } from './until.mjs';
import { createCutTools } from '../edit/cut-tools.mjs';
import { createAgents, lookCommand, runAgentCommand, splitCommand } from '../platform/agent/agents.mjs';

const box = async t => { const home = await realpath(await mkdtemp(path.join(tmpdir(), 'titles-'))); t.after(() => rm(home, { recursive: true, force: true })); await mkdir(path.join(home, 'sources')); return home; };
const put = async (home, n) => { const f = path.join(home, 'sources', n); await writeFile(f, `内容 ${n}`); return [f, (await stat(f)).size]; };
const frames = async (_src, out) => writeFile(out, 'jpg');
const answer = images => JSON.stringify({ names: Object.fromEntries(images.map((_, i) => [i + 1, { zh: `第${i + 1}条。`, en: `clip ${i + 1}` }])) });

test('先说正在起、起好了带名字；一起来的凑一批，最多六条；重开还在，文件换了重新起', async t => {
  const home = await box(t), asked = [], look = async (_p, { dir, images, home: h }) => { asked.push(images.length); assert.equal(h, home); for (const x of images) assert.ok(existsSync(path.join(dir, x))); return `好的 ${answer(images)}`; };
  const titles = createTitles({ look, frames }), list = await Promise.all(Array.from({ length: BATCH + 1 }, (_, i) => put(home, `${i}.mp4`)));
  let of = await titles.open(home);
  for (const [f, size] of list) assert.deepEqual(of(f, size, 'video', 3), { naming: true });
  assert.deepEqual(of(...list[0], 'video', 3), { naming: true }, '排着的不重复排');
  await titles.idle();
  assert.deepEqual(asked, [BATCH, 1]);
  of = await createTitles({ look: () => assert.fail('起过的不再问'), frames }).open(home);
  assert.deepEqual(of(...list[1], 'video', 3), { title: { zh: '第2条', en: 'clip 2' } });
  await appendFile(list[1][0], '换了'); of = await titles.open(home);
  assert.deepEqual(of(list[1][0], (await stat(list[1][0])).size, 'video', 3), { naming: true });
  await titles.idle();
  assert.equal(Object.keys(JSON.parse(await readFile(titlesFile(home), 'utf8')).items).length, BATCH + 1);
});

test('Agent 叫不动就歇着，过了再试，试够几次不再试；取不出画面的不连累同一批', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'), logs = [];
  let clock = 0, asked = 0;
  const titles = createTitles({ look: async () => { asked++; throw new Error('没登录'); }, frames, log: x => logs.push(x), restMs: 100, now: () => clock });
  for (let i = 1; i <= TRIES; i++) {
    assert.deepEqual((await titles.open(home))(f, size, 'video', 3), { naming: true }); await titles.idle();
    assert.deepEqual((await titles.open(home))(f, size, 'video', 3), {}, '歇着的时候显示文件名'); assert.equal(asked, i); clock += 100;
  }
  assert.deepEqual((await titles.open(home))(f, size, 'video', 3), {}); assert.equal(logs.length, TRIES);
  const [bad, n] = await put(home, 'bad.mp4'), some = createTitles({ look: async (_p, { images }) => answer(images), frames: async (src, out) => { if (src === bad) throw new Error('坏的'); await writeFile(out, 'jpg'); } }), of = await some.open(home);
  of(bad, n, 'video', 3); of(f, size, 'video', 3); await some.idle();
  assert.deepEqual((await some.open(home))(f, size, 'video', 3), { title: { zh: '第1条', en: 'clip 1' } });
});

test('关掉服务时正在问的那次停下，不留进程、不写名字', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4');
  let go; const began = new Promise(ok => { go = ok; });
  const titles = createTitles({ frames, look: (p, { signal }) => { const r = runAgentCommand(`"${process.execPath}" -e "setInterval(()=>{},1000)"`, p, { signal }); go(); return r; } });
  (await titles.open(home))(f, size, 'video', 3); await began; titles.close(); await titles.idle();
  assert.equal(existsSync(titlesFile(home)), false);
});

test('素材清单和详情带上名字，不等它', async t => {
  const home = await box(t); await put(home, '旧.png'); await put(home, '录音.m4a');
  let free; const gate = new Promise(ok => { free = ok; }), order = [];
  const titles = createTitles({ frames: async (src, out) => { order.push(path.basename(src)); await writeFile(out, 'x'); }, look: async (_p, { images }) => { await gate; return answer(images); } });
  const tools = createCutTools({ dirFor: async () => ({ dir: home }), versions: async () => [], titles }); t.after(() => tools.close());
  const [f] = await put(home, '新.png');
  assert.deepEqual(await tools.add('p:x', ['新.png']), { added: 1 });
  const list = await tools.media('p:x'), of = n => list.find(m => m.name === n);
  assert.equal(of('新').naming, true); assert.equal(of('旧').naming, true); assert.equal(of('录音').naming, undefined, '录音不起');
  free(); await titles.idle();
  assert.equal(order[0], path.basename(f));
  const got = (await tools.media('p:x')).find(m => m.name === '新');
  assert.ok(got.title.zh && !got.naming); assert.deepEqual((await tools.detail('p:x', '', got.id)).title, got.title);
});

test('抽帧：视频三帧拼一张，极短的一帧，照片缩小', async t => {
  const home = await box(t), mk = (n, ...a) => { const f = path.join(home, n); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', ...a, f]); return f; };
  const size = f => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim();
  const out = path.join(home, '1.jpg'), video = mk('v.mp4', 'testsrc=s=320x180:d=2:r=10', '-pix_fmt', 'yuv420p');
  await framesOf(video, out, { kind: 'video', seconds: 2 }); assert.equal(size(out), '1440,270');
  await framesOf(video, out, { kind: 'video', seconds: 99 }); assert.equal(size(out), '480,270', '时长报错了、后面没画面的退回开头一帧');
  await framesOf(mk('p.png', 'testsrc=s=1600x900', '-frames:v', '1'), out, { kind: 'image' }); assert.equal(size(out), '768,432');
});

test('名字收拾干净；问法带上以前记的；三家的命令只能看这几张图', () => {
  assert.deepEqual(cleanTitle({ zh: ' 乘电梯\n上楼。' }), { zh: '乘电梯 上楼', en: '乘电梯 上楼' });
  assert.equal(cleanTitle({ en: 'x' }), null); assert.equal(cleanTitle({ zh: '长'.repeat(50) }).zh.length, 24);
  const ask = askFor([{ kind: 'video', duration: 3.4, known: '街上走' }, { kind: 'image' }]);
  assert.match(ask, /1\.jpg：视频，3 秒，以前看过记的是：街上走/); assert.match(ask, /2\.jpg：照片/);
  const argv = splitCommand(lookCommand({ id: 'claude', command: 'claude -p --model sonnet --output-format text --tools ""' }, ['1.jpg']));
  assert.deepEqual(argv.slice(argv.indexOf('--tools')), ['--tools', 'Read', '--allowedTools', 'Read(./**)', '--strict-mcp-config']);
  assert.ok(argv.includes('haiku') && !argv.includes('sonnet') && !argv.includes(''));
  assert.match(lookCommand({ id: 'codex', command: 'codex exec --sandbox read-only' }, ['1.jpg', '2.jpg']), /read-only .*effort=low -i 1\.jpg -i 2\.jpg$/);
  assert.equal(lookCommand({ id: 'mine', command: 'mine {prompt}' }, ['1.jpg']), 'mine {prompt}');
});

test('名字存不进文件：这次先用着、记一句，不为它一遍遍再叫 Agent', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'), logs = []; let asked = 0;
  await writeFile(path.join(home, 'project'), '这里本该是个目录');
  const titles = createTitles({ look: async (_p, { images }) => { asked++; return answer(images); }, frames, log: x => logs.push(x), restMs: 0 });
  for (let i = 0; i < 8; i++) { (await titles.open(home))(f, size, 'video', 3); await titles.idle(); }
  assert.equal(asked, 1); assert.equal(logs.length, 1); assert.deepEqual((await titles.open(home))(f, size, 'video', 3), { title: { zh: '第1条', en: 'clip 1' } });
});

test('临时目录建不出来：不崩，歇着再试，照旧显示文件名', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'), logs = [];
  const titles = createTitles({ look: () => assert.fail('没有图不叫'), frames: () => assert.fail('没地方放图不抽'), log: x => logs.push(x), restMs: 1e6, tmp: path.join(home, '没有这个目录') });
  (await titles.open(home))(f, size, 'video', 3); await titles.idle();
  assert.equal(logs.length, 1); assert.match(logs[0], /ENOENT/); assert.deepEqual((await titles.open(home))(f, size, 'video', 3), {});
});

test('看过却起不出的记着次数，服务重启不从头试；叫不动 Agent 的不记，重启以后还能起', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'); let asked = 0;
  const once = async look => { const x = createTitles({ look, frames, restMs: 0 }), got = (await x.open(home))(f, size, 'video', 3); await x.idle(); return got; };
  for (let i = 0; i < 2; i++) await once(async () => { throw new Error('没登录'); });
  for (let i = 0; i < TRIES + 2; i++) await once(async () => { asked++; return '{"names":{}}'; });
  assert.equal(asked, TRIES); assert.deepEqual(await once(() => assert.fail('不再试')), {});
  await appendFile(f, '换了一条'); const next = createTitles({ look: async (_p, { images }) => answer(images), frames }), now = (await stat(f)).size; (await next.open(home))(f, now, 'video', 3); await next.idle();
  assert.ok((await next.open(home))(f, now, 'video', 3).title, '换了文件的重新起');
});

// 一批一批地问，每批停在门口，放行一次走一批
function byBatch() {
  const seen = [], gates = [], now = [];
  return { seen, frames: async (src, out) => { now.push(path.basename(src)); await writeFile(out, 'x'); }, look: async (_p, { images, home }) => { seen.push({ home: path.basename(home), files: now.splice(0) }); await new Promise(r => gates.push(r)); return answer(images); }, go: async n => { await until(() => gates.length, `第 ${n} 批问上了`); gates.shift()(); }, at: n => until(() => seen.length >= n && gates.length, `第 ${n} 批`) };
}

test('已经排着一堆旧的，刚传上来的插到下一批最前面', async t => {
  const home = await box(t), flow = byBatch(), titles = createTitles(flow), old = await titles.open(home), names = Array.from({ length: BATCH * 2 }, (_, i) => `旧${i}.mp4`);
  for (const n of names) old(...await put(home, n), 'video', 3);
  await flow.at(1);
  (await titles.open(home, { first: true }))(...await put(home, '新.mp4'), 'video', 3); await flow.go(1); await flow.at(2);
  assert.deepEqual([flow.seen[1].files[0], flow.seen[1].files.length], ['新.mp4', BATCH]);
  for (let n = 2; n <= Math.ceil((BATCH * 2 + 1) / BATCH) + 1; n++) { if (flow.seen.flatMap(x => x.files).length >= names.length + 1 && !(await Promise.race([titles.idle().then(() => false), flow.at(n).then(() => true)]))) break; await flow.go(n); }
  await titles.idle(); assert.deepEqual(flow.seen.flatMap(x => x.files).sort(), [...names, '新.mp4'].sort());
});

test('两个项目一起起名字：各成一批，名字各存各的', async t => {
  const a = await box(t), b = await box(t), flow = byBatch(), titles = createTitles(flow), ofA = await titles.open(a), ofB = await titles.open(b);
  const files = await Promise.all([put(a, 'a1.mp4'), put(b, 'b1.mp4'), put(a, 'a2.mp4'), put(b, 'b2.mp4')]);
  files.forEach((f, i) => (i % 2 ? ofB : ofA)(...f, 'video', 3)); await flow.go(1); await flow.go(2); await titles.idle();
  assert.deepEqual(flow.seen, [{ home: path.basename(a), files: ['a1.mp4', 'a2.mp4'] }, { home: path.basename(b), files: ['b1.mp4', 'b2.mp4'] }]);
  for (const [home, want] of [[a, ['sources/a1.mp4', 'sources/a2.mp4']], [b, ['sources/b1.mp4', 'sources/b2.mp4']]]) assert.deepEqual(Object.keys(JSON.parse(await readFile(titlesFile(home), 'utf8')).items).sort(), want);
});

test('看图的工夫里文件换了、删了：名字不记，没换的照记', async t => {
  const home = await box(t), [a, sa] = await put(home, 'a.mp4'), [b, sb] = await put(home, 'b.mp4'), [c, sc] = await put(home, 'c.mp4');
  const titles = createTitles({ frames, look: async (_p, { images }) => { await appendFile(a, '换了'); await rm(b); return answer(images); } }), of = await titles.open(home);
  of(a, sa, 'video', 3); of(b, sb, 'video', 3); of(c, sc, 'video', 3); await titles.idle();
  assert.deepEqual(Object.keys(JSON.parse(await readFile(titlesFile(home), 'utf8')).items), ['sources/c.mp4']);
});

test('别处正在写名字文件：等它写完再并上，两边的都在', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'), at = titlesFile(home); let let_go, asked = false;
  const held = withFileLock(at, async () => { await new Promise(r => { let_go = r; }); await writeFile(at, JSON.stringify({ version: 1, items: { 'sources/别处.mp4': { zh: '别处写的', en: 'other', size: 1 } } })); });
  await until(() => let_go, '别处拿着锁');
  const titles = createTitles({ frames, look: async (_p, { images }) => { asked = true; return answer(images); } }); (await titles.open(home))(f, size, 'video', 3);
  let over = false; const idle = titles.idle().then(() => { over = true; }); await until(() => asked, '问完了');
  // 没锁的话这时已经写进去、随后被别处整份盖掉
  for (let i = 0; i < 20; i++) await stat(f); assert.equal(over, false, '等着'); let_go(); await held; await idle;
  assert.deepEqual(Object.keys(JSON.parse(await readFile(at, 'utf8')).items).sort(), ['sources/a.mp4', 'sources/别处.mp4']);
});

test('真起一遍装在 PATH 里的命令行：图放在它的工作目录里看得到，名字存下来（Mac、Windows 都走这条）', async t => {
  const home = await box(t), [f, size] = await put(home, 'a.mp4'), bin = await box(t); onPath(t, bin);
  await fakeCli(bin, 'cupcat-fake-claude', `import { existsSync } from 'node:fs'; let t = ''; process.stdin.on('data', d => { t += d; }).on('end', () => { const ok = existsSync('1.jpg') && process.argv.includes('Read(./**)') && t.includes('1.jpg'); console.log(JSON.stringify({ names: ok ? { 1: { zh: '乘电梯上楼', en: 'Riding up' } } : {} })); });`);
  // 名字不跟真的重：常见目录排在 PATH 前面，叫 claude 会起到这台电脑上真装的
  const agents = createAgents({ store: memorySetting({ overrides: { claude: 'cupcat-fake-claude -p --tools ""' }, custom: [] }), has: () => true, related: async () => ({ agent: 'claude', model: '', effort: '' }), models: async () => ({}) });
  const titles = createTitles({ look: agents.look, frames }); (await titles.open(home))(f, size, 'video', 3); await titles.idle();
  assert.deepEqual((await titles.open(home))(f, size, 'video', 3), { title: { zh: '乘电梯上楼', en: 'Riding up' } });
});
