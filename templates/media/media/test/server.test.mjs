import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createApp, THEME_LAYOUT } from '../server.mjs';
import { normalizeProfile, loadProfile, importProfile, DEFAULT_PROFILE } from '../common/profile.mjs';
import { lanCert, lanFetch, LAN_PHONE_KEY } from './lan.mjs';
import { until } from './until.mjs';

const STATUS = async () => ({ speech: true });
async function boot(extra = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-test-'));
  const transcriber = extra.transcriber || { transcribe: async () => extra.transcript || '', warm: async () => {}, close() {} };
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber, statusImpl: STATUS, profile: extra.profile, backdrop: extra.backdrop });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body, headers = { 'X-Cupcat': '1' }) => { const res = await fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  return { app, post, base, dir, done: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}
const chat = (id, uid, text) => ({ externalId: id, uid, author: uid, text, kind: 'chat' });

test('抖音礼物进信息流', async () => {
  const t = await boot();
  try {
    const stats = { methods: { WebcastChatMessage: 30, WebcastGiftMessage: 2 }, giftNoName: 1, giftKeys: ['common', 'user', 'gift.id'] };
    assert.equal((await t.post('source', { room: { id: '100', title: '甲' }, visible: true, stats, messages: [{ externalId: 'g1', kind: 'gift', author: '小明', gift: '小心心', count: 3, value: 1 }] })).status, 200);
    const g = t.app.snapshot().thanks[0];
    assert.deepEqual([g.author, g.gift, g.count], ['小明', '小心心', 3], '抖音的礼物到了面板上（鸣谢那一栏）');
  } finally { await t.done(); }
});

// 不自动生成话题：后台不开 Agent，没有「下一条」，弹幕再多也不出话题，话题只有上屏的
test('不自动出话题：弹幕再多、主播说再多也不出话题；没有「下一条」；状态里没有 Agent 和模型', async () => {
  const t = await boot({ transcript: '那天开了八个小时的会。' });
  try {
    await t.post('source', { room: { id: '100', title: '甲' }, visible: true, messages: [] });
    await t.post('source', { room: { id: '100' }, visible: true, messages: [chat('1', 'u1', '收入呢'), chat('2', 'u2', '收入呢'), chat('3', 'u3', '收入呢')] });
    await t.post('speech', { audio: 'UklGRg==', source: 'tab' });
    await until(() => t.app.state().host[0]?.text === '那天开了八个小时的会。', '这段声音转成文字记下');
    const r = await t.post('control', { action: 'next' });
    assert.equal(r.status, 400); assert.match(r.body.error, /不支持的操作/);
    assert.equal(t.app.tick, undefined);
    assert.ok([404, 405].includes((await t.post('say', { text: '你好' })).status), '原来打字给旧版自动接话的口子没了');
    const snap = t.app.snapshot();
    assert.deepEqual(snap.turns.map(x => x.role), ['host']);
    assert.equal(snap.pin, null);
    for (const k of ['agents', 'models', 'partial', 'opening']) assert.equal(k in snap, false, k);
    for (const k of ['agent', 'model', 'pace']) assert.equal(k in snap.settings, false, k);
    assert.deepEqual(Object.keys(snap.config), ['speech']);
  } finally { await t.done(); }
});

test('一次只跟一个直播间聊；另一个开着的直播间可以手动换过去', async () => {
  const t = await boot();
  try {
    await t.post('source', { room: { id: '100', title: '甲' }, messages: [chat('1', 'u1', '你好')] });
    assert.equal((await t.post('source', { room: { id: '200', title: '乙' }, messages: [chat('9', 'u9', '乱入')] })).body.active, false);
    assert.equal(t.app.state().audience.length, 1); assert.deepEqual(t.app.snapshot().others, [{ id: '200', title: '乙' }]);
  } finally { await t.done(); }
});

test('只听用户正在看的直播间：切走就不转写那个标签页的声音，换到另一个直播间就跟过去，切回来原来的还在', async () => {
  const t = await boot({ transcript: '甲这边说的' });
  try {
    const A = { id: '100', title: '甲' }, B = { id: '200', title: '乙' };
    await t.post('source', { room: A, visible: true, messages: [chat('1', 'u1', '工资多少')] });
    assert.equal(t.app.snapshot().onScreen, true);
    // 用户切去看别的页面：直播标签页报告自己不可见。
    const hidden = await t.post('source', { room: A, visible: false, messages: [chat('4', 'u4', '还在吗')] });
    assert.equal(hidden.body.listen, false); assert.equal(t.app.snapshot().onScreen, false);
    assert.equal((await t.post('speech', { audio: 'UklGRg==', source: 'tab' })).body.ignored, true);
    // 后台的另一个直播间不抢；用户真的看向它时才换过去。
    assert.equal((await t.post('source', { room: B, visible: false, messages: [] })).body.active, false);
    assert.equal((await t.post('source', { room: B, visible: true, messages: [chat('7', 'u7', '乙这边的弹幕')] })).body.active, true);
    assert.equal(t.app.state().room.id, '200'); assert.equal(t.app.state().audience.length, 1); assert.equal(t.app.snapshot().cupcat.running, true);
    assert.equal((await t.post('source', { room: A, visible: false, messages: [] })).body.active, false);
    // 切回甲：原来的弹幕还在。
    await t.post('source', { room: B, visible: false, messages: [] });
    assert.equal((await t.post('source', { room: A, visible: true, messages: [] })).body.active, true);
    assert.deepEqual(t.app.state().audience.map(x => x.text), ['工资多少', '还在吗']);
  } finally { await t.done(); }
});

// 直播台应用里开着的直播间优先：Chrome 里为测试开的别人的直播间不能混进主播的信息流，也不能把主播的直播间顶掉
test('应用里开着的直播间优先：别处开的同平台别的直播间不收、不存、不顶掉；应用窗口在别的桌面也算在屏幕上', async () => {
  const t = await boot();
  try {
    const mine = { id: '7654321', title: '主播' }, other = { id: '99990000111', title: '别人' };
    assert.equal((await t.post('source', { room: mine, visible: false, app: true, messages: [chat('1', 'u1', '主播间的弹幕')] })).body.active, true);
    assert.equal(t.app.snapshot().onScreen, true, '应用窗口在别的桌面（页面说不可见）也算在屏幕上');
    const res = await t.post('source', { room: other, visible: true, messages: [chat('2', 'u2', '别人家的弹幕')] });
    assert.equal(res.body.active, false, 'Chrome 里看得见的别的直播间不抢');
    assert.equal(t.app.state().room.id, '7654321');
    assert.deepEqual(t.app.state().audience.map(a => a.text), ['主播间的弹幕'], '别人家的弹幕没存');
    assert.equal((await t.post('source', { room: mine, visible: true, messages: [chat('3', 'u3', 'Chrome 里也开着主播间')] })).body.active, true, '同一个直播间别处也开着：照收（同一条按编号不重复）');
    await t.post('source', { platform: 'bilibili', room: { id: '1234567', title: 'B站' }, visible: false, app: true, messages: [] });
    assert.equal((await t.post('source', { platform: 'bilibili', room: { id: '999', title: '别人B站' }, visible: true, messages: [chat('4', 'u4', 'B站别人家')] })).body.active, false, '别的平台也一样');
    assert.ok(!t.app.state().audience.some(a => a.text === 'B站别人家'));
  } finally { await t.done(); }
});

test('设置：听谁说话、静音；送来换模型、换节奏也不认', async () => {
  const t = await boot();
  try {
    await t.post('source', { room: { id: '100' }, messages: [] });
    await t.post('control', { action: 'start' });
    await t.post('control', { action: 'settings', listen: 'mic', mute: true, model: 'haiku', agent: 'codex', pace: 'quick' });
    const r = await t.post('source', { room: { id: '100' }, messages: [] });
    assert.deepEqual([r.body.listen, r.body.mute], [false, true]);
    for (const k of ['agent', 'model', 'pace']) assert.equal(t.app.snapshot().settings[k], undefined, k);
    assert.equal((await t.post('voice', { speaking: true, source: 'tab' })).body.ignored, true);
    assert.equal((await t.post('voice', { speaking: true, source: 'mic' })).body.ok, true);
    assert.equal(t.app.snapshot().voice.speaking, true);
  } finally { await t.done(); }
});

test('声音片段转成文字后算主播说的话', async () => {
  const t = await boot({ transcript: '大家好，今天聊聊辞职。' });
  try {
    await t.post('source', { room: { id: '100' }, messages: [] });
    await t.post('control', { action: 'start' });
    assert.equal((await t.post('speech', { audio: 'UklGRg==', source: 'tab' })).body.ok, true);
    await until(() => t.app.state().host[0]?.text === '大家好，今天聊聊辞职。', '声音片段转成文字算主播说的');
  } finally { await t.done(); }
});

test('只接受带本机标记的本机请求；面板页面能打开', async () => {
  const t = await boot();
  try {
    assert.equal((await t.post('control', { action: 'pause' }, {})).status, 403);
    const evil = await new Promise(resolve => http.get(`${t.base}/api/status`, { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }));
    assert.equal(evil, 403);
    const page = await fetch(`${t.base}/panel`);
    assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self' chrome-extension: http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
    const html = await page.text();
    assert.match(html, /哈基杯[\s\S]*镜像/); assert.doesNotMatch(html, /下一条|id="next"/);
    for (const p of ['/panel.js', '/panel.css', '/wall', '/wall.js', '/wall.css', '/mic', '/mic.js', '/segmenter.js']) assert.equal((await fetch(t.base + p)).status, 200, p);
    assert.equal((await fetch(`${t.base}/../server.mjs`)).status, 404);
  } finally { await t.done(); }
});

test('主播说的话存到本机文件，重启后还在，但不会自己开始听；旧设置里的 Agent、模型、节奏扔掉', async () => {
  const t = await boot({ transcript: '大家好' });
  await t.post('source', { room: { id: '100', title: '甲' }, visible: true, messages: [chat('1', 'u1', '平时几点下班')] });
  await t.post('speech', { audio: 'UklGRg==', source: 'tab' });
  await until(() => t.app.state().host[0]?.text === '大家好', '主播说的话转成文字记下');
  const file = path.join(t.dir, 's.json'); await t.app.close();
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.turns.map(x => [x.role, x.text]), [['host', '大家好']]);
  saved.settings = { ...saved.settings, agent: 'codex', model: 'gpt-6-astra', pace: 'deep' }; saved.turns.unshift({ id: 'old', role: 'cupcat', text: '旧的旧版自动接话的话', at: Date.now() });
  await writeFile(file, JSON.stringify(saved));
  const again = await createApp({ dataFile: file, transcriber: { warm: async () => {}, close() {} }, statusImpl: STATUS });
  const snap = again.snapshot();
  assert.deepEqual(snap.turns.map(x => x.text), ['大家好']); assert.equal(snap.cupcat.running, false);
  assert.equal(snap.pin, null, '旧版自动接话说过的话不会再上画面'); assert.equal('opening' in snap, false);
  for (const k of ['agent', 'model', 'pace']) assert.equal(snap.settings[k], undefined, k);
  await new Promise(r => again.server.listen(0, '127.0.0.1', r)); await again.close(); await rm(t.dir, { recursive: true, force: true });
});

