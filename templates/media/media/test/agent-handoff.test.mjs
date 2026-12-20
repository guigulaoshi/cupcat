// 换 Agent 时把剪辑页开着的对话交给新的 Agent：设置页点「保存」以后，换了 Agent 的会话都有一份交接稿、用新 Agent 重开；只换模型的接着原来那段重开；没开着的不动。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgents } from '../platform/agent/agents.mjs';
import { createAgentHandoff } from '../edit/agent-handoff.mjs';
import { claudeTurns, codexTurns, handoffText } from '../platform/agent/handoff.mjs';

// 不去问这台电脑上真装的 Codex、Antigravity 有哪些模型
process.env.CUPCAT_FIND_MODELS = 'off';

const memory = () => { let v = null; return { read: async d => v ?? d, write: async x => { v = structuredClone(x); } }; };
const claudeLog = [
  { type: 'user', message: { role: 'user', content: '把开头三秒剪掉' } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ffmpeg -i a.mp4' } }, { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/v/改造/project/剪辑.otio' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'No such file' }, { type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '剪掉了，现在从“大家好”开始。' }] } },
  { type: 'user', message: { role: 'user', content: '字幕再大一点' } },
].map(x => JSON.stringify(x)).join('\n');

async function rig({ gone = false, sessions = null, snapshot = null, exec = false, custom = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-handoff-')), cwd = path.join(dir, 'videos', '改造');
  await mkdir(cwd, { recursive: true });
  const log = path.join(dir, 'claude.jsonl');
  await writeFile(log, claudeLog);
  const claudeFile = path.join(dir, 'aaaa1111-2222-3333-4444-555566667777.jsonl');
  await writeFile(claudeFile, claudeLog);
  const codexRoot = path.join(dir, 'codex', '2026', '12', '07');
  await mkdir(codexRoot, { recursive: true });
  await writeFile(path.join(codexRoot, 'rollout-1.jsonl'), [
    { type: 'session_meta', payload: { cwd, id: 'th-codex-1' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>不算</environment_context>' }] } },
    { timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '配乐小一点' }] } },
    { timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '配乐调到 0.3 了。' }] } },
    { timestamp: new Date(Date.now() + 60000).toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '换回去以后要看到的这一句' }] } },
    { timestamp: new Date(Date.now() + 60000).toISOString(), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /v/改造/字幕.srt\n*** End Patch' } },
  ].map(x => JSON.stringify(x)).join('\n'));
  // 同一个目录里更新、但不是对话的：codex exec 生图那段、子 Agent 那段
  if (exec) {
    const later = new Date(Date.now() + 120000);
    await writeFile(path.join(codexRoot, 'rollout-2.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cwd, id: 'th-exec-生图', source: 'exec', originator: 'codex_exec' } }));
    await writeFile(path.join(codexRoot, 'rollout-3.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cwd, id: 'th-sub-guardian', source: { subagent: { other: 'guardian' } } } }));
    for (const f of ['rollout-2.jsonl', 'rollout-3.jsonl']) await utimes(path.join(codexRoot, f), later, later);
  }
  const agents = createAgents({ store: memory() });
  const did = [], handoffs = new Map(), store = {}, own = new Map(), tunes = new Map();
  const chat = {
    term: async (api, { id, body } = {}) => {
      did.push([api, id, ...(api === 'agent/retune' ? [body] : [])]);
      if (api === 'agent/snapshot') return { ok: true, json: async () => snapshot };
      // 对话开着时当场换（chat.live 关掉就像终端方式、没开着）
      if (api === 'agent/retune') return { ok: chat.live !== false, json: async () => ({}) };
      return { ok: true, json: async () => ({ sessions: sessions || [{ id: 'p:改造' }, ...(gone ? [{ id: 'p:清掉了' }] : [])] }) };
    },
    ensure: async (id, take) => { did.push(['open', id, take, handoffs.get(id)?.command || '']); return { ok: true }; },
    logFor: async () => claudeFile,
  };
  const edit = {
    resolve: async () => ({ cwd, command: '' }),
    find: async id => (id === 'p:清掉了' ? null : { id, title: '旧物改造', project: '改造' }),
    setHandoff: async (id, h) => { handoffs.set(id, h); },
    // 和 edit-projects.mjs 的 doneHandoff 一样：换走的那个停放，记下换的时间
    doneHandoff: async id => { did.push(['done', id]); const h = handoffs.get(id), at = Date.now() + 30000; store[id] = { parked: { ...(store[id]?.parked || {}), ...(h.park.native ? { [h.park.agent]: { id: h.park.native, at } } : {}) }, trail: [...(store[id]?.trail || []), { at, file: h.file }], since: at }; handoffs.delete(id); },
    ownAgent: async id => own.get(id) || '',
    setAgent: async (id, a) => { own.set(id, a); },
    ownTunes: async id => tunes.get(id) || {},
    setTune: async (id, a, t) => { tunes.set(id, { ...(tunes.get(id) || {}), [a]: t }); },
    parkedOf: async id => ({ parked: store[id]?.parked || {}, since: store[id]?.since || 0, trail: store[id]?.trail || [] }),
  };
  // custom：Claude 的启动命令自己改过（FOO=1 claude 这种），按编号接不上
  const view = custom ? { ...agents, shell: async (...a) => { const x = await agents.shell(...a); return x.id === 'claude' ? { ...x, custom: true } : x; } } : agents;
  const handoff = createAgentHandoff({ agents: view, chat, edit, dir: path.join(dir, 'handoff'), codexRoot: path.join(dir, 'codex'), wait: 0 });
  return { dir, agents, chat, handoff, did, handoffs, store, own, tunes, done: () => rm(dir, { recursive: true, force: true }) };
}

test('Claude 换成 Codex：开着的会话整理出交接稿（我说的、它说的都在），收掉以后用 Codex 新开、先读交接稿；设置存上了', async () => {
  const { agents, handoff, did, done } = await rig();
  try {
    const r = await handoff.save({ current: 'codex' });
    assert.deepEqual([r.agents.current, r.moved, r.restarted, r.failed], ['codex', ['p:改造'], [], []]);
    assert.equal((await agents.shell()).id, 'codex');
    const open = did.find(x => x[0] === 'open');
    assert.deepEqual(did.map(x => x[0]), ['sessions', 'close', 'open', 'done']);
    const file = /先读交接稿 (\S+?)，/.exec(open[3])?.[1];
    assert.match(open[3], /^codex .*'这是从上一个 Agent 交接过来的项目/);
    const text = await readFile(file, 'utf8');
    for (const said of ['把开头三秒剪掉', '剪掉了，现在从“大家好”开始。', '字幕再大一点', '旧物改造', '交给 Codex']) assert.ok(text.includes(said), said);
  } finally { await done(); }
});

test('Codex 换回 Claude：读 Codex 的记录（它自己塞的环境说明不算），Claude 用新给的会话编号开', async () => {
  const { agents, handoff, did, done } = await rig();
  try {
    await agents.save({ current: 'codex' });
    const r = await handoff.save({ current: 'claude' });
    assert.deepEqual(r.moved, ['p:改造']);
    const cmd = did.find(x => x[0] === 'open')[3], file = /先读交接稿 (\S+?)，/.exec(cmd)[1];
    assert.match(cmd, /^claude --session-id [0-9a-f-]{36}/);
    const text = await readFile(file, 'utf8');
    assert.ok(text.includes('配乐小一点') && text.includes('配乐调到 0.3 了。'));
    assert.ok(!text.includes('environment_context'));
  } finally { await done(); }
});

test('只换模型、强度：不写交接稿，收掉以后按新设置接着原来那段开；什么都没换就不动会话', async () => {
  const { handoff, did, done } = await rig();
  try {
    const r = await handoff.save({ tune: { claude: { model: 'opus', effort: 'high' } } });
    assert.deepEqual([r.moved, r.restarted], [[], ['p:改造']]);
    assert.deepEqual(did.map(x => x[0]), ['sessions', 'close', 'open']);
    did.length = 0;
    const again = await handoff.save({ tune: { claude: { model: 'opus', effort: 'high' } } });
    assert.deepEqual([again.moved, again.restarted, did.map(x => x[0])], [[], [], ['sessions']]);
  } finally { await done(); }
});

test('交接稿：太长只留最近的；读不到记录就说读不到；Claude、Codex 记录都读得出一问一答', () => {
  assert.deepEqual(claudeTurns(claudeLog).map(t => t.who), ['me', 'ai', 'me']);
  assert.deepEqual(codexTurns('{"type":"session_meta","payload":{"cwd":"/a"}}').cwd, '/a');
  const many = Array.from({ length: 3000 }, (_, i) => ({ who: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`.padEnd(60, '。') }));
  const long = handoffText({ from: 'Claude', to: 'Codex', project: '改造', cwd: '/a', turns: many });
  assert.ok(long.length < 130000 && long.includes('第 2999 句') && !long.includes('第 0 句') && /只留了最近的/.test(long));
  assert.match(handoffText({ from: 'Antigravity', to: 'Claude', project: '改造', cwd: '/a', turns: [] }), /对话记录读不到/);
});

test('终端服务里还开着、清单里已经没有的旧编号（本地目录清掉以后换了编号）：换 Agent 时只关掉，不算失败', async () => {
  const { handoff, did, done } = await rig({ gone: true });
  try {
    const r = await handoff.save({ current: 'codex' });
    assert.deepEqual([r.moved, r.failed], [['p:改造'], []]);
    assert.ok(did.some(x => x[0] === 'close' && x[1] === 'p:清掉了'));
    assert.ok(!did.some(x => x[0] === 'open' && x[1] === 'p:清掉了'));
  } finally { await done(); }
});

const fileOf = cmd => /交接稿 (\S+?)[，（]/.exec(cmd)?.[1];

test('交接稿以工作区为准，带工作账：改过的文件、做过的事，失败的标 ✗', async () => {
  const { handoff, did, done } = await rig();
  try {
    await handoff.save({ current: 'codex' });
    const text = await readFile(fileOf(did.find(x => x[0] === 'open')[3]), 'utf8');
    assert.match(text, /以工作区为准/);
    assert.match(text, /- \/v\/改造\/project\/剪辑\.otio/);
    assert.match(text, /- ✗ ffmpeg -i a\.mp4/);
  } finally { await done(); }
});

test('停放：Claude 换成 Codex 时记下 Claude 那段的编号；再换回 Claude 接回那一段（--resume），交接稿只写中间 Codex 做的那一截；Codex 那段也停放', async () => {
  const { agents, handoff, did, store, done } = await rig();
  try {
    await handoff.save({ current: 'codex' });
    assert.equal(store['p:改造'].parked.claude.id, 'aaaa1111-2222-3333-4444-555566667777');
    did.length = 0;
    const r = await handoff.save({ current: 'claude' });
    assert.deepEqual(r.moved, ['p:改造']);
    const cmd = did.find(x => x[0] === 'open')[3];
    assert.match(cmd, /^claude --resume aaaa1111-2222-3333-4444-555566667777 .*交回给你/);
    const text = await readFile(fileOf(cmd), 'utf8');
    assert.match(text, /你之前做过这个项目，中间交给 Codex 做了一段/);
    assert.doesNotMatch(text, /你不在的时候还换过别的 Agent/, '只换过一次：它自己交出去那份不算');
    assert.ok(text.includes('换回去以后要看到的这一句') && text.includes('/v/改造/字幕.srt'), '中间那一截');
    assert.ok(!text.includes('配乐小一点'), '换走之前的不再写');
    assert.equal(store['p:改造'].parked.codex.id, 'th-codex-1');
    assert.equal((await agents.shell()).id, 'claude');
  } finally { await done(); }
});

test('对话方式的会话：从终端服务要整段（哪个 Agent 都行），工具那几行记进工作账；停放的是对话里的会话编号', async () => {
  const items = [{ k: 'me', text: '加个片尾', at: 1 }, { k: 'tools', list: ['跑命令 ls', '改 片尾.otio'], n: 2, at: 2 }, { k: 'ai', text: '片尾加好了', at: 3 }];
  const { handoff, did, store, done } = await rig({ sessions: [{ id: 'p:改造', kind: 'chat', native: 's-acp-7777' }], snapshot: { agent: 'antigravity', native: 's-acp-7777', items } });
  try {
    await handoff.save({ current: 'codex' });
    assert.ok(did.some(x => x[0] === 'agent/snapshot'));
    const text = await readFile(fileOf(did.find(x => x[0] === 'open')[3]), 'utf8');
    for (const said of ['加个片尾', '片尾加好了', '- 改 片尾.otio']) assert.ok(text.includes(said), said);
    assert.equal(store['p:改造'].parked.claude.id, 's-acp-7777');
  } finally { await done(); }
});

test('交接稿太长：最近的留在交接稿里，全部原话另存一份，交接稿里写着去哪查', async () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ who: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`.padEnd(60, '。') }));
  const text = handoffText({ from: 'Claude', to: 'Codex', project: '改造', cwd: '/a', turns: many, history: '/h/改造.history.md' });
  assert.ok(text.length < 50000);
  assert.match(text, /更早的原话全在 \/h\/改造\.history\.md/);
});

test('三家轮流：Claude → Codex → Antigravity → Claude，换回 Claude 时中间 Codex 那份交接稿也给它；只认对话、不认 codex exec 生图那段；换的时候那一轮没做完写明被打断', async () => {
  const { agents, handoff, did, store, done } = await rig({ exec: true });
  try {
    await handoff.save({ current: 'codex' });
    did.length = 0;
    await handoff.save({ current: 'antigravity' });
    assert.equal(store['p:改造'].parked.codex.id, 'th-codex-1', '不是生图那段');
    did.length = 0;
    await handoff.save({ current: 'claude' });
    const cmd = did.find(x => x[0] === 'open')[3];
    assert.match(cmd, /^claude --resume aaaa1111/);
    const text = await readFile(fileOf(cmd), 'utf8');
    assert.match(text, /你不在的时候还换过别的 Agent/);
    assert.ok(text.includes(`- ${store['p:改造'].trail[1].file}`), 'Codex → Antigravity 那份');
    assert.ok(!text.includes(`- ${store['p:改造'].trail[0].file}`), '它自己交出去那份不列');
    assert.equal((await agents.shell()).id, 'claude');
  } finally { await done(); }
  const many = handoffText({ from: 'Codex', to: 'Claude', project: '改造', cwd: '/a', turns: [{ who: 'me', text: '剪' }], cut: true });
  assert.match(many, /那一轮还没做完，被打断了/);
});

test('自己改过命令的 Agent 换回来接不上原来那段：当成新交接写全，不说“你之前做过”；会话编号不像样的不停放', async () => {
  const { handoff, did, done } = await rig({ custom: true });
  try {
    await handoff.save({ current: 'codex' });
    did.length = 0;
    await handoff.save({ current: 'claude' });
    const cmd = did.find(x => x[0] === 'open')[3];
    assert.doesNotMatch(cmd, /--resume/);
    const text = await readFile(fileOf(cmd), 'utf8');
    assert.doesNotMatch(text, /你之前做过/);
    assert.ok(text.includes('换回去以后要看到的这一句') && text.includes('配乐小一点'), '全写');
  } finally { await done(); }
  const { handoff: h2, store: s2, done: d2 } = await rig({ sessions: [{ id: 'p:改造', kind: 'chat', native: 'bad id; rm -rf /' }], snapshot: { agent: 'claude', native: 'bad id; rm -rf /', items: [] } });
  try {
    await h2.save({ current: 'codex' });
    assert.equal(s2['p:改造'].parked.claude, undefined);
  } finally { await d2(); }
});

test('只换这一段的 Agent：Claude 换成 Codex 写交接稿、用 Codex 开，记在这一段；默认 Agent 再换它不跟着换；换回 Claude 接回停放的那段', async () => {
  const { agents, handoff, did, own, store, done } = await rig();
  try {
    const r = await handoff.move('p:改造', 'codex');
    assert.deepEqual([r, own.get('p:改造'), (await agents.shell()).id], [{ agent: 'codex', moved: true }, 'codex', 'claude'], '只记在这一段，默认还是 Claude');
    assert.deepEqual(did.map(x => x[0]), ['sessions', 'close', 'open', 'done']);
    const first = did.find(x => x[0] === 'open')[3];
    assert.match(first, /^codex /);
    assert.ok((await readFile(fileOf(first), 'utf8')).includes('把开头三秒剪掉'), '交接稿是 Claude 那段');
    assert.equal(store['p:改造'].parked.claude.id, 'aaaa1111-2222-3333-4444-555566667777', 'Claude 那段停放');
    // 默认换成 Antigravity：这一段自己选了 Codex，不动
    did.length = 0;
    const saved = await handoff.save({ current: 'antigravity' });
    assert.deepEqual([saved.moved, saved.restarted, did.filter(x => x[0] !== 'sessions')], [[], [], []]);
    // 换回 Claude：接回停放的那段，交接稿只写中间 Codex 那一截
    did.length = 0;
    await handoff.move('p:改造', 'claude');
    const back = did.find(x => x[0] === 'open')[3];
    assert.match(back, /^claude --resume aaaa1111-2222-3333-4444-555566667777 /);
    assert.ok((await readFile(fileOf(back), 'utf8')).includes('换回去以后要看到的这一句'));
    // 选的就是现在用的：只记下，不重开
    did.length = 0;
    assert.deepEqual(await handoff.move('p:改造', 'claude'), { agent: 'claude', moved: false });
    assert.deepEqual(did, []);
    await assert.rejects(handoff.move('p:改造', 'nope'), /没有这个 Agent/);
    await assert.rejects(handoff.move('p:清掉了', 'codex'), /清单里没有/);
  } finally { await done(); }
});

test('只换这一段的模型、强度：记在这一段这个 Agent 下，收掉照原来那段重开，不写交接稿；没有的模型不收', async () => {
  const { agents, handoff, did, tunes, done } = await rig();
  try {
    const r = await handoff.retune('p:改造', { model: 'sonnet', effort: 'low' });
    assert.deepEqual(r, { agent: 'claude', tune: { model: 'sonnet', effort: 'low' } });
    assert.deepEqual(tunes.get('p:改造'), { claude: { model: 'sonnet', effort: 'low' } });
    assert.deepEqual(did.map(x => x[0]), ['close', 'open'], '不写交接、照原来那段开');
    const s = await agents.shell('claude', tunes.get('p:改造'));
    assert.match(s.start, /--model '?sonnet(\[1m\]')? --effort low/);
    assert.doesNotMatch((await agents.shell()).start, /sonnet/, '默认的不变');
    await assert.rejects(handoff.retune('p:改造', { model: 'gpt-9' }), /没有这个模型/);
  } finally { await done(); }
});

test('先选 Agent 再选模型：清单按 Agent 分组（Antigravity 里的 Claude 模型也列），选了别的 Agent 下的模型就换 Agent 并交接，同一个 Agent 的只重开', async () => {
  const { agents, chat, handoff, did, own, tunes, done } = await rig();
  try {
    const list = await handoff.catalog();
    assert.deepEqual([...new Set(list.map(m => m.group))], ['Claude'], '查不到 Codex、Antigravity 的模型时只有 Claude 的');
    assert.deepEqual(list.map(m => m.name), ['Fable', 'Opus', 'Sonnet', 'Haiku']);
    // 同一家：只记模型强度、重开，不交接
    const r = await handoff.choose('p:改造', { agent: 'claude', model: 'sonnet', effort: 'low' });
    assert.deepEqual([r.moved, r.live, tunes.get('p:改造').claude], [false, true, { model: 'sonnet', effort: 'low' }]);
    assert.deepEqual(did.filter(x => x[0] !== 'sessions'), [['agent/retune', 'p:改造', { model: 'sonnet', effort: 'low', label: 'Sonnet，强度低' }]], '开着的对话当场换，不收掉重开');
    // 终端方式、没开着：收掉重开
    did.length = 0; chat.live = false;
    await handoff.choose('p:改造', { agent: 'claude', model: 'opus', effort: '' });
    assert.deepEqual(did.map(x => x[0]).filter(x => x !== 'sessions'), ['agent/retune', 'close', 'open']);
    chat.live = true;
    await assert.rejects(handoff.choose('p:改造', { agent: 'claude', model: 'gpt-9' }), /没有这个模型/);
    // 别家的：先记它的模型，再交接给它
    agents.choices = async id => (id === 'antigravity' ? { models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high'] }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['high'] }], efforts: [] } : (await createAgents({ store: memory() }).choices(id)));
    const all = await handoff.catalog();
    assert.deepEqual(all.filter(m => m.agent === 'antigravity').map(m => [m.group, m.name]), [['Antigravity', 'Gemini 4 Neon'], ['Antigravity', 'Claude Opus 5.5']]);
    did.length = 0;
    const g = await handoff.choose('p:改造', { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' });
    assert.deepEqual([g.moved, g.effort, own.get('p:改造'), tunes.get('p:改造').antigravity], [true, '', 'antigravity', { model: 'gemini-4-neon', effort: '' }], '这个模型没有的强度不收');
    assert.match(did.find(x => x[0] === 'open')[3], /^agy .*--model gemini-4-neon/);
  } finally { await done(); }
});

test('额度接口：models=… 时这一家几个模型的一起回（菜单里每个模型旁边画）', async () => {
  const { createAgentHandoff: make } = await import('../edit/agent-handoff.mjs');
  const asked = [];
  const usage = { forModel: async (agent, model) => { asked.push(`${agent}/${model}`); return [{ key: 'five', label: '5 小时', left: model === 'b' ? 20 : 70 }]; } };
  const h = make({ agents: {}, chat: {}, edit: {}, dir: tmpdir(), codexRoot: tmpdir(), usage });
  let got = null;
  await h.handle({ req: { method: 'GET' }, url: new URL('http://x/api/edit/usage?agent=codex&model=a&models=a,b'), send: (code, body) => { got = [code, body]; }, body: async () => ({}) });
  assert.deepEqual(got, [200, { windows: [{ key: 'five', label: '5 小时', left: 70 }], byModel: { a: [{ key: 'five', label: '5 小时', left: 70 }], b: [{ key: 'five', label: '5 小时', left: 20 }] } }]);
  assert.deepEqual(asked, ['codex/a', 'codex/a', 'codex/b']);
});

test('手动选的就是以后的默认：新开的跟它走；开着的、没自己选过的几段钉在原来的默认上，不跟着换', async () => {
  const { agents, handoff, own, tunes, done } = await rig({ sessions: [{ id: 'p:改造' }, { id: 'p:另一条' }] });
  try {
    await handoff.choose('p:改造', { agent: 'claude', model: 'sonnet', effort: 'low' });
    const d = await agents.shell();
    assert.deepEqual([d.id, d.tune.model, d.tune.effort], ['claude', 'sonnet', 'low'], '默认成了刚选的');
    assert.deepEqual([own.get('p:另一条'), tunes.get('p:另一条')?.claude], ['claude', { model: '', effort: '' }], '另一条钉在原来的默认上');
    // 再选别家：默认跟着换，已经钉住或自己选过的不动
    agents.choices = async id => (id === 'antigravity' ? { models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high'] }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['high'] }], efforts: [] } : (await createAgents({ store: memory() }).choices(id)));
    await handoff.choose('p:改造', { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' });
    assert.equal((await agents.shell()).id, 'antigravity');
    assert.equal(own.get('p:另一条'), 'claude');
  } finally { await done(); }
});
