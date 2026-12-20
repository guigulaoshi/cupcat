// 手机 App 的对话（edit-chat.mjs）：对话记录解析、屏幕上的选项菜单、说话和按键送进终端服务的会话。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditChat, findMenu, screenText } from '../edit/edit-chat.mjs';
import { parseLog, readTail, toolLabel } from '../platform/agent/transcript.mjs';

const line = o => JSON.stringify({ timestamp: '2026-12-05T10:00:00Z', ...o });
const LOG = [
  line({ type: 'user', message: { content: '<system-reminder>别管</system-reminder>把封面改亮一点' } }),
  line({ type: 'user', isMeta: true, message: { content: '内部提示' } }),
  line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '好，我先看看。' }] } }),
  line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a/b/封面.png' } }] } }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] } }),
  line({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls', description: '列出文件' } }, { type: 'tool_use', id: 't3', name: 'TodoWrite', input: {} }] } }),
  line({ type: 'assistant', message: { id: 'm3', content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: '要哪版？', options: [{ label: '亮的' }, { label: '暗的' }] }] } }] } }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'User has answered your questions: "要哪版？"="亮的". You can now continue.' }] } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '顺便把标题也改了', origin: { kind: 'human' } } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '没写来源的插话', commandMode: 'prompt' } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: [{ type: 'image', source: {} }, { type: 'text', text: '带图的插话' }], origin: { kind: 'human' } } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification' } } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '别的 Agent 的话', origin: { kind: 'peer' } } }),
  line({ type: 'user', message: { content: '<command-name>/compact</command-name>' } }),
  line({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
  line({ type: 'assistant', isSidechain: true, message: { id: 's', content: [{ type: 'text', text: '子任务里的话' }] } }),
  line({ type: 'assistant', message: { id: 'm4', content: [{ type: 'tool_use', id: 'q2', name: 'AskUserQuestion', input: { questions: [{ question: '发吗？', options: [{ label: '发' }, { label: '先不发' }] }] } }] } }),
];

test('对话记录 → 我说的、Agent 说的、干的活、提问', () => {
  const items = parseLog(LOG);
  assert.deepEqual(items.map(i => i.k), ['me', 'ai', 'tools', 'ask', 'me', 'me', 'me', 'me', 'me', 'note', 'ask']);
  assert.equal(items[0].text, '把封面改亮一点');
  assert.equal(items[1].text, '好，我先看看。');
  assert.deepEqual(items[2].list, ['看 封面.png', '跑命令 列出文件']);
  assert.equal(items[3].done, true); assert.deepEqual(items[3].questions[0].options, ['亮的', '暗的']);
  assert.equal(items[4].text, '亮的');
  assert.equal(items[5].text, '顺便把标题也改了');
  assert.equal(items[6].text, '没写来源的插话');
  assert.deepEqual([items[7].text, items[7].pics], ['带图的插话', 1]);
  assert.equal(items[8].text, '/compact');
  assert.equal(items[10].done, false);
  assert.equal(toolLabel('mcp__claude-in-chrome__navigate', {}), 'navigate');
});

test('读尾部：从第一个完整行开始，往前翻接得上', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'chat-'));
  const file = path.join(dir, 'a.jsonl');
  await writeFile(file, `${LOG.join('\n')}\n`);
  const all = await readTail(file);
  assert.equal(all.from, 0); assert.equal(all.lines.length, LOG.length);
  const part = await readTail(file, undefined, 400);
  assert.ok(part.from > 0); assert.ok(part.lines.every(l => JSON.parse(l)));
  const rest = await readTail(file, part.from, 1e6);
  assert.equal(rest.lines.length + part.lines.length, LOG.length);
});

test('屏幕重放和选项菜单：只认带 ❯ 的那组 1. 2. 3.', () => {
  const raw = '一些输出\r\n\x1b[2K旧的一行\x1b[1A\r\x1b[2K\r\n Do you want to proceed?\r\n \x1b[36m❯ 1. Yes\x1b[0m\r\n   2. 好的，不再问\r\n   3. No\r\n\r\n Esc to cancel';
  const lines = screenText(raw, 80, 20);
  assert.ok(lines.some(l => l.includes('好的，不再问')));
  const menu = findMenu(lines);
  assert.equal(menu.q, 'Do you want to proceed?');
  assert.deepEqual(menu.options.map(o => o.label), ['Yes', '好的，不再问', 'No']);
  // 普通的编号列表（没有 ❯）不算菜单
  assert.equal(findMenu(['步骤：', '1. 先剪', '2. 再配字幕', '❯ ']), null);
});

