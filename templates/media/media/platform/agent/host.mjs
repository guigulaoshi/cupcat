// Agent 对话的宿主：住在终端服务那个进程里（它由应用带起来，Agent 操作电脑的权限算在应用头上），和终端会话并排。
// 一条（剪辑页左栏的一条，以后是任何应用里的一段对话）要么是对话、要么是终端，记在运行目录 agent-modes.json；默认对话。
// 接口：/api/agent/stream（SSE，先给整份、再给一条条改动）、/api/agent/snapshot（整段）、/api/agent/send、/api/agent/answer、/api/agent/stop。
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readJson, writeJson } from './jsonfile.mjs';
import { command, strayNetPath } from './portable.mjs';
import { createSession, DRIVERS } from './session.mjs';
import { agentEnv } from './proc.mjs';

// tune：给每段对话的看门参数（测试里调短）
// 各家命令行测过的版本：装的比它旧，开对话时说一句该升级了
export const TESTED = { claude: '2.1.337', codex: '0.166.0', antigravity: '1.5.11' };
const BINS = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
// 装的版本（读 <命令> --version 里第一个 x.y.z），读不出回空
export const cliVersion = agent => new Promise(resolve => {
  if (!BINS[agent]) return resolve('');
  const env = agentEnv(), [file, args] = command(BINS[agent], ['--version'], env);
  execFile(file, args, { env, timeout: 8000, windowsHide: true }, (e, out) => resolve(String(out || '').match(/\d+\.\d+\.\d+/)?.[0] || ''));
});
export function versionNote(agent, have) {
  const want = TESTED[agent];
  return have && want && older(have, want) ? `${agent === 'antigravity' ? 'Antigravity' : agent === 'codex' ? 'Codex' : 'Claude'} 命令行是 ${have}，比自媒体测过的 ${want} 旧，出问题先升级` : '';
}

