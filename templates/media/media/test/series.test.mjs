// 视频合集模板：合集总览接口（edit/edit-series.mjs）、左栏置顶「合集」分组（bin/videos.mjs）与剪辑清单跳过合集容器本身
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditSeries, seriesDirOf } from '../edit/edit-series.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { createEditMaterials } from '../edit/edit-materials.mjs';
import { createEditFiles } from '../edit/edit-files.mjs';
import { createPlatformChats } from '../common/platform-chat.mjs';
import { ingest } from '../common/db.mjs';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const videosBin = path.resolve(here, '..', 'bin', 'videos.mjs');

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'cupcat-series-'));
  const videos = path.join(root, 'videos');
  const db = path.join(root, '.local', 'media', 'media.sqlite3');
  await mkdir(path.join(root, '.local', 'media'), { recursive: true });

  // 视频合集容器（只有 sources/，没有 project/）
  const seriesDir = path.join(videos, '系列合集');
  await mkdir(path.join(seriesDir, '.catbox'), { recursive: true });
  await mkdir(path.join(seriesDir, 'sources'), { recursive: true });
  await writeFile(path.join(seriesDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'series1', name: '系列合集', template: 'series' }));
  // 公共素材放 sources/，验证 edit-projects 不会把合集容器误当成可剪辑视频
  await writeFile(path.join(seriesDir, 'sources', '片头.mp4'), 'stub');

  // 第 1 集：已发布 + 有封面
  const ep1 = path.join(seriesDir, '第1集');
  await mkdir(path.join(ep1, '.catbox'), { recursive: true });
  await mkdir(path.join(ep1, 'project'), { recursive: true });
  await mkdir(path.join(ep1, 'final'), { recursive: true });
  await writeFile(path.join(ep1, '.catbox', 'chat.json'), JSON.stringify({ id: 'ep1', name: '第1集：开篇', template: 'vibecut' }));
  await writeFile(path.join(ep1, 'final', '封面.png'), 'png');
  await writeFile(path.join(ep1, 'project', 'deliverables.json'), JSON.stringify({
    covers: [{ name: '封面', path: 'final/封面.png' }],
    copy: [{ name: '标题', text: '第一集完整标题' }],
    plan: { platforms: ['douyin', 'bilibili'] },
  }));

  // 第 2 集：定时中
  const ep2 = path.join(seriesDir, '第2集');
  await mkdir(path.join(ep2, '.catbox'), { recursive: true });
  await mkdir(path.join(ep2, 'project'), { recursive: true });
  await writeFile(path.join(ep2, '.catbox', 'chat.json'), JSON.stringify({ id: 'ep2', name: '第2集：进阶', template: 'vibecut' }));
  await writeFile(path.join(ep2, 'project', 'deliverables.json'), JSON.stringify({
    plan: { platforms: ['douyin', 'youtube'] },
  }));

  // 第 3 集：草稿
  const ep3 = path.join(seriesDir, '第3集');
  await mkdir(path.join(ep3, '.catbox'), { recursive: true });
  await mkdir(path.join(ep3, 'project'), { recursive: true });
  await writeFile(path.join(ep3, '.catbox', 'chat.json'), JSON.stringify({ id: 'ep3', name: '第3集', template: 'vibecut' }));

  // 一条普通顶层单视频（验证左栏合集排在单视频前面）
  const solo = path.join(videos, '单独视频');
  await mkdir(path.join(solo, '.catbox'), { recursive: true });
  await mkdir(path.join(solo, 'project'), { recursive: true });
  await writeFile(path.join(solo, '.catbox', 'chat.json'), JSON.stringify({ id: 'solo', name: '单独视频', template: 'vibecut' }));

  const future = new Date(Date.now() + 86400e3).toISOString();
  await ingest([
    { record_type: 'video_record', project: '系列合集/第1集', kind: 'publish', target: 'douyin', status: 'published', title: '第一集完整标题' },
    { record_type: 'video_record', project: '系列合集/第1集', kind: 'publish', target: 'bilibili', status: 'published', title: '第一集完整标题' },
    { record_type: 'video_record', project: '系列合集/第2集', kind: 'publish', target: 'douyin', status: 'scheduled', scheduled_at: future },
  ], { db });

  return { root, videos, db, seriesDir };
}