test('说话：会话没开先开，按粘贴送进去再回车；按键只放行几样', async () => {
  const got = [];
  // 假的终端：屏幕上有选项、或者是没认出来的界面（stuck）时贴的字不显示，平常贴的字出现在输入框里
  let menuScreen = '', typed = '', stuck = '';
  const fake = http.createServer((req, res) => {
    const parts = []; req.on('data', d => parts.push(d));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'), b = Buffer.concat(parts).toString();
      got.push([u.pathname, b]);
      if (u.pathname === '/api/in' && !menuScreen && !stuck) { const m = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(b); if (m) typed = m[1]; else if (b === '\r') typed = ''; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (u.pathname === '/api/sessions') return res.end(JSON.stringify({ sessions: [{ id: 'p:片', outAt: Date.now() - 20000 + (menuScreen ? 1 : 0) }] }));
      if (u.pathname === '/api/out') return res.end(`event: replay\ndata: ${Buffer.from(menuScreen || stuck || `一些输出\r\n❯ ${typed.replace(/\n/g, '\r\n  ')}`).toString('base64')}\n\n`);
      res.end('{}');
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(path.join(tmpdir(), 'chat-')), cwd = path.join(root, 'videos', '片');
  await mkdir(cwd, { recursive: true });
  const logs = path.join(root, 'logs'), cli = 'abcdef12-3456';
  await mkdir(path.join(logs, 'x'), { recursive: true });
  await writeFile(path.join(logs, 'x', `${cli}.jsonl`), `${LOG.join('\n')}\n`);
  const edit = { termInfo: async () => ({ port: fake.address().port, token: 'f'.repeat(48) }), resolve: async () => ({ cwd, command: `claude --resume ${cli}` }), transcript: async c => (c === cli ? path.join(logs, 'x', `${cli}.jsonl`) : '') };
  const chat = createEditChat({ edit, transcriptRoot: logs, pasteDelay: 1, imageDir: path.join(root, 'pics') });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), send = (s, v) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    const body = () => new Promise(r => { const p = []; req.on('data', d => p.push(d)); req.on('end', () => r(JSON.parse(Buffer.concat(p).toString() || '{}'))); });
    if (!(await chat.handle({ req, url, send, body }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, post = (p, b) => fetch(base + p, { method: 'POST', body: JSON.stringify(b) });
  try {
    const c = await (await fetch(`${base}/api/edit/chat?id=${encodeURIComponent('p:片')}`)).json();
    assert.equal(c.log, true); assert.equal(c.items.at(-1).k, 'ask'); assert.equal(c.state.on, true); assert.equal(c.state.busy, false);
    // 文件没变：不重读
    assert.equal((await (await fetch(`${base}/api/edit/chat?id=${encodeURIComponent('p:片')}&size=${c.size}`)).json()).items, null);
    got.length = 0;
    assert.equal((await post('/api/edit/say', { id: 'p:片', text: '第一行\n第二行' })).status, 200);
    const ins = got.filter(g => g[0] === '/api/in').map(g => g[1]);
    assert.deepEqual(ins, ['\x1b[200~第一行\n第二行\x1b[201~', '\r']);
    assert.ok(got.some(g => g[0] === '/api/open'));
    // 贴的图：存成文件，路径一张一张粘贴进去，再粘贴字、回车；不是图的不收
    got.length = 0;
    const png = `data:image/png;base64,${Buffer.from('fakepng').toString('base64')}`;
    assert.equal((await post('/api/edit/say', { id: 'p:片', text: '看这张', images: [png, 'data:text/html;base64,AAAA'] })).status, 200);
    const sent = got.filter(g => g[0] === '/api/in').map(g => g[1]);
    assert.equal(sent.length, 3);
    const pic = /^\x1b\[200~(.+\.png)\x1b\[201~$/.exec(sent[0])?.[1];
    assert.ok(pic?.startsWith(path.join(root, 'pics')));
    assert.equal(await readFile(pic, 'utf8'), 'fakepng');
    assert.deepEqual(sent.slice(1), ['\x1b[200~看这张\x1b[201~', '\r']);
    // 只有图没有字也能发
    got.length = 0;
    assert.equal((await post('/api/edit/say', { id: 'p:片', images: [png] })).status, 200);
    assert.equal(got.filter(g => g[0] === '/api/in').length, 2);
    // 先把会话开起来（剪辑页选中一条时）：只开，不往里送东西，也不抢正在别处开着的
    got.length = 0;
    assert.equal((await post('/api/edit/open', { id: 'p:片' })).status, 200);
    assert.deepEqual(got.map(g => [g[0], JSON.parse(g[1] || '{}').take]), [['/api/open', false]]);
    got.length = 0;
    assert.equal((await post('/api/edit/key', { id: 'p:片', key: '2' })).status, 200);
    assert.deepEqual(got.filter(g => g[0] === '/api/in').map(g => g[1]), ['2']);
    assert.equal((await post('/api/edit/key', { id: 'p:片', key: 'ctrl-c' })).status, 400);
    assert.equal((await post('/api/edit/say', { id: '../x', text: 'a' })).status, 400);
    // 屏幕上有选项等着选：不送字、不回车
    menuScreen = '\r\n'.repeat(200) + 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n';
    got.length = 0;
    const r = await post('/api/edit/say', { id: 'p:片', text: '说点别的' });
    assert.equal(r.status, 423); assert.match((await r.json()).error, /选项/);
    assert.deepEqual(got.filter(g => g[0] === '/api/in'), []);
    // 刚开的会话屏幕内容少，选项在重放格子的上半截（下面全是空行）：照样认得出，对话状态里带着这组选项
    menuScreen = '\x1b[2J\x1b[H Bash command\r\n\r\n   rm -rf videos/x\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n Esc to cancel';
    got.length = 0;
    assert.equal((await post('/api/edit/say', { id: 'p:片', text: '再说一句' })).status, 423);
    assert.deepEqual(got.filter(g => g[0] === '/api/in'), []);
    // 没编号的确认（信不信任这个文件夹，默认停在“No, exit”）：也认得出来，不送字不回车；点第二项是先按下再回车
    menuScreen = '\x1b[2J\x1b[H' + ['─'.repeat(60), ' Accessing workspace:', ' /Users/x/videos/片', ' Quick safety check: Is this a project you trust?', ' can run commands.', ' ❯ No, exit', '   Yes, I trust this folder and its repository', ' Enter to confirm · Esc to cancel'].join('\r\n');
    got.length = 0;
    assert.equal((await post('/api/edit/say', { id: 'p:片', text: '发布' })).status, 423);
    assert.deepEqual(got.filter(g => g[0] === '/api/in'), []);
    const trust = (await (await fetch(`${base}/api/edit/chat?id=${encodeURIComponent('p:片')}`)).json()).state.menu;
    assert.equal(trust.q, 'Accessing workspace: /Users/x/videos/片');
    assert.deepEqual(trust.options.map(o => [o.label, o.keys]), [['No, exit', ['enter']], ['Yes, I trust this folder and its repository', ['down', 'enter']]]);
    got.length = 0;
    assert.equal((await post('/api/edit/key', { id: 'p:片', keys: trust.options[1].keys })).status, 200);
    assert.deepEqual(got.filter(g => g[0] === '/api/in').map(g => g[1]), ['\x1b[B', '\r']);
    assert.equal((await post('/api/edit/key', { id: 'p:片', keys: ['down', 'ctrl-c'] })).status, 400);
    // 平常的输入框（❯ 后面是打的字，下面没有 Enter to confirm）不算
    assert.equal(findMenu(['好的', '❯ 我打的字', '  第二行', '  ? for shortcuts']), null);
    // 屏幕上是没认出来的界面（别的 Agent 的弹窗、没见过的确认）：贴了字没出现，就不按回车，回 423 带 raw，页面换成终端
    menuScreen = ''; stuck = '\x1b[2J\x1b[H ┌ 某个没见过的弹窗 ┐\r\n   继续吗\r\n   [ 好 ]  [ 不 ]';
    got.length = 0;
    const blind = await post('/api/edit/say', { id: 'p:片', text: '发布' });
    assert.equal(blind.status, 423); assert.equal((await blind.json()).raw, true);
    assert.deepEqual(got.filter(g => g[0] === '/api/in').map(g => g[1]), ['\x1b[200~发布\x1b[201~'], '贴了字，没有回车');
    stuck = '';
    // 连着发两句：一句送完（粘贴、回车）才送下一句，不串在一起
    menuScreen = '';
    got.length = 0;
    const two = await Promise.all([post('/api/edit/say', { id: 'p:片', text: '第一句' }), post('/api/edit/say', { id: 'p:片', text: '第二句' })]);
    assert.deepEqual(two.map(r => r.status), [200, 200]);
    assert.deepEqual(got.filter(g => g[0] === '/api/in').map(g => g[1]), ['\x1b[200~第一句\x1b[201~', '\r', '\x1b[200~第二句\x1b[201~', '\r']);
  } finally { server.close(); fake.close(); }
});

test('贴图的那句：字里的「[Image #1]」和图片路径去掉，图算张数', () => {
  const line = JSON.stringify({ type: 'user', timestamp: '2026-12-06T10:00:00Z', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }, { type: 'text', text: '[Image #1] 看这张 /x/.local/edit-chat-images/1-1.png' }] } });
  const [me] = parseLog([line]);
  assert.equal(me.k, 'me'); assert.equal(me.text, '看这张'); assert.equal(me.pics, 1);
});
