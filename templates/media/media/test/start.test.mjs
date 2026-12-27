// 起服务的脚本（scripts/start.mjs）：macOS、Windows 都用它。临时数据目录、临时端口，真起一次，数据页打得开；再起一次说已经在跑
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { killTree } from '../lib/portable.mjs';

const script = path.join(import.meta.dirname, '..', 'scripts', 'start.mjs');
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const exited = child => new Promise(r => child.exitCode != null || child.signalCode ? r() : child.once('exit', r));

test('node scripts/start.mjs：数据目录是自媒体对话，数据页打得开；已经在跑就不再起一份', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-start-'));
  await mkdir(path.join(dir, '.catbox')); await writeFile(path.join(dir, '.catbox', 'chat.json'), '{"id":"media","template":"media"}');
  const port = await freePort();
  const env = { ...process.env, CUPCAT_PORT: String(port), CUPCAT_SITE_PORT: String(await freePort()), CUPCAT_TEST: '1', CUPCAT_OBS: '0' };
  for (const k of ['CUPCAT_MAIN_ROOT', 'CUPCAT_RUNTIME', 'CUPCAT_SECRETS', 'INTERACTION_STORE_DB']) delete env[k];
  const start = () => { const c = spawn(process.execPath, [script, 'server'], { cwd: dir, env, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); c.out = ''; for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', d => { c.out += d; }); return c; };
  const child = start();
  try {
    // 听上了服务会打出网址：等这一行（「已启动」那句在听上之前）
    await new Promise((ok, no) => {
      const look = () => { if (/自媒体：http:/.test(child.out)) ok(); };
      child.stdout.on('data', look); child.stderr.on('data', look); child.once('exit', () => no(new Error(child.out)));
      look();
    });
    const status = await fetch(`http://127.0.0.1:${port}/accounts`, { signal: AbortSignal.timeout(20000) }).then(r => r.status);
    assert.equal(status, 200, child.out);
    assert.ok(existsSync(path.join(dir, '.local', 'media')), '数据放在这段对话里');
    const again = start(); await exited(again);
    assert.equal(again.exitCode, 0, again.out); assert.match(again.out, /已经在跑/);
  } finally { killTree(child.pid); await exited(child); }
});

test('template.json：Mac、Windows 都能用；交给 shell 跑的命令，{template} 都在双引号里：Windows 上换成 C:\\… 以后，bash 会吃掉没加引号的反斜杠', async () => {
  const m = JSON.parse(await readFile(path.join(import.meta.dirname, '..', '..', 'template.json'), 'utf8'));
  assert.ok(m.os.includes('mac') && m.os.includes('win'), '平台照 os 决定在哪些系统上能用：数据页两边都支持');
  const commands = [...m.services.map(s => s.command), m.list, m.inventory].filter(c => c?.includes('{template}'));
  assert.ok(commands.length >= 4);
  for (const c of commands) assert.doesNotMatch(c.replace(/"[^"]*"/g, ''), /\{template\}/, c);
});
