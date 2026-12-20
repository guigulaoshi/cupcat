// 剪辑清单里删本地项目：目录挪进废纸篓（重名加时刻）、清单里没了；已经发布的、不在本地的、带路径的都不删
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditProjects } from '../edit/edit-projects.mjs';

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
