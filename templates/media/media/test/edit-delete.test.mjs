// 剪辑清单里删本地项目：目录挪进废纸篓（重名加时刻）、清单里没了；已经发布的、不在本地的、带路径的都不删
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { createEditEngine } from '../edit/edit-engine.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { createCutTools } from '../edit/cut-tools.mjs';
import { createPhoneShoot } from '../edit/phone-shoot.mjs';

test('删项目：挪进废纸篓找得回来，清单里拿掉，再删同名的不覆盖；只认本地的', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'del-')));
  const repo = path.join(root, 'repo'), trash = path.join(root, 'Trash');
  await mkdir(path.join(repo, 'videos', '不要了', 'sources'), { recursive: true });
  await writeFile(path.join(repo, 'videos', '不要了', 'sources', 'a.mp4'), 'x');
  await mkdir(path.join(repo, 'videos', '留着', 'sources'), { recursive: true });
  await writeFile(path.join(repo, 'videos', '留着', 'sources', 'b.mp4'), 'x');
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), trashDir: trash });
  const names = async () => (await edit.page(0, 30)).sessions.map(s => s.title);
  assert.deepEqual((await names()).sort(), ['不要了', '留着']);
  await edit.remove('p:不要了');
  assert.deepEqual(await names(), ['留着']);
  assert.deepEqual(await readdir(path.join(trash, '不要了', 'sources')), ['a.mp4'], '整个目录在废纸篓里');
  // 新开一个同名的再删：不覆盖废纸篓里那个
  await edit.create('不要了');
  assert.deepEqual((await names()).sort(), ['不要了', '留着']);
  await edit.remove('p:不要了');
  assert.deepEqual(await names(), ['留着']);
  assert.equal((await readdir(trash)).filter(n => n.startsWith('不要了')).length, 2);
  for (const bad of ['v:abc', 'p:../留着', 'p:没有这个', '']) await assert.rejects(edit.remove(bad), bad);
  assert.deepEqual(await names(), ['留着']);
});

async function nested() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'del-exact-'))), repo = path.join(root, 'repo'), videos = path.join(repo, 'videos');
  for (const [rel, name] of [['同名', '同名'], ['合集', '合集'], ['合集/同名', '显示名']]) {
    for (const d of ['.catbox', 'project', 'sources']) await mkdir(path.join(videos, rel, d), { recursive: true });
    await writeFile(path.join(videos, rel, '.catbox', 'chat.json'), JSON.stringify({ name }));
  }
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), termFile: path.join(root, 'none.json'), desktopDir: 'off', catboxUrl: '', transcriptRoot: path.join(root, 'none'), trashDir: path.join(root, 'Trash'),
    fetchImpl: async () => Response.json([{ id: 'vp', name: '同名', created: '1' }]) });
  return { root, edit, child: path.join(videos, '合集', '同名') };
}

test('重复删同一个项目：第二次报错，不误删下级同名的；显示名也删不了', async () => {
  const { edit, child } = await nested();
  await edit.remove('p:同名');
  await assert.rejects(edit.remove('p:同名'), /只能删本地的项目/);
  await assert.rejects(edit.remove('p:显示名'), /只能删本地的项目/);
  assert.ok(existsSync(child));
  await edit.remove('p:合集/同名');
  assert.ok(!existsSync(child));
});