test('合集总览接口：汇总分集封面、状态与各平台进度，并拒绝越权路径', async () => {
  const { root, videos, db, seriesDir } = await makeFixture();
  try {
    // 平台的编号带着上级；chat.json 里只有自己那一截，拿去跳是找不到的
    const chats = createPlatformChats({ api: 'http://x', fetchImpl: async () => Response.json({ chats: ['第1集', '第2集'].map(n => ({ id: `media.series1.${n}`, dir: path.join(seriesDir, n) })) }) });
    const api = createEditSeries({ videosDir: videos, db, chatsAt: chats.chatsAt });
    const call = async q => {
      let status = 0, body = null;
      await api.handle({ req: { method: 'GET' }, url: new URL(`http://127.0.0.1/edit/series/data?${q}`), send: (s, b) => { status = s; body = b; } });
      return { status, body };
    };

    const ok = await call(`dir=${encodeURIComponent(seriesDir)}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.name, '系列合集');
    assert.deepEqual(ok.body.counts, { total: 3, draft: 1, scheduled: 1, publishing: 0, published: 1 });
    assert.equal(ok.body.episodes.length, 3);

    const [e1, e2, e3] = ok.body.episodes;
    assert.equal(e1.name, '第1集：开篇');
    assert.equal(e1.title, '第一集完整标题');
    assert.equal(e1.chatId, 'media.series1.第1集');
    assert.equal(e3.chatId, '', '平台上没有的不能点');
    assert.equal(e1.status, 'published');
    assert.match(e1.cover, /^\/edit\/files\/thumb\?/);
    assert.deepEqual(e1.platforms.map(p => [p.id, p.status]), [['douyin', 'published'], ['bilibili', 'published']]);

    assert.equal(e2.status, 'scheduled');
    assert.deepEqual(e2.platforms.map(p => [p.id, p.status]), [['douyin', 'scheduled'], ['youtube', 'planned']]);

    assert.equal(e3.status, 'draft');
    assert.equal(e3.cover, '');

    // 越权或不存在目录返回 404
    const outside = await call(`dir=${encodeURIComponent(root)}`);
    assert.equal(outside.status, 404);
    const missing = await call(`dir=${encodeURIComponent(path.join(videos, '不存在'))}`);
    assert.equal(missing.status, 404);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('左栏列表（bin/videos.mjs）：视频合集独立归入置顶「合集」分组，分集挂在 children 下', async () => {
  const { root, db } = await makeFixture();
  try {
    const { stdout } = await execFileAsync(process.execPath, [videosBin], {
      cwd: root,
      env: { ...process.env, INTERACTION_STORE_DB: db },
    });
    const tree = JSON.parse(stdout);
    assert.equal(tree.length, 2);
    assert.equal(tree[0].name, '系列合集');
    assert.equal(tree[0].group, '合集');
    assert.equal(tree[0].id, 'series1');
    assert.equal(tree[0].children.length, 3);
    assert.deepEqual(tree[0].children.map(c => [c.name, c.group]), [
      ['第3集', '草稿'],
      ['第2集：进阶', '定时'],
      ['第1集：开篇', '已发布'],
    ]);
    assert.equal(tree[1].name, '单独视频');
    assert.equal(tree[1].group, '草稿');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('剪辑清单（edit-projects.mjs）：跳过视频合集容器本身，只列其下分集与单视频', async () => {
  const { root, db } = await makeFixture();
  try {
    const edit = createEditProjects({ mainRoot: root, cacheDir: path.join(root, '.local', 'thumbs'), db, desktopDir: 'off', published: async () => [] });
    let body = null;
    await edit.handle({ req: { method: 'GET' }, url: new URL('http://127.0.0.1/api/edit/sessions'), send: (_s, b) => { body = b; } });
    const ids = (body?.sessions || []).map(x => x.id);
    assert.ok(!ids.includes('p:系列合集'), `合集容器不应出现在剪辑清单：${ids}`);
    assert.ok(ids.includes('p:系列合集/第1集'));
    assert.ok(ids.includes('p:系列合集/第2集'));
    assert.ok(ids.includes('p:系列合集/第3集'));
    assert.ok(ids.includes('p:单独视频'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('合集和其中一集同名、别的合集也有同名的一集、某集的 chat.json 写坏了：各认各的，一集不少', async () => {
  const { root, videos, db } = await makeFixture();
  try {
    const chat = async (rel, json) => {
      const dir = path.join(videos, ...rel.split('/'));
      await mkdir(path.join(dir, '.catbox'), { recursive: true });
      if (json?.template !== 'series') await mkdir(path.join(dir, 'project'), { recursive: true });
      await writeFile(path.join(dir, '.catbox', 'chat.json'), json ? JSON.stringify(json) : '{坏了');
      return dir;
    };
    const same = await chat('同名', { id: 'same', name: '同名', template: 'series' });
    await chat('同名/同名', { id: 'e1', name: '同名', template: 'vibecut' });
    const first = await chat('同名/第1集', { id: 'e2', name: '第1集', template: 'vibecut' });
    await writeFile(path.join(first, 'project', 'deliverables.json'), JSON.stringify({ copy: [{ name: '标题', text: '乙的第一集' }] }));
    await chat('同名/第9集', null);
    // 老记录只有末级目录名、没有完整路径：标题对得上的是「同名」里那一集
    await ingest([{ record_type: 'video_record', project: '第1集', kind: 'publish', target: 'youtube', status: 'published', title: '乙的第一集' }], { db });
    const api = createEditSeries({ videosDir: videos, db });
    const call = async q => { let body = null; await api.handle({ req: { method: 'GET' }, url: new URL(`http://x/edit/series/data?${new URLSearchParams(q)}`), send: (_s, b) => { body = b; } }); return body; };
    for (const q of [{ dir: same }, { id: 'p:同名' }]) {
      const got = await call(q);
      assert.deepEqual(got.episodes.map(e => e.key).sort(), ['同名/第1集', '同名/第9集', '同名/同名'].sort());
      assert.equal(got.episodes.find(e => e.key === '同名/第1集').status, 'published');
    }
    const other = await call({ id: 'p:系列合集' });
    assert.ok(!other.episodes.find(e => e.key === '系列合集/第1集').platforms.some(p => p.id === 'youtube'), '别的合集同名那一集的记录不认到这里');
    assert.ok((await call({ id: 'p:单独视频' })).error, '不是合集的不认');

    // 「资料」页：合集目录里的图、文档都取得到，越界的不给
    await mkdir(path.join(same, 'sources'), { recursive: true });
    await writeFile(path.join(same, 'sources', '共用.png'), 'png');
    const dirFor = async id => seriesDirOf(videos, { id });
    const materials = createEditMaterials({ dirFor, idForDir: () => 'p:同名' });
    let data = null;
    await materials.handle({ req: { method: 'GET' }, url: new URL(`http://x/edit/materials/data?${new URLSearchParams({ dir: same })}`), send: (_s, b) => { data = b; }, res: null });
    assert.deepEqual(data.images.map(g => g.items.map(i => i.path)), [['sources/共用.png']]);
    const sent = [], files = createEditFiles({ dirFor, cacheDir: path.join(root, '.local', 'files'), sendFile: (_q, _r, f) => { sent.push(path.basename(f)); } });
    const raw = async p => { let status = 200; await files.handle({ req: { method: 'GET', headers: {} }, res: { writeHead: s => { status = s; }, end() {}, setHeader() {} }, url: new URL(`http://x/edit/files/raw?${new URLSearchParams({ id: data.id, path: p })}`), send: s => { status = s; } }); return status; };
    await raw('sources/共用.png');
    assert.deepEqual(sent, ['共用.png']);
    assert.equal(await raw('../单独视频/.catbox/chat.json'), 404);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
