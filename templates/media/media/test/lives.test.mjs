import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLives, LIVE, summary, watchMinutes } from '../live/lives.mjs';
import { createLiveStore } from '../live/live-store.mjs';

// 放在内存里的直播库（和 live-store 一样的接口），测记录逻辑不用起 python
function memoryStore() {
  const metas = {}, data = {};
  return {
    add(rec, field, items = []) {
      if (field === 'live') { metas[rec.id] = { id: rec.id, start: rec.start, end: rec.end || null, lastAt: rec.lastAt || rec.end || rec.start }; return; }
      if (!rec.id) return;
      data[rec.id] ||= { viewers: [], comments: [], host: [], gifts: [] };
      data[rec.id][field].push(...structuredClone(items));
    },
    flush: async () => {},
    read: id => structuredClone(data[id] || null),
    lives: () => Object.values(metas).map(m => ({ ...m })),
  };
}

test('在线人数积分：各平台加在一起沿时间累起来；断流太久的那一段不算；没有人数记录是 0', () => {
  const at = m => m * 60e3, v = (m, counts) => ({ at: at(m), counts });
  assert.equal(watchMinutes([v(0, { douyin: 100, bilibili: 20 }), v(1, { douyin: 100, bilibili: 20 }), v(2, { douyin: 200 })]), 120 + 160);
  assert.equal(watchMinutes([v(0, { douyin: 100 }), v(1, { douyin: 100 }), v(30, { douyin: 100 }), v(31, { douyin: 100 })]), 200, '中间断了 29 分钟，不算');
  assert.equal(watchMinutes([]), 0);
  assert.equal(watchMinutes(undefined), 0);
});

test('直播管理：开播开一场、每分钟记人数、收评论转写礼物，停播 3 分钟才算结束', async () => {
  const lives = createLives({ store: memoryStore() });
  const t0 = Date.parse('2026-12-02T03:00:00Z');
  const state = { audience: [{ at: t0 - 3600e3, author: '早', text: '上一场的' }], host: [], gifts: [] };
  for (let t = t0; t <= t0 + 60e3; t += 2000) {
    if (t === t0 + 20e3) { state.audience.push({ at: t, author: '甲', text: '你好', platform: 'douyin', uid: '1' }); state.host.push({ at: t, text: '欢迎' }); state.gifts.push({ at: t, author: '乙', gift: '小心心', count: 3, platform: 'douyin' }); }
    await lives.tick(t, { live: true, counts: { douyin: 10, bilibili: t > t0 + 30e3 ? 5 : 0 }, state });
  }
  let cur = lives.current();
  assert.equal(cur.viewers.length, 2);   // 每分钟一个点：0、60 秒
  assert.deepEqual(cur.comments.map(c => c.text), ['你好']);   // 开播前一小时那条不算这一场
  // 断一下（不到 3 分钟）又接上：还是同一场
  await lives.tick(t0 + 90e3, { live: false, counts: {}, state });
  // 断着的这一会儿还没算结束，但列表里不标「在播」
  assert.equal((await lives.list()).find(l => l.id === cur.id).live, false);
  await lives.tick(t0 + 150e3, { live: true, counts: { douyin: 12 }, state });
  assert.equal(lives.current().id, cur.id);
  await lives.tick(t0 + 160e3, { live: false, counts: {}, state });
  await lives.tick(t0 + 160e3 + LIVE.grace, { live: false, counts: {}, state });
  assert.equal(lives.current(), null);
  const [one] = await lives.list();
  // 三个点 10、15、12 人，隔 1 分钟、1.5 分钟：(10+15)/2×1 + (15+12)/2×1.5 = 32.75
  assert.equal(one.watch, 33, '在线人数积分（人·分钟）');
  assert.equal(one.peakAll, 15); assert.equal(one.comments, 1); assert.equal(one.gifts, 3); assert.equal(one.said, 1); assert.equal(one.live, false);
  const rec = await lives.get(one.id);
  assert.equal(rec.end, t0 + 150e3);
  assert.equal(await lives.get('../x'), null);
});

test('直播管理：服务中途重启，3 分钟内接着记同一场', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lives-')), db = path.join(dir, 'store.sqlite3');
  const t0 = Date.parse('2026-12-02T03:00:00Z'), state = { audience: [], host: [], gifts: [] };
  const a = createLives({ store: createLiveStore({ db, every: 0 }) });
  for (let t = t0; t <= t0 + LIVE.saveEvery; t += 2000) await a.tick(t, { live: true, counts: { douyin: 3 }, state });
  const store = createLiveStore({ db, every: 0 }), b = createLives({ store });
  await b.tick(t0 + LIVE.saveEvery + 60e3, { live: true, counts: { douyin: 4 }, state });
  assert.equal(b.current().start, t0);
  assert.equal(store.lives().length, 1);
});

