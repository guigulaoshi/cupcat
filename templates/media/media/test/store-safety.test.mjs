// 数据不能悄悄丢：库读不出来时不拿默认值盖掉原来的；写库卡住会停下来报错；直播数据里一条坏的不堵住后面的。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ingest, readState, stateRecord } from '../common/db.mjs';
import { setting } from '../common/settings.mjs';
import { createLiveStore } from '../live/live-store.mjs';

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

test('写数据库卡住：到时间就停下来说没写成，不一直挂着', async t => {
  const dir = await tmp(t), stuck = path.join(dir, 'stuck.py');
  await writeFile(stuck, 'import time\ntime.sleep(60)\n');
  const began = Date.now();
  await assert.rejects(ingest([stateRecord('settings', 'x', 1)], { db: path.join(dir, 'a.sqlite3'), script: stuck, timeout: 300 }), /没写完/);
  assert.ok(Date.now() - began < 5000);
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

