import test from 'node:test';
import { memorySetting } from '../common/settings.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUILTIN_AGENTS, IMAGE_COMMANDS, createAgents, findModels, jsonFrom, runAgentCommand, splitCommand } from '../platform/agent/agents.mjs';
import { fakeCli, onPath } from './fake-cli.mjs';
import { until } from './until.mjs';
import { createPlatformChats } from '../common/platform-chat.mjs';

process.env.CUPCAT_FIND_MODELS = 'off';

// 一次假的请求：照 handle() 要的样子给 req、url、send、body，回它答了什么
async function call(agents, method, pathname, payload) {
  let answer = null;
  const handled = await agents.handle({ req: { method }, url: new URL(pathname, 'http://127.0.0.1'), send: (status, value) => { answer = { status, value }; }, body: async () => payload || {} });
  return { handled, ...answer };
}

test('Agent 命令：按空格拆、认引号和反斜杠；引号没配对报错', () => {
  assert.deepEqual(splitCommand('claude -p --tools "" --x \'a b\' c\\ d'), ['claude', '-p', '--tools', '', '--x', 'a b', 'c d']);
  assert.deepEqual(splitCommand('  '), []);
  assert.throws(() => splitCommand('a "b'), /引号/);
});

test('Agent 命令：写了 {prompt} 的当参数，没写的从标准输入喂；找不到命令、退出码不是 0、超时都算失败', async () => {
  const echo = `node -e "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log('IN:'+t+'|ARG:'+(process.argv[1]||'')))"`;
  assert.equal((await runAgentCommand(echo, '你好')).trim(), 'IN:你好|ARG:');
  assert.equal((await runAgentCommand(`${echo} {prompt}`, '你好')).trim(), 'IN:|ARG:你好');
  await assert.rejects(runAgentCommand('no-such-agent-xyz', 'x'), /找不到命令 no-such-agent-xyz/);
  await assert.rejects(runAgentCommand('', 'x'), /命令是空的/);
  await assert.rejects(runAgentCommand(`node -e "console.error('坏了');process.exit(3)"`, 'x'), /坏了/);
  await assert.rejects(runAgentCommand(`node -e "setTimeout(()=>{},60000)"`, 'x', { timeoutMs: 300 }), /没答/);
});

test('命令按 PATH 找，npm 装的那种也起得来：参数带引号、括号、换行、中文都原样到；Windows 的路径拆命令不丢反斜杠', async t => {
  const dir = path.join(await mkdtemp(path.join(tmpdir(), 'agent cli-')), '带 空格'); await mkdir(dir); t.after(() => rm(path.dirname(dir), { recursive: true, force: true })); onPath(t, dir);
  await fakeCli(dir, 'fake-agent', `let t = ''; process.stdin.on('data', d => { t += d; }).on('end', () => console.log(JSON.stringify([process.argv.slice(2), t])));`);
  assert.deepEqual(JSON.parse(await runAgentCommand('fake-agent -p --tools "" --allowedTools "Read(./**)" --x "50% & <a>"', '看图\n第二行')), [['-p', '--tools', '', '--allowedTools', 'Read(./**)', '--x', '50% & <a>'], '看图\n第二行']);
  assert.deepEqual(JSON.parse(await runAgentCommand('fake-agent -p {prompt}', '第一行 "引号"\n第二行 %PATH%')), [['-p', '第一行 "引号"\n第二行 %PATH%'], '']);
  assert.deepEqual(splitCommand('"C:\\Program Files\\nodejs\\node.exe" D:\\a\\b.mjs --q "说\\"好\\"" c\\ d', true), ['C:\\Program Files\\nodejs\\node.exe', 'D:\\a\\b.mjs', '--q', '说"好"', 'c d']);
});

test('Agent 的回答：取第一个 { 到最后一个 } 当 JSON；没有就报错', () => {
  assert.deepEqual(jsonFrom('好的，结果是：{"ok":true,"n":[1,2]} 完毕'), { ok: true, n: [1, 2] });
  assert.throws(() => jsonFrom('没有结果'), /没有 JSON/);
  assert.throws(() => jsonFrom('{坏的}'));
});

