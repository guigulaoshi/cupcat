// Instagram 官方接口读数（instagram-api.mjs）：作品换算、贴钥匙、续期、读一遍的结果、哪样没读到怎么说、钥匙不外漏
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInstagramApi, readInsights, toPost } from '../common/instagram-api.mjs';

const DAY = 864e5, NOW = Date.parse('2026-12-27T00:00:00Z');
const KEY = `IGAA${'k'.repeat(40)}`, NEXT = `IGAA${'n'.repeat(40)}`;
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const refuse = (code, message) => reply({ error: { code, message } }, 400);
const media = { id: '11', caption: '\n 第一行 \n第二行 #tag', media_type: 'VIDEO', media_url: 'https://v.cdninstagram.com/a.mp4', thumbnail_url: 'https://s.cdninstagram.com/a.jpg', timestamp: '2026-12-20T10:00:00+0000', like_count: 3, comments_count: 1 };

// 假的 Instagram：routes 是 { 路径结尾: 回什么 }；每次问的地址、钥匙记在 calls
async function setup(routes = {}, saved = null) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ig-')), file = path.join(dir, 'instagram-token.json'), calls = [];
  if (saved) await writeFile(file, JSON.stringify(saved));
  const all = {
    '/me': () => reply({ username: 'cat', followers_count: 42 }),
    '/me/insights': () => reply({ data: [{ name: 'views', total_value: { value: 900 } }, { name: 'reach', total_value: { value: 300 } }, { name: 'profile_views', total_value: { value: 0 } }] }),
    '/me/media': () => reply({ data: [media] }),
    '/11/insights': () => reply({ data: [{ name: 'views', values: [{ value: 70 }] }, { name: 'shares', values: [{ value: 2 }] }, { name: 'saved', values: [{ value: 5 }] }] }),
    '/refresh_access_token': () => reply({ access_token: NEXT, expires_in: 5184000 }),
    ...routes,
  };
  const ig = createInstagramApi({ dir, now: () => NOW, fetch: async (url, opts) => {
    const u = new URL(url), route = u.pathname.replace(/^\/v[\d.]+/, '');
    assert.equal(u.origin, 'https://graph.instagram.com');
    assert.ok(!url.includes('IGAA'), '钥匙不进网址');
    calls.push({ route, query: u.searchParams, token: opts.headers.Authorization.replace('Bearer ', '') });
    if (!all[route]) throw new Error(`没想到的请求 ${route}`);
    return all[route](u);
  } });
  return { ig, calls, file, read: async () => JSON.parse(await readFile(file, 'utf8')) };
}
const fresh = { access_token: KEY, username: 'cat', at: NOW - DAY, renewed_at: NOW - DAY, error: '' };

test('Instagram：一条作品换成发布记录的样子；没有的数不当成 0', () => {
  assert.deepEqual(toPost(media, { views: 70, shares: 2, saved: 5 }), { id: 'instagram:11', dur: 0, title: '第一行', alt: '第一行 \n第二行 #tag', cover: 'https://s.cdninstagram.com/a.jpg', at: Date.parse('2026-12-20T10:00:00Z'), scheduled: false, play: 70, like: 3, comment: 1, share: 2, collect: 5 });
  assert.equal(toPost(media).play, undefined, '没问到播放就空着，不拿 0 盖掉库里的数');
  assert.equal(toPost({ ...media, thumbnail_url: undefined }).cover, '', '视频文件不能当封面');
  assert.equal(toPost({ ...media, media_type: 'IMAGE', media_url: 'https://s.cdninstagram.com/b.jpg', thumbnail_url: undefined }).cover, 'https://s.cdninstagram.com/b.jpg');
  assert.equal(toPost({ ...media, caption: undefined }).title, '');
  assert.equal(toPost({ ...media, timestamp: '' }), null);
  assert.deepEqual(readInsights({ data: [{ name: 'a', values: [{ value: 0 }] }, { name: 'b', values: [] }] }), { a: 0 });
});

test('Instagram：读一遍，样子和 YouTube 接口的一样', async () => {
  const { ig, calls } = await setup({}, fresh);
  const got = await ig.collect();
  assert.deepEqual([got.fans, got.period, got.via], [42, '近28天', 'api']);
  assert.deepEqual(got.stats.map(s => [s.label, s.value]), [['播放量', '900'], ['触达', '300'], ['主页访问', '0']]);
  assert.deepEqual(got.videos.map(v => [v.id, v.play, v.share, v.collect]), [['instagram:11', 70, 2, 5]]);
  const q = calls.find(c => c.route === '/me/insights').query;
  assert.equal(q.get('until') - q.get('since'), 28 * 86400);
  assert.ok(!calls.some(c => c.route === '/refresh_access_token'), '刚换过的钥匙不续');
});

