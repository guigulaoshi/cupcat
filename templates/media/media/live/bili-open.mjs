// B站直播开放平台（open-live.bilibili.com）官方长连客户端：收弹幕、礼物、醒目留言（SC）、大航海、点赞。
// 凭据（accessKeyId、accessKeySecret、appId、主播身份码 code）只存在本机钥匙目录的 bili-live-open.json（common/paths.mjs 的 secret，0600，不进 Git、不进快照），绝不回传给页面或写日志。
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { inflateSync, brotliDecompressSync } from 'node:zlib';
import path from 'node:path';
import { renameRetry } from '../lib/portable.mjs';

const API_HOST = 'https://live-open.biliapi.com';
const OP_HEARTBEAT = 2, OP_HEARTBEAT_REPLY = 3, OP_MESSAGE = 5, OP_AUTH = 7, OP_AUTH_REPLY = 8;
const GUARD_NAMES = { 1: '总督', 2: '提督', 3: '舰长' };

// 按 B站直播开放平台规范生成 HMAC-SHA256 请求头
export function signHeaders({ accessKeyId, accessKeySecret, body = '', timestamp = Math.floor(Date.now() / 1000), nonce = randomUUID() }) {
  const md5 = createHash('md5').update(String(body), 'utf8').digest('hex');
  const signed = [
    ['x-bili-accesskeyid', String(accessKeyId)],
    ['x-bili-content-md5', md5],
    ['x-bili-signature-method', 'HMAC-SHA256'],
    ['x-bili-signature-nonce', String(nonce)],
    ['x-bili-signature-version', '1.0'],
    ['x-bili-timestamp', String(timestamp)],
  ];
  const raw = signed.map(([k, v]) => `${k}:${v}`).join('\n');
  const auth = createHmac('sha256', String(accessKeySecret)).update(raw, 'utf8').digest('hex');
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...Object.fromEntries(signed),
    Authorization: auth,
  };
}

// 打包 B站直播长连二进制帧（16 字节大端头 + payload）
export function encodePacket(op, body = '', { ver = 0, seq = 1 } = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  const buf = Buffer.allocUnsafe(16 + payload.length);
  buf.writeUInt32BE(16 + payload.length, 0);
  buf.writeUInt16BE(16, 4);
  buf.writeUInt16BE(ver, 6);
  buf.writeUInt32BE(op, 8);
  buf.writeUInt32BE(seq, 12);
  payload.copy(buf, 16);
  return buf;
}

// 解包 B站直播长连二进制帧，支持 ver=0 明文、ver=2 zlib 压缩、ver=3 brotli 压缩及粘包
export function decodePackets(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const out = [];
  let offset = 0;
  while (offset + 16 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const ver = buf.readUInt16BE(offset + 6);
    const op = buf.readUInt32BE(offset + 8);
    const seq = buf.readUInt32BE(offset + 12);
    if (len < 16 || headerLen < 16 || offset + len > buf.length) break;
    const body = buf.subarray(offset + headerLen, offset + len);
    if (op === OP_MESSAGE && ver === 2) out.push(...decodePackets(inflateSync(body)));
    else if (op === OP_MESSAGE && ver === 3) out.push(...decodePackets(brotliDecompressSync(body)));
    else out.push({ op, ver, seq, body });
    offset += len;
  }
  return out;
}

// 把开放平台推来的单条 JSON 事件转成自媒体 ingestAudience 认的格式
export function parseEvent(payload, now = Date.now()) {
  if (!payload || typeof payload !== 'object') return [];
  const cmd = String(payload.cmd || ''), d = payload.data || {};
  const ts = Number(d.timestamp), at = Number.isFinite(ts) && ts > 0 ? (ts > 1e12 ? ts : ts * 1000) : now;
  const uid = String(d.open_id || d.uid || d.user_info?.open_id || d.user_info?.uid || '');
  const author = String(d.uname || d.user_info?.uname || '');
  const id = String(d.msg_id || '');

  if (cmd === 'LIVE_OPEN_PLATFORM_DM') {
    const text = String(d.msg || '').trim();
    if (!text) return [];
    return [{ externalId: id ? `bili-open-${id}` : '', kind: 'chat', uid, author, text, at }];
  }
  if (cmd === 'LIVE_OPEN_PLATFORM_SEND_GIFT') {
    const gift = String(d.gift_name || '').trim();
    if (!author || !gift) return [];
    const count = Math.max(1, Math.round(Number(d.gift_num) || 1));
    // 开放平台 price 单位是金瓜子（1000 = 1 元）；自媒体 value 单位是一毛钱（0.1 元）
    const value = d.paid ? Math.max(0, Math.round((Number(d.price) || 0) / 100)) : 0;
    return [{ externalId: id ? `bili-open-gift-${id}` : '', kind: 'gift', uid, author, gift, count, value, at }];
  }
  if (cmd === 'LIVE_OPEN_PLATFORM_SUPER_CHAT') {
    const out = [];
    const value = Math.max(0, Math.round((Number(d.rmb) || 0) * 10));
    if (author) out.push({ externalId: id ? `bili-open-sc-gift-${id}` : '', kind: 'gift', uid, author, gift: '醒目留言', count: 1, value, at });
    const text = String(d.message || '').trim();
    if (text) out.push({ externalId: id ? `bili-open-sc-${id}` : '', kind: 'chat', uid, author, text, at });
    return out;
  }
  if (cmd === 'LIVE_OPEN_PLATFORM_GUARD') {
    const gift = GUARD_NAMES[Number(d.guard_level)] || '大航海';
    if (!author) return [];
    const count = Math.max(1, Math.round(Number(d.guard_num) || 1));
    const value = Math.max(0, Math.round((Number(d.price) || 0) / 100));
    return [{ externalId: id ? `bili-open-guard-${id}` : '', kind: 'gift', uid, author, gift, count, value, at }];
  }
  if (cmd === 'LIVE_OPEN_PLATFORM_LIKE') {
    return [{ externalId: id ? `bili-open-like-${id}` : '', kind: 'like', uid, author, at }];
  }
  if (cmd === 'LIVE_OPEN_PLATFORM_LIVE_ROOM_ENTER') {
    return [{ externalId: id ? `bili-open-enter-${id}` : '', kind: 'enter', uid, author, at }];
  }
  return [];
}

