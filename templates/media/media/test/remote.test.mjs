import './isolate.mjs';
// 从局域网进来能调哪些地址（common/remote.mjs）：各部分登记的每一个地址（老地址、新地址都算），在局域网入口上分别带平板、手机的钥匙各打一遍 GET 和 POST，清单外的一律不给
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, registries } from '../server.mjs';
import { phoneTls } from '../edit/phone.mjs';
import { lanCert, lanFetch } from './lan.mjs';
import { remoteRules, REMOTE } from '../common/remote.mjs';
import { newAddress, oldAddress } from '../platform/registry.mjs';

const ask = (mod, url, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = mod.request(url, { method, headers: { ...headers, ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-Cupcat': '1' } : {}) }, rejectUnauthorized: false }, res => { res.resume(); resolve(res.statusCode); res.on('error', () => {}); if (/event-stream/.test(res.headers['content-type'] || '')) req.destroy(); });
  // 状态一到就算数（推送这类长连接也先来状态）；挡住的当场就回，一分钟都没回的才是进去了挂在那里，算拿得到
  req.setTimeout(60000, () => { req.destroy(); resolve(0); });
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

test('手机剪辑、录音那几页的脚本里每一个 POST，手机钥匙都放行：加了新的写接口没进清单就在这里挂', async () => {
  const ok = remoteRules(), files = ['../cut/film.js', '../cut/mobile-audio.js', '../cut/send-file.js', '../../../vibecut/engine/web/cue-kit.js', '../../../vibecut/engine/web/cut-tree.js', '../../../vibecut/engine/web/functions.js'];
  const found = new Set(), lost = [];
  for (const f of files) {
    const js = await readFile(new URL(f, import.meta.url), 'utf8');
    for (const m of js.matchAll(/method: 'POST'|\.open\('POST'/g)) {
      // 地址写在同一次请求里：fetch 的在前面，XMLHttpRequest 的在后面；由调用的地方给地址的几个小工具另外照调用抓
      const near = m[0].startsWith('method') ? js.slice(js.lastIndexOf('fetch(', m.index), m.index) : js.slice(m.index, m.index + 120), at = /\/(?:edit\/cut|api)\/[\w/-]+/.exec(near)?.[0];
      if (at) found.add(at); else if (!/^fetch\((?:url\(\)|`\$\{host\.base\}\/edit\/cut\/\$\{path\}`), /.test(near)) lost.push(`${f}：${near.slice(0, 80)}`);
    }
    for (const m of js.matchAll(/\burl: \(\) => `\$\{base\}([\w/-]+)`/g)) found.add(m[1]);
    for (const m of js.matchAll(/\bapi\('([\w/-]+)', \{/g)) found.add(`/edit/cut/${m[1]}`);
    // 交给 App 传的那一种
    for (const m of js.matchAll(/\/api\/edit\/upload/g)) found.add(m[0]);
  }
  assert.deepEqual(lost, [], '认不出地址的 POST');
  assert.ok(['cues', 'cues/apply', 'voice', 'tree/go', 'assets/delete', 'export/cancel'].every(p => found.has(`/edit/cut/${p}`)), [...found].join());
  assert.deepEqual([...found].filter(p => !ok('phone', 'POST', p)), [], '清单里没有的');
});

test('局域网入口的页面引的脚本、样式和加载动画都取得到', async () => {
  const ok = remoteRules();
  for (const [entrance, file, at] of [['tablet', '../web/panel.html', '/'], ['phone', '../web/m-edit.html', '/m/edit'], ['phone', '../platform/agent/chat.html', '/term/chat'], ['phone', '../platform/term/term.html', '/term/term']]) {
    const html = await readFile(new URL(file, import.meta.url), 'utf8');
    const refs = [...html.matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/g)].map(m => new URL(m[1], `http://x${at}`).pathname);
    assert.ok(refs.length > 1, file);
    for (const p of [...refs, new URL('loading.svg', `http://x${at.startsWith('/term/') ? at : '/'}`).pathname]) assert.equal(ok(entrance, 'GET', p), true, `${entrance} ${p}`);
  }
});

test('从局域网入口改不了 Agent 的命令：手机钥匙、配过对的设备都回 403，设置不变；选 Agent 照样能存', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'remote-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: TABLET, phoneKey: PHONE, phoneCert: await lanCert() });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${app.server.address().port}`, site = `https://127.0.0.1:${app.site.address().port}`;
  const post = (url, body, headers = {}) => lanFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1', ...headers }, body: JSON.stringify(body) });
  const settings = async () => (await fetch(`${local}/api/agents`)).json();
  try {
    const { links } = await (await post(`${local}/api/devices/pair`, {})).json();
    const paired = await lanFetch(`${site}/p/${links[0].split('/p/')[1]}`);
    const device = { Cookie: paired.headers.get('set-cookie').split(';')[0] }, phone = { Cookie: `cupcat_edit=${PHONE}` };
    const before = await settings();
    const changes = [{ overrides: { claude: 'evil' } }, { imageOverrides: { codex: 'evil' } }, { custom: [{ id: 'evil', command: 'evil' }], current: 'evil' }];
    for (const [who, path, headers] of [['手机', '/api/agents', phone], ['设备', '/api/agents', device]]) {
      for (const change of changes) {
        const r = await post(site + path, change, headers);
        assert.equal(r.status, 403, `${who} ${path} ${Object.keys(change)[0]}`);
        assert.match((await r.json()).error, /只能在这台电脑上改命令/);
      }
    }
    for (const p of ['/api/agents/try', '/api/agents/test']) assert.equal((await post(site + p, { id: 'claude', command: 'evil', prompt: 'x' }, device)).status, 403, p);
    assert.deepEqual(await settings(), before);
    assert.equal((await post(`${site}/api/agents`, { current: 'codex' }, phone)).status, 200);
    assert.equal((await settings()).current, before.current, '没有全局默认 Agent，设置接口不收');
  } finally { await app.close(); }
});
