import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import { memorySetting } from '../common/settings.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { createApp } from '../server.mjs';
import { ttcFace } from '../common/fonts.mjs';
import { createObs, WARM, frameView, framePlacement, greenInk } from '../live/obs.mjs';
import { deflateSync, crc32 } from 'node:zlib';
import { lanCert, lanFetch, LAN_PHONE_KEY } from './lan.mjs';
import { until } from './until.mjs';

const JPEG = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
// 造一张 RGBA 的 PNG：at(x, y) 给 [r, g, b, a]；sub 为真时每行用 Sub 过滤（OBS 截出来的 PNG 各行过滤方式不一样）
function png(w, h, at, sub = false) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const raw = Buffer.alloc(w * 4); for (let x = 0; x < w; x++) Buffer.from(at(x, y)).copy(raw, x * 4);
    const line = Buffer.alloc(w * 4); for (let i = 0; i < raw.length; i++) line[i] = sub ? (raw[i] - (i >= 4 ? raw[i - 4] : 0)) & 255 : raw[i];
    rows.push(Buffer.from([sub ? 1 : 0]), line);
  }
  const chunk = (type, body) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4), tb = Buffer.concat([Buffer.from(type, 'latin1'), body]); len.writeUInt32BE(body.length); crc.writeUInt32BE(crc32(tb)); return Buffer.concat([len, tb, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const GREEN = [40, 230, 90, 255], SKIN = [200, 150, 120, 255], NONE = [0, 0, 0, 0];
async function boot(obs, more = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-studio-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert(), obs, sceneDir: dir, profile: { title: '今晚聊点什么……' }, ...more });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`, tablet = `https://127.0.0.1:${app.site.address().port}`;
  const post = (body, at = base, headers = {}) => lanFetch(`${at}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1', ...headers }, body: JSON.stringify(body) });
  return { app, base, tablet, post, sceneDir: dir, done: async () => { await app.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('横竖屏：没开 OBS 也能选，记在设置里（重启还在）；OBS 一连上照选的换；在 OBS 里自己改了画布，选择跟着改', async () => {
  let status = { connected: false }, onChange = () => {}; const laid = [];
  const fake = options => { onChange = options.onChange; return { status: () => status, layout: async on => { laid.push(on); status = { ...status, wide: on }; }, close() {} }; };
  const t = await boot(fake);
  try {
    assert.equal((await t.post({ action: 'obs', target: 'wide', on: true })).status, 200);
    assert.deepEqual([t.app.snapshot().settings.wide, laid], [true, []], '没连上：只记下选择');
    status = { connected: true, streaming: false, wide: false }; onChange();
    for (let i = 0; i < 20 && !laid.length; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(laid, [true], 'OBS 一连上就照选的换成横屏');
    // 收到 OBS 状态变了时当场决定换不换（part.mjs syncOrient，同步的）；先让上一次换的收尾（排着的回调）跑完再报一次
    await new Promise(r => setImmediate(r));
    onChange(); await new Promise(r => setImmediate(r));
    assert.deepEqual(laid, [true], '换过一次就不再换');
    status = { ...status, wide: false }; onChange();
    assert.equal(t.app.snapshot().settings.wide, false, '主播在 OBS 里自己改回竖屏：选择跟着改');
    assert.equal((await t.post({ action: 'obs', target: 'wide', on: true })).status, 200);
    assert.deepEqual([laid, t.app.snapshot().settings.wide], [[true, true], true], '连着的时候点：马上换，也记下');
    status = { connected: false }; onChange(); status = { connected: true, streaming: false, wide: true }; onChange(); await new Promise(r => setImmediate(r));
    assert.deepEqual(laid, [true, true], 'OBS 重开、画布已经是选的那样：不动');
  } finally { await t.done(); }
});

test('直播台：页面只在本机入口给；遥控 OBS 开关虚拟摄像头和推流；预览是 OBS 的画面；特效已经取消', async () => {
  const calls = []; let status = { connected: true, streaming: false, virtualcam: false, scene: '直播' };
  const t = await boot(() => ({ status: () => status, frame: async () => JPEG, set: async (what, on) => { if (!['stream', 'virtualcam', 'camera'].includes(what)) throw new Error('不支持的操作'); calls.push([what, on]); if (what !== 'camera') status = { ...status, [what === 'stream' ? 'streaming' : 'virtualcam']: on }; }, close() {} }));
  try {
    for (const p of ['/studio', '/studio.js', '/studio.css']) {
      assert.equal((await fetch(t.base + p)).status, 200, p);
      assert.equal((await lanFetch(t.tablet + p, { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404, `平板 ${p}`);
    }
    const page = await (await fetch(`${t.base}/studio`)).text();
    // 页面上没有「下一条」、选 Agent 的旧齿轮和烟花；有「上屏不写用户名」勾选框
    assert.match(page, /id="preview"/); assert.doesNotMatch(page, /data-do="next"|下一条|id="next"|背后的 Agent/);
    assert.doesNotMatch(page, /data-fx|烟花/); assert.match(page, /id="anon" type="checkbox">上屏不写用户名/);
    assert.equal((await fetch(`${t.base}/fx`)).status, 404); assert.notEqual((await t.post({ action: 'fx', name: 'fireworks' })).status, 200);
    assert.deepEqual(t.app.snapshot().obs, status);

    // 账号汇总：应用读到的数 POST 进来存着；GET 给每个平台最新一次和一小时以前的上一次；要本机标记，平板拿不到；账号页只在本机入口
    assert.equal((await fetch(`${t.base}/accounts`)).status, 200); assert.equal((await lanFetch(t.tablet + '/accounts', { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404);
    assert.equal((await fetch(`${t.base}/api/accounts/stats`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403, '没有本机标记不收');
    assert.equal((await fetch(`${t.base}/api/accounts/stats`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ stats: { douyin: { fans: 131100, stats: [{ label: '播放量', value: '28.23万', note: '较前7日-18.01万' }] }, '../x': { fans: 1 } } }) })).status, 200);
    const stats = await (await fetch(`${t.base}/api/accounts/stats`)).json();
    assert.deepEqual([stats.latest.douyin.fans, stats.latest.douyin.stats[0].label, typeof stats.latest.douyin.at, Object.keys(stats.latest)], [131100, '播放量', 'number', ['douyin']], '存下来了；不认的平台名不收');
    assert.equal((await lanFetch(t.tablet + '/api/accounts/stats', { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404, '平板拿不到');

    // 遥控 OBS；平板上不行
    assert.equal((await t.post({ action: 'obs', target: 'virtualcam', on: true })).status, 200);
    assert.equal((await t.post({ action: 'obs', target: 'stream', on: true })).status, 200);
    assert.equal((await t.post({ action: 'obs', target: 'stream', on: false })).status, 200);
    assert.notEqual((await t.post({ action: 'obs', target: 'quit', on: true })).status, 200);
    assert.deepEqual(calls, [['virtualcam', true], ['stream', true], ['stream', false]]);
    assert.deepEqual([t.app.snapshot().obs.virtualcam, t.app.snapshot().obs.streaming], [true, false]);
    assert.equal((await t.post({ action: 'obs', target: 'stream', on: true }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    // 关摄像头连虚拟摄像机一起关、开摄像头一起开；直播中关摄像头不关虚拟摄像机（直播伴侣那边会黑）
    calls.length = 0;
    assert.equal((await t.post({ action: 'obs', target: 'camera', on: false })).status, 200);
    assert.equal((await t.post({ action: 'obs', target: 'camera', on: true })).status, 200);
    assert.deepEqual(calls, [['camera', false], ['virtualcam', false], ['camera', true], ['virtualcam', true]]);
    calls.length = 0; status = { ...status, streaming: true };
    assert.equal((await t.post({ action: 'obs', target: 'camera', on: false })).status, 200);
    assert.deepEqual(calls, [['camera', false]], '直播中：只关摄像头');
    status = { ...status, streaming: false };

    // 预览：一张张 JPEG；平板取不到
    const preview = await fetch(`${t.base}/api/studio/preview.mjpg`);
    assert.equal(preview.status, 200); assert.match(preview.headers.get('content-type'), /multipart\/x-mixed-replace/);
    const first = Buffer.from((await preview.body.getReader().read()).value);
    assert.match(first.toString('latin1'), /--frame\r\nContent-Type: image\/jpeg\r\nContent-Length: 7/);
    assert.equal((await lanFetch(`${t.tablet}/api/studio/preview.mjpg`, { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404);
  } finally { await t.done(); }
});

test('直播台：没接 OBS 时状态里没有它，预览说明原因，开关报错，其余照常', async () => {
  const t = await boot();
  try {
    assert.equal(t.app.snapshot().obs, null);
    assert.equal((await fetch(`${t.base}/api/studio/preview.mjpg`)).status, 503);
    const res = await t.post({ action: 'obs', target: 'stream', on: true });
    assert.notEqual(res.status, 200); assert.match((await res.json()).error, /没有接 OBS/);
  } finally { await t.done(); }
});

test('几个平台并进同一场：别的平台的发言和礼物照收、记着出处；信息流里能看到送礼的人说过什么；各平台状态带在线人数', async () => {
  let shown = 0;
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-multi-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert(), logoDir: dir, showObs: async () => { shown++; } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`, tablet = `https://127.0.0.1:${app.site.address().port}`, headers = { 'Content-Type': 'application/json', 'X-Cupcat': '1' };
  const source = body => fetch(`${base}/api/source`, { method: 'POST', headers, body: JSON.stringify({ reader: 'dom', visible: false, ...body }) }).then(r => r.json());
  try {
    await source({ room: { id: '900', title: '甲' }, online: 1284, messages: [] });
    await source({ room: { id: '900' }, online: 1284, messages: [{ externalId: '1', uid: 'u1', author: '阿树', text: '一千万够不够', kind: 'chat' }, { externalId: '2', uid: 'u1', author: '阿树', gift: '小心心', count: 12, value: 1, kind: 'gift' }] });
    // B站：同一个昵称也算另一个人；房间号和抖音的撞了也不串
    const joined = await source({ platform: 'bilibili', room: { id: '900', title: '乙' }, online: 356, messages: [{ externalId: 'b1', uid: '7', author: '阿树', text: '我是 B站的阿树', kind: 'chat' }, { externalId: 'b2', uid: '8', author: '夜猫子', gift: '辣条', count: 5, value: 1, kind: 'gift' }, { externalId: 'b3', uid: '8', author: '夜猫子', text: '程序员还能干几年', kind: 'chat' }] });
    assert.deepEqual(joined, { active: true, added: 2, listen: false, mute: false, orders: [] });
    assert.equal(app.state().room.id, '900');                                     // 对话对象还是抖音那个直播间
    assert.deepEqual(app.snapshot().platforms, { douyin: { connected: true, title: '甲', online: 1284, kind: '', notice: '' }, bilibili: { connected: true, title: '乙', online: 356, kind: '', notice: '' } });
    await source({ platform: 'xiaohongshu', room: { id: 'x1', title: '丙' }, messages: [{ externalId: 'x1', author: '路过', gift: '人气票', count: 2, value: 0, kind: 'gift' }] });
    assert.equal(app.snapshot().platforms.xiaohongshu.online, null);               // 没报人数就是读不到，不编

    const feed = await (await fetch(`${base}/api/feed`)).json();
    assert.deepEqual(feed.records.map(r => [r.platform, r.kind, r.author]).sort(), [['bilibili', 'chat', '夜猫子'], ['bilibili', 'chat', '阿树'], ['bilibili', 'gift', '夜猫子'], ['douyin', 'chat', '阿树'], ['douyin', 'gift', '阿树'], ['xiaohongshu', 'gift', '路过']]);
    assert.deepEqual(feed.givers.map(g => [g.platform, g.author, g.yuan, g.said.map(s => s.text)]), [['douyin', '阿树', 1.2, ['一千万够不够']], ['bilibili', '夜猫子', 0.5, ['程序员还能干几年']], ['xiaohongshu', '路过', 0, []]]);
    assert.deepEqual(feed.counts, { douyin: { messages: 1, people: 1 }, bilibili: { messages: 2, people: 2 } });
    assert.equal((await lanFetch(`${tablet}/api/feed`, { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404);   // 带昵称的信息流不给平板

    // 平台标志：有图给图，没有就 404（页面退回写名字）；别的名字不认
    await (await import('node:fs/promises')).writeFile(path.join(dir, 'douyin.png'), Buffer.alloc(64, 1));
    assert.equal((await fetch(`${base}/logo/douyin.png`)).status, 200); assert.equal((await fetch(`${base}/logo/bilibili.png`)).status, 404); assert.equal((await fetch(`${base}/logo/..%2Fs.json`)).status, 404);
    // “在 OBS 里设置”：把 OBS 的窗口叫出来，不需要先连上
    assert.equal((await fetch(`${base}/api/control`, { method: 'POST', headers, body: JSON.stringify({ action: 'obs', target: 'show' }) })).status, 200); assert.equal(shown, 1);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

// 假的 OBS 控制端口：不设密码，按请求名回话，记下收到过哪些请求。
// lens 是场景里的摄像头那一项（width 为 0 就是摄像头没接上）；不给就是场景里没有摄像头。
function fakeObs({ camOn = false, refuse = '', lens = null, streaming = false } = {}) {
  let video = { baseWidth: 1080, baseHeight: 1920 };
  const asked = [], sent = [], filters = lens?.filters ? lens.filters : []; let y = lens?.y ?? 1920;
  const live = [];
  class Socket {
    constructor() { live.push(this); queueMicrotask(() => this.onmessage({ data: JSON.stringify({ op: 0, d: {} }) })); }
    send(raw) {
      const m = JSON.parse(raw);
      if (m.op === 1) return queueMicrotask(() => this.onmessage({ data: JSON.stringify({ op: 2, d: {} }) }));
      const { requestType, requestId, requestData } = m.d; asked.push(requestType); sent.push([requestType, requestData]);
      let ok = true, responseData = {};
      if (requestType === 'GetSourceScreenshot') { if (lens?.shot) responseData = { imageData: `data:image/png;base64,${lens.shot().toString('base64')}` }; else ok = false; }
      else if (requestType === 'GetVirtualCamStatus') responseData = { outputActive: camOn };
      else if (requestType === 'GetStreamStatus') responseData = { outputActive: streaming };
      else if (requestType === 'StopVirtualCam') camOn = false;
      else if (requestType === 'SetVideoSettings') video = { baseWidth: requestData.baseWidth, baseHeight: requestData.baseHeight };
      else if (requestType === 'GetCurrentProgramScene') responseData = { sceneName: '直播' };
      else if (requestType === 'GetVideoSettings') responseData = { ...video };
      else if (requestType === 'StartVirtualCam') { if (refuse) ok = false; else camOn = true; }
      else if (requestType === 'GetSceneItemList') responseData = { sceneItems: [{ sceneItemId: 2, sourceName: '话题', inputKind: 'browser_source', sceneItemEnabled: true }, ...(lens ? [{ sceneItemId: 7, sourceName: '摄像头', inputKind: 'macos-avcapture', sceneItemEnabled: lens.enabled !== false, sceneItemTransform: { ...lens.t, sourceWidth: lens.width ?? 1920, sourceHeight: (lens.width ?? 1920) ? 1080 : 0, positionY: y } }] : [])] };
      else if (requestType === 'GetInputList') responseData = { inputs: requestData.inputKind === 'coreaudio_input_capture' ? (lens?.mics ? [{ inputName: '麦克风' }] : []) : [{ inputName: '话题' }, { inputName: '别人的网页' }] };
      else if (requestType === 'GetInputSettings' && requestData.inputName === '麦克风') responseData = { inputSettings: { device_id: lens.mic ?? 'default' } };
      else if (requestType === 'SetInputSettings' && requestData.inputName === '麦克风') lens.mic = requestData.inputSettings.device_id;
      else if (requestType === 'GetInputMute' && requestData.inputName === '麦克风') responseData = { inputMuted: !!lens.micMuted };
      else if (requestType === 'SetInputMute' && requestData.inputName === '麦克风') lens.micMuted = requestData.inputMuted;
      else if (requestType === 'GetInputSettings') responseData = { inputSettings: requestData.inputName === '话题' ? { url: 'http://127.0.0.1:4319/wall?backdrop=1' } : requestData.inputName === '别人的网页' ? { url: 'https://example.com/wall?x=1' } : { device: lens?.device ?? 'cam-1', device_name: lens?.deviceName ?? '罗技' } };
      else if (requestType === 'GetSceneItemTransform') responseData = { sceneItemTransform: { ...lens?.t, positionY: y, sourceWidth: lens?.width ?? 1920, sourceHeight: (lens?.width ?? 1920) ? 1080 : 0 } };
      else if (requestType === 'SetSceneItemTransform') { const { positionY, ...rest } = requestData.sceneItemTransform; if (positionY !== undefined) y = positionY; if (lens) lens.t = { ...lens.t, ...rest }; }
      else if (requestType === 'SetSceneItemEnabled') lens.enabled = requestData.sceneItemEnabled;
      else if (requestType === 'GetSourceFilterList') responseData = { filters: filters.map((f, filterIndex) => ({ ...f, filterIndex })) };   // 真的 OBS 每一层带着它排第几
      else if (requestType === 'SetSourceFilterSettings') { const f = filters.find(x => x.filterName === requestData.filterName); if (f) f.filterSettings = { ...f.filterSettings, ...requestData.filterSettings }; }
      else if (requestType === 'GetInputPropertiesListPropertyItems' && requestData.propertyName === 'device_id') { if (lens?.mics) responseData = { propertyItems: lens.mics }; else ok = false; }
      else if (requestType === 'GetInputPropertiesListPropertyItems') { if (lens?.devices) responseData = { propertyItems: lens.devices }; else ok = false; }
      else if (requestType === 'SetInputSettings' && requestData.inputName !== '摄像头') { /* 话题网页、底色换大小（横竖屏）：不是换摄像头 */ }
      else if (requestType === 'SetInputSettings' && lens) {   // 换设备：画面尺寸先变成 0，过一会儿出新摄像头的画面
        lens.device = requestData.inputSettings.device; lens.deviceName = requestData.inputSettings.device_name; const was = lens.width ?? 1920; lens.width = 0;
        if (lens.events) lens.events.push(['switch', filters.map(f => `${f.filterName}:${f.filterEnabled !== false}`).join(), y]);
        setTimeout(() => { lens.width = lens.next ?? was; }, lens.lag ?? 30);
      }
      else if (requestType === 'SetSourceFilterEnabled') { const f = filters.find(x => x.filterName === requestData.filterName); if (f) f.filterEnabled = requestData.filterEnabled; if (lens?.events) lens.events.push(['filter', requestData.filterName, requestData.filterEnabled, lens.width ?? 1920]); }
      else if (requestType === 'RemoveSourceFilter') { const i = filters.findIndex(x => x.filterName === requestData.filterName); if (i >= 0) filters.splice(i, 1); else ok = false; }
      else if (requestType === 'SetSourceFilterIndex') { const i = filters.findIndex(x => x.filterName === requestData.filterName); if (i >= 0) { const [f] = filters.splice(i, 1); filters.splice(requestData.filterIndex, 0, f); } }
      else if (requestType === 'CreateSourceFilter') { if (requestData.filterKind === 'shader_filter' && !lens?.shader) ok = false; else filters.push({ filterName: requestData.filterName, filterKind: requestData.filterKind, filterSettings: requestData.filterSettings }); }   // 着色器插件默认当没装
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ op: 7, d: { requestId, requestStatus: { result: ok, comment: refuse }, responseData } }) }));
    }
    close() {}
  }
  const emit = (eventType, eventData) => { for (const s of live) s.onmessage({ data: JSON.stringify({ op: 5, d: { eventType, eventData } }) }); };   // OBS 主动报的事件
  return { Socket, asked, sent, filters, emit };
}
// 等 OBS 那边再问过 n 轮（每轮先问 GetStreamStatus）：「过几轮也不会怎样」的断言照轮数等，不照时间
async function rounds(fake, n, what) {
  const count = () => fake.asked.filter(x => x === 'GetStreamStatus').length, start = count();
  await until(() => count() >= start + n + 1, `${what}（等 OBS 再问 ${n} 轮）`);
}

async function linked(fake, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-obs-')), configFile = path.join(dir, 'config.json');
  await writeFile(configFile, JSON.stringify({ server_enabled: true, server_port: 4455, server_password: '' }));
  let changed; const first = new Promise(r => changed = r);
  const obs = createObs({ configFile, Socket: fake.Socket, onChange: () => changed(), present: async () => false, checkExtension: async () => false, pollMs: 40, ...options });   // 不去查这台电脑真的 USB（上面可能真接着同名的摄像头），也不去读这台电脑真的 OBS 日志
  await first;
  return { obs, done: async () => { obs.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('OBS：一连上就自己打开虚拟摄像头；已经开着就不动；开不了把原因带出来；可以关掉这个自动', async () => {
  let fake = fakeObs(), t = await linked(fake);
  try {
    assert.equal(fake.asked.filter(x => x === 'StartVirtualCam').length, 1);
    assert.deepEqual(t.obs.status(), { connected: true, streaming: false, virtualcam: true, scene: '直播', wide: false, problem: '', camera: 'none' });
  } finally { await t.done(); }

  fake = fakeObs({ camOn: true }); t = await linked(fake);
  try { assert.ok(!fake.asked.includes('StartVirtualCam')); assert.equal(t.obs.status().virtualcam, true); } finally { await t.done(); }

  fake = fakeObs({ refuse: '相机扩展没批准' }); t = await linked(fake);
  try { assert.equal(t.obs.status().virtualcam, false); assert.match(t.obs.status().problem, /虚拟摄像头没打开：相机扩展没批准/); } finally { await t.done(); }

  fake = fakeObs(); t = await linked(fake, { autoVirtualCam: false });
  try { assert.ok(!fake.asked.includes('StartVirtualCam')); assert.equal(t.obs.status().virtualcam, false); } finally { await t.done(); }

  // OBS 这次启动时虚拟摄像头的扩展没加载上（OBS 会弹窗）：不白点“启动虚拟摄像机”，直接说清楚、直播台出「重开 OBS」
  fake = fakeObs(); t = await linked(fake, { checkExtension: async () => true });
  try {
    assert.ok(!fake.asked.includes('StartVirtualCam'), '扩展坏着：不去点');
    assert.deepEqual([t.obs.status().virtualcam, t.obs.status().restart], [false, true]);
    assert.match(t.obs.status().problem, /重开一次 OBS 就好/);
  } finally { await t.done(); }
});

const FAST = { drain: 10, drop: 10, steady: 60, sameSize: 150, mask: 10, wait: 3000 };
test('OBS：换摄像头不让 OBS 崩——先把人挪出画面、关掉苹果抠像，换了设备、新画面稳了再开抠像、放回人；别的滤镜不碰', async () => {
  const devices = [{ itemName: '罗技', itemValue: 'cam-1', itemEnabled: true }, { itemName: 'OsmoAction5pro', itemValue: 'cam-2', itemEnabled: true }];
  const lens = { devices, events: [], next: 1280, lag: 120, filters: [{ filterName: '去掉背景', filterKind: 'background_removal', filterEnabled: false }, { filterName: '去掉背景（苹果）', filterKind: 'mac_vision_filter', filterEnabled: true }, { filterName: '暖黄补光', filterKind: 'color_filter_v2', filterEnabled: true }] };
  const fake = fakeObs({ lens }), t = await linked(fake, { settle: FAST });
  try {
    for (let i = 0; i < 50 && !t.obs.status().cameras; i++) await new Promise(r => setTimeout(r, 10));
    await t.obs.pick('cam-2');
    assert.deepEqual(lens.events[0], ['filter', '去掉背景（苹果）', false, 1920], '先关苹果抠像（这时还是旧画面）');
    assert.deepEqual(lens.events[1], ['switch', '去掉背景:false,去掉背景（苹果）:false,暖黄补光:true', 1920 + 10000], '换设备的时候抠像关着、人在画面外');
    assert.deepEqual(lens.events[2], ['filter', '去掉背景（苹果）', true, 1280], '新摄像头出了画面才打开抠像');
    assert.equal(lens.events.length, 3, '原来就关着的那个抠像、暖黄都不碰');
    assert.equal(t.obs.status().camera, 'on', '人放回画面');
    assert.equal(fake.filters.find(f => f.filterName === '去掉背景（苹果）').filterEnabled, true);
    // 重接摄像头（画面冻住时手动点一下）：同一台也断开（设备先清空）再接上，走一样的路：抠像先关、人挪开，接上再放回
    lens.events.length = 0; lens.next = 1280;
    await t.obs.reopen();
    const sets = fake.sent.filter(([type, d]) => type === 'SetInputSettings' && d.inputName === '摄像头').slice(-2).map(([, d]) => d.inputSettings.device);
    assert.deepEqual(sets, ['', 'cam-2'], '先放开再接回同一台');
    assert.deepEqual(lens.events.map(e => e[0] === 'switch' ? ['switch', e[1], e[2] >= 5000] : e.slice(0, 3)), [['filter', '去掉背景（苹果）', false], ['switch', '去掉背景:false,去掉背景（苹果）:false,暖黄补光:true', true], ['switch', '去掉背景:false,去掉背景（苹果）:false,暖黄补光:true', true], ['filter', '去掉背景（苹果）', true]], '抠像关着、人在画面外时断开再接上，接好才开抠像');
    assert.equal(t.obs.status().camera, 'on', '人放回画面');
  } finally { await t.done(); }
  // 原来人就不在画面里（关着摄像头）：换完还是关着；新摄像头一直不出画面：抠像不开，回一句话，之后出了画面自己开
  const slow = { devices, events: [], y: 1920 + 10000, lag: 400, filters: [{ filterName: '去掉背景（苹果）', filterKind: 'mac_vision_filter', filterEnabled: true }] };
  const f2 = fakeObs({ lens: slow }), u = await linked(f2, { settle: { ...FAST, wait: 100 } });
  try {
    for (let i = 0; i < 50 && !u.obs.status().cameras; i++) await new Promise(r => setTimeout(r, 10));
    await assert.rejects(u.obs.pick('cam-2'), /还没出画面/);
    assert.equal(f2.filters[0].filterEnabled, false, '没出画面时抠像关着');
    await assert.rejects(u.obs.pick('cam-1'), /正在换摄像头/);
    for (let i = 0; i < 60 && !f2.filters[0].filterEnabled; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(f2.filters[0].filterEnabled, true, '出了画面自己把抠像打开');
    assert.equal(u.obs.status().camera, 'off', '原来关着摄像头，换完还是关着');
  } finally { await u.done(); }
});

// 摄像头这一项在画布上盖住的范围（四个角转过、缩放过以后的外框）和画布中心落在原画面的哪一点
const CANVAS = { width: 1080, height: 1920 };
function covers(t, y) {
  // 对齐点落在 position，画面从对齐点往 scale 的方向伸出去，再绕对齐点顺时针转
  const w = 1920 * t.scaleX, h = 1080 * t.scaleY, th = t.rotation * Math.PI / 180, c = Math.cos(th), s = Math.sin(th), al = t.alignment ?? 5;
  const xs = al & 1 ? [0, w] : al & 2 ? [-w, 0] : [-w / 2, w / 2], ys = al & 4 ? [0, h] : al & 8 ? [-h, 0] : [-h / 2, h / 2];
  const pts = xs.flatMap(a => ys.map(b => [t.positionX + a * c - b * s, y + a * s + b * c]));
  const X = pts.map(p => p[0]), Y = pts.map(p => p[1]);
  return Math.min(...X) <= .01 && Math.max(...X) >= CANVAS.width - .01 && Math.min(...Y) <= .01 && Math.max(...Y) >= CANVAS.height - .01;
}
// 取景框：换了摄像头人可能跑出画面，所以能拖一个框来取景；框里那一块正好铺满画布。
test('OBS：摄像头画面转 90°——照框重新摆，还是盖满整个画布、框的中心对着画布中心；按摄像头记住，换回这个摄像头照着转', async () => {
  const prefsStore = memorySetting();
  const devices = [{ itemName: '罗技', itemValue: 'cam-1', itemEnabled: true }, { itemName: 'OsmoAction5pro', itemValue: 'cam-2', itemEnabled: true }];
  const lens = { devices, t: { alignment: 9, positionX: 2171, scaleX: -1.404, scaleY: 1.404, rotation: 0 } }, fake = fakeObs({ lens }), t = await linked(fake, { settle: FAST, prefsStore });
  const y = () => fake.sent.filter(([x]) => x === 'SetSceneItemTransform').at(-1)[1].sceneItemTransform.positionY;
  try {
    await t.obs.rotate();
    assert.deepEqual([lens.t.rotation, lens.t.alignment, lens.t.scaleX < 0], [90, 5, true], '转到 90°，镜像照旧；锚点是左上角（居中锚点加镜像 OBS 会算错位置）');
    assert.ok(covers(lens.t, y()), `转完还是盖满画布：${JSON.stringify(lens.t)}`);
    assert.deepEqual(prefsStore.value, { 罗技: { rotation: 90 } }, '记下这个摄像头转了 90°');
    for (let i = 0; i < 3; i++) await t.obs.rotate();
    assert.equal(lens.t.rotation, 0, '转四次回到原样');
    assert.ok(covers(lens.t, y()));
    await t.obs.rotate();                                                                                     // 罗技：90°
    for (let i = 0; i < 50 && !t.obs.status().cameras; i++) await new Promise(r => setTimeout(r, 10));
    await t.obs.pick('cam-2');
    assert.equal(lens.t.rotation, 0, '大疆没转过：换过去是 0°');
    await t.obs.rotate(); await t.obs.rotate(); await t.obs.rotate();                                       // 大疆：270°
    await t.obs.pick('cam-1');
    assert.equal(lens.t.rotation, 90, '换回罗技：转回它上次的 90°');
    assert.equal(t.obs.status().camera, 'on');
    assert.deepEqual(Object.fromEntries(Object.entries(prefsStore.value).map(([k, v]) => [k, v.rotation])), { 罗技: 90, OsmoAction5pro: 270 });
  } finally { await t.done(); }
});

test('OBS：取景框——框里那一块正好铺满画布：放大 2 倍框小一半、框的中心对着画布中心；框挪到边上就停；不裁剪；按摄像头记住；直播台拿得到框', async () => {
  const prefsStore = memorySetting();
  const lens = { t: { alignment: 9, positionX: 2171, scaleX: -1.404, scaleY: 1.404, rotation: 0 } }, fake = fakeObs({ lens }), t = await linked(fake, { settle: FAST, prefsStore });
  const y = () => fake.sent.filter(([x]) => x === 'SetSceneItemTransform').at(-1)[1].sceneItemTransform.positionY;
  const seen = () => frameView({ ...lens.t, positionY: y(), sourceWidth: 1920, sourceHeight: 1080 }, CANVAS);
  try {
    await t.obs.framing({ zoom: 1, x: .5, y: .5 });
    // 横的 1920×1080：最大的 9:16 框是 607.5×1080（高顶满），放大 1920/1080 倍正好盖满 1080×1920 的画布
    assert.deepEqual([Math.round(lens.t.scaleY * 1000) / 1000, lens.t.scaleX < 0, lens.t.cropLeft, lens.t.cropTop], [1.778, true, 0, 0], '最大的框：高顶满画布，镜像照旧，不裁');
    assert.ok(covers(lens.t, y()));
    await t.obs.framing({ zoom: 2, x: .5, y: .5 });
    assert.equal(Math.round(lens.t.scaleY * 1000) / 1000, 3.556, '2 倍：框小一半，放大一倍');
    assert.deepEqual([seen().zoom, seen().x, seen().y], [2, .5, .5], '框的中心对着画布中心');
    assert.ok(covers(lens.t, y()));
    await t.obs.framing({ zoom: 2, x: .99, y: .01 });
    const v = seen();
    assert.ok(Math.abs(v.x - (1 - 607.5 / 2 / 2 / 1920)) < .002 && Math.abs(v.y - .25) < .002, `框挪到右上角就停：${JSON.stringify(v)}`);
    assert.ok(covers(lens.t, y()), '挪到边上也不露底');
    assert.deepEqual(prefsStore.value.罗技, { zoom: v.zoom, x: v.x, y: v.y }, '按摄像头记住框');
    assert.deepEqual(t.obs.status().view.box, [.316, 1], '直播台拿得到最大的框占原画面多宽多高（按转过以后的方向）');
    await t.obs.set('camera', false);
    await t.obs.framing({ zoom: 1.5, x: .5, y: .5 });
    assert.ok(y() > 5000, '关着摄像头时挪开的那一截保留');
  } finally { await t.done(); }
});

test('OBS：选摄像头——列出接着的摄像头（不列 OBS 自己的虚拟摄像头），选了就换那个设备；没接着的不换', async () => {
  const devices = [{ itemName: '罗技 C925e', itemValue: 'cam-1', itemEnabled: true }, { itemName: 'FaceTime 高清摄像头', itemValue: 'cam-2', itemEnabled: true }, { itemName: 'OBS Virtual Camera', itemValue: 'v-1', itemEnabled: true }];
  const fake = fakeObs({ lens: { devices } }), t = await linked(fake, { settle: FAST });
  try {
    for (let i = 0; i < 50 && !t.obs.status().cameras; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(t.obs.status().cameras, [{ id: 'cam-1', name: '罗技 C925e' }, { id: 'cam-2', name: 'FaceTime 高清摄像头' }]);
    assert.equal(t.obs.status().device, 'cam-1');
    await t.obs.pick('cam-2');
    assert.deepEqual(fake.sent.filter(([type]) => type === 'SetInputSettings').at(-1)[1], { inputName: '摄像头', inputSettings: { device: 'cam-2', device_name: 'FaceTime 高清摄像头' }, overlay: true });
    assert.equal(t.obs.status().device, 'cam-2');
    await assert.rejects(t.obs.pick('v-1'), /没接着/);
    await assert.rejects(t.obs.pick('cam-9'), /没接着/);
  } finally { await t.done(); }
  const none = fakeObs(), n = await linked(none);
  try { await rounds(none, 1, '没有摄像头的 OBS 也问过一轮'); assert.equal(n.obs.status().cameras, undefined); await assert.rejects(n.obs.pick('cam-1'), /没有摄像头/); } finally { await n.done(); }
});

// 抠像边缘变成数字：把抠像算法边缘的瑕疵变成特色，边缘是绿色的乱码数字
test('乱码边缘的自检：数亮绿、不透明的点（字），人身上、透明的地方不算；各行过滤方式都认；不是 PNG 回 null', () => {
  const at = (x, y) => (y === 2 && x < 5 ? GREEN : y === 3 && x < 3 ? [40, 230, 90, 10] : y > 4 ? SKIN : NONE);
  assert.equal(greenInk(png(12, 8, at)), 5);
  assert.equal(greenInk(png(12, 8, at, true)), 5, 'Sub 过滤的行也解得对');
  assert.equal(greenInk(png(12, 8, (x, y) => (y > 4 ? SKIN : NONE))), 0);
  assert.equal(greenInk(JPEG), null); assert.equal(greenInk(Buffer.alloc(0)), null);
});

test('OBS：乱码边缘开着却一个字都看不见（OBS 重开以后会只剩一圈绿线），连着两次就自己把那一层删掉重建，位置、开关、调过的数照旧；看得见就不动；几分钟内不重复重建', async () => {
  let shot = png(48, 27, (x, y) => (y > 15 ? SKIN : NONE));   // 只有人，没有字
  const fake = fakeObs({ lens: { shader: true, t: { rotation: 0, scaleX: 1, scaleY: 1 }, shot: () => shot } });
  const t = await linked(fake, { ink: { every: 0, misses: 2, min: 3, retry: 60000, width: 480 } });
  const wait = async (ok, ms = 9000) => { for (let i = 0; i < ms / 20 && !ok(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(ok()); };
  const removed = () => fake.sent.filter(([x, d]) => x === 'RemoveSourceFilter' && d.filterName === '数字边缘（乱码）').length;
  try {
    await wait(() => t.obs.status().edge === 'code' && t.obs.status().knobs);
    await t.obs.tune('code', 'band_px', 9);
    await wait(() => removed() === 1 && fake.filters.some(f => f.filterName === '数字边缘（乱码）'));   // 删了、也建回来了
    const code = fake.filters.find(f => f.filterName === '数字边缘（乱码）');
    assert.deepEqual([fake.filters.indexOf(code), code.filterEnabled, code.filterSettings.band_px], [1, true, 9], '重建了还在原来的位置、开着、调过的数还在');
    assert.ok(fake.sent.some(([x, d]) => x === 'GetSourceScreenshot' && d.sourceName === '摄像头' && d.imageFormat === 'png'), '截的是摄像头那一层（带透明），不是整个画面');
    assert.equal(t.obs.ink().seen, 0);
    shot = png(48, 27, (x, y) => (y === 3 && x > 10 && x < 20 ? GREEN : y > 15 ? SKIN : NONE));   // 字回来了
    const shots = () => fake.sent.filter(([x]) => x === 'GetSourceScreenshot').length, before = shots();
    await wait(() => shots() >= before + 2);
    assert.deepEqual([removed(), t.obs.ink().seen], [1, 9], '看得见就不动');
    shot = png(48, 27, () => NONE);
    const again = shots(); await wait(() => shots() >= again + 3);
    assert.equal(removed(), 1, '刚重建过，几分钟内不再重建');
    await t.obs.edge('off');
    const off = shots(); await rounds(fake, 2, '关了以后 OBS 又问了两轮');
    assert.equal(shots(), off, '乱码边缘关着就不截图');
  } finally { await t.done(); }
});

test('取景框可以比摄像头画面大，横屏时人能占满整个宽度：横屏默认铺满全宽；缩小以后摄像头在画布上变小、能挪到一边；倒推回来还是那个框', () => {
  const t = { sourceWidth: 1920, sourceHeight: 1080, scaleX: 1, scaleY: 1, rotation: 0, positionX: 0, positionY: 0 }, wide = { width: 1920, height: 1080 };
  const full = framePlacement(t, wide, { zoom: 1, x: .5, y: .5 });
  assert.deepEqual([full.scaleX, full.positionX, full.positionY, full.cropLeft, full.cropRight], [1, 0, 0, 0, 0], '横屏 zoom 1：铺满整个画布，不裁');
  const half = framePlacement(t, wide, { zoom: .5, x: 1, y: .5 });   // 框是原画面两倍大，框中心往右挪到头：摄像头缩成一半、贴在画布左边
  assert.deepEqual([half.scaleX, half.positionX, half.positionY], [.5, 0, 270], '缩小一半、贴左边、上下居中');
  const m = framePlacement({ ...t, scaleX: -1 }, wide, { zoom: .5, x: 1, y: .5 });
  assert.deepEqual([m.scaleX, m.positionX], [-.5, 1920], '镜像：原画面的右边显示在左边，框中心在原画面最右边时摄像头在画布右半边（960–1920）');
  const back = frameView({ ...t, ...framePlacement(t, wide, { zoom: .6, x: .7, y: .4 }) }, wide);
  assert.deepEqual([back.zoom, back.x, back.y], [.6, .7, .4], '倒推回来还是同一个框');
  assert.equal(framePlacement(t, wide, { zoom: .05 }).scaleX, .3, '最小缩到 0.3 倍');
});

test('OBS：换横屏（人在左边、话题在右边）——先关虚拟摄像头再改画布，本机的话题网页和底色跟着换大小，别人的网页不动，摄像头照取景框重新摆，改完再开虚拟摄像头；推流中不让换', async () => {
  const fake = fakeObs({ camOn: true, lens: { t: { rotation: 0, scaleX: 1, scaleY: 1, positionX: 0, positionY: 0, alignment: 5 } } }), t = await linked(fake);
  try {
    for (let i = 0; i < 200 && t.obs.status().camera !== 'on'; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(t.obs.status().wide, false);
    await t.obs.layout(true);
    const names = fake.sent.map(([x]) => x), at = x => names.indexOf(x);
    assert.ok(at('StopVirtualCam') >= 0 && at('StopVirtualCam') < at('SetVideoSettings') && at('SetVideoSettings') < names.lastIndexOf('StartVirtualCam'), '先关虚拟摄像头、改画布、再开');
    assert.deepEqual(fake.sent.find(([x]) => x === 'SetVideoSettings')[1], { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080 });
    const resized = fake.sent.filter(([x, d]) => x === 'SetInputSettings' && d.inputSettings?.width).map(([, d]) => [d.inputName, d.inputSettings.width, d.inputSettings.height]);
    assert.deepEqual(resized, [['话题', 1920, 1080]], '只动本机的话题网页');
    const cam = fake.sent.filter(([x, d]) => x === 'SetSceneItemTransform' && d.sceneItemId === 7).at(-1)[1].sceneItemTransform;
    assert.deepEqual([cam.scaleX, cam.positionX, cam.positionY, cam.cropLeft], [1, 0, 0, 0], '摄像头照取景框铺满横的画布');
    assert.equal(t.obs.status().wide, true);
    const before = fake.sent.length; await t.obs.layout(true);
    assert.ok(!fake.sent.slice(before).some(([x]) => x === 'SetVideoSettings'), '已经是横屏就不动');
  } finally { await t.done(); }
  const live = fakeObs({ streaming: true }), t2 = await linked(live);
  try { await assert.rejects(t2.obs.layout(true), /正在推流/); assert.ok(!live.asked.includes('SetVideoSettings')); } finally { await t2.done(); }
});

test('OBS：数字边缘——装了着色器插件就在暖黄后面挂乱码、像素两层，默认开乱码；能切换、能关；着色器照摄像头的转向写；没装插件就不挂', async () => {
  const fake = fakeObs({ lens: { shader: true, t: { rotation: 270, scaleX: -1.4, scaleY: 1.4, positionX: 540, alignment: 0 } } }), t = await linked(fake);
  try {
    for (let i = 0; i < 1000 && !(t.obs.status().edge === 'code' && t.obs.status().knobs && fake.filters.some(f => f.filterName === 'RVM 抠像')); i++) await new Promise(r => setTimeout(r, 10));   // 加完那几层（RVM 抠像最后加），下一次看 OBS（两秒一次）状态里才有
    assert.deepEqual(fake.filters.map(f => [f.filterName, f.filterKind]), [['暖黄补光', 'color_filter_v2'], ['数字边缘（乱码）', 'shader_filter'], ['数字边缘（像素）', 'shader_filter'], ['黑客帝国调色', 'shader_filter'], ['场景补光', 'shader_filter'], ['黑白钢笔', 'shader_filter'], ['旧报纸网点', 'shader_filter'], ['90年代胶片', 'shader_filter'], ['上电视显像管', 'shader_filter'], ['框外透明', 'shader_filter'], ['边缘风格', 'shader_filter'], ['RVM 抠像', 'shader_filter']], '暖黄在前，两层边缘、调色、场景补光、黑白钢笔、旧报纸网点、90年代胶片、上电视显像管、框外透明、边缘风格在后；RVM 抠像那层也挂上（这里没有苹果抠像，挂在最后、先关着）');
    const code = fake.filters[1].filterSettings;
    assert.ok(/digitMask/.test(code.shader_text) && code.from_file === false, '着色器的字直接写进滤镜');
    assert.deepEqual([code.rotation_deg, code.mirrored], [270, true], '照摄像头的转向、镜像');
    assert.deepEqual(fake.filters.slice(1).map(f => f.filterEnabled), [true, false, true, false, false, false, false, false, false, false, false], '默认开乱码、开调色，场景补光、黑白钢笔、旧报纸网点、90年代胶片、上电视显像管、框外透明、边缘风格关着；RVM 抠像先关着（服务等抠像器送上遮罩才开）');
    // 能微调的数从着色器里读出来（名字、范围、现在的值）
    const band = t.obs.status().knobs.code.find(k => k.key === 'band_px');
    assert.deepEqual([band.label, band.min, band.max, band.value], ['不清楚的地方那圈字最厚（像素）', 2, 60, 35]);
    await t.obs.tune('code', 'band_px', 8);
    assert.deepEqual([fake.filters[1].filterSettings.band_px, t.obs.status().knobs.code.find(k => k.key === 'band_px').value], [8, 8], '微调：写进那一层，直播台拿得到新值');
    await t.obs.tune('code', 'band_px', 999);
    assert.equal(fake.filters[1].filterSettings.band_px, 60, '超出范围拉回范围里');
    await assert.rejects(t.obs.tune('code', 'nope', 1), /没有这一项/);
    // 字表（乱码边缘和背景用同一套字）：只写进乱码那一层
    await t.obs.glyphs({ path: '/x/matrix-glyphs.png', cols: 16, rows: 6, base: 76, han: 16 });
    const code2 = fake.filters.find(f => f.filterName === '数字边缘（乱码）').filterSettings, pixel2 = fake.filters.find(f => f.filterName === '数字边缘（像素）').filterSettings;
    assert.deepEqual([code2.glyphs, code2.has_glyphs, code2.glyph_base, code2.glyph_han, pixel2.glyphs], ['/x/matrix-glyphs.png', 1, 76, 16, undefined]);
    assert.ok(fake.sent.some(([x, d]) => x === 'RemoveSourceFilter' && d.filterName === '数字边缘（乱码）'), '字表后补上的：那一层重建（插件只在建的时候读贴图）');
    assert.equal(fake.filters[1].filterName, '数字边缘（乱码）', '重建了还在原来的位置');
    const removed = fake.sent.filter(([x]) => x === 'RemoveSourceFilter').length;
    await t.obs.glyphs({ path: '/x/matrix-glyphs.png', cols: 16, rows: 6, base: 76, han: 16 });
    assert.equal(fake.sent.filter(([x]) => x === 'RemoveSourceFilter').length, removed, '字表没变就不再重建');
    await t.obs.grade(false);
    assert.deepEqual([fake.filters[3].filterEnabled, t.obs.status().grade], [false, false], '调色能关');
    await t.obs.edge('pixel');
    assert.deepEqual([fake.filters.slice(1, 3).map(f => f.filterEnabled), t.obs.status().edge], [[false, true], 'pixel']);
    // 着色器文件改过：插件不会因为字换了就重新编译，删掉重建；位置、开关、调过的数照旧
    fake.filters[1].filterSettings.shader_text = '// 旧的';
    await t.obs.rotate();
    assert.deepEqual([fake.filters[1].filterName, /digitMask/.test(fake.filters[1].filterSettings.shader_text), fake.filters[1].filterSettings.band_px, fake.filters[1].filterEnabled], ['数字边缘（乱码）', true, 60, false], '重建了：还在第二层、新的字、调过的数还在、还是关着');
    assert.ok(!fake.sent.some(([x, d]) => x === 'RemoveSourceFilter' && d.filterName === '数字边缘（像素）'), '字没变的不重建');
    await t.obs.edge('off');
    assert.deepEqual([fake.filters.slice(1, 3).map(f => f.filterEnabled), t.obs.status().edge], [[false, false], 'off']);
    await assert.rejects(t.obs.edge('rainbow'), /没有这种边缘/);
  } finally { await t.done(); }
  const bare = fakeObs({ lens: {} }), u = await linked(bare);
  try {
    await until(() => bare.filters.length, '挂上暖黄那一层');
    await rounds(bare, 2, '没装插件：着色器那几层一直不挂');
    assert.deepEqual([bare.filters.map(f => f.filterName), u.obs.status().edge], [['暖黄补光'], 'none'], '没装插件：不挂，直播台上不出这一行');
    await assert.rejects(u.obs.edge('code'), /没装 obs-shaderfilter/);
  } finally { await u.done(); }
});

// 特效：黑客帝国和黑板（昏暗房间里的黑板）
test('特效：默认黑客帝国；换黑板、黑板多高跟着设置存盘；黑板那套的底图从本机运行目录给；不认识的特效不换；平板不能换', async () => {
  const t = await boot(undefined, { roomPhoto: '/nonexistent/cupcat-room.png' });
  try {
    assert.deepEqual([t.app.snapshot().settings.theme, t.app.snapshot().settings.board], ['matrix', .35]);
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'board' })).status, 200);
    assert.equal((await t.post({ action: 'look', op: 'board', value: .9 })).status, 200);
    assert.deepEqual([t.app.state().settings.theme, t.app.state().settings.board], ['board', .6], '存进设置；黑板最高 60%');
    assert.equal(t.app.snapshot().settings.rain, 2, '数字雨默认 200%');
    assert.equal((await t.post({ action: 'look', op: 'rain', value: 5 })).status, 200);
    assert.equal(t.app.state().settings.rain, 4, '数字雨最亮 400%');
    assert.equal((await t.post({ action: 'look', op: 'rain', value: 'x' })).status, 400);
    // 有场景素材的几套都能换；场景素材从本机运行目录 scenes/ 给，视频能按段取，名字不对的不给
    for (const theme of ['mirror', 'night', 'noir', 'paper', 'retro', 'tv']) assert.equal((await t.post({ action: 'look', op: 'theme', value: theme })).status, 200, theme);
    // 透明背景：没确认（不带 sure）不让换；带了就换，版面是名牌、话题在上方，不抠像（photo）；已经是透明背景时再选不用再确认；删掉的四个特效不认
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'clear' })).status, 400, '没确认不换');
    assert.notEqual(t.app.state().settings.theme, 'clear');
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'clear', sure: true })).status, 200, '确认过才换');
    const clearL = t.app.snapshot().layout;
    assert.ok(clearL.photo && clearL.tall.topic.y + clearL.tall.topic.h <= .3 && clearL.tall.plate.y > .75 && clearL.wide.plate.y > .7 && clearL.tall.plate.h >= .07 && clearL.tall.plate.w <= .75 && clearL.wide.plate.w <= .75 && clearL.tall.topic.w === .8 && clearL.tall.topic.y === .08 && clearL.wide.topic.y === .08 && !clearL.tall.slot, '透明背景：不抠像，话题在上方、宽 80%，名牌在画面下面、比原来大，人不缩');
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'clear' })).status, 200, '已经是透明背景：再点不用确认');
    // 名牌、话题的字体：服务从系统字体集里取出兰亭黑特粗、翩翩体粗那一款（这台电脑没有就 404）
    for (const name of ['lantinghei', 'hanzipen', 'hannotate']) {
      const font = await fetch(`${t.base}/font/${name}`), body = Buffer.from(await font.arrayBuffer());
      assert.ok(font.status === 404 || (font.status === 200 && /^font\/(otf|ttf)$/.test(font.headers.get('content-type')) && ['OTTO', '\0\x01\0\0', 'true'].includes(body.toString('latin1', 0, 4)) && body.length > 1e6), `${name}：${font.status} ${body.length}`);
    }
    assert.equal((await fetch(`${t.base}/font/xingkai`)).status, 404, '不认识的字体名');
    for (const gone of ['pony', 'stage', 'ball', 'pixel']) assert.equal((await t.post({ action: 'look', op: 'theme', value: gone })).status, 400, `${gone} 删了`);
    await writeFile(path.join(t.sceneDir, 'noir-tall.jpg'), Buffer.from('jpg'));
    assert.equal((await fetch(`${t.base}/scene/noir-tall.jpg`)).status, 200, '黑白的场景素材也给');
    assert.equal((await fetch(`${t.base}/scene/stage-tall-front.png`)).status, 404, '不给前景的桌子图');
    // 场景补光：背景页量出来的光只转给 OBS，不报错（这里没连 OBS）
    assert.equal((await t.post({ action: 'light', lr: .5, lg: .2, lb: .9, rr: .1, rg: .3, rb: 1, amb: .4 })).status, 200);
    // 上电视：开了状态里有两台电视的位置（竖屏、横屏），人的那一块让给电视；关了回去；电视机图从 /scene/tv.png 给
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'tv' })).status, 200);   // 上电视是滤镜里的一格，不单独开关
    const tv = t.app.snapshot().tv;
    assert.ok(tv?.tall?.top?.screen && tv?.wide?.bottom?.screen && !!t.app.snapshot().layout?.tall?.plate, '换到上电视：有两台电视的位置，名牌在下面那台底下');
    const bs = tv.tall.bottom.screen, bb = tv.tall.bottom.box;
    assert.ok(bs.x > bb.x && bs.y > bb.y && bs.x + bs.w < bb.x + bb.w && bs.y + bs.h < bb.y + bb.h, '屏幕在电视机里面');
    assert.ok(tv.tall.top.box.y + tv.tall.top.box.h <= tv.tall.bottom.box.y + .02, '上面那台在下面那台上面');
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'mirror' })).status, 200);
    assert.equal(t.app.snapshot().tv, null, '换别的特效：没有电视');
    await writeFile(path.join(t.sceneDir, 'tv.png'), Buffer.from('png'));
    assert.equal((await fetch(`${t.base}/scene/tv.png`)).status, 200);
    // 在线人数图上屏：开、关；位置是画面的几分之几，竖屏横屏各一份，超出画面拉回来；空就回默认
    assert.equal((await t.post({ action: 'crowdboard', on: true })).status, 200);
    assert.equal((await t.post({ action: 'crowdboard', wide: false, box: { x: .9, y: .1, w: .5, h: .2 } })).status, 200);
    assert.deepEqual(t.app.snapshot().settings.crowdBoard, { on: true, tall: { x: .5, y: .1, w: .5, h: .2 } }, '开着，竖屏那份存下，挪回画面里');
    assert.equal((await t.post({ action: 'crowdboard', wide: false, box: { x: 'a' } })).status, 400);
    assert.equal((await t.post({ action: 'crowdboard', wide: false, box: null, on: false })).status, 200);
    assert.deepEqual(t.app.snapshot().settings.crowdBoard, { on: false }, '撤下、回默认');
    const crowd = await (await fetch(`${t.base}/api/crowd`)).json();
    assert.equal(crowd.crowd.series.douyin.length, 61, '直播画面上那张图自己来取人数（十分钟、每十秒一个点）');
    await writeFile(path.join(t.sceneDir, 'night-tall.mp4'), Buffer.from('0123456789'));
    const part = await fetch(`${t.base}/scene/night-tall.mp4`, { headers: { Range: 'bytes=2-5' } });
    assert.deepEqual([part.status, part.headers.get('content-type'), await part.text()], [206, 'video/mp4', '2345'], '视频按段取');
    assert.equal((await fetch(`${t.base}/scene/mirror-wide.jpg`)).status, 404, '没有这张：404');
    assert.equal((await fetch(`${t.base}/scene/..%2Fstudio-session.json`)).status, 404, '只给场景素材');
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'board' })).status, 200);
    assert.notEqual((await t.post({ action: 'look', op: 'theme', value: 'rainbow' })).status, 200);
    assert.equal(t.app.snapshot().settings.theme, 'board');
    assert.equal((await t.post({ action: 'look', op: 'theme', value: 'matrix' }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    assert.equal((await fetch(`${t.base}/theme/room.png`)).status, 404, '这台机器上没有那张底图：404，页面退回暗棕色的底');
  } finally { await t.done(); }
});