export function createBiliOpen({
  file,
  onMessage = () => {},
  onStatus = () => {},
  fetchImpl = fetch,
  WebSocketImpl = globalThis.WebSocket,
  wsHeartbeatMs = 25000,
  appHeartbeatMs = 20000,
} = {}) {
  let cfg = { accessKeyId: '', accessKeySecret: '', appId: 0, code: '' };
  let loadPromise = null;
  let state = 'idle';   // idle | connecting | connected | error
  let gameApp = 0, error = '', gameId = '', roomId = '', anchor = '', connectedAt = 0;
  let ws = null, wsTimer = null, appTimer = null, seq = 1, stopping = false;
  let run = 0;   // 每次开始、停止换一个号：等 B站回话时又停了、又重开了，回来的那一次作废

  function load() {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      if (!file) return cfg;
      try {
        const j = JSON.parse(await readFile(file, 'utf8'));
        cfg = {
          accessKeyId: String(j?.accessKeyId || '').trim(),
          accessKeySecret: String(j?.accessKeySecret || '').trim(),
          appId: Number.isFinite(Number(j?.appId)) && Number(j?.appId) > 0 ? Math.round(Number(j.appId)) : 0,
          code: String(j?.code || '').trim(),
        };
      } catch { /* 还没建文件 */ }
      return cfg;
    })();
    return loadPromise;
  }

  async function save(patch = {}) {
    await load();
    const next = { ...cfg };
    if (typeof patch.accessKeyId === 'string' && patch.accessKeyId.trim()) next.accessKeyId = patch.accessKeyId.trim();
    if (typeof patch.accessKeySecret === 'string' && patch.accessKeySecret.trim()) next.accessKeySecret = patch.accessKeySecret.trim();
    if (patch.appId !== undefined) {
      const n = Number(patch.appId);
      next.appId = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    }
    if (typeof patch.code === 'string') next.code = patch.code.trim();
    cfg = next;
    if (file) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
      await renameRetry(tmp, file);
    }
    onStatus(status());
    return status();
  }

  function status() {
    return {
      hasKey: !!(cfg.accessKeyId && cfg.accessKeySecret),
      appId: cfg.appId || 0,
      hasCode: !!cfg.code,
      configured: !!(cfg.accessKeyId && cfg.accessKeySecret && cfg.appId > 0 && cfg.code),
      state,
      roomId,
      anchor,
      error,
      connectedAt,
    };
  }

  async function post(endpoint, bodyObj) {
    const body = JSON.stringify(bodyObj);
    const headers = signHeaders({ accessKeyId: cfg.accessKeyId, accessKeySecret: cfg.accessKeySecret, body });
    let r;
    try {
      r = await fetchImpl(`${API_HOST}${endpoint}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? '连接 B站开放平台超时，请检查网络' : '连不上 B站开放平台，请检查网络');
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.code !== 0) throw new Error(j.message || `B站开放平台返回 ${j.code ?? r.status}`);
    return j.data || {};
  }

  function clearTimers() {
    if (wsTimer) { clearInterval(wsTimer); wsTimer = null; }
    if (appTimer) { clearInterval(appTimer); appTimer = null; }
  }

  async function endGame(id, appId) {
    if (!id || !appId || !cfg.accessKeyId || !cfg.accessKeySecret) return;
    try { await post('/v2/app/end', { app_id: appId, game_id: id }); } catch { /* 结束失败忽略 */ }
  }

  async function teardown() {
    clearTimers();
    // 结束场次用开场时的 App ID：连着的时候设置里可能改过
    const oldWs = ws, oldGame = gameId, oldApp = gameApp;
    ws = null; gameId = ''; connectedAt = 0;
    if (oldWs) { try { oldWs.close(); } catch { /* 忽略 */ } }
    await endGame(oldGame, oldApp);
  }

  async function stop(reason = '') {
    const my = ++run;
    stopping = true;
    await teardown();
    if (my !== run) return status();   // 收尾的工夫又开始了，别把新的标成停了
    state = 'idle'; error = reason;
    onStatus(status());
    return status();
  }

  async function start() {
    await load();
    if (!cfg.accessKeyId || !cfg.accessKeySecret) throw new Error('还没有 B站直播开放平台密钥');
    if (!(cfg.appId > 0)) throw new Error('请先填 B站直播开放平台的 App ID');
    if (!cfg.code) throw new Error('请先填 B站主播身份码');
    if (!WebSocketImpl) throw new Error('当前环境不支持 WebSocket');

    const my = ++run, appId = cfg.appId;
    stopping = true;
    await teardown();
    if (my !== run) return status();
    stopping = false;
    state = 'connecting'; error = '';
    onStatus(status());

    let data;
    try {
      data = await post('/v2/app/start', { code: cfg.code, app_id: appId });
    } catch (e) {
      if (my !== run) return status();
      state = 'error'; error = e.message;
      onStatus(status());
      throw e;
    }

    const gid = String(data.game_info?.game_id || '');
    if (my !== run) { await endGame(gid, appId); return status(); }
    const wssLinks = data.websocket_info?.wss_link || [];
    const authBody = String(data.websocket_info?.auth_body || '');
    const anchorInfo = data.anchor_info || {};
    if (!gid || !wssLinks.length || !authBody) {
      state = 'error'; error = 'B站开放平台返回缺少长连信息';
      onStatus(status());
      throw new Error(error);
    }

    gameId = gid; gameApp = appId;
    roomId = String(anchorInfo.room_id || '');
    anchor = String(anchorInfo.uname || '');

    const sock = new WebSocketImpl(wssLinks[0]);
    sock.binaryType = 'arraybuffer';
    ws = sock;

    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      sock.send(encodePacket(OP_AUTH, authBody, { ver: 0, seq: seq++ }));
    });

    sock.addEventListener('message', async ev => {
      if (ws !== sock) return;
      let raw;
      if (ev.data instanceof ArrayBuffer) raw = Buffer.from(ev.data);
      else if (Buffer.isBuffer(ev.data)) raw = ev.data;
      else if (ev.data && typeof ev.data.arrayBuffer === 'function') raw = Buffer.from(await ev.data.arrayBuffer());
      else return;
      let packets;
      try { packets = decodePackets(raw); } catch { return; }
      for (const pkt of packets) {
        if (pkt.op === OP_AUTH_REPLY) {
          let reply = {};
          try { reply = JSON.parse(pkt.body.toString('utf8')); } catch { /* 忽略 */ }
          if (reply.code === 0 || reply.code === undefined) {
            state = 'connected'; error = ''; connectedAt = Date.now();
            clearTimers();
            wsTimer = setInterval(() => {
              if (ws === sock && sock.readyState === 1) sock.send(encodePacket(OP_HEARTBEAT, '', { ver: 0, seq: seq++ }));
            }, wsHeartbeatMs);
            appTimer = setInterval(() => {
              if (ws !== sock || !gameId) return;
              void post('/v2/app/heartbeat', { game_id: gameId }).then(() => {
                if (ws === sock && error.startsWith('心跳失败')) { error = ''; onStatus(status()); }
              }, e => {
                if (ws !== sock) return;
                error = `心跳失败：${e.message}`;
                onStatus(status());
              });
            }, appHeartbeatMs);
            onStatus(status());
          } else {
            state = 'error'; error = `长连鉴权失败（${reply.code}）`;
            onStatus(status());
          }
        } else if (pkt.op === OP_HEARTBEAT_REPLY) {
          // 长连心跳回包，正常忽略
        } else if (pkt.op === OP_MESSAGE) {
          let payload;
          try { payload = JSON.parse(pkt.body.toString('utf8')); } catch { continue; }
          if (payload.cmd === 'LIVE_OPEN_PLATFORM_INTERACTION_END') {
            void stop('B站已结束本次开放平台推送');
            return;
          }
          const messages = parseEvent(payload);
          if (messages.length) onMessage({ room: { id: roomId || 'open', title: anchor ? `${anchor}的直播间` : '' }, messages });
        }
      }
    });

    sock.addEventListener('error', () => {
      if (ws !== sock || stopping) return;
      state = 'error'; error = 'B站开放平台长连出错';
      onStatus(status());
    });

    sock.addEventListener('close', () => {
      if (ws !== sock) return;
      clearTimers();
      ws = null;
      if (!stopping) {
        state = error ? 'error' : 'idle';
        connectedAt = 0;
        onStatus(status());
      }
    });

    return status();
  }

  // 启动时静默把磁盘上的配置读进内存，不自动连（等主播需要时点连接）
  void load();

  return { load, save, status, start, stop };
}
