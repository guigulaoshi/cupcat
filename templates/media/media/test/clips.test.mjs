// 直播记录页的「提取口播」（clips.mjs）：准备材料 → Agent 判断出候选 → 「剪这条」交给剪辑页；录像能拖进度放
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createClips, parseCandidates, cutPlan } from '../live/clips.mjs';
import { until as waitFor } from './until.mjs';

const T = Date.UTC(2026, 11, 5, 4, 0, 0);
// 候选清单按开播那天的本地日期命名：期望值也按本机时区算，不写死某个时区的日期
const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const localTime = ms => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}`; };
const live = dir => ({ id: 'L1', start: T, end: T + 3600e3, recordDir: dir, recordings: [{ name: 'a.mp4', start: T + 60e3, end: T + 1800e3 }, { name: 'b.mp4', start: T + 1800e3, end: T + 3600e3 }] });

test('候选清单：从 Agent 的回答里认出 JSON，字段收拾好，没时长的丢掉', () => {
  const got = parseCandidates('好的：\n[{"title":"如何做好时间管理","point":"专注比忙碌重要","from":120.4,"to":400,"level":"直接能剪"},{"title":"空","from":5,"to":5},{"title":"别的","from":10,"to":90,"level":"随便"}]');
  assert.deepEqual(got.map(c => [c.title, c.from, c.to, c.level]), [['如何做好时间管理', 120, 400, '直接能剪'], ['别的', 10, 90, '只够合集']]);
  assert.throws(() => parseCandidates('没有'), /候选清单/);
});

test('截哪一段：前后各留 3 秒，不出录像的边，跨文件就按顺序接', () => {
  assert.deepEqual(cutPlan(live('/r'), 600, 900), { parts: [{ file: 'a.mp4', ss: 537, t: 306 }], whole: true });
  assert.deepEqual(cutPlan(live('/r'), 1700, 1850), { parts: [{ file: 'a.mp4', ss: 1637, t: 103 }, { file: 'b.mp4', ss: 0, t: 53 }], whole: true }, '跨两个文件：接起来');
  assert.equal(cutPlan(live('/r'), 0, 30), null, '开头一分钟没录像');
});

test('一键提取：后台跑准备、问 Agent、存候选和本机清单；剪这条：截原片、新开项目、写本片要求、送提示词；只认这一场的录像文件', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cupcat-clips-')), rec = path.join(root, 'rec');
  await mkdir(rec, { recursive: true }); await writeFile(path.join(rec, 'a.mp4'), Buffer.alloc(1000, 7));
  const said = [], made = [];
  const clips = createClips({
    mainRoot: root, skillsDir: path.join(root, 'skills'), ffmpeg: '/usr/bin/true',
    getLive: async id => (id === 'L1' ? live(rec) : null),
    prepare: async id => { await mkdir(path.join(root, '.local/live-clips', id), { recursive: true }); await writeFile(path.join(root, '.local/live-clips', id, 'topics.md'), '话题'); },
    ask: async prompt => { assert.match(prompt, /话题/); return '[{"title":"如何做好时间管理","point":"专注比忙碌重要","from":600,"to":900,"level":"直接能剪","risk":"提到雇主"}]'; },
    createProject: async name => { made.push(name); await mkdir(path.join(root, 'videos', name), { recursive: true }); return { id: `p:${name}` }; },
    say: async (id, text) => { said.push([id, text]); },
  });
  assert.deepEqual(await clips.status('L1'), { state: 'idle' });
  clips.start('L1');
  await waitFor(async () => (await clips.status('L1')).state === 'done');
  const s = await clips.status('L1');
  assert.equal(s.state, 'done', s.error);
  assert.equal(s.candidates[0].title, '如何做好时间管理');
  assert.match(await readFile(path.join(root, `contexts/creator/research/直播口播候选/${localDay(T)} ${localTime(T)}.md`), 'utf8'), /如何做好时间管理[\s\S]*风险：提到雇主/);
  assert.deepEqual(await Promise.all([clips.pick('L1', 0), clips.pick('L1', 0)]), [{ project: 'p:如何做好时间管理' }, { project: 'p:如何做好时间管理' }], '连点两下只建一个');
  assert.deepEqual(made, ['如何做好时间管理']);
  assert.match(await readFile(path.join(root, 'videos/如何做好时间管理/AGENTS.md'), 'utf8'), /a\.mp4/);
  assert.equal(said[0][0], 'p:如何做好时间管理');
  assert.deepEqual(await clips.pick('L1', 0), { project: 'p:如何做好时间管理' }, '挑过的再点不重做');
  assert.equal(made.length, 1);
  await assert.rejects(clips.pick('L1', 5), /没有这一条/);
  // 放录像
  const server = http.createServer((req, res) => clips.video('L1', decodeURIComponent(new URL(req.url, 'http://x').searchParams.get('name')), req, res)).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/?name=`;
  try {
    const part = await fetch(`${base}a.mp4`, { headers: { Range: 'bytes=10-19' } });
    assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 10); assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
    assert.equal((await fetch(`${base}..%2Fsecret`)).status, 404);
    assert.equal((await fetch(`${base}c.mp4`)).status, 404, '不是这一场的录像不给');
  } finally { server.close(); await rm(root, { recursive: true, force: true }); }
});
