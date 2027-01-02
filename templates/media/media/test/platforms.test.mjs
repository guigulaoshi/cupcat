// 设置里的「平台」（platforms.mjs）：直播、发布分开开关，存在主播资料里，只认得认识的、能做这件事的
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatforms, readOn, DEFAULT_ON } from '../common/platforms.mjs';
import { memorySetting } from '../common/settings.mjs';

test('平台：直播、发布分开；没写是默认；旧的数组两样都开；不能发布的不进发布', async () => {
  const store = memorySetting({ plate: '名牌' });
  const p = createPlatforms({ store });
  assert.deepEqual(await p.state().then(s => [s.live, s.publish]), [DEFAULT_ON, DEFAULT_ON]);
  let sent;
  const send = (code, v) => { sent = [code, v]; };
  const req = { method: 'POST' }, url = new URL('http://x/api/platforms');
  await p.handle({ req, url, send, body: async () => ({ live: ['youtube', 'douyin', 'myspace'] }) });
  assert.deepEqual(sent[1].live, ['douyin', 'youtube'], '按认得的顺序，不认识的丢掉');
  assert.deepEqual(sent[1].publish, DEFAULT_ON, '只改直播，发布不动');
  await p.handle({ req, url, send, body: async () => ({ publish: ['tiktok', 'weixin', 'myspace'] }) });
  assert.deepEqual(sent[1].publish, ['weixin', 'tiktok'], '发布也按认得的顺序，不认识的丢掉；TikTok 也能发布');
  const saved = store.value;
  assert.equal(saved.plate, '名牌');
  assert.deepEqual([saved.platforms.live, saved.platforms.publish], [['douyin', 'youtube'], ['weixin', 'tiktok']]);
  const old = readOn(['bilibili', 'youtube']);
  assert.deepEqual([old.live, old.publish], [['bilibili', 'youtube'], ['bilibili', 'youtube']], '旧的数组：两样都开');
  let script = '';
  await p.handle({ req: { method: 'GET' }, url: new URL('http://x/platforms.js'), send, raw: (c, t, text) => { script = text; } });
  assert.match(script, /"live":\["douyin","youtube"\],"publish":\["weixin","tiktok"\]/);
});

test('平台：授权过官方接口的平台放进 api 列表（没授权、问出错的不放）', async () => {
  const store = memorySetting({});
  const apis = { youtube: { status: async () => ({ authorized: true }) }, tiktok: { status: async () => ({ authorized: false }) }, bilibili: { status: async () => { throw new Error('坏了'); } } };
  const p = createPlatforms({ store, apis });
  assert.deepEqual((await p.state()).api, ['youtube']);
  assert.deepEqual((await createPlatforms({ store }).state()).api, []);
});

test('平台：每个平台直播走虚拟摄像头还是推流码，各存各的；抖音、视频号默认虚拟摄像头，别的默认推流码', async () => {
  const store = memorySetting({});
  const p = createPlatforms({ store });
  const first = (await p.state()).liveMode;
  assert.equal(first.douyin, 'cam'); assert.equal(first.weixin, 'cam'); assert.equal(first.bilibili, 'key'); assert.equal(first.youtube, 'key');
  let sent;
  const send = (code, v) => { sent = [code, v]; };
  await p.handle({ req: { method: 'POST' }, url: new URL('http://x/api/platforms'), send, body: async () => ({ live: ['douyin', 'bilibili'], liveMode: { douyin: 'key', bilibili: 'cam', myspace: 'cam', youtube: 'laser' } }) });
  assert.equal(sent[0], 200);
  assert.deepEqual(sent[1].live, ['douyin', 'bilibili']);
  assert.equal(sent[1].liveMode.douyin, 'key'); assert.equal(sent[1].liveMode.bilibili, 'cam');
  assert.equal(sent[1].liveMode.youtube, 'key', '不认识的方式不收');
  assert.equal('myspace' in sent[1].liveMode, false, '不认识的平台不收');
  assert.equal((await createPlatforms({ store }).state()).liveMode.douyin, 'key', '存下来了');
});

