import './isolate.mjs';
// 配过对的设备（platform/devices.mjs）：一次性配对地址换凭据，带凭据的和本机一样；移除了当场失效；配对只在本机管。
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDevices, deviceName, reachHosts } from '../platform/devices.mjs';
import { phoneTls } from '../edit/phone.mjs';
import { createApp } from '../server.mjs';

function get(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, rejectUnauthorized: false }, res => {
      const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
}

test('配对码用一次就作废、十分钟过期；凭据只存 sha256；移除了就不认', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dev-'));
  let t = 1000;
  const d = createDevices({ file: path.join(dir, 'devices.json'), now: () => t });
  const code = d.newCode();
  assert.match(code, /^[0-9a-f]{18}$/);
  const token = await d.pair(code, 'iPhone Safari');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(await d.pair(code, 'x'), '', '用过一次就作废');
  const old = d.newCode(); t += 11 * 60e3;
  assert.equal(await d.pair(old, 'x'), '', '十分钟过期');
  assert.equal((await d.check(token)).name, 'iPhone Safari');
  assert.equal(await d.check('0'.repeat(64)), null);
  assert.ok(!(await readFile(path.join(dir, 'devices.json'), 'utf8')).includes(token), '盘上没有凭据本身');
  const [one] = await d.list();
  assert.deepEqual(Object.keys(one).sort(), ['at', 'id', 'name', 'seen']);
  assert.equal(await d.remove(one.id), true);
  assert.equal(await d.check(token), null);
});

test('设备名字和能连的地址：Tailscale 的排前面', () => {
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 Version/18 Mobile/15E148 Safari/604.1'), 'iPhone Safari');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537 Chrome/140 Safari/537'), 'Windows Chrome');
  const nets = { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.5' }], utun4: [{ family: 'IPv4', internal: false, address: '100.101.2.3' }], lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] };
  assert.deepEqual(reachHosts(nets, 'mac.local'), ['100.101.2.3', '192.168.1.5', 'mac.local']);
});

test('局域网入口：配对地址换凭据，带凭据的设备和本机一样能用；配对接口只在本机', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dev-'));
  const phoneCert = await phoneTls(dir);
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: 'a'.repeat(40), phoneCert, background: false });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${app.server.address().port}`, base = `https://127.0.0.1:${app.site.address().port}`;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  try {
    assert.equal((await get(`${base}/edit`)).status, 403, '没配对进不来');
    assert.equal((await get(`${base}/api/devices/pair`, { method: 'POST', headers: { 'X-Cupcat': '1' } })).status, 403, '远程拿不到配对地址');
    const { links } = await post(`${local}/api/devices/pair`, {});
    assert.ok(links.length >= 1);
    for (const l of links) assert.match(l, /^https:\/\/[^/]+:4322\/p\/[0-9a-f]{18}$/);
    const code = links[0].split('/p/')[1];
    assert.equal((await get(`${base}/p/${'0'.repeat(18)}`)).status, 403, '编的配对码不认');
    const entry = await get(`${base}/p/${code}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Chrome/140 Safari/537' } });
    assert.equal(entry.status, 302); assert.equal(entry.headers.location, '/edit');
    const token = /cupcat_dev=([0-9a-f]{64}); Path=\/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict/.exec(String(entry.headers['set-cookie']))?.[1];
    assert.ok(token);
    const cookie = { Cookie: `cupcat_dev=${token}` };
    // 和本机一样：剪辑页、直播的数据、数据库都能看；改东西照样要本机请求标记
    for (const p of ['/edit', '/studio', '/api/lives', '/api/db/tables']) assert.equal((await get(base + p, { headers: cookie })).status, 200, p);
    assert.equal((await get(`${base}/api/agents`, { method: 'POST', headers: { ...cookie, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    // 本机看得到这台、能移除；移除了就进不来
    const { devices } = await (await fetch(`${local}/api/devices`)).json();
    assert.deepEqual(devices.map(d => d.name), ['Mac Chrome']);
    assert.equal((await get(`${base}/api/devices`, { headers: cookie })).status, 404, '设备上不管设备');
    assert.deepEqual(await post(`${local}/api/devices/remove`, { id: devices[0].id }), { removed: true });
    assert.equal((await get(`${base}/edit`, { headers: cookie })).status, 403);
  } finally { await app.close(); }
});

test('配对记录：这会儿读不了就不写、好了照样认；内容坏了先另存一份再重新记', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && '这里改权限拦不住读写' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dev-')), file = path.join(dir, 'devices.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const say = console.error; console.error = () => {}; t.after(() => { console.error = say; });
  const first = createDevices({ file }), token = await first.pair(first.newCode(), '手机'), before = await readFile(file, 'utf8');
  const d = createDevices({ file }), code = d.newCode();
  await chmod(file, 0);
  assert.equal(await d.check(token), null);
  await assert.rejects(d.pair(code, '平板'), /暂时读不了/);
  await chmod(file, 0o600);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.ok(await d.check(token), '能读了就认');
  assert.ok(await d.pair(code, '平板'), '刚才没配成的码还能用');
  assert.equal(await d.pair(code, '平板'), '', '用过就作废');
  await writeFile(file, '{"devices":[{"id"');
  const c = createDevices({ file });
  assert.ok(await c.pair(c.newCode(), '新的'));
  assert.equal(await readFile(`${file}.bad`, 'utf8'), '{"devices":[{"id"');
});
