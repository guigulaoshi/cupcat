// 设置清单（common/prefs.mjs）和服务状态（platform/services.mjs）：设置页照清单画各 Tab 的设置，只收清单里有的；后台页看服务在不在
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createPrefs } from '../common/prefs.mjs';
import { createServices } from '../platform/services.mjs';
import { memorySetting } from '../common/settings.mjs';

const call = async (h, method, body) => { let out; const send = (status, b) => { out = { status, ...b }; }; const hit = await h.handle({ req: { method }, url: new URL('http://x/api/prefs'), send, body: async () => body }); return hit ? out : null; };

test('设置清单：各部分登记的设置项列出来、没存过是默认值；改了存在这个部分自己那一份，清单外的键和值不收', async () => {
  // 测试自己造一份登记表：一个部分登记一项设置
  const registries = [{ name: 'manage', prefs: [{ key: 'collect', label: '多久一次', options: [[0, '不'], [1, '每小时'], [3, '每 3 小时'], [6, '每 6 小时']], default: 3 }] }, { name: 'live' }];
  const stores = {}, prefs = createPrefs({ registries, store: part => (stores[part] ||= memorySetting()) });
  const first = await call(prefs, 'GET');
  const collect = first.list.find(p => p.part === 'manage' && p.key === 'collect');
  assert.equal(collect.value, 3, '没存过是默认值');
  assert.ok(first.list.every(p => registries.some(r => r.name === p.part)), '每一项都归一个部分');
  assert.equal((await call(prefs, 'POST', { part: 'manage', key: 'collect', value: 6 })).values.manage.collect, 6);
  assert.deepEqual(stores.manage.value, { collect: 6 }, '存在 settings/manage');
  assert.equal((await call(prefs, 'POST', { part: 'manage', key: 'collect', value: 5 })).status, 400, '选项外的值不收');
  assert.equal((await call(prefs, 'POST', { part: 'manage', key: 'nope', value: 1 })).status, 404, '清单外的键不收');
  assert.equal((await call(prefs, 'POST', { part: 'live', key: 'collect', value: 1 })).status, 404, '别的部分没有这一项');
  assert.equal((await call(prefs, 'GET')).values.manage.collect, 6, '再读还是改过的');
  await stores.manage.write({ collect: 'x' });
  assert.equal((await call(prefs, 'GET')).values.manage.collect, 3, '库里是认不得的值就用默认');
});

const inGit = () => { try { execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' }); return true; } catch { return false; } };

test('服务状态：这个服务自己的端口和提交，旁边的服务问一下端口；平时不开的标出来', async () => {
  const other = http.createServer((q, r) => r.end('ok'));
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  try {
    const s = createServices({ dir: process.cwd(), port: () => 4319, checks: [{ name: '在的', port: other.address().port }, { name: '不在的', port: 9, optional: true }, { name: 'OBS', up: () => false }] });
    const v = await s.view();
    assert.equal(v.port, 4319);
    // 下载 zip 解开的（没有 .git）拿不到提交号，不算错
    if (inGit()) assert.match(v.commit?.hash || '', /^[0-9a-f]{7,}$/);
    assert.deepEqual(v.services.map(x => [x.name, x.up, x.optional]), [['在的', true, false], ['不在的', false, true], ['OBS', false, false]]);
  } finally { other.close(); }
});

test('设置清单：同一个部分同时改两项，两项都留下', async () => {
  const reg = [{ name: 'p', prefs: [{ key: 'a', label: 'A', options: [[1, '一'], [2, '二']], default: 1 }, { key: 'b', label: 'B', options: [[1, '一'], [2, '二']], default: 1 }] }];
  let saved = {};
  // 读到的是叫读那一刻的样子，等测试放行才回：两项同时改时两次读都拿到改之前的（不排队的话后写的会盖掉先写的）
  let open; const gate = new Promise(r => { open = r; });
  const slow = { read: async () => { const now = { ...saved }; await gate; return now; }, write: async v => { saved = v; } };
  const prefs = createPrefs({ registries: reg, store: () => slow });
  const both = Promise.all([prefs.set({ part: 'p', key: 'a', value: 2 }), prefs.set({ part: 'p', key: 'b', value: 2 })]);
  await new Promise(r => setImmediate(r));   // 两项都已经开始改（排队的那项还在排）：这才放行读
  open();
  await both;
  assert.deepEqual(saved, { a: 2, b: 2 });
});

test('插件和模型清单：模型清单读不了，插件照样列出来，另说哪里不对', async () => {
  const { createPluginsList } = await import('../edit/plugins-list.mjs');
  const r = await createPluginsList({ scan: async () => ({ plugins: [{ id: 'x', name: '某插件', version: '1' }], broken: [] }), models: async () => { throw new Error('模型清单不对'); } }).list();
  assert.deepEqual([r.plugins.map(p => p.name), r.models, r.error], [['某插件'], [], '模型清单不对']);
});