test('平台：各平台的账号、主页、直播间一项一项改，存在主播资料里；只记账号的平台也列出来；地址不是 https 的不收，给空的清掉', async () => {
  const store = memorySetting({ plate: '名牌', rooms: { douyin: 'https://live.douyin.com/1' } });
  const p = createPlatforms({ store });
  const first = await p.state();
  assert.ok(first.all.some(x => x.id === 'weibo' && !x.live && !x.publish), '微博这种只记账号的也在列表里');
  assert.equal(first.known.some(x => x.id === 'weibo'), false, '直播、读数的平台列表不变');
  assert.deepEqual(first.rooms, { douyin: 'https://live.douyin.com/1' });
  let sent;
  const send = (code, v) => { sent = [code, v]; };
  const post = body => p.handle({ req: { method: 'POST' }, url: new URL('http://x/api/platforms'), send, body: async () => body });
  await post({ accounts: { bilibili: { name: '某人', uid: '123', home: 'https://space.bilibili.com/123' }, weibo: { handle: ' 某人 ' } } });
  assert.equal(sent[0], 200);
  assert.deepEqual(sent[1].accounts, { bilibili: { name: '某人', uid: '123', home: 'https://space.bilibili.com/123' }, weibo: { handle: '某人' } });
  await post({ accounts: { bilibili: { uid: '' } }, rooms: { bilibili: 'https://live.bilibili.com/9', douyin: '' } });
  assert.deepEqual(sent[1].accounts.bilibili, { name: '某人', home: 'https://space.bilibili.com/123' }, '给空的清掉这一项，别的不动');
  assert.deepEqual(sent[1].rooms, { bilibili: 'https://live.bilibili.com/9' }, '直播间清掉的回到平台默认');
  for (const bad of [{ accounts: { bilibili: { home: 'javascript:alert(1)' } } }, { accounts: { myspace: { handle: 'x' } } }, { accounts: { bilibili: { password: 'x' } } }, { rooms: { weibo: 'https://weibo.com/l' } }, { rooms: { douyin: 'http://live.douyin.com/1' } }]) {
    await post(bad);
    assert.equal(sent[0], 400, JSON.stringify(bad));
  }
  assert.equal(store.value.plate, '名牌', '资料别的不动');
  assert.deepEqual(store.value.accounts.weibo, { handle: '某人' });
});

test('平台：两次改一前一后到（填完一格马上点开关），存得慢也不互相盖掉', async () => {
  const inner = memorySetting({});
  // 存得慢：写到一半等测试放行。两次都已经开始改了再放，第二次就是在第一次还没存完时到的
  let open; const gate = new Promise(r => { open = r; });
  const store = { read: inner.read, write: async v => { await gate; await inner.write(v); } };
  const p = createPlatforms({ store });
  const post = body => p.handle({ req: { method: 'POST' }, url: new URL('http://x/api/platforms'), send: () => {}, body: async () => body });
  const both = Promise.all([post({ accounts: { weibo: { handle: 'a' } } }), post({ publish: ['douyin'] })]);
  await new Promise(r => setImmediate(r));
  open();
  await both;
  assert.deepEqual(inner.value.accounts, { weibo: { handle: 'a' } }, '先改的账号还在');
  assert.deepEqual(inner.value.platforms.publish, ['douyin'], '后改的开关也在');
});

test('平台图标：标了 logo 的都有图，有图的都标了 logo（没图的页面不去要，免得 404）', async () => {
  const { readdirSync } = await import('node:fs');
  const { ALL } = await import('../common/platforms.mjs');
  const files = new Set(readdirSync(new URL('../assets/logos/', import.meta.url)).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)));
  for (const p of ALL) assert.equal(Boolean(p.logo), files.has(p.id), `${p.id} 的 logo 标记和 assets/logos 对不上`);
});

test('没排过的视频默认发到设置里开着「发布」的平台：改了开关跟着变；排过的不动', async () => {
  const { cleanPlan, setPlanDefault } = await import('../../../vibecut/engine/serve.mjs');
  let saved = { platforms: { live: [], publish: ['douyin', 'weixin'] } };
  const platforms = createPlatforms({ store: { read: async () => saved, write: async v => { saved = v; } }, changed: s => setPlanDefault(s.publish) });
  try {
    setPlanDefault((await platforms.state()).publish);
    assert.deepEqual(cleanPlan(null).platforms, ['douyin', 'wechat']);
    await platforms.handle({ req: { method: 'POST' }, url: new URL('http://x/api/platforms'), send: () => {}, body: async () => ({ publish: ['douyin', 'youtube'] }) });
    assert.deepEqual(cleanPlan({ at: '' }).platforms, ['douyin', 'youtube']);
    assert.deepEqual(cleanPlan({ platforms: ['tiktok'] }).platforms, ['tiktok']);
  } finally { setPlanDefault(null); }
  assert.ok(cleanPlan(null).platforms.includes('tiktok'));
});
