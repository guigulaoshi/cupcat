import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { createOutputs } from '../live/outputs.mjs';
import { createApp } from '../server.mjs';
import { lanCert, lanFetch, LAN_PHONE_KEY } from './lan.mjs';

const KEY = '?streamname=live_123&key=s3cr3t-k3y';
// 假的进程：记下起过什么、给过什么参数；alive 说了算谁还活着。
function rig() {
  const spawned = [], dead = new Set(), killed = [], calls = [];
  let pid = 1000, clock = 1_000_000;
  const options = {
    tickMs: 1e9, now: () => clock, ready: async () => true,
    spawn: (bin, args) => { const child = { pid: ++pid, unref() {}, on() {} }; spawned.push({ bin, args, pid: child.pid }); return child; },
    alive: async (id, name) => !!id && !dead.has(id) && spawned.some(s => s.pid === id && path.basename(s.bin) === name),
    kill: id => { killed.push(id); dead.add(id); },
    feed: async (server, key) => { calls.push(['feed', server, key]); }, unfeed: async () => { calls.push(['unfeed']); },
  };
  return { options, spawned, dead, killed, calls, advance: ms => { clock += ms; } };
}

test('推流：贴码存成只有本人能读的文件；开始时起中转、让 OBS 指过来、起转推；推流码不进状态和存档', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  const out = createOutputs({ dir, port: 19999, ...r.options });
  try {
    await out.ready();
    assert.deepEqual(out.view().bilibili, { saved: false, host: '', state: 'off', since: 0, error: '', droppedAt: 0, why: '' });
    await assert.rejects(out.start('bilibili'), /先贴上/);
    await assert.rejects(out.save('bilibili', { server: 'http://x/y', key: 'k' }), /rtmp/);
    await assert.rejects(out.save('bilibili', { server: 'rtmp://live-push.example.com/live-bvc/', key: 'a b' }), /空格/);
    await assert.rejects(out.save('nope', { server: 'rtmp://a/b', key: 'k' }), /不认识/);

    await out.save('bilibili', { server: 'rtmp://live-push.example.com/live-bvc/', key: KEY });
    if (!IS_WIN) assert.equal((await stat(path.join(dir, 'bilibili.key'))).mode & 0o777, 0o600);
    assert.equal(await readFile(path.join(dir, 'bilibili.key'), 'utf8'), KEY);
    assert.deepEqual(out.view().bilibili, { saved: true, host: 'live-push.example.com', state: 'off', since: 0, error: '', droppedAt: 0, why: '' });

    await out.start('bilibili');
    assert.deepEqual(r.spawned.map(s => path.basename(s.bin)), ['mediamtx', 'ffmpeg']);
    assert.deepEqual(r.calls, [['feed', 'rtmp://127.0.0.1:19999/live', 'cupcat']]);
    const args = r.spawned[1].args;
    assert.equal(args.at(-1), 'rtmp://live-push.example.com/live-bvc');                    // 服务器地址和推流码分开给，和 OBS 一样的拼法
    assert.equal(args[args.indexOf('-rtmp_playpath') + 1], KEY);
    assert.ok(args.includes('copy') && args.includes(`rtmp://127.0.0.1:19999/live/cupcat`));
    assert.ok(!JSON.stringify([r.spawned[0], out.view()]).includes('s3cr3t'));              // 中转的参数和面板拿到的状态里没有码
    assert.ok(!(await readFile(path.join(dir, 'state.json'), 'utf8')).includes('s3cr3t'));
    assert.match(await readFile(path.join(dir, 'mediamtx.yml'), 'utf8'), /rtmpAddress: 127\.0\.0\.1:19999/);
    assert.match(await readFile(path.join(dir, 'mediamtx.yml'), 'utf8'), /^  live\/cupcat:$/m, 'OBS 推进中转的地址要带应用名（live）');

    assert.equal(out.view().bilibili.state, 'connecting');
    r.advance(7000);
    assert.equal(out.view().bilibili.state, 'live');
    await assert.rejects(out.save('bilibili', { server: 'rtmp://a/b', key: 'k' }), /正在推流/);

    // 第二个平台：中转和 OBS 那一路已经在了，只多起一个转推；只给一整条地址时自己拆出推流码
    await out.save('xiaohongshu', { server: 'rtmp://push.example.net/live/abc123', key: '' });
    assert.equal(await readFile(path.join(dir, 'xiaohongshu.key'), 'utf8'), 'abc123');
    await out.start('xiaohongshu');
    assert.equal(r.spawned.filter(s => path.basename(s.bin) === 'mediamtx').length, 1);
    assert.equal(r.spawned.at(-1).args.at(-1), 'rtmp://push.example.net/live');

    // 停一个不碰另一个；最后一个也停了才让 OBS 停推、关中转
    await out.stop('bilibili');
    assert.deepEqual(r.killed, [r.spawned[1].pid]); assert.ok(!r.calls.some(c => c[0] === 'unfeed'));
    assert.equal(out.view().xiaohongshu.state, 'connecting');
    await out.stop('xiaohongshu');
    assert.ok(r.killed.includes(r.spawned[0].pid)); assert.deepEqual(r.calls.at(-1), ['unfeed']);
    assert.equal(out.view().bilibili.state, 'off');
  } finally { out.close(); await rm(dir, { recursive: true, force: true }); }
});