test('没有开始按钮：直播间在屏幕上就自己开始听；暂停以后不自己又开始', async () => {
  const t = await boot();
  try {
    // 标签页不在屏幕上：不开始。
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, messages: [chat('1', 'u1', '打开页面之前的旧弹幕')] });
    assert.equal(t.app.snapshot().cupcat.running, false);
    // 回到屏幕上：自己开始，让页面开始取声音。
    const r = await t.post('source', { room: { id: '100' }, visible: true, messages: [] });
    assert.equal(r.body.listen, true); assert.equal(t.app.snapshot().cupcat.running, true);
    await t.post('control', { action: 'pause' });
    await t.post('source', { room: { id: '100' }, visible: true, messages: [] });
    assert.equal(t.app.snapshot().cupcat.running, false);
    assert.equal((await t.post('control', { action: 'start' })).status, 200);
    assert.equal(t.app.snapshot().cupcat.running, true);
  } finally { await t.done(); }
});

test('平板入口：带钥匙才能进，只能看面板，什么都点不了', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-test-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: STATUS, tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert() });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const base = `https://127.0.0.1:${app.site.address().port}`, cookie = { Cookie: 'cupcat_key=k3y4tablet' };
  const fetch = lanFetch;
  try {
    // 没钥匙、钥匙不对：什么都拿不到。
    assert.equal((await fetch(`${base}/`)).status, 403);
    assert.equal((await fetch(`${base}/api/events`)).status, 403);
    assert.equal((await fetch(`${base}/t/wrongkey00`, { redirect: 'manual' })).status, 403);
    assert.equal((await fetch(`${base}/`, { headers: { Cookie: 'cupcat_key=wrongkey00' } })).status, 403);
    assert.equal((await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{"action":"next"}' })).status, 403);
    // 带钥匙的地址：记下钥匙，转到面板。
    const entry = await fetch(`${base}/t/k3y4tablet`, { redirect: 'manual' });
    assert.equal(entry.status, 302); assert.match(entry.headers.get('set-cookie'), /cupcat_key=k3y4tablet;.*HttpOnly; Secure; SameSite=Strict/);
    const panel = await (await fetch(`${base}/`, { headers: cookie })).text();
    assert.match(panel, /哈基杯[\s\S]*镜像/); assert.doesNotMatch(panel, /下一条|id="next"/);
    for (const asset of ['panel.js', 'lang.js', 'lang-en.js']) {
      assert.equal((await fetch(`${base}/${asset}`, { headers: cookie })).status, 200);
    }
    assert.equal((await fetch(`${base}/gift.js`, { headers: cookie })).status, 200); assert.equal((await fetch(`${base}/gift.css`, { headers: cookie })).status, 200);
    assert.equal((await fetch(`${base}/puppet/torso.png`)).status, 403);   // 剪纸人的图也要钥匙
    // 直播画面那一页（/wall）只给本机：/t/<钥匙>/wall 不是进门地址，平板钥匙拿不到 /wall 和它的脚本、样式、字体、场景视频
    assert.equal((await fetch(`${base}/t/k3y4tablet/wall`, { headers: cookie })).status, 404);
    for (const p of ['/wall', '/wall?overlay=1', '/wall.js', '/wall.css', '/ink.js', '/crowd.js', '/stage-extras.js', '/api/crowd', '/font/lantinghei', '/scene/tv.png']) assert.equal((await fetch(base + p, { headers: cookie })).status, 404, p);
    // 叠进直播画面用的是同一页加 ?overlay=1：透明底、字贴下沿，脚本和样式里都要有这一身（本机入口）。
    const here = `http://127.0.0.1:${app.server.address().port}`;
    assert.match(await (await fetch(`${here}/wall.js`)).text(), /overlay/); assert.match(await (await fetch(`${here}/wall.css`)).text(), /body\.overlay[^}]*transparent/); assert.match(await (await fetch(`${here}/wall.css`)).text(), /body\.backdrop/);
    assert.equal((await fetch(`${here}/wall?overlay=1`)).status, 200);
    // 有钥匙也只能看：不能暂停、改设置、冒充插件送弹幕、打字、看调试页。
    const post = (p, body) => fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1', ...cookie }, body: JSON.stringify(body) });
    assert.equal((await post('control', { action: 'pause' })).status, 403);
    assert.equal((await post('control', { action: 'settings', mute: true })).status, 403);
    assert.equal((await post('source', { room: { id: '100' }, messages: [] })).status, 404);
    assert.equal((await post('say', { text: '你好' })).status, 404);
    assert.equal((await fetch(`${base}/mic`, { headers: cookie })).status, 404);
    assert.equal((await fetch(`${base}/tablet`, { headers: cookie })).status, 404);
    assert.equal((await fetch(`${base}/api/status`, { headers: cookie })).status, 404);
    assert.equal((await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cookie }, body: '{"action":"next"}' })).status, 403);
    assert.equal((await post('control', { action: 'next' })).status, 403);
    assert.equal((await post('control', { action: 'stack', op: 'add', id: 'a1' })).status, 403);
    // 电脑上能查到平板该开的地址；平板入口自己查不到。
    // 手机直播的 iPad 页没有了：带 /pad 的进门地址不认，/pad/ 下面带着钥匙也进不去
    assert.ok((await fetch(`${base}/t/k3y4tablet/pad`, { redirect: 'manual' })).status >= 400, '带 /pad 的进门地址不认，不给钥匙');
    assert.equal((await fetch(`${base}/pad/`, { headers: cookie })).status, 404);
    // 平板的钥匙开不了手机剪辑和终端
    assert.equal((await fetch(`${base}/m/edit`, { headers: cookie })).status, 404);
    assert.equal((await fetch(`${base}/term/term`, { headers: cookie })).status, 404);
    // 电脑上能查到平板该开的地址（https，局域网入口的端口）；平板入口自己查不到
    const local = `http://127.0.0.1:${app.server.address().port}`;
    const links = (await (await fetch(`${local}/api/status`)).json()).tablet;
    assert.ok(links.length >= 1); for (const link of links) assert.match(link, new RegExp(`^https://[^/]+:${app.site.address().port}/t/k3y4tablet$`));
    assert.match(await (await fetch(`${local}/tablet`)).text(), /同一个 Wi-Fi[\s\S]*\/t\/k3y4tablet/);
    assert.equal('pad' in await (await fetch(`${local}/api/phone/links`)).json(), false);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('没给钥匙就没有平板入口：主入口照常，查到的平板地址是空的', async () => {
  const t = await boot();
  try {
    assert.deepEqual((await (await fetch(`${t.base}/api/status`)).json()).tablet, []);
    assert.equal(t.app.site, null);
    assert.match(await (await fetch(`${t.base}/tablet`)).text(), /平板入口没有打开/);
  } finally { await t.done(); }
});