test('没有全局默认 Agent：跟相关的对话走；对话问不到、那家没装就用装了的第一家；设置接口不收当前 Agent 和模型', async () => {
  let rel = null;
  const installed = new Set(['codex', 'antigravity']), asked = [], store = memorySetting();
  await store.write({ current: 'antigravity', tune: { codex: { model: 'old', effort: 'high' } } });
  const agents = createAgents({ store, models: async () => ({}), has: a => installed.has(a.id), related: async dir => { asked.push(dir); return rel; } });
  assert.equal((await agents.current()).id, 'codex', '问不到对话：装了的第一家，以前存的全局默认不算');
  assert.doesNotMatch((await agents.current()).command, /old/, '以前存的全局模型也不算');
  assert.equal((await agents.shell()).id, 'codex');
  rel = { agent: 'antigravity', model: 'gem', effort: 'high' };
  assert.match((await agents.current()).command, /--model gem --effort high/);
  const s = await agents.shell('', undefined, '/v/某条');
  assert.deepEqual([s.id, s.tune], ['antigravity', { model: 'gem', effort: 'high' }]);
  assert.equal(asked.at(-1), '/v/某条', '按那条视频的目录问');
  assert.deepEqual((await agents.shell('antigravity', { antigravity: { model: 'own', effort: '' } })).tune, { model: 'own', effort: '' }, '这一段自己选的盖过对话的');
  assert.deepEqual((await agents.shell('codex', undefined)).tune, {}, '别家的模型不套到这一家');
  rel = { agent: 'claude', model: 'opus', effort: '' };
  assert.equal((await agents.current()).id, 'codex', '对话用的那家没装');
  const saved = (await call(agents, 'POST', '/api/agents', { current: 'antigravity', tune: { codex: { model: 'x' } } })).value;
  assert.equal(saved.current, 'codex');
  assert.deepEqual([store.value.current, store.value.tune.codex.model], ['antigravity', 'old'], '旧记录原样留着，没人读');
});

test('在 CatBox 里：按目录找对话问它的 Agent；视频没有对话就用自媒体那段的；平台没开回空', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-chats-')), video = path.join(dir, 'videos', '甲'), other = path.join(dir, 'videos', '乙');
  await mkdir(video, { recursive: true });
  const chats = [{ id: 'm', dir, agent: 'codex', model: 'gpt-x', effort: 'low' }, { id: 'm.v', dir: video, agent: 'antigravity' }];
  const p = createPlatformChats({ fetchImpl: async () => ({ ok: true, json: async () => ({ chats }) }) });
  assert.deepEqual(await p.agentFor(video, dir), { agent: 'antigravity', model: '', effort: '' });
  assert.deepEqual(await p.agentFor(other, dir), { agent: 'codex', model: 'gpt-x', effort: 'low' });
  assert.deepEqual(await p.agentFor(undefined, dir), { agent: 'codex', model: 'gpt-x', effort: 'low' });
  assert.equal(await p.agentFor(video, other) && (await p.chatOf(video)).id, 'm.v');
  assert.equal(await createPlatformChats({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }).agentFor(video, dir), null);
  await rm(dir, { recursive: true, force: true });
});