test('直播数据进数据库：边播边写；换个实例从库里读回整场', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lives-')), db = path.join(dir, 'store.sqlite3');
  const t0 = Date.parse('2026-12-06T14:25:43.446Z');
  const state = { audience: [{ at: t0 + 5000, author: '甲', text: '你好', platform: 'douyin', uid: 'u1' }], host: [{ at: t0 + 6000, text: '大家好' }], gifts: [{ at: t0 + 7000, author: '乙', gift: '小心心', count: 3, value: 1, platform: 'bilibili' }] };
  const store = createLiveStore({ db, every: 0 });
  const lives = createLives({ store });
  for (let t = t0; t <= t0 + 4 * 60e3; t += 2000) await lives.tick(t, { live: true, counts: { douyin: t > t0 + 120e3 ? 20 : 10, bilibili: 5 }, state });
  const id = lives.current().id;
  await store.flush(true);
  const got = store.read(id);
  assert.equal(got.comments.length, 1); assert.equal(got.comments[0].at, t0 + 5000); assert.equal(got.comments[0].uid, 'u1');
  assert.equal(got.host[0].text, '大家好'); assert.equal(got.gifts[0].count, 3); assert.equal(got.gifts[0].platform, 'bilibili');
  assert.ok(got.viewers.length >= 4); assert.equal(got.viewers.at(-1).counts.douyin, 20);
  await lives.tick(t0 + 5 * 60e3, { live: false, counts: {}, state });
  await lives.tick(t0 + 5 * 60e3 + LIVE.grace, { live: false, counts: {}, state });
  const store2 = createLiveStore({ db }), real = store2.read;
  let reads = 0; store2.read = id => { reads++; return real(id); };
  const lives2 = createLives({ store: store2 });
  const one = (await lives2.list())[0];
  assert.equal(one.comments, 1); assert.equal(one.gifts, 3); assert.equal(one.said, 1); assert.equal(one.peakAll, 25); assert.ok(one.watch > 0);
  assert.deepEqual((await lives2.list())[0], one, '再列一次：数一样');
  assert.equal(reads, 1, '结束了的场次只从库里读一次');
});

test('不在播时收到的评论、我说的话也进库，不挂在哪一场下面；同一条不重复写', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'off-')), db = path.join(dir, 'store.sqlite3');
  const store = createLiveStore({ db, every: 0 });
  const lives = createLives({ store });
  const t = Date.now(), state = { audience: [{ at: t, author: '甲', text: '在吗', platform: 'douyin' }], host: [{ at: t + 1, text: '还没开播' }], gifts: [] };
  await lives.tick(t + 2000, { live: false, counts: {}, state });
  await lives.tick(t + 4000, { live: false, counts: {}, state });
  await store.flush(true);
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(db, { readOnly: true });
  try { assert.deepEqual(d.prepare("SELECT kind, live_id, body FROM live_events ORDER BY kind").all().map(r => [r.kind, r.live_id, r.body]), [['chat', null, '在吗'], ['host', null, '还没开播']]); } finally { d.close(); }
});

test('一场直播的汇总按平台分开：最高在线、评论、礼物、说过话的人（数据页的直播卡用）', () => {
  const s = summary({ id: 'x', start: 0, end: 60e3,
    viewers: [{ at: 0, counts: { douyin: 3, bilibili: 0 } }, { at: 60e3, counts: { douyin: 5, bilibili: 2 } }],
    comments: [{ platform: 'douyin', uid: 'a' }, { platform: 'douyin', uid: 'a' }, { platform: 'weixin', author: '甲' }],
    gifts: [{ platform: 'douyin', count: 3 }, { platform: 'bilibili' }] });
  assert.deepEqual(s.platforms, {
    douyin: { peak: 5, comments: 2, gifts: 3, people: 1 },
    bilibili: { peak: 2, comments: 0, gifts: 1, people: 0 },
    weixin: { peak: 0, comments: 1, gifts: 0, people: 1 },
  });
});

test('直播列表：某一次没读出来（库被锁着）的空结果不记住，下次读到了就是对的', async () => {
  const t0 = Date.parse('2026-12-02T03:00:00Z');
  let busy = true;
  const data = { viewers: [], comments: [{ at: t0 + 1000, author: '甲', text: '你好', platform: 'douyin' }], host: [], gifts: [] };
  const lives = createLives({ store: { add() {}, flush: async () => {}, lives: () => [{ id: 'L', start: t0, end: t0 + 60e3, lastAt: t0 + 60e3 }], read: () => (busy ? null : data) } });
  assert.equal((await lives.list())[0].comments, 0);
  busy = false;
  assert.equal((await lives.list())[0].comments, 1);
});
