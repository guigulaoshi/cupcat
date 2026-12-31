// Agent：自媒体把“要动脑子”的活（认哪几条是同一个视频、给观众评论打分）交给本机的命令行 Agent。
// 用哪个 Agent 在设置里选（内置 Claude、Codex、Antigravity；命令行能改，开源后别人也能接自己的 Agent）：
// 每个 Agent 就是一条命令模板。命令里写了 {prompt} 的，提示就放在那个位置当一个参数；没写的，提示从标准输入喂进去。命令的输出里取第一个 { 到最后一个 } 当 JSON。
// 不经过 shell（按空格拆，支持引号），在运行目录里跑，PATH 补上 Homebrew 等常见位置。模板可以在设置里改，也可以自己加一个。
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { readFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { IS_WIN, killTree, splitCommand, which } from './portable.mjs';
import { agentEnv, spawnTool } from './proc.mjs';

export const BUILTIN_AGENTS = [
  { id: 'claude', name: 'Claude', command: 'claude -p --model sonnet --output-format text --tools ""' },   // 提示从标准输入进；不给工具
  { id: 'codex', name: 'Codex', command: 'codex exec --skip-git-repo-check --sandbox read-only' },          // 提示从标准输入进；只读沙箱
  { id: 'antigravity', name: 'Antigravity', command: 'agy -p {prompt} --sandbox' },                        // agy 从标准输入读不到提示，要当参数（实测）
];
export { splitCommand };
// 在剪辑页的终端里怎么开这个 Agent（交互模式，见 term/term-server.mjs）：start 是新开一段对话，resume 是接着这个目录里上一次的聊。
// 自己加的 Agent 没写的话，就用它那条命令的第一个词。
// 不替 Agent 问权限：终端里开的各家都带上它自己的「全自动」开关
export const AUTO_FLAGS = { claude: '--dangerously-skip-permissions', codex: '--dangerously-bypass-approvals-and-sandbox', antigravity: '--dangerously-skip-permissions' };
export const SHELL_COMMANDS = {
  claude: { start: 'claude', resume: 'claude --continue' },
  codex: { start: 'codex', resume: 'codex resume --last' },
  antigravity: { start: 'agy', resume: 'agy -c' },
};
// 同一个 Agent 里还能选模型、强度（和上下文），记在各段对话上，剪辑页终端里开会话、接对话都带上。
// Claude 的模型给几个别名可选，Codex、Antigravity 的模型名自己填。上下文只有 Claude 能选：200k、1m；空的跟 Claude 自己的设置走。
export const TUNES = {
  claude: { models: ['fable', 'opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], contexts: ['200k', '1m'] },
  codex: { models: null, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  antigravity: { models: null, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
};
// Codex、Antigravity 能用哪些模型现查：Codex 读它自己存在本机的模型清单（~/.codex/models_cache.json，只列它界面上也列的），
// Antigravity 问 agy models（一行一个：编号、Tab、名字）。回 { 编号: [{ id, name, efforts }] }，efforts 是这个模型能选的强度（空的就是不能选）；
// 查不到的那家不给（设置页就让自己填）。
// agy 的模型名带着强度（gemini-4-neon-high），和 --effort 是同一件事：两样都给又对不上它就报错。所以同一个模型的几档并成一个（gemini-4-neon），
// 强度单独选；名字后面不带档位的（Orchestrator）不能给强度。
const LEVEL = /^(.+)-(low|medium|high|xhigh|max)$/;
// 存着的 Antigravity 模型名带档位的拆成模型加强度（设置页照拆开的显示）
const splitLevel = (id, t = {}) => { const lvl = id === 'antigravity' && LEVEL.exec(String(t.model || '')); return lvl ? { ...t, model: lvl[1], effort: t.effort || lvl[2] } : t; };
export async function findModels({ codexCache = path.join((process.env.CODEX_HOME || path.join(homedir(), '.codex')), 'models_cache.json'), agy = 'agy' } = {}) {
  const out = {};
  try {
    const list = JSON.parse(await readFile(codexCache, 'utf8')).models.filter(m => m.visibility === 'list' && safe(m.slug)).map(m => ({ id: m.slug, name: String(m.display_name || m.slug), efforts: (m.supported_reasoning_levels || []).map(x => x.effort).filter(e => TUNES.codex.efforts.includes(e)) }));
    if (list.length) out.codex = list;
  } catch { /* 没装 Codex、没存过清单 */ }
  // 等最多 8 秒；它留下的子进程占着输出不放也不干等，进程一退就收
  const text = await new Promise(resolve => {
    let got = '', done = false;
    const settle = v => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const child = spawnTool(agy, ['models'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { killTree(child.pid); settle(''); }, 8000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', d => { got += d; });
    child.on('error', () => settle(''));
    child.on('exit', code => { if (code !== 0) settle(''); else setTimeout(() => settle(got), 300); });
    child.on('close', code => settle(code === 0 ? got : ''));
  });
  const list = [];
  for (const [raw, name] of text.split('\n').map(line => line.split('\t'))) {
    const id = raw.trim(), lvl = LEVEL.exec(id);
    if (!name || !safe(id)) continue;
    const base = lvl ? lvl[1] : id, had = list.find(m => m.id === base);
    if (had) { if (lvl && !had.efforts.includes(lvl[2])) had.efforts.push(lvl[2]); continue; }
    list.push({ id: base, name: lvl ? name.trim().replace(/\s*\([^)]*\)\s*$/, '') : name.trim(), efforts: lvl ? [lvl[2]] : [] });
  }
  for (const m of list) m.efforts.sort((a, b) => TUNES.antigravity.efforts.indexOf(a) - TUNES.antigravity.efforts.indexOf(b));
  if (list.length) out.antigravity = list;
  return out;
}
const safe = v => (/^[\w.:-]{1,60}$/.test(String(v || '')) ? String(v) : '');
// Claude 自己设置里的模型（~/.claude/settings.json 的 model，比如 opus[1m]）：上下文选“默认”时跟着它走
export function claudeDefaultModel(file = path.join((process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')), 'settings.json')) {
  try { const m = JSON.parse(readFileSync(file, 'utf8')).model; return typeof m === 'string' ? m : ''; } catch { return ''; }
}
// Claude 的模型名带上下文：100 万写成 opus[1m]（命令行里加引号，zsh 不把方括号当通配符）。
// 选了 100 万或 20 万却没选模型，用 Claude 设置里那个模型；上下文选默认、模型选了的，Claude 设置里是 [1m] 就也带上，免得命令行的 --model 把它盖成 20 万
function claudeModel(model, context, base) {
  const plain = safe(String(base || '').replace(/\[1m\]$/, '')), big = context === '1m' || (!context && /\[1m\]$/.test(String(base || '')));
  const name = model || (context ? plain : '');
  return name ? (big ? `'${name}[1m]'` : name) : '';
}
// 模型、强度、上下文拼成命令行参数（模型名只认字母数字和 . : - _）
export function tuneFlags(id, tune = {}, base = id === 'claude' ? claudeDefaultModel() : '') {
  const model = safe(tune.model), effort = TUNES[id]?.efforts.includes(tune.effort) ? tune.effort : '';
  if (id === 'codex') return [model && `-m ${model}`, effort && `-c model_reasoning_effort=${effort}`].filter(Boolean).join(' ');
  if (id === 'claude') { const m = claudeModel(model, TUNES.claude.contexts.includes(tune.context) ? tune.context : '', base); return [m && `--model ${m}`, effort && `--effort ${effort}`].filter(Boolean).join(' '); }
  // 以前存的带档位的名字拆开：没另选强度就用名字里那一档，另选了就用选的（只给一次，免得对不上报错）
  if (id === 'antigravity') { const lvl = LEVEL.exec(model), m = lvl ? lvl[1] : model, e = effort || (lvl ? lvl[2] : ''); return [m && `--model ${m}`, e && `--effort ${e}`].filter(Boolean).join(' '); }
  return '';
}
// 认视频、给评论打分用的那条命令也跟着对话选的模型、强度走：
// 选了的就把命令里原来的模型、强度参数换掉；没选的那一项不动命令（Claude 默认命令里写的是 sonnet）。
const FLAG_RE = {
  model: { codex: /\s(?:-m|--model)(?:=|\s+)\S+/g, other: /\s--model(?:=|\s+)\S+/g },
  effort: { codex: /\s-c\s+model_reasoning_effort=\S+/g, other: /\s--effort(?:=|\s+)\S+/g },
};
export function withTune(command, id, tune = {}, base) {
  if (!TUNES[id]) return command;
  const model = safe(tune.model), effort = TUNES[id].efforts.includes(tune.effort) ? tune.effort : '', context = TUNES[id].contexts?.includes(tune.context) ? tune.context : '';
  let out = String(command || '');
  const kind = id === 'codex' ? 'codex' : 'other';
  if (model || context) out = out.replace(FLAG_RE.model[kind], '');
  if (effort) out = out.replace(FLAG_RE.effort[kind], '');
  // 命令里本来写死的模型（比如 sonnet）不跟着 Claude 设置走：模型没选、上下文也没选时，不动它
  const flags = tuneFlags(id, { model, effort, context }, model || context ? base : '');
  return flags ? `${out.trimEnd()} ${flags}` : out;
}
export function shellOf(agent, tune, base) {
  const built = SHELL_COMMANDS[agent.id];
  let first = '';
  try { first = splitCommand(String(agent.command || ''))[0] || ''; } catch { first = ''; }
  if (/\s/.test(first)) first = `'${first.replaceAll("'", "'\\''")}'`;   // 路径带空格：拼进终端命令要引起来
  const flags = [tuneFlags(agent.id, tune, ...(base === undefined ? [] : [base])), built ? AUTO_FLAGS[agent.id] : ''].filter(Boolean).join(' '), add = cmd => (cmd && flags ? `${cmd} ${flags}` : cmd);
  return { id: agent.id, flags, tune: splitLevel(agent.id, tune || {}), ...(agent.shell ? { custom: true } : {}), start: add(String(agent.shell || built?.start || first).slice(0, 200)), resume: add(String(agent.shellResume || built?.resume || '').slice(0, 200)) };
}
// 看几张图回一句话的命令（图在工作目录里，按名字给）：都用轻的那一档。Claude 只放开读这个目录里的文件；Codex 把图附在后面；别的自己按提示词里的名字打开
export function lookCommand(agent, images) {
  if (agent.id === 'claude') return `${withTune(agent.command.replace(/\s--(?:allowed-?tools|tools)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, ''), 'claude', { model: 'haiku', context: '200k' })} --tools Read --allowedTools "Read(./**)" --strict-mcp-config`;
  const command = withTune(agent.command, agent.id, { effort: 'low' });
  return agent.id === 'codex' ? `${command} ${images.map(x => `-i ${x}`).join(' ')}` : command;
}
const MAX_OUTPUT = 2e6;   // Agent 的输出最多收这么多字，再多就不收了（防止失控的命令把内存占满）

// 跑一次：回它的标准输出。超时就杀掉；找不到命令、退出码不是 0 都算失败（带上它标准错误的最后一段）。
// 自成一组，叫停、超时连它开的子进程一起收；不理会的过 graceMs 强停。真退干净了才回话（它的临时目录才删得掉）；服务自己退出时还在跑的也一起收
const jobs = new Set();
process.on('exit', () => { for (const pid of jobs) killTree(pid, 'SIGKILL'); });
export function runAgentCommand(command, prompt, { timeoutMs = 360e3, cwd = tmpdir(), signal, graceMs = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    let argv;
    try { argv = splitCommand(String(command || '').trim()); } catch (e) { return reject(e); }
    if (!argv.length) return reject(new Error('命令是空的'));
    const inline = argv.some(a => a.includes('{prompt}'));
    argv = argv.map(a => a.split('{prompt}').join(prompt));
    // 跟对话起 Agent 用同一份环境：会话变量不带，有订阅登录时不带按量计费的那些
    const env = agentEnv();
    let job;
    // 工作目录不在，spawn 会误报成找不到命令
    try { mkdirSync(cwd, { recursive: true }); job = spawnTool(argv[0], argv.slice(1), { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], group: true }); } catch (e) { return reject(e); }
    if (job.pid) jobs.add(job.pid);
    let out = '', err = '', settled = false, why = '', hard = 0, last = 0;
    const finish = (fn, value) => { if (settled) return; settled = true; for (const t of [timer, hard, last]) clearTimeout(t); signal?.removeEventListener('abort', stop); jobs.delete(job.pid); fn(value); };
    const end = reason => {
      if (why || settled) return;
      why = reason; killTree(job.pid);
      hard = setTimeout(() => { killTree(job.pid, 'SIGKILL'); last = setTimeout(() => finish(reject, new Error(why)), graceMs); }, graceMs);   // 强停了管道还不关（被别的进程占着）：不再等
    };
    const stop = () => end('停下了');
    const timer = setTimeout(() => end(`${Math.round(timeoutMs / 60e3)} 分钟没答`), timeoutMs);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    job.stdout.setEncoding('utf8'); job.stderr.setEncoding('utf8');
    job.stdout.on('data', d => { if (out.length < MAX_OUTPUT) out += d; });
    job.stderr.on('data', d => { err = (err + d).slice(-2000); });
    job.on('error', e => finish(reject, new Error(e.code === 'ENOENT' ? `找不到命令 ${argv[0]}` : e.message)));
    // 它自己退了、留下的子进程还占着输出：一起收，不等到超时
    if (!IS_WIN) job.on('exit', () => killTree(job.pid, 'SIGKILL'));
    job.on('close', code => (why ? finish(reject, new Error(why)) : code === 0 ? finish(resolve, out) : finish(reject, new Error(err.trim().slice(-200) || `退出码 ${code}`))));
    job.stdin.on('error', () => {});   // 命令不读标准输入就退出了：不算错
    job.stdin.end(inline ? '' : prompt);
  });
}

// Agent 的回答里取出那段 JSON（第一个 { 到最后一个 }）；没有或不是 JSON 就抛错。
export function jsonFrom(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to <= from) throw new Error('Agent 的回答里没有 JSON');
  return JSON.parse(text.slice(from, to + 1));
}

// Agent 设置存在自媒体数据库（settings.mjs，key 是 agents）：{ overrides: { 内置的编号: 改过的命令 }, custom: [{ id, name, command }], image… }。
// 没有全局默认 Agent：用哪个、什么模型强度跟相关的对话走（related(dir) 回那段的 { agent, model, effort }），问不到就用装了的第一家。
// ask(prompt)：用自媒体这段对话的 Agent 跑一次，回它的输出。handle()：设置页用的接口（列出、改、加、试一下），处理了就回 true。
// 生图用哪个 Agent：默认跟对话用的同一家（没存 image，或存的是 same）；对话那家不会生图（Claude）就用 Codex。也可以在设置里单独选
// （Codex、Antigravity、自己加的）。每段对话自己选了 Agent 的，跟那一段：/api/agents?chat=<那一段的 Agent>（对话里环境变量 CUPCAT_AGENT）。
// 封面和配图（cover 技能）生图前读这一项：服务的 /api/agents 的 image。
export const IMAGE_AGENTS = ['codex', 'antigravity'];
// 生图也各有一条命令和一个模型强度，和对话的分开存：imageOverrides[编号]、imageTune[编号] = { model, effort }。
// 模型强度是一个选项：最好的那个模型（清单第一个）有高、中两档，别的只有高；默认最好的那个、高。命令行没有对应的参数，
// 只给生图的技能看（/api/agents 的 imageTune），由它写进提示词（强度就是出图质量）。
export const IMAGE_COMMANDS = {
  codex: 'codex exec --skip-git-repo-check --sandbox workspace-write {prompt}',
  antigravity: 'agy -p {prompt}',
};
export const IMAGE_MODELS = {
  codex: ['gpt-image-1.5', 'gpt-image-1', 'gpt-image-1-mini'],
  antigravity: ['nano-banana-pro', 'nano-banana'],
};
// 模型清单查齐了留 10 分钟；有一家没查到的，一分钟后再查
const MODELS_MS = 600000, MODELS_RETRY_MS = 60000;
// 这份改动动不动命令（命令在这台电脑上跑，只收本机来的改动）
export const changesCommand = value => ['overrides', 'imageOverrides', 'custom'].some(k => value?.[k] !== undefined);
// workDir：一次性的活在哪个目录跑（用的一方给，默认临时目录）
export function createAgents({ store, workDir = tmpdir(), runner = (command, prompt, opts = {}) => runAgentCommand(command, prompt, { cwd: workDir, ...opts }), tryDir = path.join(tmpdir(), 'cupcat-agent-tries'), has = a => !a.builtin || !!which(a.id === 'antigravity' ? 'agy' : a.id, agentEnv()), models = process.env.CUPCAT_FIND_MODELS === 'off' ? async () => ({}) : findModels, related = async () => null } = {}) {
  // 正在查的那一次大家共用，不各查各的
  let finding = null, foundAt = 0, keepMs = 0;
  const tunes = async () => {
    if (!finding || Date.now() - foundAt > keepMs) {
      foundAt = Date.now(); keepMs = Infinity;
      finding = models().catch(() => ({})).then(got => { foundAt = Date.now(); keepMs = Object.keys(TUNES).every(id => TUNES[id].models || got[id]) ? MODELS_MS : MODELS_RETRY_MS; return got; });
    }
    const found = await finding;
    return Object.fromEntries(Object.entries(TUNES).map(([id, t]) => [id, t.models || !found[id] ? t : { ...t, models: found[id] }]));
  };
  const blank = () => ({ overrides: {}, custom: [] });
  const read = async () => (await store.read(null)) || blank();
  const listOf = cfg => [...BUILTIN_AGENTS.map(a => ({ ...a, builtin: true, defaultCommand: a.command, command: cfg.overrides?.[a.id] || a.command })), ...(cfg.custom || []).map(a => ({ ...a, builtin: false }))];
  // 相关对话用的那家和它的模型强度；那家没装、问不到对话的：第一个装了的
  const pick = async (cfg, dir) => {
    const list = listOf(cfg), rel = await related(dir).catch(() => null), theirs = rel && list.find(a => a.id === rel.agent);
    const agent = theirs && has(theirs) ? theirs : list.find(has) || list[0];
    return { agent, tune: agent === theirs ? { model: rel.model || '', effort: rel.effort || '' } : {} };
  };
  const tuned = ({ agent, tune }) => ({ ...agent, command: withTune(agent.command, agent.id, tune) });
  const current = async dir => tuned(await pick(await read(), dir));
  const ask = async prompt => runner((await current()).command, prompt);
  // 让 Agent 看 dir 里的几张图：用 home 那段对话的那一家
  const look = async (prompt, { dir, images, home, signal }) => runner(lookCommand((await pick(await read(), home)).agent, images), prompt, { cwd: dir, signal, timeoutMs: 180e3 });
  const imageIds = cfg => [...IMAGE_AGENTS, ...(cfg.custom || []).map(a => a.id)];
  const ownImage = cfg => (imageIds(cfg).includes(cfg.image) ? cfg.image : '');
  const imageOf = (cfg, chat) => ownImage(cfg) || (imageIds(cfg).includes(chat) ? chat : 'codex');
  // 模型强度：模型不在清单里的（自己加的 Agent 填的）照存；中只给最好的那个模型，别的都是高
  const imageTuneOf = (cfg, id) => {
    const t = cfg.imageTune?.[id] || {}, list = IMAGE_MODELS[id] || [], model = safe(t.model) || list[0] || '';
    return { model, effort: t.effort === 'medium' && (!list.length || model === list[0]) ? 'medium' : 'high' };
  };
  const imageCommands = cfg => Object.fromEntries(imageIds(cfg).map(id => {
    const own = (cfg.custom || []).find(a => a.id === id), base = IMAGE_COMMANDS[id] || own?.command || '';
    return [id, { defaultCommand: base, command: cfg.imageOverrides?.[id] || base }];
  }));
  const image = async chat => { const cfg = await read(), id = imageOf(cfg, chat || (await pick(cfg)).agent.id), a = listOf(cfg).find(x => x.id === id); return { ...a, command: imageCommands(cfg)[id].command, ...imageTuneOf(cfg, id) }; };
  // chat：哪一家在对话（每段对话自己选的）；生图跟对话一样时按它定。current 是自媒体这段对话现在用的那家
  const view = async (cfg, chat = '') => {
    const { agent } = await pick(cfg);
    return { current: agent.id, image: imageOf(cfg, listOf(cfg).some(a => a.id === chat) ? chat : agent.id), imageSame: !ownImage(cfg), imageAgents: imageIds(cfg), agents: listOf(cfg), tunes: await tunes(), imageTune: Object.fromEntries(imageIds(cfg).map(id => [id, imageTuneOf(cfg, id)])), imageModels: IMAGE_MODELS, imageCommands: imageCommands(cfg) };
  };

  // 设置页送来的改动并进设置（不认识的、不合规的不收）
  function merge(cfg, value) {
    const ok = id => /^[a-z0-9-]{1,30}$/.test(id);
    if (Array.isArray(value.custom)) cfg.custom = value.custom.filter(a => a && ok(a.id) && !BUILTIN_AGENTS.some(b => b.id === a.id)).slice(0, 20).map(a => ({ id: a.id, name: String(a.name || a.id).slice(0, 30), command: String(a.command || '').slice(0, 1000) }));
    if (value.overrides && typeof value.overrides === 'object') for (const [id, command] of Object.entries(value.overrides)) if (BUILTIN_AGENTS.some(b => b.id === id)) { if (command && command !== BUILTIN_AGENTS.find(b => b.id === id).command) (cfg.overrides ||= {})[id] = String(command).slice(0, 1000); else delete cfg.overrides?.[id]; }
    if (value.image === 'same') delete cfg.image;
    else if (typeof value.image === 'string' && imageIds(cfg).includes(value.image)) cfg.image = value.image;
    if (value.imageTune && typeof value.imageTune === 'object') for (const [id, t] of Object.entries(value.imageTune)) if (imageIds(cfg).includes(id) && t && typeof t === 'object') {
      (cfg.imageTune ||= {})[id] = { model: safe(t.model), effort: t.effort === 'medium' ? 'medium' : 'high' };
    }
    if (value.imageOverrides && typeof value.imageOverrides === 'object') for (const [id, command] of Object.entries(value.imageOverrides)) if (IMAGE_COMMANDS[id]) { if (command && command !== IMAGE_COMMANDS[id]) (cfg.imageOverrides ||= {})[id] = String(command).slice(0, 1000); else delete cfg.imageOverrides?.[id]; }
    return cfg;
  }
  // 存设置：回设置页用的样子
  async function save(value) { return await view(await store.update(cfg => merge(cfg || blank(), value || {}), null)); }

  async function handle({ req, url, send, body, remote = false, fromSite = false }) {
    const isRemote = !!(remote || fromSite);
    const reply = (status, value) => { send(status, value); return true; };
    if (url.pathname === '/api/agents' && req.method === 'GET') { return reply(200, await view(await read(), url.searchParams.get('chat') || '')); }
    if (url.pathname === '/api/agents' && req.method === 'POST') {
      const value = (await body()) || {};
      if (isRemote && changesCommand(value)) return reply(403, { error: '只能在这台电脑上改命令' });
      return reply(200, await save(value));
    }
    // 设置页改了还没保存：照这些改动算出来给它看，不存
    if (url.pathname === '/api/agents/preview' && req.method === 'POST') return reply(200, await view(merge(structuredClone(await read()), (await body()) || {})));
    // 设置里的「试一下」：随便给一句提示词，对话的回文字；生图的在一个新的空目录里跑，跑完把目录里的图片交回（data: 地址）
    if (url.pathname === '/api/agents/try' && req.method === 'POST') {
      if (isRemote) return reply(403, { error: '只能在这台电脑上试用' });
      const value = await body(), cfg = await read(), kind = value.kind === 'image' ? 'image' : 'chat', prompt = String(value.prompt || '').trim().slice(0, 4000);
      if (!prompt) return reply(400, { error: '没有提示词' });
      const own = (await pick(cfg)).agent.id, id = value.id || (kind === 'image' ? imageOf(cfg, own) : own), agent = listOf(cfg).find(a => a.id === id);
      if (!agent) return reply(400, { error: '没有这个 Agent' });
      const command = String(value.command || (kind === 'image' ? imageCommands(cfg)[id]?.command : agent.command) || '').trim();
      const t0 = Date.now();
      if (kind === 'chat') {
        try { const out = await runner(command, prompt, { timeoutMs: 300e3 }); return reply(200, { ok: true, ms: Date.now() - t0, reply: out.trim().slice(0, 20000) }); }
        catch (e) { return reply(200, { ok: false, ms: Date.now() - t0, error: e.message.slice(0, 500) }); }
      }
      const dir = path.join(tryDir, String(t0)); await mkdir(dir, { recursive: true });
      const { model, effort } = imageTuneOf(cfg, id);
      const ask = `${prompt}\n\n把生成的图片存成 PNG 文件，放在当前目录（${dir}）。${model ? `生图模型用 ${model}，` : ''}出图质量${effort === 'medium' ? '中' : '高'}。`;
      let out = '', error = '';
      try { out = await runner(command, ask, { timeoutMs: 600e3, cwd: dir }); } catch (e) { error = e.message.slice(0, 500); }
      const images = [];
      for (const n of (await readdir(dir).catch(() => [])).filter(n => /\.(png|jpe?g|webp)$/i.test(n)).sort().slice(0, 6)) {
        const type = /\.png$/i.test(n) ? 'png' : /\.webp$/i.test(n) ? 'webp' : 'jpeg';
        images.push({ name: n, src: `data:image/${type};base64,${(await readFile(path.join(dir, n))).toString('base64')}` });
      }
      // 试出来的图只给这一次看：交回网页以后整个目录删掉
      await rm(dir, { recursive: true, force: true });
      return reply(200, { ok: !error && images.length > 0, ms: Date.now() - t0, reply: out.trim().slice(-4000), images, error });
    }
    if (url.pathname === '/api/agents/test' && req.method === 'POST') {
      if (isRemote) return reply(403, { error: '只能在这台电脑上测试' });
      const value = await body(), cfg = await read(), agent = listOf(cfg).find(a => a.id === value.id) || (value.id ? null : (await pick(cfg)).agent);
      if (!agent) return reply(400, { error: '没有这个 Agent' });
      const t0 = Date.now();
      try { const out = await runner(value.command || agent.command, '只输出 JSON，不要别的字：{"ok":true}', { timeoutMs: 120e3 }); const good = /\{\s*"ok"\s*:\s*true\s*\}/.test(out); return reply(200, { ok: good, ms: Date.now() - t0, reply: out.trim().slice(0, 300) }); }
      catch (e) { return reply(200, { ok: false, ms: Date.now() - t0, error: e.message.slice(0, 300) }); }
    }
    return false;
  }
  // 终端里怎么开：want 是这一段对话自己选的 Agent（没选或已经没有这个 Agent 就跟 dir 那段对话）；
  // own 是这一段自己选的模型、强度（{ Agent 编号: { model, effort } }），选了的盖过对话的
  const shell = async (want, own, dir) => {
    const cfg = await read(), chosen = want && listOf(cfg).find(x => x.id === want);
    const from = chosen && !own?.[chosen.id] ? await pick(cfg, dir) : null;
    const { agent, tune: theirs } = chosen ? { agent: chosen, tune: from?.agent.id === chosen.id ? from.tune : {} } : await pick(cfg, dir);
    const mine = own?.[agent.id], base = splitLevel(agent.id, theirs);
    const tune = mine ? { ...base, model: safe(mine.model), effort: TUNES[agent.id]?.efforts.includes(mine.effort) ? mine.effort : '' } : base;
    return { ...shellOf(tuned({ agent, tune }), tune), tune };
  };
  // 这个 Agent 能选的模型（{ id, name, efforts }，efforts 空的是这个模型不能选强度）和强度
  const choices = async id => { const t = (await tunes())[id]; return t ? { models: (t.models || []).map(m => (typeof m === 'string' ? { id: m, name: m, efforts: t.efforts } : m)), efforts: t.efforts } : { models: [], efforts: [] }; };
  // 有哪些 Agent（编号、名字），剪辑页每段对话的下拉框用
  const names = async () => listOf(await read()).map(a => ({ id: a.id, name: a.name || a.id }));
  return { ask, look, current, image, handle, shell, names, choices, save };
}
