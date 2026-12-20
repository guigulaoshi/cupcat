import test from 'node:test';
import assert from 'node:assert/strict';
import * as cupcat from '../live/room.mjs';
import { heatSeries, HEAT, feed, showStart, SHOW_GAP, freshState, setRoom, ingestAudience, ingestHost, view, giftTier } from '../live/room.mjs';

const T = 1_800_000_000_000;
const chat = (id, uid, text, extra = {}) => ({ externalId: id, uid, author: `用户${uid}`, text, kind: 'chat', ...extra });

test('同一条弹幕按编号只算一次，进场点赞不进对话', () => {
  const s = freshState();
  assert.equal(ingestAudience(s, [chat('1', 'u1', '工资多少'), chat('1', 'u1', '工资多少'), { externalId: '9', kind: 'enter' }, { externalId: '9', kind: 'enter' }], T), 1);
  assert.equal(ingestAudience(s, [chat('1', 'u1', '工资多少'), chat('2', 'u1', '工资多少')], T + 1000), 1);
  assert.equal(s.audience.length, 2); assert.equal(s.events.length, 1);
});

test('没有编号时，同一个人两分钟内重复的同一句只算一次', () => {
  const s = freshState();
  assert.equal(ingestAudience(s, [{ author: '小王', text: '哈哈' }, { author: '小王', text: '哈哈' }, { author: '小李', text: '哈哈' }], T), 2);
});

test('用户 ID 被打码（所有人都是 111111）时按昵称分人', () => {
  const s = freshState();
  ingestAudience(s, [{ externalId: '1', uid: '111111', author: '小王', text: '怎么选' }, { externalId: '2', uid: '111111', author: '小李', text: '怎么选' }, { externalId: '3', uid: '111111', author: '小王', text: '怎么选' }], T);
  assert.deepEqual(s.audience.map(x => x.uid), ['name:小王', 'name:小李', 'name:小王']);
  assert.equal(view(s, T + 1).totals.people, 2);
});

test('主播连着说的几段并成一个气泡；换直播间另开一场', () => {
  const s = freshState();
  ingestHost(s, '第一句。', 'tab', T); ingestHost(s, '第二句。', 'tab', T + 3000);
  assert.equal(s.turns.length, 1); assert.equal(s.turns[0].text, '第一句。第二句。');
  assert.equal(setRoom(s, { id: '100', title: '甲' }, T), true);
  ingestAudience(s, [chat('1', 'u1', '你好')], T);
  assert.equal(setRoom(s, { id: '100', title: '甲' }, T), false); assert.equal(s.audience.length, 1);
  s.cupcat.running = true;
  assert.equal(setRoom(s, { id: '200', title: '乙' }, T), true);
  assert.equal(s.audience.length, 0); assert.equal(s.cupcat.running, true);
});

test('有人送礼：记下谁送了什么，连击并成一条，只在刚收到的几秒里交给面板鸣谢', () => {
  const s = freshState();
  const gift = (id, author, name, count, extra = {}) => ({ externalId: id, kind: 'gift', uid: 'u-' + author, author, gift: name, count, value: 1, ...extra });
  ingestAudience(s, [gift('g1', '小王', '小心心', 1), gift('g2', '小王', '小心心', 2), gift('g3', '小王', '小心心', 5), gift('g4', '老李', '跑车', 1), { externalId: 'g5', kind: 'gift' }], T);
  assert.deepEqual(view(s, T + 1000).thanks.map(g => [g.author, g.gift, g.count]), [['老李', '跑车', 1], ['小王', '小心心', 5]]);
  assert.equal(s.audience.length, 0); assert.equal(s.events.length, 5);          // 礼物不进对话，只算场子动静
  ingestAudience(s, [gift('g1', '小王', '小心心', 1)], T + 2000);                 // 重复的同一条不再算
  assert.equal(s.gifts.length, 2);
  ingestAudience(s, [gift('g6', '小王', '小心心', 1)], T + 30000);                // 过了一阵又送：算新的一次
  assert.equal(s.gifts.length, 3);
  assert.deepEqual(view(s, T + 31000).thanks.map(g => g.author), ['小王']);
  assert.deepEqual(view(s, T + 39000).thanks, []);
  assert.equal(JSON.stringify(view(s, T + 31000)).includes('u-小王'), false);
});

test('面板拿到的内容不含观众 ID', () => {
  const s = freshState();
  ingestAudience(s, [{ externalId: '1', uid: 'secret-uid', author: '小王', text: '工资多少', kind: 'chat' }], T);
  const v = view(s, T + 2);
  assert.equal(JSON.stringify(v).includes('secret-uid'), false);
  assert.equal(v.heat.perMinute, 2); assert.equal(v.totals.people, 1);
});

