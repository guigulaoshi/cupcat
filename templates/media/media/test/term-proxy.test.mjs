// 主入口的 /term/ 转发：去掉 /term 原样转给对话服务、带上它的口令；改东西的请求只认同一个来源发的；对话服务没起来回 503。
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createTermProxy } from '../platform/term-proxy.mjs';

test('/term/ 转给对话服务，别的来源的改动请求挡住', async () => {
  const seen = [];
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { seen.push([req.method, req.url, req.headers.authorization, b]); res.writeHead(200, { 'Content-Security-Policy': 'frame-ancestors http://127.0.0.1:*' }); res.end('好'); }); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  let up = true;
  const proxy = createTermProxy({ termInfo: async () => (up ? { port: fake.address().port, token: 'a'.repeat(48) } : null) });
  const main = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(r => main.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${main.address().port}`;
  try {
    const page = await fetch(`${base}/term/chat?id=p:x`);
    assert.deepEqual([page.status, await page.text(), page.headers.get('content-security-policy')], [200, '好', "frame-ancestors 'self'"]);
    const same = await fetch(`${base}/term/api/agent/send?id=p:x`, { method: 'POST', headers: { Origin: base }, body: '{"text":"你好"}' });
    assert.equal(same.status, 200);
    const evil = await fetch(`${base}/term/api/agent/send?id=p:x`, { method: 'POST', headers: { Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(evil.status, 403);
    assert.deepEqual(seen, [['GET', '/chat?id=p:x', `Bearer ${'a'.repeat(48)}`, ''], ['POST', '/api/agent/send?id=p:x', `Bearer ${'a'.repeat(48)}`, '{"text":"你好"}']]);
    up = false;
    assert.equal((await fetch(`${base}/term/chat?id=p:x`)).status, 503);
  } finally { main.close(); fake.close(); }
});

test('对话服务回到一半断了：对方也断开，不当成正常收完', async () => {
  const fake = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: 1\n\n', () => res.destroy()); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const proxy = createTermProxy({ termInfo: async () => ({ port: fake.address().port, token: 'x' }) });
  const main = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(r => main.listen(0, '127.0.0.1', r));
  try {
    const whole = await new Promise((done, no) => http.get({ host: '127.0.0.1', port: main.address().port, path: '/term/api/agent/stream' }, r => { r.on('error', () => {}); r.on('close', () => done(r.complete)); r.resume(); }).on('error', no));
    assert.equal(whole, false);
  } finally { main.closeAllConnections(); main.close(); fake.closeAllConnections(); fake.close(); }
});
