// 定时稿到点：发布记录里各平台都是 scheduled、定的时间已经过了，剪辑清单把它算成已发布，不退回草稿
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { ingest } from '../common/db.mjs';

const NOW = Date.parse('2040-06-16T14:00:00Z');
const rec = (db, project, target, status, at) => ingest([{ record_type: 'video_record', project, kind: 'publish', target, status, scheduled_at: at }], { db });

test('到点的定时稿算已发布；没到点的仍是定时；有一个平台没到点就还是定时', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'due-')));
  const repo = path.join(root, 'repo'), db = path.join(root, 'store.sqlite3');
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), 'x');
  for (const name of ['到点了', '还没到', '一半到点', '部分已发', '已取消']) {
    await mkdir(path.join(repo, 'videos', name, 'sources'), { recursive: true });
    await mkdir(path.join(repo, 'videos', name, 'project'), { recursive: true });
    await writeFile(path.join(repo, 'videos', name, 'sources', 'a.mp4'), 'x');
    await writeFile(path.join(repo, 'videos', name, 'project', 'deliverables.json'), JSON.stringify({ plan: { at: '2040-06-16T01:00:00Z', platforms: ['douyin', 'bilibili'] } }));
  }
  const past = '2040-06-16T01:00:00Z', later = '2040-06-20T01:00:00Z';
  for (const p of ['douyin', 'bilibili']) { await rec(db, '到点了', p, 'scheduled', past); await rec(db, '还没到', p, 'scheduled', later); }
  await rec(db, '一半到点', 'douyin', 'scheduled', past); await rec(db, '一半到点', 'bilibili', 'scheduled', later);
  await rec(db, '部分已发', 'douyin', 'scheduled_verified', past);
  await rec(db, '已取消', 'douyin', 'scheduled', later);
  await rec(db, '已取消', 'douyin', 'cancelled_by_user', later);
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), db, desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), now: () => NOW });
  const got = Object.fromEntries((await edit.page(0, 30)).sessions.map(s => [s.title, [!!s.pub, !!s.scheduled, !!s.publishing]]));
  assert.deepEqual(got['到点了'], [true, false, false]);
  assert.deepEqual(got['还没到'], [false, true, false]);
  assert.deepEqual(got['一半到点'], [false, true, false]);
  assert.deepEqual(got['部分已发'], [false, false, true]);
  assert.deepEqual(got['已取消'], [false, false, false]);
});
