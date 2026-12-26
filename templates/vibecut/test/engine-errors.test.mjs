// 剪辑引擎（engine/tools/）出错时收得干净：命令给少了说清楚、下载断了把半截文件关掉删掉、后台 Chrome 起不来报一句话而不是整个进程崩掉
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const engine = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine');

test('cli run 不带插件编号：说要给插件编号，不去锁工程', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-cli-'));
  try {
    const file = path.join(dir, '示例.otio');
    await writeFile(file, '{}');
    const r = spawnSync(process.execPath, [path.join(engine, 'tools', 'cli.mjs'), 'run', file], { encoding: 'utf8', timeout: 30000 });
    assert.match(r.stderr, /要给插件编号/);
    assert.equal(r.status, 1);
    assert.deepEqual((await readdir(dir)).filter(f => f !== '示例.otio'), [], '没留下锁文件');
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('下模型下到一半断了：写了一半的文件关掉、删掉', { skip: process.platform === 'win32' && '数打开的文件只在 mac / Linux 上看' }, async () => {
  const { ensureModel } = await import('../engine/tools/models.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-model-'));
  const fds = () => readdirSync(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd').length;
  try {
    const list = [{ id: 'demo', path: path.join(dir, 'demo.bin'), url: 'https://example.com/demo.bin', sha256: '0'.repeat(64), size: 100, license: 'MIT', commercial: true }];
    const body = { async *[Symbol.asyncIterator]() { yield Buffer.alloc(10); throw new Error('网断了'); } };
    const before = fds();
    for (let i = 0; i < 5; i++) await assert.rejects(ensureModel('demo', { list, get: async () => ({ ok: true, body }) }), /网断了/);
    assert.ok(fds() <= before, `打开的文件没关：之前 ${before}，之后 ${fds()}`);
    assert.deepEqual(await readdir(dir), [], '.part 删掉了');
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('VIBECUT_CHROME 指到不能跑的文件：openPage 报一句起不来，进程不崩', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-chrome-'));
  try {
    const fake = path.join(dir, 'not-a-browser');
    await writeFile(fake, 'x', { mode: 0o644 });
    const code = `import(${JSON.stringify(pathToFileURL(path.join(engine, 'tools', 'chrome.mjs')).href)}).then(m => m.openPage()).then(() => console.log('OPENED'), e => console.log('REJECTED ' + e.message));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000, env: { ...process.env, VIBECUT_CHROME: fake } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^REJECTED .*起不来/);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('cli do - 从标准输入读一批操作：照做并存进工程', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-cli-'));
  try {
    const file = path.join(dir, '示例.otio');
    const cli = path.join(engine, 'tools', 'cli.mjs');
    assert.equal(spawnSync(process.execPath, [cli, 'new', file], { encoding: 'utf8', timeout: 30000 }).status, 0);
    const ops = [{ type: 'marker', at: 5 }];
    const r = spawnSync(process.execPath, [cli, 'do', file, '-'], { input: JSON.stringify(ops), encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"results"/);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
