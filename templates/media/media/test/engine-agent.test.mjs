// 剪辑跟 Agent 一起用：工程文件是唯一的原本（带版本读写，谁的改动都不丢）、租约锁（Agent 在改时界面写不进，没人续期自己解开）、
// 给 Agent 的命令行（看、做操作、加素材、识别字幕、SRT）。素材是合成的，不用真素材。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, access, open, unlink } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { handleDoc, handleFile, handleWave, mediaPaths } from '../../../vibecut/engine/serve.mjs';
import { fromOtio, toOtioString } from '../../../vibecut/engine/core/otio.mjs';
import { createProject, makeItem, beatsIn } from '../../../vibecut/engine/core/model.mjs';
import { apply, OPS } from '../../../vibecut/engine/core/ops.mjs';
import { decorProblem } from '../../../vibecut/engine/core/decor.mjs';
import { groupWords } from '../../../vibecut/engine/core/srt.mjs';
import { readDoc, writeDoc, edit, hold, lockState, exclusive, StaleError, LockedError } from '../../../vibecut/engine/store.mjs';
import { solid } from '../../../vibecut/engine/tools/media.mjs';
import { findMainRoot } from '../common/paths.mjs';
import { until } from './until.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), BEE = path.resolve(here, '..', '..', '..', 'vibecut', 'engine'), CLI = path.join(BEE, 'tools', 'cli.mjs');
// 命令结束后锁多留的那一会儿，测试里调短（VIBECUT_GRACE_MS）
const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, stdout, stderr) => e ? reject(new Error(stderr || e.message)) : resolve(stdout.trim())));
// 顶层 await 都放在第一条测试前面：夹在测试中间时，前面的跑完了后面的还没登记，收尾钩子会提前跑、把临时目录删掉
const model = path.join(findMainRoot(), '.local', 'media', 'models', 'ggml-large-v3-turbo-q5_0.bin');
const can = await Promise.all([access(model), new Promise((ok, no) => execFile('whisper-cli', ['--help'], e => e ? no(e) : ok())), new Promise((ok, no) => execFile('say', ['-v', '?'], (e, out) => e || !/^Tingting /m.test(out) ? no(e) : ok()))]).then(() => true, () => false);
let dir;
test.before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'engine-agent-')); });
test.after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

// 一个有三段主轨片段的工程文件
async function seed(name) {
  const p = createProject({ name, width: 270, height: 360 });
  p.media.m1 = { name: '甲', url: 'file:///test/a.mp4', duration: 900, video: true, audio: true, width: 270, height: 360 };
  p.seq = 5;
  for (const [a, b] of [[0, 90], [90, 150], [150, 270]]) p.tracks[0].items.push(makeItem(p, { start: a, duration: b - a, media: 'm1', in: a }));
  const file = path.join(dir, `${name}.otio`);
  const { rev } = await writeDoc(file, p, { rev: null });
  return { file, rev, ids: p.tracks[0].items.map(c => c.id) };
}
const starts = async file => (await readDoc(file)).project.tracks.find(t => t.role === 'main').items.map(c => [c.start, c.duration]);

test('工程文件带版本：读到以后被别人改过，再写就不让写，重新读了再写才行，前面那个人的改动还在', async () => {
  const { file, rev } = await seed('版本');
  const mine = await readDoc(file);
  assert.equal(mine.rev, rev);
  const theirs = await writeDoc(file, apply(mine.project, { type: 'split', ids: [], at: 30 }).project, { rev, who: 'ui' });
  await assert.rejects(writeDoc(file, apply(mine.project, { type: 'split', ids: [], at: 200 }).project, { rev }), StaleError);
  const again = await readDoc(file);
  assert.equal(again.rev, theirs.rev);
  await writeDoc(file, apply(again.project, { type: 'split', ids: [], at: 200 }).project, { rev: again.rev });
  assert.deepEqual(await starts(file), [[0, 30], [30, 60], [90, 60], [150, 50], [200, 70]]);
});

test('坏工程存不进去，文件不变', async () => {
  const { file, rev } = await seed('坏的');
  const { project } = await readDoc(file);
  project.tracks[0].items[1].start = 10;
  await assert.rejects(writeDoc(file, project, { rev }));
  assert.equal((await readDoc(file)).rev, rev);
});

test('锁：Agent 占着时界面写不进，Agent 自己写得进；放手后留一小会儿再解开；界面这时写得进', async () => {
  const { file, rev } = await seed('锁');
  const lease = await hold(file, 'agent', { lease: 20000, renew: 20, grace: 20000 });
  assert.equal((await lockState(file)).who, 'agent');
  const { project } = await readDoc(file), next = apply(project, { type: 'split', ids: [], at: 30 }).project;
  await assert.rejects(writeDoc(file, next, { rev, who: 'ui' }), LockedError);
  // 占着的时间比一次租约长：一直在续（续过以后，原来那次租约到期的时候锁还在）
  const first = (await lockState(file)).until;
  await until(async () => (await lockState(file, first + 1))?.who === 'agent', '续过租约，锁的期限往后挪');
  const agent = await writeDoc(file, next, { rev });
  await lease.release();
  const left = await lockState(file);
  assert.equal(left?.who, 'agent');
  assert.equal(await lockState(file, left.until + 1), null, '放手后只留一小会儿，不再续');
  assert.ok(left.until - Date.now() <= 20000, '从放手那一刻起算，不是照旧租约');
  // 再占一次、放手后只留一眨眼：真的等它过去
  await (await hold(file, 'agent', { grace: 50 })).release();
  await until(async () => (await lockState(file)) === null, '放手后留的那一小会儿过去、锁解开');
  await writeDoc(file, apply(next, { type: 'split', ids: [], at: 200 }).project, { rev: agent.rev, who: 'ui' });
});

