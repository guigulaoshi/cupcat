// 录音室服务：自媒体剪辑页「工具」里录像机窗口背后那个录口播视频和旁白的本机服务，录好存进项目 sources/。
import { svcPort } from '../engine/tools/portable.mjs';
import { mkdir, readFile, writeFile, open } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRecorderServer, recorderEmbedOrigins } from '../src/voice-recorder.mjs';
import { loadConfig } from '../src/config.mjs';

const args = process.argv.slice(2);
const option = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
function resolveWorkspace() {
  if (process.env.CUPCAT_MAIN_ROOT || process.env.VIBECUT_WORKSPACE) {
    return path.resolve(process.env.CUPCAT_MAIN_ROOT || process.env.VIBECUT_WORKSPACE);
  }
  const pd = option('--project-dir');
  if (pd) {
    const abs = path.resolve(pd);
    if (path.basename(path.dirname(abs)) === 'videos') return path.dirname(path.dirname(abs));
  }
  const cwd = process.cwd();
  if (existsSync(path.join(cwd, 'videos')) || existsSync(path.join(cwd, '.local', 'media'))) return cwd;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (path.basename(common) === '.git') {
      // 在总仓库 chats/ 下找用自媒体模板的对话（录音和剪辑共用那份主目录）
      const chats = path.join(path.dirname(common), 'chats');
      const media = (dir, depth) => {
        let kids = [];
        try { kids = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => path.join(dir, d.name)).sort(); } catch { return ''; }
        for (const k of kids) { try { if (JSON.parse(readFileSync(path.join(k, '.catbox', 'chat.json'), 'utf8'))?.template === 'media') return k; } catch { /* 不是对话 */ } }
        for (const k of kids) { const f = depth > 0 && media(k, depth - 1); if (f) return f; }
        return '';
      };
      const sub = media(chats, 3);
      if (sub) return sub;
    }
  } catch { /* 不在 Git 里 */ }
  return fileURLToPath(new URL('../../../', import.meta.url));
}
const workspace = resolveWorkspace();
const runtimeDir = path.join(workspace, '.local/voice-recorder');
const stateFile = path.join(runtimeDir, 'runtime.json');
const command = args[0] || 'start';
await mkdir(runtimeDir, { recursive: true });
let state;
try { state = JSON.parse(await readFile(stateFile, 'utf8')); } catch { state = { port: 0, token: randomBytes(24).toString('hex'), projectDir: path.join(workspace, 'videos/录音草稿') }; }
// 固定端口；换了端口另装的一套猫窝跟着平移
state.port = svcPort(64979);
const project = option('--project');
if (project && (path.basename(project) !== project || project === '.' || project === '..')) throw new Error('请使用一个作品名称，不要使用路径');
// --owner：替哪个服务开的（进程号）；它没了录音室跟着退
const owner = Number(option('--owner')) || 0;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const desired = option('--project-dir') ? path.resolve(option('--project-dir')) : project ? path.join(workspace, 'videos', project) : state.projectDir;
const cookie = `vibecut_recorder_${state.port}=${state.token}`;
const base = `http://127.0.0.1:${state.port}`;
const url = `${base}/?key=${state.token}`;
const request = (route, options = {}) => fetch(base + route, { ...options, headers: { Cookie: cookie, ...options.headers }, signal: AbortSignal.timeout(2000) });
async function ready() { try { const r = await request('/api/context'); return r.ok ? await r.json() : null; } catch { return null; } }
if (command === 'serve') {
  // 只有本机的剪辑工作台和 CatBox 能嵌这个带口令的录音室
  let workbench = '';
  try { workbench = JSON.parse(await readFile(path.join(loadConfig().dataDir, 'runtime.json'), 'utf8')).url; } catch { /* 剪辑工作台没在跑 */ }
  const embedOrigins = recorderEmbedOrigins({ workbench });
  const server = await createRecorderServer({ projectDir: state.projectDir, token: state.token, port: state.port, embedOrigins });
  const logFile = path.join(runtimeDir, 'server.log'), old = await readFile(logFile, 'utf8').catch(() => '');
  if (old.includes('?key=')) await writeFile(logFile, old.replace(/\?key=[\w-]+/g, ''), { mode: 0o600 });   // 日志里已有的口令抹掉
  console.log(`录音室已启动：${base}`);   // 这行进 server.log，不带口令；带口令的地址只由 start / status 给调用方
  const quit = () => { server.close(() => process.exit(0)); server.closeAllConnections?.(); setTimeout(() => process.exit(0), 1000).unref(); };
  process.on('SIGTERM', quit);
  // 服务重启后新的那个会把自己写进 runtime.json：照最新的认。正录着（隔一秒来一段）的先录完
  if (state.owner) setInterval(async () => {
    if (alive(state.owner)) return;
    const now = await readFile(stateFile, 'utf8').then(JSON.parse).catch(() => null);
    if (now?.owner && now.owner !== state.owner) { state.owner = now.owner; console.log(`原来的服务没了，换由 ${now.owner} 接手`); return; }
    if (now && !now.owner) { state.owner = 0; return; }
    if (!server.recording?.()) quit();
  }, 1000);
} else {
  let context = await ready();
  // 换了主人（服务重启过，或改由命令行直接开）就记下来
  if (command === 'start' && (state.owner || 0) !== owner) { state.owner = owner; if (context) await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 }); }
  if (command === 'status') {
    if (!context) { console.log('录音服务尚未启动。'); process.exit(1); }
    console.log(JSON.stringify({ ...context, url }));
  } else if (command === 'start') {
    if (context && context.projectDir !== desired) {
      const response = await request('/api/context', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectDir: desired }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      state.projectDir = desired; await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 });
    } else if (!context) {
      state.projectDir = desired; await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 });
      const log = await open(path.join(runtimeDir, 'server.log'), 'a', 0o600);
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve', '--project-dir', desired], { detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
      child.unref(); await log.close();
      const deadline = Date.now() + 10000;
      while (!context && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 200)); context = await ready(); }
      if (!context) throw new Error('固定端口未能启动，请查看 .local/voice-recorder/server.log；不要改端口或重建页面');
    }
    console.log(`录音页面：${url}\n作品：${path.basename(desired)}\n录音保存在：${path.join(desired, 'sources')}`);
  } else throw new Error('用法：voice-recorder.mjs start [--project 中文作品名] | status');
}
