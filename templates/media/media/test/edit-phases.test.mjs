import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditChat } from '../edit/edit-chat.mjs';

const iso = ms => new Date(ms).toISOString();
const say = (ms, text) => JSON.stringify({ type: 'user', timestamp: iso(ms), message: { role: 'user', content: text } });
const bash = (ms, description) => JSON.stringify({ type: 'assistant', timestamp: iso(ms), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { description } }] } });
const reply = ms => JSON.stringify({ type: 'assistant', timestamp: iso(ms), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '好了' }] } });

test('剪辑页左栏各条在干嘛：读 Claude 对话记录；屏幕上弹着选项是在等你；屏幕早不动了算停了；不是 Claude 的照屏幕动没动猜', async () => {
  const now = Date.now(), menu = '\r\n'.repeat(30) + 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n';
  // 每条：对话记录、终端最后一次出字、屏幕上是什么、终端里跑的命令
  const rows = {
    'p:上传': { log: [say(now - 70000, '传上去'), bash(now - 60000, '上传到 YouTube')], out: now - 1000 },
    'p:批准': { log: [say(now - 70000, '删掉旧文件'), bash(now - 60000, '删旧文件')], out: now - 20000, screen: menu },
    'p:停了': { log: [say(now - 900000, '跑一下'), bash(now - 800000, '跑测试')], out: now - 700000 },
    'p:完了': { log: [say(now - 70000, '改标题'), reply(now - 60000)], out: now - 50000 },
    'p:别家': { command: 'agy -c || agy', out: now - 1000 },
  };
  const fake = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/api/sessions') return res.end(JSON.stringify({ sessions: Object.entries(rows).map(([id, r]) => ({ id, startedAt: now - 3600000, outAt: r.out })) }));
    if (u.pathname === '/api/out') return res.end(`event: replay\ndata: ${Buffer.from(rows[u.searchParams.get('id')]?.screen || '一些输出\r\n❯ ').toString('base64')}\n\n`);
    res.end('{}');
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  let got;
  try {
    const root = await mkdtemp(path.join(tmpdir(), 'phases-')), logs = path.join(root, 'logs');
    await mkdir(logs, { recursive: true });
    // 每条一个对话编号（Claude 的会话编号只有字母数字和横线）
    const cli = id => `session-${Object.keys(rows).indexOf(id)}0000`;
    for (const [id, r] of Object.entries(rows)) if (r.log) await writeFile(path.join(logs, `${cli(id)}.jsonl`), `${r.log.join('\n')}\n`);
    const edit = {
      termInfo: async () => ({ port: fake.address().port, token: 'f'.repeat(48) }),
      resolve: async id => ({ cwd: root, command: rows[id].command || `claude --resume ${cli(id)}` }),
      transcript: async c => path.join(logs, `${c}.jsonl`),
    };
    const chat = createEditChat({ edit, transcriptRoot: logs });
    await chat.handle({ req: { method: 'GET' }, url: new URL('http://x/api/edit/phases'), send: (s, v) => { got = v; }, body: async () => ({}) });
  } finally { fake.close(); }
  const brief = Object.fromEntries(Object.entries(got.phases).map(([id, p]) => [id, [p.phase, p.why]]));
  assert.deepEqual(brief, {
    'p:上传': ['wait', '跑命令 上传到 YouTube'],
    'p:批准': ['ask', '等你选'],
    'p:停了': ['done', ''],
    'p:完了': ['done', ''],
    'p:别家': ['run', ''],
  });
  assert.equal(got.phases['p:完了'].out, rows['p:完了'].out, '带着终端最后出字的时间，网页拿它记看没看过');
});

