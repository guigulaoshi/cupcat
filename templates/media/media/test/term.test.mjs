import test from 'node:test';
import { useProbe } from '../platform/agent/login-env.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, readlink, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createTerm, sessionEnv } from '../term/term-server.mjs';
import { createEditProjects, findMainRoot, idOk, matchProject, nameOk } from '../edit/edit-projects.mjs';
import { until as waitFor } from './until.mjs';
import { shellOf as shellOfRaw, AUTO_FLAGS } from '../platform/agent/agents.mjs';
// 终端里开的各家都带全自动开关（下面别的断言看的是去掉它以后的）
const strip = v => String(v).replace(/ ?--dangerously-(skip-permissions|bypass-approvals-and-sandbox)/g, '');
const shellOf = (...a) => { const s = shellOfRaw(...a); return { ...s, flags: strip(s.flags).trim(), start: strip(s.start), resume: strip(s.resume) }; };
import { ingest } from '../common/db.mjs';
// 库里记一条发布记录
const pub = (db, project, row) => ingest([{ record_type: 'video_record', project, kind: 'publish', target: 'douyin', status: 'scheduled', ...row }], { db });

// 一套临时的仓库（videos/ 下一个项目）和终端服务；会话里跑 /bin/sh（不读本机的 shell 配置，快、结果固定）。
// 哪一条在哪个目录、跑什么命令用假的：p:测试项目 在项目目录里，先 echo 一行再换成交互的 sh（当它是 Agent）；v:0123456789ab 在仓库主目录里只跑交互的 sh；
// p:起不来 一开就结束；p:正忙 在 Claude 应用里聊着，要「接过来」；p:没对话 没有可接的对话。
async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'term-')));
  const dir = path.join(root, 'videos', '测试项目');
  await mkdir(path.join(dir, 'final'), { recursive: true });
  const table = { 'p:测试项目': { cwd: dir, command: 'echo auto-$((2+3)); exec /bin/sh' }, 'v:0123456789ab': { cwd: root, command: 'exec /bin/sh' }, 'p:起不来': { cwd: root, command: 'exit 3' },
    'p:正忙': { cwd: root, command: '', busy: true, take: 'echo taken; exec /bin/sh' }, 'p:没对话': { cwd: root, command: '', revive: true } };
  const resolve = async id => table[id] || null;
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], resolve });
  const base = `http://127.0.0.1:${term.port}`, cookie = `cupcat_term=${term.token}`;
  const call = (p, { method = 'GET', body, headers = {} } = {}) => fetch(base + p, { method, body, headers: { Cookie: cookie, ...headers }, redirect: 'manual' });
  // 接上输出，攒到出现要等的那段字；kinds 记每一段是补屏（replay）还是新来的（message）
  const kinds = [];
  const until = async (id, want, ms = 8000) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
    let seen = ''; kinds.length = 0;
    try {
      const res = await call(`/api/out?id=${encodeURIComponent(id)}`);
      const reader = res.body.getReader(); ctl.signal.addEventListener('abort', () => reader.cancel());
      let pending = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += Buffer.from(value).toString();
        for (let i; (i = pending.indexOf('\n\n')) >= 0; pending = pending.slice(i + 2)) { const block = pending.slice(0, i), m = /^data: (.*)$/m.exec(block), kind = /^event: (\w+)$/m.exec(block)?.[1] || 'message'; if (m && kind !== 'gone') { seen += Buffer.from(m[1], 'base64').toString(); kinds.push(kind); } }
        if (seen.includes(want)) { reader.cancel(); break; }
      }
    } finally { clearTimeout(timer); }
    assert.ok(seen.includes(want), `等不到「${want}」，收到的是：${JSON.stringify(seen.slice(-300))}`);
    return seen;
  };
  return { root, dir, term, base, call, until, kinds };
}
const Q = `?id=${encodeURIComponent('p:测试项目')}`;
// resolve 回的 spec（对话方式用的）另外测；这里只比终端那部分
const bare = w => { if (!w) return w; const { spec, ...rest } = w; return rest; };
const noTune = ({ tune, ...rest }) => rest;

test('终端服务：没口令、不是本机地址、别的来源一律不理；带口令进门后记 Cookie 再跳到干净地址；口令文件只有本人读得到、重启不换', async () => {
  const { root, term, base, call } = await setup();
  try {
    assert.equal((await fetch(`${base}/term`)).status, 403);
    assert.equal((await fetch(`${base}/api/sessions`, { headers: { Cookie: 'cupcat_term=abc' } })).status, 403);
    // 别的域名解析到本机再连过来（fetch 不让改 Host，用原始请求发）
    const rebound = await new Promise((done, fail) => http.get({ host: '127.0.0.1', port: term.port, path: '/api/sessions', headers: { Host: 'evil.example', Cookie: `cupcat_term=${term.token}` } }, r => { r.resume(); done(r.statusCode); }).on('error', fail));
    assert.equal(rebound, 403);
    assert.equal((await call('/api/open' + Q, { method: 'POST', body: '{}', headers: { Origin: 'http://evil.example' } })).status, 403);
    assert.equal((await fetch(`${base}/enter?t=wrong`, { redirect: 'manual' })).status, 403);
    const enter = await fetch(`${base}/enter?t=${term.token}&id=${encodeURIComponent('p:测试项目')}&tone=dark&x=1`, { redirect: 'manual' });
    assert.equal(enter.status, 302);
    assert.equal(enter.headers.get('location'), `term?id=${encodeURIComponent('p:测试项目')}&tone=dark`);
    assert.match(enter.headers.get('set-cookie'), new RegExp(`^cupcat_term=${term.token}; .*HttpOnly; SameSite=Strict`));
    const page = await call('/term');
    assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /frame-ancestors http:\/\/127\.0\.0\.1:\*/);
    assert.equal((await call('/vendor/xterm.js')).status, 200);
    const file = path.join(root, 'run', 'term.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).token, term.token);
    await term.close();
    const again = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], resolve: async () => null });
    assert.equal(again.token, term.token, '重启后口令还是那个');
    await again.close();
  } finally { await term.close().catch(() => {}); }
});

