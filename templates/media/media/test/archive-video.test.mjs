// 视频归档前清理（bin/archive-video.mjs）：原片和没发出去的成片传 Photos，没核验完就一个都不删；只删视频文件，工程、文稿、图片留着；--dry 只列不动。
// 用临时主目录、临时钥匙目录（没有 Google 授权）和临时库，不碰真数据、不连网。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingest } from '../common/db.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'archive-video.mjs');
const run = (args, env) => new Promise(resolve => execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env } }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'archive-video-')), main = path.join(top, 'main'), video = path.join(top, '新品开箱');
  t.after(() => rm(top, { recursive: true, force: true }));
  await mkdir(path.join(main, '.local', 'media'), { recursive: true });
  for (const d of ['sources', 'final', 'drafts', 'project', '.catbox']) await mkdir(path.join(video, d), { recursive: true });
  await writeFile(path.join(video, 'sources', '口播.mov'), 'x'.repeat(1000));
  await writeFile(path.join(video, 'sources', '截图.png'), 'p');
  await writeFile(path.join(video, 'final', '新品开箱.mp4'), 'y'.repeat(500));
  await writeFile(path.join(video, 'drafts', '试渲染.mp4'), 'z');
  await writeFile(path.join(video, 'project', '剪辑.otio'), '{}');
  await writeFile(path.join(video, '.catbox', 'chat.json'), '{"name":"新品开箱"}');
  const db = path.join(top, 'db.sqlite3');
  const env = { CUPCAT_MAIN_ROOT: main, CUPCAT_SECRETS: path.join(top, 'secrets'), INTERACTION_STORE_DB: db, CATBOX_CONNECTIONS: '0', CATBOX_CHAT_NAME: '新品开箱' };
  return { video, db, env };
}

test('归档前清理：原片和没发出去的成片要传 Photos，草稿视频直接删；工程、图片留着；Photos 没授权时本地一个都不删', async t => {
  const { video, env } = await setup(t);
  const dry = await run([video, '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /传 Photos 再删 sources\/口播\.mov/);
  assert.match(dry.out, /传 Photos 再删 final\/新品开箱\.mp4/);
  assert.match(dry.out, /直接删（能重新做或已发出去） drafts\/试渲染\.mp4/);
  assert.doesNotMatch(dry.out, /截图\.png|剪辑\.otio/);
  const real = await run([video], env);
  assert.equal(real.code, 2, real.out);
  for (const f of ['sources/口播.mov', 'final/新品开箱.mp4', 'drafts/试渲染.mp4', 'project/剪辑.otio']) assert.ok(existsSync(path.join(video, f)), `${f} 不该删`);
});

test('归档前清理：成片已经发出去的不另备，只传原片', async t => {
  const { video, db, env } = await setup(t);
  await ingest([{ record_type: 'video_record', project: '新品开箱', kind: 'publish', target: 'douyin', status: 'published_verified', message: '发了' }], { db });
  const dry = await run([video, '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /传 Photos 1 个（成片已经发出去，不另备）/);
  assert.match(dry.out, /直接删（能重新做或已发出去） final\/新品开箱\.mp4/);
});

test('归档前清理：public_verified、已到点 scheduled 及目录名别名都认作已发布；未到点 scheduled 和待提交仍传成片', async t => {
  // 1. 未到点定时 + 待提交：不算已发布，仍传 final/ 成片
  {
    const { video, db, env } = await setup(t);
    const future = new Date(Date.now() + 86400e3).toISOString();
    await ingest([
      { record_type: 'video_record', project: '新品开箱', kind: 'publish', target: 'douyin', status: 'scheduled_verified', scheduled_at: future, message: '定时' },
      { record_type: 'video_record', project: '新品开箱', kind: 'publish', target: 'bilibili', status: 'form_ready_awaiting_user_submit', message: '待点' },
    ], { db });
    const dry = await run([video, '--dry'], env);
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /传 Photos 再删 final\/新品开箱\.mp4/);
  }
  // 2. public_verified 且 CATBOX_CHAT_NAME 与目录名不同时仍可按目录名/chat.json 命中
  {
    const { video, db, env } = await setup(t);
    await ingest([{ record_type: 'video_record', project: '新品开箱', kind: 'publish', target: 'weibo', status: 'public_verified', message: '公开' }], { db });
    const dry = await run([video, '--dry'], { ...env, CATBOX_CHAT_NAME: '新品开箱（改过显示名）' });
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /传 Photos 1 个（成片已经发出去，不另备）/);
    assert.match(dry.out, /直接删（能重新做或已发出去） final\/新品开箱\.mp4/);
  }
  // 3. 定时已到点（scheduled_at 在过去）：算已发出，不另备成片
  {
    const { video, db, env } = await setup(t);
    const past = new Date(Date.now() - 3600e3).toISOString();
    await ingest([{ record_type: 'video_record', project: '新品开箱', kind: 'publish', target: 'youtube', status: 'scheduled', scheduled_at: past, message: '已到点' }], { db });
    const dry = await run([video, '--dry'], env);
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /传 Photos 1 个（成片已经发出去，不另备）/);
  }
});

test('归档前清理：对话改名前后的同平台状态按时间取最新', async t => {
  const { video, env, db } = await setup(t);
  const oldName = '新品开箱', newName = '开箱视频';
  const record = { record_type: 'video_record', kind: 'publish', target: 'douyin' };
  await ingest([
    { ...record, project: oldName, status: 'published_verified', recorded_at: '2026-01-01T00:00:00Z' },
    { ...record, project: newName, status: 'deleted', recorded_at: '2026-01-02T00:00:00Z' },
  ], { db });
  const dry = await run([video, '--dry'], { ...env, CATBOX_CHAT_NAME: newName });
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /传 Photos 再删 final\/新品开箱\.mp4/);
});

test('归档前清理：没有视频文件就什么都不做', async t => {
  const { video, env } = await setup(t);
  for (const f of ['sources/口播.mov', 'final/新品开箱.mp4', 'drafts/试渲染.mp4']) await rm(path.join(video, f));
  const r = await run([video], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /没有视频文件/);
  assert.ok(existsSync(path.join(video, 'sources', '截图.png')));
});
