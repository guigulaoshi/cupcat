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

// 目录在自媒体主目录的 videos/ 下：按完整路径认记录
async function inMain(t, rels) {
  const top = await mkdtemp(path.join(tmpdir(), 'archive-nested-')), videos = path.join(top, 'videos'), db = path.join(top, 'db.sqlite3');
  t.after(() => rm(top, { recursive: true, force: true }));
  for (const rel of rels) {
    const dir = path.join(videos, rel);
    for (const d of ['sources', 'final', 'drafts', 'project', '.catbox']) await mkdir(path.join(dir, d), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ name: path.basename(rel) }));
    await writeFile(path.join(dir, 'final', '成片.mp4'), 'y');
  }
  const env = { CUPCAT_MAIN_ROOT: top, CUPCAT_SECRETS: path.join(top, 'secrets'), INTERACTION_STORE_DB: db, CATBOX_CONNECTIONS: '0', CATBOX_CHAT_NAME: '' };
  const save = rows => ingest(rows.map(([project, target, status, scheduled_at]) => ({ record_type: 'video_record', kind: 'publish', project, target, status, scheduled_at })), { db });
  return { videos, env, save };
}

test('归档上级视频：下级视频各自归档，原片、成片、缓存、空目录都不碰，--dry 里也不出现', async t => {
  const { videos, env } = await inMain(t, ['合集', '合集/上篇', '合集/上篇/修订']);
  const child = path.join(videos, '合集/上篇'), grand = path.join(child, '修订');
  await rm(path.join(videos, '合集/final/成片.mp4'));
  await writeFile(path.join(videos, '合集/drafts/试.mp4'), 'z');
  await mkdir(path.join(child, 'cache'));
  await writeFile(path.join(child, 'cache/中间.bin'), 'c');
  for (const d of [child, grand]) await writeFile(path.join(d, 'sources/原片.mov'), 'x');
  const dry = await run([path.join(videos, '合集'), '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.doesNotMatch(dry.out, /上篇|修订/);
  const real = await run([path.join(videos, '合集')], env);
  assert.equal(real.code, 0, real.out);
  assert.ok(!existsSync(path.join(videos, '合集/drafts/试.mp4')));
  for (const d of [child, grand]) for (const f of ['sources/原片.mov', 'final/成片.mp4', 'drafts']) assert.ok(existsSync(path.join(d, f)), `${d}/${f} 不该删`);
  assert.ok(existsSync(path.join(child, 'cache/中间.bin')));
});

test('归档按完整路径认发布记录：同名的另一条发过了不算，自己的完整路径记录认得出', async t => {
  const { videos, env, save } = await inMain(t, ['演示', '甲', '甲/演示']);
  await save([['演示', 'douyin', 'published']]);
  const keep = /传 Photos 再删 final/, drop = /直接删（能重新做或已发出去） final/;
  assert.match((await run([path.join(videos, '甲/演示'), '--dry'], env)).out, keep, '同名的顶层发过，下级没发过');
  await save([['甲/演示', 'douyin', 'published']]);
  assert.match((await run([path.join(videos, '甲/演示'), '--dry'], env)).out, drop);
});

test('归档和左栏同一套判定：还有平台没到点、审核中、没发成的，成片都要备份', async t => {
  const future = new Date(Date.now() + 86400e3).toISOString();
  for (const [rows, sent] of [
    [[['片', 'douyin', 'published'], ['片', 'youtube', 'scheduled', future]], false],
    [[['片', 'douyin', 'published_edit_under_review']], false],
    [[['片', 'douyin', 'processed_public_visibility_unverified']], false],
    [[['片', 'douyin', 'publish_failed']], false],
    [[['片', 'douyin', 'already_published_by_user']], true],
  ]) {
    const { videos, env, save } = await inMain(t, ['片']);
    await save(rows);
    const { out } = await run([path.join(videos, '片'), '--dry'], env);
    assert.match(out, sent ? /成片已经发出去/ : /传 Photos 再删 final/, JSON.stringify(rows));
  }
});

test('归档前清理：没有视频文件就什么都不做', async t => {
  const { video, env } = await setup(t);
  for (const f of ['sources/口播.mov', 'final/新品开箱.mp4', 'drafts/试渲染.mp4']) await rm(path.join(video, f));
  const r = await run([video], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /没有视频文件/);
  assert.ok(existsSync(path.join(video, 'sources', '截图.png')));
});

test('归档前清理：放在别处的视频当原片传，不直接删；插件做出来的能重做，直接删', async t => {
  const { video, env } = await setup(t);
  for (const d of ['素材', 'project/剪辑.made']) await mkdir(path.join(video, d), { recursive: true });
  await writeFile(path.join(video, '素材', '唯一.mov'), 'q');
  await writeFile(path.join(video, 'project', '剪辑.made', '抠像.mov'), 'q');
  const dry = await run([video, '--dry'], env);
  assert.match(dry.out, /传 Photos 再删 素材\/唯一\.mov/);
  assert.match(dry.out, /直接删（能重新做或已发出去） project\/剪辑\.made\/抠像\.mov/);
  await rm(path.join(video, 'sources', '口播.mov')); await rm(path.join(video, 'final', '新品开箱.mp4'));
  assert.equal((await run([video], env)).code, 2, '没传成就不删');
  assert.ok(existsSync(path.join(video, '素材', '唯一.mov')));
});

test('归档前清理：有没保存的录音草稿就停下，一个都不删；保存过的不拦', async t => {
  const { video, env } = await setup(t);
  await rm(path.join(video, 'sources', '口播.mov')); await rm(path.join(video, 'final', '新品开箱.mp4'));
  const s = path.join(video, 'project', '.cache', 'recording', 'sessions', 'abcdefgh-12345678');
  await mkdir(s, { recursive: true });
  await writeFile(path.join(s, 'session.json'), JSON.stringify({ id: 'x', name: '旁白' }));
  await writeFile(path.join(s, '0000000000.chunk'), 'x');
  const stop = await run([video], env);
  assert.equal(stop.code, 2, stop.out); assert.match(stop.out, /旁白/);
  assert.ok(existsSync(path.join(s, '0000000000.chunk'))); assert.ok(existsSync(path.join(video, 'drafts', '试渲染.mp4')));
  await writeFile(path.join(s, 'session.json'), JSON.stringify({ id: 'x', name: '旁白', finished: true }));
  assert.equal((await run([video], env)).code, 0);
  assert.ok(!existsSync(path.join(video, 'drafts', '试渲染.mp4')));
});

test('批量收摊：下级未核验或有未保存录音时，整批视频和缓存都保留', async t => {
  const { videos, env } = await inMain(t, ['合辑', '合辑/分集']);
  const parent = path.join(videos, '合辑'), child = path.join(parent, '分集');
  const render = path.join(parent, 'drafts', '预览.mp4');
  await rm(path.join(parent, 'final', '成片.mp4'));
  await writeFile(render, '可以重做');
  await mkdir(path.join(parent, '.cache'));
  const batch = ['--batch', parent, child];
  const result = await run(batch, env);
  assert.equal(result.code, 2, result.out);
  assert.match(result.out, /Photos 没授权/);
  assert.ok(existsSync(render));
  assert.ok(existsSync(path.join(parent, '.cache')));
  assert.ok(existsSync(path.join(child, 'final', '成片.mp4')));
  const draft = path.join(child, 'project/.cache/recording/sessions/pending');
  await mkdir(draft, { recursive: true });
  await writeFile(path.join(draft, 'session.json'), '{"name":"尚未结束的录音"}');
  const blocked = await run(batch, env);
  assert.equal(blocked.code, 2, blocked.out);
  assert.match(blocked.out, /分集.*尚未结束的录音/);
  assert.ok(existsSync(render));
  assert.ok(existsSync(draft));
});