test('推流：转推进程断了自动重起；连着几次一起来就死，停下来报失败（原因里不带推流码）；服务重启后把还活着的进程认回来', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  let out = createOutputs({ dir, port: 19999, ...r.options });
  try {
    await out.save('weixin', { server: 'rtmp://push.example.org/app', key: 'wx-s3cr3t' });
    await out.start('weixin');
    r.advance(60000);                                   // 推了一分钟，断了：重起一次，不算失败
    r.dead.add(r.spawned.at(-1).pid); await out.tick();
    assert.equal(r.spawned.filter(s => path.basename(s.bin) === 'ffmpeg').length, 2);
    assert.equal(out.view().weixin.state, 'connecting');

    // 服务重启：新的 createOutputs 读回状态，进程还活着就不重起
    out.close();
    out = createOutputs({ dir, port: 19999, ...r.options });
    await out.ready(); await out.tick();
    assert.equal(r.spawned.filter(s => path.basename(s.bin) === 'ffmpeg').length, 2);
    r.advance(7000);
    assert.equal(out.view().weixin.state, 'live');

    // 推流码不对：平台马上断开，一起来就死。试六次就停，原因取日志最后一行
    const { writeFile } = await import('node:fs/promises');
    for (let i = 0; i < 8; i++) { r.dead.add(r.spawned.at(-1).pid); await writeFile(path.join(dir, 'weixin.log'), 'Server error: publish wx-s3cr3t rejected\n'); await out.tick(); r.advance(500); }
    const view = out.view().weixin;
    assert.equal(view.state, 'failed'); assert.match(view.error, /rejected/); assert.ok(!view.error.includes('s3cr3t'));
    const before = r.spawned.length; await out.tick();
    assert.equal(r.spawned.length, before);            // 失败以后不再自己重试
    assert.deepEqual(r.calls.at(-1), ['unfeed']);       // 没有平台在推了：OBS 停推
    assert.deepEqual((await readdir(dir)).filter(f => f.endsWith('.key')), ['weixin.key']);
    await out.clear('weixin');
    assert.equal(out.view().weixin.saved, false);
    assert.deepEqual((await readdir(dir)).filter(f => f.endsWith('.key')), []);
  } finally { out.close(); await rm(dir, { recursive: true, force: true }); }
});

