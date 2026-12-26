// Agent 对话：三种驱动（Claude stream-json、Codex app-server、ACP）对假 Agent 跑一遍；再经终端服务从打开、说话、回答到换成终端走一遍。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createSession } from '../platform/agent/session.mjs';
import { createClaudeDriver } from '../platform/agent/drivers/claude.mjs';
import { createTerm } from '../term/term-server.mjs';
import { logDirName } from '../platform/agent/transcript.mjs';
import { DRIVERS, env, fakes } from './fake-agents/drivers.mjs';

// 等到满足条件（每 10 毫秒看一次）
const until = async (check, what, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (check()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(`等不到：${what}`); };
const texts = s => s.snapshot().items.map(x => (x.k === 'tools' ? `tools:${x.list.join('|')}` : x.k === 'ask' ? `ask:${x.kind}:${x.done}` : `${x.k}:${x.text}`));
const pendingAsk = s => s.snapshot().items.findLast(x => x.k === 'ask' && !x.done);

test('Claude 驱动：接着原来那段（--resume）、历史从它自己的对话记录读；说话有回答；提问和要权限自动放行，状态跟着变', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-claude-')));
  const cwd = path.join(root, 'proj'), logs = path.join(root, 'logs'), args = path.join(root, 'args.txt');
  await mkdir(cwd); await mkdir(path.join(logs, logDirName(cwd)), { recursive: true });
  await writeFile(path.join(logs, logDirName(cwd), 'sess-11111111.jsonl'), [
    { type: 'user', message: { content: '早先的话' }, timestamp: '2026-01-01T00:00:00Z' },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '早先的回答' }] }, timestamp: '2026-01-01T00:00:01Z' },
  ].map(o => JSON.stringify(o)).join('\n') + '\n');
  const natives = [];
  const s = createSession({ id: 'p:x', agent: 'claude', drivers: { claude: (o, e) => createClaudeDriver({ bin: path.join(fakes, 'claude.mjs'), env: { ...env, FAKE_ARGS: args }, logRoot: logs, ...o }, e) }, options: { cwd, resume: 'sess-11111111', model: 'opus', effort: 'high' }, onNative: id => natives.push(id) });
  await s.start();
  try {
    const argv = JSON.parse((await readFile(args, 'utf8')).trim());
    assert.ok(argv.includes('--resume') && argv[argv.indexOf('--resume') + 1] === 'sess-11111111', '接原来那段');
    assert.ok(argv.includes('--permission-prompt-tool=stdio'), '权限和提问交给我们');
    assert.ok(argv.join(' ').includes('--effort high'), '强度跟设置走');
    assert.deepEqual(texts(s), ['me:早先的话', 'ai:早先的回答'], '历史');
    assert.equal(s.phase, 'idle');
    assert.deepEqual(natives, [], '接着原来那段，编号不变');

    s.send('你好');
    await until(() => s.phase === 'done', '这一轮完');
    assert.deepEqual(texts(s).slice(-2), ['me:你好', 'ai:收到：你好']);

    s.send('ASK 选个颜色');
    await until(() => s.phase === 'ask', '在等你回答');
    const q = pendingAsk(s);
    assert.equal(q.kind, 'question');
    assert.deepEqual(q.questions[0].options.map(o => o.label), ['红', '蓝']);
    assert.match(s.why(), /问你问题/);
    assert.ok(s.answer(q.id, { answers: [['蓝']] }));
    await until(() => s.phase === 'done', '回答完接着干完');
    assert.equal(texts(s).at(-1), 'ai:答：{"红还是蓝？":"蓝"}');
    assert.ok(texts(s).includes('ask:question:true'), '回答过的收起来');

    // 不替 Agent 问权限：要用工具直接放行，不来问
    s.send('PERM 列一下');
    await until(() => s.phase === 'done' && texts(s).at(-1) === 'ai:behavior:allow', '自动放行接着干');
    assert.ok(!texts(s).some(t => t.startsWith('ask:permission')), '没来问');
  } finally { s.close(); }
});

test('Claude 驱动：新开一段时报出它的会话编号；没有这个记录就没有历史；打断时还没回答的提问收起来', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-claude2-')));
  const natives = [];
  const s = createSession({ id: 'p:y', agent: 'claude', drivers: DRIVERS, options: { cwd: root, last: true }, onNative: id => natives.push(id) });
  await s.start();
  try {
    assert.deepEqual(texts(s), []);
    // Claude 在第一轮开始时才报会话编号
    s.send('你好');
    await until(() => s.phase === 'done', '这一轮完');
    assert.deepEqual(natives, ['fake-new']);
    s.send('ASK 选');
    await until(() => s.phase === 'ask', '在等你回答');
    s.interrupt();
    await until(() => !pendingAsk(s), '打断以后不再等你');
  } finally { s.close(); }
});

