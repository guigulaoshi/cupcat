// 剪辑引擎（engine/tools/）出错时收得干净：命令给少了说清楚、下载断了把半截文件关掉删掉、后台 Chrome 起不来报一句话而不是整个进程崩掉
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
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

test('后台 Chrome 退得慢、退的时候还往自己的目录里写：等它真退了再删，不留临时目录', { skip: process.platform === 'win32' && '假 Chrome 是脚本，要能直接执行' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-slow-exit-'));
  try {
    // 收到结束信号过半秒才退，退之前把目录又写出来；调试口是假的，openPage 起不来就走收尾
    const fake = path.join(dir, 'chrome.mjs'), tmp = path.join(dir, 'tmp'); await mkdir(tmp);
    await writeFile(fake, `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
const at = process.argv.find(x => x.startsWith('--user-data-dir=')).slice(16);
process.on('SIGTERM', () => setTimeout(() => { mkdirSync(at + '/Default', { recursive: true }); writeFileSync(at + '/Default/Preferences', '{}'); process.exit(0); }, 500));
writeFileSync(at + '/DevToolsActivePort', '1'); setInterval(() => {}, 1000);
`, { mode: 0o755 });
    const code = `import(${JSON.stringify(pathToFileURL(path.join(engine, 'tools', 'chrome.mjs')).href)}).then(m => m.openPage()).then(() => console.log('OPENED'), () => console.log('REJECTED'));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000, env: { ...process.env, VIBECUT_CHROME: fake, TMPDIR: tmp } });
    assert.match(r.stdout, /^REJECTED/, r.stderr); assert.deepEqual(await readdir(tmp), []);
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

test('命令行的选项：开关不带值、放哪都行，不吃掉后面的编号；要写值的没写就报错', async () => {
  const { parse } = await import('../engine/tools/cli.mjs');
  assert.deepEqual(parse(['faces', 'a.otio', '--again']), { rest: ['faces', 'a.otio'], opts: { again: true } });
  assert.deepEqual(parse(['faces', 'a.otio', '--again', 'c3', 'c5', '--json']), { rest: ['faces', 'a.otio', 'c3', 'c5'], opts: { again: true, json: true } });
  assert.deepEqual(parse(['pauses', 'a.otio', 'c1', '--db', '-38', '-']), { rest: ['pauses', 'a.otio', 'c1', '-'], opts: { db: '-38' } });
  assert.throws(() => parse(['cover-box', 'a.otio', 'c1', '--box']), /--box 后面要跟着写值/); assert.throws(() => parse(['new', 'a.otio', '--name', '--fps', '30']), /--name 后面/);
});

test('跑 ffmpeg 的共用函数：卡住了停掉重来，不超过几遍；一直在写的不算卡；出错的不重来；取消了马上停', async () => {
  const { ffmpeg, TRIES } = await import('../engine/tools/stall.mjs'), dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-stall-')), had = process.env.VIBECUT_FFMPEG, log = path.join(dir, 'log'), out = path.join(dir, 'out');
  process.env.VIBECUT_FFMPEG = process.execPath;   // 拿 Node 当 ffmpeg，脚本就是它的参数
  const go = (code, opt) => ffmpeg(['-e', `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(log)}, 'x'); ${code}`], { file: out, what: '没做成', ...opt }), times = async () => { const n = (await readFile(log, 'utf8').catch(() => '')).length; await rm(log, { force: true }); return n; };
  try {
    await assert.rejects(go('setInterval(() => {}, 1000)', { stall: 3000 }), new RegExp(`没做成：ffmpeg 卡住不动，试了 ${TRIES} 遍`)); assert.ok(await times() <= TRIES);
    await go(`let n = 0; const t = setInterval(() => { fs.appendFileSync(${JSON.stringify(out)}, 'y'); if (++n === 50) clearInterval(t); }, 100)`, { stall: 4000 }); assert.equal(await times(), 1);
    await assert.rejects(go(`console.error('坏了'); process.exitCode = 1`), /没做成：坏了/); assert.equal(await times(), 1);
    const stop = new AbortController(), run = go('setInterval(() => {}, 1000)', { signal: stop.signal }); run.catch(() => {}); for (let i = 0; i < 400 && !existsSync(log); i++) await new Promise(r => setTimeout(r, 25)); stop.abort(); await assert.rejects(run, { name: 'AbortError' }); assert.equal(await times(), 1);
  } finally { if (had === undefined) delete process.env.VIBECUT_FFMPEG; else process.env.VIBECUT_FFMPEG = had; await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('临时目录刚建好、还没轮到下一步时命令就没了：照样收掉；engine 里要用临时目录的都走 workDir', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-gap-')), url = f => JSON.stringify(pathToFileURL(path.join(engine, 'tools', f)).href);
  try {
    // 不管用哪种办法建的，一建好就退出，不等调用的人接着往下走
    const code = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const go = d => { if (String(d).includes('vibecut-chrome-')) { console.log('MADE'); process.exit(3); } return d; };
      const later = fs.promises.mkdtemp, now = fs.mkdtempSync; fs.promises.mkdtemp = async (...a) => go(await later(...a)); fs.mkdtempSync = (...a) => { const d = now(...a); queueMicrotask(() => go(d)); return d; }; syncBuiltinESMExports();
      await import(${url('process.mjs')}); const { openPage } = await import(${url('chrome.mjs')}); await openPage();`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 90000, env: { ...process.env, VIBECUT_CHROME: process.execPath, CATBOX_TEST_TMP: dir, TMPDIR: dir, TEMP: dir, TMP: dir } });
    assert.deepEqual([r.status, r.stdout.trim()], [3, 'MADE'], r.stderr); assert.deepEqual((await readdir(dir)).filter(n => n.startsWith('vibecut-chrome-')), []);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  const own = []; for (const n of await readdir(engine, { recursive: true })) if (n.endsWith('.mjs') && !n.includes('node_modules') && path.basename(n) !== 'plugins.mjs' && /\bmkdtemp(Sync)?\(/.test(await readFile(path.join(engine, n), 'utf8'))) own.push(n);
  assert.deepEqual(own, [], '自己建临时目录的改用 tools/plugins.mjs 的 workDir');
});

test('后台 Chrome 开着时命令没了：它的用户目录一起收掉；以前留下的放了一天的也清', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-left-')), url = f => JSON.stringify(pathToFileURL(path.join(engine, 'tools', f)).href), old = path.join(dir, 'vibecut-chrome-old'), day = new Date(Date.now() - 2 * 864e5);
  try {
    await mkdir(old); await utimes(old, day, day);
    // 拿 Node 当 Chrome：目录建出来就行，不用真开
    const code = `import fs from 'node:fs'; await import(${url('process.mjs')}); const { openPage } = await import(${url('chrome.mjs')}); let bad = ''; openPage().catch(e => { bad = e.stack; }); let made = []; for (let i = 0; i < 400 && !made.length && !bad; i++) { await new Promise(r => setTimeout(r, 25)); made = fs.readdirSync(process.env.TMPDIR).filter(n => n.startsWith('vibecut-chrome-') && n !== 'vibecut-chrome-old'); } console.log('MADE ' + made.length + bad); process.exit(3);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 90000, env: { ...process.env, VIBECUT_CHROME: process.execPath, CATBOX_TEST_TMP: dir, TMPDIR: dir, TEMP: dir, TMP: dir } });
    assert.deepEqual([r.status, r.stdout.trim()], [3, 'MADE 1'], r.stderr); assert.deepEqual((await readdir(dir)).filter(n => n.startsWith('vibecut-chrome-')), []);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