// onNative(条, Agent, 新会话编号, 目录)：底下新开了一段时报出来，由自媒体服务记下（以后按它接）
// version(Agent)：查装的版本（内置驱动默认查版本，每个 Agent 只查一次）
// 对话页能显示的本机图片：图片后缀、在给的几个目录里面（按真实路径算，软链绕不出去）
export const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const HOME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export async function imageIn(want, roots) {
  if (want.startsWith('file://')) { try { want = fileURLToPath(want); } catch { return ''; } }
  if (!path.isAbsolute(want) || !IMAGE_TYPES[path.extname(want).toLowerCase()]) return '';
  if (strayNetPath(want, roots)) return '';
  const real = await realpath(want).catch(() => '');
  if (!real || !(await stat(real).catch(() => null))?.isFile()) return '';
  for (const r of roots.filter(Boolean)) { const top = await realpath(r).catch(() => ''); if (top && (real === top || real.startsWith(top + path.sep))) return real; }
  return '';
}
export function createAgentHost({ runtimeDir, drivers = DRIVERS, tune = {}, onNative = () => {}, version = agent => drivers[agent] === DRIVERS[agent] ? cliVersion(agent) : '' }) {
  const versions = new Map();
  const file = path.join(runtimeDir, 'agent-modes.json');
  // farewells：一段自己收掉时留的话（停不下来、重开），下次开这一条时放在最后
  const cwds = new Map();
  const sessions = new Map(), starting = new Map(), farewells = new Map();
  let modesPromise = null;
  const load = () => {
    if (!modesPromise) modesPromise = readJson(file, {}, { strict: true }).catch(e => { modesPromise = null; throw e; });
    return modesPromise;
  };

  // 这一条用对话还是终端：记过的照记的；没记过的，终端里正开着就是终端，不然对话
  async function modeOf(id, ptyOpen = false) {
    const m = (await load())[id];
    if (m === 'term' || m === 'chat') return m;
    // 终端正开着、没记过（还没有对话方式时开的）：记成终端，终端退出以后也不会忽然变成对话
    if (ptyOpen) { await setMode(id, 'term', { keep: true }); return 'term'; }
    return 'chat';
  }
  async function setMode(id, mode, { keep = false } = {}) {
    const all = await load();
    all[id] = mode === 'term' ? 'term' : 'chat';
    await writeJson(file, all);
    if (all[id] === 'term' && !keep) close(id);
  }
  const canChat = agent => !!drivers[agent];

  // where：自媒体服务回的「在哪个目录、接哪段对话」（edit-projects.mjs 的 resolve，带 spec）
  // 正在起的不放进 sessions：起好了才算开着，同时来开的等同一个
  async function open(id, where) {
    if (starting.has(id)) return starting.get(id).job;
    const had = sessions.get(id);
    if (had && had.phase !== 'gone') return had;
    const spec = where.spec || {};
    const s = createSession({ id, agent: spec.agent, drivers, options: { cwd: where.cwd, resume: spec.resume || '', last: !!spec.last, sessionId: spec.sessionId || '', prompt: spec.prompt || '', notes: spec.notes || '', env: agentEnv(process.env, { CUPCAT_EDIT_ID: id, CUPCAT_EDIT_DIR: where.cwd || '', CUPCAT_AGENT: spec.agent || '' }), greet: farewells.get(id) || '', ...(spec.tune || {}) }, onFarewell: text => farewells.set(id, text), onNative: native => Promise.resolve(onNative(id, spec.agent, native, where.cwd || '')).catch(() => {}), ...tune });
    farewells.delete(id); cwds.set(id, where.cwd || '');
    const job = s.start().then(() => {
      // 起的时候被关掉了（换成终端、换 Agent）：不放回去
      if (starting.get(id)?.s !== s) { s.close(); throw new Error('对话已经关了'); }
      sessions.set(id, s);
      // 版本比测过的旧：在对话里说一句
      if (!versions.has(spec.agent)) versions.set(spec.agent, Promise.resolve(version(spec.agent)).catch(() => ''));
      versions.get(spec.agent).then(have => { const t = versionNote(spec.agent, have); if (t && s.phase !== 'gone') s.note(t); });
      return s;
    }, e => { s.close(); throw e; }).finally(() => { if (starting.get(id)?.s === s) starting.delete(id); });
    starting.set(id, { s, job });
    return job;
  }
  function close(id) {
    const up = starting.get(id); if (up) { starting.delete(id); up.s.close(); }
    const s = sessions.get(id); if (!s) return; sessions.delete(id); s.close();
  }
  const list = () => [...sessions.values()].filter(s => s.phase !== 'gone').map(s => ({ id: s.id, kind: 'chat', agent: s.agent, startedAt: s.startedAt, outAt: s.outAt, doneAt: s.doneAt, phase: s.phase, why: s.why(), native: s.native() }));
  const get = id => sessions.get(id);

  // send、readBody 由终端服务给（它已经认过口令）
  async function handle({ req, res, url, id, send, readBody }) {
    const p = url.pathname;
    if (!p.startsWith('/api/agent/')) return false;
    const s = sessions.get(id);
    if (req.method === 'GET' && p === '/api/agent/stream') {
      if (!s) { send(404, { error: '这一条还没有对话' }); return true; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const beat = setInterval(() => res.write(': 在\n\n'), 20000);
      // 对话没了（关掉、Agent 退出）就结束这条推送，页面重新接
      const off = s.listen(msg => { res.write(`data: ${JSON.stringify(msg)}\n\n`); if (msg.op === 'phase' && msg.phase === 'gone') { clearInterval(beat); res.end(); } });
      req.on('close', () => { clearInterval(beat); off(); });
      return true;
    }
    // 整段对话（换 Agent 时写交接稿用）
    if (req.method === 'GET' && p === '/api/agent/snapshot') {
      if (!s) { send(404, { error: '这一条还没有对话' }); return true; }
      send(200, { agent: s.agent, native: s.native(), items: s.snapshot().items });
      return true;
    }
    // 对话里提到的本机图片（Agent 写的 file:// 或绝对路径）：只给这一条的目录和自媒体目录下的图片
    if (req.method === 'GET' && p === '/api/agent/image') {
      const file = await imageIn(String(url.searchParams.get('path') || ''), [cwds.get(id), HOME_DIR]);
      if (!file) { send(404, { error: '没有这张图' }); return true; }
      if (res.destroyed) return true;
      const stream = createReadStream(file);
      stream.on('error', () => { if (!res.headersSent) send(404, { error: '没有这张图' }); else res.destroy(); });
      res.on('close', () => stream.destroy());
      res.writeHead(200, { 'Content-Type': IMAGE_TYPES[path.extname(file).toLowerCase()], 'Cache-Control': 'no-cache' });
      stream.pipe(res);
      return true;
    }
    if (req.method !== 'POST') return false;
    if (!s) { send(404, { error: '这一条还没有对话' }); return true; }
    const j = JSON.parse((await readBody(req, 1 << 20)).toString() || '{}');
    if (p === '/api/agent/send') { send(s.send(j.text) ? 200 : 409, {}); return true; }
    // 同一个 Agent 里换模型强度：这一段接着，不关
    if (p === '/api/agent/retune') { send(s.retune({ model: String(j.model || ''), effort: String(j.effort || ''), label: String(j.label || '') }) ? 200 : 409, {}); return true; }
    if (p === '/api/agent/answer') { send(s.answer(String(j.ask || ''), j.reply || {}) ? 200 : 409, {}); return true; }
    // 停下（hard：直接重开）
    if (p === '/api/agent/stop') { if (j.hard) s.restart(); else s.interrupt(); send(200, {}); return true; }
    return false;
  }
  // 没人看着、这么久没动静、也不在干活或等你的，收掉（再点开从对话记录接上）；只收 sessions 里这一条，不碰同 id 正在启动的新会话
  function sweep(idleMs) {
    for (const s of [...sessions.values()]) if (s.phase === 'gone' || (!s.watchers() && !['run', 'ask'].includes(s.phase) && Date.now() - s.outAt > idleMs)) {
      if (sessions.get(s.id) === s) { sessions.delete(s.id); s.close(); }
    }
  }
  return { modeOf, setMode, sweep, canChat, open, close, list, get, handle, closeAll: () => { for (const id of new Set([...sessions.keys(), ...starting.keys()])) close(id); } };
}