test('鸣谢用的剪纸人部件从本机目录取：有就给图，没有就 404；不能借这个口子读别的文件', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-test-'));
  await mkdir(path.join(dir, 'puppet')); await writeFile(path.join(dir, 'puppet', 'torso.png'), 'PNGDATA'); await writeFile(path.join(dir, 'secret.png'), 'SECRET');
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: STATUS, puppetDir: path.join(dir, 'puppet') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const ok = await fetch(`${base}/puppet/torso.png`);
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('content-type'), 'image/png'); assert.equal(await ok.text(), 'PNGDATA');
    assert.equal((await fetch(`${base}/puppet/head_joy.png`)).status, 404);
    for (const bad of ['/puppet/..%2Fsecret.png', '/puppet/../secret.png', '/puppet/a.b.png', '/puppet/torso.png/x', '/puppet/torso.jpg']) assert.equal((await fetch(base + bad)).status, 404, bad);
    assert.match(await (await fetch(`${base}/panel`)).text(), /gift\.css[\s\S]*id="gift"[\s\S]*gift\.js/);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('耳朵和眼睛的流水账：声音来了几段、转出几句、因为不在屏幕上丢了几段，事后查得到（只记次数，不记内容）', async () => {
  const t = await boot({ transcript: '我先说两句' });
  try {
    const status = async () => (await fetch(`${t.base}/api/status`)).json();
    await t.post('source', { room: { id: '100', title: '甲' }, visible: true, audio: 'on', messages: [] });
    await t.post('speech', { audio: 'AAAA', source: 'tab' });
    await until(async () => (await status()).ears.heard === 1, '这段声音转出一句');
    let s = await status();
    assert.equal(s.ears.segments, 1); assert.equal(s.ears.heard, 1); assert.ok(s.ears.lastHeardAt >= s.ears.lastSegmentAt);
    // 直播间不在屏幕上：这段声音不听，但记一笔；眼睛那边记下“看不见了”的时刻。
    await t.post('source', { room: { id: '100' }, visible: false, audio: 'on', messages: [] });
    await t.post('speech', { audio: 'AAAA', source: 'tab' });
    s = await status();
    assert.equal(s.ears.segments, 1); assert.equal(s.ears.ignored, 1);
    assert.deepEqual(s.eyes.map(e => e.visible), [true, false]);
    // 直播视频被暂停、换流时页面报告的声音状态也记下变化的时刻。
    await t.post('source', { room: { id: '100' }, visible: true, audio: 'no-video', messages: [] });
    s = await status();
    assert.deepEqual(s.eyes.map(e => e.audio), ['on', 'on', 'no-video']);
    assert.ok(!JSON.stringify(s.ears).includes('我先说两句'));
    assert.ok(t.app.snapshot().ears.lastHeardAt > 0);
  } finally { await t.done(); }
});

