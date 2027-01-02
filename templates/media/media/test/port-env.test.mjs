// 换了端口的一套：脚本按 CUPCAT_PORT 找自己的服务，顶栏按 CATBOX_PORT 认嵌它的猫窝
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { python } from '../lib/portable.mjs';
import { createApp } from '../server.mjs';

const run = promisify(execFile);
const here = path.dirname(import.meta.dirname);
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const envWith = extra => { const e = { ...process.env, ...extra }; if (!('CUPCAT_URL' in extra)) delete e.CUPCAT_URL; return e; };
async function fake(answer) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.end(JSON.stringify(answer(req.url))); });
  return { server, seen, port: await listen(server) };
}

test('app/paths.mjs：没给 CUPCAT_URL 时按 CUPCAT_PORT', async () => {
  const mod = JSON.stringify(pathToFileURL(path.join(here, 'app/paths.mjs')).href);
  const base = async extra => (await run(process.execPath, ['--input-type=module', '-e', `process.stdout.write((await import(${mod})).BASE)`], { env: envWith(extra) })).stdout;
  assert.equal(await base({ CUPCAT_PORT: '5319' }), 'http://127.0.0.1:5319');
  assert.equal(await base({ CUPCAT_PORT: '' }), 'http://127.0.0.1:4319');
  assert.equal(await base({ CUPCAT_PORT: '5319', CUPCAT_URL: 'http://127.0.0.1:1/' }), 'http://127.0.0.1:1');
});

test('page.mjs match 问 CUPCAT_PORT 上的服务', async () => {
  const s = await fake(() => ({ groups: [] }));
  try {
    await run(process.execPath, [path.join(here, 'bin/page.mjs'), 'match'], { env: envWith({ CUPCAT_PORT: String(s.port) }) });
    assert.deepEqual(s.seen, ['/api/accounts/match']);
  } finally { s.server.close(); }
});

test('直播口播的 prepare.py 读 CUPCAT_PORT 上的直播记录', async () => {
  const s = await fake(url => (url === '/api/lives' ? { lives: [{ id: 'a1' }] } : { id: 'a1' }));
  const script = path.join(here, '../../live/skills/live-clips/scripts/prepare.py');
  const [bin, ...args] = python();
  try {
    await run(bin, [...args, '-c', 'import runpy, sys; runpy.run_path(sys.argv[1])["load_live"](None)', script], { env: envWith({ CUPCAT_PORT: String(s.port), PYTHONDONTWRITEBYTECODE: '1' }) });
    assert.deepEqual(s.seen, ['/api/lives', '/api/lives/a1']);
  } finally { s.server.close(); }
});

test('顶栏认得换了端口的猫窝，不认别套的', async () => {
  const before = [process.env.CATBOX_PORT, process.env.CATBOX_SITE_PORT];
  process.env.CATBOX_PORT = '5500'; process.env.CATBOX_SITE_PORT = '5502';
  const app = await createApp({});
  try {
    const port = await listen(app.server);
    const script = await (await fetch(`http://127.0.0.1:${port}/topbar.js`)).text();
    // 只跑到认父页面那一段
    const head = script.slice(0, script.indexOf('const appShell'));
    const inside = origin => {
      const window = {}; window.parent = window;
      vm.runInNewContext(head, { window, location: { ancestorOrigins: [origin], pathname: '/accounts' }, document: { documentElement: { dataset: {} } } });
      return window.inCupcat;
    };
    assert.equal(inside('http://127.0.0.1:5500'), true);
    assert.equal(inside('https://host.example:5502'), true);
    assert.equal(inside('http://127.0.0.1:4510'), false);
    assert.equal(inside('http://127.0.0.1:4500'), false);
    assert.equal(inside('http://127.0.0.1:8080'), false);
  } finally {
    await app.close();
    for (const [i, k] of ['CATBOX_PORT', 'CATBOX_SITE_PORT'].entries()) if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i];
  }
});

test('在 CatBox 里跑：页面、平板页、接口、脚本都不许别的网站嵌', async () => {
  const was = process.env.CATBOX_CODE; process.env.CATBOX_CODE = 'x';
  const app = await createApp({});
  try {
    const port = await listen(app.server);
    for (const p of ['/accounts', '/tablet', '/topbar.js', '/api/lives']) assert.match((await fetch(`http://127.0.0.1:${port}${p}`)).headers.get('content-security-policy') || '', /frame-ancestors 'self' chrome-extension: http:\/\/127\.0\.0\.1:\*/, p);
  } finally { if (was === undefined) delete process.env.CATBOX_CODE; else process.env.CATBOX_CODE = was; await app.close(); }
});
