// 各家还剩多少额度（5 小时、每周）：Claude 跑 claude -p /usage，Codex 问 codex app-server 的 account/rateLimits/read，
// Antigravity 跑 agy -p /usage。只起用户登录好的命令行，不碰令牌；几分钟内问过的用上次的，同时来问的等同一次。
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { agentEnv, createRpc } from './proc.mjs';

const TTL = 3 * 60000, RUN_MS = 45000;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const clamp = n => Math.max(0, Math.min(100, Math.round(Number(n))));

// Claude 的恢复时间「Dec 9 at 9:40pm (America/Los_Angeles)」「Dec 10 at 6pm」「9:40pm」→ 毫秒（按本机时区）
export function claudeReset(text, now = Date.now()) {
  const m = String(text || '').match(/(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s*(\d{4}))?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (!m) return 0;
  const [, mon, day, year, h, min = '0', ap] = m;
  const hour = (Number(h) % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0);
  const base = new Date(now);
  const d = new Date(year ? Number(year) : base.getFullYear(), mon ? MONTHS[mon.toLowerCase()] ?? base.getMonth() : base.getMonth(), mon ? Number(day) : base.getDate(), hour, Number(min));
  if (d.getTime() < now - 864e5 && mon && !year) d.setFullYear(d.getFullYear() + 1);
  else if (d.getTime() < now && !mon) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// claude -p /usage 的输出 → { five, week, scoped: [{ name, left, resetAt }] }（left：还剩百分之几）
export function parseClaude(text, now = Date.now()) {
  const out = { scoped: [] };
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*Current (session|week)(?:\s*\(([^)]+)\))?:\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s*(.+))?/i);
    if (!m) continue;
    const w = { left: clamp(100 - Number(m[3])), resetAt: claudeReset(m[4], now) };
    if (m[1].toLowerCase() === 'session') out.five = w;
    else if (!m[2] || /^all models$/i.test(m[2].trim())) out.week = w;
    else out.scoped.push({ name: m[2].trim(), ...w });
  }
  return out;
}

// agy -p /usage 的输出：「组\t窗口\t剩的%\t恢复时间」一行一条 → { 组名: { five, week } }
export function parseAgy(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const [group, label, pct, at] = line.split('\t').map(x => x?.trim());
    if (!group || !/%$/.test(pct || '')) continue;
    const key = /five|5/i.test(label) ? 'five' : /week/i.test(label) ? 'week' : '';
    if (!key) continue;
    (out[group] ||= {})[key] = { left: clamp(parseFloat(pct)), resetAt: Date.parse(at) || 0 };
  }
  return out;
}

// Codex 的 rateLimits → { five, week }（按窗口长短分：五个小时左右的是 5 小时，几天的是每周）
export function parseCodex(limits) {
  const out = {};
  for (const w of [limits?.primary, limits?.secondary]) {
    if (!w || w.usedPercent == null) continue;
    const mins = Number(w.windowDurationMins || 0);
    const key = mins && mins <= 24 * 60 ? 'five' : 'week';
    out[key] = { left: clamp(100 - Number(w.usedPercent)), resetAt: Number(w.resetsAt || 0) * 1000 };
  }
  return out;
}

// 跑一个命令拿输出（超时就收掉）
function runCmd(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: tmpdir(), env: agentEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${bin} 没有回`)); }, RUN_MS);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err = (err + d).slice(-2000); });
    child.on('error', e => { clearTimeout(timer); reject(e.code === 'ENOENT' ? new Error(`找不到命令 ${bin}`) : e); });
    child.on('exit', code => { clearTimeout(timer); if (code === 0 || out.trim()) resolve(out); else reject(new Error(err.trim().split('\n').pop() || `退出码 ${code}`)); });
  });
}

// 问 codex app-server 一次额度，问完收掉
async function codexLimits() {
  const rpc = createRpc({ command: 'codex', args: ['app-server'], cwd: tmpdir(), env: agentEnv(), jsonrpc: false });
  const timer = setTimeout(() => rpc.kill(), RUN_MS);
  try {
    await rpc.call('initialize', { clientInfo: { name: 'media', title: '自媒体', version: '1' } });
    rpc.notify('initialized');
    return (await rpc.call('account/rateLimits/read', {}))?.rateLimits || null;
  } finally { clearTimeout(timer); rpc.kill(); }
}

export function createUsage({ run = runCmd, codex = codexLimits, ttl = TTL, now = Date.now } = {}) {
  const cache = new Map();
  const fetchers = {
    claude: async () => ({ claude: parseClaude(await run('claude', ['-p', '/usage']), now()) }),
    codex: async () => ({ codex: parseCodex(await codex()) }),
    antigravity: async () => ({ agy: parseAgy(await run('agy', ['-p', '/usage'])) }),
  };
  async function raw(agent) {
    const had = cache.get(agent);
    if (had && (had.job || now() - had.at < ttl)) return had.job || had.data;
    const job = fetchers[agent]().then(data => { cache.set(agent, { at: now(), data }); return data; }, e => { cache.delete(agent); throw e; });
    cache.set(agent, { ...had, job });
    return job;
  }
  // 这个 Agent 下这个模型还剩多少：[{ key: 'five' | 'week', label, left, resetAt }]；拿不到的 Agent 回空
  async function forModel(agent, model = '') {
    if (!fetchers[agent]) return [];
    const data = await raw(agent);
    let five, week;
    if (data.claude) {
      ({ five, week } = data.claude);
      const own = data.claude.scoped.find(s => model && String(model).toLowerCase().includes(s.name.toLowerCase()));
      // 这个模型单独有周额度：哪个剩得少看哪个
      if (own && (!week || own.left < week.left)) week = own;
    } else if (data.codex) ({ five, week } = data.codex);
    else if (data.agy) {
      const groups = Object.keys(data.agy);
      const name = groups.find(g => (/^gemini/i.test(model) ? /gemini/i.test(g) : !/gemini/i.test(g))) || groups[0];
      ({ five, week } = data.agy[name] || {});
    }
    return [['five', '5 小时', five], ['week', '每周', week]].filter(([, , w]) => w).map(([key, label, w]) => ({ key, label, left: w.left, resetAt: w.resetAt || 0 }));
  }
  return { forModel, has: agent => !!fetchers[agent] };
}
