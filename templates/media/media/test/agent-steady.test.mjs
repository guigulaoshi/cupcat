// 对话层不卡死：Agent 发来认不出的请求做成卡片等你答；好几分钟没动静告诉页面；停下等不到应答就收掉、下次开接着原来那段并说为什么；
// 你点的停下不算出错；额度、重试说人话；认不出的输出记日志。三种驱动都对假 Agent 跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSession } from '../platform/agent/session.mjs';
import { createAgentHost } from '../platform/agent/host.mjs';
import { explainError, whenText } from '../platform/agent/plain.mjs';
import { DRIVERS } from './fake-agents/drivers.mjs';

const until = async (check, what, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (check()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(`等不到：${what}`); };
const notes = s => s.snapshot().items.filter(x => x.k === 'note').map(x => x.text);
const lastAi = s => s.snapshot().items.findLast(x => x.k === 'ai')?.text || '';
const pendingAsk = s => s.snapshot().items.findLast(x => x.k === 'ask' && !x.done);
const dir = async () => realpath(await mkdtemp(path.join(tmpdir(), 'agent-steady-')));

async function open(agent, extra = {}) {
  const logs = [], seen = [];
  const s = createSession({ id: `p:${agent}`, agent, drivers: DRIVERS, options: { cwd: await dir() }, log: l => logs.push(l), stillMs: 150, stopMs: 400, ...extra });
  s.listen(m => seen.push(m));
  await s.start();
  return { s, logs, seen };
}

for (const agent of ['claude', 'codex', 'antigravity']) {
  test(`${agent}：认不出的请求做成卡片（原文、允许／拒绝），等你答；允许回过去，拒绝回成出错`, async () => {
    const { s, logs } = await open(agent);
    try {
      s.send('STRANGE 1');
      await until(() => s.phase === 'ask', '停在等你');
      const a = pendingAsk(s);
      assert.equal(a.kind, 'other');
      assert.match(a.title, /^Agent 发来：/);
      assert.match(a.text, /填个名字|paint/);
      assert.deepEqual(a.options.map(o => o.label), ['允许', '拒绝']);
      assert.match(s.why(), /^等你看/);
      assert.ok(s.answer(a.id, { option: 'allow' }));
      await until(() => s.phase === 'done', '答了接着干完');
      assert.doesNotMatch(lastAi(s), /error/, '允许回的不是出错');
      s.send('STRANGE 2');
      await until(() => s.phase === 'ask', '又停在等你');
      s.answer(pendingAsk(s).id, { option: 'deny' });
      await until(() => s.phase === 'done' && /error/.test(lastAi(s)), '拒绝回成出错');
      assert.ok(logs.some(l => /认不出的请求/.test(l)), '记进日志');
    } finally { s.close(); }
  });
}

test('过期的卡片：驱动那边已经没有这个提问了，答的时候收起来，不一直停在等你；一轮完了还挂着的提问也收起来', async () => {
  const { s } = await open('codex');
  try {
    s.send('DROP');
    await until(() => s.phase === 'done', '这一轮完了');
    assert.equal(pendingAsk(s), undefined, '挂着的提问收起来了');
    s.send('STRANGE');
    await until(() => s.phase === 'ask', '等你');
    const a = pendingAsk(s);
    assert.equal(s.answer('codex-不存在', { option: 'allow' }), false);
    assert.equal(pendingAsk(s).id, a.id, '别的卡片不动');
    s.answer(a.id, { option: 'allow' });
    await until(() => s.phase === 'done', '完');
  } finally { s.close(); }
});

test('好几分钟没动静：告诉页面（stuck），一出声就收回；你点的停下不算出错', async () => {
  const { s, seen, logs } = await open('claude');
  try {
    s.send('SLOW');
    await until(() => s.stuck, '算卡住了');
    assert.ok(seen.some(m => m.op === 'stuck' && m.stuck), '告诉看着的页面');
    assert.equal(s.snapshot().stuck, true, '刚接上的页面也知道');
    assert.ok(logs.some(l => /没动静/.test(l)));
    s.interrupt();
    await until(() => s.phase === 'done', '停下了');
    assert.equal(s.stuck, false);
    assert.equal(notes(s).at(-1), '已停下', '不算出错');
    assert.equal(s.snapshot().error, '');
  } finally { s.close(); }
});

test('电脑睡着的那段不算没动静', async () => {
  let ticks = 0;
  const { s } = await open('claude', { stillMs: 400, onTick: () => { ticks++; } });
  const real = Date.now;
  try {
    s.send('SLOW');
    await until(() => s.phase === 'run' && ticks >= 1, '在干活、看门狗看过一次');
    // 一下跳过去一小时：像电脑睡着又醒来；看门狗下一次看时就是那一大段
    let shift = 0;
    Date.now = () => real() + shift;
    shift = 3600e3;
    const at = ticks;
    await until(() => ticks > at, '跳过去之后看门狗又看了一次');
    assert.equal(s.stuck, false, '睡着的那段不算');
  } finally { Date.now = real; s.close(); }
});

for (const agent of ['claude', 'antigravity']) {
  test(`${agent}：停下它不理，等一会儿就收掉；下次开接着原来那段，并说为什么收的、哪几句没送出去`, async () => {
    const root = await dir(), logs = [];
    const host = createAgentHost({ runtimeDir: root, drivers: DRIVERS, tune: { stopMs: 300, stillMs: 60000, log: l => logs.push(l) } });
    const where = { cwd: root, spec: { agent } };
    const s = await host.open(`p:${agent}`, where);
    let closed = false;
    s.listen(m => { if (m.op === 'phase' && m.phase === 'gone' && m.closed) closed = true; });
    try {
      s.send('HANG');
      await until(() => s.phase === 'run', '在干');
      if (agent === 'antigravity') s.send('排着的一句');
      s.interrupt();
      await until(() => s.phase === 'gone', '收掉了');
      assert.ok(closed, '页面收到是我们关的，会重新接');
      const again = await host.open(`p:${agent}`, where);
      assert.notEqual(again, s);
      assert.equal(again.phase, 'idle');
      assert.match(notes(again).at(-1), agent === 'antigravity' ? /^停不下来，收掉了.*没送出去：排着的一句/ : /^停不下来，收掉了/);
      again.restart();
      const third = await host.open(`p:${agent}`, where);
      assert.equal(notes(third).at(-1), '重开了');
      assert.ok(logs.some(l => /退出/.test(l)), '退出记进日志');
    } finally { host.closeAll(); }
  });
}

test('额度用完说人话、带恢复时间；它自己在重试告诉你一次，不像卡住', async () => {
  const { s } = await open('claude');
  try {
    s.send('LIMIT');
    await until(() => s.phase === 'error', '出错');
    assert.match(s.snapshot().error, /^额度用完了，(今天|明天) \d+:\d\d 恢复$/);
    s.send('RETRY');
    await until(() => s.phase === 'done', '重试好了');
    assert.equal(notes(s).filter(t => t === '出错了，正在重试…').length, 1, '只说一次');
  } finally { s.close(); }
  const c = await open('codex');
  try {
    c.s.send('LIMIT');
    await until(() => c.s.phase === 'error', '出错');
    assert.match(c.s.snapshot().error, /^额度用完了，(今天|明天) \d+:\d\d 恢复$/);
    assert.ok(notes(c.s).includes('出错了，正在重试…'));
  } finally { c.s.close(); }
});

test('认不出的输出、消息记进日志，不打断对话', async () => {
  const { s, logs } = await open('claude');
  try {
    s.send('NOISE');
    await until(() => s.phase === 'done', '完');
    assert.equal(lastAi(s), '好了');
    assert.ok(logs.some(l => /不是 JSON 的输出：不是 JSON 的一行/.test(l)));
    assert.ok(logs.some(l => /认不出的消息 mystery/.test(l)));
  } finally { s.close(); }
});

test('错归成几种：额度、登录、模型、太忙、网络；认不出的照原话', () => {
  const now = new Date(2026, 11, 9, 10, 0).getTime();
  assert.equal(explainError('Claude AI usage limit reached|' + Math.floor(new Date(2026, 11, 9, 15, 5).getTime() / 1000), { now }), '额度用完了，今天 15:05 恢复');
  assert.equal(explainError("You've hit your limit · resets 5pm (America/Los_Angeles)", { now }), '额度用完了（恢复：5pm (America/Los_Angeles)）');
  assert.equal(explainError('quota exceeded', { now, resetAt: new Date(2026, 11, 10, 9, 0).getTime() }), '额度用完了，明天 9:00 恢复');
  assert.equal(explainError('Invalid API key · Please run /login', { agent: 'Claude' }), 'Claude 登录过期了，需要重新登录');
  assert.equal(explainError('HTTP 401 Unauthorized'), '登录过期了，需要重新登录');
  assert.equal(explainError('The model gpt-9 does not exist or you do not have access'), '这个模型用不了，换一个');
  assert.equal(explainError('API Error: 529 overloaded_error'), '服务太忙，稍后再试');
  assert.equal(explainError('fetch failed ECONNRESET'), '网络断了');
  assert.equal(explainError('别的什么错'), '别的什么错');
  assert.equal(whenText(new Date(2026, 11, 12, 8, 30).getTime(), now), '12月12日 8:30');
});

for (const [agent, gone, fresh] of [['claude', 'gone-12345678', 'fake-new'], ['codex', 'th-gone', 'th-new'], ['antigravity', 's-gone', 's-new']]) {
  test(`${agent}：要接的那段没了，新开一段、告诉你，新编号报出去（由自媒体服务记下）`, async () => {
    const natives = [];
    const { s, logs } = await open(agent, { options: { cwd: await dir(), resume: gone }, onNative: id => natives.push(id) });
    try {
      assert.equal(s.phase, 'idle');
      assert.match(notes(s).at(-1), /^原来那段对话(找不到了|接不上)，新开了一段$/);
      assert.ok(logs.some(l => l.includes(gone)), '记进日志');
      s.send('你好');
      await until(() => s.phase === 'done', '新开的能说话');
      assert.deepEqual(natives, [fresh]);
    } finally { s.close(); }
  });
}

test('收 Agent 时连它开的子进程一起收；上次留下的进程（记在本子上、命令对得上）下次启动时收掉', async () => {
  const { spawn } = await import('node:child_process');
  const { reapStale } = await import('../platform/agent/proc.mjs');
  const { writeFile } = await import('node:fs/promises');
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const { s } = await open('claude');
  let pid;
  try {
    s.send('CHILD');
    await until(() => s.phase === 'done', '开了子进程');
    pid = Number(lastAi(s).split(':')[1]);
    assert.ok(alive(pid));
  } finally { s.close(); }
  await until(() => !alive(pid), '子进程跟着收了');
  // 上次留下的：一个还活着的 sleep 记在本子上；另一个编号的命令对不上，不动
  const left = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  try {
    const book = path.join(await dir(), 'agent-pids.json');
    await writeFile(book, JSON.stringify({ [left.pid]: { cmd: 'sleep' }, [other.pid]: { cmd: 'codex' } }));
    assert.equal(reapStale(book), 1);
    await until(() => !alive(left.pid), '收掉了');
    assert.ok(alive(other.pid), '对不上的不动');
  } finally { for (const c of [left, other]) c.kill('SIGKILL'); }
});

test('命令行比测过的旧：开对话时说一句该升级了（每个 Agent 只查一次）；新的不说', async () => {
  const root = await dir();
  let asked = 0;
  const host = createAgentHost({ runtimeDir: root, drivers: DRIVERS, tune: { log: () => {} }, version: async agent => { asked++; return agent === 'claude' ? '0.9.0' : '99.0.0'; } });
  try {
    const a = await host.open('p:甲', { cwd: root, spec: { agent: 'claude' } });
    await until(() => /^Claude 命令行是 0\.9\.0，比自媒体测过的 .+ 旧，出问题先升级$/.test(notes(a).at(-1) || ''), '提示升级');
    const b = await host.open('p:乙', { cwd: root, spec: { agent: 'claude' } });
    await until(() => notes(b).length === 1, '另一段也说');
    const c = await host.open('p:丙', { cwd: root, spec: { agent: 'codex' } });
    await until(() => asked === 2, '查过 Codex 的版本');
    await new Promise(r => setImmediate(r));   // 查到版本后接着的那几步（都是排着的微任务）走完：不是等时间
    assert.deepEqual(notes(c), [], '新的不说');
    assert.equal(asked, 2, '每个 Agent 只查一次');
  } finally { host.closeAll(); }
});

test('同一个 Agent 里换模型强度：Claude 在底下重起接着同一段（页面不收），在干活时等这一轮完了；Codex、Antigravity 当场换', async () => {
  const { mkdtemp: mk, readFile } = await import('node:fs/promises');
  const { readFileSync } = await import('node:fs');
  const args = path.join(await mk(path.join(tmpdir(), 'retune-')), 'args.txt');
  const { createClaudeDriver } = await import('../platform/agent/drivers/claude.mjs');
  const { fakes, env } = await import('./fake-agents/drivers.mjs');
  const drivers = { claude: (o, e) => createClaudeDriver({ bin: path.join(fakes, 'claude.mjs'), env: { ...env, FAKE_ARGS: args }, ...o }, e) };
  const { s, seen } = await open('claude', { drivers, options: { cwd: await dir(), model: 'opus' } });
  try {
    s.send('你好');
    await until(() => s.phase === 'done', '第一轮');
    s.send('SLOW');
    await until(() => s.phase === 'run', '在干');
    assert.ok(s.retune({ model: 'sonnet', effort: 'low', label: 'Sonnet，强度低' }));
    assert.equal(notes(s).at(-1), '换成 Sonnet，强度低');
    // 在干活时换：只记下这一轮完了再换（retune 当场就定了，不起新进程），这一轮还在跑
    assert.equal(s.phase, 'run', '这一轮没被打断');
    assert.equal((await readFile(args, 'utf8')).trim().split('\n').length, 1, '在干活时不重起');
    s.interrupt();
    await until(() => s.phase === 'done', '这一轮完');
    let runs = [];
    await until(() => { runs = readFileSync(args, 'utf8').trim().split('\n'); return runs.length === 2; }, '这一轮完了重起');
    const argv = JSON.parse(runs[1]);
    assert.ok(argv.join(' ').includes('--model sonnet') && argv.join(' ').includes('--effort low'), '新的模型强度');
    assert.equal(argv[argv.indexOf('--resume') + 1], 'fake-new', '接着同一段');
    s.send('换了以后');
    await until(() => lastAi(s) === '收到：换了以后', '接着能说话');
    assert.ok(!seen.some(m => m.op === 'phase' && m.phase === 'gone'), '页面没收到关掉');
  } finally { s.close(); }
  for (const agent of ['codex', 'antigravity']) {
    const { s: t } = await open(agent);
    try {
      assert.ok(t.retune({ model: 'm2', effort: 'high' }));
      t.send('你好');
      await until(() => t.phase === 'done', `${agent} 当场换了接着说`);
    } finally { t.close(); }
  }
});
