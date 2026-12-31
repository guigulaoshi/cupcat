// 数据不能悄悄丢：库读不出来时不拿默认值盖掉原来的；写库卡住会停下来报错；直播数据里一条坏的不堵住后面的。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { python } from '../lib/portable.mjs';
import { ingest, readState, stateRecord } from '../common/db.mjs';
import { setting } from '../common/settings.mjs';
import { createLiveStore } from '../live/live-store.mjs';
import { until } from './until.mjs';

const MEDIA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const tmp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-safe-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const quiet = t => { const real = console.error, said = []; console.error = (...a) => said.push(a.join(' ')); t.after(() => { console.error = real; }); return said; };
// 库在、但这边读不了：把库的版本号改成这边不认的（升级到一半就是这个样子）；再改回来就是读得了
const setVersion = (db, v) => { const d = new DatabaseSync(db); d.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(String(v)); d.close(); };
const stored = (db, key) => { const d = new DatabaseSync(db, { readOnly: true }); try { return JSON.parse(d.prepare("SELECT value_json FROM app_state WHERE namespace = 'settings' AND key = ?").get(key).value_json); } finally { d.close(); } };

test('数据库读不出来时改设置：服务拿默认值照常跑，但不写回去，库里原来的设置还在', async t => {
  const db = path.join(await tmp(t), 'a.sqlite3'), said = quiet(t);
  await ingest([stateRecord('settings', 'studio', { size: 'large', sound: 30 })], { db });
  const version = (() => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value; } finally { d.close(); } })();
  setVersion(db, 99);
  const store = setting('studio', { db });
  assert.deepEqual(await store.read({ size: 'small' }), { size: 'small' }, '读不出来：先用默认值');
  await assert.rejects(store.write({ size: 'small', sound: 80 }), /没从数据库读出来/);
  assert.deepEqual(stored(db, 'studio'), { size: 'large', sound: 30 }, '库里原来的没被默认值盖掉');
  assert.ok(said.some(line => line.includes('settings/studio')), '日志里说了是哪一样设置没读出来');
  // 库读得出来以后重新读一遍（重启服务就是这样），又能改了
  setVersion(db, version);
  const again = setting('studio', { db });
  assert.deepEqual(await again.read({ size: 'small' }), { size: 'large', sound: 30 });
  await again.write({ size: 'large', sound: 80 });
  assert.deepEqual(stored(db, 'studio'), { size: 'large', sound: 80 });
});

test('库里某一样设置存坏了：只有这一样不让写，别的设置照常改', async t => {
  const db = path.join(await tmp(t), 'a.sqlite3');
  quiet(t);
  await ingest([stateRecord('settings', 'push', { douyin: 'rtmp://a' }), stateRecord('settings', 'cameras', { front: 90 })], { db });
  const d = new DatabaseSync(db); d.prepare("UPDATE app_state SET value_json = '{坏了' WHERE key = 'push'").run(); d.close();
  const push = setting('push', { db }), cameras = setting('cameras', { db });
  assert.deepEqual(await push.read({}), {});
  await assert.rejects(push.write({ bilibili: 'rtmp://b' }), /settings\/push/);
  assert.deepEqual(await cameras.read({}), { front: 90 });
  await cameras.write({ front: 180 });
  assert.deepEqual(stored(db, 'cameras'), { front: 180 });
});

test('数据库文件在、但打不开：当成读不出来，不当成还没建库', async t => {
  const db = path.join(await tmp(t), 'a.sqlite3');
  quiet(t);
  await writeFile(db, '这不是一个数据库文件'.repeat(200));
  const store = setting('studio', { db });
  assert.deepEqual(await store.read({ size: 'small' }), { size: 'small' });
  await assert.rejects(store.write({ size: 'small' }), /没从数据库读出来/);
  assert.equal(await readFile(db, 'utf8'), '这不是一个数据库文件'.repeat(200), '文件没被动过');
});

test('数据库还没建：读到默认值，头一次改设置就建库存下来', async t => {
  const db = path.join(await tmp(t), 'new.sqlite3'), store = setting('cameras', { db });
  assert.deepEqual(await store.read({}), {});
  await store.write({ front: 90 });
  assert.deepEqual(readState({ db, namespace: 'settings', key: 'cameras' }), { front: 90 });
  assert.equal(readState({ db, namespace: 'settings', key: 'never', fallback: 'x' }), 'x', '没存过的一样：默认值');
});