test('Mac 应用听麦克风：先说“听麦克风”并开始，之后送来的话转成字、进“你说的话”；直播间的标签页不在屏幕上也照听；没说开始之前送来的会被告知“没收”', async () => {
  const t = await boot({ transcript: '大家晚上好' });
  try {
    // 直播间开着，但标签页被 Mac 应用挡住了（不在屏幕上）
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', online: 30, messages: [] });
    await t.post('control', { action: 'pause' });
    assert.equal((await t.post('speech', { audio: 'AAAA', source: 'mic' })).body.ignored, true);     // 还没让它听麦克风：应用据此再说一遍
    assert.equal((await t.post('control', { action: 'settings', listen: 'mic' })).status, 200);
    assert.equal((await t.post('control', { action: 'start' })).status, 200);
    assert.equal((await t.post('voice', { speaking: true, source: 'mic' })).body.ok, true);
    assert.equal((await t.post('speech', { audio: 'AAAA', source: 'mic' })).body.ok, true);
    await until(() => t.app.snapshot().turns.filter(x => x.role === 'host').at(-1)?.text === '大家晚上好', '麦克风这段转成文字');
    const s = t.app.snapshot();
    assert.deepEqual([s.voice.source, s.voice.active], ['mic', true]);
    assert.equal(s.turns.filter(x => x.role === 'host').at(-1)?.text, '大家晚上好');
    // 这时候直播间的声音不听（只听一路），标签页在不在屏幕上的规矩对它照旧
    assert.equal((await t.post('speech', { audio: 'AAAA', source: 'tab' })).body.ignored, true);
  } finally { await t.done(); }
});

