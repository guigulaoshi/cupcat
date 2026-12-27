// B站数据读数脚本（collect-bilibili.js）和 B站直播开放平台长连（live/bili-open.mjs）的单元测试
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createHash, createHmac } from 'node:crypto';
import { signHeaders, encodePacket, decodePackets, parseEvent, createBiliOpen } from '../live/bili-open.mjs';
import { createApp } from '../server.mjs';
import { until } from './until.mjs';

const skill = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('collect-bilibili.js 优先走创作中心 /x/web/index/stat 接口，不依赖页面文字', async () => {
  const common = await readFile(path.join(skill, 'app/scripts/collect-common.js'), 'utf8');
  const script = await readFile(path.join(skill, 'app/scripts/collect-bilibili.js'), 'utf8');
  const runGrab = (fakeFetch, pageText = '') => {
    const fn = new Function('document', 'location', 'fetch', `return (async () => {\n${common}\n${script}\nreturn await grab();\n})();`);
    return fn({ body: { innerText: pageText }, querySelectorAll: () => [] }, { host: 'member.bilibili.com', pathname: '/platform/home', href: 'https://member.bilibili.com/platform/home' }, fakeFetch);
  };

  // 1) 同源接口正常时，即便页面改版成空文本也能拿到粉丝和全部 7 项数据
  const r1 = await runGrab(async url => {
    assert.equal(url, '/x/web/index/stat');
    return {
      json: async () => ({
        code: 0,
        data: {
          total_fans: 51772, incr_fans: 18,
          incr_click: 1200, total_click: 880000,
          incr_reply: 30, total_reply: 4500,
          incr_dm: 12, total_dm: 1900,
          inc_like: 85, total_like: 42000,
          inc_share: 9, total_share: 3100,
          inc_fav: 22, total_fav: 15000,
          inc_coin: 14, total_coin: 9200,
        },
      }),
    };
  }, '');
  assert.equal(r1.fans, 51772);
  assert.equal(r1.ready, true);
  assert.equal(r1.stats.length, 7);
  assert.equal(r1.stats[0].label, '播放量');
  assert.equal(r1.stats[0].value, '1200');
  assert.equal(r1.stats[0].note, '累计 880000');
  assert.equal(r1.top[0].label, '今日粉丝数变化');
  assert.equal(r1.top[0].value, '+18');

  // 2) 同源接口失败且页面改版时，兜底走 nav + relation/stat 仍能拿到粉丝数
  const r2 = await runGrab(async url => {
    if (url === '/x/web/index/stat') throw new Error('network');
    if (url.includes('/x/web-interface/nav')) return { json: async () => ({ code: 0, data: { mid: 1000000000000001 } }) };
    if (url.includes('/x/relation/stat?vmid=1000000000000001')) return { json: async () => ({ code: 0, data: { follower: 51775 } }) };
    throw new Error(`unexpected ${url}`);
  }, '');
  assert.equal(r2.fans, 51775);
  assert.equal(r2.ready, true);
});

test('signHeaders 按 B站开放平台规范计算 MD5 与 HMAC-SHA256 签名', () => {
  const body = JSON.stringify({ code: 'TESTCODE', app_id: 12345 });
  const h = signHeaders({ accessKeyId: 'ak-id', accessKeySecret: 'ak-secret', body, timestamp: 1700000000, nonce: 'nonce-1' });
  const md5 = createHash('md5').update(body, 'utf8').digest('hex');
  assert.equal(h['x-bili-content-md5'], md5);
  assert.equal(h['x-bili-accesskeyid'], 'ak-id');
  const expectedRaw = [
    'x-bili-accesskeyid:ak-id',
    `x-bili-content-md5:${md5}`,
    'x-bili-signature-method:HMAC-SHA256',
    'x-bili-signature-nonce:nonce-1',
    'x-bili-signature-version:1.0',
    'x-bili-timestamp:1700000000',
  ].join('\n');
  assert.equal(h.Authorization, createHmac('sha256', 'ak-secret').update(expectedRaw, 'utf8').digest('hex'));
});