test('Agent 设置：能改生图的、能改内置的命令再恢复、能加自己的；不认识的编号不收', async () => {
  const agents = createAgents({ store: memorySetting(), runner: async () => '{"ok":true}', has: a => !!a.builtin || true });
  const first = await call(agents, 'GET', '/api/agents');
  assert.deepEqual([first.value.current, first.value.agents.map(a => a.id)], ['claude', BUILTIN_AGENTS.map(a => a.id)]);

  // 生图默认跟对话用同一家：对话是 Claude（不会生图）就用 Codex；每段对话自己选的按 ?chat= 算
  assert.deepEqual([first.value.image, first.value.imageSame, first.value.imageAgents], ['codex', true, ['codex', 'antigravity']]);
  assert.equal((await call(agents, 'GET', '/api/agents?chat=antigravity')).value.image, 'antigravity', '那一段对话用 Antigravity');
  assert.equal((await agents.image('claude')).id, 'codex');
  // 也能单独选；只认会生图的那几个；选回「跟对话一样」
  const own = (await call(agents, 'POST', '/api/agents', { image: 'antigravity' })).value;
  assert.deepEqual([own.image, own.imageSame], ['antigravity', false]);
  assert.equal((await call(agents, 'POST', '/api/agents', { image: 'claude' })).value.image, 'antigravity', 'Claude 不会生图，不让选');
  assert.deepEqual([(await agents.image()).id, (await agents.current()).id], ['antigravity', 'claude']);
  // 模型强度一个选项：默认最好的那个（清单第一个）、高；只有它能选中，别的模型都是高；不进指令，给生图的技能看
  const img0 = (await call(agents, 'GET', '/api/agents')).value;
  assert.deepEqual(img0.imageTune.antigravity, { model: 'nano-banana-pro', effort: 'high' });
  const img = (await call(agents, 'POST', '/api/agents', { imageTune: { antigravity: { model: 'nano-banana-pro', effort: 'medium' }, codex: { model: 'gpt-image-1', effort: 'medium' }, claude: { model: 'x' } } })).value;
  assert.deepEqual([img.imageTune.antigravity, img.imageTune.codex, img.imageCommands.antigravity.command, Object.keys(img.imageTune)], [{ model: 'nano-banana-pro', effort: 'medium' }, { model: 'gpt-image-1', effort: 'high' }, 'agy -p {prompt}', ['codex', 'antigravity']]);
  assert.deepEqual([(await agents.image()).model, (await agents.image()).effort], ['nano-banana-pro', 'medium']);
  assert.equal((await call(agents, 'POST', '/api/agents', { image: 'same' })).value.imageSame, true, '选回跟对话一样');
  assert.ok(img.imageModels.codex.length > 1 && img.imageModels.antigravity.length > 1);
  const over = (await call(agents, 'POST', '/api/agents', { imageOverrides: { codex: 'codex exec {prompt} -x' } })).value.imageCommands.codex;
  assert.deepEqual([over.command, over.command !== over.defaultCommand], ['codex exec {prompt} -x', true]);
  assert.equal((await call(agents, 'POST', '/api/agents', { imageOverrides: { codex: null } })).value.imageCommands.codex.command, IMAGE_COMMANDS.codex);

  const changed = await call(agents, 'POST', '/api/agents', { overrides: { claude: 'claude -p --model opus' } });
  const claude = changed.value.agents.find(a => a.id === 'claude');
  assert.deepEqual([claude.command, claude.defaultCommand !== claude.command], ['claude -p --model opus', true]);
  const restored = await call(agents, 'POST', '/api/agents', { overrides: { claude: null } });
  assert.equal(restored.value.agents.find(a => a.id === 'claude').command, BUILTIN_AGENTS[0].command);

  const added = await call(agents, 'POST', '/api/agents', { custom: [{ id: 'mine', name: '我的', command: 'my-agent {prompt}' }, { id: '../x', command: 'x' }, { id: 'claude', command: 'x' }] });
  assert.deepEqual(added.value.agents.filter(a => !a.builtin).map(a => a.id), ['mine'], '编号不合规矩的、和内置重名的不收');

  assert.equal((await call(agents, 'GET', '/api/other')).handled, false, '别的地址不管');
});

test('Agent 设置：ask 用相关对话那家的命令；「试一下」回能不能用、几秒', async () => {
  const ran = [];
  const agents = createAgents({ store: memorySetting(), has: () => true, related: async () => ({ agent: 'codex', model: '', effort: '' }), runner: async (command, prompt) => { ran.push([command, prompt]); if (command.startsWith('broken')) throw new Error('找不到命令 broken'); return '回答 {"ok": true}'; } });
  await agents.ask('你好');
  assert.deepEqual(ran[0], [BUILTIN_AGENTS.find(a => a.id === 'codex').command, '你好']);

  const good = await call(agents, 'POST', '/api/agents/test', { id: 'claude' });
  assert.deepEqual([good.value.ok, typeof good.value.ms], [true, 'number']);
  const bad = await call(agents, 'POST', '/api/agents/test', { id: 'claude', command: 'broken --x' });
  assert.deepEqual([bad.value.ok, bad.value.error], [false, '找不到命令 broken']);
  assert.equal((await call(agents, 'POST', '/api/agents/test', { id: 'nobody' })).status, 400);
});