test('锁不会一直锁着：占着锁的进程被杀掉，没人续期，过一会儿自己解开', async () => {
  const { file } = await seed('死锁');
  const code = `import { hold } from ${JSON.stringify(pathToFileURL(path.join(BEE, 'store.mjs')).href)}; await hold(${JSON.stringify(file)}, 'agent', { lease: 3000, renew: 100 }); console.log('held'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const gone = new Promise(r => child.once('exit', r));
  try {
    await Promise.race([new Promise(r => child.stdout.once('data', r)), gone.then(() => { throw new Error('占锁的进程没占上就退了'); })]);
    assert.equal((await lockState(file)).who, 'agent');
  } finally { child.kill('SIGKILL'); await gone; }
  const last = (await lockState(file))?.until;
  assert.equal(await lockState(file, last + 1), null);
  await until(async () => (await lockState(file)) === null, '没人续期，租约到期锁自己解开');
});

test('两边同时改：两条 Agent 命令一起跑，各切一刀，两刀都在', async () => {
  const { file } = await seed('同时');
  await Promise.all([cli('do', file, '{"type":"split","ids":[],"at":30}'), cli('do', file, '{"type":"split","ids":[],"at":200}'), edit(file, p => apply(p, { type: 'split', ids: [], at: 100 }))]);
  assert.deepEqual(await starts(file), [[0, 30], [30, 60], [90, 10], [100, 50], [150, 50], [200, 70]]);
});

test('界面改一步、命令改一步、界面再改一步：三步都在；命令每次都在最新的工程上改', async () => {
  const { file, rev, ids } = await seed('轮流');
  // 界面：删掉第二段（磁吸开着，后面的补上来）
  let now = await readDoc(file);
  const ui1 = await writeDoc(file, apply(now.project, { type: 'delete', ids: [ids[1]] }).project, { rev, who: 'ui' });
  // 命令：在第 100 帧切一刀（切的是补上来以后的第三段）
  const out = JSON.parse(await cli('do', file, '{"type":"split","ids":[],"at":100}'));
  assert.notEqual(out.rev, ui1.rev);
  // 界面：等锁解开，再把第一段裁短 10 帧（命令退出后锁只多留一小会儿，忙的机器上读到时可能已经解开了，不拿它断言）
  assert.ok([undefined, 'agent'].includes((await lockState(file))?.who));
  await until(async () => (await lockState(file)) === null, '命令做完放手、锁解开');
  now = await readDoc(file);
  assert.equal(now.rev, out.rev);
  await writeDoc(file, apply(now.project, { type: 'trim', id: ids[0], edge: 'end', delta: 10 }).project, { rev: now.rev, who: 'ui' });
  assert.deepEqual(await starts(file), [[0, 80], [80, 10], [90, 110]]);
});

test('命令行：新建、加素材（同一个文件不重复加）、做几步（有一步做不成整条不生效）、看工程', async () => {
  const file = path.join(dir, '命令.otio'), clip = await solid({ dir, color: 'red', hz: 440, seconds: 2, width: 270, height: 360, name: 'cli-red.mp4' });
  await cli('new', file, '--width', '270', '--height', '360');
  const first = JSON.parse(await cli('media', file, clip)), second = JSON.parse(await cli('media', file, clip));
  assert.deepEqual(second.media, first.media);
  const m = first.media[0];
  const done = JSON.parse(await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'video', media: m, duration: 60 }, at: 0 }), '{"type":"split","ids":[],"at":20}'));
  assert.equal(typeof done.results[0], 'string');
  const before = await readFile(file, 'utf8');
  await assert.rejects(cli('do', file, '{"type":"split","ids":[],"at":40}', '{"type":"slip","id":"' + done.results[0] + '","in":9999}'), /超出素材长度/);
  assert.equal(await readFile(file, 'utf8'), before);
  const shown = await cli('show', file);
  assert.match(shown, /270×360/);
  assert.match(shown, new RegExp(`${done.results[0]} 0–20 ${m} 入点 0`));
  assert.match(shown, /20–60/);
  await cli('do', file, JSON.stringify({ type: 'props', ids: [done.results[0]], props: { opacity: .5, volume: 2 } }));
  const c = (await readDoc(file)).project.tracks[0].items[0];
  assert.deepEqual([c.props.opacity, c.props.volume], [.5, 2]);
});

test('识别出来的字词拼成字幕：标点处断、标点不留，没标点的到字数上限也断', () => {
  const w = (from, to, text) => ({ from, to, text });
  const words = [w(0, 10, ''), w(10, 700, '大家好'), w(700, 1090, ','), w(1090, 1360, '今天'), w(1360, 1800, '我们'), w(1800, 2030, '来'), w(2030, 2260, '聊'), w(2260, 2700, '剪辑'), w(2700, 3360, '软件'), w(3360, 3720, '。')];
  assert.deepEqual(groupWords(words, 30), [{ start: 0, end: 21, text: '大家好' }, { start: 33, end: 101, text: '今天我们来聊剪辑软件' }]);
  assert.deepEqual(groupWords(words, 30, 6).map(x => x.text), ['大家好', '今天我们来聊', '剪辑软件']);
});

test('识别出来的字词拼字幕：半角的点和逗号夹在数字、字母中间（3.5、1,000、example.com）不断开，句末的照样断', () => {
  const words = ['版本是', '3', '.', '5', ',', '涨了', '12', '.', '5', '%,', '一共', '1', ',', '000', '块', '。', '网址', 'example', '.', 'com', '.', ' Then', ' ok', '.'].map((text, i) => ({ from: i * 100, to: i * 100 + 90, text }));
  assert.deepEqual(groupWords(words, 30).map(x => x.text), ['版本是3.5', '涨了12.5%', '一共1,000块', '网址example.com', 'Then ok']);
});

test('同一个 Agent 的两条命令同时占着锁：先跑完的那条放手，另一条还在跑，锁一直在；两条都放手才解开', async () => {
  const { file } = await seed('两条命令');
  const long = await hold(file, 'agent', { lease: 300, renew: 50, grace: 100 }), short = await hold(file, 'agent', { lease: 300, renew: 50, grace: 100 });
  const before = (await lockState(file)).until;
  await short.release();
  await until(async () => await lockState(file, before + 1), '短的放手以后，长的那条还在续租');
  assert.ok(await lockState(file), '长的那条还在跑，锁该在');
  const now = await readDoc(file);
  await assert.rejects(writeDoc(file, now.project, { rev: now.rev, who: 'ui' }), LockedError);
  await long.release();
  await until(async () => (await lockState(file)) === null, '两条都放手、锁解开');
});

test('写入闸门：死掉的进程留下的闸门会被清掉，几个进程同时写也只有一个在同一个版本上写成功；活着的进程的闸门不清', async () => {
  const { file, rev } = await seed('闸门');
  const p = (await readDoc(file)).project;
  // 一个早就不在的进程号留下的闸门
  await writeFile(`${file}.writing`, '999999');
  // 每个人写的不一样（一样的话写完版本不变，后面的照样对得上）
  const tries = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => writeDoc(file, { ...p, name: `第${i}个` }, { rev })));
  assert.equal(tries.filter(t => t.status === 'fulfilled').length, 1);
  assert.deepEqual(tries.filter(t => t.status === 'rejected' && !(t.reason instanceof StaleError)).map(t => String(t.reason?.stack || t.reason)), [], '没写成的都是因为版本变了');
  // 自己（活着）的进程号：等着、不清，等不到报错
  await writeFile(`${file}.writing`, String(process.pid));
  const now = await readFile(file, 'utf8');
  await assert.rejects(exclusive(file, () => writeFile(file, '闯进来了'), { wait: 200 }), /一直有人在写/);
  assert.deepEqual([await readFile(`${file}.writing`, 'utf8'), await readFile(file, 'utf8')], [String(process.pid), now], '活着的进程的闸门没被清、没人闯进去写');
  await rm(`${file}.writing`);
});

test('写入闸门（Windows）：别人刚删掉的闸门还在收尾、被别的程序短暂占着，跟有人在写一样等；一直不行报原来的错；别的系统上当场报', async () => {
  const { file } = await seed('闸门占着'), gate = `${file}.writing`, busy = code => Object.assign(new Error(code), { code });
  const codes = ['EPERM', 'EBUSY', 'EACCES'], stuck = ['EBUSY', 'EPERM'];
  const io = { win: true, create: (...a) => { const c = codes.shift(); return c ? Promise.reject(busy(c)) : open(...a); }, remove: p => { const c = stuck.shift(); return c ? Promise.reject(busy(c)) : unlink(p); } };
  assert.equal(await exclusive(file, async () => { await access(gate); return 'ok'; }, io), 'ok');
  assert.deepEqual([codes, stuck], [[], []]);
  await assert.rejects(access(gate), { code: 'ENOENT' }, '占着删不掉的过一会儿再删，不留着挡住以后的');
  await assert.rejects(exclusive(file, async () => {}, { win: true, wait: 200, create: async () => { throw busy('EACCES'); } }), { code: 'EACCES' });
  await assert.rejects(exclusive(file, async () => {}, { win: false, create: async () => { throw busy('EPERM'); } }), { code: 'EPERM' });
});

test('命令行：命令名写错、工程不存在，都不占锁；带封面的歌是音频，HEIC 不收', async () => {
  const { file } = await seed('命令行边界');
  await assert.rejects(cli('shwo', file));
  await assert.rejects(cli('do', path.join(dir, '没有.otio'), '{"type":"setting","key":"snap","value":false}'), /没有这个工程/);
  await assert.rejects(access(`${file}.lock`));
  await assert.rejects(access(path.join(dir, '没有.otio.lock')));
  const png = path.join(dir, 'cover.png'), mp3 = path.join(dir, '带封面.mp3');
  const ff = args => new Promise((r, no) => execFile('ffmpeg', ['-y', '-v', 'error', ...args], e => e ? no(e) : r()));
  await ff(['-f', 'lavfi', '-i', 'color=c=red:s=300x300', '-frames:v', '1', png]);
  await ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-i', png, '-map', '0', '-map', '1', '-c:a', 'libmp3lame', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', mp3]);
  await cli('media', file, mp3);
  const m = Object.values((await readDoc(file)).project.media).find(x => x.name === '带封面');
  assert.deepEqual([m.video, m.audio], [false, true]);
  await writeFile(path.join(dir, '照片.heic'), 'x');
  await assert.rejects(cli('media', file, path.join(dir, '照片.heic')), /HEIC/);
});

test('SRT 导进来、导出去是同样的字和时间', async () => {
  const { file } = await seed('字幕文件'), srt = path.join(dir, 'in.srt'), out = path.join(dir, 'out.srt');
  await writeFile(srt, '1\n00:00:01,000 --> 00:00:02,000\n大家好\n\n2\n00:00:02,500 --> 00:00:04,000\n我是王小明\n');
  const got = JSON.parse(await cli('srt-in', file, srt));
  assert.equal(got.count, 2);
  await cli('srt-out', file, out);
  assert.equal(await readFile(out, 'utf8'), '1\n00:00:01,000 --> 00:00:02,000\n大家好\n\n2\n00:00:02,500 --> 00:00:04,000\n我是王小明\n');
});

// 系统语音合成偶尔卡住不回：限时 30 秒，没反应再试一次
const speak = (aiff, text) => new Promise((ok, no) => execFile('say', ['-v', 'Tingting', '-o', aiff, text], { timeout: 30000, killSignal: 'SIGKILL' }, e => e ? no(e) : ok()));
test('识别字幕：一段合成的中文语音放在音频轨上（从第 2 秒开始），命令识别出字幕落到新文字轨，时间对着那段声音', { skip: !can && '本机没有 whisper-cli、模型或者中文语音', timeout: 300000 }, async t => {
  const aiff = path.join(dir, 'say.aiff'), wav = path.join(dir, 'say.wav'), file = path.join(dir, '识别.otio');
  const said = await speak(aiff, '大家好，欢迎来到我的直播间。').catch(() => speak(aiff, '大家好，欢迎来到我的直播间。')).then(() => true, () => false);
  if (!said) return t.skip('本机语音合成两次都没反应，这次没法测识别');
  await new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-ar', '48000', wav], e => e ? no(e) : ok()));
  await cli('new', file);
  const m = JSON.parse(await cli('media', file, wav)).media[0], len = (await readDoc(file)).project.media[m].duration;
  await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'audio', media: m, duration: len }, newTrack: { type: 'audio' }, at: 60 }));
  const got = JSON.parse(await cli('captions', file));
  const { project } = await readDoc(file), track = project.tracks.find(t => t.id === got.track);
  assert.equal(track.type, 'text');
  const text = track.items.map(c => c.props.text).join('');
  assert.match(text, /大家好/);
  assert.match(text, /直播间/);
  assert.doesNotMatch(text, /[，。]/);
  assert.ok(track.items[0].start >= 55 && track.items[0].start <= 80, String(track.items[0].start));
  assert.ok(track.items.at(-1).start + track.items.at(-1).duration <= 60 + len + 15);
});

test('AGENT.md 里每个操作都写到了', async () => {
  const doc = await readFile(path.join(BEE, 'AGENT.md'), 'utf8');
  for (const name of Object.keys(OPS)) assert.ok(doc.includes('`' + name + '`'), `没写 ${name}`);
});

test('服务：只认本机地址来的请求；界面存的工程不能引用文件里原来没有的素材；存到一半断开，服务照常', async () => {
  const { file } = await seed('服务');
  const secret = path.join(dir, '别的文件.txt');
  await writeFile(secret, '不给看');
  let crashed = null, started = 0, closed = 0;
  const server = http.createServer((req, res) => (async () => {
    started++;
    res.on('close', () => { closed++; });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (await handleDoc(req, res, url, f => f === file)) return;
    if (await handleFile(req, res, url, async f => mediaPaths((await readDoc(file)).project).has(f))) return;
    res.writeHead(404); res.end();
  })().catch(error => { crashed = error; res.destroy(); }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const ask = (method, where, { host = `127.0.0.1:${port}`, body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, method, path: where, headers: { Host: host, ...headers } }, res => { let text = ''; res.on('data', d => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, text, rev: res.headers.etag })); });
    req.on('error', reject);
    req.end(body);
  });
  try {
    const doc = `/vibecut/doc?path=${encodeURIComponent(file)}`;
    assert.equal((await ask('GET', doc)).status, 200);
    assert.equal((await ask('GET', doc, { host: `evil.example:${port}` })).status, 403);
    // 存一份多引用了别的文件的工程：不收，那个文件也读不到
    const now = await ask('GET', doc), p = fromOtio(JSON.parse(now.text));
    p.media.m9 = { name: '偷', url: pathToFileURL(secret).href, duration: 30, video: true, audio: false, width: 1, height: 1 };
    const put = await ask('PUT', doc, { body: toOtioString(p), headers: { 'If-Match': now.rev } });
    assert.equal(put.status, 400);
    assert.match(put.text, /不能加新素材/);
    assert.equal((await ask('GET', `/vibecut/file?path=${encodeURIComponent(secret)}`)).status, 404);
    // 传到一半断开
    await new Promise(resolve => {
      const req = http.request({ port, method: 'PUT', path: doc, headers: { Host: `127.0.0.1:${port}`, 'Content-Length': 100000 } });
      req.on('error', () => resolve());
      req.write('{"OTIO_SCHEMA":');
      const at = started;
      until(() => started > at, '服务收到存到一半的请求').then(() => { req.destroy(); resolve(); });
    });
    // 读素材还没回包就断开：不抛 ERR_STREAM_UNABLE_TO_PIPE
    const one = [...mediaPaths((await readDoc(file)).project)][0];
    if (one) {
      await new Promise(resolve => {
        const req = http.request({ port, method: 'GET', path: `/vibecut/file?path=${encodeURIComponent(one)}`, headers: { Host: `127.0.0.1:${port}` } });
        req.on('error', () => resolve());
        const at = started;
        req.end();
        until(() => started > at, '服务收到读素材的请求').then(() => { req.destroy(); resolve(); });
      });
    }
    await until(() => closed === started, '断开的请求服务那头都收完了');
    assert.equal(crashed, null);
    assert.equal((await ask('GET', doc)).status, 200);
    assert.equal((await readDoc(file)).rev, now.rev);
  } finally { server.close(); }
});

// 声音处理用的假工具（真的 DeepFilterNet3、Demucs 慢）：降噪 = 音量减半，分离 = 人声留 1/4、伴奏留 3/4；每跑一次往 runs 文件里记一行
async function fakeTools() {
  const runs = path.join(dir, 'runs.txt'), denoiser = path.join(dir, 'fake-denoise.mjs'), demucs = path.join(dir, 'fake-demucs.mjs');
  const head = `import { execFileSync } from 'node:child_process'; import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), opt = k => a[a.indexOf(k) + 1], ff = (i, o, v) => execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', i, '-af', 'volume=' + v, '-ar', '48000', o]);`;
  await writeFile(denoiser, `${head}\nappendFileSync(${JSON.stringify(runs)}, 'denoise\\n'); ff(opt('--input'), opt('--output'), .5); writeFileSync(opt('--report'), '{}');\n`);
  await writeFile(demucs, `${head}\nappendFileSync(${JSON.stringify(runs)}, 'demucs\\n'); const out = path.join(opt('-o'), 'htdemucs', 'in'); mkdirSync(out, { recursive: true }); ff(a.at(-1), path.join(out, 'vocals.wav'), .25); ff(a.at(-1), path.join(out, 'no_vocals.wav'), .75);\n`);
  await writeFile(runs, '');
  // 模型清单换成测试用的：几个小文件，大小、sha256 照实写（真模型不用在）
  const list = [];
  for (const id of ['deepfilternet3', 'htdemucs', 'mossformer2-se-48k']) {
    const f = path.join(dir, `model-${id}.bin`), body = `假模型 ${id}`;
    await writeFile(f, body);
    list.push({ id, path: f, url: 'https://example.com/m', sha256: createHash('sha256').update(body).digest('hex'), size: Buffer.byteLength(body), license: 'MIT', commercial: true });
  }
  await writeFile(path.join(dir, 'models.json'), JSON.stringify(list));
  process.env.VIBECUT_MODELS = path.join(dir, 'models.json');
  process.env.VIBECUT_DENOISE = `"${process.execPath}" "${denoiser}"`;
  process.env.VIBECUT_DEMUCS = `"${process.execPath}" "${demucs}"`;
  return async () => (await readFile(runs, 'utf8')).split('\n').filter(Boolean);
}
const rms = file => new Promise((resolve, reject) => execFile('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 }, (e, out) => {
  if (e) return reject(e);
  let s = 0; const n = out.length / 2; for (let i = 0; i < n; i++) s += (out.readInt16LE(i * 2) / 32768) ** 2; resolve(Math.sqrt(s / n));
}));
async function soundSeed(name, media, items) {
  const p = createProject({ name, width: 270, height: 360 });
  p.seq = 10;
  Object.assign(p.media, media);
  for (const [track, item] of items) {
    if (track === 'main') p.tracks[0].items.push(makeItem(p, item));
    else { let t = p.tracks.find(x => x.id === track); if (!t) p.tracks.push(t = { id: track, type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [], extra: {} }); t.items.push(makeItem(p, item)); }
  }
  const file = path.join(dir, `${name}.otio`);
  await writeDoc(file, p, { rev: null });
  return file;
}
const audioOf = (p, id) => p.tracks.flatMap(t => t.items).find(c => c.id === id);