test('写入只认精确编号：删掉的项目再上传、存稿、开会话都不落到下级同名的；读取照旧兼容短编号', async () => {
  const { root, edit, child } = await nested();
  await edit.remove('p:同名');
  assert.equal((await edit.dirFor('p:同名'))?.dir, child, '读取兼容');
  assert.equal(await edit.dirFor('p:同名', { exact: true }), null);
  const cut = createEditCut({ dirFor: edit.dirFor, vibecutFor: edit.vibecutFor, sendFile: () => {} }), shoot = createPhoneShoot({ dirFor: edit.dirFor, videosDir: path.join(root, 'repo', 'videos'), inboxDir: path.join(root, 'inbox') });
  const call = async (part, method, url, body, headers = {}) => {
    const req = Object.assign(Readable.from([Buffer.from('音频')]), { method, headers }); let out;
    const res = { writeHead: (code, h) => { out = { code, ...h }; }, end: () => {} };
    await part.handle({ req, res, url: new URL(url, 'http://127.0.0.1'), send: (code, b) => { out = { code, ...b }; }, body: async () => body });
    return out;
  };
  const short = encodeURIComponent('p:同名'), full = encodeURIComponent('p:合集/同名');
  assert.equal((await call(edit, 'POST', `/api/edit/upload?id=${short}&name=a.m4a`)).code, 404);
  assert.deepEqual(await readdir(path.join(child, 'sources')), []);
  assert.equal((await call(cut, 'POST', '/edit/cut/script', { id: 'p:同名', text: '写错地方', from: '', seq: 1 })).code, 404);
  assert.ok(!existsSync(path.join(child, 'project', '文案.txt')));
  assert.equal((await call(shoot, 'POST', '/edit/cut/shoot', { id: 'p:同名' })).code, 404);
  assert.equal((await call(edit, 'GET', `/api/edit/resolve?id=${short}`)).code, 404);
  assert.equal((await call(edit, 'POST', '/api/edit/native', { id: 'p:同名', agent: 'claude', native: 'abcdefgh-1' })).code, 400);
  // 加素材、导出，和往剪辑后台里存
  const versions = async (id, opts) => ((await edit.dirFor(id, opts)) ? [{ id: '', label: '剪辑', file: path.join(child, 'project', '剪辑.otio') }] : []);
  const tools = createCutTools({ dirFor: edit.dirFor, versions, cli: path.join(root, '没有.mjs') });
  assert.equal(await tools.add('p:同名', ['a.m4a']), null);
  assert.deepEqual(await tools.startExport('p:同名'), { status: 'none' });
  await mkdir(path.join(root, 'repo', '.local', 'ai-cut'), { recursive: true });
  await writeFile(path.join(root, 'repo', '.local', 'ai-cut', 'runtime.json'), JSON.stringify({ url: 'http://127.0.0.1:9/?token=t' }));
  assert.equal((await edit.vibecutFor('p:同名'))?.project, 'vp', '读取兼容');
  assert.equal(await edit.vibecutFor('p:同名', { exact: true }), null);
  assert.equal((await edit.vibecutFor('p:合集/同名', { exact: true }))?.project, 'vp');
  // 录像页用短编号打开的，先换成精确编号，后面的录音和存稿才有地方落
  const page = await call(cut, 'GET', `/edit/cut/recorder?id=${short}&phone=1`);
  assert.equal(page.code, 302);
  assert.equal(new URLSearchParams(page.Location).get('id'), 'p:合集/同名');
  assert.equal((await call(edit, 'POST', `/api/edit/upload?id=${full}&name=a.m4a`)).code, 200);
  assert.deepEqual(await readdir(path.join(child, 'sources')), ['a.m4a']);
  assert.equal((await call(cut, 'POST', '/edit/cut/script', { id: 'p:合集/同名', text: '对的', from: '', seq: 1 })).code, 200);
});

test('剪辑页拿着删掉的旧编号来开：不给下级同名的那条新建工程', async () => {
  const { root, edit, child } = await nested();
  await edit.remove('p:同名');
  const engine = createEditEngine({ mainRoot: path.join(root, 'repo'), dirFor: edit.dirFor, videosDir: path.join(root, 'repo', 'videos') });
  let code = 0;
  const open = id => engine.handle({ req: { method: 'GET', headers: {} }, res: {}, url: new URL(`http://127.0.0.1/api/edit/engine?id=${encodeURIComponent(id)}`), send: c => { code = c; } });
  await open('p:同名');
  assert.equal(code, 404);
  assert.equal(existsSync(path.join(child, 'project', '剪辑.otio')), false);
  await open('p:合集/同名');
  assert.equal(code, 200);
});
