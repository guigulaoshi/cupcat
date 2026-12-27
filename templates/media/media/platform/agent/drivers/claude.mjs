// Claude Code 驱动：用本机装好、用户自己登录好的 claude，以打印模式加 stream-json 双向说话（官方 Agent SDK 也是这么起它的）。
// 不经手登录、不碰令牌。提问（AskUserQuestion）、批计划（ExitPlanMode）、要不要允许某个工具都经 --permission-prompt-tool=stdio 交给我们回答。
// 历史从 Claude 自己存的对话记录（~/.claude/projects/…/<会话>.jsonl）尾部读。
import { loginEnv } from '../login-env.mjs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { splitCommand, tuneFlags } from '../agents.mjs';
import { logDirName, parseLog, readTail, toolLabel } from '../transcript.mjs';
import { exitLine, spawnLines } from '../proc.mjs';
import { strangeAsk } from '../plain.mjs';

const QUIET = /^(TodoWrite|ToolSearch|AskUserQuestion|ExitPlanMode|mcp__ccd_turn__|mcp__ccd_session__mark_chapter)/;
const HISTORY_BYTES = 1.5e6;
// 认得、但不用管的消息
const SKIP = new Set(['user', 'stream_event', 'keep_alive', 'tool_progress', 'auth_status']);