test('直播台贴推流码：只在本机入口能做；状态推送里看得到“存了没有、在不在推”，看不到推流码', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert(),
    obs: () => ({ status: () => ({ connected: true, streaming: false, virtualcam: true, scene: '直播', problem: '' }), feed: async (...a) => { r.calls.push(['obs.feed', ...a]); }, set: async (...a) => { r.calls.push(['obs.set', ...a]); }, frame: async () => Buffer.alloc(0), close() {} }),
    outputs: options => createOutputs({ dir: path.join(dir, 'push'), port: 19999, ...r.options, ...options }) });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done)); await new Promise(done => app.site.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${app.server.address().port}`, tablet = `https://127.0.0.1:${app.site.address().port}`;
  const post = (body, at = base, headers = {}) => lanFetch(`${at}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1', ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ action: 'push', op: 'save', platform: 'bilibili', server: 'rtmp://live-push.example.com/live-bvc/', key: KEY }, tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    const bad = await post({ action: 'push', op: 'start', platform: 'bilibili' });
    assert.notEqual(bad.status, 200); assert.match((await bad.json()).error, /先贴上/);
    assert.equal((await post({ action: 'push', op: 'save', platform: 'bilibili', server: 'rtmp://live-push.example.com/live-bvc/', key: KEY })).status, 200);
    assert.equal((await post({ action: 'push', op: 'start', platform: 'bilibili' })).status, 200);
    assert.deepEqual(r.calls, [['obs.feed', 'rtmp://127.0.0.1:19999/live', 'cupcat']]);
    const snap = app.snapshot();
    assert.deepEqual([snap.outputs.bilibili.saved, snap.outputs.bilibili.host, snap.outputs.bilibili.state], [true, 'live-push.example.com', 'connecting']);
    assert.ok(!JSON.stringify(snap).includes('s3cr3t'));
    assert.ok(!(await readFile(path.join(dir, 's.json'), 'utf8').catch(() => '')).includes('s3cr3t'));   // 会话存档里也没有
    assert.equal((await post({ action: 'push', op: 'stop', platform: 'bilibili' })).status, 200);
    assert.deepEqual(r.calls.at(-1), ['obs.set', 'stream', false]);
    assert.equal(app.snapshot().outputs.bilibili.state, 'off');
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('推稳了的流被平台断开：记下时刻（直播台报警“平台断开了推流”），照样重连；主播自己停掉就清掉', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  const out = createOutputs({ dir, port: 19998, ...r.options });
  try {
    await out.ready();
    await out.save('youtube', { server: 'rtmp://a.rtmp.youtube.com/live2', key: 'yt-k3y' });
    await out.start('youtube'); r.advance(7000);
    assert.deepEqual([out.view().youtube.state, out.view().youtube.droppedAt], ['live', 0]);
    await writeFile(path.join(dir, 'youtube.log'), 'Connection reset by peer\n');
    r.dead.add(r.spawned.at(-1).pid); await out.tick();
    const v = out.view().youtube;
    assert.deepEqual([v.state, v.droppedAt > 0, v.why], ['connecting', true, 'Connection reset by peer'], '断了：在重连，带着断开的时刻和原因');
    await out.stop('youtube');
    assert.deepEqual([out.view().youtube.droppedAt, out.view().youtube.why], [0, '']);
  } finally { out.close(); await rm(dir, { recursive: true, force: true }); }
});

test('推流码只能在直播台上手贴：服务不收网页脚本报来的码，也没有自动拿的操作', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }),
    obs: () => ({ status: () => ({ connected: true, streaming: false, virtualcam: true, scene: '直播', problem: '' }), feed: async () => {}, set: async () => {}, close() {} }),
    outputs: options => createOutputs({ dir: path.join(dir, 'push'), port: 19997, ...r.options, ...options }) });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${app.server.address().port}`, post = (at, body) => fetch(`${base}${at}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
  try {
    for (const at of ['/api/push/grab', '/api/grab/step', '/api/grab/code']) assert.equal((await post(at, { platform: 'bilibili', server: 'rtmp://live-push.example.com/live-bvc/', key: KEY })).ok, false, `${at} 不在了`);
    assert.equal(app.snapshot().outputs.bilibili.saved, false, '网页脚本报来的码不存');
    assert.equal('grab' in app.snapshot(), false, '状态推送里没有拿码进度');
    assert.notEqual((await post('/api/control', { action: 'grab', op: 'all' })).status, 200);
    assert.notEqual((await post('/api/control', { action: 'push', op: 'grab' })).status, 200);
    assert.equal((await post('/api/control', { action: 'push', op: 'save', platform: 'bilibili', server: 'rtmp://live-push.example.com/live-bvc/', key: KEY })).status, 200);
    assert.equal(app.snapshot().outputs.bilibili.saved, true, '手贴的照样存');
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

// 点「开始」以后 OBS 推进中转要一两秒，转推进程在那之前去拿就“打不开输入”马上退出；这不能当成“连不上平台”六轮就放弃、把中转关掉
test('推流：本机这头还没画面（转推进程打不开输入）不算连不上平台，再等十轮左右；真的连不上平台照样六次就停', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  const out = createOutputs({ dir, port: 19999, ...r.options });
  try {
    await out.save('bilibili', { server: 'rtmp://live-push.example.com/live-bvc/', key: KEY });
    await out.start('bilibili');
    for (let i = 0; i < 9; i++) { r.dead.add(r.spawned.at(-1).pid); await writeFile(path.join(dir, 'bilibili.log'), 'Error opening input files: Input/output error\n'); await out.tick(); r.advance(500); }
    assert.equal(out.view().bilibili.state, 'connecting', '打不开输入九次：还在等 OBS 推进来');
    assert.ok(!r.calls.some(c => c[0] === 'unfeed'), '没有放弃，中转也没关');
    for (let i = 0; i < 8; i++) { r.dead.add(r.spawned.at(-1).pid); await writeFile(path.join(dir, 'bilibili.log'), 'Server error: publish rejected\n'); await out.tick(); r.advance(500); }
    assert.equal(out.view().bilibili.state, 'failed', '平台那头拒绝：照样六次就停');
  } finally { out.close(); await rm(dir, { recursive: true, force: true }); }
});

test('清推流码只认六个平台：平台名写成 ../ 删不到存放目录外面的 .key 文件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-out-clear-')), r = rig();
  const dir = path.join(top, 'push');
  const out = createOutputs({ dir, port: 19999, ...r.options });
  try {
    await out.ready();
    await writeFile(path.join(top, 'outside.key'), 'keep');
    await assert.rejects(out.clear('../outside'), /不认识的平台/);
    assert.equal(await readFile(path.join(top, 'outside.key'), 'utf8'), 'keep', '目录外的文件还在');
  } finally { await out.close?.(); await rm(top, { recursive: true, force: true }); }
});

test('推流：转推进程起都起不来（没装 ffmpeg）说得出原因、停下来，不一直显示「连接中」', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-out-')), r = rig();
  let missing = true;
  const spawn = (bin, args) => (missing && path.basename(bin) === 'ffmpeg' ? { on() {}, unref() {} } : r.options.spawn(bin, args));
  const out = createOutputs({ dir, port: 19998, ...r.options, spawn });
  try {
    await out.ready();
    await out.save('bilibili', { server: 'rtmp://live-push.example.com/live-bvc/', key: KEY });
    await assert.rejects(out.start('bilibili'), /ffmpeg/);
    assert.equal(out.view().bilibili.state, 'failed');
    // 推着的时候断了、再也起不来：几轮以后停下报失败
    missing = false; await out.start('bilibili');
    r.dead.add(r.spawned.at(-1).pid); missing = true;
    for (let i = 0; i < 10; i++) await out.tick();
    assert.equal(out.view().bilibili.state, 'failed');
    assert.match(out.view().bilibili.error, /ffmpeg/);
  } finally { out.close(); await rm(dir, { recursive: true, force: true }); }
});
