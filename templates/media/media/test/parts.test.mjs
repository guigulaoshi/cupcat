// 服务按部分分开：直播、剪辑、管理三个部分只引公共部分（剪辑还能引剪辑），公共部分不引任何部分；
// 每个页面、数据表、设置键、接口都正好归一个部分；每个接口的新地址（/api/<部分>/…）和老地址回的一样。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, registries } from '../server.mjs';
import { newAddress, oldAddress, ownerOf, matches } from '../platform/registry.mjs';

const skill = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARTS = ['live', 'edit', 'manage'];

test('每个部分只引公共部分（剪辑部分另外能引 templates/vibecut/engine），公共部分不引任何部分', async () => {
  const bad = [];
  for (const dir of ['common', ...PARTS]) {
    for (const name of (await readdir(path.join(skill, dir))).filter(n => n.endsWith('.mjs'))) {
      const src = await readFile(path.join(skill, dir, name), 'utf8');
      for (const [, spec] of src.matchAll(/(?:from\s+|import\()\s*['"](\.\.?\/[^'"]+)['"]/g)) {
        const target = path.relative(skill, path.resolve(skill, dir, spec)).split(path.sep)[0];
        const ok = target === dir || target === 'common' || (dir === 'edit' && target === 'vibecut') || !['common', ...PARTS, 'server.mjs'].includes(target);
        if (!ok) bad.push(`${dir}/${name} → ${spec}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('页面、数据表、设置键、app_state 的 namespace 都正好归一个部分', async () => {
  const owners = (field, items) => items.map(x => [x, registries.filter(r => r[field].some(e => matches(e, x))).map(r => r.name)]).filter(([, o]) => o.length !== 1);
  // 服务入口的页面表
  const server = await readFile(path.join(skill, 'server.mjs'), 'utf8');
  const pages = [.../^const pages = \{(.*)\};$/m.exec(server)[1].matchAll(/'([^']+)':/g)].map(m => m[1]);
  assert.ok(pages.length > 30, '读到了页面表');
  assert.deepEqual(owners('pages', pages), [], '页面');
  // 自媒体数据库里建的表
  const schema = await readFile(path.join(skill, '..', 'crawl', 'scripts', 'interaction_store.py'), 'utf8');
  const tables = [...new Set([...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(m => m[1]))];
  assert.ok(tables.length > 10, '读到了建表语句');
  assert.deepEqual(owners('tables', tables), [], '数据表');
  // 设置键（app_state 的 settings）、别的 namespace
  for (const field of ['settings', 'state']) {
    const all = registries.flatMap(r => r[field]);
    assert.equal(new Set(all).size, all.length, `${field} 没有两个部分都登记的`);
  }
  const used = ['agents', 'cameras', 'edit-sessions', 'profile', 'push', 'app', 'studio'];
  assert.deepEqual(owners('settings', used), [], '在用的设置键都有归属');
});

test('接口：每个登记的地址都只归一个部分；新地址换回老地址，老地址不变', () => {
  for (const r of registries) for (const e of r.api) {
    assert.deepEqual(registries.filter(x => x.api.some(y => matches(y, e) || matches(e, y))).map(x => x.name), [r.name], e);
    const fresh = newAddress(r.name, e);
    assert.equal(oldAddress(registries, fresh) || fresh, e, `${fresh} 换回 ${e}`);
    assert.equal(ownerOf(registries, fresh), r.name);
    assert.equal(oldAddress(registries, e), null, `${e} 本身不被改写`);
  }
  assert.equal(newAddress('live', '/api/source'), '/api/live/source');
  assert.equal(newAddress('edit', '/api/edit/chat'), '/api/edit/chat');
  assert.equal(newAddress('manage', '/api/accounts/stats'), '/api/manage/accounts/stats');
});

test('每个 GET 接口新老地址回的一样（状态码、回的字段）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-parts-'));
  const transcriber = { transcribe: async () => '', warm: async () => {}, close() {} };
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber, statusImpl: async () => ({ speech: true }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  // 长连接（状态推送、音量、预览）不试；「文件」页的占用（/api/tools）要数这台电脑上真的目录，不试
  const skip = new Set(['/api/events', '/api/meter', '/api/studio/preview.mjpg', '/api/tools']);
  const get = async p => { const res = await fetch(base + p); const text = await res.text(); let keys = null; try { const j = JSON.parse(text); keys = j && typeof j === 'object' ? Object.keys(j).sort() : typeof j; } catch { keys = text.length; } return { status: res.status, keys }; };
  try {
    let n = 0;
    for (const r of registries) for (const e of r.api) {
      if (e.endsWith('/') || skip.has(e) || newAddress(r.name, e) === e) continue;
      assert.deepEqual(await get(newAddress(r.name, e)), await get(e), `${newAddress(r.name, e)} 和 ${e}`);
      n++;
    }
    assert.ok(n > 15, `试了 ${n} 个`);
    // 带前缀的一串地址各挑一个
    assert.deepEqual(await get('/api/live/lives/没有这一场'), await get('/api/lives/没有这一场'));
    assert.deepEqual(await get('/api/manage/accounts/stats'), await get('/api/accounts/stats'));
    assert.equal((await get('/api/live/没有这个')).status, 404);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});