test('Instagram：作品翻页读完；播放只问最近 100 条', async () => {
  const page = (from, n) => Array.from({ length: n }, (_, i) => ({ ...media, id: String(1000 + from + i) }));
  let asked = 0;
  const each = Object.fromEntries(page(0, 120).map(m => [`/${m.id}/insights`, () => { asked++; return reply({ data: [{ name: 'views', values: [{ value: 1 }] }] }); }]));
  const { ig, calls } = await setup({ ...each, '/me/media': u => {
    const at = Number(u.searchParams.get('after') || 0);
    return reply({ data: page(at, Math.min(50, 120 - at)), paging: { cursors: { after: String(at + 50) }, ...(at + 50 < 120 ? { next: 'https://elsewhere.example/?access_token=x' } : {}) } });
  } }, fresh);
  const got = await ig.collect();
  assert.equal(got.videos.length, 120);
  assert.equal(calls.filter(c => c.route === '/me/media').length, 3);
  assert.equal(asked, 100);
  assert.deepEqual([got.videos[99].play, got.videos[100].play, got.videos[100].like], [1, undefined, 3]);
});

test('Instagram：一条问不到不影响别的；全都问不到说出来；近 28 天没读到不挡粉丝和作品', async () => {
  const one = await setup({ '/me/media': () => reply({ data: [media, { ...media, id: '12' }] }), '/12/insights': () => refuse(100, '转成专业号以前发的') }, fresh);
  const a = await one.ig.collect();
  assert.deepEqual([a.videosError, a.videos.map(v => v.play)], [undefined, [70, undefined]]);
  const none = await setup({ '/11/insights': () => refuse(10, 'no permission'), '/me/insights': () => refuse(10, 'no permission') }, fresh);
  const b = await none.ig.collect();
  assert.match(b.videosError, /播放、分享、收藏没读到.*no permission/);
  assert.deepEqual([b.fans, b.videos.length, b.stats.length], [42, 1, 0]);
  const list = await setup({ '/me/media': () => refuse(2, 'busy') }, fresh);
  const c = await list.ig.collect();
  assert.deepEqual([c.fans, c.videos, /busy/.test(c.videosError)], [42, undefined, true]);
});

test('Instagram：批量拉 insights 时遇到 190 授权失效立刻中止后续批次，不被普通错覆盖', async () => {
  const posts = Array.from({ length: 10 }, (_, i) => ({ ...media, id: String(200 + i) }));
  let asked = 0, release;
  const gate = new Promise(r => { release = r; });
  const routes = {
    '/me/media': () => reply({ data: posts }),
    ...Object.fromEntries(posts.map((m, idx) => [`/${m.id}/insights`, async () => {
      asked++;
      if (idx === 1) { release(); return refuse(190, `token revoked ${KEY}`); }
      if (idx === 4) { await gate; await Promise.resolve(); return refuse(100, 'ordinary error'); }
      return reply({ data: [{ name: 'views', values: [{ value: 1 }] }] });
    }])),
  };
  const { ig } = await setup(routes, fresh);
  await assert.rejects(ig.collect(), e => e.dead === true && /授权失效了/.test(e.message) && !e.message.includes(KEY));
  assert.equal(asked, 5, '第 1 批出现 190 后立即中止，不发第 2 批请求');
});

test('Instagram：钥匙满 7 天就续；续不上照旧用原来的', async () => {
  const old = { ...fresh, renewed_at: NOW - 8 * DAY };
  const ok = await setup({}, old);
  await ok.ig.collect();
  const saved = await ok.read();
  assert.deepEqual([saved.access_token, saved.renewed_at, saved.expires_at, saved.username], [NEXT, NOW, NOW + 60 * DAY, 'cat']);
  assert.equal(ok.calls.find(c => c.route === '/me').token, NEXT, '续完用新的读');
  const bad = await setup({ '/refresh_access_token': () => refuse(2, 'busy') }, old);
  assert.equal((await bad.ig.collect()).fans, 42);
  assert.equal((await bad.read()).access_token, KEY);
});

test('Instagram：钥匙失效报「授权失效了」并记下；读好了清掉；错误里不带钥匙', async () => {
  let dead = true;
  const { ig, read } = await setup({ '/me': () => (dead ? refuse(190, `bad token ${KEY}`) : reply({ followers_count: 1 })) }, fresh);
  await assert.rejects(ig.collect(), e => /^Instagram 授权失效了：/.test(e.message) && !e.message.includes(KEY));
  assert.match((await ig.status()).error, /授权失效了/);
  dead = false;
  await ig.collect();
  assert.equal((await read()).error, '');
  assert.ok(!JSON.stringify(await ig.status()).includes(KEY));
});