test('终端服务：会话开在清单定的目录里，直接跑清单定的那条命令（不露 shell）；打进去的命令有回应；改大小生效；后接上的窗口补得到之前的内容；关掉就没了', async () => {
  const { dir, term, call, until, kinds } = await setup();
  try {
    assert.equal((await call('/api/open?id=' + encodeURIComponent('p:没有的'), { method: 'POST', body: '{}' })).status, 404, '清单里没有的不开');
    for (const bad of ['..', 'p:../x', 'x:1', '']) assert.equal((await call('/api/open?id=' + encodeURIComponent(bad), { method: 'POST', body: '{}' })).status, 400, bad);
    assert.equal((await call('/api/in' + Q, { method: 'POST', body: 'x' })).status, 404, '没开过的会话不收按键');
    assert.equal((await call('/api/open' + Q, { method: 'POST', body: JSON.stringify({ cols: 90, rows: 20 }) })).status, 200);
    assert.deepEqual((await (await call('/api/sessions')).json()).sessions.map(s => s.id), ['p:测试项目']);
    await until('p:测试项目', 'auto-5');
    await call('/api/in' + Q, { method: 'POST', body: 'echo dir=$PWD id=$CUPCAT_EDIT_ID sum=$((6*7)); stty size\r' });
    const first = await until('p:测试项目', '20 90');
    assert.ok(first.includes(`dir=${dir} id=p:测试项目 sum=42`), first);
    await call('/api/resize' + Q, { method: 'POST', body: JSON.stringify({ cols: 120, rows: 33 }) });
    await call('/api/in' + Q, { method: 'POST', body: 'stty size\r' });
    const later = await until('p:测试项目', '33 120');
    assert.ok(later.includes('sum=42'), '后接上的窗口先补上之前的内容');
    assert.equal(kinds[0], 'replay', '补屏那一段单独标着，页面重放时不往回送');
    // 再开一次同一条：还是原来那个会话，不另起、也不再打一遍命令
    const before = term.sessions.get('p:测试项目').child.pid;
    await call('/api/open' + Q, { method: 'POST', body: '{}' });
    assert.equal(term.sessions.get('p:测试项目').child.pid, before);
    assert.equal((await call('/api/close' + Q, { method: 'POST' })).status, 200);
    assert.deepEqual((await (await call('/api/sessions')).json()).sessions, []);
  } finally { await term.close(); }
});

test('终端服务：只报了焦点、点击、滚轮之后程序跟着出的字不算有新东西（剪辑页不因此当 Agent 在干活）；鼠标只是移过去、打了字、Agent 本来就在出字时照算', async () => {
  const { term, call, until } = await setup();
  const s = () => term.sessions.get('p:测试项目');
  const outAt = async () => (await (await call('/api/sessions')).json()).sessions[0].outAt;
  // sh 的行编辑会把打进去的字回显出来（认不得的 ESC [ 连同后面一个字换成一声响铃 \x07，再后面的字照写）：回显是这次输入引出的输出，等回显全到了再看算没算新东西
  const shown = () => Buffer.concat(s().chunks).toString();
  const send = async body => {
    const echo = body.replace(/\x1b\[./g, '\x07').replace(/\r$/, ''), from = shown().length;
    await call('/api/in' + Q, { method: 'POST', body });
    await waitFor(() => shown().slice(from).includes(echo), `终端回显 ${JSON.stringify(echo)}`);
  };
  const fresh = () => { s().quiet = 0; s().calm = 0; s().outAt = 0; };
  try {
    await call('/api/open' + Q, { method: 'POST', body: '{}' });
    await until('p:测试项目', '$ ');
    fresh();
    for (const report of ['\x1b[I', '\x1b[O', '\x1b[<64;10;5M', '\x1b[<35;30;10M\x1b[<0;3;4M\x1b[<0;3;4m']) {
      await send(report);
      assert.equal(await outAt(), 0, JSON.stringify(report));
    }
    fresh();
    await send('\x1b[<35;30;10M');
    assert.ok(await outAt() > 0, '鼠标只是移过去不压');
    fresh();
    await send('\x1b[I');
    await send('echo typed\r');
    assert.ok(await outAt() > 0, '打了字就不压');
    s().calm = 0; s().outAt = Date.now() - 1000;
    const before = s().outAt;
    await send('\x1b[I');
    assert.ok(await outAt() > before, 'Agent 本来就在出字时不压');
  } finally { await term.close(); }
});

test('终端服务：命令结束会话就结束、再开就重开；一开就结束连着三次就不再自己重开，点「再试一次」才开；Claude 应用里正聊着的要「接过来」；没有对话的不开 shell', async () => {
  const { term, call, until } = await setup();
  const open = (id, body = {}) => call('/api/open?id=' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify(body) });
  const gone = async id => { for (let i = 0; i < 50 && !term.sessions.get(id)?.exited; i++) await new Promise(r => setTimeout(r, 50)); assert.ok(term.sessions.get(id).exited, id); };
  try {
    for (let i = 0; i < 3; i++) { assert.equal((await open('p:起不来')).status, 200, `第 ${i + 1} 次`); await gone('p:起不来'); }
    assert.deepEqual([(await open('p:起不来')).status], [503], '连着三次一开就结束：不再自己重开');
    assert.equal((await open('p:起不来', { retry: true })).status, 200, '点了「再试一次」');
    assert.equal((await open('p:正忙')).status, 409);
    assert.equal((await open('p:正忙', { take: true })).status, 200);
    await until('p:正忙', 'taken');
    assert.equal((await open('p:没对话')).status, 409);
    assert.ok(!term.sessions.has('p:没对话'), '没有可接的对话：不开光秃秃的 shell');
  } finally { await term.close(); }
});