test('Agent 设置：「试一下」随便给提示词，对话回文字，生图回目录里生成的图片', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const tryDir = await mkdtemp(path.join(tmpdir(), 'tries-')), ran = [];
  const agents = createAgents({ store: memorySetting(), tryDir, runner: async (command, prompt, opts = {}) => {
    ran.push([command, prompt, opts.cwd]);
    if (/codex exec/.test(command)) { await writeFile(path.join(opts.cwd, 'a.png'), Buffer.from([137, 80, 78, 71])); return '画好了'; }
    return `你说：${prompt}`;
  } });
  const chat = await call(agents, 'POST', '/api/agents/try', { kind: 'chat', id: 'claude', prompt: '讲个笑话' });
  assert.deepEqual([chat.value.ok, chat.value.reply], [true, '你说：讲个笑话']);
  const img = await call(agents, 'POST', '/api/agents/try', { kind: 'image', id: 'codex', prompt: '一只蜜蜂' });
  assert.equal(img.value.ok, true); assert.equal(img.value.images.length, 1); assert.match(img.value.images[0].src, /^data:image\/png;base64,/);
  assert.match(ran.at(-1)[1], /一只蜜蜂[\s\S]*PNG/); assert.equal(path.dirname(ran.at(-1)[2]), tryDir);
  assert.deepEqual(await readdir(tryDir), [], '试完目录就删掉');
  assert.equal((await call(agents, 'POST', '/api/agents/try', { kind: 'chat', prompt: '' })).status, 400);
});

test('模型清单：Codex 读它本机存的清单（只要界面上列的），Antigravity 问 agy models；查不到的那家不给', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-models-'));
  const cache = path.join(dir, 'models_cache.json');
  await writeFile(cache, JSON.stringify({ models: [{ slug: 'gpt-a', display_name: 'GPT-A', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] }, { slug: 'gpt-hidden', display_name: '藏着的', visibility: 'hide' }, { slug: 'bad name;', display_name: 'x', visibility: 'list' }] }));
  const agy = await fakeCli(dir, 'agy', `if (process.argv[2] !== 'models') process.exit(2); console.log('Fetching available models...\\ngem-high\\tGem (High)\\ngem-low\\tGem (Low)\\norch\\tOrchestrator (Neon)');`);
  assert.deepEqual(await findModels({ codexCache: cache, agy }), { codex: [{ id: 'gpt-a', name: 'GPT-A', efforts: ['low', 'ultra'] }], antigravity: [{ id: 'gem', name: 'Gem', efforts: ['low', 'high'] }, { id: 'orch', name: 'Orchestrator (Neon)', efforts: [] }] }, 'agy 同一个模型的几档并成一个，强度单独选');
  assert.deepEqual(await findModels({ codexCache: path.join(dir, '没有'), agy: path.join(dir, '没有') }), {});
  const hang = await fakeCli(dir, 'agy-hang', `import { spawn } from 'node:child_process'; spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: 'inherit' }).unref(); console.log('gem-high\\tGem (High)');`);
  const t = Date.now();
  assert.deepEqual((await findModels({ codexCache: cache, agy: hang })).antigravity, [{ id: 'gem', name: 'Gem', efforts: ['high'] }], '留下的子进程占着输出也不干等');
  assert.ok(Date.now() - t < 5000);
});

test('Agent 设置页：Codex、Antigravity 的模型给现查的清单，Claude 还是写死的几个；查不到的就让自己填', async () => {
  let asked = 0;
  const list = [{ id: 'gem', name: 'Gem', efforts: ['low', 'high'] }, { id: 'orch', name: 'Orchestrator', efforts: [] }];
  let rel = { agent: 'antigravity', model: 'gem-high', effort: 'high' };
  const agents = createAgents({ store: memorySetting(), has: () => true, related: async () => rel, models: async () => { asked++; return { antigravity: list }; } });
  const first = (await call(agents, 'GET', '/api/agents')).value;
  assert.deepEqual([first.tunes.antigravity.models, first.tunes.codex.models, first.tunes.claude.models.includes('opus')], [list, null, true]);
  assert.match((await agents.current()).command, /--model gem --effort high$/, '强度只给一次，不和名字里的档位打架');
  await Promise.all([call(agents, 'GET', '/api/agents'), call(agents, 'POST', '/api/agents/preview', {})]);
  assert.equal(asked, 1, '清单查一次留着，不是每次打开设置都去问');
});