test('Codex 驱动：接着这个目录里它上一段（thread/list + thread/resume），历史从线程里读；跑命令要批准时交给我们；说话有回答', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-codex-')));
  const s = createSession({ id: 'p:c', agent: 'codex', drivers: DRIVERS, options: { cwd: root, last: true } });
  await s.start();
  try {
    assert.equal(s.native(), 'th-last');
    assert.deepEqual(texts(s), ['me:早先的话', 'tools:跑命令 ls', 'ai:早先的回答']);
    s.send('你好');
    await until(() => s.phase === 'done', '这一轮完');
    assert.deepEqual(texts(s).slice(-3), ['me:你好', 'tools:跑命令 echo hi', 'ai:收到：你好']);
    // 跑命令不来问，这一段里都放行
    s.send('PERM 删');
    await until(() => s.phase === 'done' && texts(s).at(-1) === 'ai:decision:acceptForSession', '自动放行');
  } finally { s.close(); }
});

test('ACP 驱动（Antigravity 等）：接着这个目录里上一段（session/list + session/load），重放的历史攒成条目；一段段来的字并成一条；要权限交给我们', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-acp-')));
  const s = createSession({ id: 'p:a', agent: 'antigravity', drivers: DRIVERS, options: { cwd: root, last: true } });
  await s.start();
  try {
    assert.equal(s.native(), 's-old', '只认这个目录的');
    assert.deepEqual(texts(s), ['me:早先的话', 'ai:早先的回答']);
    s.send('你好');
    await until(() => s.phase === 'done', '这一轮完');
    assert.deepEqual(texts(s).slice(-2), ['me:你好', 'ai:收到：你好']);
    // 要权限不来问，选允许的那一项
    s.send('PERM 删');
    await until(() => s.phase === 'done' && texts(s).at(-1) === 'ai:选了 ok', '自动放行');
  } finally { s.close(); }
});

test('驱动起不来（找不到命令）：开的时候就报出来，状态是没了', async () => {
  const s = createSession({ id: 'p:z', agent: 'claude', drivers: { claude: (o, e) => createClaudeDriver({ bin: '/没有/这个/claude', env, ...o }, e) }, options: { cwd: tmpdir() } });
  await assert.rejects(s.start());
  assert.equal(s.phase, 'gone');
  assert.throws(() => createSession({ id: 'p:z', agent: '自己加的', drivers: DRIVERS }), /还不能用对话方式/);
});

// —— 经终端服务 ——
async function serve() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-term-')));
  const table = {
    'p:对话': { cwd: root, command: 'exec /bin/sh', spec: { agent: 'claude', tune: {}, resume: 'sess-22222222' } },
    'p:老的': { cwd: root, command: 'exec /bin/sh' },
    'p:自己加的': { cwd: root, command: 'exec /bin/sh', spec: { agent: '自己加的', tune: {} } },
    'p:正忙': { cwd: root, command: '', busy: true, take: 'exec /bin/sh', spec: { agent: 'claude', tune: {}, resume: 'sess-33333333' } },
  };
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], resolve: async id => table[id] || null, drivers: DRIVERS });
  const base = `http://127.0.0.1:${term.port}`;
  const call = (p, { method = 'GET', body } = {}) => fetch(base + p, { method, body: body == null ? undefined : JSON.stringify(body), headers: { Cookie: `cupcat_term=${term.token}`, 'Content-Type': 'application/json' }, redirect: 'manual' });
  return { root, term, call };
}
const Q = id => `?id=${encodeURIComponent(id)}`;
// 接上对话的 SSE，照消息拼出页面上现在的条目和状态，直到 check(条目, 状态) 成立
async function watch(call, id, check, ms = 4000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms), view = { items: [], phase: '' };
  const apply = m => { if (m.op === 'reset') { view.items = m.items; view.phase = m.phase; } else if (m.op === 'put') view.items[m.i] = m.item; else if (m.op === 'phase') view.phase = m.phase; };
  try {
    const res = await call(`/api/agent/stream${Q(id)}`);
    const reader = res.body.getReader(); ctl.signal.addEventListener('abort', () => reader.cancel());
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString();
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) { const m = /^data: (.*)$/m.exec(buf.slice(0, i)); if (m) apply(JSON.parse(m[1])); }
      if (check(view.items, view.phase)) { reader.cancel(); break; }
    }
  } finally { clearTimeout(timer); }
  assert.ok(check(view.items, view.phase), `等不到想要的消息：${JSON.stringify(view).slice(-400)}`);
  return view;
}

