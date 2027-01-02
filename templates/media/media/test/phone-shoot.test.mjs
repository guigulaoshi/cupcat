// 手机拍的视频按开拍前最后显示的是哪条视频的「稿子」页认领，手机插着就拷进那条视频（edit/phone-shoot.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPhoneShoot, markShow, readShows, claim, parseListing } from '../edit/phone-shoot.mjs';
import { remoteRules, REMOTE } from '../common/remote.mjs';

const H = 3600e3, M = 60e3;

test('记「看过」：每次显示记一个时刻，记在那条视频的 .catbox/shoots.json', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shoot-'));
  try {
    await Promise.all([markShow(dir, 2000), markShow(dir, 1000)]);
    assert.deepEqual(await readShows(dir), [1000, 2000]);
    assert.ok(JSON.parse(await readFile(path.join(dir, '.catbox', 'shoots.json'), 'utf8')).shows);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('认领：开拍前最后显示过的那条；几条页面先后打开，各段归各自开拍前最后看的；太久以前的不算', () => {
  // 四条依次打开过（都还开着），每条打开后马上开拍
  const ps = [['甲', 10], ['乙', 20], ['丙', 30], ['丁', 40]].map(([dir, m]) => ({ dir, shows: [10 * H + m * M] }));
  assert.equal(claim(10 * H + 21 * M, ps), '乙');
  assert.equal(claim(10 * H + 25 * M, ps), '乙');
  assert.equal(claim(10 * H + 41 * M, ps), '丁');
  // 切回甲再拍：归甲
  ps[0].shows.push(10 * H + 50 * M);
  assert.equal(claim(10 * H + 51 * M, ps), '甲');
  assert.equal(claim(10 * H, ps), null);   // 开拍前谁都没显示过
  assert.equal(claim(14 * H + 51 * M, ps), null);   // 超过三小时
});

test('列手机相机目录：只要视频，读出修改时间和大小', () => {
  assert.deepEqual(parseListing('1700000000 123 /sdcard/DCIM/Camera/VID_1.mp4\n1700000001 9 /sdcard/DCIM/Camera/IMG_1.jpg\nstat: x\n'),
    [{ time: 1700000000000, size: 123, path: '/sdcard/DCIM/Camera/VID_1.mp4' }]);
});

test('手机插着：新录好的（大小不再变、录完一分钟以上）按开拍前最后看的那条拷进去；还在录的、对不上的、已有的不拷；一直插着后录的也能拷到', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shoot-root-'));
  const videos = path.join(root, 'videos'), inbox = path.join(root, 'inbox'), dirA = path.join(videos, '甲'), dirB = path.join(videos, '乙');
  await mkdir(dirA, { recursive: true }); await mkdir(dirB, { recursive: true });
  let now = 100 * 86400e3;
  const sec = t => Math.floor(t / 1000);
  try {
    await markShow(dirA, now - 30 * M);
    await markShow(dirB, now - 20 * M);
    const files = new Map([
      ['/sdcard/DCIM/Camera/VID_a.mp4', { time: now - 25 * M, size: 5, dur: 120 }],   // 甲显示后开拍
      ['/sdcard/DCIM/Camera/VID_b.mp4', { time: now - 10 * M, size: 7, dur: 60 }],    // 乙显示后开拍
      ['/sdcard/DCIM/Camera/VID_old.mp4', { time: now - 8 * H, size: 3, dur: 10 }],   // 谁都没显示过
    ]);
    const calls = [];
    const exec = async (file, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'devices') return 'List of devices attached\nSER1\tdevice\n';
      if (args[2] === 'shell') return [...files].map(([p, f]) => `${sec(f.time)} ${f.size} ${p}`).join('\n');
      if (args[2] === 'pull') { await writeFile(args[5], 'x'.repeat(files.get(args[4]).size)); return ''; }
      if (file === 'ffprobe') { const f = [...files].find(([p]) => args.at(-1).endsWith(path.posix.basename(p)))[1]; return `${f.dur}\n`; }
      throw new Error('没想到的调用');
    };
    const shoot = createPhoneShoot({ dirFor: async () => null, videosDir: videos, inboxDir: inbox, exec, log: () => {}, now: () => now });
    await shoot.poll();
    assert.ok(!calls.some(c => c.includes('pull')), '第一次看到先记大小，不拷');
    await shoot.poll();
    assert.equal((await stat(path.join(dirA, 'sources', '手机', 'VID_a.mp4'))).size, 5);
    assert.equal((await stat(path.join(dirB, 'sources', '手机', 'VID_b.mp4'))).size, 7);
    assert.ok(!calls.some(c => c.includes('VID_old') && c.includes('pull')), '对不上的不拉');
    assert.deepEqual(await readdir(inbox), [], '收件目录用完清空');
    // 手机一直插着，又录了一段：还在录（大小在变）的不拷，停了才拷
    await markShow(dirA, now);
    now += 5 * M;
    files.set('/sdcard/DCIM/Camera/VID_c.mp4', { time: now - 2 * M, size: 4, dur: 60 });
    const before = calls.filter(c => c.includes('pull')).length;
    await shoot.poll();
    files.get('/sdcard/DCIM/Camera/VID_c.mp4').size = 9;
    await shoot.poll();
    assert.equal(calls.filter(c => c.includes('pull')).length, before, '大小还在变不拷');
    await shoot.poll();
    assert.equal((await stat(path.join(dirA, 'sources', '手机', 'VID_c.mp4'))).size, 9);
    // 拷过的不再拉
    const n = calls.filter(c => c.includes('pull')).length; await shoot.poll();
    assert.equal(calls.filter(c => c.includes('pull')).length, n);
    // 接口
    const hit = createPhoneShoot({ dirFor: async id => (id === 'p1' ? { dir: dirB } : null), videosDir: videos, inboxDir: inbox, exec, now: () => now });
    let got = null;
    const call = id => hit.handle({ req: { method: 'POST' }, url: new URL('http://x/edit/cut/shoot'), send: (code, v) => { got = { code, ...v }; }, body: async () => ({ id }) });
    await call('p1'); assert.equal(got.code, 200); assert.equal((await readShows(dirB)).at(-1), now);
    await call('p9'); assert.equal(got.code, 404);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('两台手机同名同大小的不同视频分别保存，服务重启后也不重复导入', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shoot-collision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const videosDir = path.join(root, 'videos'), inboxDir = path.join(root, 'inbox');
  const project = path.join(videosDir, '甲'), imported = path.join(project, 'sources', '手机');
  const now = 100 * H, end = now - 5 * M; let pulls = 0;
  await markShow(project, now - 10 * M);
  const exec = async (program, a) => {
    if (a[0] === 'devices') return 'SER1\tdevice\nSER2\tdevice\n';
    if (a[2] === 'shell') return `${end / 1000} 3 /sdcard/DCIM/Camera/片段.mp4\n`;
    if (a[2] === 'pull') { pulls++; await writeFile(a[5], a[1] === 'SER1' ? 'aaa' : 'bbb'); return ''; }
    if (program === 'ffprobe') return '10\n';
    throw new Error('没有这个命令');
  };
  const make = () => createPhoneShoot({ videosDir, inboxDir, exec, log: () => {}, now: () => now });
  const first = make();
  await first.poll();
  await first.poll();
  assert.equal(await readFile(path.join(imported, '片段.mp4'), 'utf8'), 'aaa');
  assert.equal(await readFile(path.join(imported, '片段-2.mp4'), 'utf8'), 'bbb');
  const restarted = make();
  await restarted.poll();
  await restarted.poll();
  assert.deepEqual((await readdir(imported)).sort(), ['片段-2.mp4', '片段.mp4']);
  // 本地删掉（归档）以后，重启也不再拉回来
  assert.equal(pulls, 2);
  await rm(path.join(imported, '片段.mp4'));
  const again = make();
  await again.poll(); await again.poll();
  assert.equal(pulls, 2); assert.deepEqual(await readdir(imported), ['片段-2.mp4']);
});

test('手机钥匙从局域网进来能存提词稿、报拍摄时段', () => {
  const ok = remoteRules();
  assert.equal(ok('phone', 'POST', '/edit/cut/script'), true);
  assert.equal(ok('phone', 'POST', '/edit/cut/shoot'), true);
  assert.equal(ok('tablet', 'POST', '/edit/cut/shoot'), false);
  assert.ok(REMOTE.phone);
});

test('整段拷过来却读不出时长的：只拉一次，不每 20 秒重拉；无线调试的编号带冒号也能当文件名', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shoot-bad-')), dir = path.join(root, 'videos', '甲'), now = 100 * 86400e3;
  try {
    await mkdir(dir, { recursive: true });
    await markShow(dir, now - 30 * M);
    const pulls = [];
    const exec = async (file, args) => {
      if (args[0] === 'devices') return 'List of devices attached\n192.0.2.1:5555\tdevice\n';
      if (args[2] === 'shell') return `${(now - 10 * M) / 1000} 5 /sdcard/DCIM/Camera/VID_x.mp4`;
      if (args[2] === 'pull') { pulls.push(path.basename(args[5])); await writeFile(args[5], 'xxxxx'); return ''; }
      throw new Error('Invalid data');
    };
    const shoot = createPhoneShoot({ dirFor: async () => null, videosDir: path.join(root, 'videos'), inboxDir: path.join(root, 'inbox'), exec, log: () => {}, now: () => now });
    for (let i = 0; i < 5; i++) await shoot.poll();
    assert.deepEqual(pulls, ['192.0.2.1_5555-VID_x.mp4']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('跳过安卓模拟器，且相机目录为空时 shell 带 || true 不误报读手机失败', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shoot-emu-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'videos', '甲'), now = 100 * 86400e3;
  await mkdir(dir, { recursive: true });
  await markShow(dir, now - 30 * M);
  const seen = [], logs = [];
  const exec = async (_file, args) => {
    if (args[0] === 'devices') return 'List of devices attached\nemulator-5554\tdevice\nREALPHONE1\tdevice\n';
    if (args[2] === 'shell') {
      seen.push({ serial: args[1], cmd: args[3] });
      assert.match(args[3], /\|\| true/, '空目录时 stat 不应导致整条 adb shell 命令失败');
      return '';
    }
    throw new Error('unexpected');
  };
  const shoot = createPhoneShoot({ dirFor: async () => null, videosDir: path.join(root, 'videos'), inboxDir: path.join(root, 'inbox'), exec, log: m => logs.push(m), now: () => now });
  await shoot.poll();
  assert.deepEqual(seen.map(x => x.serial), ['REALPHONE1'], '只扫描真手机，跳过 emulator-5554');
  assert.deepEqual(logs, [], '空相机目录不应记录失败日志');
});
