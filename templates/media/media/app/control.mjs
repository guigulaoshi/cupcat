// Agent 操作网页的接口：只听本机 127.0.0.1:4349，要口令；口令每次启动新换一个，
// 和端口一起写在应用数据目录的 control.json（只有本机这个用户读得到）。命令行 bin/page.mjs 读这个文件来调：
// POST 任意路径，Authorization: Bearer <口令>，正文是 JSON（最大 8 MB），回 JSON；结果里有 error 就回 400。
// 试用版的 CatBox 应用和测试用 CUPCAT_CONTROL_PORT（0 是让系统挑一个空端口）、CUPCAT_CONTROL_FILE 换一个端口和文件，免得撞上正式版。
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import path from 'node:path';
import { renameRetrySync, svcPort } from '../lib/portable.mjs';
import { CONTROL_DIR, logError } from './paths.mjs';

export function startControl(handle) {
  const asked = process.env.CUPCAT_CONTROL_PORT, port = asked != null && asked !== '' && Number.isInteger(Number(asked)) ? Number(asked) : svcPort(4349);
  const file = process.env.CUPCAT_CONTROL_FILE || path.join(CONTROL_DIR, 'control.json');
  const token = randomBytes(24).toString('hex');
  const ok = got => { const a = Buffer.from(String(got || '')), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };
  const server = http.createServer((req, res) => {
    const send = (status, value) => { const text = JSON.stringify(value ?? {}); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' }); res.end(text); };
    if (req.method !== 'POST') return send(405, { error: '只收 POST' });
    if (!ok(/^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1])) return send(401, { error: '口令不对' });
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 8 << 20) { req.destroy(); return; } chunks.push(c); });
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(400, { error: '正文不是 JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: '正文要是一个对象' });
      let out;
      try { out = await handle(body); } catch (e) { out = { error: e.message }; }
      send(out && out.error ? 400 : 200, out);
    });
  });
  // collect 读多个平台可能超过 Node 默认 5 分钟 requestTimeout，禁掉服务端整请求超时
  server.requestTimeout = 0;
  // 端口被占着（另一个自媒体开着）：这一次就没有 Agent 接口
  server.on('error', e => logError(`Agent 接口开不了（端口 ${port}）`, e));
  server.listen(port, '127.0.0.1', () => {
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(tmp, JSON.stringify({ port: server.address().port, token }), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameRetrySync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      logError(`写不了 Agent 接口的口令文件 ${file}`, e);
    }
  });
  return server;
}
