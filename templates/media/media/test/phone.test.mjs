import './isolate.mjs';
// 剪辑的手机版（phone.mjs、web/m-edit.*）：钥匙、进门、只放行手机能用的地址、终端转发、上传和文件清单。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { createPhone, phoneKey, phoneTls } from '../edit/phone.mjs';
import { createApp } from '../server.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { until as waitFor } from './until.mjs';

// 自签名证书的 https：测试里不验证书
function get(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, rejectUnauthorized: false }, res => {
      const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
}
const KEY = 'a'.repeat(40);

test('手机钥匙：40 位，生成一次存下来，只有本人读得到', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'phone-'));
  const k = await phoneKey(dir);
  assert.match(k, /^[0-9a-f]{40}$/);
  assert.equal(await phoneKey(dir), k);
  if (!IS_WIN) assert.equal((await stat(path.join(dir, 'phone-key'))).mode & 0o777, 0o600);   // Windows 没有这套权限位
  const tls = await phoneTls(dir);
  assert.match(String(tls.cert), /BEGIN CERTIFICATE/);
  if (!IS_WIN) assert.equal((await stat(path.join(dir, 'phone-tls.key'))).mode & 0o777, 0o600);
  assert.equal(String((await phoneTls(dir)).cert), String(tls.cert));
});