test('终端服务：贴进来的图，会话在视频项目里就存进它的 drafts/，别的存进运行目录；路径打进终端；别的类型不收', async () => {
  const { root, dir, term, call, until } = await setup();
  const D = '?id=' + encodeURIComponent('v:0123456789ab'), png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  try {
    await call('/api/open' + Q, { method: 'POST', body: '{}' });
    assert.equal((await call('/api/file' + Q, { method: 'POST', body: 'x', headers: { 'Content-Type': 'text/html' } })).status, 400);
    assert.equal((await call('/api/file' + Q, { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } })).status, 200);
    const names = await readdir(path.join(dir, 'drafts'));
    assert.equal(names.length, 1); assert.match(names[0], /^贴进来的-\d{8}-\d{6}-[0-9a-f]{4}\.png$/);
    await until('p:测试项目', names[0]);
    await call('/api/open' + D, { method: 'POST', body: '{}' });
    assert.equal((await call('/api/file' + D, { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } })).status, 200);
    assert.equal((await readdir(path.join(root, 'run', 'term-files'))).length, 1);
  } finally { await term.close(); }
});

test('会话的环境：不带起服务那一方的 Agent 会话变量；自己加的 Agent 用命令的第一个词开', t => {
  useProbe(() => true); t.after(() => useProbe());   // 有订阅登录
  const env = sessionEnv({ PATH: '/x/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'k', HOME: '/h', KEEP: 'yes' }, { CUPCAT_EDIT_ID: 'p:x' });
  assert.deepEqual([env.CLAUDECODE, env.CLAUDE_CODE_ENTRYPOINT, env.ANTHROPIC_API_KEY, env.KEEP, env.CUPCAT_EDIT_ID, env.TERM], [undefined, undefined, undefined, 'yes', 'p:x', 'xterm-256color']);
  assert.ok(env.PATH.split(':').includes('/x/bin') && env.PATH.split(':').includes('/opt/homebrew/bin'));
  assert.deepEqual(noTune(shellOf({ id: 'mine', command: 'my-agent -p {prompt}' })), { id: 'mine', flags: '', start: 'my-agent', resume: '' });
  for (const id of ['claude', 'codex', 'antigravity']) { const s = shellOfRaw({ id, command: id }); assert.ok(s.start.endsWith(AUTO_FLAGS[id]) && s.resume.endsWith(AUTO_FLAGS[id]) && s.flags.includes(AUTO_FLAGS[id]), `${id} 终端里全自动：${s.start}`); }
  assert.equal(shellOfRaw({ id: 'mine', command: 'my-agent' }).start, 'my-agent', '自己加的不乱加开关');
  assert.equal(shellOf({ id: 'claude', command: 'claude -p', shell: 'my-claude' }).custom, true, '内置 Agent 改过命令的记一笔（对话方式不用它）');
  assert.deepEqual(noTune(shellOf({ id: 'codex', command: 'codex exec' })), { id: 'codex', flags: '', start: 'codex', resume: 'codex resume --last' });
  // 模型、强度：开会话、接着聊都带上；不认识的强度、带怪字的模型名不要
  assert.deepEqual(noTune(shellOf({ id: 'claude', command: 'claude -p' }, { model: 'fable', effort: 'high' }, '')), { id: 'claude', flags: '--model fable --effort high', start: 'claude --model fable --effort high', resume: 'claude --continue --model fable --effort high' });
  assert.equal(shellOf({ id: 'codex', command: 'codex exec' }, { model: 'gpt-5.5', effort: 'medium' }).start, 'codex -m gpt-5.5 -c model_reasoning_effort=medium');
  assert.equal(shellOf({ id: 'antigravity', command: 'agy -p' }, { model: 'x; rm -rf /', effort: 'huge' }).start, 'agy');
  // 上下文：选 100 万写成 'opus[1m]'（带引号，zsh 不当通配符）；没选模型就用 Claude 设置里的；默认跟 Claude 设置走（设置里是 [1m] 就带上）
  const claude = (tune, base) => shellOf({ id: 'claude', command: 'claude -p' }, tune, base).start;
  assert.equal(claude({ model: 'opus', effort: 'medium' }, 'opus[1m]'), "claude --model 'opus[1m]' --effort medium", '选了模型、上下文默认：Claude 设置里是 100 万就不被盖成 20 万');
  assert.equal(claude({ model: 'opus', effort: 'medium' }, 'opus'), 'claude --model opus --effort medium');
  assert.equal(claude({ model: 'fable', context: '1m' }, ''), "claude --model 'fable[1m]'");
  assert.equal(claude({ model: 'opus', context: '200k' }, 'opus[1m]'), 'claude --model opus', '选 20 万就是 20 万');
  assert.equal(claude({ context: '1m' }, 'sonnet'), "claude --model 'sonnet[1m]'", '模型默认、选 100 万：用 Claude 设置里的模型');
  assert.equal(claude({ context: '200k' }, 'opus[1m]'), 'claude --model opus');
  assert.equal(claude({}, 'opus[1m]'), 'claude', '全默认：什么都不带，Claude 自己按设置开');
  assert.equal(claude({ context: 'huge' }, 'opus'), 'claude', '不认的上下文不带');
});

// 一套假的仓库：videos/ 下三个目录（一个有素材在剪、一个只有文稿、一个有素材但已经发布过同名的），发布记录里三条视频，
// Claude 应用的会话清单里几段对话（做某个项目的、会话名对得上某条已发布视频的、刚刚还在聊的、只是做工具的、别的工作区的、对话记录没了的）。
async function desk() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'desk-')));
  const repo = path.join(root, 'repo'), other = path.join(root, 'other'), store = path.join(root, 'sessions', 'a', 'b'), logs = path.join(root, 'logs');
  for (const d of [path.join(repo, 'videos', '晨跑日记', 'final'), path.join(repo, 'videos', '晨跑日记', 'sources'), path.join(repo, 'videos', '读书会', 'project'), path.join(repo, 'videos', '旧物改造', 'sources'), path.join(repo, 'wt', 'one'), other, store]) await mkdir(d, { recursive: true });
  await writeFile(path.join(repo, 'videos', '晨跑日记', 'final', '封面-竖.jpg'), 'x'); await writeFile(path.join(repo, 'videos', '晨跑日记', 'sources', 'a.mov'), 'x');
  await writeFile(path.join(repo, 'videos', '旧物改造', 'sources', 'b.mp4'), 'x'); await writeFile(path.join(repo, 'videos', '读书会', 'project', '歌词草稿.md'), 'x');
  const T = 1.8e12, said = (name, n) => `{"path":"${repo}/videos/${name}/project/x.json"}\n`.repeat(n);
  await utimes(path.join(repo, 'videos', '旧物改造'), new Date(T - 8e6), new Date(T - 8e6)); await utimes(path.join(repo, 'videos', '旧物改造', 'sources'), new Date(T - 8e6), new Date(T - 8e6));
  for (const d of ['', 'final', 'sources']) await utimes(path.join(repo, 'videos', '晨跑日记', d), new Date(T - 4e6), new Date(T - 4e6));
  const put = async (sid, cli, title, cwd, at, log = '{}') => {
    await writeFile(path.join(store, `${sid}.json`), JSON.stringify({ sessionId: sid, cliSessionId: cli, title, cwd, lastActivityAt: at }));
    if (log !== null) { const d = path.join(logs, cwd.replace(/[^a-zA-Z0-9]/g, '-')); await mkdir(d, { recursive: true }); const f = path.join(d, `${cli}.jsonl`); await writeFile(f, log); await utimes(f, new Date(at), new Date(at)); }
  };
  await put('local_aaaaaa', 'cli-aaaaaaaa', '日记动画', path.join(repo, 'wt', 'one'), T - 3e6, said('晨跑日记', 10) + said('旧物改造', 2));
  await put('local_bbbbbb', 'cli-bbbbbbbb', '周末去山里露营', path.join(repo, 'wt', 'gone'), T - 9e6);
  await put('local_cccccc', 'cli-cccccccc', '咖啡怎么冲', repo, T - 1e6, null);
  await put('local_dddddd', 'cli-dddddddd', '旧物改造', other, T - 2e6);
  await put('local_eeeeee', 'cli-eeeeeeee', '改造', repo, T - 5000, said('旧物改造', 9));
  await put('local_ffffff', 'cli-ffffffff', '自媒体', repo, T - 4e6, said('晨跑日记', 6) + said('旧物改造', 6) + said('读书会', 6));
  const published = async () => [
    { at: T - 5e7, title: '周末去山里露营', cover: 'https://p3.douyinpic.com/a.jpg', platforms: [] },
    { at: T - 3e7, title: '咖啡怎么冲？', cover: 'http://not-https.example/x.jpg', platforms: [] },
    { at: T - 2e7, title: '晨跑日记', cover: 'https://i0.hdslb.com/c.jpg', platforms: [] },
  ];
  const make = extra => createEditProjects({ mainRoot: repo, desktopDir: path.join(root, 'sessions'), transcriptRoot: logs, ownFile: path.join(root, 'own.json'), db: path.join(root, 'store.sqlite3'), cacheDir: path.join(root, 'cache'), now: () => T, agentShell: async () => ({ start: 'agy', resume: 'agy -c' }), published, ...extra });
  return { root, repo, T, make };
}

