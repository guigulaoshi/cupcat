// 剪辑清单认哪些本地项目：sources/drafts/final 里直接放着音视频的、放在它们下一层子文件夹里的都算；只有文稿、草图的不算
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditProjects } from '../edit/edit-projects.mjs';

test('清单：素材放在 sources、drafts 下一层子文件夹里的项目也列出来，录像、文件标签找得到目录', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'list-')));
  const repo = path.join(root, 'repo'), videos = path.join(repo, 'videos');
  const put = async (rel, body = 'x') => { const f = path.join(videos, rel); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, body); };
  await put('直接放/sources/a.mp4');
  await put('子文件夹/sources/回转寿司/b.mp4');
  await put('子文件夹/project/文案.txt', '稿子');
  await put('待审子文件夹/drafts/干净素材/c.MOV');
  await put('只有文稿/project/文稿/提纲.md');
  await put('只有图/sources/草图/d.png');
  await put('太深/sources/x/y/e.mp4');
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), trashDir: path.join(root, 'Trash') });
  const names = (await edit.page(0, 30)).sessions.map(s => s.title).sort();
  assert.deepEqual(names, ['子文件夹', '待审子文件夹', '直接放'].sort());
  assert.equal((await edit.dirFor('p:子文件夹'))?.dir, path.join(videos, '子文件夹'));
  assert.equal(await edit.dirFor('p:只有文稿'), null);
});

test('新建项目：CatBox 建的空项目（有 .catbox/ 和 project/）即使在清单缓存期内也立刻认得出目录，不会报没有项目目录；create 同步建齐标准子目录', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'list-new-')));
  const repo = path.join(root, 'repo'), videos = path.join(repo, 'videos');
  await mkdir(path.join(videos, '已有项目/sources'), { recursive: true });
  await writeFile(path.join(videos, '已有项目/sources/a.mp4'), 'x');
  // 只有 .catbox/ 没有 project/（如已发布清理过但聊过天的目录）不算正在剪
  await mkdir(path.join(videos, '已归档只聊过/.catbox'), { recursive: true });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), trashDir: path.join(root, 'Trash') });

  // 先预热 30 秒缓存
  assert.deepEqual((await edit.page(0, 30)).sessions.map(s => s.title), ['已有项目']);

  // 模拟 CatBox 点「+」新建项目：落盘 .catbox/ + project/（还没录任何素材），且 chat.json 改了显示名
  await mkdir(path.join(videos, '刚建的项目/.catbox'), { recursive: true });
  await mkdir(path.join(videos, '刚建的项目/project'), { recursive: true });
  await writeFile(path.join(videos, '刚建的项目/.catbox/chat.json'), JSON.stringify({ id: '刚建的项目', template: 'vibecut', name: '显示新名字' }));

  // 不必等 30 秒缓存过期，按目录名或 chat.json 显示名都能立刻返回项目目录（录像/资料不再 404）
  assert.equal((await edit.dirFor('p:刚建的项目'))?.dir, path.join(videos, '刚建的项目'));
  assert.equal((await edit.dirFor('p:显示新名字'))?.dir, path.join(videos, '刚建的项目'));
  assert.equal(await edit.dirFor('p:已归档只聊过'), null);

  // edit.create 也同步建齐 sources / drafts / project / final
  await edit.create('手动新开');
  for (const sub of ['sources', 'drafts', 'project', 'final']) {
    assert.ok((await stat(path.join(videos, '手动新开', sub))).isDirectory(), sub);
  }
});

test('视频对话下面再挂的下级视频对话：列进清单，按目录名或对话名都找得到它自己的目录；跟第一层重名的让给第一层', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'list-nested-')));
  const repo = path.join(root, 'repo'), videos = path.join(repo, 'videos');
  const chat = async (rel, name) => {
    for (const sub of ['.catbox', 'project']) await mkdir(path.join(videos, rel, sub), { recursive: true });
    await writeFile(path.join(videos, rel, '.catbox', 'chat.json'), JSON.stringify({ id: path.basename(rel), template: 'vibecut', name }));
  };
  await chat('上级', '上级');
  await chat('上级/英文版', '上级 英文版');
  await chat('上级/英文版/再下级', '再下级');
  await chat('同名', '同名');
  await chat('上级/同名', '下级同名');
  await mkdir(path.join(videos, '上级', 'sources', '不是对话'), { recursive: true });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), trashDir: path.join(root, 'Trash') });
  const names = (await edit.page(0, 30)).sessions.map(s => s.title).sort();
  assert.deepEqual(names, ['上级', '同名', '英文版', '再下级'].sort());
  assert.equal((await edit.dirFor('p:英文版'))?.dir, path.join(videos, '上级', '英文版'));
  assert.equal((await edit.dirFor('p:上级 英文版'))?.dir, path.join(videos, '上级', '英文版'));
  assert.equal((await edit.dirFor('p:再下级'))?.dir, path.join(videos, '上级', '英文版', '再下级'));
  assert.equal((await edit.dirFor('p:同名'))?.dir, path.join(videos, '同名'));
  assert.equal(await edit.dirFor('p:不是对话'), null);
});
