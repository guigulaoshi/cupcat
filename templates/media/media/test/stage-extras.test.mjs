// 直播画面上两样可选的东西：倒计时闹钟和弹幕。测的是主播要的结果：开了才有、到点会响、按停就没、弹幕每条只飞一次、不该上画面的不飞。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createApp } from '../server.mjs';
import { flyable } from '../live/room.mjs';
import { lanCert, lanFetch, LAN_PHONE_KEY } from './lan.mjs';
import { until } from './until.mjs';

async function boot() {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-extras-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert() });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`, tablet = `https://127.0.0.1:${app.site.address().port}`, headers = { 'Content-Type': 'application/json', 'X-Cupcat': '1' };
  const post = (body, at = base) => lanFetch(`${at}/api/control`, { method: 'POST', headers, body: JSON.stringify(body) });
  const source = body => fetch(`${base}/api/source`, { method: 'POST', headers, body: JSON.stringify({ reader: 'dom', visible: false, ...body }) }).then(r => r.json());
  // 像直播画面那一页一样连着服务，把收到的弹幕记下来
  const flown = [], ctl = new AbortController();
  let marks = 0;
  const res = await fetch(`${base}/api/events?page=front`, { signal: ctl.signal });
  const reading = (async () => {
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk).toString();
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (block.startsWith('event: danmaku\n')) flown.push(...JSON.parse(block.slice(block.indexOf('data: ') + 6)).items);
          if (block.startsWith('event: ink\n')) marks++;
        }
      }
    } catch { /* 测试结束时断开 */ }
  })();
  // 弹幕是收到发言时当场推的；之后再擦一下画笔（也是当场推、走同一条连接），擦的那条到了，前面该到的弹幕都到了
  const settle = async () => { const n = marks; await post({ action: 'ink', op: 'clear' }); await until(() => marks > n, '画面那一页收到擦画笔的记号'); };
  return { app, base, tablet, post, source, flown, settle, done: async () => { ctl.abort(); await reading; await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('倒计时：开始以后画面拿到到点的时刻；按停就撤掉、记着上次填的分钟数；乱填的不收；平板不能动', async () => {
  const t = await boot();
  try {
    assert.equal(t.app.snapshot().settings.timer, undefined, '没开过：画面上没有闹钟');
    const before = Date.now();
    assert.equal((await t.post({ action: 'timer', op: 'start', minutes: 60 })).status, 200);
    const timer = t.app.snapshot().settings.timer;
    assert.equal(timer.on, true);
    assert.ok(timer.endsAt >= before + 3600000 && timer.endsAt <= Date.now() + 3600000, '一小时以后到点');
    for (const minutes of [0, -5, 'abc', 100000]) assert.equal((await t.post({ action: 'timer', op: 'start', minutes })).status, 400, `${minutes} 分钟不收`);
    assert.equal(t.app.snapshot().settings.timer.endsAt, timer.endsAt, '乱填没有打断正在数的那一个');
    assert.equal((await t.post({ action: 'timer', op: 'stop' }, t.tablet)).status, 403, '平板只能看');
    assert.equal((await t.post({ action: 'timer', op: 'stop' })).status, 200);
    assert.deepEqual(t.app.snapshot().settings.timer, { on: false, minutes: 60 }, '按停：撤掉，下次默认还是 60 分钟');
  } finally { await t.done(); }
});

test('弹幕：关着时一条都不飞；开了以后每条新发言飞一次，带平台、不带用户名；重复报来的不再飞；带联系方式和引流的不飞但信息流里还在', async () => {
  const t = await boot();
  try {
    await t.source({ room: { id: '900', title: '甲' }, online: 10, messages: [] });
    await t.source({ room: { id: '900' }, online: 10, messages: [{ externalId: '1', uid: 'u1', author: '阿树', text: '关着的时候说的', kind: 'chat' }] });
    await t.settle();
    assert.deepEqual(t.flown, [], '没开弹幕');
    assert.equal((await t.post({ action: 'danmaku', on: true })).status, 200);
    assert.equal(t.app.snapshot().settings.danmaku.on, true);
    await t.source({ room: { id: '900' }, online: 10, messages: [
      { externalId: '2', uid: 'u1', author: '阿树', text: '主播晚上好', kind: 'chat' },
      { externalId: '3', uid: 'u2', author: '卖货的', text: '加我微信 abc12345 领资料', kind: 'chat' },
      { externalId: '4', uid: 'u3', author: '送礼的', gift: '小心心', count: 1, value: 1, kind: 'gift' }] });
    await t.source({ platform: 'bilibili', room: { id: '77', title: '乙' }, online: 5, messages: [{ externalId: 'b1', uid: '7', author: '夜猫子', text: '前排', kind: 'chat' }] });
    // 直播间页面把同一条又报了一遍
    await t.source({ room: { id: '900' }, online: 10, messages: [{ externalId: '2', uid: 'u1', author: '阿树', text: '主播晚上好', kind: 'chat' }] });
    await t.settle();
    assert.deepEqual(t.flown.map(x => [x.platform, x.text]), [['douyin', '主播晚上好'], ['bilibili', '前排']]);
    assert.ok(t.flown.every(x => !('author' in x)), '弹幕不带用户名');
    const feed = await (await fetch(`${t.base}/api/feed`)).json();
    assert.ok(feed.records.some(r => r.text === '加我微信 abc12345 领资料'), '没飞的那条在信息流里照样看得到');
    assert.equal((await t.post({ action: 'danmaku', on: false })).status, 200);
    await t.source({ room: { id: '900' }, online: 10, messages: [{ externalId: '5', uid: 'u1', author: '阿树', text: '关了以后说的', kind: 'chat' }] });
    await t.settle();
    assert.equal(t.flown.length, 2, '关了就不再飞');
    assert.equal((await t.post({ action: 'danmaku', on: 'yes' })).status, 400);
  } finally { await t.done(); }
});

test('哪些话能当弹幕飞：平常聊天能飞；电话和号码、网址、联系方式、引流的话、别的平台名字不飞', () => {
  for (const ok of ['主播晚上好', '哈哈哈哈', '2025 年买的', 'AI 会不会取代程序员？', '讲得真好 666']) assert.equal(flyable(ok), true, ok);
  for (const no of ['', '   ', '加我微信细聊', 'V X：abc', '13800138000', 'q q 群 1 2 3 4 5 6 7', '看 www.example.com', 'http://t.cn/x', '我从抖音过来的', '去B站看完整版', '私信我领取', '看我主页']) assert.equal(flyable(no), false, no);
});

test('直播画面上的闹钟：不到一小时写分秒、过了一小时带小时，到点以后停在 00:00', async () => {
  const src = await readFile(new URL('../web/stage-extras.js', import.meta.url), 'utf8');
  const self = {}; vm.runInNewContext(src, { self, document: {}, setInterval, clearInterval, performance });
  const text = self.cupcatTimer.leftText;
  assert.equal(text(3600000), '1:00:00');
  assert.equal(text(3599000), '59:59');
  assert.equal(text(61500), '01:02', '不满一秒的算一整秒：屏上不会提前跳到 0');
  assert.equal(text(0), '00:00');
  assert.equal(text(-5000), '00:00');
});