test('剪辑页的清单：正在剪的（有音视频素材的项目）在前，已经发布的在后；只有文稿的不列；已发布的标题对得上正在剪的项目就不重复列；一页一页给；新开的也在里面', async () => {
  const { root, repo, T, make } = await desk();
  const edit = make();
  const all = await edit.page(0, 30);
  assert.deepEqual(all.sessions.map(s => [s.id.slice(0, 2), s.title, s.local, s.thumb, s.cover || '']), [
    ['p:', '晨跑日记', true, true, ''],
    ['p:', '旧物改造', true, false, ''],
    ['v:', '咖啡怎么冲？', false, false, ''],
    ['v:', '周末去山里露营', false, false, 'https://p3.douyinpic.com/a.jpg'],
  ], '「读书会」只有文稿不列；已发布的「晨跑日记」并到正在剪的那一条上；不是 https 的封面不要');
  assert.equal(all.next, null);
  assert.deepEqual(all.sessions.map(s => s.pub), [false, false, true, true]);
  const one = await edit.page(0, 3), two = await edit.page(one.next, 3);
  assert.deepEqual([one.sessions.length, one.next, two.sessions.map(s => s.title), two.next], [3, 3, ['周末去山里露营'], null]);
  // 本地还留着的项目不管有没有发布记录、发布数据里有没有同名的，都算正在做；发布数据里对得上的那条不再单列
  const db = path.join(root, 'store.sqlite3');
  await pub(db, '旧物改造', { title: '咖啡怎么冲？' });
  const kept = await make().page(0, 30);
  // 项目表：本地的、库里有发布记录的项目各一行
  const { DatabaseSync } = await import('node:sqlite');
  const want = [['旧物改造', 'scheduled', 1], ['晨跑日记', 'editing', 1]];
  const projects = async () => { let rows = []; for (let i = 0; i < 40; i++) { const d = new DatabaseSync(db, { readOnly: true }); try { rows = d.prepare('SELECT name, status, local FROM works WHERE name IS NOT NULL ORDER BY name').all().map(r => [r.name, r.status, r.local]); } catch { /* 表还没建 */ } finally { d.close(); } if (JSON.stringify(rows) === JSON.stringify(want)) break; await new Promise(r => setTimeout(r, 100)); } return rows; };
  assert.deepEqual(await projects(), want);
  assert.deepEqual(kept.sessions.map(s => [s.title, s.local, s.pub]), [['晨跑日记', true, false], ['旧物改造', true, false], ['周末去山里露营', false, true]]);
  // 预定发布、还没到点的不算已经发布：排在本地项目后面、已发布前面，最近要发的在前
  const ahead = await make({ published: async () => [{ at: T - 5e7, title: '周末去山里露营', platforms: [] }, { at: T - 3e7, title: '咖啡怎么冲？', platforms: [] }, { at: T + 9e7, title: '圣诞后续', cover: '', platforms: [] }, { at: T - 1e3, title: '今晚的片', cover: '', scheduled: true, platforms: [] }] }).page(0, 30);
  assert.deepEqual(ahead.sessions.map(s => [s.title, s.pub, !!s.scheduled]), [['晨跑日记', false, false], ['今晚的片', false, true], ['圣诞后续', false, true], ['旧物改造', false, true], ['周末去山里露营', true, false]], '发布记录里平台是 scheduled 的本地项目算已预定');
  // 发布记录里定的时间：没到算已预定、排在按时间先后的位置；过了就回到正在做
  await pub(db, '旧物改造', { title: '咖啡怎么冲？', scheduled_at: new Date(T + 5e6).toISOString() });
  assert.deepEqual((await make().page(0, 30)).sessions.map(s => [s.title, !!s.scheduled]).slice(0, 2), [['晨跑日记', false], ['旧物改造', true]]);
  await pub(db, '旧物改造', { title: '咖啡怎么冲？', scheduled_at: new Date(T - 5e6).toISOString() });
  assert.deepEqual((await make().page(0, 30)).sessions.map(s => [s.title, !!s.scheduled]).slice(0, 2), [['晨跑日记', false], ['旧物改造', false]]);
  // 本地已经清掉、发布记录里定的时间还没到的：也列在已预定里；时间过了就不列（那时平台数据里有它）
  await pub(db, '清掉的片', { scheduled_at: new Date(T + 3e6).toISOString() });
  assert.deepEqual((await make().page(0, 30)).sessions.filter(s => s.scheduled).map(s => [s.title, s.local]), [['清掉的片', false]]);
  await pub(db, '清掉的片', { scheduled_at: new Date(T - 3e6).toISOString() });
  assert.ok(!(await make().page(0, 30)).sessions.some(s => s.title === '清掉的片'));
  assert.ok(!ahead.sessions.some(s => s.title === '咖啡怎么冲？'), '对上旧物改造发布记录的那条不单列');
  for (const bad of ['', '   ', '.x', 'a/b', 'a:b', '..']) await assert.rejects(edit.create(bad), /项目名/, JSON.stringify(bad));
  assert.deepEqual(await edit.create(' 新的片子 '), { id: 'p:新的片子' });
  assert.ok((await stat(path.join(repo, 'videos', '新的片子'))).isDirectory());
  assert.equal((await edit.page(0, 30)).sessions[0].title, '新的片子', '新开的还没有素材也列，而且马上就在');
  assert.ok((await make().page(0, 30)).sessions.some(s => s.id === 'p:新的片子'), '换一个实例读，新开的还在');
});