test('OBS：摄像头加一层暖黄（颜色校正，只乘暖黄）；已经有了就不再加；没有摄像头不加', async () => {
  let fake = fakeObs({ lens: {} }), t = await linked(fake);
  try {
    for (let i = 0; i < 50 && !fake.filters.length; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(fake.filters, [{ filterName: WARM.name, filterKind: 'color_filter_v2', filterSettings: { color_multiply: 0xFFA8E3FF } }], '默认 #ffe3a8（比以前的 #fff1d0 黄）');
    for (let i = 0; i < 50 && !t.obs.status().warm; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(t.obs.status().warm, '#ffe3a8', '直播台知道现在是什么色调');
    await t.obs.tint('#FFD585');
    assert.equal(fake.filters[0].filterSettings.color_multiply, 0xFF85D5FF, '自己选的颜色按 OBS 的写法（0xAABBGGRR）写进那一层');
    assert.equal(t.obs.status().warm, '#ffd585');
    await assert.rejects(t.obs.tint('red'), /颜色不对/);
    assert.equal(fake.sent.find(([type]) => type === 'CreateSourceFilter')[1].sourceName, '摄像头');
    await rounds(fake, 3, '再过几轮也不重复加');
    assert.equal(fake.sent.filter(([x, d]) => x === 'CreateSourceFilter' && d.filterKind !== 'shader_filter').length, 1);   // 着色器那几层另算（这台假 OBS 没装插件）
  } finally { await t.done(); }
  fake = fakeObs({ lens: { filters: [{ filterName: WARM.name, filterSettings: { color_multiply: 0xFFD0F1FF } }] } }); t = await linked(fake);
  try { await rounds(fake, 2, '已经有了不再加'); assert.ok(!fake.sent.some(([x, d]) => x === 'CreateSourceFilter' && d.filterKind !== 'shader_filter'), '已经有了不再加'); assert.equal(t.obs.status().warm, '#fff1d0', '主播调过的颜色照读'); } finally { await t.done(); }
  fake = fakeObs(); t = await linked(fake);
  try { await rounds(fake, 1, '没有摄像头的 OBS 也问过一轮'); assert.ok(!fake.asked.includes('GetSourceFilterList'), '没有摄像头不加'); } finally { await t.done(); }
});

test('主播自己写的话题存盘：重启服务后还在画面上；撤下以后再重启就没有了', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-pin-')), dataFile = path.join(dir, 's.json');
  const start = async () => ({ app: await createApp({ dataFile, transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }) }) });
  try {
    let t = await start();
    await new Promise(r => t.app.server.listen(0, '127.0.0.1', r));
    const post = body => fetch(`http://127.0.0.1:${t.app.server.address().port}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
    assert.equal((await post({ action: 'write', where: 'topic', text: '人生长恨水长东' })).status, 200);
    await t.app.close();
    t = await start();
    assert.deepEqual(t.app.snapshot().pin, { id: null, platform: 'host', text: '人生长恨水长东' }, '重启以后还在');
    await new Promise(r => t.app.server.listen(0, '127.0.0.1', r));
    const post2 = body => fetch(`http://127.0.0.1:${t.app.server.address().port}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
    assert.equal((await post2({ action: 'stack', op: 'clear' })).status, 200);
    await t.app.close();
    t = await start();
    assert.equal(t.app.snapshot().pin, null, '撤下以后再重启就没有了');
    await t.app.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('话题没有默认的：旧存档里旧版自动接话说过的话不会再上画面', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-open-')), dataFile = path.join(dir, 's.json');
  await writeFile(dataFile, JSON.stringify({ version: 2, turns: [{ id: 'h1', role: 'cupcat', text: '上一场的那句话', at: Date.now() - 5 * 60 * 1000 }] }));
  const app = await createApp({ dataFile, transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }) });
  try { const snap = app.snapshot(); assert.equal(snap.pin, null); assert.equal('opening' in snap, false); assert.deepEqual(snap.turns, []); }
  finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('上屏：从信息流里挑一句观众发言打到画面上，只带平台和内容、不带昵称；撤下就清掉；平板不能挑', async () => {
  const t = await boot();
  const source = body => fetch(`${t.base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: false, ...body }) }).then(r => r.json());
  try {
    await source({ room: { id: '900', title: '甲' }, messages: [] });
    await source({ platform: 'xiaohongshu', room: { id: 'x1', title: '丙' }, messages: [{ externalId: 'x9', uid: 'u9', author: '路过的人', text: '三十五岁转行还来得及吗', kind: 'chat' }] });
    assert.equal(t.app.snapshot().pin, null);
    const record = (await (await fetch(`${t.base}/api/feed`)).json()).records.find(r => r.kind === 'chat');

    assert.equal((await t.post({ action: 'stack', op: 'add', id: record.id })).status, 200);
    assert.deepEqual(t.app.snapshot().pin, { id: record.id, platform: 'xiaohongshu', author: '路过的人', text: '三十五岁转行还来得及吗' }, '观众发言上屏带上用户名');

    // 页面只能传编号：编号对不上就不认，屏幕上原来那句不动
    const bad = await t.post({ action: 'stack', op: 'add', id: 'no-such', text: '随便写的' });
    assert.notEqual(bad.status, 200); assert.equal(t.app.snapshot().pin.id, record.id);
    assert.equal((await t.post({ action: 'stack', op: 'add', id: record.id }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);

    assert.equal((await t.post({ action: 'stack', op: 'clear' })).status, 200);
    assert.equal(t.app.snapshot().pin, null);
  } finally { await t.done(); }
});

test('上屏是一摞（不分提问和回答两块）：一条条往后叠，同一条不重复；单独撤下哪条都行；全撤；平板不能动', async () => {
  const t = await boot();
  const source = body => fetch(`${t.base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: false, ...body }) }).then(r => r.json());
  try {
    await source({ room: { id: '900', title: '甲' }, messages: [] });
    await source({ platform: 'bilibili', room: { id: 'b1', title: '乙' }, messages: [{ externalId: 'q1', uid: 'u1', author: '提问的', text: '大厂裁员怎么办', kind: 'chat' }, { externalId: 'q2', uid: 'u2', author: '回答的', text: '先攒半年存款', kind: 'chat' }, { externalId: 'q3', uid: 'u3', author: '又一个', text: '换个问题', kind: 'chat' }] });
    const recs = (await (await fetch(`${t.base}/api/feed`)).json()).records, id = text => recs.find(r => r.text === text).id;
    const texts = () => t.app.snapshot().stack.map(x => x.text);
    assert.deepEqual(t.app.snapshot().stack, []);
    for (const text of ['大厂裁员怎么办', '先攒半年存款', '换个问题']) assert.equal((await t.post({ action: 'stack', op: 'add', id: id(text) })).status, 200);
    assert.deepEqual(texts(), ['大厂裁员怎么办', '先攒半年存款', '换个问题'], '往后叠');
    // 拖到「朗读」那一半（read: true）：放上去就念这一条；没带的不念
    const aloud = () => t.app.snapshot().stack.map(x => !!(x.making || x.tts));
    assert.deepEqual(aloud(), [false, false, false], '没带 read 的不念');
    await t.post({ action: 'stack', op: 'add', id: id('换个问题'), read: true });
    assert.deepEqual(aloud(), [false, false, true], '带 read 的放上去就念');
    await t.post({ action: 'stack', op: 'replace', key: t.app.snapshot().stack[0].key, id: id('大厂裁员怎么办'), read: true });
    assert.deepEqual([texts(), aloud()], [['大厂裁员怎么办', '先攒半年存款', '换个问题'], [true, false, false]], '替换也一样；同一时间只念一条');
    await t.post({ action: 'stack', op: 'clear' });
    for (const text of ['大厂裁员怎么办', '先攒半年存款', '换个问题']) await t.post({ action: 'stack', op: 'add', id: id(text) });
    const first = t.app.snapshot().stack[0];
    assert.deepEqual({ ...first, key: 'k' }, { key: 'k', id: id('大厂裁员怎么办'), kind: 'chat', platform: 'bilibili', author: '提问的', text: '大厂裁员怎么办' });
    assert.equal(t.app.snapshot().pin.text, '换个问题', '旧的 pin 是最后那条（平板、旧页面用）');
    assert.deepEqual(t.app.snapshot().aired.sort(), ['bilibili|又一个', 'bilibili|回答的', 'bilibili|提问的'], '上过屏的人记着');
    await t.post({ action: 'stack', op: 'add', id: id('大厂裁员怎么办') });
    assert.deepEqual(texts(), ['先攒半年存款', '换个问题', '大厂裁员怎么办'], '同一条再上屏：挪到最后，不重复');
    assert.equal((await t.post({ action: 'write', where: 'topic', text: '我自己说一句' })).status, 200);
    assert.deepEqual(texts().at(-1), '我自己说一句', '主播写的也接在后面');
    assert.equal((await t.post({ action: 'stack', op: 'drop', id: id('换个问题') })).status, 200);
    assert.deepEqual(texts(), ['先攒半年存款', '大厂裁员怎么办', '我自己说一句'], '按信息流的编号撤下那一条');
    await t.post({ action: 'stack', op: 'drop', key: t.app.snapshot().stack[0].key });
    assert.deepEqual(texts(), ['大厂裁员怎么办', '我自己说一句'], '按屏上的编号撤下那一条，别的不动');
    // 拖到已有的那一条上是替换：新的顶在它的位置上
    assert.equal((await t.post({ action: 'stack', op: 'replace', key: t.app.snapshot().stack[0].key, id: id('换个问题') })).status, 200);
    assert.deepEqual(texts(), ['换个问题', '我自己说一句'], '替换：位置不变');
    await t.post({ action: 'stack', op: 'replace', key: 'no-such', id: id('先攒半年存款') });
    assert.deepEqual(texts(), ['换个问题', '我自己说一句', '先攒半年存款'], '要替换的那条已经不在了：接在后面');
    await t.post({ action: 'stack', op: 'replace', key: t.app.snapshot().stack[1].key, id: id('换个问题') });
    assert.deepEqual(texts(), ['换个问题', '先攒半年存款'], '拿屏上已有的一条去替换别的：不留两份');
    await t.post({ action: 'stack', op: 'drop', key: t.app.snapshot().stack[0].key });
    // 改字：字换掉，谁说的不变
    const top = t.app.snapshot().stack.at(-1);
    assert.equal((await t.post({ action: 'stack', op: 'edit', key: top.key, text: '先攒一年存款' })).status, 200);
    assert.deepEqual([t.app.snapshot().stack.at(-1).text, t.app.snapshot().stack.at(-1).author, t.app.snapshot().stack.at(-1).key], ['先攒一年存款', '回答的', top.key], '改字只改字');
    assert.notEqual((await t.post({ action: 'stack', op: 'edit', key: top.key, text: '  ' })).status, 200, '改成空的不行');
    // 写话题的那一层报来每一条的上下边：快照里只留屏上还在的
    assert.equal((await t.post({ action: 'stackboxes', boxes: [{ key: top.key, top: .1, bottom: .2 }, { key: 'gone', top: .2, bottom: .3 }, { key: 3 }] })).status, 200);
    assert.deepEqual(t.app.snapshot().stackBoxes, [{ key: top.key, top: .1, bottom: .2 }], '只留屏上还在的那几条');
    // 写话题那一层说最后一条下面放不下了：不让再叠，替换照样可以；撤下一条以后（那一层还没重报）不算满
    await t.post({ action: 'stackboxes', boxes: t.app.snapshot().stack.map((x, i) => ({ key: x.key, top: .1 + i * .4, bottom: .5 + i * .4 })), free: .02, need: .1 });
    assert.equal(t.app.snapshot().stackFull, true, '满了');
    assert.notEqual((await t.post({ action: 'stack', op: 'add', id: id('大厂裁员怎么办') })).status, 200, '满了不能新添');
    assert.notEqual((await t.post({ action: 'write', where: 'topic', text: '再写一句' })).status, 200, '自己写的也不行');
    assert.equal((await t.post({ action: 'stack', op: 'replace', key: t.app.snapshot().stack[0].key, id: id('大厂裁员怎么办') })).status, 200, '替换可以');
    assert.equal(t.app.snapshot().stackFull, false, '屏上换了一条，那一层还没重报：不算满');
    await t.post({ action: 'write', where: 'topic', text: '我自己说一句' });
    assert.equal((await t.post({ action: 'stack', op: 'add', id: id('先攒半年存款') }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    assert.notEqual((await t.post({ action: 'stack', op: 'add', id: 'no-such' })).status, 200);
    assert.notEqual((await t.post({ action: 'stack', op: 'what' })).status, 200);
    assert.equal((await t.post({ action: 'stack', op: 'clear' })).status, 200);
    assert.deepEqual([t.app.snapshot().stack, t.app.snapshot().pin], [[], null], '全撤');
    assert.equal('reply' in t.app.snapshot() || 'thanked' in t.app.snapshot(), false, '不再分话题和回答');
  } finally { await t.done(); }
});

test('关摄像头：把摄像头挪到画布下面去，不停掉那一项；读不到设备列表时只挪（放开设备见下一条）；再开就挪回原处；摄像头没接上时说没接上', async () => {
  const fake = fakeObs({ camOn: true, lens: {} }), t = await linked(fake);
  const moves = () => fake.sent.filter(a => a[0] === 'SetSceneItemTransform').map(a => a[1]);
  try {
    assert.equal(t.obs.status().camera, 'on');
    await t.obs.set('camera', false);
    assert.deepEqual(moves(), [{ sceneName: '直播', sceneItemId: 7, sceneItemTransform: { positionY: 11920 } }]);
    assert.equal(t.obs.status().camera, 'off');
    await t.obs.set('camera', false);                                                               // 已经关着：不再挪
    assert.equal(moves().length, 1);
    await t.obs.set('camera', true);
    assert.equal(moves().at(-1).sceneItemTransform.positionY, 1920); assert.equal(t.obs.status().camera, 'on');
    // 那一项一直开着、滤镜没人动：摄像头不停，就不会从 USB 上掉线；不动滤镜，抠像插件就不会崩
    // 一连上时后台给摄像头补的那几层（暖黄、数字边缘、调色……）不算，开关摄像头本身不碰别的滤镜（读不到设备列表就不放开设备、不关抠像）
    const made = new Set(fake.sent.filter(([x]) => x === 'CreateSourceFilter').map(([, d]) => d.filterName));
    assert.ok(!fake.sent.some(([x, d]) => x === 'SetSceneItemEnabled' || (/Filter/.test(x) && x !== 'GetSourceFilterList' && !made.has(d.filterName))), '开关摄像头不停掉那一项、不动它的滤镜（只有一连上时加的那几层）');
    assert.ok(!fake.sent.some(([x, d]) => x === 'SetInputSettings' && d.inputName === '摄像头'), '读不到设备列表：不清空设备');
  } finally { await t.done(); }
  // 服务重启时摄像头正藏着：认得出来是关着的
  const hidden = fakeObs({ camOn: true, lens: { y: 11920 } }), h = await linked(hidden);
  try { assert.equal(h.obs.status().camera, 'off'); } finally { await h.done(); }
  // 有人在 OBS 里把那一项关了：算关着，点开的时候顺手打开
  const shut = fakeObs({ camOn: true, lens: { enabled: false } }), u = await linked(shut);
  try { assert.equal(u.obs.status().camera, 'off'); await u.obs.set('camera', true); assert.equal(u.obs.status().camera, 'on'); } finally { await u.done(); }
  const gone = fakeObs({ camOn: true, lens: { width: 0 } }), g = await linked(gone);
  try { assert.equal(g.obs.status().camera, 'missing'); } finally { await g.done(); }
  const none = fakeObs({ camOn: true }), n = await linked(none);
  try { assert.equal(n.obs.status().camera, 'none'); await assert.rejects(n.obs.set('camera', false), /没有摄像头/); } finally { await n.done(); }
});

// 关摄像头连设备也放开：摄像头关着就不该还连着，灯也该灭
test('关摄像头：人挪出画面、关苹果抠像、把设备清空（相机放开、灯灭）；开的时候接回同一台，出了画面再开抠像、放回人；关着时选别的摄像头只记下来', async () => {
  const devices = [{ itemName: '罗技', itemValue: 'cam-1', itemEnabled: true }, { itemName: 'OsmoAction5pro', itemValue: 'cam-2', itemEnabled: true }];
  const lens = { devices, device: 'cam-1', deviceName: '罗技', events: [], lag: 40, next: 1920, filters: [{ filterName: '去掉背景（苹果）', filterKind: 'mac_vision_filter', filterEnabled: true }, { filterName: '暖黄补光', filterKind: 'color_filter_v2', filterEnabled: true }] };
  const prefsStore = memorySetting();
  const fake = fakeObs({ camOn: true, lens }), t = await linked(fake, { settle: FAST, prefsStore });
  const camSets = () => fake.sent.filter(([x, d]) => x === 'SetInputSettings' && d.inputName === '摄像头').map(([, d]) => d.inputSettings.device);
  try {
    for (let i = 0; i < 50 && !t.obs.status().cameras; i++) await new Promise(r => setTimeout(r, 10));
    await t.obs.set('camera', false);
    assert.deepEqual(camSets(), [''], '关：设备清空，相机放开');
    assert.equal(fake.filters[0].filterEnabled, false, '清空之前先关苹果抠像');
    assert.equal(fake.filters[1].filterEnabled, true, '暖黄不动');
    assert.deepEqual(prefsStore.value.__released, { id: 'cam-1', name: '罗技', filters: ['去掉背景（苹果）'] }, '用的哪台、关了哪些抠像记在本机');
    assert.deepEqual([t.obs.status().camera, t.obs.status().device], ['off', 'cam-1'], '关着；直播台上的下拉还显示原来那台');
    await assert.rejects(t.obs.reopen(), /摄像头关着/, '关着时不重接');
    await t.obs.pick('cam-2');
    assert.deepEqual(camSets(), [''], '关着时选别的：只记下来，不去连');
    await t.obs.set('camera', true);
    assert.deepEqual(camSets(), ['', 'cam-2'], '开：接上选好的那台');
    for (let i = 0; i < 60 && !fake.filters[0].filterEnabled; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(fake.filters[0].filterEnabled, true, '出了画面再开抠像');
    assert.equal(t.obs.status().camera, 'on', '人放回画面');
    assert.equal(prefsStore.value.__released, undefined, '开了就不再记着“关着”');
  } finally { await t.done(); }
});

test('自己写：主播打一句话题顶到屏幕上、不带出处；撤下就空着；不会自动生图；平板都不能做', async () => {
  const t = await boot();
  try {
    assert.notEqual((await t.post({ action: 'write', text: '  ' })).status, 200);
    assert.equal((await t.post({ action: 'write', text: '今天聊聊裁员' }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    assert.equal(t.app.snapshot().pin, null);                                      // 刚开场：话题是空的
    assert.equal((await t.post({ action: 'write', text: ' 今天聊聊裁员 ' })).status, 200);
    assert.deepEqual(t.app.snapshot().pin, { id: null, platform: 'host', text: '今天聊聊裁员' });
    assert.ok(!JSON.stringify(t.app.state().turns).includes('裁员'));                               // 不进对话存档
    for (const op of ['paint', 'image', 'revert']) assert.notEqual((await t.post({ action: 'art', op, prompt: '图' })).status, 200, `生图（${op}）去掉了`);
    assert.equal('backdrop' in t.app.snapshot(), false, '状态里没有背景图');
    assert.equal((await fetch(`${t.base}/backdrop/a1.png`)).status, 404);
    assert.equal((await t.post({ action: 'stack', op: 'clear' })).status, 200);
    assert.equal(t.app.snapshot().pin, null);

    // 顶上的标题和话题下面那一行：有默认标题，能改、能写空，跟着设置存盘；不碰屏幕上的话题
    assert.deepEqual([t.app.snapshot().settings.title, t.app.snapshot().settings.line], ['今晚聊点什么……', '']);
    assert.equal((await t.post({ action: 'write', where: 'title', text: ' 今晚只聊钱 ' })).status, 200);
    assert.equal((await t.post({ action: 'write', where: 'line', text: '感谢各位的小心心' })).status, 200);
    assert.deepEqual([t.app.snapshot().settings.title, t.app.snapshot().settings.line, t.app.snapshot().pin], ['今晚只聊钱', '感谢各位的小心心', null]);
    assert.deepEqual([t.app.state().settings.title, t.app.state().settings.line], ['今晚只聊钱', '感谢各位的小心心']);
    assert.equal((await t.post({ action: 'write', where: 'line', text: '' })).status, 200);
    assert.equal(t.app.snapshot().settings.line, '');
    assert.notEqual((await t.post({ action: 'write', where: 'nowhere', text: 'x' })).status, 200);
    assert.equal((await t.post({ action: 'write', where: 'title', text: 'x' }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
  } finally { await t.done(); }
});

test('摄像头没画面、可设备已经插回 USB：让 OBS 把设备原样重设一遍接起来；设备不在就不折腾 OBS', async () => {
  for (const [there, times] of [[true, 1], [false, 0]]) {
    const fake = fakeObs({ camOn: true, lens: { width: 0 } }), asked = [];
    const t = await linked(fake, { present: async name => { asked.push(name); return there; } });
    try {
      await until(() => t.obs.status().camera === 'missing' && asked.length, '看出摄像头没画面、问过设备在不在');
      await rounds(fake, 1, '设备在就重设一遍，不在不折腾');
      assert.equal(t.obs.status().camera, 'missing'); assert.deepEqual(asked, ['罗技']);
      const sets = fake.sent.filter(a => a[0] === 'SetInputSettings');
      assert.equal(sets.length, times);
      if (times) assert.deepEqual(sets[0][1], { inputName: '摄像头', inputSettings: { device: 'cam-1' }, overlay: true });
    } finally { await t.done(); }
  }
});

test('OBS 里的背景页面没连过来：让 OBS 把指向本机 /wall 的浏览器来源重新加载；别的来源不碰', async () => {
  const fake = fakeObs({ camOn: true }), t = await linked(fake);
  try {
    await t.obs.reloadPages('/wall?');
    assert.deepEqual(fake.sent.filter(a => a[0] === 'PressInputPropertiesButton').map(a => a[1]), [{ inputName: '话题', propertyName: 'refreshnocache' }]);
  } finally { await t.done(); }
});

test('礼物上屏：把“感谢 谁 送的 什么”接在屏上那一摞后面，带昵称（勾了不写用户名时用 anonText）；脸下面那一行不动；单独撤下；平板不能点', async () => {
  const t = await boot();
  const source = body => fetch(`${t.base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: false, ...body }) }).then(r => r.json());
  try {
    await source({ room: { id: '900', title: '甲' }, messages: [{ externalId: 'g1', uid: 'u1', author: '热心大哥', kind: 'gift', gift: '小心心', count: 3, value: 1 }] });
    const gift = (await (await fetch(`${t.base}/api/feed`)).json()).records.find(r => r.kind === 'gift');
    assert.ok(gift, '信息流里有这条礼物');
    assert.equal((await t.post({ action: 'stack', op: 'add', gift: gift.id }, t.tablet, { Cookie: 'cupcat_key=k3y4tablet' })).status, 403);
    assert.notEqual((await t.post({ action: 'stack', op: 'add', gift: 'no-such' })).status, 200);
    await t.post({ action: 'write', where: 'topic', text: '今晚九点还来' });
    assert.equal((await t.post({ action: 'stack', op: 'add', gift: gift.id })).status, 200);
    const line = t.app.snapshot().settings.line, top = t.app.snapshot().stack.at(-1);
    assert.deepEqual([{ ...top, key: 'k' }, t.app.snapshot().settings.line], [{ key: 'k', id: gift.id, kind: 'gift', platform: 'douyin', text: '感谢 热心大哥 送的 小心心 ×3', anonText: '感谢 这位朋友 送的 小心心 ×3' }, line], '接在后面，脸下面那一行不动');
    assert.equal(t.app.snapshot().stack.length, 2);
    assert.equal((await t.post({ action: 'stack', op: 'drop', gift: gift.id })).status, 200);
    assert.deepEqual(t.app.snapshot().stack.map(x => x.text), ['今晚九点还来'], '撤礼物不动主播写的那句');
  } finally { await t.done(); }
});

// 选麦克风：和摄像头一样能选用哪个
test('OBS：读出麦克风来源能选的设备（“默认”写成系统默认）和现在用的哪个；选了就换那个来源的设备；没接着的不换；能静音；接收器拔了看得出来', async () => {
  const mics = [{ itemName: '默认', itemValue: 'default', itemEnabled: true }, { itemName: 'Wireless Mic Rx', itemValue: 'dji-rx', itemEnabled: true }, { itemName: 'Logitech Webcam C925e', itemValue: 'logi', itemEnabled: true }];
  const fake = fakeObs({ lens: { devices: [{ itemName: '罗技', itemValue: 'cam-1', itemEnabled: true }], mics } }), t = await linked(fake);
  try {
    for (let i = 0; i < 200 && !t.obs.status().mics; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual([t.obs.status().mics.map(m => m.name), t.obs.status().mic], [['系统默认', 'Wireless Mic Rx', 'Logitech Webcam C925e'], 'default']);
    await t.obs.pickMic('dji-rx');
    assert.deepEqual([fake.sent.find(([x, d]) => x === 'SetInputSettings' && d.inputName === '麦克风')?.[1].inputSettings, t.obs.status().mic], [{ device_id: 'dji-rx' }, 'dji-rx'], '只换设备，别的不动');
    await assert.rejects(t.obs.pickMic('gone'), /没接着/);
    // 静音、接收器在不在
    assert.deepEqual([t.obs.status().micMuted, t.obs.status().micHere], [false, true]);
    await t.obs.micMute(true);
    assert.deepEqual([fake.sent.find(([x, d]) => x === 'SetInputMute' && d.inputName === '麦克风')?.[1].inputMuted, t.obs.status().micMuted], [true, true], '静音');
    await t.obs.micMute(false); assert.equal(t.obs.status().micMuted, false);
    mics.splice(1, 1);   // 接收器拔了：OBS 的列表里没有它了
    for (let i = 0; i < 400 && t.obs.status().micHere !== false; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(t.obs.status().micHere, false, '选的那个设备不在了');
  } finally { await t.done(); }
});

test('OBS：订了音量表就把麦克风那一项的峰值（各声道取最大）报出来，别的输入不算；不要波形就不订', async () => {
  const levels = [], fake = fakeObs({ lens: { devices: [], mics: [{ itemName: '默认', itemValue: 'default', itemEnabled: true }] } });
  const t = await linked(fake, { onMeter: v => levels.push(v) });
  try {
    fake.emit('InputVolumeMeters', { inputs: [{ inputName: '话题', inputLevelsMul: [[0.9, 0.9, 0.9]] }, { inputName: '麦克风', inputLevelsMul: [[0.1, 0.2, 0.3], [0.1, 0.35, 0.4]] }] });
    assert.deepEqual(levels, [0.35]);
  } finally { await t.done(); }
});

test('OBS：同时叫两次开推（直播台点「开始」和转推的两秒一轮撞在一起）只发一个 StartStream', async () => {
  const fake = fakeObs({}), t = await linked(fake);
  try {
    await Promise.all([t.obs.feed('rtmp://127.0.0.1:19350', 'cupcat'), t.obs.feed('rtmp://127.0.0.1:19350', 'cupcat')]);
    assert.equal(fake.sent.filter(([x]) => x === 'StartStream').length, 1, '两个 StartStream 一起进去，OBS 会卡在“在推却一个字节没发”');
  } finally { await t.done(); }
});

test('从字体集里取出一款：表目录照抄、数据接在后面、偏移改对；不是字体集原样返回', () => {
  // 做一个两款的小字体集：每款两张表，第二款的 'name' 表和第一款共用
  const table = (s) => Buffer.from(s, 'latin1');
  const t1 = table('AAAA'), t2 = table('BBBBBB'), t3 = table('CC');
  const head = Buffer.alloc(12 + 8), faceAt = [20, 20 + 44];
  head.write('ttcf', 0, 'latin1'); head.writeUInt32BE(0x10000, 4); head.writeUInt32BE(2, 8); head.writeUInt32BE(faceAt[0], 12); head.writeUInt32BE(faceAt[1], 16);
  const dataAt = 20 + 44 * 2, offs = { t1: dataAt, t2: dataAt + 4, t3: dataAt + 12 };
  const face = (recs) => { const b = Buffer.alloc(44); b.write('OTTO', 0, 'latin1'); b.writeUInt16BE(2, 4); recs.forEach(([tag, off, len], i) => { b.write(tag, 12 + 16 * i, 'latin1'); b.writeUInt32BE(off, 12 + 16 * i + 8); b.writeUInt32BE(len, 12 + 16 * i + 12); }); return b; };
  const ttc = Buffer.concat([head, face([['cmap', offs.t1, 4], ['name', offs.t2, 6]]), face([['cmap', offs.t3, 2], ['name', offs.t2, 6]]), t1, Buffer.alloc(0), t2, Buffer.alloc(2), t3]);
  const one = ttcFace(ttc, 1);
  assert.equal(one.toString('latin1', 0, 4), 'OTTO');
  const rec = i => ({ tag: one.toString('latin1', 12 + 16 * i, 16 + 16 * i), off: one.readUInt32BE(12 + 16 * i + 8), len: one.readUInt32BE(12 + 16 * i + 12) });
  assert.deepEqual([rec(0), rec(1)].map(r => [r.tag, one.toString('latin1', r.off, r.off + r.len)]), [['cmap', 'CC'], ['name', 'BBBBBB']]);
  assert.equal(rec(1).off % 4, 0, '4 字节对齐');
  assert.throws(() => ttcFace(ttc, 2));
  const plain = Buffer.from('OTTO....');
  assert.equal(ttcFace(plain, 0), plain);
});

// 账号汇总的“同一个视频”（各平台的同一个视频数据汇在一起）：有没认过的视频就交给 Agent（这里换成假的），
// 按它给的分组存对照表；它给错的（不认识的编号、一组里同一平台两条、漏掉的）照规矩改正；认过的不再问；出错保留原表、写明原因。封面只代取平台的图片地址。
test('账号汇总：Agent 认同一个视频；封面代取只认平台的图', async () => {
  const asked = [], reviews = []; let answer = '', review = '{"merge":[]}';
  const t = await boot(() => ({ status: () => ({ connected: false }), close() {} }), { matcher: async prompt => { if (!prompt.includes('新视频：')) { reviews.push(prompt); if (review) return review; const l = /(G\d+):\n  douyin:9 /.exec(prompt)?.[1]; return JSON.stringify({ merge: l ? [['xiaohongshu:5', l]] : [] }); } asked.push(prompt); if (answer instanceof Error) throw answer; return answer; } });
  try {
    const now = Date.now(), v = (id, title, ago) => ({ id, title, at: now - ago * 3600e3, play: 10, dur: 70 });
    const push = stats => fetch(`${t.base}/api/accounts/stats`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ stats }) });
    answer = '```json\n{"groups":[["douyin:1","bilibili:b1","douyin:2","nobody:9"],["xiaohongshu:5"]]}\n```';
    await push({ douyin: { fans: 1, videos: [v('douyin:1', '周末去山里露营', 5), v('douyin:2', '别的', 50)] }, bilibili: { fans: 1, videos: [v('bilibili:b1', '周末去山里露营', 4)] }, xiaohongshu: { fans: 1, videos: [v('xiaohongshu:5', '王小明', 3)] } });
    // 机器忙时认视频要好几秒：等到认完（不再跑）为止，最多 15 秒
    let s; for (let i = 0; i < 300; i++) { await new Promise(r => setTimeout(r, 50)); s = await (await fetch(`${t.base}/api/accounts/stats`)).json(); if (s.groups.length && !s.match.running) break; }
    assert.equal(asked.length, 1); assert.match(asked[0], /douyin:1 \| 抖音 \| .* \| 70秒 \| 周末去山里露营/);
    assert.deepEqual(s.groups.map(g => [...g].sort()), [['bilibili:b1', 'douyin:1', 'douyin:2'], ['xiaohongshu:5']], '同一平台重发的也收进同一组；不认识的编号丢掉');
    assert.deepEqual([...s.judged].sort(), ['bilibili:b1', 'douyin:1', 'douyin:2', 'xiaohongshu:5']);
    assert.deepEqual(s.latest.douyin.videos.map(v => v.id).sort(), ['douyin:1', 'douyin:2'], '视频从档案里给');
    // 以后只读最近一个月：新读回来的按编号更新进档案，早的留着；新视频增量认，带上它附近已经认好的组，Agent 说并进哪一组
    answer = '{"groups":[["G0","xiaohongshu:6"]]}';
    await push({ douyin: { fans: 2, videos: [{ ...v('douyin:1', '周末去山里露营', 5), play: 99 }] }, xiaohongshu: { fans: 1, videos: [v('xiaohongshu:6', '周末去山里露营', 2)] } });
    for (let i = 0; i < 300; i++) { await new Promise(r => setTimeout(r, 50)); s = await (await fetch(`${t.base}/api/accounts/stats`)).json(); if (s.judged.length === 5 && !s.match.running) break; }
    assert.equal(asked.length, 2); assert.match(asked[1], /已经认好的组：\nG0:\n  (douyin|bilibili):/); assert.match(asked[1], /新视频：\nxiaohongshu:6 \|/); assert.doesNotMatch(asked[1].split('新视频：')[1], /douyin:1/);
    assert.deepEqual(s.groups.map(g => [...g].sort()), [['bilibili:b1', 'douyin:1', 'douyin:2', 'xiaohongshu:6'], ['xiaohongshu:5']], '新的小红书并进 Agent 说的 G0');
    assert.equal(s.latest.douyin.videos.find(x => x.id === 'douyin:1').play, 99, '档案里按编号更新');
    assert.equal(s.latest.douyin.videos.length, 2, '这次没读到的 douyin:2 留在档案里');
    assert.equal((await (await fetch(`${t.base}/api/accounts/match`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{}' })).json()).groups.length, 2);
    assert.equal(asked.length, 2, '都认过了就不再问');
    // 复查：只有一个平台的组，前后 36 小时里有缺这个平台的组，就单独问 Agent 一次；它说并进哪组就并
    assert.ok(reviews.some(x => /单独的视频/.test(x)), `有单独的视频就复查：${reviews.length} ${JSON.stringify(s.groups)} ${s.match.error}`);
    review = null; answer = '{"groups":[["douyin:9"]]}';
    await push({ douyin: { fans: 2, videos: [v('douyin:9', '别的视频', 1)] } });
    for (let i = 0; i < 300; i++) { await new Promise(r => setTimeout(r, 50)); s = await (await fetch(`${t.base}/api/accounts/stats`)).json(); if (s.judged.length === 6 && !s.match.running) break; }
    assert.ok(s.groups.some(g => g.includes('xiaohongshu:5') && g.includes('douyin:9')), `复查后单独的小红书并进了 Agent 说的那组：${JSON.stringify(s.groups)}`);
    assert.ok(!s.groups.some(g => g.length === 1 && g[0] === 'xiaohongshu:5'), '原来单独那组没了');
    answer = new Error('没登录');
    const failed = await (await fetch(`${t.base}/api/accounts/match`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{"force":true}' })).json();
    assert.deepEqual([failed.groups.length, /认视频没成：没登录/.test(failed.error)], [2, true], '出错保留原表、写明原因');
    for (const u of ['http://i1.hdslb.com/a.jpg', 'https://evil.example.com/a.jpg', 'https://i1.hdslb.com.evil.com/a.jpg', 'file:///etc/passwd'])
      assert.equal((await fetch(`${t.base}/api/accounts/cover?u=${encodeURIComponent(u)}`)).status, 400, u);
  } finally { await t.done(); }
});

// 认视频用哪个 Agent 在设置里选，命令行能自己写：命令模板，{prompt} 当参数、没写就从标准输入喂
test('Agent 命令模板：拆命令、两种喂提示的办法、设置的存取和试一下', { skip: IS_WIN && '对话没支持 Windows' }, async () => {
  const { splitCommand, runAgentCommand } = await import('../platform/agent/agents.mjs');
  assert.deepEqual(splitCommand('claude -p --tools "" --x \'a b\' c\\ d'), ['claude', '-p', '--tools', '', '--x', 'a b', 'c d']);
  assert.throws(() => splitCommand('a "b'), /引号/);
  const echo = `node -e "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log('IN:'+t+'|ARG:'+(process.argv[1]||'')))"`;
  assert.equal((await runAgentCommand(echo, '你好')).trim(), 'IN:你好|ARG:', '没写 {prompt}：从标准输入喂');
  assert.equal((await runAgentCommand(`${echo} {prompt}`, '你好')).trim(), 'IN:|ARG:你好', '写了 {prompt}：当参数');
  await assert.rejects(runAgentCommand('no-such-agent-xyz', 'x'), /找不到命令 no-such-agent-xyz/);
  const t = await boot(() => ({ status: () => ({ connected: false }), close() {} }));
  try {
    const post = (p, b) => fetch(`${t.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(b) }).then(r => r.json());
    let a = await (await fetch(`${t.base}/api/agents`)).json();
    assert.deepEqual(a.agents.map(x => x.id), ['claude', 'codex', 'antigravity']);
    assert.match(a.agents.find(x => x.id === 'antigravity').command, /\{prompt\}/);
    a = await post('/api/agents', { custom: [{ id: 'mine', name: '我的', command: `node -e "console.log('{\\"ok\\":true}')"` }], overrides: { codex: 'codex exec --foo' } });
    assert.deepEqual([a.agents.length, a.agents.find(x => x.id === 'codex').command], [4, 'codex exec --foo']);
    assert.deepEqual(await post('/api/agents/test', { id: 'mine' }).then(r => r.ok), true, '自己加的 Agent 能试');
    a = await post('/api/agents', { overrides: { codex: null }, custom: [] });
    assert.deepEqual([a.agents.length, a.agents.find(x => x.id === 'codex').command], [3, 'codex exec --skip-git-repo-check --sandbox read-only'], '恢复默认');
    assert.equal((await lanFetch(`${t.tablet}/api/agents`, { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 404, '平板拿不到');
  } finally { await t.done(); }
});