test('Agent 设置页安全：远端来源不能改命令、不能调 /try 或 /test', async () => {
  const agents = createAgents({ store: memorySetting(), runner: async () => '{"ok":true}', models: async () => ({}) });
  const callRemote = async (pathname, body) => {
    let out;
    await agents.handle({
      req: { method: 'POST' },
      url: new URL(`http://127.0.0.1${pathname}`),
      send: (status, value) => { out = { status, value }; },
      body: async () => body,
      fromSite: true,
    });
    return out;
  };
  assert.equal((await callRemote('/api/agents', { overrides: { claude: 'evil' } })).status, 403);
  assert.equal((await callRemote('/api/agents/try', { kind: 'chat', prompt: 'hi' })).status, 403);
  assert.equal((await callRemote('/api/agents/test', { id: 'claude' })).status, 403);
});

test('同时存两样设置，都留着', async () => {
  const store = memorySetting(), agents = createAgents({ store, models: async () => ({}) });
  await Promise.all([agents.save({ image: 'codex' }), agents.save({ imageTune: { codex: { model: 'gpt-image-1' } } })]);
  assert.equal(store.value.image, 'codex');
  assert.equal(store.value.imageTune.codex.model, 'gpt-image-1');
});

test('命令行吐一大段中文（分好多块来），读到的每个字都完整', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-split-')), file = path.join(dir, 'long.mjs');
  await writeFile(file, `process.stdout.write('好'.repeat(200000));`);
  assert.equal((await runAgentCommand(`"${process.execPath}" "${file}"`, '')).replaceAll('好', ''), '');
});

// 命令开了子进程、都不理会「请退出」：叫停、超时都连子进程一起收，收干净了才回话
test('一次性的 Agent 命令：停掉、超时、服务自己退出，它开的子进程一个不留', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-kids-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const kid = path.join(dir, 'kid.mjs'), boss = path.join(dir, 'boss.mjs'), alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await writeFile(kid, `process.on('SIGTERM', () => {}); import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);`);
  await writeFile(boss, `process.on('SIGTERM', () => {}); import { spawn } from 'node:child_process'; import { existsSync } from 'node:fs'; spawn(process.execPath, [${JSON.stringify(kid)}, process.argv[2]], { stdio: 'inherit' }); if (process.argv[3] !== 'leave') setInterval(() => {}, 1000); else setInterval(() => { if (existsSync(process.argv[2])) process.exit(0); }, 50);`);
  const gone = pid => until(() => !alive(pid), `子进程 ${pid} 收掉`);   // 停了到系统销号还要一会儿
  const pidOf = f => until(async () => Number(await readFile(f, 'utf8').catch(() => 0)), '子进程起来'), cmd = (f, more = '') => `"${process.execPath}" "${boss}" "${f}" ${more}`;
  const a = path.join(dir, 'a'), ctl = new AbortController(), one = runAgentCommand(cmd(a), '', { signal: ctl.signal, graceMs: 200 }), said = assert.rejects(one, /停下了/), pid = await pidOf(a);
  ctl.abort(); await said; await gone(pid);
  const b = path.join(dir, 'b'), late = assert.rejects(runAgentCommand(cmd(b), '', { timeoutMs: 5000, graceMs: 200 }), /没答/), pidB = await pidOf(b); await late; await gone(pidB);
  // 服务自己退出
  const c = path.join(dir, 'c'), host = path.join(dir, 'host.mjs'); await writeFile(host, `import { runAgentCommand } from ${JSON.stringify(new URL('../platform/agent/agents.mjs', import.meta.url).href)}; import { existsSync } from 'node:fs'; runAgentCommand(${JSON.stringify(cmd(c))}, '').catch(() => {}); setInterval(() => { if (existsSync(${JSON.stringify(c)})) process.exit(0); }, 50);`);
  execFileSync(process.execPath, [host]); const pidC = await pidOf(c); await gone(pidC);
  if (process.platform !== 'win32') { const d = path.join(dir, 'd'), left = runAgentCommand(cmd(d, 'leave'), '', { timeoutMs: 60000 }), pidD = await pidOf(d); assert.equal(await left, ''); await gone(pidD); }   // 它自己退了，留下的也收，不等到超时
});