test('剪辑页的清单：本地还留着的项目，该发的平台都公开了就落到已发布（本地照旧能打开）；还有平台没发、定时没到、交付清单排的平台没发齐的，都还算正在做', async () => {
  const { root, repo, T, make } = await desk();
  const db = path.join(root, 'store.sqlite3');
  const row = title => make().page(0, 30).then(p => p.sessions.find(s => s.title === title));
  await pub(db, '旧物改造', { status: 'published', recorded_at: new Date(T - 6e6).toISOString() });
  await pub(db, '旧物改造', { target: 'bilibili', status: 'scheduled' });
  assert.deepEqual(await row('旧物改造').then(s => [s.local, s.pub, !!s.scheduled]), [true, false, true], '还有一个平台定着时，算已预定');
  await pub(db, '旧物改造', { target: 'bilibili', status: 'not_requested' });
  await pub(db, '旧物改造', { target: 'douyin', status: 'note' });
  assert.deepEqual(await row('旧物改造').then(s => [s.local, s.pub, !!s.scheduled]), [true, true, false], '抖音发了、B站不发：落到已发布；后补的说明不算状态');
  const list = (await make().page(0, 30)).sessions;
  assert.deepEqual(list.filter(s => s.pub).map(s => s.title), ['旧物改造', '咖啡怎么冲？', '周末去山里露营'], '按发出去的时刻和别的已发布排在一起（新的在前）');
  await mkdir(path.join(repo, 'videos', '旧物改造', 'project'), { recursive: true });
  await writeFile(path.join(repo, 'videos', '旧物改造', 'project', 'deliverables.json'), JSON.stringify({ plan: { at: '', platforms: ['douyin', 'xiaohongshu'] } }));
  assert.equal((await row('旧物改造')).pub, false, '交付清单排了小红书、还没发，算正在做');
  await pub(db, '旧物改造', { target: 'xiaohongshu', status: 'published' });
  assert.equal((await row('旧物改造')).pub, true);
  const { DatabaseSync } = await import('node:sqlite');
  let status = '';
  for (let i = 0; i < 40 && status !== 'published'; i++) { const d = new DatabaseSync(db, { readOnly: true }); try { status = d.prepare("SELECT status FROM works WHERE name = '旧物改造'").get()?.status || ''; } catch { /* 表还没建 */ } finally { d.close(); } if (status !== 'published') await new Promise(r => setTimeout(r, 100)); }
  assert.equal(status, 'published', '作品表里也记成已发布');
});

