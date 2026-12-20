// 一条视频从头走到尾（不开浏览器、不碰真数据，录像是现做的假画面）：直播记录里挑一段「剪这条」→ 开项目、截原片 →
// 剪辑建工程 → Agent 用命令行加素材、切两刀删掉中间 → 导出成片 → 剪辑页「发布」排期 → 管理的日历上有这一条
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClips } from '../live/clips.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { createEditEngine } from '../edit/edit-engine.mjs';
import { handleDeliver } from '../../../vibecut/engine/serve.mjs';
import { createAccounts } from '../manage/accounts.mjs';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = 'ffmpeg', FFPROBE = 'ffprobe';
const run = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { cwd: SKILL, maxBuffer: 1 << 24 }, (e, out, err) => (e ? no(new Error(`${e.message}\n${err}`)) : ok(out))));
const cli = (...args) => run(process.execPath, [path.resolve(SKILL, '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs'), ...args]);
const seconds = async file => Number((await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).trim());

test('从直播记录「剪这条」到管理的日历：开项目、截原片、建工程、剪两刀、导出、排期、日历上看得到', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'flow-')));
  const repo = path.join(root, 'repo'), recordDir = path.join(root, 'rec'), db = path.join(root, 'store.sqlite3');
  await mkdir(repo, { recursive: true });
  await mkdir(recordDir, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), 'x');
  // 一场 8 秒的假直播录像：彩条加一个音
  await run(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(recordDir, 'a.mp4')]);
  const T = Date.parse('2026-12-06T02:00:00Z');
  const live = { id: 'L1', start: T, end: T + 8000, live: false, recordDir, recordings: [{ name: 'a.mp4', start: T, end: T + 8000 }] };

  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), db, desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none') });
  const said = [];
  const clips = createClips({
    mainRoot: repo, skillsDir: path.join(root, 'none'), getLive: async () => live, ffmpeg: FFMPEG,
    prepare: async id => { const dir = path.join(repo, '.local/live-clips', id); await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'topics.md'), '话题'); },
    ask: async () => JSON.stringify([{ title: '测试口播', point: '一个观点', from: 1, to: 6, level: '直接能剪' }]),
    createProject: name => edit.create(name),
    say: async (id, text) => { said.push(id); },
  });

  // 剪这条
  clips.start('L1');
  for (let i = 0; i < 100 && (await clips.status('L1')).state !== 'done'; i++) await new Promise(r => setTimeout(r, 20));
  const { project } = await clips.pick('L1', 0);
  assert.equal(project, 'p:测试口播');
  assert.deepEqual(said, ['p:测试口播'], '交给了这个项目的 Agent');
  const home = path.join(repo, 'videos', '测试口播');
  const [source] = await readdir(path.join(home, 'sources'));
  assert.ok(await seconds(path.join(home, 'sources', source)) > 7, '原片截出来了（前后各多留 3 秒，碰到录像两头为止）');

  // 剪辑页右栏打开：没有工程就建一个空的
  const bee = createEditEngine({ mainRoot: repo, dirFor: id => edit.dirFor(id), create: true });
  const opened = await bee.open(project);
  assert.equal(opened.file, path.join(home, 'project', '剪辑.otio'));

  // Agent 用命令行剪：加素材、放上主轨、在 1 秒和 3 秒各切一刀、删掉中间那段
  const doc = opened.file;
  await cli('media', doc, path.join(home, 'sources', source));
  let p = JSON.parse(await cli('show', doc, '--json'));
  const fps = p.fps, media = Object.keys(p.media)[0], main = p.tracks.find(t => t.role === 'main');
  const frames = Math.round((await seconds(path.join(home, 'sources', source))) * fps);
  await cli('do', doc, JSON.stringify({ type: 'add', item: { kind: 'video', media, duration: frames, in: 0 }, track: main.id, at: 0 }));
  await cli('do', doc, JSON.stringify({ type: 'split', ids: [], at: fps }), JSON.stringify({ type: 'split', ids: [], at: 3 * fps }));
  p = JSON.parse(await cli('show', doc, '--json'));
  const clipsOnMain = p.tracks.find(t => t.id === main.id).items;
  assert.equal(clipsOnMain.length, 3, '两刀切成三段');
  await cli('do', doc, JSON.stringify({ type: 'delete', ids: [clipsOnMain[1].id] }));

  // 导出
  await mkdir(path.join(home, 'final'), { recursive: true });
  const out = path.join(home, 'final', '成片.mp4');
  await cli('export', doc, out);
  const got = await seconds(out);
  assert.ok(Math.abs(got - (frames - 2 * fps) / fps) < 0.2, `成片少了中间那 2 秒：${got}`);

  // 剪辑页「发布」排期
  const server = http.createServer((req, res) => handleDeliver(req, res, new URL(req.url, 'http://127.0.0.1'), f => bee.docOk(f)));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = new Date(Date.now() + 2 * 86400e3).toISOString();
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/vibecut/deliver?path=${encodeURIComponent(doc)}`, { method: 'PUT', body: JSON.stringify({ title: '测试口播的标题', plan: { at, platforms: ['douyin', 'youtube'] } }) });
    assert.equal(r.status, 200);
  } finally { server.close(); }

  // 管理的日历（剪辑部分经 edit.plans 给）
  const accounts = createAccounts({ db, cacheDir: path.join(root, 'acc'), account: '测试账号', ask: async () => '{}', lives: { list: async () => [] }, plans: now => edit.plans(now) });
  const planned = (await accounts.calendar()).videos.filter(v => v.planned);
  assert.deepEqual(planned.map(v => [v.title, v.item, v.at, v.platforms.map(x => x.p)]), [['测试口播的标题', 'p:测试口播', Date.parse(at), ['douyin', 'youtube']]]);
  await bee.stop();
});