test('降噪：视频片段不拆开，声音换成降好的旁路文件（工程旁边 .made 里），原素材不动；同一个素材再做直接用做好的；降过的不再降；同一段给两遍只做一遍', async () => {
  const runs = await fakeTools(), src = await solid({ dir, color: 'red', hz: 440, seconds: 2, width: 270, height: 360, name: 'talk.mp4' });
  const m = { name: 'talk', url: pathToFileURL(src).href, duration: 60, video: true, audio: true, width: 270, height: 360 };
  const file = await soundSeed('降噪', { m1: m }, [['main', { start: 0, duration: 30, media: 'm1' }], ['main', { start: 30, duration: 30, media: 'm1', in: 30 }]]);
  const [a, b] = (await readDoc(file)).project.tracks[0].items.map(c => c.id);
  const first = JSON.parse(await cli('denoise', file, a, a));
  assert.equal(path.dirname(first.files[0]), path.join(dir, '降噪.made'));
  let { project } = await readDoc(file);
  const clip = audioOf(project, a);
  assert.equal(clip.media, 'm1');
  assert.equal(project.tracks.length, 1, '没有拆出音频轨');
  assert.equal(project.media[clip.props.sound].url, pathToFileURL(first.files[0]).href);
  assert.equal(project.media[clip.props.sound].made, 'denoise-df3');
  assert.ok(Math.abs(await rms(first.files[0]) / await rms(src) - .5) < .05);
  const second = JSON.parse(await cli('denoise', file, b));
  assert.deepEqual(second.files, first.files);
  assert.deepEqual(await runs(), ['denoise']);
  ({ project } = await readDoc(file));
  assert.equal(audioOf(project, b).props.sound, clip.props.sound);
  await assert.rejects(cli('denoise', file, a), /「降噪」做出来的素材/);
});