test('剪辑页的清单：每一条接哪段对话——对话记录里主要在做这个项目的、或者会话名对得上的那段 Claude 对话（刚有动静的不自动接，目录没了换个目录接）；找不到，正在剪的用设置里的 Agent，已发布的不自动开', async () => {
  const { root, repo, make } = await desk();
  const edit = make();
  const ids = Object.fromEntries((await edit.page(0, 30)).sessions.map(s => [s.title, s.id]));
  assert.deepEqual(bare(await edit.resolve(ids['晨跑日记'])), { cwd: path.join(repo, 'wt', 'one'), command: 'claude --resume cli-aaaaaaaa' }, '对话记录里主要在动这个项目的那一段（会话名对不上也认）');
  assert.deepEqual((await edit.resolve(ids['晨跑日记'])).spec, { agent: 'claude', tune: {}, resume: 'cli-aaaaaaaa' }, '对话方式接的是同一段');
  assert.deepEqual(bare(await edit.resolve(ids['旧物改造'])), { cwd: repo, command: '', busy: true, take: 'claude --resume cli-eeeeeeee' }, '最近的那段刚刚还有动静：不自动接，等人点「接过来」；别的工作区同名的不算');
  assert.deepEqual(bare(await edit.resolve(ids['周末去山里露营'])), { cwd: repo, command: 'claude --resume cli-bbbbbbbb' }, '已发布的：会话名对得上，原来的目录没了就在仓库主目录里接');
  // 记录存在旧目录名的文件夹里：接之前在现在这个目录对应的文件夹里放一个链接，Claude 才按编号找得到；记录还是那一份
  const slug = d => d.replace(/[^a-zA-Z0-9]/g, '-'), moved = path.join(root, 'logs', slug(repo), 'cli-bbbbbbbb.jsonl');
  assert.equal(await readlink(moved), path.join(root, 'logs', slug(path.join(repo, 'wt', 'gone')), 'cli-bbbbbbbb.jsonl'));
  await edit.resolve(ids['周末去山里露营']);
  assert.equal(await readFile(moved, 'utf8'), '{}', '再接一次不重复链、不出错');
  await assert.rejects(readlink(path.join(root, 'logs', slug(path.join(repo, 'wt', 'one')), 'cli-aaaaaaaa.jsonl')), '本来就在对的文件夹里的不动');
  assert.deepEqual(bare(await edit.resolve(ids['咖啡怎么冲？'])), { cwd: repo, command: '', revive: true }, '那段对话的记录已经不在：不开终端，显示「复活」');
  assert.deepEqual((await edit.page(0, 30)).sessions.map(s => [s.title, s.live]), [['晨跑日记', true], ['旧物改造', true], ['咖啡怎么冲？', false], ['周末去山里露营', true]], '有没有可接的会话');
  for (const none of ['v:000000000000', 'p:读书会', 'p:没有', 'd:local_aaaaaa', '../x']) assert.equal(await edit.resolve(none), null, none);
  await edit.create('新的片子');
  assert.deepEqual(bare(await edit.resolve('p:新的片子')), { cwd: path.join(repo, 'videos', '新的片子'), command: 'agy -c || agy' }, '新开的不显示「复活」：直接用设置里的 Agent 在项目目录里开一段新的');
  assert.equal((await edit.page(0, 30)).sessions.find(s => s.id === 'p:新的片子').live, true, '清单里也算有会话');
  assert.deepEqual(bare(await make().resolve('p:新的片子')), { cwd: path.join(repo, 'videos', '新的片子'), command: 'agy -c || agy' }, '记住了，下次接着这一段');
  // 复活：对话记录里提这个视频标题最多的那段（不在 Claude 应用的会话清单里），回它原来的目录接着聊
  const lost = path.join(root, 'logs', 'old'); await mkdir(lost, { recursive: true });
  await writeFile(path.join(lost, 'cli-cccccccc.jsonl'), [JSON.stringify({ cwd: path.join(repo, 'videos'), text: '咖啡怎么冲？' }), '咖啡怎么冲？', '咖啡怎么冲？ 又一次'].join('\n'));
  await writeFile(path.join(lost, 'cli-dddddddd.jsonl'), '咖啡怎么冲？\n');
  assert.deepEqual(await edit.revive(ids['咖啡怎么冲？']), { found: true });
  assert.deepEqual(bare(await make().resolve(ids['咖啡怎么冲？'])), { cwd: path.join(repo, 'videos'), command: 'claude --resume cli-cccccccc' }, '记住了，换个实例也接这段');
  assert.equal(await edit.revive('v:000000000000'), null);
  assert.deepEqual((await edit.sessions()).map(s => [s.title, s.project]), [['改造', '旧物改造'], ['日记动画', '晨跑日记'], ['自媒体', ''], ['周末去山里露营', '']], '东看一眼西看一眼的「自媒体」不算做哪个项目的');
  assert.ok(Object.keys(JSON.parse(await readFile(path.join(root, 'cache', 'focus.json'), 'utf8'))).length >= 3, '数过的对话记录记在运行目录里，文件没变不重数');
  assert.equal(await edit.reviewUrl(ids['晨跑日记'], 'light'), null, '剪辑后台没在跑：没有审片页');
  // Claude 应用里找不到这段了：照库里记的会话 ID 续上
  assert.deepEqual(bare(await make({ desktopDir: 'off' }).resolve(ids['晨跑日记'])), { cwd: path.join(repo, 'wt', 'one'), command: 'claude --resume cli-aaaaaaaa' });
  assert.deepEqual(bare(await make({ desktopDir: 'off', db: path.join(root, 'empty.sqlite3') }).resolve(ids['晨跑日记'])), { cwd: path.join(repo, 'videos', '晨跑日记'), command: '', revive: true }, '库里也没记：显示「复活」');
  // 设置里选的不是 Claude：不接 Claude 的对话，用选的那个 Agent 在项目目录里接着它自己的聊；每条都直接开，没有「复活」
  const codex = make({ agentShell: async () => ({ id: 'codex', flags: '', start: 'codex', resume: 'codex resume --last' }) });
  assert.deepEqual(bare(await codex.resolve(ids['晨跑日记'])), { cwd: path.join(repo, 'videos', '晨跑日记'), command: 'codex resume --last || codex' });
  assert.deepEqual((await codex.resolve(ids['晨跑日记'])).spec, { agent: 'codex', tune: {}, last: true }, '对话方式：接着这个目录里它自己上一段');
  assert.equal((await make({ agentShell: async () => ({ id: 'codex', custom: true, flags: '', start: 'my-codex', resume: '' }) }).resolve(ids['晨跑日记'])).spec, undefined, '改过命令的只给终端命令');
  assert.equal((await make({ contexts: { note: async id => `上下文 ${id}` } }).resolve(ids['晨跑日记'])).spec.notes, `上下文 ${ids['晨跑日记']}`, '对话方式带上这一条的上下文');
  assert.ok((await codex.page(0, 30)).sessions.every(s => s.live));
});