test('只在直播的时候转写麦克风：没有往任何平台推流、也没有直播间在放时，送来的话不转，并告诉应用“是因为没在直播”；只开着直播间页面不算，直播间里直播在放了才转', async () => {
  let heard = 0;
  const t = await boot({ transcriber: { transcribe: async () => { heard++; return '这句不该被记下来'; }, warm: async () => {}, close() {} } });
  try {
    await t.post('control', { action: 'settings', listen: 'mic' });
    await t.post('control', { action: 'start' });
    assert.equal(t.app.snapshot().live, false);
    assert.deepEqual((await t.post('speech', { audio: 'AAAA', source: 'mic' })).body, { ignored: true, idle: true });
    assert.equal(heard, 0, '不在播：这段声音根本没拿去转文字');
    assert.equal(t.app.snapshot().turns.filter(x => x.role === 'host').length, 0);
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', messages: [] });   // 只是开着直播间页面（直播台应用里一直开着）：不算在直播
    assert.deepEqual((await t.post('speech', { audio: 'AAAA', source: 'mic' })).body, { ignored: true, idle: true });
    assert.deepEqual(await (await fetch(`${t.base}/api/live`)).json(), { live: false }, '直播台应用两秒问一次：不在播就不听麦克风，免得相机灯一直亮');
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', online: 30, messages: [] });   // 直播间页面上读得到在线人数、没写下播：算在直播（不看画面）
    assert.equal(t.app.snapshot().live, true);
    assert.deepEqual(await (await fetch(`${t.base}/api/live`)).json(), { live: true }, '在播：应用开始听');
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', messages: [] });   // 人数一轮没读到：15 秒内沿用上一次的，不马上算下播
    assert.equal(t.app.snapshot().live, true);
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', online: 30, stage: { kind: 'off', notice: '直播已结束' }, messages: [] });   // 页面上写着已下播：不算在播
    assert.equal(t.app.snapshot().live, false);
    await t.post('source', { room: { id: '100', title: '甲' }, visible: false, audio: 'on', online: 30, messages: [] });
    await t.post('control', { action: 'start' });
    assert.equal((await t.post('speech', { audio: 'AAAA', source: 'mic' })).body.ok, true);
  } finally { await t.done(); }
});