test('降噪：声音比画面短一点的素材整段也换得上（后面是静音）；处理的时候片段换了素材就不改、报出来', async () => {
  await fakeTools();
  const src = path.join(dir, 'short-sound.mp4');
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=270x360:r=30:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=1.9', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src], e => e ? reject(e) : resolve()));
  const m = { name: 'short', url: pathToFileURL(src).href, duration: 60, video: true, audio: true, width: 270, height: 360 };
  const other = { ...m, name: 'other', url: pathToFileURL(await solid({ dir, color: 'blue', hz: 880, seconds: 2, width: 270, height: 360, name: 'other.mp4' })).href };
  const file = await soundSeed('短声音', { m1: m, m2: other }, [['main', { start: 0, duration: 60, media: 'm1' }]]);
  const id = (await readDoc(file)).project.tracks[0].items[0].id;
  await cli('denoise', file, id);
  const { project } = await readDoc(file);
  assert.ok(audioOf(project, id).props.sound);
  // 慢的假降噪：跑着的时候把片段换成另一个素材
  const slow = path.join(dir, 'slow-denoise.mjs');
  const begun = path.join(dir, 'slow-denoise-begun'), go = path.join(dir, 'slow-denoise-go');
  await writeFile(slow, `import { execFileSync } from 'node:child_process'; import { writeFileSync, existsSync } from 'node:fs'; const a = process.argv.slice(2), opt = k => a[a.indexOf(k) + 1]; writeFileSync(${JSON.stringify(begun)}, ''); while (!existsSync(${JSON.stringify(go)})) await new Promise(r => setTimeout(r, 10)); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', opt('--input'), opt('--output')]); writeFileSync(opt('--report'), '{}');\n`);
  const file2 = await soundSeed('换了素材', { m1: m, m2: other }, [['main', { start: 0, duration: 60, media: 'm1' }]]);
  const id2 = (await readDoc(file2)).project.tracks[0].items[0].id;
  process.env.VIBECUT_DENOISE = `"${process.execPath}" "${slow}"`;
  const job = cli('denoise', file2, id2).then(() => null, e => e);
  await until(() => access(begun).then(() => true), '慢的假降噪开始跑了');
  await cli('do', file2, JSON.stringify({ type: 'replace', id: id2, media: 'm2', in: 0 }));
  await writeFile(go, '');
  assert.match(String((await job)?.message), /换了素材/);
  const after = audioOf((await readDoc(file2)).project, id2);
  assert.deepEqual([after.media, after.props.sound], ['m2', undefined]);
});
test('人声分离：音频换成伴奏或人声（两样都存在旁路里），同一个素材只分一次；分离出来的不再分', async () => {
  const runs = await fakeTools(), src = await solid({ dir, color: 'black', hz: 660, seconds: 2, width: 270, height: 360, name: 'song.mp4' });
  const m = { name: 'song', url: pathToFileURL(src).href, duration: 60, video: false, audio: true, width: 0, height: 0 };
  const file = await soundSeed('分离', { m1: m }, [['t7', { kind: 'audio', start: 0, duration: 30, media: 'm1' }], ['t7', { kind: 'audio', start: 30, duration: 30, media: 'm1', in: 30 }]]);
  const [a, b] = (await readDoc(file)).project.tracks.find(t => t.id === 't7').items.map(c => c.id);
  const music = JSON.parse(await cli('separate', file, a, '--keep', 'music'));
  const vocals = JSON.parse(await cli('separate', file, b));
  assert.deepEqual([music.clips, vocals.clips], [[a], [b]]);
  assert.match(path.basename(music.files[0]), /^separate-demucs-music-/);
  assert.match(path.basename(vocals.files[0]), /^separate-demucs-vocals-/);
  assert.ok(Math.abs(await rms(music.files[0]) / await rms(src) - .75) < .05);
  assert.ok(Math.abs(await rms(vocals.files[0]) / await rms(src) - .25) < .05);
  assert.deepEqual(await runs(), ['demucs']);
  const { project } = await readDoc(file);
  assert.equal(project.media[audioOf(project, a).media].name, 'song（伴奏）');
  await assert.rejects(cli('separate', file, a), /「人声分离」做出来的素材/);
  await assert.rejects(cli('separate', file, a, '--keep', 'drums'), /vocals 或 music/);
});