test('终端服务：会话收掉时，里面还在跑的程序一定被带走（不留孤儿）', async () => {
  const { term, call, until } = await setup();
  const { execFileSync } = await import('node:child_process');
  // 只数命令行正好是这一条的进程（按字样搜会把别的带着这串字的进程也算进来）；秒数带上自己的进程号，同时跑着的另一份测试不互相数到
  const nap = `sleep 31415.${process.pid}`;
  const alive = () => execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n').filter(l => l.trim() === nap).length;
  try {
    await call('/api/open' + Q, { method: 'POST', body: '{}' });
    await call('/api/in' + Q, { method: 'POST', body: `${nap} & echo started-$((1+1))\r` });
    await until('p:测试项目', 'started-2');
    // 放到后台的那个先分出一份 shell 再换成 sleep：echo 打出来时它可能还没换过去，等它出现
    for (let i = 0; i < 50 && alive() !== 1; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(alive(), 1);
    await call('/api/close' + Q, { method: 'POST' });
    for (let i = 0; i < 50 && alive(); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(alive(), 0, '关掉会话以后，后台那个 sleep 也没了');
  } finally { await term.close(); }
});

test('终端服务：没有窗口接着、很久没动静的会话自己关掉', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'idle-')));
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], resolve: async () => ({ cwd: root, command: 'exec /bin/sh' }), idleMs: 30, sweepMs: 20 });
  try {
    await fetch(`http://127.0.0.1:${term.port}/api/open?id=v:0123456789ab`, { method: 'POST', body: '{}', headers: { Cookie: `cupcat_term=${term.token}` } });
    const s = term.sessions.get('v:0123456789ab');
    assert.ok(s && !s.exited);
    assert.equal(typeof s.activeAt, 'number');
    for (let i = 0; i < 50 && term.sessions.has('v:0123456789ab'); i++) await new Promise(r => setTimeout(r, 30));
    assert.equal(term.sessions.has('v:0123456789ab'), false, '无窗口且超时的会话会被自动收掉');
    assert.equal(s.closing, true);
  } finally { await term.close(); }
});

test('编号和名字的规矩；会话名对视频项目：相同的那段要够长才算', () => {
  for (const bad of ['..', '../x', 'a/b', '.git', 'a\\b', 'a:b', '', ' a', 5]) assert.equal(nameOk(bad), false, String(bad));
  for (const ok of ['v:0123456789ab', 'p:旧物改造']) assert.equal(idOk(ok), true, ok);
  for (const bad of ['v:', 'v:xyz', 'd:local_abc', 'p:', 'p:../x', 'x:abcdef', '', null]) assert.equal(idOk(bad), false, String(bad));
  const names = ['旧物改造', '晨跑日记', '社区双语小学', '品牌合作商单'];
  assert.equal(matchProject('改造', names), '旧物改造');
  assert.equal(matchProject('晨跑日记动画制作', names), '晨跑日记');
  assert.equal(matchProject('品牌合作商单', names), '品牌合作商单');
  assert.equal(matchProject('周末去山里露营', names), '');
  assert.equal(matchProject('社区的事', names), '', '只有“社区”两个字相同不算');
  assert.ok(findMainRoot().length > 1);
});

