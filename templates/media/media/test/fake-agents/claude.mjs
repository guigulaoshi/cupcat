#!/usr/bin/env node
// 测试用的假 Claude：照 claude -p --input-format stream-json 的样子说话。启动参数记进 FAKE_ARGS 指的文件。
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
if (process.env.FAKE_ARGS) appendFileSync(process.env.FAKE_ARGS, `${JSON.stringify(process.argv.slice(2))}\n`);
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : ''; };
const sid = arg('--resume') || arg('--session-id') || 'fake-new';
// 要接的那段没有了：像真的一样报错退出
if (/^gone-/.test(arg('--resume'))) { process.stderr.write(`No conversation found with session ID: ${arg('--resume')}\n`); process.exit(1); }
const out = o => process.stdout.write(`${JSON.stringify(o)}\n`);
const waiting = new Map();
let n = 0, slow = false;
const ask = request => new Promise(r => { const id = `req-${++n}`; waiting.set(id, r); out({ type: 'control_request', request_id: id, request }); });
const say = text => out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
const done = () => out({ type: 'result', subtype: 'success', is_error: false, result: '' });
// 一行一行处理、不排队：等回答的时候还要能读到回答
createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') { out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }); out({ type: 'system', subtype: 'init', session_id: sid }); return; }
  if (m.type === 'control_request' && m.request.subtype === 'interrupt' && slow) { slow = false; out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }); return; }
  if (m.type === 'control_request' && m.request.subtype === 'interrupt') { for (const [id, r] of waiting) { waiting.delete(id); out({ type: 'control_cancel_request', request_id: id }); r(null); } return; }
  if (m.type === 'control_response') { const r = waiting.get(m.response.request_id); waiting.delete(m.response.request_id); r?.(m.response.subtype === 'error' ? { error: m.response.error } : m.response.response); return; }
  if (m.type !== 'user') return;
  const text = m.message.content;
  if (text.includes('ASK')) {
    out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }] } });
    const got = await ask({ subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: '红还是蓝？', header: '颜色', multiSelect: false, options: [{ label: '红', description: '' }, { label: '蓝', description: '' }] }] } });
    say(`答：${got ? JSON.stringify(got.updatedInput.answers) : '取消'}`); done(); return;
  }
  if (text.includes('PERM')) {
    out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls', description: '列文件' } }] } });
    const got = await ask({ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls', description: '列文件' }, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] });
    say(`behavior:${got?.behavior || '取消'}${got?.updatedPermissions ? ':always' : ''}`); done(); return;
  }
  if (text.includes('HANG')) return;
  // 开一个子进程（像它跑的命令），说出子进程编号
  if (text.includes('CHILD')) { const { spawn } = await import('node:child_process'); const c = spawn('sleep', ['60'], { stdio: 'ignore' }); say(`pid:${c.pid}`); done(); return; }
  // 一直干、不出声；停下时像真的一样回一个 error_during_execution
  if (text.includes('SLOW')) { slow = true; return; }
  if (text.includes('STRANGE')) { const got = await ask({ subtype: 'elicitation', message: '填个名字' }); say(`got:${JSON.stringify(got)}`); done(); return; }
  if (text.includes('LIMIT')) { out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600 } }); out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your usage limit" }); return; }
  if (text.includes('RETRY')) { out({ type: 'system', subtype: 'api_retry', attempt: 1, error: 'overloaded_error' }); out({ type: 'system', subtype: 'api_retry', attempt: 2, error: 'overloaded_error' }); say('好了'); done(); return; }
  if (text.includes('NOISE')) { process.stdout.write('不是 JSON 的一行\n'); out({ type: 'mystery', x: 1 }); say('好了'); done(); return; }
  say(`收到：${text}`); done();
});
