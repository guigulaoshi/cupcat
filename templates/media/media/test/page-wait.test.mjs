// 读平台后台时等网页（app/page-wait.mjs）：等到停在不是登录页的地方再读；读到一半整页跳走了不干等
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Moved, stay, steady } from '../app/page-wait.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 假网页：地址、在不在加载、关没关，都能改
const page = (url, loading = false) => Object.assign(new EventEmitter(), { url, loading, gone: false, getURL() { return this.url; }, isLoading() { return this.loading; }, isDestroyed() { return this.gone; } });

test('打开先跳登录页、过一会儿自己登录跳回来：等它回到后台再读；一直在登录页就等到头', async () => {
  const wc = page('https://creator.xiaohongshu.com/login?redirectReason=401&source=x', true);
  setTimeout(() => { wc.loading = false; }, 30);
  setTimeout(() => { wc.url = 'https://creator.xiaohongshu.com/new/home'; wc.loading = true; }, 80);
  setTimeout(() => { wc.loading = false; }, 120);
  const t0 = Date.now();
  assert.equal(await steady(wc, 2000, 10), true, '回到后台首页算停好了');
  assert.ok(Date.now() - t0 >= 110, '登录页上、还在加载时都不算停好');
  const stuck = page('https://passport.example.com/signin');
  assert.equal(await steady(stuck, 100, 10), false, '一直在登录页：等到头回 false');
  // 不在登录页、但一直在加载（页面挂着请求）：等到 loadMs 就算停好，不干等
  const busy = page('https://creator.xiaohongshu.com/new/home', true), t1 = Date.now();
  assert.equal(await steady(busy, 2000, 10, 60), true);
  assert.ok(Date.now() - t1 < 500, '一直在加载只等 loadMs');
  const closed = page('https://creator.xiaohongshu.com/new/home', true); closed.gone = true;
  assert.equal(await steady(closed, 1000, 10), false, '网页关了不等');
});

test('读到一半整页跳走了：不等原来那页的脚本（它不会再回话），当出错；同一页里改地址、子框架跳转不算', async () => {
  const wc = page('https://creator.xiaohongshu.com/new/home');
  const never = new Promise(() => {});
  setTimeout(() => wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true }), 10);
  setTimeout(() => wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false }), 20);
  setTimeout(() => wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }), 40);
  await assert.rejects(stay(wc, never), e => e instanceof Moved);
  assert.equal(wc.listenerCount('did-start-navigation'), 0, '跑完不留监听');
  // 旧版 Electron 的参数：(事件, 地址, 同一页, 主框架)
  const old = page('https://example.com/');
  setTimeout(() => old.emit('did-start-navigation', {}, 'https://example.com/x', false, true), 10);
  await assert.rejects(stay(old, never), e => e instanceof Moved);
  // 没跳走：照常拿到脚本的结果
  const calm = page('https://example.com/');
  setTimeout(() => calm.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true }), 5);
  assert.deepEqual(await stay(calm, sleep(20).then(() => ({ fans: 3 }))), { fans: 3 });
  assert.equal(calm.listenerCount('did-start-navigation'), 0);
});