test('踩点：120 BPM 的拍子跟着素材走（入点、变速都算进去，差不过一帧；重选时段以后还在拍上），开头那一拍也有，再做一次结果一样，隔一拍的少一半', async () => {
  const src = path.join(dir, 'click.wav');
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=sin(2*PI*1000*t)*exp(-mod(t\\,0.5)*60):s=44100:d=10', src], e => e ? reject(e) : resolve()));
  const m = { name: 'click', url: pathToFileURL(src).href, duration: 300, video: false, audio: true, width: 0, height: 0 };
  const file = await soundSeed('踩点', { m1: m }, [['t7', { kind: 'audio', start: 0, duration: 60, media: 'm1', in: 30, speed: 2 }], ['t7', { kind: 'audio', start: 60, duration: 60, media: 'm1' }]]);
  const [id, head] = (await readDoc(file)).project.tracks.find(t => t.id === 't7').items.map(c => c.id);
  const out = JSON.parse(await cli('beats', file, id, head));
  assert.ok(Math.abs(out.beats[id].bpm - 120) < 1, String(out.beats[id].bpm));
  // 拍子在素材第 0、0.5、1……秒；片段从素材第 1 秒起、2 倍速：片段里第 (t×30 − 30) / 2 帧
  const want = c => { const w = []; for (let t = 0; t < 10; t += .5) { const k = (t * 30 - c.in) / c.speed; if (k >= 0 && k < c.duration) w.push(k); } return w; };
  const check = async (cid, label) => {
    const c = audioOf((await readDoc(file)).project, cid), got = beatsIn(c), w = want(c);
    assert.ok(got.length >= w.length - 1 && got.length <= w.length, `${label}：${got} / ${w}`);
    for (const k of got) assert.ok(w.some(x => Math.abs(x - k) <= 1), `${label}：第 ${k} 帧不在拍上：${w}`);
    return got;
  };
  const got = await check(id, '变速');
  assert.equal((await check(head, '从头'))[0], 0, '开头那一拍');
  await cli('do', file, JSON.stringify({ type: 'slip', id, in: 47 }));
  await check(id, '重选时段以后');
  await cli('do', file, JSON.stringify({ type: 'slip', id, in: 30 }));
  await cli('beats', file, id);
  assert.deepEqual(await check(id, '再做'), got);
  await cli('beats', file, id, '--every', '2');
  assert.ok(Math.abs(beatsIn(audioOf((await readDoc(file)).project, id)).length - got.length / 2) <= 1);
});

test('波形服务：坏文件报错很多也很快回（不卡住），好文件照样回', async () => {
  const good = path.join(dir, 'good.mp3'), bad = path.join(dir, 'bad.mp3');
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=30', '-c:a', 'libmp3lame', '-b:a', '64k', good], e => e ? reject(e) : resolve()));
  const bytes = await readFile(good);
  for (let i = 2000; i < bytes.length; i += 97) bytes[i] ^= 0x5a;
  await writeFile(bad, bytes);
  const server = http.createServer(async (req, res) => { if (!(await handleWave(req, res, new URL(req.url, 'http://127.0.0.1'), async () => true))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const ask = f => fetch(`http://127.0.0.1:${server.address().port}/vibecut/wave?path=${encodeURIComponent(f)}`).then(r => r.arrayBuffer().then(b => [r.status, b.byteLength]));
    const t0 = Date.now(), [status, n] = await ask(bad);
    assert.ok(Date.now() - t0 < 8000, `坏文件等了 ${Date.now() - t0} 毫秒`);
    assert.equal(status, 200, '认得出的那些照样给波形');
    assert.ok(n > 0, '有波形（坏掉的时间戳补成多长的静音，各版 ffmpeg 不一样，不比长短）');
    assert.deepEqual(await ask(good), [200, 3000]);
  } finally { server.close(); }
});

test('抠像：片段的画面换成背景透明的一份（只做用到的那一截，带原声、记着 alpha 和角标），导出时透明的地方露出下面的画面；抠过的不再抠', async () => {
  // 假抠像：遮罩左半白右半黑（左半留下、右半透明）
  const fake = path.join(dir, 'fake-matte.mjs');
  await writeFile(fake, `import { execFileSync } from 'node:child_process'; import { mkdirSync } from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), opt = k => a[a.indexOf(k) + 1], out = a[1]; mkdirSync(out, { recursive: true });
const n = Math.round((Number(opt('--end')) - Number(opt('--start'))) * Number(opt('--fps')));
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=135x360,format=gray', '-f', 'lavfi', '-i', 'color=black:s=135x360,format=gray', '-filter_complex', '[0][1]hstack,loop=loop=' + (n - 1) + ':size=1', '-frames:v', String(n), path.join(out, '%06d.png')]);\n`);
  process.env.VIBECUT_MATTE = `"${process.execPath}" "${fake}"`;
  await fakeTools();
  const list = JSON.parse(await readFile(process.env.VIBECUT_MODELS, 'utf8')), f = path.join(dir, 'model-birefnet.bin');
  await writeFile(f, 'x');
  list.push({ id: 'birefnet-portrait', path: f, url: 'https://example.com/m', sha256: createHash('sha256').update('x').digest('hex'), size: 1, license: 'MIT', commercial: true });
  await writeFile(process.env.VIBECUT_MODELS, JSON.stringify(list));
  const red = await solid({ dir, color: 'red', hz: 440, seconds: 3, width: 270, height: 360, name: 'person.mp4' });
  const blue = await solid({ dir, color: 'blue', hz: 0, seconds: 3, width: 270, height: 360, name: 'back.mp4' });
  const file = path.join(dir, '抠像.otio');
  await cli('new', file, '--width', '270', '--height', '360');
  const [mb, mr] = JSON.parse(await cli('media', file, blue, red)).media;
  const [[back], [person]] = JSON.parse(await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'video', media: mb, duration: 30 }, at: 0 }), JSON.stringify({ type: 'add', item: { kind: 'video', media: mr, duration: 30, in: 30 }, newTrack: { type: 'video' }, at: 0 }))).results.map(r => [r].flat());
  const out = JSON.parse(await cli('matte', file, person));
  assert.match(path.basename(out.files[0]), /^matte-birefnet-picture-.*\.webm$/);
  let { project } = await readDoc(file);
  const c = audioOf(project, person), m = project.media[c.media];
  assert.deepEqual([m.made, m.from, m.badge, m.alpha, m.audio, c.in], ['matte-birefnet', mr, '抠像', true, true, 0]);
  assert.ok(m.duration >= 30 && m.duration <= 31, String(m.duration));
  await assert.rejects(cli('matte', file, person), /「抠像」做出来的素材/);
  assert.equal(audioOf(project, back).media, mb);
  // 导出：左半是人（红），右半透出下面的蓝
  const mp4 = path.join(dir, '抠像.mp4');
  await cli('export', file, mp4);
  const px = await new Promise((resolve, reject) => execFile('ffmpeg', ['-v', 'error', '-ss', '0.5', '-i', mp4, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 24 }, (e, o) => e ? reject(e) : resolve(o)));
  const at = (x, y) => [...px.subarray((y * 270 + x) * 3, (y * 270 + x) * 3 + 3)];
  const [l, r] = [at(60, 180), at(210, 180)];
  assert.ok(l[0] > 180 && l[2] < 80, `左边该是红的：${l}`);
  assert.ok(r[2] > 180 && r[0] < 80, `右边该透出蓝的：${r}`);
});

