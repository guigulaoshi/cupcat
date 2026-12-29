// 涨粉曲线和转粉率两个功能包的计算（cards/growth/api.mjs、cards/conversion/api.mjs）：用自己存的历史算，数据不够不硬算
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { conversion } from '../cards/conversion/api.mjs';
import { dayOf, growth } from '../cards/growth/api.mjs';
import { ingest, readFollowers, readViews, toRecords } from '../common/db.mjs';

const DAY = 864e5, T = new Date(2026, 5, 1, 12).getTime();
const at = (n, value, to = n) => ({ from: T + n * DAY, to: T + to * DAY, value });

test('涨粉：跟 10 天前比；那天没读就用再往前 5 天内的；历史不够、隔太久不出点；掉粉是负数', () => {
  const g = growth({ douyin: [at(0, 0), at(3, 100, 5), at(10, 200), at(14, 80), at(40, 900)], bilibili: [at(0, 5)] });
  const base = dayOf(T);
  assert.deepEqual(g.douyin.map(x => [x.d - base, x.net, x.days]), [[10, 200, 10], [14, -20, 10]], '从 0 起步也算；第 40 天往前 15 天内没有读数');
  assert.equal(g.bilibili, undefined);
});

test('转粉率：近 30 天和再往前 30 天；新视频从 0 算，后来才读到的老视频从第一次的数算；涨得少、掉粉、播放历史没盖住的不算', () => {
  const fans = [at(0, 100), at(30, 200), at(60, 300)];
  const views = [
    { at: T - 9 * DAY, rows: [at(0, 1000), at(30, 5000), at(60, 6000)] },   // 每段各加
    { at: T + 40 * DAY, rows: [at(41, 500), at(60, 9000)] },               // 这段里新发的
    { at: T - 90 * DAY, rows: [at(50, 70000), at(60, 70010)] },            // 老视频，后来才读到
  ];
  const { douyin } = conversion({ douyin: fans }, { douyin: views });
  assert.deepEqual(douyin.now, { days: 30, fans: 100, plays: 10010, per: 100.1 });
  assert.deepEqual(douyin.before, { days: 30, fans: 100, plays: 4000, per: 40 });
  const per = (f, v = views) => conversion({ p: f }, { p: v }).p;
  assert.equal(per([at(30, 200), at(60, 203)]).now.per, null, '只涨 3 个');
  assert.equal(per([at(30, 200), at(60, 100)]).now.per, null, '掉粉');
  assert.equal(per([at(57, 1), at(60, 100)]).now, null, '只有 3 天');
  assert.equal(per([at(45, 1), at(60, 100)]).now.days, 15, '不到 30 天用最早的');
  assert.equal(per([at(30, 1), at(60, 100)], [{ at: T, rows: [at(50, 100), at(60, 99999)] }]).now.per, null, '播放从第 50 天才开始记');
  assert.deepEqual(conversion({ p: [at(0, 1)] }, {}).p, { now: null, before: null });
});

test('从库里读历史：0 粉丝、数没变的合成一段；播放只要「数据」页上的视频', async () => {
  const db = path.join(await mkdtemp(path.join(tmpdir(), 'growth-')), 'store.sqlite3');
  const snap = (fans, play) => ({ weixin: { fans, videos: [{ id: `weixin:${T}`, at: T, title: 'a', play }] } });
  for (const [n, fans, play] of [[0, 0, 5], [1, 0, 9], [2, 7, 9]]) await ingest(toRecords(snap(fans, play), T + n * DAY), { db });
  const [f, v] = [readFollowers({ db }), readViews({ db })];
  assert.deepEqual(f.weixin, [at(0, 0, 1), at(2, 7)]);
  assert.deepEqual(v.weixin, [{ at: T, rows: [at(0, 5), at(1, 9, 2)] }]);
  assert.deepEqual([readFollowers({ db: `${db}.none` }), readViews({ db: `${db}.none` })], [{}, {}]);
});
