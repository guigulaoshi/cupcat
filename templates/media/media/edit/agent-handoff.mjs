// 剪辑页里换 Agent、换模型：两处换——剪辑页这一段自己选（/api/edit/model，记进库，以后这一段就用它，同时成为默认）；
// 每一段：换的是 Agent（Claude ↔ Codex ↔ Antigravity）就写一份交接稿（platform/agent/handoff.mjs），新 Agent 先读它；
// 原来那个 Agent 的会话停放（记下它的会话编号），以后换回它时接着那一段，交接稿只写中间别人做的那一截。
// 读对话：对话方式的从终端服务要整段（/api/agent/snapshot，哪个 Agent 都行）；终端方式的 Claude 读 ~/.claude/projects，Codex 读 ~/.codex/sessions，别的读不到就只说读不到。
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { changesCommand, claudeDefaultModel } from '../platform/agent/agents.mjs';
import { createUsage } from '../platform/agent/usage.mjs';
import { HISTORY_CHARS, LEVELS, NATIVE, RESUMABLE, after, backPrompt, claudeWork, codexWork, cut, handoffCommand, handoffPrompt, handoffText, itemsWork, latestCodex, transcript, work } from '../platform/agent/handoff.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// agents：createAgents 造的；chat：createEditChat 造的（term、ensure、logFor）；edit：createEditProjects 造的（resolve、find、setHandoff、doneHandoff、parkedOf）
export function createAgentHandoff({ agents, chat, edit, dir, codexRoot, wait = 1500, usage = createUsage() }) {
  // 一个会话现在这段对话：读出来的东西和它在底下那个 Agent 里的会话编号（按换之前的 Agent 读）
  async function read(s, from) {
    const where = await edit.resolve(s.id);
    const cwd = where?.cwd || '';
    if (s.kind === 'chat') {
      const r = await chat.term('agent/snapshot', { id: s.id }).catch(() => null);
      const j = r?.ok ? await r.json() : null;
      return { cwd, native: j?.native || s.native || '', ...itemsWork(j?.items) };
    }
    if (!where) return { cwd, native: '', ...work() };
    if (from === 'claude') {
      const f = await chat.logFor(s.id);
      return { cwd, native: f ? path.basename(f, '.jsonl') : '', ...claudeWork(f ? await readFile(f, 'utf8').catch(() => '') : '') };
    }
    if (from === 'codex') { const w = codexWork(await latestCodex(cwd, codexRoot)); return { ...w, cwd, native: w.id }; }
    return { cwd, native: '', ...work() };
  }
  async function open() {
    const r = await chat.term('sessions').catch(() => null);
    return r?.ok ? ((await r.json()).sessions || []).map(s => ({ ...s, kind: s.kind || 'term' })) : [];
  }
  // 把一段对话从 before 交给 shell：写交接稿（新 Agent 以前停放过这一条就接回那一段，只写它不在的这一截），记下接手的命令
  async function handOver({ id, kind, phase }, item, w, before, shell, fromName, toName) {
    const park = (await edit.parkedOf?.(id)) || {};
    await mkdir(dir, { recursive: true });
    const base = path.join(dir, `${id.replace(/[^\w.-]/g, '_')}-${Date.now()}`), file = `${base}.md`, history = `${base}.history.md`;
    // 真接得上才算：自己改过命令的起的是新会话；终端方式只有 Claude、Codex 能按编号接
    const held = park.parked?.[shell.id];
    let back = NATIVE.test(held?.id || '') && !shell.custom && (kind === 'chat' || RESUMABLE.has(shell.id)) ? held.id : '';
    if (back && kind !== 'chat' && !handoffCommand(shell, file, '', back).includes(back)) back = '';
    const part = back ? after(w, held.at || 0) : w;
    // 它自己被换走时写的那份不算（时间和停放时间一样）
    const earlier = back ? (park.trail || []).filter(t => t.at > (held.at || 0)).map(t => t.file) : [];
    const all = transcript(part.turns, fromName, HISTORY_CHARS);
    if (part.turns.length) await writeFile(history, `# ${item?.title || item?.project} · 和 ${fromName} 的全部原话\n\n${all.text}\n`);
    await writeFile(file, handoffText({ from: fromName, to: toName, project: item?.title || item?.project, cwd: w.cwd, turns: part.turns, files: part.files, commands: part.commands, history, back: !!back, earlier, cut: phase === 'run' || phase === 'ask' }));
    const cli = shell.id === 'claude' && !back ? randomUUID() : '';
    await edit.setHandoff(id, { to: shell.id, command: handoffCommand(shell, file, cli, back), prompt: back ? backPrompt(file) : handoffPrompt(file), cli, file, resume: back, park: { agent: before.id, native: NATIVE.test(w.native || '') ? w.native : '' } });
  }
  // 收掉这一段，照库里记的（新 Agent、交接、模型强度）再开
  async function reopen(id, handed) {
    await chat.term('close', { method: 'POST', id }).catch(() => null);
    await sleep(wait);
    const ok = await chat.ensure(id, true);
    if (handed) await edit.doneHandoff(id);
    if (!ok.ok) throw new Error(ok.error || `开不起来（${ok.status}）`);
  }
  const nameOf = async id => ((await agents.names()).find(a => a.id === id) || {}).name || id;
  // 一段对话现在用的 Agent（这一段自己选的，没选跟默认）
  const shellOf = async id => agents.shell(await edit.ownAgent(id), await edit.ownTunes(id));
  // 只换这一段对话的 Agent：回 { agent: 现在用的, moved: 交接了没有 }
  async function move(id, to) {
    const item = await edit.find(id, { exact: true });
    if (!item) throw new Error('清单里没有这一条');
    if (!(await agents.names()).some(a => a.id === to)) throw new Error('没有这个 Agent');
    const before = await shellOf(id);
    if (before.id === to) { await edit.setAgent(id, to); return { agent: to, moved: false }; }
    const s = (await open()).find(x => x.id === id) || { id, kind: 'chat' };
    // 换之前先把对话读出来（读法跟着原来的 Agent）
    const w = await read(s, before.id).catch(() => ({ cwd: '', native: '', ...work() }));
    await edit.setAgent(id, to);
    await handOver(s, item, w, before, await shellOf(id), await nameOf(before.id), await nameOf(to));
    await reopen(id, true);
    return { agent: to, moved: true };
  }
  // 只换这一段的模型、强度（Agent 不变）：记进库，收掉照原来那段接着开；回 { agent, tune }
  async function retune(id, want) {
    if (!(await edit.find(id, { exact: true }))) throw new Error('清单里没有这一条');
    const agent = (await shellOf(id)).id, { models } = await agents.choices(agent);
    const model = String(want.model || ''), known = models.find(m => m.id === model);
    if (model && models.length && !known) throw new Error('没有这个模型');
    // 这个模型不能选的强度不给（agy 给了对不上会报错）
    const effort = known && !known.efforts.includes(want.effort) ? '' : String(want.effort || '');
    await edit.setTune(id, agent, { model, effort });
    await reopen(id, false);
    return { agent, tune: { model, effort } };
  }
  // 存设置并把开着的会话换过去（自己选了别的 Agent 的那几段不跟着换）：回 { agents: 存好的设置, moved: [交给新 Agent 的], restarted: [按新设置重开的], failed: [{ id, error }] }
  async function save(patch) {
    const before = await agents.shell(), list = [];
    for (const s of await open()) { const mine = await edit.ownAgent?.(s.id); if (!mine || mine === before.id) list.push({ ...s, mine: !!mine }); }
    // 换 Agent 前先把对话读出来（读法跟着原来的 Agent）
    const got = new Map();
    const next = await agents.preview(patch), changed = next.id !== before.id, tuned = !changed && (next.start !== before.start || next.resume !== before.resume);
    if (changed) for (const s of list) if (!s.mine) got.set(s.id, await read(s, before.id).catch(() => ({ cwd: '', native: '', ...work() })));
    const saved = await agents.save(patch);
    const moved = [], restarted = [], failed = [];
    if (!changed && !tuned) return { agents: saved, moved, restarted, failed };
    const shell = await agents.shell(), fromName = (saved.agents.find(a => a.id === before.id) || {}).name || before.id, toName = (saved.agents.find(a => a.id === shell.id) || {}).name || shell.id;
    for (const s of list) {
      const { id } = s;
      // 自己选了原来那个 Agent 的：默认换了它不跟着换，只有调了它的模型、强度才重开
      if (changed && s.mine) continue;
      try {
        // 终端服务里还开着、清单里已经没有这个编号的（本地目录清掉以后这一条换了编号）：关掉就行，不重开
        const item = await edit.find(id);
        if (!item) { await chat.term('close', { method: 'POST', id }).catch(() => null); continue; }
        if (changed) await handOver(s, item, got.get(id), before, shell, fromName, toName);
        await reopen(id, changed);
        (changed ? moved : restarted).push(id);
      } catch (e) { failed.push({ id, error: String(e.message || e).slice(0, 200) }); }
    }
    return { agents: saved, moved, restarted, failed };
  }
  // 先选 Agent、再选它下面的模型：各个 Agent 能用的模型列成一张清单（按 Agent 分组）。回 [{ agent, group: Agent 名字, model, name, efforts }]
  async function catalog() {
    const out = [];
    for (const a of await agents.names()) {
      const { models, efforts } = await agents.choices(a.id);
      for (const m of models) {
        const name = a.id === 'claude' && /^[a-z]+$/.test(m.id) ? `${m.id[0].toUpperCase()}${m.id.slice(1)}` : m.name || m.id;
        out.push({ agent: a.id, group: a.name || a.id, model: m.id, name, efforts: Array.isArray(m.efforts) ? m.efforts : efforts || [] });
      }
    }
    return out;
  }
  // 这一段现在用的模型：自己选过的，没选跟设置；Claude 没写模型的照 Claude 自己设置里的
  async function current(id) {
    const shell = await shellOf(id);
    let model = shell.tune?.model || '';
    if (!model && shell.id === 'claude') model = claudeDefaultModel().replace(/\[1m\]$/, '');
    return { agent: shell.id, model, effort: shell.tune?.effort || '' };
  }
  // 手动选的就是以后的默认（新开的对话、后台一次性的活都用它）。换默认之前，开着的、没自己选过的几段钉在原来的默认上，不跟着换
  async function makeDefault(agent, model, effort) {
    const was = await agents.shell(), wasTune = { model: was.tune?.model || '', effort: was.tune?.effort || '' };
    if (was.id === agent && wasTune.model === model && wasTune.effort === effort) return;
    for (const s of await open()) {
      if (await edit.ownAgent?.(s.id)) continue;
      await edit.setAgent(s.id, was.id);
      await edit.setTune(s.id, was.id, wasTune);
    }
    await agents.save({ current: agent, tune: { [agent]: { model, effort } } });
  }
  // 选 Agent、模型、强度：同一个 Agent 的收掉照原来那段接着开；换了 Agent 的走交接（见 move）
  async function choose(id, want) {
    if (!(await edit.find(id, { exact: true }))) throw new Error('清单里没有这一条');
    const entry = (await catalog()).find(m => m.agent === want.agent && m.model === want.model);
    if (!entry) throw new Error('没有这个模型');
    const effort = entry.efforts.includes(want.effort) ? want.effort : '';
    const before = (await shellOf(id)).id;
    await makeDefault(entry.agent, entry.model, effort);
    await edit.setTune(id, entry.agent, { model: entry.model, effort });
    if (before !== entry.agent) return { ...(await move(id, entry.agent)), model: entry.model, effort };
    // 同一个 Agent：开着的对话当场换，页面不动（live）；没开着、或者是终端方式的才收掉重开
    const label = `${entry.name}${effort ? `，强度${LEVELS[effort] || effort}` : ''}`;
    const r = await chat.term('agent/retune', { method: 'POST', id, body: { model: entry.model, effort, label } }).catch(() => null);
    if (r?.ok) return { agent: entry.agent, model: entry.model, effort, moved: false, live: true };
    await reopen(id, false);
    return { agent: entry.agent, model: entry.model, effort, moved: false };
  }
  async function handle({ req, url, send, body, remote = false, fromSite = false }) {
    // 对话页底下的 Agent 和模型按钮：GET ?id= 回能选的和这一段现在用的；POST { id, agent, model, effort } 换
    // tunes：这一段在各个 Agent 下选过的模型强度（换回那个 Agent 时照它）
    if (url.pathname === '/api/edit/model' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      send(200, { models: await catalog(), tunes: (await edit.ownTunes?.(id)) || {}, ...(await current(id)) });
      return true;
    }
    // 这个 Agent 下这个模型还剩多少额度（5 小时、每周）
    if (url.pathname === '/api/edit/usage' && req.method === 'GET') {
      // models=a,b,…：这一家几个模型的一起回（菜单里每个模型旁边画额度），byModel[模型] = windows
      const agent = url.searchParams.get('agent') || '', many = (url.searchParams.get('models') || '').split(',').filter(Boolean).slice(0, 40);
      try {
        const windows = await usage.forModel(agent, url.searchParams.get('model') || '');
        const byModel = Object.fromEntries(await Promise.all(many.map(async m => [m, await usage.forModel(agent, m)])));
        send(200, { windows, byModel });
      } catch (e) { send(200, { windows: [], byModel: {}, error: String(e.message || e).slice(0, 200) }); }
      return true;
    }
    const answer = async run => { const j = (await body()) || {}; try { send(200, await run(j)); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); } return true; };
    if (url.pathname === '/api/edit/model' && req.method === 'POST') return answer(j => choose(String(j.id || ''), { agent: String(j.agent || ''), model: String(j.model || ''), effort: String(j.effort || '') }));
    if (url.pathname !== '/api/agents/save' || req.method !== 'POST') return false;
    const patch = (await body()) || {};
    if ((remote || fromSite) && changesCommand(patch)) { send(403, { error: '只能在这台电脑上改命令' }); return true; }
    send(200, await save(patch));
    return true;
  }
  return { save, move, retune, choose, catalog, handle };
}