test('防抖：画面换成稳过的一份新素材（只做用到的那一截，存好了再用不重做）；原片找过脸的，挡脸位置不沿用、没重找不给导出；原片上贴着东西的不做', async () => {
  const fake = path.join(dir, 'fake-steady.mjs'), log = path.join(dir, 'steady.txt');
  await writeFile(fake, `import { execFileSync } from 'node:child_process'; import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2), opt = k => a[a.indexOf(k) + 1]; appendFileSync(${JSON.stringify(log)}, a.slice(2).join(' ') + '\\n');
execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', opt('--start'), '-t', opt('--seconds'), '-i', a[0], a[1]]); console.log('{"zoom":1.05}');`);
  process.env.VIBECUT_STEADY = `"${process.execPath}" "${fake}"`;
  await fakeTools();
  const list = JSON.parse(await readFile(process.env.VIBECUT_MODELS, 'utf8')), f = path.join(dir, 'model-raft.bin');
  await writeFile(f, 'x');
  list.push({ id: 'raft-small', path: f, url: 'https://example.com/m', sha256: createHash('sha256').update('x').digest('hex'), size: 1, license: 'MIT', commercial: true });
  await writeFile(process.env.VIBECUT_MODELS, JSON.stringify(list));
  const src = await solid({ dir, color: 'red', hz: 440, seconds: 3, width: 270, height: 360, name: 'shaky.mp4' });
  const m = { name: 'shaky', url: pathToFileURL(src).href, duration: 90, video: true, audio: true, width: 270, height: 360 };
  const file = await soundSeed('防抖', { m1: m, m2: { ...m, faces: { fps: 30, size: 0.1, scanned: [[0, 90]], tracks: [] } } }, [['main', { start: 0, duration: 30, media: 'm1', in: 30 }], ['main', { start: 30, duration: 30, media: 'm2' }]]);
  const [a, b] = (await readDoc(file)).project.tracks[0].items.map(c => c.id);
  const one = JSON.parse(await cli('steady', file, a)); assert.match(path.basename(one.files[0]), /^steady-raft-picture-.*\.mp4$/);
  let { project } = await readDoc(file); const c = audioOf(project, a), made = project.media[c.media];
  assert.deepEqual([made.made, made.from, made.badge, made.audio, c.in, c.duration], ['steady-raft', undefined, '防抖', true, 0, 30]);
  assert.deepEqual(project.media.m1.url, m.url, '原片不动');
  assert.equal(await readFile(log, 'utf8'), '--strength 1 --max-zoom 1.12 --start 1 --seconds 1\n');
  await assert.rejects(cli('steady', file, a), /「防抖」做出来的素材/);
  await cli('do', file, JSON.stringify({ type: 'replace', id: a, media: 'm1', in: 30 })); assert.deepEqual(JSON.parse(await cli('steady', file, a)).files, one.files, '换回原片再做，直接用做好的');
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 1);
  await cli('steady', file, b); ({ project } = await readDoc(file));
  assert.match(decorProblem(project, audioOf(project, b)), /还没找过脸/);
  await assert.rejects(cli('export', file, path.join(dir, '防抖.mp4')), /faces/, '没重找脸不给导出');
  const pinned = await soundSeed('防抖贴图', { m1: m, m3: { name: '箭头', url: 'file:///a.png', duration: 0, video: true, audio: false, width: 20, height: 20 } }, [['main', { start: 0, duration: 30, media: 'm1' }]]);
  await cli('do', pinned, JSON.stringify({ type: 'attach', media: 'm1', item: { media: 'm3', from: 0, to: 20, x: 0.5, y: 0.5, width: 0.2 } }));
  await assert.rejects(cli('steady', pinned, (await readDoc(pinned)).project.tracks[0].items[0].id), /贴着图片或动画/);
});

test('插件放进一个目录就能用：plugins 列得出来，run 照它交回的操作改工程（算一步）；它只能写自己的数据', async () => {
  const root = path.join(dir, 'more-plugins'), own = path.join(root, 'mark-start');
  await (await import('node:fs/promises')).mkdir(own, { recursive: true });
  await writeFile(path.join(own, 'plugin.json'), JSON.stringify({ id: 'mark-start', name: '开头打标记', version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'project', apply: 'ops', license: 'MIT', params: { at: { type: 'int', default: 0 } } }));
  await writeFile(path.join(own, 'run.mjs'), `let t = ''; for await (const c of process.stdin) t += c; const { params, project } = JSON.parse(t);
console.log(JSON.stringify({ ops: [{ type: 'marker', at: params.at }, { type: 'pluginData', id: 'mark-start', data: { tracks: project.tracks.length } }] }));\n`);
  process.env.VIBECUT_PLUGINS = root;
  try {
    assert.match(await cli('plugins'), /mark-start\s+开头打标记/);
    const { file, rev } = await seed('放进去');
    const out = JSON.parse(await cli('run', file, 'mark-start', '--at', '45'));
    assert.notEqual(out.rev, rev);
    const { project } = await readDoc(file);
    assert.deepEqual(project.markers.map(m => m.at), [45]);
    assert.deepEqual(project.plugins['mark-start'], { tracks: 1 });
    await assert.rejects(cli('run', file, 'mark-start', '--when', '1'), /没有参数 when/);
  } finally { delete process.env.VIBECUT_PLUGINS; }
});

