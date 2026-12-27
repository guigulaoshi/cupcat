import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRecorder, MARKER, prune, REC } from '../live/recorder.mjs';

const FAST = { every: 0, settle: 0 };
const tempDir = () => mkdtemp(path.join(tmpdir(), 'rec-'));

// 假的 OBS：记下收到的请求，录像大小、录像目录由测试控制
function fakeObs({ recordDirectory = '/Users/x/Movies' } = {}) {
  const calls = [], st = { outputActive: false, outputBytes: 0, dir: recordDirectory, splits: true };
  const record = async (type, data) => {
    calls.push(type);
    if (type === 'GetRecordStatus') return { outputActive: st.outputActive, outputBytes: st.outputBytes };
    if (type === 'GetRecordDirectory') return { recordDirectory: st.dir };
    if (type === 'SetRecordDirectory') st.dir = data.recordDirectory;
    if (type === 'StartRecord') { st.outputActive = true; st.outputBytes = 0; }
    if (type === 'StopRecord') st.outputActive = false;
    if (type === 'SplitRecordFile') { if (!st.splits) throw new Error('不支持'); st.outputBytes = 0; }
    return {};
  };
  return { calls, st, link: { status: () => ({ connected: true }), record } };
}
const acts = o => o.calls.filter(c => !c.startsWith('Get'));

test('直播录像：OBS 推流开播就录，整场一个文件不切段，停播 3 分钟才停，录像目录换回原来的', async () => {
  const dir = await tempDir(), o = fakeObs(), rec = createRecorder({ obs: () => o.link, dir, limits: FAST });
  await rec.tick(1000, { live: true, streaming: false });
  assert.deepEqual(acts(o), [], '不是 OBS 在推：不录');
  await rec.tick(2000, { live: true, streaming: true });
  assert.deepEqual(acts(o), ['SetRecordDirectory', 'StartRecord']);
  assert.equal(o.st.dir, dir);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, MARKER), 'utf8')), { restoreTo: '/Users/x/Movies', owner: process.pid }, '原来的目录、开录的进程记在标记文件里');

  o.st.outputBytes = 5 * 1024 ** 3; o.calls.length = 0;
  for (const at of [3000, 4000, 5000]) await rec.tick(at, { live: true, streaming: true });
  assert.deepEqual(acts(o), [], '录得再大也不切段、不停');

  o.calls.length = 0;
  await rec.tick(5000, { live: false, streaming: false });
  await rec.tick(5000 + 60e3, { live: false, streaming: false });
  assert.deepEqual(acts(o), [], '断一下不停');
  await rec.tick(5000 + REC.grace, { live: false, streaming: false });
  assert.deepEqual(acts(o), ['StopRecord', 'SetRecordDirectory']);
  assert.equal(o.st.dir, '/Users/x/Movies');
  assert.equal(rec.status().recording, false);
});

test('直播录像：主播自己在 OBS 里开的录像不切、不停', async () => {
  const dir = await tempDir(), o = fakeObs();
  o.st.outputActive = true; o.st.outputBytes = 3 * 1024 ** 3;
  const rec = createRecorder({ obs: () => o.link, dir, limits: FAST });
  await rec.tick(1000, { live: true, streaming: true });
  await rec.tick(1000 + REC.grace * 2, { live: false, streaming: false });
  assert.deepEqual(acts(o), []);
});

test('直播录像：服务中途重启，OBS 正往我们的目录里录——接着管，停了换回标记里记的原目录', async () => {
  const dir = await tempDir(), o = fakeObs();
  const first = createRecorder({ obs: () => o.link, dir, limits: FAST });
  await first.tick(1000, { live: true, streaming: true });

  const again = createRecorder({ obs: () => o.link, dir, limits: FAST });   // 重启：新的录像器，OBS 还在录
  o.calls.length = 0;
  await again.tick(2000, { live: true, streaming: true });
  assert.deepEqual(acts(o), [], '认出是自己开的，接着录');
  await again.tick(3000, { live: false, streaming: false });
  await again.tick(3000 + REC.grace, { live: false, streaming: false });
  assert.equal(o.st.outputActive, false);
  assert.equal(o.st.dir, '/Users/x/Movies', '换回的是第一次记下的目录，不是自己的目录');
});