// 主播资料：要开源，所以个人的东西和代码分开；配置文件进私有仓库，导出的新仓库只带样板
test('主播资料：名牌、标题、报名、数字雨汉字、直播间地址存在数据库里，库里没有时从 config/profile.json 导一次；缺了、坏了用通用默认值；样板文件读得通', async () => {
  const d = normalizeProfile();
  assert.deepEqual([d.plate, d.title, d.paper.head, d.rooms.douyin], ['', '', '直播日报', 'https://live.douyin.com/'], '代码里只有通用的默认值');
  const odd = normalizeProfile({ plate: 'x'.repeat(99), glyphs: 'abc心', rooms: { douyin: 'javascript:alert(1)', bilibili: 'https://live.bilibili.com/42' }, paper: 'no' });
  assert.equal(odd.plate.length, 60, '名牌最多 60 字');
  assert.equal(odd.glyphs, DEFAULT_PROFILE.glyphs, '汉字太少就用默认的');
  assert.deepEqual([odd.rooms.douyin, odd.rooms.bilibili, odd.paper.head], ['https://live.douyin.com/', 'https://live.bilibili.com/42', '直播日报'], '不是 https 的地址不要');
  const pdir = await mkdtemp(path.join(tmpdir(), 'profile-')), pdb = path.join(pdir, 'store.sqlite3');
  assert.deepEqual(loadProfile({ db: pdb }), d, '库里没有：默认值');
  const example = fileURLToPath(new URL('../config/profile.example.json', import.meta.url));
  assert.equal(await importProfile({ db: pdb, file: example }), true, '库里没有就从文件导进去');
  assert.equal(loadProfile({ db: pdb }).paper.head, '直播日报', '样板文件读得通');
  assert.equal(await importProfile({ db: pdb, file: example }), false, '只导一次');
  assert.deepEqual([loadProfile({ db: pdb }).plate, loadProfile({ db: pdb }).rooms.douyin, loadProfile({ db: pdb }).matchHints], ['', 'https://live.douyin.com/', ''], '样板里没填的占位值不当真');
  const t = await boot({ profile: { plate: '甲乙', title: '今晚聊', glyphs: '春夏秋冬天地', rooms: { douyin: 'https://live.douyin.com/7654321' }, paper: { head: '某某报' } } });
  try {
    const s = t.app.snapshot().settings;
    assert.deepEqual([s.plate, s.title], ['甲乙', '今晚聊'], '没存过设置：名牌、标题用主播资料里的');
    assert.equal(THEME_LAYOUT.paper.tall.head.text, '某某报', '旧报纸的报名');
    assert.equal(t.app.snapshot().glyphs, '春夏秋冬天地', '数字雨的汉字跟着状态送给画面');
    const rooms = (await (await fetch(`${t.base}/api/profile`)).json()).rooms;
    assert.equal(rooms.douyin, 'https://live.douyin.com/7654321', '直播台从 /api/profile 拿直播间地址');
  } finally { await t.done(); }
});

