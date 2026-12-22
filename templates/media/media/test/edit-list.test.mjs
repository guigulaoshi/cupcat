// 剪辑清单认哪些本地项目：sources/drafts/final 里直接放着音视频的、放在它们下一层子文件夹里的都算；只有文稿、草图的不算
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { ingest } from '../common/db.mjs';
import { cp, mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createEditProjects } from '../edit/edit-projects.mjs';

const run = promisify(execFile);

test('发布记录从仓库或下级视频运行时都用自媒体对话的数据目录', async t => {
  const repo = await realpath(await mkdtemp(path.join(tmpdir(), 'media-root-')));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const own = path.join(repo, 'chats', 'media');
  const child = path.join(own, 'videos', 'parent', 'child');
  const code = path.join(repo, 'templates', 'media', 'media', 'common');
  await run('git', ['init', '-q', repo]);
  await mkdir(code, { recursive: true });
  await mkdir(path.join(repo, '.local', 'media'), { recursive: true });
  await mkdir(path.join(own, '.catbox'), { recursive: true });
  await mkdir(path.join(child, '.catbox'), { recursive: true });
  await writeFile(path.join(own, '.catbox', 'chat.json'), '{"template":"media"}');
  await writeFile(path.join(child, '.catbox', 'chat.json'), '{"template":"vibecut"}');
  for (const file of ['paths.mjs', 'media-chat.mjs']) await cp(new URL(`../common/${file}`, import.meta.url), path.join(code, file));
  const env = { ...process.env };
  delete env.CUPCAT_MAIN_ROOT;
  const args = ['--input-type=module', '-e', 'const {localData} = await import(process.argv[1]);console.log(localData());'];
  for (const cwd of [repo, child]) {
    const { stdout } = await run(process.execPath, [...args, pathToFileURL(path.join(code, 'paths.mjs')).href], { cwd, env });
    assert.equal(stdout.trim(), path.join(own, '.local', 'media'));
  }
});

test('左栏直接读发布库：各级角标、同名隔离、到点切换和归档都取同一份状态', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'video-groups-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.now(), future = new Date(now + 3600e3).toISOString(), past = new Date(now - 3600e3).toISOString();
  const db = path.join(root, 'db.sqlite3');
  for (const [rel, title] of [['组合', '甲片'], ['组合/演示', '甲版演示'], ['组合/演示/修订', '甲版修订'], ['另一组', '乙片'], ['另一组/演示', '乙版演示']]) {
    const dir = path.join(root, 'videos', rel);
    await mkdir(path.join(dir, 'project'), { recursive: true });
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), '{"template":"vibecut"}');
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ copy: [{ name: '标题', text: title }] }));
  }
  const save = rows => ingest(rows.map(([project, title, target, status, scheduled_at]) => ({
    record_type: 'video_record', kind: 'publish', project, title, target, status, scheduled_at,
  })), { db });
  await save([
    ['组合', '甲片', 'douyin', 'scheduled_verified', past],
    ['演示', '甲版演示', 'douyin', 'scheduled_verified', future],
    ['演示', '不知是哪版', 'wechat', 'blocked'],
    ['组合/演示/修订', '甲版修订', 'youtube', 'published'],
    ['已归档', '旧稿', 'douyin', 'scheduled', future],
  ]);
  const env = { ...process.env, INTERACTION_STORE_DB: db, CUPCAT_URL: 'http://127.0.0.1:1' };
  const read = async () => JSON.parse((await run(process.execPath, [fileURLToPath(new URL('../bin/videos.mjs', import.meta.url))], { cwd: root, env })).stdout);
  const list = await read();
  const a = list.find(x => x.name === '组合'), b = list.find(x => x.name === '另一组');
  assert.equal(a.group, '已发布', '未写交付排期的项目只看实际记录，时刻到了不退回草稿');
  assert.equal(a.children[0].group, '定时');
  assert.equal(a.children[0].children[0].group, '已发布');
  assert.equal(b.children[0].group, '草稿', '相同目录名不能共享定时记录');
  assert.equal(list.length, 2, '归档只留发布记录');
  let clock = now;
  const edit = createEditProjects({ mainRoot: root, db, catboxUrl: '', now: () => clock });
  const groups = async () => Object.fromEntries((await edit.page(0, 50)).sessions.map(s => [s.id, s.pub ? '已发布' : s.scheduled ? '定时' : s.publishing ? '发布中' : '草稿']));
  assert.deepEqual([await groups().then(x => x['p:组合/演示']), await groups().then(x => x['p:另一组/演示'])], ['定时', '草稿']);
  assert.equal(await edit.dirFor('p:演示'), null, '同名旧入口无法判断时不打开另一条视频');
  await save([['另一组/演示', '乙版演示', 'douyin', 'scheduled', future]]);
  assert.equal((await groups())['p:另一组/演示'], '定时', '另一个进程写库后已有的剪辑缓存也及时失效');
  clock += 3600e3;
  assert.equal((await groups())['p:组合/演示'], '已发布');
  await rm(path.join(root, 'videos', '组合', '演示'), { recursive: true });
  assert.equal((await read()).find(x => x.name === '组合').children, undefined);
  await save([['演示', '甲版演示', 'bilibili', 'published']]);
  assert.equal((await read()).find(x => x.name === '另一组').children[0].group, '定时', '只剩一条同名的，标题对不上也不认领别人的旧记录');
});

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

test('各层视频都列进清单，兼容唯一的旧短编号，同名的按完整路径打开', async () => {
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
  assert.deepEqual(names, ['上级', '同名', '同名', '英文版', '再下级'].sort());
  assert.equal((await edit.dirFor('p:英文版'))?.dir, path.join(videos, '上级', '英文版'));
  assert.equal((await edit.dirFor('p:上级 英文版'))?.dir, path.join(videos, '上级', '英文版'));
  assert.equal((await edit.dirFor('p:再下级'))?.dir, path.join(videos, '上级', '英文版', '再下级'));
  assert.equal((await edit.dirFor('p:同名'))?.dir, path.join(videos, '同名'));
  assert.equal((await edit.dirFor('p:上级/同名'))?.dir, path.join(videos, '上级', '同名'));
  assert.equal(await edit.dirFor('p:不是对话'), null);
});