test('坏插件弄不坏工程：交回的操作做不成、改出不合规的工程、写别的插件的数据、不交 JSON、出错退出，工程都不变', async () => {
  const root = path.join(dir, 'bad-plugins'), fs = await import('node:fs/promises');
  const bad = {
    'bad-op': `[{ type: 'marker', at: 0 }, { type: 'trim', id: 'nope', side: 'left', to: 3 }]`,
    'bad-other': `[{ type: 'pluginData', id: 'someone-else', data: 1 }]`,
    'bad-shape': `[{ type: 'props', ids: ['c1'], props: { volume: -5 } }]`,
  };
  for (const [id, ops] of Object.entries(bad)) {
    await fs.mkdir(path.join(root, id), { recursive: true });
    await writeFile(path.join(root, id, 'plugin.json'), JSON.stringify({ id, version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'project', apply: 'ops', license: 'MIT' }));
    await writeFile(path.join(root, id, 'run.mjs'), `for await (const c of process.stdin); console.log(JSON.stringify({ ops: ${ops} }));\n`);
  }
  for (const [id, body] of [['bad-json', `for await (const c of process.stdin); console.log('不是 JSON');`], ['bad-exit', `for await (const c of process.stdin); console.error('崩了'); process.exit(3);`]]) {
    await fs.mkdir(path.join(root, id), { recursive: true });
    await writeFile(path.join(root, id, 'plugin.json'), JSON.stringify({ id, version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'project', apply: 'ops', license: 'MIT' }));
    await writeFile(path.join(root, id, 'run.mjs'), body + '\n');
  }
  // 写错的 plugin.json 不算数，另列出来
  await fs.mkdir(path.join(root, 'bad-manifest'), { recursive: true });
  await writeFile(path.join(root, 'bad-manifest', 'plugin.json'), JSON.stringify({ id: 'bad-manifest', kind: 'magic' }));
  process.env.VIBECUT_PLUGINS = root;
  try {
    const { file, rev } = await seed('坏插件');
    const before = await readFile(file, 'utf8');
    for (const id of ['bad-op', 'bad-other', 'bad-shape', 'bad-json', 'bad-exit']) await assert.rejects(cli('run', file, id), new RegExp(id));
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal((await readDoc(file)).rev, rev);
    assert.match(await cli('plugins'), /用不了的插件[\s\S]*bad-manifest/);
    await assert.rejects(cli('run', file, 'bad-manifest'), /没有这个插件/);
  } finally { delete process.env.VIBECUT_PLUGINS; }
});

test('处理插件交回操作的：同一个素材再跑一次（用做好的），交回的操作照样在', async () => {
  const root = path.join(dir, 'ops-plugins'), own = path.join(root, 'mark-clip');
  await (await import('node:fs/promises')).mkdir(own, { recursive: true });
  await writeFile(path.join(own, 'plugin.json'), JSON.stringify({ id: 'mark-clip', name: '片段打标记', version: '1', apiVersion: 1, kind: 'process', entry: 'run.mjs', input: 'clip', apply: 'ops', license: 'MIT' }));
  await writeFile(path.join(own, 'run.mjs'), `let t = ''; for await (const c of process.stdin) t += c; console.log(JSON.stringify({ ops: [{ type: 'marker', at: 12 }] }));\n`);
  const src = path.join(dir, 'mark-src.bin');
  await writeFile(src, 'x');
  process.env.VIBECUT_PLUGINS = root;
  try {
    const { findPlugin } = await import('../../../vibecut/engine/tools/plugins.mjs'), { processFile } = await import('../../../vibecut/engine/tools/process.mjs');
    const plugin = await findPlugin('mark-clip', 'process'), side = path.join(dir, 'mark.made');
    const first = await processFile(plugin, { src, dir: side, fps: 30 }), again = await processFile(plugin, { src, dir: side, fps: 30 });
    assert.deepEqual(first.ops, [{ type: 'marker', at: 12 }]);
    assert.deepEqual(again.ops, first.ops);
  } finally { delete process.env.VIBECUT_PLUGINS; }
});

// 响 1 秒、静 1 秒、响 1 秒的一段声音
async function talkWithPause(name) {
  const f = path.join(dir, name);
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-filter_complex', '[0][1][2]concat=n=3:v=0:a=1', '-ar', '48000', f], e => e ? reject(e) : resolve()));
  return f;
}

test('加素材按内容认：同一个文件、换了名字的同样内容都回已有的编号，表里记着内容指纹；原来那个文件没了就另加一条', async () => {
  const file = path.join(dir, '认内容.otio'), a = await talkWithPause('认内容.wav'), b = path.join(dir, '认内容-另存.wav');
  await writeFile(b, await readFile(a));
  await cli('new', file);
  const first = JSON.parse(await cli('media', file, a)), second = JSON.parse(await cli('media', file, b));
  assert.deepEqual(second.media, first.media);
  const { project } = await readDoc(file);
  assert.equal(Object.keys(project.media).length, 1);
  assert.equal(project.media[first.media[0]].hash, createHash('sha256').update(await readFile(a)).digest('hex'));
  const c = path.join(dir, '认内容-第三份.wav');
  await writeFile(c, await readFile(a));
  await rm(a);
  const third = JSON.parse(await cli('media', file, c));
  assert.notDeepEqual(third.media, first.media);
});

test('去停顿：听出片段里的安静处去掉（两头各留一点），主轨后面的合上来、跟着的字幕挪到对的地方；听的时候片段改了就不动', async () => {
  const src = await talkWithPause('停顿.wav');
  const m = { name: '旁白', url: pathToFileURL(src).href, duration: 90, video: false, audio: true };
  const file = await soundSeed('停顿', { m1: m }, [['main', { kind: 'audio', start: 0, duration: 90, media: 'm1' }], ['main', { kind: 'audio', start: 90, duration: 30, media: 'm1' }]]);
  let { project } = await readDoc(file);
  const [a, b] = project.tracks[0].items.map(c => c.id);
  await cli('do', file, JSON.stringify({ type: 'add', item: { kind: 'text', duration: 10, props: { text: '第二句' } }, newTrack: { type: 'text' }, at: 65 }));
  const out = JSON.parse(await cli('pauses', file, a));
  assert.equal(out.clips[a].pauses, 1);
  const cut = out.clips[a].frames;
  assert.ok(cut >= 18 && cut <= 22, `1 秒停顿两头各留 0.15 秒，去掉约 21 帧：${cut}`);
  ({ project } = await readDoc(file));
  const main = project.tracks.find(t => t.role === 'main').items;
  assert.equal(main.reduce((n, c) => n + c.duration, 0), 120 - cut);
  assert.equal(main.find(c => c.id === b).start, 90 - cut);
  assert.equal(project.tracks.find(t => t.type === 'text').items[0].start, 65 - cut);
  assert.deepEqual(JSON.parse(await cli('pauses', file, b)).clips[b], { pauses: 0, frames: 0 });
  await assert.rejects(cli('pauses', file, a, '--min', '0.2', '--pad', '0.15'), /两倍比 min 小/);
});

test('收拾：插件做出来、没片段在用的版本从素材表去掉；旁路文件夹里没人用的文件（连它的清单）移到废纸篓；在用的、只记数据的清单、刚写的留着', async () => {
  const trash = path.join(dir, '废纸篓');
  process.env.VIBECUT_TRASH = trash;
  const made = path.join(dir, '收拾.made');
  await rm(made, { recursive: true, force: true });
  await import('node:fs/promises').then(f => f.mkdir(made, { recursive: true }));
  for (const n of ['denoise-df3-sound-aaa.wav', 'denoise-df3-sound-bbb.wav', '没人用.wav']) await writeFile(path.join(made, n), 'x');
  await writeFile(path.join(made, 'denoise-df3-aaa.json'), JSON.stringify({ files: { sound: 'denoise-df3-sound-aaa.wav' } }));
  await writeFile(path.join(made, 'denoise-df3-bbb.json'), JSON.stringify({ files: { sound: 'denoise-df3-sound-bbb.wav' } }));
  await writeFile(path.join(made, 'pauses-ccc.json'), JSON.stringify({ files: {}, data: { pauses: [] } }));
  // 都当成一小时前写的；只有「刚写的.wav」是刚写的
  const fs = await import('node:fs/promises'), old = new Date(Date.now() - 3600e3);
  for (const n of await fs.readdir(made)) await fs.utimes(path.join(made, n), old, old);
  await writeFile(path.join(made, '刚写的.wav'), 'x');
  const media = {
    m1: { name: '口播', url: 'file:///test/a.mp4', duration: 90, video: true, audio: true, width: 270, height: 360 },
    m2: { name: '口播（降噪）', url: pathToFileURL(path.join(made, 'denoise-df3-sound-aaa.wav')).href, duration: 90, video: false, audio: true, from: 'm1', made: 'denoise-df3' },
    m3: { name: '口播（降噪）', url: pathToFileURL(path.join(made, 'denoise-df3-sound-bbb.wav')).href, duration: 90, video: false, audio: true, from: 'm1', made: 'denoise-df3' },
  };
  const file = await soundSeed('收拾', media, [['main', { start: 0, duration: 90, media: 'm1', props: { sound: 'm3' } }]]);
  try {
    const out = JSON.parse(await cli('tidy', file));
    assert.deepEqual(out.removed, ['m2']);
    assert.deepEqual(Object.keys((await readDoc(file)).project.media).sort(), ['m1', 'm3']);
    assert.deepEqual((await import('node:fs/promises').then(f => f.readdir(made))).sort(), ['denoise-df3-bbb.json', 'denoise-df3-sound-bbb.wav', 'pauses-ccc.json', '刚写的.wav'].sort());
    assert.deepEqual((await import('node:fs/promises').then(f => f.readdir(trash))).sort(), ['denoise-df3-aaa.json', 'denoise-df3-sound-aaa.wav', '没人用.wav']);
  } finally { delete process.env.VIBECUT_TRASH; }
});

