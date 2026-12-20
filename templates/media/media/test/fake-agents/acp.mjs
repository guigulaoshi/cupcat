#!/usr/bin/env node
// 测试用的假 ACP Agent：照 Agent Client Protocol 说话
import { createInterface } from 'node:readline';
const out = o => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
const chunk = (sessionId, kind, text) => update(sessionId, { sessionUpdate: kind, content: { type: 'text', text } });
const waiting = new Map();
let n = 100;
const ask = (method, params) => new Promise(r => { const id = ++n; waiting.set(id, r); out({ id, method, params }); });
// 一行一行处理、不排队：等回答的时候还要能读到回答
createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { const r = waiting.get(m.id); waiting.delete(m.id); r?.(m.error ? { error: m.error.message } : m.result); return; }
  const reply = result => out({ id: m.id, result });
  if (m.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
  // 跟 agy 一样，报回来的目录是网址编码过的
  else if (m.method === 'session/list') reply({ sessions: [{ sessionId: 's-other', cwd: '/别处', updatedAt: '2027' }, { sessionId: 's-old', cwd: encodeURI(m.params.cwd).replace(/-/g, '%2D'), updatedAt: '2026' }] });
  else if (m.method === 'session/load' && m.params.sessionId === 's-gone') out({ id: m.id, error: { code: -32002, message: 'Resource not found' } });
  else if (m.method === 'session/load') { const s = m.params.sessionId; chunk(s, 'user_message_chunk', '早先的话'); chunk(s, 'agent_message_chunk', '早先'); chunk(s, 'agent_message_chunk', '的回答'); reply(null); }
  else if (m.method === 'session/new') reply({ sessionId: 's-new' });
  else if (m.method === 'session/set_model') reply({});
  else if (m.method === 'session/prompt') {
    const s = m.params.sessionId, text = m.params.prompt[0].text;
    if (text.includes('PERM')) {
      update(s, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'rm x', kind: 'execute', status: 'pending' });
      const got = await ask('session/request_permission', { sessionId: s, toolCall: { toolCallId: 't1', title: 'rm x' }, options: [{ optionId: 'ok', name: '允许', kind: 'allow_once' }, { optionId: 'no', name: '拒绝', kind: 'reject_once' }] });
      chunk(s, 'agent_message_chunk', `选了 ${got.outcome.optionId || got.outcome.outcome}`);
    } else if (text.includes('STRANGE')) {
      const got = await ask('session/elicitation', { sessionId: s, message: '填个名字' });
      chunk(s, 'agent_message_chunk', `got:${JSON.stringify(got)}`);
    } else if (text.includes('HANG')) {
      // 不回、停下也不理
      return;
    } else { chunk(s, 'agent_message_chunk', '收到：'); chunk(s, 'agent_message_chunk', text); }
    reply({ stopReason: 'end_turn' });
  }
});
