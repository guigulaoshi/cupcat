// 试用版（前端）转发口：页面从工作树给；改数据的请求拦下，不转给正在用的服务
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

test('只看不改：POST、PUT、DELETE 一律 403，页面照给', { timeout: 20000 }, async () => {
  const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address(); await new Promise(r => s.close(r));
  const p = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'staging-web.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((ok, no) => { p.stdout.once('data', ok); p.once('exit', no); });
    const at = `http://127.0.0.1:${port}`;
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const r = await fetch(`${at}/api/agents/save`, { method, headers: { 'X-Cupcat': '1' } });
      assert.equal(r.status, 403, method);
      assert.ok((await r.json()).error);
    }
    const page = await fetch(`${at}/accounts`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
  } finally { p.kill(); }
});
