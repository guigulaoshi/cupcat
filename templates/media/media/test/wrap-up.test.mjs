// 收摊在临时目录和假平台验证，覆盖整树清理及答复后归档。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const cli = path.resolve(import.meta.dirname, '../bin/wrap-up.mjs');

async function setup(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'wrap-up-'));
  let server;
  t.after(async () => {
    if (server) { server.closeAllConnections(); server.close(); }
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const root = 'media.collection';
  const nodes = [
    { id: 'media', dir: home, template: 'media', name: '自媒体' },
    { id: root, dir: path.join(home, 'videos', '合集'), template: 'vibecut', name: '合集', parent: 'media' },
    { id: root + '.episode', dir: path.join(home, 'videos', '合集', '分集'), template: 'vibecut', name: '分集' },
    { id: root + '.episode.revision', dir: path.join(home, 'videos', '合集', '分集', '修订'), template: 'vibecut', name: '修订' },
  ];
  const cuts = nodes.slice(1).map(n => path.join(n.dir, 'drafts', '预览.mp4'));
  for (const [i, node] of nodes.slice(1).entries()) {
    await mkdir(path.join(node.dir, '.catbox'), { recursive: true });
    await mkdir(path.join(node.dir, 'drafts'), { recursive: true });
    await writeFile(path.join(node.dir, '.catbox', 'chat.json'), JSON.stringify({ name: node.name }));
    await writeFile(cuts[i], '本地草稿');
  }
  const events = [], expected = nodes.slice(1).map(n => n.id);
  let phase = '', queued;
  server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tree') return res.end(JSON.stringify({ chats: home, nodes: nodes.map(n => n.id === root ? { ...n, phase } : n) }));
    if (req.url.startsWith('/api/runs?')) return res.end(JSON.stringify({ runs: [{ id: 'rjob', up: true }] }));
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/api/runs') {
      queued = body;
      return res.end(JSON.stringify({ id: 'rjob', pid: 1 }));
    }
    if (req.url === '/api/tree/remove') {
      events.push({ id: body.id, files: cuts.map(existsSync) });
      return res.end(JSON.stringify({ tid: 'archived', trashed: path.join(home, '归档', '合集'), ids: expected }));
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, CATBOX_API: `http://127.0.0.1:${server.address().port}`, CATBOX_EDIT_ID: 'media',
    CUPCAT_MAIN_ROOT: home, CUPCAT_SECRETS: path.join(home, 'secrets'), INTERACTION_STORE_DB: path.join(home, 'db.sqlite3'), CATBOX_CONNECTIONS: '0' };
  const run = (args, extra = {}) => new Promise(resolve => execFile(process.execPath, [cli, ...args], { env: { ...env, ...extra } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));
  return { root, nodes, cuts, events, run, queued: () => queued, setPhase: p => { phase = p; } };
}

test('递归清理后才提交一次整树归档；未登记的子对话阻止执行', async t => {
  const { root, nodes, cuts, events, run } = await setup(t);
  assert.equal((await run([root, '--dry'])).code, 0);
  assert.ok(cuts.every(existsSync));
  const orphan = path.join(nodes.at(-1).dir, '孤立', '.catbox');
  await mkdir(orphan, { recursive: true });
  await writeFile(path.join(orphan, 'chat.json'), '{}');
  assert.match((await run([root])).output, /未登记的下级对话/);
  assert.ok(cuts.every(existsSync));
  assert.deepEqual(events, []);
  await rm(path.dirname(orphan), { recursive: true });
  const result = await run([root]);
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(events, [{ id: root, files: [false, false, false] }]);
});

test('在视频自身收摊时，归档任务挂在上级；新增录音草稿会阻止归档', async t => {
  const { root, nodes, events, run, queued, setPhase } = await setup(t);
  setPhase('run');
  const result = await run([], { CATBOX_EDIT_ID: root });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /本轮答复结束后自动归档/);
  assert.equal(queued().from, 'media');
  assert.ok(queued().command.includes('--after-turn'));
  assert.deepEqual(events, []);
  setPhase('done');
  const plan = { id: root, from: root, structure: nodes.slice(1).map(({ id, dir, template }) => ({ id, dir, template })) };
  const draft = path.join(nodes.at(-1).dir, 'project/.cache/recording/sessions/pending');
  await mkdir(draft, { recursive: true });
  await writeFile(path.join(draft, 'session.json'), '{}');
  const blocked = await run(['--after-turn', JSON.stringify(plan)]);
  assert.equal(blocked.code, 2, blocked.output);
  assert.deepEqual(events, []);
  await rm(draft, { recursive: true });
  const finish = await run(['--after-turn', JSON.stringify(plan)]);
  assert.equal(finish.code, 0, finish.output);
  assert.equal(events.length, 1);
});
