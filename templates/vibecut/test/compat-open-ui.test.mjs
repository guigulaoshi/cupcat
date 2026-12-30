// 兼容层 compat/open-ui.mjs：在别的 Agent App 里一条命令起好剪辑服务（后台、立刻返回），再跑一次复用同一个服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'compat', 'open-ui.mjs');
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const run = (...a) => JSON.parse(execFileSync(process.execPath, [script, ...a, '--json'], { encoding: 'utf8', timeout: 30000 }));

test('open-ui：起服务、复用、端口被占往后找', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-compat-'));
  const other = await mkdtemp(path.join(os.tmpdir(), 'vibecut-compat-other-'));
  const port = await freePort();
  const pids = [];
  try {
    const a = run(dir, '--port', String(port));
    pids.push(a.pid);
    assert.equal(a.started, true);
    assert.equal(a.url, `http://127.0.0.1:${port}`);
    const h = await fetch(`${a.url}/api/health`).then(r => r.json());
    assert.equal(h.ok, true);

    const again = run(dir, '--port', String(port));
    assert.equal(again.started, false, '同一项目再跑一次复用已有服务');
    assert.equal(again.port, port);

    const b = run(other, '--port', String(port));
    pids.push(b.pid);
    assert.equal(b.started, true, '端口被别的项目占着就往后找');
    assert.notEqual(b.port, port);

    const text = execFileSync(process.execPath, [script, dir, '--port', String(port)], { encoding: 'utf8' });
    assert.match(text, /preview_start/);
    assert.match(text, /present_files/);
  } finally {
    for (const pid of pids) try { process.kill(pid); } catch {}
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('open-ui：端口上是别的程序、健康检查也答得上但没带目录：跳过它往后找，不崩', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-compat-'));
  const { createServer: web } = await import('node:http');
  const { ensureEditor } = await import('../compat/open-ui.mjs');
  const other = web((_, res) => res.end('{"ok":true,"mode":"standalone"}'));
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  let got;
  try {
    got = await ensureEditor(dir, { port: other.address().port });
    assert.equal(got.started, true);
    assert.notEqual(got.port, other.address().port);
  } finally {
    if (got?.pid) try { process.kill(got.pid); } catch { /* 已经退了 */ }
    other.closeAllConnections?.(); other.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('open-ui：在 WorkBuddy 里不自己起服务，交回一条前台命令让它用后台任务跑', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-compat-wb-'));
  const port = await freePort();
  try {
    const env = { ...process.env, CODEBUDDY_BROKERED_FS_HOOK_ENABLED: '1' };
    const r = JSON.parse(execFileSync(process.execPath, [script, dir, '--port', String(port), '--json'], { encoding: 'utf8', timeout: 30000, env }));
    assert.equal(r.started, false);
    assert.match(r.foreground, new RegExp(`server\\.mjs" --dir ".+" --port ${port}$`));
    const text = execFileSync(process.execPath, [script, dir, '--port', String(port)], { encoding: 'utf8', timeout: 30000, env });
    assert.match(text, /后台任务/);
    assert.match(text, /WorkBuddy：用右边自带的浏览器栏/);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
