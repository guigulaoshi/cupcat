#!/usr/bin/env node
// 测试用的假 Codex：照 codex app-server 的 JSON-RPC 说话（不带 jsonrpc 字段）
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const out = o => process.stdout.write(`${JSON.stringify(o)}\n`);
const note = (method, params) => out({ method, params });
const waiting = new Map();
let n = 100, thread = '', turns = 0;
const ask = (method, params) => new Promise(r => { const id = ++n; waiting.set(id, r); out({ id, method, params }); });
const said = text => note('item/completed', { threadId: thread, item: { type: 'agentMessage', text } });
// 一行一行处理、不排队：等回答的时候还要能读到回答
createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { const r = waiting.get(m.id); waiting.delete(m.id); r?.(m.error ? { error: m.error.message } : m.result); return; }
  const reply = result => out({ id: m.id, result });
  // 开、接线程时带的参数记进 FAKE_ARGS 指的文件
  if (process.env.FAKE_ARGS && /^thread\//.test(m.method)) appendFileSync(process.env.FAKE_ARGS, `${JSON.stringify(m.params)}\n`);
  if (m.method === 'initialize') reply({});
  else if (m.method === 'thread/list') reply({ data: [{ id: 'th-last' }] });
  else if (m.method === 'thread/resume' && m.params.threadId === 'th-gone') out({ id: m.id, error: { code: -32600, message: 'no rollout found for thread id th-gone' } });
  else if (m.method === 'thread/resume') { thread = m.params.threadId; reply({ thread: { id: thread, turns: [{ items: [{ type: 'userMessage', content: [{ type: 'text', text: '早先的话' }] }, { type: 'commandExecution', command: "/bin/zsh -lc 'ls'" }, { type: 'agentMessage', text: '早先的回答' }] }] } }); }
  else if (m.method === 'thread/start') { thread = 'th-new'; reply({ thread: { id: thread, turns: [] } }); }
  else if (m.method === 'turn/start') {
    // 跟真的一样，每一轮一个新编号
    const tu = `tu-${++turns}`;
    reply({ turn: { id: tu } });
    note('turn/started', { threadId: thread, turn: { id: tu } });
    const text = m.params.input[0].text;
    if (text.includes('PERM')) {
      const got = await ask('item/commandExecution/requestApproval', { threadId: thread, command: "/bin/zsh -lc 'rm x'" });
      said(`decision:${got.decision}`);
    } else if (text.includes('STRANGE')) {
      const got = await ask('item/tool/call', { threadId: thread, tool: 'paint', arguments: { color: 'red' } });
      said(`got:${JSON.stringify(got)}`);
    } else if (text.includes('DROP')) {
      // 问了不等回答就收了这一轮
      ask('item/tool/requestUserInput', { threadId: thread, questions: [{ id: 'q1', question: '红还是蓝？', options: [{ label: '红' }, { label: '蓝' }] }] });
    } else if (text.includes('LIMIT')) {
      note('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 7200 } } });
      note('error', { threadId: thread, error: { message: 'reconnecting', codexErrorInfo: 'other' }, willRetry: true });
      note('turn/completed', { threadId: thread, turn: { id: tu, error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } });
      return;
    } else { note('item/completed', { threadId: thread, item: { type: 'commandExecution', command: "/bin/zsh -lc 'echo hi'" } }); said(`收到：${text}`); }
    note('turn/completed', { threadId: thread, turn: { id: tu, error: null } });
  }
});
