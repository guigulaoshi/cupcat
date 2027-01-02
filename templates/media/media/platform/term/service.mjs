// 平台的对话服务（对话页和终端；任何命令行 Agent 都能用，Agent 操作电脑的权限也不能缺）：
// 一条一个会话（哪一条在哪个目录、开起来打什么命令由用的一方的 resolve 定），终端方式的会话是那个目录里的一个登录 shell，跑在伪终端里（pty-bridge.py）；
// 命令行 Agent（claude、codex、agy……）原样在里面以交互模式运行。
// 网页（term.html，xterm.js）只是窗口：关掉页面、切到别的页，会话照跑；再接上时补上最近的屏幕内容；几个窗口可以接同一个会话。
// 单独一个进程：和主服务互不拖累（重启主服务不打断对话）。只听 127.0.0.1，要口令（运行目录 term.json，只有本人读得到）。
// 这个进程要由自媒体应用带起来（scripts/start.mjs）：macOS 的“辅助功能”“屏幕录制”权限是按“谁带起来的”算的，
// 从别的程序里起它，里面的 Agent 操作电脑的权限就算到那个程序头上（实测）。
import { loginEnv, sessionVar } from '../agent/login-env.mjs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../agent/jsonfile.mjs';
import { createAgentHost } from '../agent/host.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILES = { '/term': ['term.html', 'text/html; charset=utf-8'], '/chat': ['../agent/chat.html', 'text/html; charset=utf-8'], '/chat.js': ['../agent/chat.js', 'text/javascript; charset=utf-8'], '/chat.css': ['../agent/chat.css', 'text/css; charset=utf-8'], '/term.js': ['term.js', 'text/javascript; charset=utf-8'], '/term.css': ['term.css', 'text/css; charset=utf-8'], '/vendor/xterm.js': ['vendor/xterm.js', 'text/javascript; charset=utf-8'], '/vendor/xterm.css': ['vendor/xterm.css', 'text/css; charset=utf-8'], '/loading.svg': ['../../web/loading.svg', 'image/svg+xml'], '/tone.js': ['../../web/tone.js', 'text/javascript; charset=utf-8'], '/lang.js': ['../../web/lang.js', 'text/javascript; charset=utf-8'], '/lang-en.js': ['../../web/lang-en.js', 'text/javascript; charset=utf-8'] };
// 每个会话留最近这么多输出，窗口重新接上时补屏
const KEEP = 400000;
// 会话是点开才开的，开了就一直留着它的命令行进程（每次重新接都要把几百兆的对话重读一遍，慢）。
// 只有没有窗口接着、这么久没有输出也没有按键的才关（项目多了，终端会话不能一直全开着）：
// 剪辑页最多留六个框接着，被撤掉框的那些过了这么久才收；再点开，从对话记录里接上，不丢东西。
const IDLE_MS = 2 * 3600000;
// 终端自己报的焦点（ESC [ I / ESC [ O）和鼠标（SGR 格式 ESC [ < 键;列;行 M/m，键码带 32 是移动）。
// 一段输入分三种：有按键（keys）；只有这些报告、里头有焦点或点击滚轮（report）；只有鼠标移动（move）
const REPORT = /\x1b\[(?:[IO]|<(\d+);\d+;\d+[Mm])/g;
const inputKind = text => { let click = false; const rest = text.replace(REPORT, (_, code) => { if (!(Number(code) & 32)) click = true; return ''; }); return rest ? 'keys' : click ? 'report' : 'move'; };
// Claude 收到焦点一秒后看剪贴板，有图就在底下提示一行、八秒后收掉，两次都重画；这段时间的输出不算有新东西
const CALM_MS = 12000, IDLE_AFTER_MS = 8000;
const UPLOAD_MAX = 30 << 20;
const UPLOAD_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf' };

// 会话里的环境：别把起这个服务的那个 Agent 的会话变量带进去；PATH 补上常见位置（从图形程序里起来时没有 Homebrew）。
export function sessionEnv(base, extra) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (sessionVar(k) || ['CLAUDECODE', 'AI_AGENT', 'BAGGAGE', 'CLAUDE_PID'].includes(k)) continue;
    env[k] = v;
  }
  const home = homedir();
  const parts = new Set([path.join(home, '.local/bin'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', ...(env.PATH || '').split(':').filter(Boolean), '/usr/bin', '/bin', '/usr/sbin', '/sbin']);
  return { ...loginEnv({ ...env, PATH: [...parts].join(':') }), TERM: 'xterm-256color', LANG: env.LANG || 'zh_CN.UTF-8', LC_CTYPE: env.LC_CTYPE || 'zh_CN.UTF-8', ...extra };
}

// 用的一方交进来：idOk 认一条的编号；resolve(id) 回这一条在哪个目录、开起来打什么命令；onNative 对话里新开了一段时报一声；uploadDir(cwd) 贴进来的文件存哪（回空存运行目录）
export async function createTerm({ port = 4359, runtimeDir, tokenFile = '', shell = ['/bin/zsh', '-l'], bridge = path.join(here, 'pty-bridge.py'), python = '/usr/bin/python3', idOk = id => typeof id === 'string' && /^[^\/\\\x00-\x1f]{1,200}$/.test(id), resolve = async () => null, onNative = () => {}, uploadDir = () => '', idleMs = IDLE_MS, sweepMs = 60000, drivers, agentTune } = {}) {
  await mkdir(runtimeDir, { recursive: true });
  // 口令重启也不换（网页里记着的还能用）；文件只有本人读得到；tokenFile 给了就记在那里（钥匙目录），不然在运行目录
  const file = tokenFile || path.join(runtimeDir, 'term.json');
  if (tokenFile) await mkdir(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
  const saved = await readJson(file, {});
  const token = /^[0-9a-f]{32,}$/.test(saved.token || '') ? saved.token : randomBytes(24).toString('hex');
  const sessions = new Map(), fails = new Map();
  // 对话（不是终端）的会话：见 platform/agent/host.mjs。一条要么是终端、要么是对话
  const agents = createAgentHost({ runtimeDir, onNative, ...(drivers ? { drivers } : {}), ...(agentTune ? { tune: agentTune } : {}) });
  const ptyOpen = id => { const s = sessions.get(id); return !!s && !s.exited; };

  // 会话里直接跑那条命令（登录 shell 的 -c），不先开 shell 再替人打：用户不该看到 shell 的存在，
  // 替人打的话命令一结束就露出 shell 提示符，页面上的鼠标位置码还会混进命令里。命令结束会话就结束，页面自己再接（见 /api/open）。
  function open(id, cwd, command, cols = 100, rows = 30) {
    const child = spawn(python, [bridge, String(cols), String(rows), ...shell, '-c', command], { cwd, env: sessionEnv(process.env, { CUPCAT_EDIT_ID: id, CUPCAT_EDIT_DIR: cwd }), stdio: ['pipe', 'pipe', 'ignore', 'pipe'] });
    const s = { id, cwd, child, chunks: [], size: 0, clients: new Set(), cols, rows, exited: false, startedAt: Date.now(), activeAt: Date.now(), outAt: 0, quiet: Date.now() + 20000, calm: 0 };
    // outAt：最近一次“有新东西”的时间，剪辑页左栏的黄点按它亮（黄点表示有新东西，不是会话开着）。
    // 刚开会话（接上对话时整段重画）、窗口改大小（程序整屏重画）、终端只报了焦点或鼠标（切到这一页、点一下、滚一下，程序跟着重画）之后几秒的输出不算新东西。
    const out = data => {
      s.activeAt = Date.now();
      if (Date.now() > s.quiet && Date.now() > s.calm) s.outAt = Date.now();
      s.chunks.push(data); s.size += data.length;
      while (s.size > KEEP && s.chunks.length > 1) s.size -= s.chunks.shift().length;
      for (const res of s.clients) res.write(`data: ${data.toString('base64')}\n\n`);
    };
    child.stdout.on('data', out);
    // 跑的那条命令接上这一条的对话：找得到做这个视频的那段 Claude 对话就是 claude --resume 它的编号；找不到、又是正在剪的，
    // 就是设置里选的那个 Agent，先试“接着这个目录里上一次的聊”，没聊过（它报错退出）就新开。对话记录由各家命令行自己存在本机。
    child.on('error', () => { s.exited = true; });
    child.on('exit', () => {
      s.exited = true;
      // 起来没多久就结束的记一笔：连着几次就是起不来，别一直重开（见 /api/open）
      if (!s.closing && Date.now() - s.startedAt < 15000) fails.set(id, [...(fails.get(id) || []).filter(t => Date.now() - t < 120000), Date.now()]);
      for (const res of s.clients) res.write('event: gone\ndata: 1\n\n');
    });
    for (const pipe of [child.stdin, child.stdio[3]]) pipe.on('error', () => {});
    sessions.set(id, s);
    return s;
  }
  // 改了大小告诉每个接着的窗口（电脑和手机同时接着一个会话、大小不同）：别的窗口下次有人在那边打字时再把大小要回去，见 term.js
  const resize = (s, cols, rows) => {
    s.quiet = Math.max(s.quiet, Date.now() + 3000); s.cols = cols; s.rows = rows;
    if (!s.exited) s.child.stdio[3].write(`resize ${cols} ${rows}\n`);
    for (const res of s.clients) res.write(`event: size\ndata: ${cols},${rows}\n\n`);
  };
  const type = (s, data) => {
    s.activeAt = Date.now();
    // 切到这一页、点一下、滚一下，程序跟着重画，不是 Agent 在干活。只在它本来闲着时压；Agent 正出着字就不压，不然一直滚着会把它真在干活也压掉。
    // 一打字就不压了：刚打进去的话 Agent 马上回的字要算
    const kind = inputKind(data.toString('latin1'));
    if (kind === 'keys') s.calm = 0;
    else if (kind === 'report' && Date.now() - s.outAt > IDLE_AFTER_MS) s.calm = Date.now() + CALM_MS;
    if (!s.exited) s.child.stdin.write(data);
  };
  // 收掉一个会话：关掉桥的输入，桥自己把那个终端上的进程都带走（见 pty-bridge.py 的 sweep）；五秒还没退就强行结束
  function close(id) {
    const s = sessions.get(id); if (!s) return;
    s.closing = true;
    if (!s.exited) { s.child.stdin.end(); const hard = setTimeout(() => { if (!s.exited) s.child.kill('SIGKILL'); }, 5000); hard.unref(); }
    for (const res of s.clients) res.end();
    sessions.delete(id);
  }

  const sweep = setInterval(() => { for (const s of [...sessions.values()]) if (s.exited || (!s.clients.size && Date.now() - s.activeAt > idleMs)) close(s.id); agents.sweep(idleMs); }, sweepMs);
  sweep.unref();
  const tokenOk = value => { const a = Buffer.from(String(value || '')), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };
  const readBody = (req, max) => new Promise((resolve, reject) => {
    const parts = []; let size = 0;
    // 超了不掐连接：剩下的收掉丢弃，那头才收得到这句回话
    req.on('data', d => { size += d.length; if (size > max) { parts.length = 0; reject(new Error('太大了')); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts))); req.on('error', reject);
  });

  // 贴图、拖文件：存进 uploadDir 给的目录，没给的存进运行目录
  async function saveUpload(req, cwd) {
    const ext = UPLOAD_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim()];
    if (!ext) return { error: '只收图片和 PDF' };
    const bytes = await readBody(req, UPLOAD_MAX);
    const dir = (cwd && uploadDir(cwd)) || path.join(runtimeDir, 'term-files');
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const saved = path.join(dir, `贴进来的-${stamp}-${randomBytes(2).toString('hex')}${ext}`);
    await writeFile(saved, bytes, { mode: 0o600 });
    return { file: saved };
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, value, type = 'application/json; charset=utf-8') => {
      const body = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
      // 只让本机的页面（自媒体的剪辑页）把它放进框里
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors http://127.0.0.1:* http://localhost:*", 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return send(400, { error: '请求格式不正确' }); }
    try {
      // 只认本机地址（挡住别的网站借域名解析绕进来）；改东西的请求只认自己这个来源发的
      const actual = server.address().port;
      if (!new RegExp(`^(127\\.0\\.0\\.1|localhost):${actual}$`).test(req.headers.host || '')) return send(403, { error: '只接受本机访问' });
      const origin = req.headers.origin;
      if (req.method !== 'GET' && origin && ![`http://127.0.0.1:${actual}`, `http://localhost:${actual}`].includes(origin)) return send(403, { error: '来源不对' });
      // 进门：自媒体的服务带着口令把页面跳过来，这里记一个只有服务端读得到的 Cookie，再跳到干净的地址
      if (req.method === 'GET' && url.pathname === '/enter') {
        if (!tokenOk(url.searchParams.get('t'))) return send(403, { error: '口令不对' });
        const next = new URLSearchParams(); for (const k of ['id', 'tone']) if (url.searchParams.has(k)) next.set(k, url.searchParams.get(k));
        res.writeHead(302, { Location: `${url.searchParams.get('page') === 'chat' ? 'chat' : 'term'}?${next}`, 'Set-Cookie': `cupcat_term=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      const cookie = /(?:^|;\s*)(?:cupcat|hive)_term=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1];
      const bearer = /^Bearer ([0-9a-f]+)$/.exec(req.headers.authorization || '')?.[1];
      if (!tokenOk(cookie) && !tokenOk(bearer)) return send(403, { error: '请从自媒体的剪辑页打开' });

      // 终端页和对话页按这一条现在用哪个互相跳（剪辑页、手机都只管打开，不用知道）
      if (req.method === 'GET' && (url.pathname === '/term' || url.pathname === '/chat') && idOk(url.searchParams.get('id') ?? '')) {
        const want = await agents.modeOf(url.searchParams.get('id'), ptyOpen(url.searchParams.get('id')));
        if (`/${want === 'chat' ? 'chat' : 'term'}` !== url.pathname) { res.writeHead(302, { Location: `${want === 'chat' ? 'chat' : 'term'}${url.search}`, 'Cache-Control': 'no-store' }); return res.end(); }
      }
      if (req.method === 'GET' && FILES[url.pathname]) { const [name, type] = FILES[url.pathname]; return send(200, await readFile(path.join(here, name)), type); }
      if (req.method === 'GET' && url.pathname === '/api/sessions') return send(200, { sessions: [...[...sessions.values()].filter(s => !s.exited).map(s => ({ id: s.id, kind: 'term', startedAt: s.startedAt, outAt: s.outAt })), ...agents.list()] });

      const id = url.searchParams.get('id') ?? '';
      if (!idOk(id)) return send(400, { error: '编号不对' });
      if (req.method === 'POST' && url.pathname === '/api/open') {
        const size = JSON.parse((await readBody(req, 2000)).toString() || '{}');
        const cols = Math.max(20, Math.min(500, Number(size.cols) || 100)), rows = Math.max(5, Math.min(200, Number(size.rows) || 30));
        const chat = await agents.modeOf(id, ptyOpen(id)) === 'chat';
        // 已经开着的就是它
        const had = chat ? agents.get(id) : sessions.get(id);
        // 终端页来开、这一条却是对话：叫它跳到对话页（终端页开着时别人换成了对话）
        if (chat && size.page === 'term') return send(409, { chat: true });
        if (chat && had && had.phase !== 'gone') return send(200, { id, kind: 'chat', startedAt: had.startedAt });
        if (!chat && had && !had.exited) return send(200, { id, kind: 'term', startedAt: had.startedAt });
        // 两分钟里起来就结束了三次：不再自己重开，页面上让人点「再试一次」（retry）
        if (size.retry) fails.delete(id);
        if ((fails.get(id) || []).filter(t => Date.now() - t < 120000).length >= 3) return send(503, { stuck: true });
        const where = await resolve(id);
        if (!where) return send(404, { error: '清单里没有这一条' });
        // 这段对话刚刚还在 Claude 应用里聊着：同一段对话不能两边同时聊，等人点「接过来」（take）再接
        if (where.busy && !size.take) return send(409, { busy: true });
        // 对话方式：设置里选的 Agent 能用对话方式就开对话；不能的（自己加的命令）这一条换回终端
        if (chat && where.spec?.agent) {
          if (!agents.canChat(where.spec.agent)) await agents.setMode(id, 'term');
          else {
            if (ptyOpen(id)) close(id);
            try { const s = await agents.open(id, where); return send(200, { id, kind: 'chat', startedAt: s.startedAt }); }
            catch (e) { fails.set(id, [...(fails.get(id) || []).filter(t => Date.now() - t < 120000), Date.now()]); return send(502, { error: String(e?.message || e).slice(0, 300) }); }
          }
          if (size.page === 'chat') return send(409, { term: true });
        }
        // 这一条没法用对话方式（清单只给了终端命令）：记成终端，对话页来开的回终端页
        if (chat && !where.spec?.agent && (where.command || where.take)) { await agents.setMode(id, 'term'); if (size.page === 'chat') return send(409, { term: true }); }
        if (chat && agents.get(id)) agents.close(id);
        let command = where.busy ? where.take : where.command;
        // 没有可接的对话（剪辑页这时显示「复活」）：不开光秃秃的 shell
        if (!command) return send(409, { revive: true });
        // 等着查目录、换方式的时候别的窗口先开好了：接那一个，不起第二个
        const other = sessions.get(id);
        if (other && !other.exited) return send(200, { id, kind: 'term', startedAt: other.startedAt });
        const s = open(id, where.cwd, command, cols, rows);
        return send(200, { id: s.id, kind: 'term', startedAt: s.startedAt });
      }
      if (req.method === 'POST' && url.pathname === '/api/mode') {
        const j = JSON.parse((await readBody(req, 2000)).toString() || '{}');
        await agents.setMode(id, j.mode);
        if (j.mode !== 'term') close(id);
        return send(200, { mode: j.mode === 'term' ? 'term' : 'chat' });
      }
      if (req.method === 'POST' && url.pathname === '/api/close') { close(id); agents.close(id); return send(200, {}); }
      if (await agents.handle({ req, res, url, id, send, readBody })) return;
      if (req.method === 'POST' && url.pathname === '/api/file' && agents.get(id) && !sessions.get(id)) return send(200, await saveUpload(req, agents.get(id).cwd));
      const s = sessions.get(id);
      if (!s) return send(404, { error: '这一条还没有会话' });
      if (req.method === 'GET' && url.pathname === '/api/out') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        // 补屏单独标出来（replay）：里面有程序当时问终端的话（“你是什么终端”之类），页面重放时不能再答一遍，不然答案会被当成键盘输入打进去
        if (s.size) res.write(`event: replay\ndata: ${Buffer.concat(s.chunks).toString('base64')}\n\n`);
        if (s.exited) res.write('event: gone\ndata: 1\n\n');
        s.clients.add(res);
        const beat = setInterval(() => res.write(': 在\n\n'), 20000);
        req.on('close', () => { clearInterval(beat); s.clients.delete(res); s.activeAt = Date.now(); });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/in') { type(s, await readBody(req, 1 << 20)); return send(200, {}); }
      if (req.method === 'POST' && url.pathname === '/api/resize') {
        const j = JSON.parse((await readBody(req, 2000)).toString());
        const cols = Math.max(20, Math.min(500, Number(j.cols) || 0)), rows = Math.max(5, Math.min(200, Number(j.rows) || 0));
        // 新接上的窗口大小没变时，程序不会重画；先差一行再改回来，逼它把整屏重画一遍
        if (j.redraw && cols === s.cols && rows === s.rows) { resize(s, cols, Math.max(5, rows - 1)); setTimeout(() => resize(s, cols, rows), 60); } else resize(s, cols, rows);
        return send(200, {});
      }
      // 往终端里贴图、拖文件：会话在某个视频项目的目录里就存进它的 drafts/，别的存进运行目录；把路径打进终端（命令行 Agent 不收附件，认路径）
      if (req.method === 'POST' && url.pathname === '/api/file') {
        const got = await saveUpload(req, s.cwd);
        if (got.file) type(s, `'${got.file.replace(/'/g, "'\\''")}' `);
        return send(got.file ? 200 : 400, got);
      }
      return send(404, { error: '没有这一页' });
    } catch (e) {
      const msg = String(e?.message || e);
      const sys = (!e?.status && typeof e?.code === 'string' && /^E[A-Z]+$/.test(e.code)) || /[/\\]\S+[/\\]/.test(msg);
      if (sys) { console.error('终端服务出错：', msg); return send(500, { error: '操作失败，请稍后再试' }); }
      return send(500, { error: msg.slice(0, 200) });
    }
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  await writeJson(file, { port: server.address().port, token });
  return { server, token, port: server.address().port, sessions, agents, close: () => { clearInterval(sweep); for (const k of [...sessions.keys()]) close(k); agents.closeAll(); return new Promise(r => server.close(r)); } };
}