test('剪辑页的小图：做过一次就按项目名另留一张，本地素材清掉以后照样给这张', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'thumb-')));
  const repo = path.join(root, 'repo'), dir = path.join(repo, 'videos', '旧物改造', 'final'), cache = path.join(root, 'cache');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), 'x');
  await mkdir(path.join(repo, 'videos', '旧物改造', 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', '旧物改造', 'sources', 'a.mp4'), 'x');
  // 定了以后发的时间：本地清掉以后靠它还列在「定时」里
  const db = path.join(root, 'store.sqlite3');
  await pub(db, '旧物改造', { scheduled_at: '2099-01-01T00:00:00Z' });
  // 一张真的小 PNG（1×1），sips 能转
  await writeFile(path.join(dir, '封面-3x4.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
  const edit = createEditProjects({ mainRoot: repo, cacheDir: cache, ownFile: path.join(root, 'own.json'), db, desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none') });
  const first = await edit.thumb('p:旧物改造');
  assert.ok(first, '有素材：做出小图');
  const kept = path.join(cache, 'projects', '旧物改造.jpg');
  assert.ok((await stat(kept)).size > 0, '另留了一张按项目名的');
  const { rm } = await import('node:fs/promises');
  await rm(path.join(repo, 'videos', '旧物改造'), { recursive: true });
  const again = createEditProjects({ mainRoot: repo, cacheDir: cache, ownFile: path.join(root, 'own.json'), db, desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none') });
  const later = (await again.page()).sessions.find(x => x.project === '旧物改造');
  assert.ok(later && !later.local && later.thumb, '还列着、标着有图');
  assert.equal(await again.thumb(later.id), kept, '素材清掉以后给留着的那张');
});

test('剪辑页的小图：不到一秒的视频取第一帧；几处同时要，拿到的都是做完的整张', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'thumb-short-')));
  const dir = path.join(root, 'videos', '短片'), cache = path.join(root, 'cache');
  await mkdir(path.join(dir, 'final'), { recursive: true }); await mkdir(path.join(dir, 'sources'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=0.5:s=320x240:r=10', path.join(dir, 'final', 'a.mp4')]);
  const edit = createEditProjects({ mainRoot: root, cacheDir: cache, ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none') });
  const got = await Promise.all(Array.from({ length: 4 }, async () => { const b = await readFile(await edit.thumb('p:短片', true)); return [b.subarray(0, 2).toString('hex'), b.subarray(-2).toString('hex')]; }));
  for (const ends of got) assert.deepEqual(ends, ['ffd8', 'ffd9'], '整张 JPEG');
  assert.deepEqual((await readdir(cache)).filter(n => n.includes('.tmp')), [], '不留临时文件');
});

test('剪辑页的小图：封面放在 drafts/封面/ 里也认；手机预览要大图（720 宽）另做一张，不顶替清单小图', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'thumb-big-')));
  const repo = path.join(root, 'repo'), dir = path.join(repo, 'videos', '小小厨师', 'drafts', '封面'), cache = path.join(root, 'cache');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), 'x');
  await writeFile(path.join(dir, '封面-16x9.png'), png); await writeFile(path.join(dir, '封面-3x4.png'), png);
  await mkdir(path.join(repo, 'videos', '小小厨师', 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', '小小厨师', 'sources', 'a.mp4'), 'x');
  const edit = createEditProjects({ mainRoot: repo, cacheDir: cache, ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none') });
  const small = await edit.thumb('p:小小厨师'), big = await edit.thumb('p:小小厨师', true);
  assert.ok(small && big && small !== big, '小图、大图各一张');
  assert.ok((await edit.page()).sessions.find(x => x.project === '小小厨师')?.thumb, '清单里标着有图');
});

test('换 Agent 的交接：记下交接命令后，开会话用它（新 Agent 先读交接稿）；开起来以后交给 Claude 的按它自己的会话编号接，不再去接 Claude 应用里原来那段', async () => {
  const { repo, make } = await desk();
  const claude = make({ agentShell: async () => ({ id: 'claude', flags: '', start: 'claude', resume: 'claude --continue' }) }), ids = Object.fromEntries((await claude.page(0, 30)).sessions.map(s => [s.title, s.id])), id = ids['晨跑日记'], home = path.join(repo, 'videos', '晨跑日记');
  const codex = make({ agentShell: async () => ({ id: 'codex', flags: '', start: 'codex', resume: 'codex resume --last' }) });
  await codex.setHandoff(id, { to: 'codex', command: "codex '先读交接稿 /x.md'", cli: '', file: '/x.md' });
  assert.deepEqual(bare(await codex.resolve(id)), { cwd: home, command: "codex '先读交接稿 /x.md'" });
  assert.equal((await codex.resolve(id)).spec.prompt, '这是从上一个 Agent 交接过来的项目，先读交接稿 /x.md，然后接着做。', '对话方式：新开一段，第一句让它读交接稿');
  assert.deepEqual(bare(await claude.resolve(id)), { cwd: path.join(repo, 'wt', 'one'), command: 'claude --resume cli-aaaaaaaa' }, '交接给的不是现在选的 Agent：不用它');
  await codex.doneHandoff(id);
  assert.deepEqual(bare(await codex.resolve(id)), { cwd: home, command: 'codex resume --last || codex' }, '开过了：以后接着这个 Agent 自己的那段');
  // 再交回 Claude：用新给的会话编号开，开过以后按这个编号接
  await claude.setHandoff(id, { to: 'claude', command: "claude --session-id 11111111-2222-3333-4444-555555555555 '先读交接稿 /y.md'", cli: '11111111-2222-3333-4444-555555555555', file: '/y.md' });
  assert.match((await claude.resolve(id)).command, /^claude --session-id 1111/);
  await claude.doneHandoff(id);
  assert.deepEqual(bare(await make({ agentShell: async () => ({ id: 'claude', flags: '', start: 'claude', resume: 'claude --continue' }) }).resolve(id)), { cwd: home, command: 'claude --resume 11111111-2222-3333-4444-555555555555' });
});

test('停放：换走的那个 Agent 的会话编号记下来（换接别的对话、复活也不丢）；换回它时清单给的是接回那一段（对话方式 resume）', async () => {
  const { make } = await desk();
  const claude = make({ agentShell: async () => ({ id: 'claude', flags: '', start: 'claude', resume: 'claude --continue' }) }), ids = Object.fromEntries((await claude.page(0, 30)).sessions.map(s => [s.title, s.id])), id = ids['晨跑日记'];
  const codex = make({ agentShell: async () => ({ id: 'codex', flags: '', start: 'codex', resume: 'codex resume --last' }) });
  await codex.setHandoff(id, { to: 'codex', command: "codex '先读交接稿 /x.md'", cli: '', file: '/x.md', park: { agent: 'claude', native: 'cli-aaaaaaaa' } });
  await codex.doneHandoff(id);
  const first = await codex.parkedOf(id);
  assert.equal(first.parked.claude.id, 'cli-aaaaaaaa');
  assert.ok(first.parked.claude.at > 0, '记下换走的时间（换回来时只交接这以后的）');
  assert.deepEqual(first.trail.map(t => t.file), ['/x.md'], '写过的交接稿记一笔');
  // 换回 Claude，接回停放的那一段
  await claude.setHandoff(id, { to: 'claude', command: "claude --resume cli-aaaaaaaa '交回给你 /y.md'", cli: '', resume: 'cli-aaaaaaaa', file: '/y.md', prompt: '交回 /y.md', park: { agent: 'codex', native: 'th-1' } });
  assert.deepEqual((await claude.resolve(id)).spec, { agent: 'claude', tune: {}, resume: 'cli-aaaaaaaa', prompt: '交回 /y.md' });
  await claude.doneHandoff(id);
  assert.deepEqual(Object.fromEntries(Object.entries((await claude.parkedOf(id)).parked).map(([k, v]) => [k, v.id])), { claude: 'cli-aaaaaaaa', codex: 'th-1' });
  assert.match((await claude.resolve(id)).command, /^claude --resume cli-aaaaaaaa/, '以后按接回的那一段接');
});

test('终端服务：两个窗口同时打开同一条，只起一个会话', async () => {
  const { term, call } = await setup();
  try {
    const got = await Promise.all([1, 2, 3].map(() => call('/api/open' + Q, { method: 'POST', body: '{}' }).then(r => r.json())));
    assert.equal(new Set(got.map(g => g.startedAt)).size, 1, JSON.stringify(got));
    assert.equal(term.sessions.size, 1);
    // 开着的就是回给每个窗口的那一个，没有被后来的顶掉
    assert.equal(term.sessions.get('p:测试项目').startedAt, got[0].startedAt);
  } finally { await term.close(); }
});

test('终端桥接：改大小和打字同时到时先改大小，后打进去的命令看到的是新大小', async () => {
  const src = await readFile(new URL('../platform/term/pty-bridge.py', import.meta.url), 'utf8');
  assert.ok(src.indexOf('if 3 in ready:') > 0 && src.indexOf('if 3 in ready:') < src.indexOf('if 0 in ready:'));
});