test('encodePacket / decodePackets 支持明文帧与 zlib 压缩粘包', () => {
  const p1 = encodePacket(5, { cmd: 'LIVE_OPEN_PLATFORM_DM', data: { msg: '第一条' } });
  const p2 = encodePacket(5, { cmd: 'LIVE_OPEN_PLATFORM_DM', data: { msg: '第二条' } });
  const compressed = encodePacket(5, deflateSync(Buffer.concat([p1, p2])), { ver: 2 });
  const decoded = decodePackets(compressed);
  assert.equal(decoded.length, 2);
  assert.equal(JSON.parse(decoded[0].body.toString('utf8')).data.msg, '第一条');
  assert.equal(JSON.parse(decoded[1].body.toString('utf8')).data.msg, '第二条');
});

test('parseEvent 正确转换弹幕、付费/免费礼物、醒目留言和大航海', () => {
  const dm = parseEvent({ cmd: 'LIVE_OPEN_PLATFORM_DM', data: { msg_id: 'm1', open_id: 'u1', uname: '张三', msg: '你好', timestamp: 1700000000 } });
  assert.deepEqual(dm, [{ externalId: 'bili-open-m1', kind: 'chat', uid: 'u1', author: '张三', text: '你好', at: 1700000000000 }]);

  // 付费礼物：price 1000 金瓜子 = 1 元 = 10（一毛钱）
  const paidGift = parseEvent({ cmd: 'LIVE_OPEN_PLATFORM_SEND_GIFT', data: { msg_id: 'g1', open_id: 'u2', uname: '李四', gift_name: '小花花', gift_num: 3, price: 1000, paid: true, timestamp: 1700000001 } });
  assert.equal(paidGift[0].kind, 'gift');
  assert.equal(paidGift[0].value, 10);
  assert.equal(paidGift[0].count, 3);

  // 免费礼物：value 应为 0
  const freeGift = parseEvent({ cmd: 'LIVE_OPEN_PLATFORM_SEND_GIFT', data: { msg_id: 'g2', open_id: 'u2', uname: '李四', gift_name: '辣条', gift_num: 1, price: 100, paid: false } });
  assert.equal(freeGift[0].value, 0);

  // SC：30 元 → gift value 300 + 一条 chat 弹幕
  const sc = parseEvent({ cmd: 'LIVE_OPEN_PLATFORM_SUPER_CHAT', data: { msg_id: 's1', open_id: 'u3', uname: '王五', rmb: 30, message: '加油！' } });
  assert.equal(sc.length, 2);
  assert.equal(sc[0].kind, 'gift');
  assert.equal(sc[0].value, 300);
  assert.equal(sc[1].kind, 'chat');
  assert.equal(sc[1].text, '加油！');

  // 大航海：舰长 138000 金瓜子 → value 1380
  const guard = parseEvent({ cmd: 'LIVE_OPEN_PLATFORM_GUARD', data: { msg_id: 'gd1', guard_level: 3, guard_num: 1, price: 138000, user_info: { open_id: 'u4', uname: '赵六' } } });
  assert.equal(guard[0].gift, '舰长');
  assert.equal(guard[0].value, 1380);
});