test('手机端访问 /live 或 /studio 自动跳到 /accounts（数据页），桌面端照常打开直播页', async () => {
  const t = await boot();
  try {
    const mob = await fetch(`${t.base}/live`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36' } });
    assert.equal(mob.status, 302);
    assert.equal(mob.headers.get('location'), '/accounts');
    const mob2 = await fetch(`${t.base}/studio?phone=1`, { redirect: 'manual' });
    assert.equal(mob2.status, 302);
    assert.equal(mob2.headers.get('location'), '/accounts');
    const desk = await fetch(`${t.base}/live`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' } });
    assert.equal(desk.status, 200);
  } finally { await t.done(); }
});

test('关掉「听」或暂停：语音模型卸掉；再打开「听」才重新加载', async () => {
  const log = [];
  const t = await boot({ transcriber: { transcribe: async () => '', warm: async () => { log.push('warm'); }, close() { log.push('close'); } } });
  try {
    await t.post('source', { room: { id: '100', title: '甲' }, visible: true, messages: [] });
    assert.equal(t.app.snapshot().cupcat.running, true);
    assert.equal(log.at(-1), 'warm', '直播间出现在屏幕上才加载');
    await t.post('control', { action: 'settings', listen: 'off' });
    assert.equal(log.at(-1), 'close', '关了「听」就卸掉');
    await t.post('control', { action: 'settings', listen: 'tab' });
    assert.equal(log.at(-1), 'warm', '再打开就重新加载');
    await t.post('control', { action: 'pause' });
    assert.equal(log.at(-1), 'close', '暂停也卸掉');
  } finally { await t.done(); }
});
