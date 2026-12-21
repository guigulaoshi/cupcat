// 读平台后台时等网页（app/page-wait.mjs）：等到停在不是登录页的地方再读；读到一半整页跳走了不干等
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Moved, stay, steady } from '../app/page-wait.mjs';

// 假网页：地址、在不在加载、关没关，都能改
const page = (url, loading = false) => Object.assign(new EventEmitter(), { url, loading, gone: false, getURL() { return this.url; }, isLoading() { return this.loading; }, isDestroyed() { return this.gone; } });
// 假钟：steady 等一步，钟就往前拨一步，拨过哪个时刻就做那个时刻该发生的事（不真等）
const fakeClock = (plan = []) => { let t = 0; return { now: () => t, sleep: async ms => { t += ms; for (const step of plan) if (!step.done && step[0] <= t) { step.done = true; step[1](); } } }; };

test('打开先跳登录页、过一会儿自己登录跳回来：等它回到后台再读；一直在登录页就等到头', async () => {
  const wc = page('https://creator.xiaohongshu.com/login?redirectReason=401&source=x', true);
  const clock = fakeClock([[30, () => { wc.loading = false; }], [80, () => { wc.url = 'https://creator.xiaohongshu.com/new/home'; wc.loading = true; }], [120, () => { wc.loading = false; }]]);
  assert.equal(await steady(wc, 2000, 10, 10e3, clock), true, '回到后台首页算停好了');
  assert.ok(clock.now() >= 120, '登录页上、还在加载时都不算停好');
  const stuck = page('https://passport.example.com/signin'), still = fakeClock();
  assert.equal(await steady(stuck, 100, 10, 10e3, still), false, '一直在登录页：等到头回 false');
  assert.equal(still.now(), 100, '等满 100 才算到头');
  // 不在登录页、但一直在加载（页面挂着请求）：等到 loadMs 就算停好，不干等
  const busy = page('https://creator.xiaohongshu.com/new/home', true), slow = fakeClock();
  assert.equal(await steady(busy, 2000, 10, 60, slow), true);
  assert.equal(slow.now(), 60, '一直在加载只等 loadMs');
  const closed = page('https://creator.xiaohongshu.com/new/home', true); closed.gone = true;
  assert.equal(await steady(closed, 1000, 10, 10e3, fakeClock()), false, '网页关了不等');
});

test('读到一半整页跳走了：不等原来那页的脚本（它不会再回话），当出错；同一页里改地址、子框架跳转不算', async () => {
  // stay 一开始就挂上监听：网页发的跳转事件直接按顺序发，不排时间
  const wc = page('https://creator.xiaohongshu.com/new/home');
  const never = new Promise(() => {});
  const moving = stay(wc, never);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await assert.rejects(moving, e => e instanceof Moved);
  assert.equal(wc.listenerCount('did-start-navigation'), 0, '跑完不留监听');
  // 旧版 Electron 的参数：(事件, 地址, 同一页, 主框架)
  const old = page('https://example.com/'), oldMoving = stay(old, never);
  old.emit('did-start-navigation', {}, 'https://example.com/x', false, true);
  await assert.rejects(oldMoving, e => e instanceof Moved);
  // 没跳走：照常拿到脚本的结果（脚本什么时候回话由测试放行）
  const calm = page('https://example.com/');
  let answer; const work = new Promise(r => { answer = r; });
  const staying = stay(calm, work);
  calm.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  answer({ fans: 3 });
  assert.deepEqual(await staying, { fans: 3 });
  assert.equal(calm.listenerCount('did-start-navigation'), 0);
});
