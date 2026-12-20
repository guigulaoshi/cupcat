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