test('锁上记着在做什么：同一个 Agent 好几条一起占着时显示最晚开始的那条，它放手就换回前一条，都放手就没有', async () => {
  const { file } = await seed('在做什么');
  const a = await hold(file, 'agent', { what: '降噪「旁白」', lease: 2000, renew: 500, grace: 50 }), aAt = Date.now();
  await until(() => Date.now() > aAt, '钟走过先占的那条开始的那一毫秒，后占的那条开始得更晚');
  const b = await hold(file, 'agent', { what: '去停顿「旁白」', lease: 2000, renew: 500, grace: 50 });
  assert.equal((await lockState(file)).what, '去停顿「旁白」');
  await b.release();
  assert.equal((await lockState(file)).what, '降噪「旁白」');
  await a.release();
  await until(async () => (await lockState(file)) === null, '都放手、留的那一小会儿过去、锁解开');
});

// 量整体响度和真峰值（ebur128；单声道按两边一样响的双声道量，跟导出放出来的一样）
const loudness = file => new Promise((resolve, reject) => execFile('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true:dualmono=true', '-f', 'null', '-'], { maxBuffer: 1 << 26 }, (e, _o, err) => {
  if (e) return reject(e);
  const sum = String(err).slice(String(err).lastIndexOf('Summary'));
  resolve({ lufs: Number(sum.match(/I:\s+(-?[\d.]+) LUFS/)[1]), tp: Number(sum.match(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/)[1]) });
}));

test('响度：很小声、峰值很尖的人声拉到目标响度，真峰值压在上限以下；导出的 AAC 也不超；同一份再做直接用做好的、做过的不再做', async () => {
  // 小声的嗡声里夹着响的短脉冲：只加增益加限幅拉不高，要压缩才够
  const src = path.join(dir, 'quiet-talk.mp4');
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=gray:s=270x360:r=30:d=6', '-f', 'lavfi', '-i',
    "aevalsrc='0.02*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*3*t))+0.3*sin(2*PI*900*t)*lt(mod(t,0.5),0.01)':s=48000:d=6",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s24le', '-shortest', src.replace('.mp4', '.mov')], e => e ? reject(e) : resolve()));
  const mov = src.replace('.mp4', '.mov');
  const m = { name: 'quiet', url: pathToFileURL(mov).href, duration: 180, video: true, audio: true, width: 270, height: 360 };
  const file = await soundSeed('响度', { m1: m }, [['main', { start: 0, duration: 90, media: 'm1' }], ['main', { start: 90, duration: 90, media: 'm1', in: 90 }]]);
  const [a, b] = (await readDoc(file)).project.tracks[0].items.map(c => c.id);
  const out = JSON.parse(await cli('run', file, 'loudness', a, b, '--lufs', '-10', '--tp', '-2'));
  const got = await loudness(out.files[0]);
  assert.ok(Math.abs(got.lufs + 10) <= 1, `响度 ${got.lufs}`);
  assert.ok(got.tp <= -2, `真峰值 ${got.tp}`);
  let { project } = await readDoc(file);
  assert.equal(project.media[audioOf(project, a).props.sound].made, 'loudness');
  assert.deepEqual(project.media[audioOf(project, a).props.sound].params, { lufs: -10, tp: -2 }, '做的时候用的目标记在素材上');
  assert.equal(audioOf(project, b).props.sound, audioOf(project, a).props.sound);
  await assert.rejects(cli('run', file, 'loudness', a), /「响度」做出来的素材/);
  const mp4 = path.join(dir, '响度.mp4');
  await cli('export', file, mp4);
  const exported = await loudness(mp4);
  assert.ok(exported.tp <= -2, `导出后真峰值 ${exported.tp}`);
  assert.ok(Math.abs(exported.lufs + 10) <= 1, `单声道的原声导出成双声道后响度还在目标上：${exported.lufs}`);
});

test('do -：操作从标准输入读一个 JSON 数组', async () => {
  const src = await solid({ dir, color: 'red', seconds: 2, width: 270, height: 360, name: 'stdin.mp4' });
  const file = await soundSeed('标准输入', { m1: { name: 's', url: pathToFileURL(src).href, duration: 60, video: true, audio: true, width: 270, height: 360 } }, [['main', { start: 0, duration: 60, media: 'm1' }]]);
  const res = await new Promise((resolve, reject) => {
    const p = execFile(process.execPath, [CLI, 'do', file, '-'], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, o, err) => e ? reject(new Error(err || e.message)) : resolve(JSON.parse(o)));
    p.stdin.end(JSON.stringify([{ type: 'split', ids: [], at: 20 }, { type: 'split', ids: [], at: 40 }]));
  });
  assert.equal(res.results.length, 2);
  assert.equal((await readDoc(file)).project.tracks[0].items.length, 3);
});

test('收拾：别的版本还在用的文件不移；有一个版本读不懂就都不移', async () => {
  const { mkdtemp, mkdir, writeFile, utimes, copyFile, readdir } = await import('node:fs/promises');
  const root = await mkdtemp(path.join(tmpdir(), 'tidy-ver-')), file = path.join(root, '剪辑.otio'), other = path.join(root, '剪辑.en.otio'), made = path.join(root, '剪辑.made');
  await mkdir(made); process.env.VIBECUT_TRASH = path.join(root, 'trash');
  const old = new Date(Date.now() - 3600e3);
  for (const n of ['共用.wav', '没人用.wav']) { await writeFile(path.join(made, n), n); await utimes(path.join(made, n), old, old); }
  const p = createProject({ name: '剪辑' });
  p.media.m1 = { id: 'm1', name: '共用', kind: 'audio', url: pathToFileURL(path.join(made, '共用.wav')).href, duration: 30, made: { plugin: 'x' } };
  await writeDoc(file, p, { rev: null }); await copyFile(file, other);
  try {
    await writeFile(path.join(root, '剪辑.坏.otio'), '不是工程');
    assert.deepEqual(JSON.parse(await cli('tidy', file)).trashed, []);
    await (await import('node:fs/promises')).rm(path.join(root, '剪辑.坏.otio'));
    assert.equal(JSON.parse(await cli('tidy', file)).trashed.length, 1);
    assert.deepEqual(await readdir(made), ['共用.wav']);
  } finally { delete process.env.VIBECUT_TRASH; }
});
