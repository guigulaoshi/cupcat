import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseOf, SLOW_MS } from '../platform/agent/phase.mjs';

// 照 Claude 对话记录的样子造几行
const T = Date.parse('2026-12-08T10:00:00Z');
const at = s => new Date(T + s * 1000).toISOString();
const say = (s, text) => JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } });
const use = (s, id, name, input = {}) => JSON.stringify({ type: 'assistant', timestamp: at(s), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const result = (s, id, text) => JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const reply = (s, text = '好了') => JSON.stringify({ type: 'assistant', timestamp: at(s), message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const stop = s => JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', timestamp: at(s) });
const phase = (lines, s, opts = {}) => phaseOf(lines, { now: T + s * 1000, ...opts })?.phase;

test('Agent 在干嘛：这一轮没完是在干活；一条命令跑了好一阵还没回来是在等它；问了你问题是在等你；回完了是干完了', () => {
  const asked = [say(0, '把片头剪短')];
  assert.equal(phase(asked, 2), 'run', '刚说完话，它在想');
  const bash = [...asked, use(1, 't1', 'Bash', { description: '上传到 YouTube' })];
  assert.equal(phase(bash, 5), 'run', '命令刚开始跑');
  assert.deepEqual(phaseOf(bash, { now: T + 1000 + SLOW_MS + 1000 }), { phase: 'wait', tool: 'Bash', input: { description: '上传到 YouTube' }, since: T + 1000, open: true }, '跑了好一阵还没回来：在等它，不是等你');
  assert.equal(phase([...asked, use(1, 't1', 'Agent', { description: '查资料' })], 300), 'run', '子 Agent 在前台干活算它自己在干');
  assert.equal(phase([...bash, result(40, 't1', '传完了')], 41), 'run', '命令回来了，它接着干');
  assert.equal(phase([...bash, result(40, 't1', '传完了'), reply(45)], 400), 'done');
  assert.equal(phase([...bash, result(40, 't1', '传完了'), use(42, 'q1', 'AskUserQuestion', { questions: [] })], 400), 'ask', '问了你问题，停在那儿等你答');
  assert.equal(phase([...asked, use(1, 'p1', 'ExitPlanMode')], 400), 'ask', '等你批计划');
  assert.equal(phase([...bash, say(3, '[Request interrupted by user for tool use]')], 400), 'done', '你按了 Esc 打断');
  assert.equal(phase([...asked, use(1, 't2', 'Read'), result(2, 't2', 'x'), stop(3)], 400), 'done', '回合结束的记号');
  assert.equal(phaseOf(['不是 JSON', ''], { now: T }), null, '读不出来交给终端屏幕去猜');
});

test('Agent 在干嘛：这一轮完了但还挂着后台任务、定了时间回来，是在等别的东西；后台任务的通知来了、定的时间到了，又接着干', () => {
  const bg = [say(0, '导出成片'), use(1, 'b1', 'Bash', { description: '导出', run_in_background: true }), result(2, 'b1', 'Command running in background with ID: bxk2. Output is being written to: /tmp/x'), reply(3, '在导出，好了叫你')];
  assert.deepEqual(phaseOf(bg, { now: T + 600000 }), { phase: 'wait', tool: 'Bash', input: { description: '导出', run_in_background: true }, since: T + 2000, jobs: 1 });
  const back = [...bg, say(700, '<task-notification>\n<task-id>bxk2</task-id>\n<status>completed</status>\n</task-notification>')];
  assert.equal(phase(back, 701), 'run', '通知叫醒它');
  assert.equal(phase([...back, reply(710, '导出好了')], 800), 'done');
  const agent = [say(0, '查一下'), use(1, 'a1', 'Agent', { description: '查资料', run_in_background: true }), result(2, 'a1', 'Async agent launched successfully.\nagentId: a7f3c9 (internal ID)'), reply(3)];
  assert.equal(phase(agent, 100), 'wait', '派出去的子 Agent 在后台干');
  assert.equal(phase(agent, 100, { startedAt: T + 50000 }), 'done', '终端里的 Claude 重开过，以前的后台任务已经没了');
  const wake = [say(0, '/loop 盯着上传'), use(1, 'w1', 'ScheduleWakeup', { delaySeconds: 1200 }), result(2, 'w1', 'Next wakeup scheduled for 20:56:00 (in 1200s).'), reply(3)];
  assert.deepEqual(phaseOf(wake, { now: T + 60000 }), { phase: 'wait', tool: 'ScheduleWakeup', since: T + 3000, until: T + 2000 + 1200000 });
  assert.equal(phase([...wake, say(1203, '/loop 盯着上传')], 1204), 'run', '定的时间到了它回来');
  assert.equal(phase([...wake, say(1203, '/loop 盯着上传'), reply(1210)], 1300), 'done');
  const stopped = [...wake, say(100, '别盯了'), use(101, 'w2', 'ScheduleWakeup', { stop: true }), result(102, 'w2', 'Loop stopped.'), reply(103)];
  assert.equal(phase(stopped, 200), 'done', '停了定时');
});

test('Agent 在干嘛：普通命令输出里有“task id”不算后台任务；Claude 重开以前的定时、没答的问题不算；定的时间过了好久没回来也不算', () => {
  const grep = [say(0, '查一下'), use(1, 'g1', 'Bash', { command: 'tool --help' }), result(2, 'g1', 'usage: tool --task-id TASK_ID\nCommand running in background with ID: fake12'), reply(3)];
  assert.equal(phase(grep, 100), 'done', '前台命令的输出碰巧带这些字');
  const wake = [say(0, '/loop 盯着'), use(1, 'w1', 'ScheduleWakeup', { delaySeconds: 1200 }), result(2, 'w1', 'Next wakeup scheduled for 20:56:00 (in 1200s).'), reply(3)];
  assert.equal(phase(wake, 100, { startedAt: T + 50000 }), 'done', '定时以后 Claude 重开过');
  assert.equal(phase(wake, 1202 + 400), 'done', '定的时间过了五分钟多还没回来');
  const asked = [say(0, '你看呢'), use(1, 'q1', 'AskUserQuestion', { questions: [] })];
  assert.equal(phase(asked, 100), 'ask');
  assert.equal(phase(asked, 100, { startedAt: T + 50000 }), 'run', 'Claude 重开以前问的不算还在问');
});

test('Agent 在干嘛：Monitor、Workflow 开的后台任务也算在等', () => {
  const mon = [say(0, '盯着日志'), use(1, 'm1', 'Monitor', {}), result(2, 'm1', 'Monitor started (task bjcru6ba5, expires in 10m). You will be notified'), reply(3)];
  assert.equal(phase(mon, 100), 'wait');
  assert.equal(phase([...mon, say(200, '<task-notification><task-id>bjcru6ba5</task-id><status>completed</status></task-notification>'), reply(201)], 300), 'done');
  const wf = [say(0, '跑一遍'), use(1, 'f1', 'Workflow', {}), result(2, 'f1', 'Workflow started. Task ID: wb6bsfcoj'), reply(3)];
  assert.equal(phase(wf, 100), 'wait');
});