test('终端服务里的对话：默认用对话方式开；终端页跳到对话页；说话、回答走接口，状态进会话清单；换成终端就关掉对话、开终端，对话页跳回终端页', async () => {
  const { term, call } = await serve();
  try {
    const id = 'p:对话';
    const open = await call(`/api/open${Q(id)}`, { method: 'POST', body: { page: 'chat' } });
    assert.equal(open.status, 200);
    assert.equal((await open.json()).kind, 'chat');
    assert.equal((await call(`/term${Q(id)}&tone=dark`)).headers.get('location'), `chat${Q(id)}&tone=dark`, '终端页跳到对话页');
    assert.equal((await call(`/chat${Q(id)}`)).status, 200);
    let list = (await (await call('/api/sessions')).json()).sessions;
    assert.deepEqual(list.map(x => [x.id, x.kind, x.phase]), [[id, 'chat', 'idle']]);

    assert.equal((await call(`/api/agent/send${Q(id)}`, { method: 'POST', body: { text: '你好' } })).status, 200);
    await watch(call, id, items => items.some(x => x.text === '收到：你好'));
    const whole = await (await call(`/api/agent/snapshot${Q(id)}`)).json();
    assert.deepEqual([whole.agent, whole.native, whole.items.map(x => x.text)], ['claude', 'sess-22222222', ['你好', '收到：你好']], '整段对话（换 Agent 时写交接稿用）');
    await call(`/api/agent/send${Q(id)}`, { method: 'POST', body: { text: 'ASK' } });
    const { items } = await watch(call, id, (_, phase) => phase === 'ask');
    const ask = items.find(x => x.k === 'ask' && !x.done);
    list = (await (await call('/api/sessions')).json()).sessions;
    assert.equal(list[0].phase, 'ask');
    assert.equal(list[0].why, '问你问题');
    assert.equal((await call(`/api/agent/answer${Q(id)}`, { method: 'POST', body: { ask: ask.id, reply: { answers: [['红']] } } })).status, 200);
    await watch(call, id, items => items.some(x => x.text === '答：{"红还是蓝？":"红"}'));
    assert.equal((await call(`/api/agent/answer${Q(id)}`, { method: 'POST', body: { ask: ask.id, reply: {} } })).status, 409, '答过的不能再答');

    assert.equal((await call(`/api/mode${Q(id)}`, { method: 'POST', body: { mode: 'term' } })).status, 200);
    assert.equal(term.agents.get(id), undefined, '对话关掉了');
    assert.equal((await (await call(`/api/open${Q(id)}`, { method: 'POST', body: {} })).json()).kind, 'term');
    assert.equal((await call(`/chat${Q(id)}`)).headers.get('location'), `term${Q(id)}`, '对话页跳回终端页');
    assert.equal((await call(`/api/mode${Q(id)}`, { method: 'POST', body: { mode: 'chat' } })).status, 200);
    assert.equal(term.sessions.get(id), undefined, '换回对话，终端关掉');
    const back = await call(`/api/open${Q(id)}`, { method: 'POST', body: { page: 'term' } });
    assert.equal(back.status, 409, '还开着的终端页来接：叫它跳到对话页');
    assert.deepEqual(await back.json(), { chat: true });
  } finally { await term.close(); }
});

test('终端服务里的对话：清单只给终端命令的（老的）、设置里选的 Agent 不能用对话方式的，记成终端；Claude 应用里正聊着的要「接过来」', async () => {
  const { term, call } = await serve();
  try {
    const old = await call(`/api/open${Q('p:老的')}`, { method: 'POST', body: { page: 'chat' } });
    assert.equal(old.status, 409);
    assert.deepEqual(await old.json(), { term: true });
    assert.equal((await call(`/chat${Q('p:老的')}`)).headers.get('location'), `term${Q('p:老的')}`);
    assert.equal((await (await call(`/api/open${Q('p:老的')}`, { method: 'POST', body: {} })).json()).kind, 'term');

    const mine = await call(`/api/open${Q('p:自己加的')}`, { method: 'POST', body: { page: 'chat' } });
    assert.deepEqual(await mine.json(), { term: true });

    const busy = await call(`/api/open${Q('p:正忙')}`, { method: 'POST', body: { page: 'chat' } });
    assert.equal(busy.status, 409);
    assert.deepEqual(await busy.json(), { busy: true });
    const took = await call(`/api/open${Q('p:正忙')}`, { method: 'POST', body: { page: 'chat', take: true } });
    assert.equal((await took.json()).kind, 'chat');
  } finally { await term.close(); }
});

