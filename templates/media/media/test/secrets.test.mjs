// 钥匙和登录态只放 CatBox 运行目录的 secrets/media（common/paths.mjs 的 secret）：旧位置 .local/media 里的读到就搬过去；落在对话目录 .local 里的查得出来
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile, readFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN } from '../lib/portable.mjs';
import { SECRETS, secret, secretsDir, secretsFor } from '../common/paths.mjs';
import { strayKeys } from '../common/stray-keys.mjs';

const KEYS = ['CUPCAT_SECRETS', 'CUPCAT_RUNTIME', 'CATBOX_HOME', 'CATBOX_STAGING', 'CATBOX_TEST', 'CUPCAT_MAIN_ROOT'];
async function withEnv(env, fn) {
  const was = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const k of KEYS) { if (was[k] == null) delete process.env[k]; else process.env[k] = was[k]; } }
}

test('钥匙放平台运行目录的 secrets/media；旧位置的文件和目录读到就搬过去、旧的删掉，权限照旧', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sec-')), main = path.join(root, 'chat'), home = path.join(root, 'run'), old = path.join(main, '.local', 'media');
  await mkdir(path.join(old, 'push'), { recursive: true });
  await writeFile(path.join(old, 'tablet-key'), 'k1\n', { mode: 0o600 });
  await writeFile(path.join(old, 'push', 'bilibili.key'), 'live', { mode: 0o600 });
  await withEnv({ CUPCAT_MAIN_ROOT: main, CATBOX_HOME: home }, async () => {
    assert.equal(secretsDir(), path.join(home, 'secrets', 'media'));
    const f = secret('tablet-key');
    assert.equal(f, path.join(home, 'secrets', 'media', 'tablet-key'));
    assert.equal(await readFile(f, 'utf8'), 'k1\n');
    if (!IS_WIN) assert.equal((await stat(f)).mode & 0o777, 0o600);   // Windows 没有这套权限位
    assert.ok(!existsSync(path.join(old, 'tablet-key')), '旧的删了');
    assert.equal(await readFile(path.join(secret('push'), 'bilibili.key'), 'utf8'), 'live');
    assert.ok(!existsSync(path.join(old, 'push')));
    // 两边都有：文件留新改过的那份，目录把缺的补过去
    await writeFile(path.join(old, 'tablet-key'), 'k2\n');
    await utimes(f, new Date(1e12), new Date(1e12));
    assert.equal(await readFile(secret('tablet-key'), 'utf8'), 'k2\n');
    await mkdir(path.join(old, 'push'), { recursive: true });
    await writeFile(path.join(old, 'push', 'youtube.key'), 'yt'); await writeFile(path.join(old, 'push', 'bilibili.key'), 'stale');
    await utimes(path.join(old, 'push', 'bilibili.key'), new Date(1e12), new Date(1e12));
    const push = secret('push');
    assert.deepEqual([await readFile(path.join(push, 'youtube.key'), 'utf8'), await readFile(path.join(push, 'bilibili.key'), 'utf8')], ['yt', 'live']);
    assert.ok(!existsSync(path.join(old, 'push')));
    // 按目录找的模块：几样一起搬好、给目录
    await writeFile(path.join(old, 'drive-token.json'), '{}');
    assert.equal(secretsFor('drive-token.json', 'youtube-client.json'), path.join(home, 'secrets', 'media'));
    assert.ok(existsSync(path.join(home, 'secrets', 'media', 'drive-token.json')));
  });
});

test('测试、试用版、平台测试：钥匙用它们自己的目录，不把真钥匙搬走；脱离 CatBox 单独跑就留在 .local/media', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sec-')), main = path.join(root, 'chat'), old = path.join(main, '.local', 'media');
  await mkdir(old, { recursive: true }); await writeFile(path.join(old, 'phone-key'), 'p');
  for (const env of [{ CUPCAT_SECRETS: path.join(root, 's') }, { CUPCAT_RUNTIME: path.join(root, 'r') }, { CATBOX_HOME: path.join(root, 'h'), CATBOX_STAGING: '1' }, { CATBOX_HOME: path.join(root, 'h'), CATBOX_TEST: '1' }]) {
    await withEnv({ CUPCAT_MAIN_ROOT: main, ...env }, async () => { assert.ok(!secret('phone-key').startsWith(old)); });
    assert.ok(existsSync(path.join(old, 'phone-key')), `${Object.keys(env).join('+')}：真钥匙没动`);
  }
  await withEnv({ CUPCAT_MAIN_ROOT: main }, async () => { assert.equal(secret('phone-key'), path.join(old, 'phone-key')); });
});

test('查 .local 里有没有落下的钥匙：钥匙类文件认得出，几层深的也找；依赖、模型、软链和平常的文件不算；命令行有就报出来、退出码不是 0', async () => {
  const main = await mkdtemp(path.join(tmpdir(), 'stray-')), local = path.join(main, '.local');
  const put = async rel => { await mkdir(path.dirname(path.join(local, rel)), { recursive: true }); await writeFile(path.join(local, rel), 'x'); };
  const check = () => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/secret-path.mjs', import.meta.url)), '--check'], { encoding: 'utf8', env: { ...process.env, CUPCAT_MAIN_ROOT: main } });
  await put('media/稿.txt'); await put('media/node_modules/x/cert.key'); await put('media/models/a.key');
  assert.deepEqual(strayKeys(local), []);
  assert.equal(check().status, 0);
  for (const f of ['media/youtube-token.json', 'media/a/b/phone-tls.key', 'crawl/cookies.json', 'x/Login Data']) await put(f);
  // 名单里的一样都不漏：以后加进名单的也自动认
  for (const n of SECRETS) { const f = n === 'push' ? 'media/push/douyin' : `media/${n}`; await put(f); assert.ok(strayKeys(local).includes(path.join(local, ...f.split('/'))), n); if (f !== 'media/youtube-token.json') await rm(path.join(local, f)); }
  assert.deepEqual(strayKeys(local).map(p => path.relative(local, p).split(path.sep).join('/')).sort(), ['crawl/cookies.json', 'media/a/b/phone-tls.key', 'media/youtube-token.json', 'x/Login Data']);
  const r = check();
  assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /youtube-token\.json/);
});