test('createBiliOpen 完整生命周期：保存凭据、鉴权建连、收消息、心跳、关闭释放', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-bili-open-'));
  const file = path.join(dir, 'bili-live-open.json');
  const calls = [], received = [];

  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this.listeners = new Map();
      queueMicrotask(() => this.emit('open', {}));
    }
    addEventListener(type, fn) { (this.listeners.get(type) || this.listeners.set(type, []).get(type)).push(fn); }
    emit(type, ev) { for (const fn of this.listeners.get(type) || []) fn(ev); }
    send(data) {
      this.sent.push(data);
      const pkts = decodePackets(data);
      if (pkts[0]?.op === 7) {
        queueMicrotask(() => {
          this.emit('message', { data: encodePacket(8, { code: 0 }) });
          const dm = encodePacket(5, { cmd: 'LIVE_OPEN_PLATFORM_DM', data: { msg_id: 'dm1', open_id: 'u9', uname: '测试观众', msg: '开放平台弹幕' } });
          this.emit('message', { data: encodePacket(5, deflateSync(dm), { ver: 2 }) });
        });
      }
    }
    close() { this.readyState = 3; this.emit('close', {}); }
  }

  try {
    const client = createBiliOpen({
      file,
      wsHeartbeatMs: 60000,
      appHeartbeatMs: 60000,
      WebSocketImpl: FakeWS,
      onMessage: m => received.push(m),
      fetchImpl: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        if (url.endsWith('/v2/app/start')) {
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                game_info: { game_id: 'game-999' },
                websocket_info: { wss_link: ['wss://fake.bili.test/sub'], auth_body: '{"roomid":2000000002}' },
                anchor_info: { room_id: 2000000002, uname: '示例小主播' },
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ code: 0, data: {} }) };
      },
    });

    const st0 = await client.save({ accessKeyId: 'ak1', accessKeySecret: 'sec1', appId: 123456, code: 'MYCODE' });
    assert.equal(st0.configured, true);
    assert.equal(st0.hasKey, true);
    assert.equal(st0.hasCode, true);
    assert.equal('accessKeySecret' in st0, false);
    if (!IS_WIN) assert.equal((await stat(file)).mode & 0o777, 0o600);   // Windows 没有这套权限位

    await client.start();
    await until(() => client.status().state === 'connected' && received.length === 1, '连上开放平台、收到第一条弹幕');

    assert.equal(client.status().state, 'connected');
    assert.equal(client.status().roomId, '2000000002');
    assert.equal(received.length, 1);
    assert.equal(received[0].messages[0].text, '开放平台弹幕');

    await client.stop();
    assert.equal(client.status().state, 'idle');
    assert.ok(calls.some(c => c.url.endsWith('/v2/app/end') && c.body.game_id === 'game-999'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('/api/bili-open 接口可读写状态且不泄露密钥', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-bili-api-'));
  const transcriber = { transcribe: async () => '', warm: async () => {}, close() {} };
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber, statusImpl: async () => ({ speech: true }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const r0 = await (await fetch(`${base}/api/bili-open`)).json();
    assert.equal(r0.state, 'idle');
    assert.equal(r0.hasKey, false);

    const r1 = await (await fetch(`${base}/api/bili-open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ op: 'save', accessKeyId: 'k1', accessKeySecret: 's1', appId: 88888, code: 'CODE1' }),
    })).json();
    assert.equal(r1.configured, true);
    assert.equal(r1.appId, 88888);
    assert.equal('accessKeySecret' in r1, false);
    assert.equal('code' in r1, false);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('开放平台：等 B站回话时点了停：回来的那一场当场结束，不再连上去', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-bili-stop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const asked = Promise.withResolvers(), reply = Promise.withResolvers(), ended = [];
  let sockets = 0;
  const client = createBiliOpen({
    file: path.join(dir, 'k.json'), WebSocketImpl: class { constructor() { sockets++; } addEventListener() {} close() {} },
    fetchImpl: async (url, init) => {
      if (url.endsWith('/v2/app/start')) { asked.resolve(); await reply.promise; return { ok: true, json: async () => ({ code: 0, data: { game_info: { game_id: 'g1' }, websocket_info: { wss_link: ['wss://fake.test/sub'], auth_body: '{}' }, anchor_info: {} } }) }; }
      if (url.endsWith('/v2/app/end')) ended.push(JSON.parse(init.body).game_id);
      return { ok: true, json: async () => ({ code: 0, data: {} }) };
    },
  });
  await client.save({ accessKeyId: 'a', accessKeySecret: 'b', appId: 1, code: 'c' });
  const going = client.start();
  await asked.promise;
  await client.stop();
  reply.resolve();
  await going;
  assert.equal(sockets, 0);
  assert.deepEqual(ended, ['g1']);
  assert.equal(client.status().state, 'idle');
});
