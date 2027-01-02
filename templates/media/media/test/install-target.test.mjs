// CupCat 的 install.mjs 装到哪一套：在一套 CatBox 的对话里替另一套装时，对话继承来的 CATBOX_EDIT_DIR、CATBOX_API 指的是外面这一套，
// 明确给的 --port / 根目录 / 命令前另写的 CATBOX_PORT 要盖过它们；登记对话也只登记到目录所在的那一套
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// install.mjs 在私有仓库里放 templates/media/oss/root/，导出的 CupCat 仓库里在仓库根目录：两处都找
const here = path.dirname(fileURLToPath(import.meta.url));
const script = [path.join(here, '..', '..', 'oss', 'root', 'install.mjs'), path.join(here, '..', '..', '..', '..', 'install.mjs')].find(f => existsSync(f));
const run = (args, env) => new Promise(r => execFile(process.execPath, [path.join(env.KIT, 'install.mjs'), ...args], { env: { PATH: process.env.PATH, HOME: env.HOME, ...env.vars } }, (err, stdout, stderr) => r({ code: err?.code || 0, out: stdout + stderr })));

async function fakeSet(top, name) {
  const root = path.join(top, name);
  await mkdir(path.join(root, 'platform'), { recursive: true }); await writeFile(path.join(root, 'platform', 'server.mjs'), '');
  await mkdir(path.join(root, 'chats', '猫窝'), { recursive: true });
  const added = [];
  const srv = http.createServer(async (req, res) => {
    if (req.url === '/api/tree') { res.end(JSON.stringify({ chats: path.join(root, 'chats'), nodes: [] })); return; }
    if (req.url === '/api/tree/add') { let b = ''; for await (const c of req) b += c; added.push(JSON.parse(b)); res.end('{}'); return; }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { root, added, port: srv.address().port, close: () => srv.close() };
}

test('在外面这一套的对话里替另一套装：给了 --port 或命令前的 CATBOX_PORT 就装进另一套、登记到另一套；什么都不给装外面这一套', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-install-'));
  const kit = path.join(top, 'CupCat');
  await mkdir(path.join(kit, 'templates/media/media/config'), { recursive: true });
  await copyFile(script, path.join(kit, 'install.mjs'));
  // 它引用的兼容层在旁边的 scripts/ 里
  await mkdir(path.join(kit, 'scripts'), { recursive: true });
  await copyFile(path.join(path.dirname(script), 'scripts', 'portable.mjs'), path.join(kit, 'scripts', 'portable.mjs'));
  await writeFile(path.join(kit, 'templates/media/media/config/profile.example.json'), '{}');
  const outer = await fakeSet(top, 'outer'), other = await fakeSet(top, 'other');
  // 对话继承来的：指着外面这一套
  const chatEnv = { CATBOX_EDIT_DIR: path.join(outer.root, 'chats', '猫窝'), CATBOX_API: `http://127.0.0.1:${outer.port}` };
  const env = vars => ({ KIT: kit, HOME: top, vars });
  try {
    let r = await run(['--port', String(other.port)], env(chatEnv));
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(path.join(other.root, 'chats', 'media', '.catbox', 'chat.json')), `装进另一套：${r.out}`);
    assert.equal(existsSync(path.join(outer.root, 'chats', 'media')), false, '外面这一套不动');
    assert.deepEqual(other.added.map(x => x.dir), [path.join(other.root, 'chats', 'media')], '登记到另一套');
    assert.equal(other.added[0].name, '哈基杯');
    assert.equal(outer.added.length, 0);

    await rm(path.join(other.root, 'chats', 'media'), { recursive: true }); other.added.length = 0;
    r = await run([], env({ ...chatEnv, CATBOX_PORT: String(other.port) }));
    assert.ok(existsSync(path.join(other.root, 'chats', 'media')), `命令前写的 CATBOX_PORT 也算：${r.out}`);
    assert.equal(other.added.length, 1);

    // 给了根目录又指了服务，但两边不是同一套：装进给的目录，不登记到那个服务上
    await rm(path.join(other.root, 'chats', 'media'), { recursive: true }); other.added.length = 0;
    r = await run([other.root, '--port', String(outer.port)], env(chatEnv));
    assert.ok(existsSync(path.join(other.root, 'chats', 'media')));
    assert.equal(outer.added.length, 0, `不登记到别的那一套：${r.out}`);

    // 什么都不给：装进对话所在的这一套
    r = await run([], env(chatEnv));
    assert.ok(existsSync(path.join(outer.root, 'chats', 'media')), r.out);
    assert.equal(outer.added.length, 1);

    // 指了另一套但连不上：说清楚，不装
    r = await run(['--port', '1'], env(chatEnv));
    assert.notEqual(r.code, 0); assert.match(r.out, /连不上/);
  } finally { outer.close(); other.close(); await rm(top, { recursive: true, force: true }); }
});

test('桌面免安装版（dmg / zip）：程序在应用里面，外面的目录只有 chats/、templates/、skills/，照样能装；什么都没有的目录不装', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-install-packaged-'));
  const kit = path.join(top, 'CupCat'), root = path.join(top, 'packaged'), empty = path.join(top, 'empty');
  await mkdir(path.join(kit, 'templates/media/media/config'), { recursive: true });
  await mkdir(path.join(kit, 'scripts'), { recursive: true });
  await copyFile(script, path.join(kit, 'install.mjs'));
  await copyFile(path.join(path.dirname(script), 'scripts', 'portable.mjs'), path.join(kit, 'scripts', 'portable.mjs'));
  await writeFile(path.join(kit, 'templates/media/media/config/profile.example.json'), '{}');
  for (const d of ['chats', 'templates', 'skills']) await mkdir(path.join(root, d), { recursive: true });
  await mkdir(empty);
  const env = { KIT: kit, HOME: top, vars: { USERPROFILE: top } };
  try {
    let r = await run([root], env);
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(path.join(root, 'templates', 'media', 'media', 'config', 'profile.json')), `模板链好了：${r.out}`);
    assert.ok(existsSync(path.join(root, 'chats', 'media', '.catbox', 'chat.json')));

    r = await run([empty], env);
    assert.notEqual(r.code, 0); assert.match(r.out, /先装 CatBox/);
    assert.equal(existsSync(path.join(empty, 'chats')), false);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('导出的模板和技能，安装脚本都链进去（Windows 不装直播）', async () => {
  // 私有仓库里看导出清单；导出的仓库里没有清单，看仓库里实际有哪些
  const oss = path.join(here, '..', '..', 'oss.json'), text = await readFile(script, 'utf8'), top = path.dirname(script);
  const listed = existsSync(oss) ? JSON.parse(await readFile(oss, 'utf8')).include.map(x => x.to).filter(x => /^(templates|skills)\//.test(x))
    : (await Promise.all(['templates', 'skills'].map(async d => (await readdir(path.join(top, d), { withFileTypes: true })).filter(e => e.isDirectory()).map(e => `${d}/${e.name}`)))).flat();
  assert.ok(listed.length > 3);
  const parts = win => Function('WIN', `return ${/^const parts = (.+);$/m.exec(text)[1]}`)(win);
  assert.deepEqual(parts(false).sort(), [...listed].sort());
  assert.deepEqual(parts(true).sort(), listed.filter(x => x !== 'templates/live').sort());
});