test('Instagram：贴钥匙先问是谁的号，问不到不存；只在本机能开', async () => {
  let dead = true;
  const { ig, read } = await setup({ '/me': () => (dead ? refuse(190, 'nope') : reply({ username: '<b>cat' })) });
  assert.deepEqual(await ig.status(), { authorized: false, at: 0, error: '', username: '' });
  await assert.rejects(ig.collect(), /还没授权/);
  const post = async (token, more = {}) => { let out; await ig.handle({ req: { method: 'POST' }, url: new URL('http://127.0.0.1/api/instagram/token'), body: async () => ({ token }), send: (s, v) => { out = [s, v]; }, ...more }); return out; };
  assert.equal((await post('短'))[0], 400);
  assert.equal((await post(KEY))[0], 400);
  assert.equal((await ig.status()).authorized, false);
  dead = false;
  assert.equal((await post(KEY, { remote: true }))[0], 403);
  assert.equal((await post(KEY, { fromSite: true }))[0], 403);
  assert.deepEqual(await post(` ${KEY}\n`), [200, { username: '<b>cat' }]);
  assert.equal((await read()).access_token, KEY);
  let page = '';
  await ig.handle({ req: { method: 'GET' }, url: new URL('http://127.0.0.1/api/instagram/auth'), res: { writeHead: () => {}, end: t => { page = t; } }, send: () => {} });
  assert.ok(page.includes('cat') && !page.includes('<b>cat') && !page.includes(KEY));
  const open = async (q, headers = {}) => { await ig.handle({ req: { method: 'GET', headers }, url: new URL(`http://127.0.0.1/api/instagram/auth${q}`), res: { writeHead: () => {}, end: t => { page = t; } }, send: () => {} }); return page; };
  assert.doesNotMatch(await open('?lang=en'), /[\u4e00-\u9fa5]/, '英文页不留中文');
  assert.match(await open('', { 'accept-language': 'zh-CN,zh;q=0.9' }), /连接 Instagram/);
  assert.match(await open('?lang=zh', { 'accept-language': 'en-US' }), /连接 Instagram/, '地址里带的优先');
});

test('Instagram：CatBox 里每次读数前向平台取钥匙，本机不存；失效了报「授权失效了」；贴钥匙引到平台设置', async t => {
  const keep = Object.fromEntries(['CATBOX_CONNECTIONS', 'CATBOX_API', 'CATBOX_PORT'].map(k => [k, process.env[k]]));
  process.env.CATBOX_CONNECTIONS = '1'; delete process.env.CATBOX_API; delete process.env.CATBOX_PORT;
  t.after(() => { for (const [k, v] of Object.entries(keep)) if (v == null) delete process.env[k]; else process.env[k] = v; });
  const dir = await mkdtemp(path.join(tmpdir(), 'ig-')), asked = [];
  let row = { id: 'instagram', connected: true, account: 'cat', error: '' };
  let token = () => reply({ access_token: KEY, expires_at: NOW + 60 * DAY, user_id: '1', username: 'cat' });
  const ig = createInstagramApi({ dir, now: () => NOW, fetch: async (url, opts) => {
    const u = new URL(url);
    if (u.origin === 'http://127.0.0.1:4500') {
      assert.equal(opts.headers['X-Catbox'], '1');
      asked.push(u.pathname + u.search);
      return u.pathname.endsWith('/token') ? token() : reply({ list: [row] });
    }
    assert.equal(opts.headers.Authorization, `Bearer ${KEY}`);
    assert.ok(!url.includes(KEY) && !url.includes('refresh_access_token'), '钥匙不进网址，续期归平台');
    return reply(u.pathname.endsWith('/me') ? { followers_count: 42 } : { data: [] });
  } });
  assert.deepEqual(await ig.status(), { authorized: true, at: 0, error: '', username: 'cat' });
  assert.equal((await ig.collect()).fans, 42);
  await ig.collect();
  assert.equal(asked.filter(x => x === '/api/connections/token?id=instagram').length, 2);
  assert.deepEqual(await readdir(dir), [], '本机不存钥匙');
  row = { id: 'instagram', connected: false, account: 'cat', error: '钥匙到期了，重新粘贴一把' };
  token = () => reply({ error: 'Instagram 用不了：钥匙到期了，重新粘贴一把' }, 400);
  assert.equal((await ig.status()).authorized, true);
  await assert.rejects(ig.collect(), /^Error: Instagram 授权失效了：钥匙到期了/);
  row = { id: 'instagram', connected: false, account: '', error: '' };
  assert.equal((await ig.status()).authorized, false);
  let head = null, out = null;
  await ig.handle({ req: { method: 'GET' }, url: new URL('http://127.0.0.1/api/instagram/auth'), res: { writeHead: (s, h) => { head = [s, h.Location]; }, end: () => {} }, send: () => {} });
  assert.deepEqual(head, [302, 'http://127.0.0.1:4500/settings#conn']);
  await ig.handle({ req: { method: 'POST' }, url: new URL('http://127.0.0.1/api/instagram/token'), body: async () => ({ token: KEY }), send: (s, v) => { out = s; } });
  assert.equal(out, 409);
});