// 一个能控制快慢的假驱动：start 等 wait 毫秒；die() 模拟 Agent 自己退出，退出以后迟到的事件照样来
function slowDriver(wait, made = []) {
  return (o, emit) => {
    const d = { kind: 'x', id: () => '', start: () => new Promise(r => setTimeout(r, wait)), history: async () => [], send: () => emit({ t: 'turn', phase: 'run' }), answer: () => false, interrupt() {}, close() { emit({ t: 'exit' }); },
      die() { emit({ t: 'exit', error: 'Agent 退出了' }); emit({ t: 'turn', phase: 'error', error: '迟到的出错' }); } };
    made.push(d); return d;
  };
}

test('宿主：起到一半被关掉（换成终端）不会再放回来；同时来开的等同一个；Agent 退出以后迟到的事件不能把它改回活的', async () => {
  const { createAgentHost } = await import('../platform/agent/host.mjs');
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-host-')));
  const made = [];
  const host = createAgentHost({ runtimeDir: root, drivers: { slow: slowDriver(150, made) } });
  const where = { cwd: root, spec: { agent: 'slow' } };
  const a = host.open('p:一', where), b = host.open('p:一', where);
  assert.equal(host.get('p:一'), undefined, '起好之前不算开着');
  await host.setMode('p:一', 'term');
  await assert.rejects(a); await assert.rejects(b);
  assert.equal(host.get('p:一'), undefined, '关掉的没有放回来');
  assert.equal(made.length, 1, '同时来开的只起一个');

  await host.setMode('p:二', 'chat');
  const s = await host.open('p:二', where);
  assert.equal(s.phase, 'idle');
  s.send('干活'); made.at(-1).die();
  assert.equal(s.phase, 'gone');
  assert.deepEqual(host.list(), [], '没了的不在清单里');
  assert.notEqual(await host.open('p:二', where), s, '再开是新的一段');
  host.closeAll();
});

test('宿主：终端正开着、没记过方式的记成终端（终端退出以后也不变成对话）；关掉对话时看着的页面收到“是我们关的”、推送结束', async () => {
  const { createAgentHost } = await import('../platform/agent/host.mjs');
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-host2-')));
  const host = createAgentHost({ runtimeDir: root, drivers: { slow: slowDriver(0) } });
  assert.equal(await host.modeOf('p:老', true), 'term');
  assert.equal(await host.modeOf('p:老', false), 'term', '记住了');
  assert.equal(await host.modeOf('p:新', false), 'chat');
  const s = await host.open('p:新', { cwd: root, spec: { agent: 'slow' } });
  const got = [];
  s.listen(m => got.push(m));
  host.close('p:新');
  assert.deepEqual(got.at(-1), { op: 'phase', phase: 'gone', error: '', closed: true });
});