// 这段对话的记录文件：按目录找，找不到就在各目录里找同名的
export async function claudeLog(id, cwd, root = path.join((process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')), 'projects')) {
  if (!/^[\w-]{8,80}$/.test(String(id || ''))) return '';
  const tryFile = async f => ((await stat(f).catch(() => null))?.isFile() ? f : '');
  try { const f = await tryFile(path.join(root, logDirName(await realpath(cwd)), `${id}.jsonl`)); if (f) return f; } catch { /* 目录没了 */ }
  for (const d of await readdir(root).catch(() => [])) { const f = await tryFile(path.join(root, d, `${id}.jsonl`)); if (f) return f; }
  return '';
}

// 问题的回答：{ answers: [[选的…], …] } 按问题次序；Claude 要的是 { 问题原文: 选的（多选用逗号连） }
const answersFor = (questions, answers) => Object.fromEntries(questions.map((q, i) => [q.question, (answers?.[i] || []).join(', ')]));

// notes：这一段带的上下文（platform/agent/context.mjs），放进系统说明末尾（--append-system-prompt），接回原来那段时也带
export function createClaudeDriver({ cwd, resume = '', last = false, sessionId = '', model, effort, context, notes = '', bin = 'claude', env, logRoot } = {}, emit) {
  const flags = splitCommand(tuneFlags('claude', { model, effort, context }));
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool=stdio', ...flags];
  if (notes) args.push('--append-system-prompt', notes);
  if (resume) args.push('--resume', resume);
  else if (sessionId) args.push('--session-id', sessionId);
  else if (last) args.push('--continue');
  const asks = new Map(), unknown = new Set();
  let proc = null, nativeId = resume || sessionId, ready = null, initId = 0;

  function onMessage(m) {
    if (m.type === 'system' && m.subtype === 'init') { if (m.session_id && m.session_id !== nativeId) { nativeId = m.session_id; emit({ t: 'id', id: nativeId }); } return; }
    if (m.type === 'control_response') { if (m.response?.request_id === initId) ready?.resolve(); return; }
    if (m.type === 'control_cancel_request') { if (asks.delete(m.request_id)) emit({ t: 'asked', id: m.request_id }); return; }
    if (m.type === 'control_request') return onRequest(m);
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      for (const b of m.message?.content || []) {
        if (b.type === 'text' && String(b.text || '').trim()) emit({ t: 'ai', text: String(b.text).trim() });
        else if (b.type === 'tool_use' && !QUIET.test(b.name)) emit({ t: 'tool', label: toolLabel(b.name, b.input) });
      }
      return;
    }
    // 额度：记下什么时候恢复，额度用完报错时说
    if (m.type === 'rate_limit_event') { const at = Number(m.rate_limit_info?.resetsAt || 0); if (at && m.rate_limit_info?.status !== 'allowed') emit({ t: 'limit', resetAt: at * 1000 }); return; }
    // 它自己在重试（接口出错、太忙）：告诉你在重试，不是卡住
    if (m.type === 'system' && /retry/i.test(m.subtype || '')) { emit({ t: 'retry', text: String(m.error || m.error_status || m.subtype) }); return; }
    if (m.type === 'result') {
      for (const id of [...asks.keys()]) { asks.delete(id); emit({ t: 'asked', id }); }
      // 额度用完、接口出错时它报的是 subtype success 加 is_error，也算出错
      emit(m.is_error ? { t: 'turn', phase: 'error', error: String(m.result || m.subtype || '出错了').slice(0, 1000) } : { t: 'turn', phase: 'done' });
      return;
    }
    // 认不出的：记进日志（每种记一次），不影响对话
    const kind = `${m.type}${m.subtype ? `/${m.subtype}` : ''}`;
    if (m.type !== 'system' && !SKIP.has(m.type) && !unknown.has(kind)) { unknown.add(kind); emit({ t: 'log', text: `认不出的消息 ${kind}：${JSON.stringify(m).slice(0, 200)}` }); }
  }
  function onRequest(m) {
    const r = m.request || {}, id = m.request_id;
    const input = r.input || {};
    let ask;
    // 认不出的请求、没有问题的提问：不悄悄回错，原文做成卡片给你看
    if (r.subtype !== 'can_use_tool' || (r.tool_name === 'AskUserQuestion' && !(input.questions || []).length)) {
      emit({ t: 'log', text: `认不出的请求 ${r.subtype}${r.tool_name ? `/${r.tool_name}` : ''}，交给你` });
      ask = strangeAsk(id, r.subtype === 'can_use_tool' ? r.tool_name : r.subtype, r);
      asks.set(id, { r, ask, strange: true });
      emit({ t: 'ask', ask });
      return;
    }
    if (r.tool_name === 'AskUserQuestion') {
      ask = { id, kind: 'question', questions: (input.questions || []).map(q => ({ q: String(q.question || ''), header: String(q.header || ''), multi: !!q.multiSelect, options: (q.options || []).map(o => ({ label: String(o.label || ''), desc: String(o.description || '') })) })) };
    } else if (r.tool_name === 'ExitPlanMode') {
      ask = { id, kind: 'plan', title: '批计划', text: String(input.plan || ''), options: [{ id: 'allow', label: '批准' }, { id: 'deny', label: '再想想' }] };
    } else {
      // 不替 Agent 问权限：别的工具一律自动放行
      proc.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'allow', updatedInput: input } } });
      return;
    }
    asks.set(id, { r, ask });
    emit({ t: 'ask', ask });
  }

  return {
    kind: 'claude',
    id: () => nativeId,
    async start() {
      ready = Promise.withResolvers();
      proc = spawnLines(bin, args, {
        cwd, env: env && loginEnv(env), onMessage,
        onText: line => emit({ t: 'log', text: `不是 JSON 的输出：${line.slice(0, 300)}` }),
        onExit: info => {
          emit({ t: 'log', text: exitLine(info) });
          ready.reject(new Error(info.error || info.stderr?.trim().split('\n').pop() || 'Claude 起不来'));
          emit({ t: 'exit', error: info.code ? (info.stderr || '').trim().split('\n').pop()?.slice(0, 300) || `退出码 ${info.code}` : info.error || '' });
        },
      });
      initId = `init-${Date.now()}`;
      proc.write({ type: 'control_request', request_id: initId, request: { subtype: 'initialize' } });
      await ready.promise;
    },
    async history() {
      const file = nativeId ? await claudeLog(nativeId, cwd, logRoot) : '';
      if (!file) return [];
      const size = (await stat(file)).size;
      return parseLog((await readTail(file, size, HISTORY_BYTES)).lines).filter(x => !(x.k === 'ask' && !x.done));
    },
    send(text) { proc.write({ type: 'user', message: { role: 'user', content: String(text) }, parent_tool_use_id: null }); emit({ t: 'turn', phase: 'run' }); },
    answer(id, reply = {}) {
      const got = asks.get(id);
      if (!got) return false;
      asks.delete(id);
      const { r } = got;
      let response;
      if (got.strange) {
        proc.write({ type: 'control_response', response: reply.option === 'allow' ? { subtype: 'success', request_id: id, response: r.subtype === 'can_use_tool' ? { behavior: 'allow', updatedInput: r.input || {} } : {} } : { subtype: 'error', request_id: id, error: '用户拒绝了' } });
        emit({ t: 'asked', id });
        return true;
      }
      if (r.tool_name === 'AskUserQuestion') response = { behavior: 'allow', updatedInput: { ...r.input, answers: answersFor(r.input.questions || [], reply.answers) } };
      else if (reply.option === 'deny') response = { behavior: 'deny', message: reply.note ? String(reply.note) : '用户没允许' };
      else response = { behavior: 'allow', updatedInput: r.input, ...(reply.option === 'always' && r.permission_suggestions ? { updatedPermissions: r.permission_suggestions } : {}) };
      proc.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
      emit({ t: 'asked', id });
      return true;
    },
    interrupt() { proc?.write({ type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } }); },
    close() { proc?.kill(); },
  };
}