test('礼物按对数分十档（按这一份一共值多少），带上送礼人的性别（面板现在只写用户名，不用它加称呼）', () => {
  assert.deepEqual([1, 2, 3, 9, 10, 29, 30, 98, 99, 298, 299, 998, 999, 1200, 2999, 9999, 29999, 30000].map(giftTier), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 9, 10, 10]);
  const s = freshState();
  const gift = (id, author, name, count, value, gender) => ({ externalId: id, kind: 'gift', uid: 'u-' + author, author, gift: name, count, value, gender });
  ingestAudience(s, [gift('g1', '小王', '小心心', 1, 1, 'm'), gift('g2', '晴天', '鲜花', 1, 10, 'f'), gift('g3', '老李', '墨镜', 1, 99, 'm'), gift('g4', '路人', '跑车', 1, 1200, 'x')], T);
  assert.equal(s.gifts.length, 4);
  // 面板一次最多拿三份，新的在前。
  assert.deepEqual(view(s, T + 500).thanks.map(g => [g.author, g.gender, g.tier]), [['路人', '', 7], ['老李', 'm', 5], ['晴天', 'f', 3]]);
  // 连击：小礼物连着送，个数涨上去，档也跟着涨。
  ingestAudience(s, [gift('g5', '小王', '小心心', 12, 1, 'm')], T + 3000);
  assert.deepEqual(view(s, T + 3500).thanks.find(g => g.author === '小王'), { id: s.gifts[0].id, author: '小王', gift: '小心心', count: 12, gender: 'm', tier: 3 });
});

test('各平台热度曲线：最近十分钟每十秒一个点，每个点是那一刻之前一分钟里的发言加礼物数；分平台；太早的不算', () => {
  const s = freshState(), T = 1_800_000_000_000;
  s.audience.push({ ref: 'a1', uid: 'u1', author: '甲', text: '在', at: T - 30000 }, { ref: 'a2', uid: 'u2', author: '乙', text: '在', at: T - 5000, platform: 'bilibili' }, { ref: 'a0', uid: 'u3', author: '丙', text: '早', at: T - 11 * 60000 });
  s.gifts.push({ id: 'g1', author: '丁', gift: '小心心', count: 1, value: 1, at: T - 90000, platform: 'bilibili' });
  const h = heatSeries(s, T);
  assert.deepEqual([h.step, h.series.douyin.length, Object.keys(h.series)], [HEAT.step, 61, ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok']]);
  assert.deepEqual([h.series.douyin.at(-1), h.series.douyin.at(-4), h.series.douyin.at(-5)], [1, 1, 0]);     // 30 秒前说的：从那一刻起一分钟内都算
  assert.deepEqual([h.series.bilibili.at(-1), h.series.bilibili.at(-2)], [1, 0]);                            // 5 秒前说的：只有“现在”这一点算上
  assert.deepEqual([h.series.bilibili.at(-5), h.series.bilibili.at(-10), h.series.bilibili.at(-11)], [1, 1, 0]);   // 90 秒前的礼物：算到 30 秒前为止，更早的点上还没有它
  assert.equal(h.series.xiaohongshu.reduce((a, b) => a + b, 0) + h.series.weixin.reduce((a, b) => a + b, 0), 0);
  assert.equal(Math.max(...h.series.douyin.slice(0, 50)), 0);                                                // 11 分钟前那条不算
});

test('送礼的人只算最近一场：断了一个小时以上没动静就是新的一场，上一场送过礼的人不再列', () => {
  const st = freshState(), t0 = Date.parse('2026-11-29T20:00:00-08:00'), t1 = t0 + 3 * 3600e3;
  st.audience = [{ ref: 'a1', platform: 'douyin', author: '老王', text: '昨天的话', at: t0 + 60e3 }, { ref: 'a2', platform: 'douyin', author: '小李', text: '今天来了', at: t1 + 30e3 }, { ref: 'a3', platform: 'douyin', author: '老王', text: '今天也在', at: t1 + 90e3 }];
  st.gifts = [{ id: 'g1', platform: 'douyin', author: '老王', gift: '小心心', count: 5, value: 1, at: t0 + 120e3 }, { id: 'g2', platform: 'bilibili', author: '小李', gift: '辣条', count: 2, value: 1, at: t1 + 60e3 }];
  const f = feed(st, t1 + 120e3);
  assert.deepEqual(f.givers.map(g => [g.platform, g.author]), [['bilibili', '小李']], '上一场送礼的老王不列');
  assert.equal(f.records.find(r => r.id === 'a3').giver, undefined, '老王这一场没送礼，名字不标送礼');
  assert.equal(showStart([t0, t0 + SHOW_GAP - 1, t0 + 2 * SHOW_GAP]), t0 + 2 * SHOW_GAP, '断开超过一小时才算新的一场');
  assert.equal(showStart([t0, t0 + SHOW_GAP]), t0, '正好一小时不算断');
});

// 不自动生成话题：room.mjs 里没有出话题的那一套，旧存档里旧版自动接话说过的话也不给页面
test('不自动生成话题；旧存档里旧版自动接话说过的话不给页面', () => {
  for (const name of ['nextTrigger', 'buildPacket', 'parseReply', 'applyReply', 'hasBasis', 'personaPrompt', 'memoryRequest', 'basisReminder', 'PACES', 'digest']) assert.equal(cupcat[name], undefined, name);
  const s = freshState();
  s.turns.push({ id: 'old', role: 'cupcat', text: '以前的自动接话说的', at: T });
  ingestHost(s, '我自己说的', 'mic', T + 30000);
  const v = view(s, T + 30001);
  assert.deepEqual(v.turns.map(t => [t.role, t.text]), [['host', '我自己说的']]);
  assert.deepEqual(Object.keys(v.cupcat).sort(), ['running', 'status']);
});
