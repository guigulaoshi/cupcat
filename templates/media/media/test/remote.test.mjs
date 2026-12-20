import './isolate.mjs';
// 从局域网进来能调哪些地址（common/remote.mjs）：各部分登记的每一个地址（老地址、新地址都算），在局域网入口上分别带平板、手机的钥匙各打一遍 GET 和 POST，清单外的一律不给
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, registries } from '../server.mjs';
import { phoneTls } from '../edit/phone.mjs';
import { remoteRules, REMOTE } from '../common/remote.mjs';
import { newAddress, oldAddress } from '../platform/registry.mjs';

const ask = (mod, url, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = mod.request(url, { method, headers: { ...headers, ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-Cupcat': '1' } : {}) }, rejectUnauthorized: false }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  // 挂住不回（进到了推送这类长连接）也算拿得到
  req.setTimeout(3000, () => { req.destroy(); resolve(0); });
  req.on('error', e => (req.destroyed ? resolve(0) : reject(e))); req.end(method === 'POST' ? '{}' : undefined);
});
const TABLET = 'k3y4tablet', PHONE = 'c'.repeat(40);

test('局域网入口：各部分登记的地址，清单外的从平板、手机进来都不给', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'remote-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: TABLET, phoneKey: PHONE, phoneCert: await phoneTls(dir) });
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const site = `https://127.0.0.1:${app.site.address().port}`;
  const ok = remoteRules();
  // 以 / 结尾的是一类地址：拿一个具体的代它
  const concrete = p => (p !== '/' && p.endsWith('/') ? `${p}x` : p);
  const olds = [...new Set(registries.flatMap(r => [...r.api, ...r.pages]).map(concrete))];
  const addrs = [...new Set([...olds, ...registries.flatMap(r => r.api.map(p => newAddress(r.name, concrete(p))).filter(Boolean))])];
  const entrances = [
    ['tablet', https, site, { Cookie: `cupcat_key=${TABLET}` }],
    ['phone', https, site, { Cookie: `cupcat_edit=${PHONE}` }],
  ];
  const leaks = [];
  try {
    for (const [name, mod, base, headers] of entrances) {
      for (const p of addrs) {
        for (const method of ['GET', 'POST']) {
          // 清单里的地址真会做事，这里不打（清单本身见下一条测试）；新地址照它的老地址算
          const old = oldAddress(registries, p) || p;
          if (ok(name, method, old) || (name === 'tablet' && /^\/puppet\//.test(old))) continue;
          const status = await ask(mod, base + p, { method, headers });
          if (status < 400 || status === 405) leaks.push(`${name} ${method} ${p} → ${status}`);
        }
      }
    }
    assert.deepEqual(leaks, [], '清单外的地址从局域网拿得到');
  } finally { await app.close(); }
});

test('局域网入口的清单：平板只看面板和推送；手机只管剪辑；两边都碰不到设置、数据库、后台和直播控制以外的写', () => {
  const ok = remoteRules();
  for (const p of ['/api/prefs', '/api/services', '/api/db/query', '/api/db/tables', '/api/backup/run', '/api/skills', '/api/tools', '/api/phone/links', '/api/platforms', '/admin', '/studio', '/accounts', '/edit']) {
    for (const e of Object.keys(REMOTE)) for (const m of ['GET', 'POST']) assert.equal(ok(e, m, p), false, `${e} ${m} ${p}`);
  }
  assert.equal(ok('tablet', 'GET', '/'), true);
  assert.equal(ok('tablet', 'POST', '/api/control'), true);
  assert.equal(ok('phone', 'POST', '/api/control'), false);
  assert.equal(ok('phone', 'GET', '/m/edit'), true);
  assert.equal(ok('tablet', 'GET', '/m/edit'), false);
  // 终端只给手机钥匙；手机直播的 iPad 页没有了，/pad/ 下面谁都进不去
  assert.equal(ok('phone', 'GET', '/term/term'), true); assert.equal(ok('phone', 'GET', '/term/chat'), true); assert.equal(ok('phone', 'POST', '/term/api/agent/answer'), true); assert.equal(ok('tablet', 'POST', '/term/api/agent/send'), false); assert.equal(ok('tablet', 'GET', '/term/term'), false);
  for (const e of Object.keys(REMOTE)) for (const p of ['/pad/', '/pad/screen', '/pad/api/app', '/term/api/sessions']) assert.equal(ok(e, 'GET', p), false, `${e} ${p}`);
  assert.equal(ok('nope', 'GET', '/'), false);
});
