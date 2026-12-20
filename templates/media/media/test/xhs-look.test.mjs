import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../extension/xhs-look.js', import.meta.url), 'utf8');

// 假的搜人页面：给它地址、页面数据，跑脚本；tick 往前拨时间并让定时器走一轮，回脚本交给应用的话
function page({ href, state }) {
  // 脚本在另一个运行环境里跑，交出来的对象转成普通对象再比
  const said = [], timers = [];
  let now = 0;
  const url = new URL(href);
  const window = { __INITIAL_STATE__: state, webkit: { messageHandlers: { xhsroom: { postMessage: m => said.push(JSON.parse(JSON.stringify(m))) } } } };
  const ctx = vm.createContext({ window, location: { host: url.host, pathname: url.pathname, search: url.search }, URLSearchParams, encodeURIComponent, Date: { now: () => now },
    setInterval: fn => timers.push(fn), clearInterval: id => { timers[id - 1] = null; } });
  vm.runInContext(source, ctx);
  return { said, window, tick(ms) { now += ms; for (const fn of [...timers]) fn?.(); }, running: () => timers.some(Boolean) };
}
const card = (redId, live) => ({ search: { oneboxInfo: { __v_isRef: true, value: { userOneBox: { redId, liveInfo: live } } } } });
const SEARCH = 'https://www.xiaohongshu.com/search_result/?keyword=demo_user&type=user';

test('小红书找直播间：搜到的是自己、在播，就交回这一场的直播间地址（带进直播间的口令），交一次就停', () => {
  const p = page({ href: SEARCH, state: card('demo_user', { roomId: '570570', status: 2, roomIdToken: { xsecToken: 'AB/c=' } }) });
  p.tick(1500);
  assert.deepEqual(p.said, [{ url: 'https://www.xiaohongshu.com/livestream/570570?xsec_token=AB%2Fc%3D&xsec_source=pc_search' }]);
  p.tick(1500); assert.equal(p.said.length, 1); assert.equal(p.running(), false);
  const bare = page({ href: SEARCH, state: card('demo_user', { roomId: '9', status: '2' }) }); bare.tick(1500);
  assert.deepEqual(bare.said, [{ url: 'https://www.xiaohongshu.com/livestream/9' }], '没有口令就只给地址');
});

test('小红书找直播间：页面数据晚到也认；别人的卡、没在播的不认，20 秒后交一个空的', () => {
  const late = page({ href: SEARCH, state: {} });
  late.tick(1500); assert.deepEqual(late.said, []);
  late.window.__INITIAL_STATE__ = card('demo_user', { roomId: '7', status: 2, xsecToken: 't' });
  late.tick(1500); assert.deepEqual(late.said, [{ url: 'https://www.xiaohongshu.com/livestream/7?xsec_token=t&xsec_source=pc_search' }]);
  for (const state of [card('someone-else', { roomId: '7', status: 2 }), card('demo_user', { roomId: '7', status: 0 }), card('demo_user', null), {}]) {
    const p = page({ href: SEARCH, state });
    for (let i = 0; i < 13; i++) p.tick(1500);
    assert.deepEqual(p.said, [], '20 秒以内接着等');
    p.tick(1500); assert.deepEqual(p.said, [{ url: '' }]); assert.equal(p.running(), false);
  }
});

test('小红书找直播间：不是搜人那一页、不是小红书的网站，什么都不做', () => {
  for (const href of ['https://www.xiaohongshu.com/explore', 'https://www.rednote.com/search_result/?keyword=demo_user&type=user', 'https://evil.example/search_result/?keyword=demo_user']) {
    const p = page({ href, state: card('demo_user', { roomId: '7', status: 2 }) });
    p.tick(30000); assert.deepEqual(p.said, [], href); assert.equal(p.running(), false);
  }
});