test('直播录像：另一个还活着的服务进程开的录像，这边不接手、不停', async () => {
  const dir = await tempDir(), o = fakeObs();
  const first = createRecorder({ obs: () => o.link, dir, limits: FAST, pid: process.ppid });
  await first.tick(1000, { live: true, streaming: true });
  const second = createRecorder({ obs: () => o.link, dir, limits: FAST });
  o.calls.length = 0;
  await second.tick(2000, { live: true, streaming: true });
  await second.tick(3000, { live: false, streaming: false });
  await second.tick(3000 + REC.grace, { live: false, streaming: false });
  assert.deepEqual(acts(o), []);
  assert.equal(second.status().recording, false);
  assert.equal(o.st.outputActive, true);
});

test('直播录像：超过上限就从最早的删，正在录的那段不删，别的文件不碰；目录里没有标记文件就什么都不删', async () => {
  const dir = await tempDir(), t = Date.parse('2026-12-02T03:00:00Z') / 1000;
  for (const [i, name] of ['a.mkv', 'b.mkv', 'c.mkv', 'd.mkv'].entries()) {
    await writeFile(path.join(dir, name), Buffer.alloc(100));
    await utimes(path.join(dir, name), t + i * 60, t + i * 60);
  }
  await writeFile(path.join(dir, '说明.txt'), 'x'.repeat(500));

  assert.deepEqual((await prune(dir, { maxBytes: 250 })).gone, [], '没有标记：不是我们的目录，不删');
  assert.equal((await readdir(dir)).length, 5);

  await writeFile(path.join(dir, MARKER), '{"restoreTo":""}');
  assert.deepEqual((await prune(dir, { maxBytes: 250, keep: 'd.mkv' })).gone, ['a.mkv', 'b.mkv']);
  assert.deepEqual((await readdir(dir)).filter(n => !n.startsWith('.')).sort(), ['c.mkv', 'd.mkv', '说明.txt']);
});

test('直播录像：OBS 记的目录是软链写法（Dashboard → media）也认成同一个，另一个服务开的录像不去抢着重开', async () => {
  const { symlink } = await import('node:fs/promises');
  const real = await tempDir(), link = `${real}-link`;
  await symlink(real, link);
  // 别的服务（还活着的进程）往软链写法的目录里录着
  const o = fakeObs({ recordDirectory: link });
  o.st.outputActive = true;
  await writeFile(path.join(real, MARKER), JSON.stringify({ restoreTo: link, owner: process.ppid }));
  const rec = createRecorder({ obs: () => o.link, dir: real, limits: FAST });
  for (const at of [1000, 2000, 3000]) await rec.tick(at, { live: true, streaming: true });
  assert.deepEqual(acts(o), [], '不开第二路、不停别人的');
  assert.equal(rec.status().recording, false);
  // 那个服务没了：接过来管
  await writeFile(path.join(real, MARKER), JSON.stringify({ restoreTo: link, owner: 999999 }));
  await rec.tick(4000, { live: true, streaming: true });
  assert.equal(rec.status().recording, true);
  assert.deepEqual(acts(o), []);
});

test('直播录像：目录配到了本来就有视频的文件夹——照样录，但永远不删里面的东西', async () => {
  const dir = await tempDir(), o = fakeObs(), rec = createRecorder({ obs: () => o.link, dir, limits: { ...FAST, maxBytes: 1 } });
  await writeFile(path.join(dir, '旅行.mp4'), 'x'.repeat(100));
  await rec.tick(1000, { live: true, streaming: true });
  await rec.tick(2000, { live: true, streaming: true });
  assert.ok((await readdir(dir)).includes('旅行.mp4'));
});

test('直播录像：换了录像目录却没开录成——目录马上换回去', async () => {
  const dir = await tempDir(), o = fakeObs(), record = o.link.record;
  o.link.record = async (type, data) => { if (type === 'StartRecord') throw new Error('录不了'); return record(type, data); };
  const rec = createRecorder({ obs: () => o.link, dir, limits: FAST });
  await rec.tick(1000, { live: true, streaming: true }).catch(() => {});
  assert.equal(o.st.dir, '/Users/x/Movies');
});
