// 剪辑页左栏每一条的 Agent 现在在干嘛：从 Claude 的对话记录尾部读，不看终端屏幕动没动。
// - run：这一轮还没完，它在想、在干活（包括派出去的子 Agent 在前台干活）；
// - wait：在等别的东西，不是等你——这一轮里有条命令跑了好一阵还没回来（上传、出片），或者这一轮完了但它还挂着后台任务、定了时间回来接着干；
// - ask：在等你——它问了你一个问题（AskUserQuestion、要你批计划），或者屏幕上弹着要你批准的选项（这个由调用的一方看屏幕再定）；
// - done：这一轮干完了，在等你下一句话（你看没看过由网页自己记）。
// 读不出来（不是 Claude、没有对话记录）回 null，调用的一方照终端屏幕有没有在动来猜。

// 前台一条命令跑了这么久还没回来，就算在等它
export const SLOW_MS = 20000;
// 问你的这几样工具没回答之前，它就停在那儿等你
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);
// 子 Agent 在前台干活算它自己在干
const WORKERS = new Set(['Agent', 'Task']);

const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (typeof x === 'string' ? x : x?.text || '')).join('\n') : '');
// 后台任务开起来时工具回的字里带它的编号。只认真放到后台的那几样（命令、子 Agent 写了 run_in_background，Workflow、Monitor），
// 普通命令的输出里也会有“task id”这种字，不能算
const BG_TOOLS = new Set(['Workflow', 'Monitor']);
function startedId(use, text) {
  if (!use) return '';
  if (use.name === 'Bash' && use.input.run_in_background) return /running in background with ID:\s*([\w-]+)/.exec(text)?.[1] || '';
  if (WORKERS.has(use.name) && use.input.run_in_background) return /agentId:\s*([\w-]+)/.exec(text)?.[1] || '';
  // Workflow 回 “Task ID: …”，Monitor 回 “Monitor started (task …, expires in …)”
  if (BG_TOOLS.has(use.name)) return /(?:\btask[ _-]?id[:\s]+|\bID:\s*|\(task\s+)([\w-]{6,})/i.exec(text)?.[1] || '';
  return '';
}
// 定的时间过了这么久还没回来，就不算还在等（Claude 已经不在跑了）
const LATE_MS = 300000;
// 后台任务结束的通知（一条里可能有几个）
function finished(text, bg) {
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const id = /<task-id>([\w-]+)<\/task-id>/.exec(m[1])?.[1], status = /<status>(\w+)<\/status>/.exec(m[1])?.[1] || '';
    if (id && status !== 'running') bg.delete(id);
  }
}

// lines：对话记录的若干行（JSON）。startedAt：现在这个终端会话是什么时候开的——比它早的后台任务、定时，Claude 重开以后就没了
export function phaseOf(lines, { now = Date.now(), startedAt = 0 } = {}) {
  const open = new Map(), bg = new Map();
  let seen = false, ended = true, wake = 0, wakeSet = 0, lastAt = 0;
  for (const line of lines) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain) continue;
    const at = Date.parse(o.timestamp) || 0, content = o.message?.content;
    if (o.type === 'system') { if (o.subtype === 'stop_hook_summary') { ended = true; open.clear(); } continue; }
    // 干活中间插进来的话、通知：通知里结束的后台任务划掉
    if (o.type === 'attachment' && o.attachment?.type === 'queued_command') { finished(textOf(o.attachment.prompt), bg); continue; }
    if (o.type === 'assistant') {
      seen = true; lastAt = at; ended = false;
      for (const b of Array.isArray(content) ? content : []) if (b.type === 'tool_use') open.set(b.id, { name: b.name, input: b.input || {}, at });
      if (o.message?.stop_reason === 'end_turn') { ended = true; open.clear(); }
      continue;
    }
    if (o.type !== 'user' || o.isMeta || o.isCompactSummary) continue;
    seen = true; lastAt = at;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const use = open.get(b.tool_use_id), text = textOf(b.content);
        open.delete(b.tool_use_id);
        if (use?.name === 'ScheduleWakeup') { const s = /\(in (\d+)s\)/.exec(text); wake = use.input.stop ? 0 : s ? at + Number(s[1]) * 1000 : wake; wakeSet = at; }
        const id = !b.is_error && startedId(use, text);
        if (id) bg.set(id, { name: use?.name || '', input: use?.input || {}, at });
        ended = false;
      } else if (b.type === 'text' || typeof b === 'string') {
        const text = typeof b === 'string' ? b : b.text || '';
        if (/^\[Request interrupted/.test(text)) { ended = true; open.clear(); continue; }
        finished(text, bg);
        // 你说了一句话、定的时间到了它回来、后台任务的通知叫醒它：新的一轮开始
        ended = false;
        if (wake && at >= wake - 5000) wake = 0;
      }
    }
  }
  if (!seen) return null;
  // 比现在这个终端会话还早的后台任务、定时、等着回答的工具：Claude 重开过，它们已经没了
  for (const [id, t] of bg) if (t.at < startedAt) bg.delete(id);
  for (const [id, t] of open) if (t.at < startedAt) open.delete(id);
  if (wake && (wakeSet < startedAt || now > wake + LATE_MS)) wake = 0;
  if (!ended) {
    const tools = [...open.values()];
    const ask = tools.find(t => ASKS.has(t.name));
    if (ask) return { phase: 'ask', tool: ask.name, since: ask.at };
    const slow = tools.find(t => !WORKERS.has(t.name) && now - t.at > SLOW_MS);
    if (slow) return { phase: 'wait', tool: slow.name, input: slow.input, since: slow.at, open: true };
    return { phase: 'run', tool: tools.at(-1)?.name || '', since: lastAt, open: tools.length > 0 };
  }
  const job = [...bg.values()].at(-1);
  if (job) return { phase: 'wait', tool: job.name, input: job.input, since: job.at, jobs: bg.size };
  if (wake) return { phase: 'wait', tool: 'ScheduleWakeup', since: lastAt, until: wake };
  return { phase: 'done', since: lastAt };
}
