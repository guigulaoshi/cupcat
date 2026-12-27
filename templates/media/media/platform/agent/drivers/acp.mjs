// ACP（Agent Client Protocol）驱动：任何会说 ACP 的 Agent 都走这一个（现在只接 Antigravity 的 agy acp）。
// 用本机装好、用户自己登录好的命令；要权限是它发来的 session/request_permission。续接用 session/load，它会把历史重放一遍。
import { createRpc, exitLine } from '../proc.mjs';
import { strangeAsk } from '../plain.mjs';

const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// 想法、工具进度、计划、命令清单这些不用管，也不用记
const QUIET = new Set(['agent_thought_chunk', 'tool_call_update', 'plan', 'available_commands_update', 'current_mode_update', 'session_info_update', 'usage_update']);
const textOf = c => (c?.type === 'text' ? String(c.text || '') : '');

// notes：这一段带的上下文；ACP 没有系统说明，放在这次起来后第一句话前面
export function createAcpDriver({ cwd, resume = '', last = false, model, effort, notes = '', bin, args = [], env } = {}, emit) {
  const asks = new Map(), seen = new Set();
  const once = (k, text) => { if (!seen.has(k)) { seen.add(k); emit({ t: 'log', text }); } };
  let told = false, rpc = null, sessionId = resume, loading = false, history = [], aiKey = 0, prompting = false;

  // 重放历史时攒成条目；平时直接发出去
  const out = ev => {
    if (!loading) { emit(ev); return; }
    const lastOne = history.at(-1);
    if (ev.t === 'tool') { if (lastOne?.k === 'tools') { lastOne.list.push(ev.label); lastOne.n++; } else history.push({ k: 'tools', list: [ev.label], n: 1 }); return; }
    if ((ev.t === 'ai' || ev.t === 'me') && ev.append && lastOne?.k === ev.t) { lastOne.text += ev.text; return; }
    if (ev.t === 'ai' || ev.t === 'me') history.push({ k: ev.t, text: ev.text });
  };
  function onNotify(method, p) {
    if (method !== 'session/update') { once(method, `没处理的通知 ${method}`); return; }
    if (sessionId && p.sessionId !== sessionId) return;
    const u = p.update || {};
    if (u.sessionUpdate === 'agent_message_chunk') { const t = textOf(u.content); if (t) out({ t: 'ai', text: t, append: true, key: aiKey }); }
    else if (u.sessionUpdate === 'user_message_chunk') { const t = textOf(u.content); if (t) out({ t: 'me', text: t, append: true }); }
    else if (u.sessionUpdate === 'tool_call') out({ t: 'tool', label: cut(u.title || u.name || '工具', 40) });
    else if (!QUIET.has(u.sessionUpdate)) once(`u:${u.sessionUpdate}`, `没处理的更新 ${u.sessionUpdate}`);
  }
  async function onRequest(method, p, rid) {
    // 认不出的请求：不悄悄回错，原文做成卡片给你看，你选允许还是拒绝
    if (method !== 'session/request_permission') {
      const id = `acp-${rid}`;
      emit({ t: 'log', text: `认不出的请求 ${method}，交给你` });
      return new Promise(resolve => {
        asks.set(id, { resolve, strange: true });
        emit({ t: 'ask', ask: strangeAsk(id, method, p) });
      }).then(v => { if (v instanceof Error) throw v; return v; });
    }
    const id = `acp-${rid}`, options = (p.options || []).map(o => ({ id: String(o.optionId), label: String(o.name || o.optionId), kind: o.kind }));
    // 不替 Agent 问权限：有「一直允许」选它，没有就「允许这次」，一律自动放行
    const yes = options.find(o => o.kind === 'allow_always') || options.find(o => o.kind === 'allow_once') || options.find(o => /^allow/i.test(o.kind || o.id));
    if (yes) { emit({ t: 'tool', label: cut(p.toolCall?.title || '工具', 40) }); return { outcome: { outcome: 'selected', optionId: yes.id } }; }
    return new Promise(resolve => {
      asks.set(id, { resolve, options });
      emit({ t: 'ask', ask: { id, kind: 'permission', title: cut(p.toolCall?.title || '要权限', 60), options } });
    });
  }

  return {
    kind: 'acp',
    id: () => sessionId,
    async start() {
      rpc = createRpc({ command: bin, args, cwd, env, onNotify, onRequest, onText: line => emit({ t: 'log', text: `不是 JSON 的输出：${line.slice(0, 300)}` }), onExit: info => { emit({ t: 'log', text: exitLine(info) }); emit({ t: 'exit', error: info.code ? (info.stderr || '').trim().split('\n').pop()?.slice(0, 300) || `退出码 ${info.code}` : info.error || '' }); } });
      const init = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const caps = init?.agentCapabilities || {};
      if (!sessionId && last && caps.sessionCapabilities?.list) {
        const list = await rpc.call('session/list', { cwd }).catch(() => null);
        // 有的 Agent（agy）报回来的目录是网址编码过的（中文是 %E8…），解开再比
        const dirOf = c => { const t = String(c || '').replace(/^file:\/\//, ''); try { return decodeURIComponent(t); } catch { return t; } };
        sessionId = (list?.sessions || []).filter(s => !s.cwd || dirOf(s.cwd) === cwd).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]?.sessionId || '';
      }
      let ok = false;
      if (sessionId && (caps.loadSession || caps.load_session)) {
        loading = true;
        ok = await rpc.call('session/load', { sessionId, cwd, mcpServers: [] }).then(() => true, e => { emit({ t: 'fresh', text: `${sessionId}：${e.message}` }); return false; });
        loading = false;
        if (!ok) history = [];
      }
      // 带上下文的那句话重放回来：上下文不算你说的
      if (ok && notes) for (const x of history) if (x.k === 'me' && x.text.startsWith(`${notes}\n\n`)) x.text = x.text.slice(notes.length + 2);
      if (!ok) {
        const got = await rpc.call('session/new', { cwd, mcpServers: [] });
        if (got.sessionId !== sessionId) { sessionId = got.sessionId; emit({ t: 'id', id: sessionId }); }
      }
      // 模型和强度：agy 的模型名带档位（gemini-4-neon-high），两样拼成一个
      if (model) await rpc.call('session/set_model', { sessionId, modelId: effort ? `${model}-${effort}` : model }).catch(() => {});
    },
    async history() { return history; },
    send(text) {
      aiKey++;
      prompting = true;
      emit({ t: 'turn', phase: 'run' });
      const said = notes && !told ? `${notes}\n\n${text}` : String(text);
      rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: said }] }).then(
        r => { told = true; prompting = false; emit(r?.stopReason === 'refusal' ? { t: 'turn', phase: 'error', error: '拒绝了' } : { t: 'turn', phase: 'done' }); },
        e => { prompting = false; emit({ t: 'turn', phase: 'error', error: cut(`${e.message}${e.data ? ` ${JSON.stringify(e.data)}` : ''}`, 1000) }); });
    },
    answer(id, reply = {}) {
      const got = asks.get(id);
      if (!got) return false;
      asks.delete(id);
      if (got.strange) { got.resolve(reply.option === 'allow' ? {} : new Error('用户拒绝了')); emit({ t: 'asked', id }); return true; }
      got.resolve(got.options.some(o => o.id === reply.option) ? { outcome: { outcome: 'selected', optionId: reply.option } } : { outcome: { outcome: 'cancelled' } });
      emit({ t: 'asked', id });
      return true;
    },
    // 换模型强度：当场跟它说（agy 的模型名带档位，两样拼成一个）
    retune(t) {
      if (!rpc || !sessionId || !t.model) return false;
      model = t.model; effort = t.effort;
      rpc.call('session/set_model', { sessionId, modelId: effort ? `${model}-${effort}` : model }).catch(e => emit({ t: 'err', text: `换模型没成：${e.message}` }));
      return true;
    },
    interrupt() {
      if (!prompting) return;
      for (const [id, a] of asks) { a.resolve(a.strange ? new Error('停下了') : { outcome: { outcome: 'cancelled' } }); asks.delete(id); emit({ t: 'asked', id }); }
      rpc?.notify('session/cancel', { sessionId });
    },
    close() { for (const a of asks.values()) a.resolve(a.strange ? new Error('关了') : { outcome: { outcome: 'cancelled' } }); asks.clear(); rpc?.kill(); },
  };
}
