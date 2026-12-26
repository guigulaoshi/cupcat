// 平台目录（platform/）自成一块：只引自己目录里的和 node 自带的，不引直播、剪辑、管理这些 App 和自媒体别处的代码；Agent 模块（platform/agent/）也只引自己目录里的；总入口拿得到要用的东西。
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const platform = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'platform');

// dir 里的代码引了 dir 外面的什么（node 自带的不算）
async function outside(dir) {
  const files = [];
  const walk = async d => { for (const e of await readdir(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) await walk(f); else if (/\.(mjs|js)$/.test(e.name)) files.push(f); } };
  await walk(dir);
  const out = [];
  for (const f of files) {
    for (const [, spec] of (await readFile(f, 'utf8')).matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
      if (spec.startsWith('node:')) continue;
      const to = path.resolve(path.dirname(f), spec);
      if (!spec.startsWith('.') || !to.startsWith(dir + path.sep)) out.push(`${path.relative(dir, f)} → ${spec}`);
    }
  }
  return out;
}

test('platform/ 不引外面的代码，platform/agent/ 只引自己的', async () => {
  assert.deepEqual(await outside(platform), []);
  assert.deepEqual(await outside(path.join(platform, 'agent')), []);
});

test('总入口拿得到要用的', async () => {
  const m = await import('../platform/agent/index.mjs');
  for (const k of ['createAgents', 'createAgentHost', 'createSession', 'createUsage', 'phaseOf', 'createContexts', 'parseLog', 'handoffText', 'jsonFrom']) assert.equal(typeof m[k], 'function', k);
});

test('静态页文件没了：回一句通用的 500，不把带本机路径的原始报错回给外面', async () => {
  const { createPlatform } = await import('../platform/server.mjs');
  const root = path.join(platform, '没有这个目录');
  const { server } = createPlatform({ devices: {}, term: () => {}, root, pages: { '/x': 'x.html' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const was = console.error; console.error = () => {};
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/x`);
    assert.equal(r.status, 500);
    const j = await r.json();
    assert.equal(j.error, '服务出错了');
    assert.doesNotMatch(JSON.stringify(j), /没有这个目录|ENOENT/);
  } finally { console.error = was; server.close(); }
});

test('程序出错的英文原文不回给外面：记日志、回一句通用的；中文写的原样回；请求体是 null 当空的；编码坏的网址回 400', async () => {
  const { createPlatform } = await import('../platform/server.mjs');
  const apps = [async ({ url, send, body }) => {
    if (url.pathname === '/boom') throw new TypeError("Cannot read properties of null (reading 'x')");
    if (url.pathname === '/caught') { send(503, { error: 'database is locked', list: [] }); return true; }
    if (url.pathname === '/said') throw new Error('还在直播');
    if (url.pathname === '/body') { send(200, { got: (await body()).x ?? '空' }); return true; }
    if (url.pathname.startsWith('/lives/')) { send(200, { id: decodeURIComponent(url.pathname.slice(7)) }); return true; }
    return false;
  }];
  const { server } = createPlatform({ devices: {}, term: () => {}, root: platform, apps });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const logged = [], was = console.error; console.error = (...a) => logged.push(a.map(String).join(' '));
  const ask = async (p, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'X-Cupcat': '1' }, body }); return [r.status, await r.json()]; };
  try {
    assert.deepEqual(await ask('/boom'), [500, { error: '服务出错了' }]);
    assert.deepEqual(await ask('/caught'), [503, { error: '服务出错了', list: [] }]);
    assert.ok(logged.some(l => l.includes('Cannot read properties')) && logged.some(l => l.includes('database is locked')), '原文记进日志');
    assert.deepEqual(await ask('/said'), [400, { error: '还在直播' }]);
    assert.deepEqual(await ask('/body', 'null'), [200, { got: '空' }]);
    assert.deepEqual(await ask('/lives/%E0%A4%A'), [400, { error: '请求地址无效' }]);
    assert.deepEqual(await ask(`/lives/${encodeURIComponent('甲')}`), [200, { id: '甲' }]);
  } finally { console.error = was; server.close(); }
});
