// 钥匙和登录态只放 CatBox 运行目录的 secrets/media（common/paths.mjs 的 secret）：旧位置 .local/media 里的读到就搬过去；对话目录 .local 里不许再有钥匙类文件（它会进每小时快照）
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { secret, secretsDir, secretsFor, findMainRoot } from '../common/paths.mjs';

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

// 钥匙类文件：令牌、应用凭据、推流码、配对钥匙、私钥、签名钥匙串、Cookie、本机服务口令
const SECRET_NAME = /^(youtube-client|youtube-token|drive-token|bili-live-open|term)\.json$|^(tablet-key|phone-key|access-token|mobile-access-token)$|\.(key|keystore|jks|p12|pfx)$|^client_secret.*\.json$|^cookies(\.(json|txt|sqlite))?$|^login data$/i;
const SKIP = new Set(['node_modules', 'venv', '.venv', 'deps', 'site-packages', 'models', '.git', '.cache', 'cache']);
function scan(dir, depth, out) {
  if (depth < 0) return out;
  let list = []; try { list = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) { if (!SKIP.has(d.name) && !/venv$/.test(d.name)) scan(p, depth - 1, out); }
    else if (SECRET_NAME.test(d.name) && lstatSync(p).isFile()) out.push(p);
  }
  return out;
}

test('对话目录的 .local 里没有钥匙类文件（会进每小时快照）：都在 CatBox 运行目录的 secrets/media', () => {
  const local = path.join(findMainRoot(), '.local');
  const found = scan(local, 4, []).map(p => path.relative(local, p));
  assert.deepEqual(found, [], `这些钥匙还在 .local 里，搬到钥匙目录（node bin/secret-path.mjs <名字> 会搬；不在名单里的手动挪到运行目录的 secrets/media/ 下同样的子路径）：${found.join('、')}`);
});
