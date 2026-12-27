// 发布状态的词表、记录认领和记录命令：左栏、剪辑清单、归档都从这里取状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';
import { fileURLToPath } from 'node:url';
import { readVideoRecords } from '../common/db.mjs';
import { publicationIndex, publicationState, videoProjects } from '../common/video-publication.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { memorySetting } from '../common/settings.mjs';

const script = fileURLToPath(new URL('../bin/video-record.mjs', import.meta.url));
async function setup(t, rels) {
  const root = await mkdtemp(path.join(tmpdir(), 'publication-')), db = path.join(root, 'db.sqlite3'), videos = path.join(root, 'videos');
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [rel, id, name] of rels) {
    await mkdir(path.join(videos, rel, 'project'), { recursive: true });
    await mkdir(path.join(videos, rel, '.catbox'), { recursive: true });
    await writeFile(path.join(videos, rel, '.catbox', 'chat.json'), JSON.stringify({ id, name }));
  }
  const env = { ...process.env, CUPCAT_MAIN_ROOT: root, INTERACTION_STORE_DB: db };
  const record = (...args) => new Promise(done => execFile(process.execPath, [script, ...args], { env }, (e, out, err) => done({ code: e ? e.code : 0, out: out + err })));
  return { root, db, videos, record };
}
const stateOf = status => publicationState([{ target: 'douyin', status, recorded_at: '2026-01-01T00:00:00Z' }]).status;

test('状态按下划线分词认', () => {
  for (const s of ['published', 'published_verified', 'already_published_by_user', 'weibo_published_and_reposted', 'public_verified', 'live_verified', 'done']) assert.equal(stateOf(s), 'published', s);
  for (const s of ['unpublished', 'publishing', 'publish_failed', 'not_published', 'published_under_review', 'ready_for_user_manual_publish', 'uploaded_form_ready_user_submit']) assert.equal(stateOf(s), 'draft', s);
  assert.equal(stateOf('submitted'), 'publishing');
});

test('记录命令：项目认不出、定时没写时间都拒绝；备份记录也按完整路径记；目录改名、挪动后状态还在', async t => {
  const { db, videos, record } = await setup(t, [['甲', 'a', '甲片'], ['甲/演示', 'demo', '演示片'], ['演示', 'top', '顶层']]);
  for (const args of [['videos/甲/演示', 'published'], ['甲/没有', 'published'], ['没有', 'published'], ['甲/演示', 'scheduled'], ['甲/演示', 'scheduled', '--at', '明天']]) {
    const r = await record('add', args[0], 'publish', 'douyin', ...args.slice(1));
    assert.equal(r.code, 1, r.out);
  }
  assert.equal((await record('add', '演示', 'publish', 'douyin', 'published')).code, 1, '同名的要写完整路径');
  assert.equal((await record('add', '没有', 'publish', 'douyin', 'published', '--no-dir')).code, 0);
  assert.equal((await record('add', '甲/演示', 'publish', 'douyin', 'published')).code, 0);
  assert.equal((await record('add', '演示片', 'backup', 'photos', 'verified')).code, 0);
  assert.equal(readVideoRecords({ db, kind: 'backup' })[0].project, '甲/演示');
  const status = async key => {
    const all = await videoProjects(videos);
    return publicationState(publicationIndex(all, readVideoRecords({ db, kind: 'publish' })).rows.get(key)).status;
  };
  assert.equal(await status('甲/演示'), 'published');
  await rename(path.join(videos, '甲/演示'), path.join(videos, '新名字'));
  assert.equal(await status('新名字'), 'published');
  assert.equal(await status('演示'), 'draft');
});

test('剪辑清单：同名的顶层和下级各接各的对话，几条同时改设置都留得住', { skip: IS_WIN && '对话没支持 Windows' }, async t => {
  const { root, db, videos } = await setup(t, [['甲', 'a', '甲'], ['甲/演示', 'demo', '演示'], ['演示', 'top', '演示']]);
  const desktop = path.join(root, 'desktop'), logs = path.join(root, 'logs', 'x');
  await mkdir(desktop); await mkdir(logs, { recursive: true });
  const talk = async (cli, rel) => {
    await writeFile(path.join(desktop, `${cli}.json`), JSON.stringify({ cliSessionId: cli, cwd: root, title: '演示', lastActivityAt: 1 }));
    await writeFile(path.join(logs, `${cli}.jsonl`), `{"file":"${path.posix.join('videos', rel, 'project/a.txt')}"}\n`.repeat(10));
  };
  await talk('top-session', '演示');
  const edit = createEditProjects({ mainRoot: root, db, ownFile: path.join(root, 'own.json'), cacheDir: path.join(root, 'cache'), catboxUrl: '', termFile: path.join(root, 'none'), desktopDir: desktop, transcriptRoot: path.join(root, 'logs'), agentShell: async () => ({ id: 'claude', start: 'claude' }) });
  assert.match((await edit.resolve('p:演示')).command, /top-session/);
  assert.doesNotMatch((await edit.resolve('p:甲/演示')).command, /top-session/, '不接到同名的另一条上');
  const ids = ['p:甲', 'p:甲/演示', 'p:演示'];
  await Promise.all(ids.flatMap(id => [edit.setAgent(id, 'codex'), edit.setTune(id, 'codex', { model: id })]));
  for (const id of ids) {
    assert.equal(await edit.ownAgent(id), 'codex');
    assert.equal((await edit.ownTunes(id)).codex.model, id);
  }
  await Promise.all(['一', '二', '三'].map(n => edit.create(n)));
  const listed = (await edit.page(0, 50)).sessions.map(s => s.id);
  for (const n of ['一', '二', '三']) assert.ok(listed.includes(`p:${n}`) && videos, n);
});

test('设置的 update 排队做，改法出错不挡后面的', async () => {
  const s = memorySetting({ n: 0 });
  const bad = s.update(() => { throw new Error('x'); });
  await Promise.all([assert.rejects(bad), ...Array.from({ length: 5 }, () => s.update(async v => ({ n: v.n + 1 })))]);
  assert.equal(s.value.n, 5);
});