test('读的时候库正建到一半：写之前再读一次，库里本来就没有这一条就照常存；库里有的不拿默认值盖掉', async t => {
  const dir = await tmp(t), db = path.join(dir, 'a.sqlite3'), store = setting('order', { db }), kept = setting('kept', { db });
  quiet(t);
  const half = new DatabaseSync(db); half.exec('CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)'); half.close();
  assert.deepEqual(await store.read({ v: 0 }), { v: 0 }); assert.deepEqual(await kept.read({ v: 0 }), { v: 0 });
  await assert.rejects(store.write({ v: 1 }), /没从数据库读出来/, '还是读不出来：不写');
  // 另一个进程把库建完，还存了 kept
  await ingest([stateRecord('settings', 'other', 1)], { db });
  const other = new DatabaseSync(db); other.prepare('INSERT INTO app_state SELECT namespace, ?, ?, updated_at FROM app_state WHERE key = ?').run('kept', '{"v":9}', 'other'); other.close();
  await store.write({ v: 1 });
  assert.deepEqual(readState({ db, namespace: 'settings', key: 'order' }), { v: 1 });
  await assert.rejects(kept.write({ v: 1 }), /没从数据库读出来/);
  assert.deepEqual(await kept.read(null), { v: 9 }, '库里原来的还在');
  await kept.write({ v: 10 });
  assert.deepEqual(await kept.read(null), { v: 10 }, '真读到以后就能改了');
});

test('写数据库卡住：到时间就停下来说没写成，不一直挂着', async t => {
  // 卡住的写库脚本：起来以后留个记号，然后一直等下去（不会自己退）。到时间那一下由测试放行，不真等 300 毫秒
  const dir = await tmp(t), stuck = path.join(dir, 'stuck.py'), began = path.join(dir, 'began');
  await writeFile(stuck, `import threading\nopen(${JSON.stringify(began)}, 'w').close()\nthreading.Event().wait()\n`);
  let due = null;
  const job = ingest([stateRecord('settings', 'x', 1)], { db: path.join(dir, 'a.sqlite3'), script: stuck, timeout: 300, later: (f, ms) => (due = { f, ms }), cancel: () => {} });
  await until(() => existsSync(began), '写库脚本起来了');
  assert.equal(due?.ms, 300, '照给的时间排了掐掉');
  due.f();
  await assert.rejects(job, /没写完/);
});

test('直播数据里有一条数据库不收的：只丢这一条，前后的照样进库', async t => {
  const db = path.join(await tmp(t), 'a.sqlite3'), said = quiet(t), start = Date.parse('2026-12-01T12:00:00Z');
  // 写库的脚本不收时间乱写的记录：把「坏的」那条的时间弄坏，其余原样交给真的写库脚本
  const store = createLiveStore({ db, every: 0, put: records => ingest(records.map(r => (r.body === '坏的' ? { ...r, occurred_at: '不是时间' } : r)), { db }) });
  const live = { id: 'live-1', start, lastAt: start };
  store.add(live, 'live');
  store.add(live, 'comments', [{ at: start + 1000, platform: 'douyin', uid: 'u1', author: '甲', text: '前一条' }, { at: start + 2000, platform: 'douyin', uid: 'u2', author: '乙', text: '坏的' }, { at: start + 3000, platform: 'douyin', uid: 'u3', author: '丙', text: '后一条' }]);
  await store.flush(true);
  assert.equal(store.pending(), 0, '没有东西堵在队里');
  assert.deepEqual(store.read('live-1').comments.map(c => c.text), ['前一条', '后一条']);
  assert.ok(said.some(line => line.includes('坏的')), '丢掉的那条记在日志里');
});

test('数据库一时写不进去：直播数据留着，库好了一起补上', async t => {
  const db = path.join(await tmp(t), 'a.sqlite3'), start = Date.parse('2026-12-01T12:00:00Z');
  quiet(t);
  let down = true;
  const store = createLiveStore({ db, every: 0, put: records => (down ? Promise.reject(new Error('database is locked')) : ingest(records, { db })) });
  const live = { id: 'live-2', start, lastAt: start };
  store.add(live, 'live'); store.add(live, 'comments', [{ at: start + 1000, platform: 'douyin', uid: 'u1', author: '甲', text: '锁着的时候说的' }]);
  await store.flush(true);
  assert.equal(store.pending(), 2);
  down = false;
  store.add(live, 'comments', [{ at: start + 2000, platform: 'douyin', uid: 'u1', author: '甲', text: '好了以后说的' }]);
  await store.flush(true);
  assert.equal(store.pending(), 0);
  assert.deepEqual(store.read('live-2').comments.map(c => c.text), ['锁着的时候说的', '好了以后说的']);
});