test('Instagram：Unified Login 的钥匙（EAA 开头）问 graph.facebook.com、路径写账号编号、不续期', async () => {
  const key = `EAA${'u'.repeat(200)}`, dir = await mkdtemp(path.join(tmpdir(), 'ig-')), asked = [];
  let accounts = [{ id: '1784', username: 'cat' }];
  const answer = {
    '/me/assigned_instagram_accounts': () => ({ data: accounts }),
    '/1784': () => ({ username: 'cat', followers_count: 42 }),
    '/1784/insights': () => ({ data: [{ name: 'views', total_value: { value: 900 } }] }),
    '/1784/media': () => ({ data: [media] }),
    '/11/insights': () => ({ data: [{ name: 'views', values: [{ value: 70 }] }] }),
  };
  let time = NOW;
  const ig = createInstagramApi({ dir, now: () => time, fetch: async (url, opts) => {
    const u = new URL(url), route = u.pathname.replace(/^\/v[\d.]+/, '');
    assert.equal(u.origin, 'https://graph.facebook.com');
    assert.equal(opts.headers.Authorization, `Bearer ${key}`);
    assert.ok(!url.includes(key), '钥匙不进网址');
    asked.push(route);
    assert.ok(answer[route], `没想到的请求 ${route}`);
    return reply(answer[route]());
  } });
  assert.deepEqual(await ig.connect(key), { username: 'cat' });
  time = NOW + 90 * DAY;
  const got = await ig.collect();
  assert.deepEqual([got.fans, got.stats[0].value, got.videos[0].id, got.videos[0].play], [42, '900', 'instagram:11', 70]);
  assert.ok(!asked.includes('/me') && !asked.includes('/refresh_access_token'));
  accounts = [];
  await assert.rejects(ig.connect(key), /看不到 Instagram 账号/);
});

test('Instagram：用哪个接口是问出来的：一个不认就换另一个；CatBox 里照平台给的接口和账号编号，不看钥匙开头', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ig-')), hosts = [];
  const ig = createInstagramApi({ dir, now: () => NOW, fetch: async url => { const u = new URL(url); hosts.push(u.hostname); return u.hostname === 'graph.instagram.com' ? refuse(190, 'no') : reply(u.pathname.endsWith('accounts') ? { data: [{ id: '7', username: 'cat' }] } : { username: 'cat', followers_count: 5, data: [] }); } });
  await ig.connect(KEY);
  assert.equal(hosts[0], 'graph.instagram.com');
  hosts.length = 0;
  assert.equal((await ig.collect()).fans, 5);
  assert.deepEqual([...new Set(hosts)], ['graph.facebook.com']);

  const keep = Object.fromEntries(['CATBOX_CONNECTIONS', 'CATBOX_API', 'CATBOX_PORT'].map(k => [k, process.env[k]]));
  process.env.CATBOX_CONNECTIONS = '1'; delete process.env.CATBOX_API; delete process.env.CATBOX_PORT;
  t.after(() => { for (const [k, v] of Object.entries(keep)) if (v == null) delete process.env[k]; else process.env[k] = v; });
  const asked = [];
  const inside = createInstagramApi({ dir, now: () => NOW, fetch: async url => { const u = new URL(url); if (u.port === '4500') return reply({ access_token: KEY, api: 'https://graph.facebook.com', user_id: '1784' }); asked.push(u.hostname + u.pathname); return reply({ followers_count: 8, data: [] }); } });
  assert.equal((await inside.collect()).fans, 8);
  assert.match(asked[0], /^graph\.facebook\.com\/v\d+\.\d+\/1784$/);
  assert.ok(!asked.some(a => /assigned_instagram_accounts/.test(a)), '平台给了账号编号就不再问');
});