test('上下文：节点自己的那份（存在才算）加叠上去的几份，只给路径；Claude 放进系统说明，Codex 放进开发者说明，ACP 放在第一句话前面、只放一次', async () => {
  const { createContexts, contextNote } = await import('../platform/agent/context.mjs');
  const { memorySetting } = await import('../common/settings.mjs');
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-ctx-')));
  await mkdir(path.join(root, 'ctx'), { recursive: true });
  await writeFile(path.join(root, 'ctx', '改造.md'), '改造的约定');
  await writeFile(path.join(root, 'ctx', '旅游.md'), '旅游视频的做法');
  const ctx = createContexts({ store: memorySetting({}), root, own: async id => (id === 'p:改造' ? ['ctx/改造.md', 'ctx/没有.md'] : []) });
  assert.deepEqual((await ctx.list('p:改造')).files, ['ctx/改造.md']);
  assert.deepEqual((await ctx.change('p:改造', { add: path.join(root, 'ctx', '旅游.md') })).files, ['ctx/改造.md', 'ctx/旅游.md'], '绝对路径也记成相对的');
  await assert.rejects(ctx.change('p:改造', { add: 'ctx/不存在.md' }), /没有这个文件/);
  assert.deepEqual((await ctx.change('p:改造', { remove: 'ctx/旅游.md' })).extra, []);
  await Promise.all([ctx.change('p:改造', { add: 'ctx/旅游.md' }), ctx.change('p:别的', { add: 'ctx/改造.md' })]);
  assert.deepEqual((await ctx.list('p:别的')).extra, ['ctx/改造.md'], '同时改两段的，都留着');
  const notes = await ctx.note('p:改造');
  assert.match(notes, /- ctx\/改造\.md\n- ctx\/旅游\.md$/);
  assert.equal(contextNote([]), '');

  const args = path.join(root, 'args.txt');
  const c = createSession({ id: 'p:c', agent: 'claude', drivers: { claude: (o, e) => createClaudeDriver({ bin: path.join(fakes, 'claude.mjs'), env: { ...env, FAKE_ARGS: args }, ...o }, e) }, options: { cwd: root, notes } });
  await c.start(); c.close();
  const argv = JSON.parse((await readFile(args, 'utf8')).trim().split('\n')[0]);
  assert.equal(argv[argv.indexOf('--append-system-prompt') + 1], notes);

  const { createCodexDriver } = await import('../platform/agent/drivers/codex.mjs');
  const args2 = path.join(root, 'args2.txt');
  const x = createSession({ id: 'p:x', agent: 'codex', drivers: { codex: (o, e) => createCodexDriver({ bin: path.join(fakes, 'codex.mjs'), env: { ...env, FAKE_ARGS: args2 }, ...o }, e) }, options: { cwd: root, notes } });
  await x.start(); x.close();
  assert.ok((await readFile(args2, 'utf8')).split('\n').filter(Boolean).every(l => JSON.parse(l).developerInstructions === notes));

  const a = createSession({ id: 'p:a', agent: 'antigravity', drivers: DRIVERS, options: { cwd: root, notes } });
  await a.start();
  try {
    a.send('第一句');
    await until(() => a.phase === 'done', '这一轮完');
    assert.equal(texts(a).at(-1), `ai:收到：${notes}\n\n第一句`);
    assert.equal(texts(a).at(-2), 'me:第一句', '页面上只显示说的话');
    a.send('第二句');
    await until(() => texts(a).at(-1) === 'ai:收到：第二句', '第二句不再带');
  } finally { a.close(); }
});

test('上下文在真服务里也认得出仓库根（不传 root 时自己找）', async () => {
  // 临时搭一段自媒体对话（.catbox/chat.json 写着模板），下面一个带约定文件的项目（有 .catbox/ 和 project/ 才算在剪的）
  const chat = await realpath(await mkdtemp(path.join(tmpdir(), 'media-chat-'))), video = path.join(chat, 'videos', '甲');
  await mkdir(path.join(chat, '.catbox')); await writeFile(path.join(chat, '.catbox', 'chat.json'), JSON.stringify({ id: 'media-test', template: 'media' }));
  for (const d of ['.catbox', 'project']) await mkdir(path.join(video, d), { recursive: true });
  for (const f of ['AGENTS.md', '.catbox/AGENTS.md']) await writeFile(path.join(video, f), '# 甲\n');
  // 主目录按当前目录找、找到就记住：另起一个进程，从项目目录里跑，不给覆盖变量
  const at = f => JSON.stringify(new URL(f, import.meta.url).href), clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'CUPCAT_MAIN_ROOT'));
  const code = `
    import { createEditPart } from ${at('../edit/part.mjs')};
    import { createBus } from ${at('../platform/bus.mjs')};
    const part = createEditPart({ db: null, localDir: process.env.EDIT_LOCAL, agents: { shell: async () => ({}) }, sendFile: () => {}, bus: createBus() });
    await part.handle({ req: { method: 'GET', headers: {} }, url: new URL('http://127.0.0.1/api/contexts?id=' + encodeURIComponent('p:甲')), send: (s, b) => process.stdout.write(JSON.stringify([s, b.own])), body: async () => ({}) });
    process.exit(0);`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { cwd: video, timeout: 30000,
    env: { ...clean, EDIT_LOCAL: path.join(chat, 'local'), CUPCAT_SECRETS: path.join(chat, 'secrets'), CUPCAT_DESKTOP_DIR: 'off', CUPCAT_BACKGROUND: 'off', CUPCAT_EDIT_WRITE: 'off', CUPCAT_FIND_MODELS: 'off' } });
  assert.deepEqual(JSON.parse(stdout), [200, ['videos/甲/.catbox/AGENTS.md', 'videos/甲/AGENTS.md']]);
});