test('读库时写库的进程正锁着：等它放开再读到真的值，不当场读成默认值', async t => {
  const dir = await tmp(t), db = path.join(dir, 'a.sqlite3'), held = path.join(dir, 'held');
  await ingest([stateRecord('settings', 'locked', { v: 1 })], { db });
  // 另一个进程独占锁着库：锁上以后留个记号，标准输入一关才放开
  const [py, ...pre] = python();
  const holder = spawn(py, [...pre, '-c', `import sqlite3, sys\nc = sqlite3.connect(${JSON.stringify(db)}, isolation_level=None)\nc.execute('PRAGMA locking_mode = EXCLUSIVE')\nc.execute('BEGIN EXCLUSIVE')\nopen(${JSON.stringify(held)}, 'w').close()\nsys.stdin.read()\nc.execute('COMMIT')\nc.close()\n`], { stdio: ['pipe', 'ignore', 'inherit'] });
  const holderGone = new Promise(r => holder.once('exit', r));
  // 读的放在另一个 Node 进程里（读库是同步的，会卡住它自己）：开读之前先说一声，这边听到了才叫锁库的放开——读的时候库一定还锁着
  const code = `import { readState } from ${JSON.stringify(pathToFileURL(path.join(MEDIA, 'common', 'db.mjs')).href)}; console.log('reading'); console.log(JSON.stringify(readState({ db: ${JSON.stringify(db)}, namespace: 'settings', key: 'locked' })));`;
  let reader = null;
  try {
    await until(() => existsSync(held), '另一个进程锁上了库');
    reader = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    reader.stdout.on('data', d => { out += d; });
    const done = new Promise(r => reader.once('close', r));
    await until(() => out.includes('reading'), '读的进程开读了');
    holder.stdin.end();
    await done;
    assert.deepEqual(JSON.parse(out.split('\n')[1]), { v: 1 }, '等锁放开读到存的值');
  } finally { reader?.kill(); holder.kill(); await holderGone; }
});

test('并发向同一个库连发多次写：按调用顺序串行落盘，先发的慢写不会反超覆盖后发的新值', async t => {
  const dir = await tmp(t), db = path.join(dir, 'a.sqlite3'), slow = path.join(dir, 'slow.py');
  const began = path.join(dir, 'began'), go = path.join(dir, 'go'), secondRan = path.join(dir, 'second-ran');
  const realScript = path.join(MEDIA, '..', 'crawl', 'scripts', 'interaction_store.py');
  // 确定性门控（零 sleep 竞态）：第一次写库脚本启动后落 began 标记并阻塞等 go 文件出现才继续写库
  await writeFile(slow, `import os, subprocess, sys, time\nopen(${JSON.stringify(began)}, 'w').close()\nwhile not os.path.exists(${JSON.stringify(go)}):\n  time.sleep(0.01)\nsys.exit(subprocess.call([sys.executable, ${JSON.stringify(realScript)}, *sys.argv[1:]]))\n`);
  const fast = path.join(dir, 'fast.py');
  await writeFile(fast, `import subprocess, sys\nopen(${JSON.stringify(secondRan)}, 'w').close()\nsys.exit(subprocess.call([sys.executable, ${JSON.stringify(realScript)}, *sys.argv[1:]]))\n`);
  const first = ingest([stateRecord('settings', 'order', { v: 'old' })], { db, script: slow });
  await until(() => existsSync(began), '第一次写库脚本已启动并阻塞');
  const second = ingest([stateRecord('settings', 'order', { v: 'new' })], { db, script: fast });
  // 等同样的一次写库（写到别的库，不用排队）从头跑完：第二次要是没排队，这么久早就启动了
  const pace = path.join(dir, 'pace.py'), paced = path.join(dir, 'paced');
  await writeFile(pace, (await readFile(fast, 'utf8')).replace(JSON.stringify(secondRan), JSON.stringify(paced)));
  await ingest([stateRecord('settings', 'order', { v: 'x' })], { db: path.join(dir, 'b.sqlite3'), script: pace });
  assert.ok(existsSync(paced));
  assert.equal(existsSync(secondRan), false, '第一次未写完前第二次应排队等待');
  await writeFile(go, '1');
  await Promise.all([first, second]);
  assert.equal(existsSync(secondRan), true, '第二次写库已执行');
  assert.deepEqual(readState({ db, namespace: 'settings', key: 'order' }), { v: 'new' }, '后发的新值一定在先发的慢写之后落盘');
});