test('手机入口：带钥匙的地址才进得来，进来以后只放行剪辑用的那几样', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'phone-'));
  const phoneCert = await phoneTls(dir);
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: KEY, phoneCert });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  const base = `https://127.0.0.1:${app.site.address().port}`, cookie = { Cookie: `cupcat_edit=${KEY}` };
  try {
    assert.equal((await get(`${base}/m/edit`)).status, 403);
    assert.equal((await get(`${base}/e/${'b'.repeat(40)}`)).status, 403);
    const entry = await get(`${base}/e/${KEY}`);
    assert.equal(entry.status, 302); assert.equal(entry.headers.location, '/m/edit');
    assert.match(String(entry.headers['set-cookie']), new RegExp(`cupcat_edit=${KEY};.*HttpOnly; Secure; SameSite=Strict`));
    const page = await get(`${base}/m/edit`, { headers: cookie });
    assert.equal(page.status, 200); assert.match(page.text, /m-edit\.js[\s\S]*settings\.js/);
    // 终端在同一个入口的 /term/ 下面嵌进来；录音试听用 blob:
    assert.match(page.headers['content-security-policy'], /frame-src 'self';/);
    assert.match(page.headers['content-security-policy'], /media-src 'self' blob:/);
    for (const p of ['/m-edit.js', '/m-edit.css', '/m-edit.webmanifest', '/settings.js', '/settings.css', '/icon.svg']) assert.equal((await get(base + p, { headers: cookie })).status, 200, p);
    assert.deepEqual(JSON.parse((await get(`${base}/api/phone/term`, { headers: cookie })).text), { path: '/term/' });
    // 终端没钥匙进不去，平板的钥匙也不行
    for (const c of [{}, { Cookie: 'cupcat_key=k3y4tablet' }]) assert.notEqual((await get(`${base}/term/term?id=p:x`, { headers: c })).status, 200);
    // 直播的东西、手机地址本身：手机钥匙拿不到
    for (const p of ['/api/feed', '/api/events', '/studio', '/api/phone/links', '/api/lives']) assert.equal((await get(base + p, { headers: cookie })).status, 403, p);
    assert.equal((await get(`${base}/api/control`, { method: 'POST', headers: { ...cookie, 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{"action":"next"}' })).status, 403);
    // 能放行的 POST 也要带本机请求标记
    assert.equal((await get(`${base}/api/agents`, { method: 'POST', headers: { ...cookie, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    // 平板的钥匙开不了手机剪辑
    assert.notEqual((await get(`${base}/m/edit`, { headers: { Cookie: 'cupcat_key=k3y4tablet' } })).status, 200);
    // 地址只在本机入口给，带钥匙、走 https
    const links = await (await fetch(`http://127.0.0.1:${app.server.address().port}/api/phone/links`)).json();
    assert.ok(links.links.length >= 1);
    for (const l of links.links) assert.match(l, new RegExp(`^https://[^/]+:4322/e/${KEY}$`));
  } finally { await app.close(); }
});

test('终端转发：带手机钥匙才转，替手机带上终端服务的口令，不把手机的 Cookie 带过去', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'phone-'));
  let seen = null, seenUrl = '';
  const fake = http.createServer((req, res) => { seen = req.headers; seenUrl = req.url; res.writeHead(200, { 'Content-Security-Policy': 'frame-ancestors http://127.0.0.1:* http://localhost:*', 'Set-Cookie': 'cupcat_term=x' }); res.end('终端'); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const tls = await phoneTls(dir);
  const phone = createPhone({ key: KEY, tls, termInfo: async () => ({ port: fake.address().port, token: 'f'.repeat(48) }) });
  // 和局域网入口一样：先过 gate（钥匙和清单），/term/ 下面的再交给 term
  const site = https.createServer(tls, (req, res) => {
    const url = new URL(req.url, 'https://127.0.0.1');
    if (phone.gate(req, res, url) !== 'ok') { if (!res.headersSent) { res.writeHead(403); res.end(); } return; }
    if (url.pathname.startsWith('/term/')) return phone.term(req, res, url);
    res.writeHead(404); res.end();
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = `https://127.0.0.1:${site.address().port}`;
  try {
    assert.equal((await get(`${base}/term/term?id=p:x`)).status, 403);
    assert.equal(seen, null);
    const r = await get(`${base}/term/term?id=p:x&phone=1`, { headers: { Cookie: `cupcat_edit=${KEY}`, Origin: 'https://evil.example' } });
    assert.equal(r.status, 200); assert.equal(r.text, '终端');
    assert.equal(seen.authorization, `Bearer ${'f'.repeat(48)}`);
    assert.equal(seen.cookie, undefined); assert.equal(seen.origin, undefined);
    assert.equal(seen.host, `127.0.0.1:${fake.address().port}`);
    assert.equal(seenUrl, '/term?id=p:x&phone=1');
    assert.equal(r.headers['content-security-policy'], "frame-ancestors 'self'");
    assert.equal(r.headers['set-cookie'], undefined);
  } finally { site.close(); fake.close(); }
});

test('上传和文件清单：存进项目的 sources/，重名不覆盖，没有项目目录的不收', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'phone-repo-')));
  await mkdir(path.join(root, 'videos'), { recursive: true });
  const edit = createEditProjects({ mainRoot: root, desktopDir: path.join(root, 'sessions'), transcriptRoot: path.join(root, 'logs'), ownFile: path.join(root, 'own.json'), cacheDir: path.join(root, 'cache'), published: async () => [], agentShell: async () => ({ start: 'sh', resume: 'sh' }) });
  const { id } = await edit.create('手机测试');
  await mkdir(path.join(root, 'videos', '手机测试', 'final'), { recursive: true });
  await writeFile(path.join(root, 'videos', '手机测试', 'final', '成片.mp4'), 'x');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (s, v) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (!(await edit.handle({ req, res, url, send, body: async () => ({}) }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const up = (q, body) => fetch(`${base}/api/edit/upload?${new URLSearchParams(q)}`, { method: 'POST', body });
  try {
    const one = await up({ id, name: '../素材.mov' }, 'abc');
    assert.equal(one.status, 200); assert.equal((await one.json()).name, '素材.mov');
    const two = await (await up({ id, name: '素材.mov' }, 'defg')).json();
    assert.equal(two.name, '素材-2.mov');
    assert.equal(await readFile(path.join(root, 'videos', '手机测试', 'sources', '素材.mov'), 'utf8'), 'abc');
    assert.equal((await readdir(path.join(root, 'videos', '手机测试', 'sources'))).filter(n => n.startsWith('.')).length, 0);
    // 内容一样的不留第二份，回原来那份；这时说不要，删不到原来的
    const nonce = 'b'.repeat(32), again = await (await up({ id, name: '换个名.mov', up: nonce }, 'abc')).json(); assert.deepEqual([again.name, again.same], ['素材.mov', true]);
    await up({ drop: nonce }, ''); assert.deepEqual((await readdir(path.join(root, 'videos', '手机测试', 'sources'))).sort(), ['素材-2.mov', '素材.mov'].sort());
    const odd = await (await up({ id, name: '.hidden' }, 'z')).json();
    assert.match(odd.name, /^上传-\d{8}-\d{6}$/);
    // 名字太长：截短主名，扩展名留着（剪辑靠它认是视频）；同名的照样加序号
    const long = { id, name: `${'长'.repeat(150)}.mp4` }, cut = [await (await up(long, 'l')).json(), await (await up(long, 'm')).json()].map(x => x.name);
    assert.deepEqual(cut, [`${'长'.repeat(116)}.mp4`, `${'长'.repeat(116)}-2.mp4`]);
    for (const n of cut) await rm(path.join(root, 'videos', '手机测试', 'sources', n));
    assert.equal((await up({ id: 'p:没有这个', name: 'a.mov' }, 'x')).status, 404);
    const files = await (await fetch(`${base}/api/edit/files?id=${encodeURIComponent(id)}`)).json();
    assert.equal(files.local, true);
    assert.deepEqual(files.files.map(f => f.path).sort(), ['final/成片.mp4', `sources/${odd.name}`, 'sources/素材-2.mov', 'sources/素材.mov'].sort());
  } finally { server.close(); }
});

test('上传能取消：半截的、手机断开的、一直没动静的都不留文件；刚传完说不要的也删；别的文件不动', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'phone-drop-')));
  await mkdir(path.join(root, 'videos'), { recursive: true });
  const make = more => createEditProjects({ mainRoot: root, desktopDir: path.join(root, 'sessions'), transcriptRoot: path.join(root, 'logs'), ownFile: path.join(root, 'own.json'), cacheDir: path.join(root, 'cache'), published: async () => [], agentShell: async () => ({ start: 'sh', resume: 'sh' }), ...more });
  const edit = make(), hasty = make({ uploadIdle: 200 });   // hasty 只测「没动静」：别的几步不能被它抢先停掉
  const { id } = await edit.create('取消测试');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (s, v) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (!(await (url.searchParams.get('up') === '3'.repeat(32) ? hasty : edit).handle({ req, res, url, send, body: async () => ({}) }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port, dir = path.join(root, 'videos', '取消测试', 'sources');
  const list = async () => (await readdir(dir).catch(() => [])).sort();
  const until = (cond, what) => waitFor(() => cond(), async () => `${what}（${await list()}）`);
  const where = q => `/api/edit/upload?${new URLSearchParams(q)}`;
  // 只发一点就停住的上传
  const half = up => { const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: where({ id, name: 'a.mp4', up }), headers: { 'Content-Length': 1000000 } }); q.on('error', () => {}); q.write('abc'); return q; };
  const parts = async () => (await list()).filter(n => n.startsWith('.')).length;
  const drop = async up => (await (await fetch(`http://127.0.0.1:${port}${where({ drop: up })}`, { method: 'POST' })).json()).dropped;
  try {
    await mkdir(path.join(dir, '手机'), { recursive: true });
    await writeFile(path.join(dir, '手机', 'a.mp4'), '自动拷来的');
    half('1'.repeat(32));
    await until(async () => await parts() === 1, '半截文件');
    assert.equal(await drop('1'.repeat(32)), true);
    await until(async () => await parts() === 0, '取消后半截文件删掉');
    const gone = half('2'.repeat(32));
    await until(async () => await parts() === 1, '半截文件');
    gone.destroy();
    await until(async () => await parts() === 0, '手机断开后半截文件删掉');
    const idle = half('3'.repeat(32)), cut = new Promise(ok => idle.on('close', ok));
    await cut;   // 电脑那边自己断的
    await until(async () => await parts() === 0, '没动静的自己停、删掉');
    // 传完才说不要：删这一份；同名的另一份、自动拷来的都不动
    const put = up => fetch(`http://127.0.0.1:${port}${where({ id, name: 'a.mp4', up })}`, { method: 'POST', body: `整份${up}` }).then(r => r.json());
    assert.equal((await put('4'.repeat(32))).name, 'a.mp4');
    assert.equal((await put('5'.repeat(32))).name, 'a-2.mp4');
    assert.equal(await drop('5'.repeat(32)), true);
    assert.equal(await drop('6'.repeat(32)), false);
    assert.deepEqual(await list(), ['a.mp4', '手机']);
    assert.equal(await readFile(path.join(dir, '手机', 'a.mp4'), 'utf8'), '自动拷来的');
  } finally { server.closeAllConnections(); server.close(); }
});

test('局域网入口默认关着：本机开关打开才听、关上就不听，开关记住；局域网那边管不了这个开关；配对会把它打开', async () => {
  process.env.CUPCAT_SITE_PORT = '0';   // 测试里随便挑一个空端口，不碰真的 4322
  const dir = await mkdtemp(path.join(tmpdir(), 'phone-'));
  const phoneCert = await phoneTls(dir);
  const app = await createApp({ dataFile: path.join(dir, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: KEY, phoneCert });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${app.server.address().port}`;
  const post = (p, b) => fetch(local + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(b) }).then(r => r.json());
  try {
    assert.equal(app.site.listening, false, '一开始不听');
    assert.deepEqual(await (await fetch(`${local}/api/lan`)).json(), { on: false, up: false, can: true });
    assert.deepEqual((await (await fetch(`${local}/api/phone/links`)).json()).links, [], '关着不给手机地址');
    assert.deepEqual(await post('/api/lan', { on: true }), { on: true, up: true, can: true });
    assert.equal(app.site.listening, true);
    assert.ok((await (await fetch(`${local}/api/phone/links`)).json()).links.length >= 1, '开了才给手机地址');
    // 局域网那边（带手机钥匙）看不了也改不了
    const base = `https://127.0.0.1:${app.site.address().port}`, cookie = { Cookie: `cupcat_edit=${KEY}` };
    assert.equal((await get(`${base}/api/lan`, { headers: cookie })).status, 403);
    assert.equal((await get(`${base}/api/lan`, { method: 'POST', headers: { ...cookie, 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{"on":false}' })).status, 403);
    assert.deepEqual(await post('/api/lan', { on: false }), { on: false, up: false, can: true });
    assert.equal(app.site.listening, false, '关上就不听');
    assert.equal(await app.lan.saved(), false);
    // 配对要用这个入口：拿配对地址时自动打开、记成开
    await post('/api/devices/pair', {});
    assert.equal(app.site.listening, true);
    assert.equal(await app.lan.saved(), true);
  } finally { delete process.env.CUPCAT_SITE_PORT; await app.close(); }
});
