// 本机工具和模型在哪：CatBox 里认总目录 tools/<名>/（工作树里也认主目录那份），没有再看工作区旧目录，都没有落到 tools/（装和下载用）；
// 脱离 CatBox 照旧目录。JS（tool-dirs.mjs）和 Python（tool_dirs.py）同一套规则；登记表、模型清单、降噪脚本都走它。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catboxRoot, legacyPath, toolPath, markTool, venvRel, TOOL_DIRS } from '../engine/tools/tool-dirs.mjs';
import { checkModels, forMachine } from '../engine/tools/models.mjs';
import { IS_WIN, python } from '../engine/tools/portable.mjs';

const tpl = fileURLToPath(new URL('..', import.meta.url));
// 虚拟环境里的命令照这台电脑的位置
const bin = name => (IS_WIN ? ['Scripts', `${name}.exe`] : ['bin', name]);
const put = (f, body = '') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, body); };

// 假的 CatBox：主目录和工作树里都有 platform/tools.json，tools/ 只在主目录；另有一个旧布局的工作区
function fake() {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'vibecut-tools-')));
  const cb = path.join(dir, 'CatBox'), wt = path.join(cb, '.worktrees', 'w'), ws = path.join(dir, 'ws');
  put(path.join(cb, 'platform', 'tools.json'), '{}');
  put(path.join(wt, 'platform', 'tools.json'), '{}');
  put(path.join(cb, 'tools', 'deepfilternet3', 'deep-filter'), 'x');
  put(path.join(cb, 'tools', 'demucs', 'hub', 'checkpoints', 'w.th'), 'x');
  put(path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', ...bin('python')), 'x');
  put(path.join(ws, '.local', 'audio-tools', 'venv', ...bin('demucs')), 'x');
  return { dir, cb, wt, ws };
}

test('CatBox 总目录取最外层带 platform/tools.json 的：工作树里跑也落到主目录；不在 CatBox 里回空', () => {
  const { dir, cb, wt } = fake();
  try {
    assert.equal(catboxRoot(path.join(wt, 'templates', 'vibecut', 'scripts')), cb);
    assert.equal(catboxRoot(path.join(cb, 'templates', 'vibecut')), cb);
    assert.equal(catboxRoot(path.join(dir, 'ws')), '');
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('找工具：tools/ 下有用 tools/，没有看旧目录，都没有在 CatBox 里落到 tools/、不在落到旧目录', () => {
  const { dir, cb, ws } = fake();
  try {
    const at = (rel, root = cb) => toolPath(rel, { root, workspaces: [ws] });
    assert.equal(at('deepfilternet3/deep-filter'), path.join(cb, 'tools', 'deepfilternet3', 'deep-filter'));
    assert.equal(at('clearvoice/venv/bin/python'), path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', ...bin('python')));
    // 同一个工具一部分在 tools/、一部分还在旧目录（Demucs 的权重和 venv）
    assert.equal(at('demucs'), path.join(cb, 'tools', 'demucs'));
    assert.equal(at('demucs/venv/bin/demucs'), path.join(ws, '.local', 'audio-tools', 'venv', ...bin('demucs')));
    // 都没有：装到 tools/，不新建工作区的 .local
    assert.equal(at('fish-s2/model'), path.join(cb, 'tools', 'fish-s2', 'model'));
    assert.equal(at('silero-vad/v.jit', ''), path.join(ws, '.local', 'ai-cut', 'models', 'v.jit'));
    assert.equal(at('deepfilternet3', ''), path.join(ws, '.local', 'audio-tools', 'deepfilternet3'));
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('旧目录名照清单换：torch、venv、ai-cut/models、media/models、cover-matting', () => {
  assert.equal(legacyPath('demucs/hub/checkpoints/a.th'), path.join('.local', 'audio-tools', 'torch', 'hub', 'checkpoints', 'a.th'));
  assert.equal(legacyPath('demucs/venv/bin/demucs'), path.join('.local', 'audio-tools', 'venv', 'bin', 'demucs'));
  assert.equal(legacyPath('silero-vad/v.jit'), path.join('.local', 'ai-cut', 'models', 'v.jit'));
  assert.equal(legacyPath('whisper-ggml/m.bin'), path.join('.local', 'media', 'models', 'm.bin'));
  assert.equal(legacyPath('birefnet-portrait/model.safetensors'), path.join('.local', 'cover-matting', 'models', 'BiRefNet-portrait', 'model.safetensors'));
  assert.equal(legacyPath('没登记的/x'), path.join('.local', 'audio-tools', '没登记的', 'x'));
});

test('往 tools/ 装东西前补上 tool.json（平台按它列工具），已有的不动，不在 tools/ 下的不管', () => {
  const { dir, cb, ws } = fake();
  try {
    markTool(path.join(cb, 'tools', 'clearvoice', 'checkpoints', 'a.pt'), { root: cb });
    assert.deepEqual(JSON.parse(readFileSync(path.join(cb, 'tools', 'clearvoice', 'tool.json'), 'utf8')), { name: TOOL_DIRS.clearvoice.name, kind: 'model', use: TOOL_DIRS.clearvoice.use });
    put(path.join(cb, 'tools', 'demucs', 'tool.json'), '{"name":"自己写的"}');
    markTool(path.join(cb, 'tools', 'demucs', 'x'), { root: cb });
    assert.equal(readFileSync(path.join(cb, 'tools', 'demucs', 'tool.json'), 'utf8'), '{"name":"自己写的"}');
    markTool(path.join(ws, '.local', 'audio-tools', 'x', 'y'), { root: cb });
    assert.equal(existsSync(path.join(ws, '.local', 'audio-tools', 'x', 'tool.json')), false);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('Python 那份（tool_dirs.py）和 JS 同一套规则', () => {
  const { dir, cb, wt, ws } = fake();
  try {
    const code = `import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(tpl, 'scripts'))})
import tool_dirs as t
from pathlib import Path
cb, wt, ws = map(Path, sys.argv[1:4])
out = {
 'root': str(t.catbox_root(wt / 'templates' / 'vibecut' / 'scripts')),
 'none': t.catbox_root(ws),
 'df3': str(t.tool_path('deepfilternet3', root=cb, workspace=ws)),
 'cv': str(t.tool_path('clearvoice/venv/bin/python', root=cb, workspace=ws)),
 'venv': str(t.tool_path('demucs/venv/bin/demucs', root=cb, workspace=ws)),
 'new': str(t.tool_path('fish-s2/model', root=cb, workspace=ws)),
 'old': str(t.tool_path('silero-vad/v.jit', root=None, workspace=ws)),
}
t.mark_tool(cb / 'tools' / 'fish-s2' / 'model', root=cb)
print(json.dumps(out))`;
    const [cmd, ...pre] = python();
    const r = spawnSync(cmd, [...pre, '-c', code, cb, wt, ws], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.deepEqual(got, {
      root: cb, none: null,
      df3: path.join(cb, 'tools', 'deepfilternet3'),
      cv: path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', ...bin('python')),
      venv: path.join(ws, '.local', 'audio-tools', 'venv', ...bin('demucs')),
      new: path.join(cb, 'tools', 'fish-s2', 'model'),
      old: path.join(ws, '.local', 'ai-cut', 'models', 'v.jit'),
    });
    assert.equal(JSON.parse(readFileSync(path.join(cb, 'tools', 'fish-s2', 'tool.json'), 'utf8')).name, TOOL_DIRS['fish-s2'].name);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('降噪脚本在 CatBox 的工作树里认主目录 tools/deepfilternet3，缺了报这个位置，不新建 .local', () => {
  const [cmd, ...pre] = python();
  const { dir, cb, wt } = fake();
  try {
    const vc = path.join(wt, 'templates', 'vibecut');
    cpSync(path.join(tpl, 'scripts'), path.join(vc, 'scripts'), { recursive: true });
    for (const f of ['tool-dirs.json', 'models.json']) cpSync(path.join(tpl, 'engine', f), path.join(vc, 'engine', f));
    const run = name => spawnSync(cmd, [...pre, path.join(vc, 'scripts', name), '--check'], { encoding: 'utf8', cwd: dir, env: { ...process.env, VIBECUT_WORKSPACE: '', CATBOX_TOOLS_DIR: '' } });
    const df = run('denoise_speech.py');
    assert.notEqual(df.status, 0);
    assert.match(df.stderr, new RegExp(`${path.join(cb, 'tools', 'deepfilternet3').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`), '假的 deep-filter 哈希不对，报出的是主目录 tools/ 那份');
    assert.match(run('fix_wind_breath.py').stderr, /ClearerVoice 未安装/, '起得来，只是没装模型');
    for (const d of [cb, wt]) assert.equal(existsSync(path.join(d, '.local')), false, `${d} 下不新建 .local`);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('登记表和模型清单里的工具路径都走 ${tool:…} / tool，写的工具名都在 tool-dirs.json 里', () => {
  const reg = JSON.stringify(JSON.parse(readFileSync(path.join(tpl, 'features', 'registry.json'), 'utf8')).features);
  const models = JSON.parse(readFileSync(path.join(tpl, 'engine', 'models.json'), 'utf8'));
  assert.doesNotMatch(reg, /\$\{workspace\}\/\.local\/(audio-tools|ai-cut\/models|media\/models|cover-matting\/models)\//, '登记表里还有写死旧目录的工具路径');
  const names = [...reg.matchAll(/\$\{tool:([^}/]+)/g)].map(m => m[1]).concat(models.filter(m => m.tool).map(m => m.tool.split('/')[0]));
  assert.ok(names.length > 5);
  for (const n of names) assert.ok(TOOL_DIRS[n], `${n} 没登记在 tool-dirs.json`);
  for (const m of models) assert.ok(m.tool || m.path, `${m.id} 没写位置`);
  assert.ok(models.every(m => !String(m.path || '').includes('audio-tools')), '模型清单里还有写死 .local/audio-tools 的');
});

test('虚拟环境里的命令：Windows 上在 Scripts 里带 .exe；别的路径不动', () => {
  assert.equal(venvRel('demucs/venv/bin/demucs', true), 'demucs/venv/Scripts/demucs.exe');
  assert.equal(venvRel('venv/bin/python', true), 'venv/Scripts/python.exe');
  assert.equal(venvRel('demucs/venv/bin/demucs', false), 'demucs/venv/bin/demucs');
  assert.equal(venvRel('demucs/hub/bin/x', true), 'demucs/hub/bin/x');
});

test('降噪程序各系统一份：Mac、Windows、Linux 都有，JS 和 Python 取的是同一份；没有的系统说清楚', () => {
  const models = JSON.parse(readFileSync(path.join(tpl, 'engine', 'models.json'), 'utf8')), m = models.find(x => x.id === 'deepfilternet3');
  assert.deepEqual(checkModels(models), []);
  for (const at of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64']) assert.match(forMachine(m, at).url, /^https:/, at);
  assert.equal(forMachine(m, 'win32-x64').tool, 'deepfilternet3/deep-filter.exe');
  assert.equal(forMachine(m, 'aix-ppc64').unsupported, 'aix-ppc64');
  assert.match(checkModels([{ ...m, builds: { x: { url: 'http://a', sha256: '1', size: 0 } } }]).join(), /url.*sha256.*size/);
  const [cmd, ...pre] = python();
  const r = spawnSync(cmd, [...pre, '-c', 'import sys, json; sys.path.insert(0, sys.argv[1]); import tool_dirs as t; print(json.dumps(t.model_builds("deepfilternet3")))', path.join(tpl, 'scripts')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [mine, same] = JSON.parse(r.stdout);
  assert.ok(same.some(b => b.sha256 === forMachine(m).sha256));
  assert.equal(mine.tool, forMachine(m).tool);
});

test('Python 的文件锁两边通用：占着时另一个进程等着，放开了接着来', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vibecut-lock-')), log = path.join(dir, 'log.txt');
  const code = `import sys, time; sys.path.insert(0, sys.argv[1])
from file_lock import file_lock
for i in range(5):
    with file_lock(sys.argv[2]):
        open(sys.argv[3], 'a').write('(')
        time.sleep(0.02)
        open(sys.argv[3], 'a').write(')')`;
  try {
    const [cmd, ...pre] = python();
    const codes = await Promise.all([1, 2, 3].map(() => new Promise(done => spawn(cmd, [...pre, '-c', code, path.join(tpl, 'scripts'), path.join(dir, 'sub', 'a.lock'), log], { stdio: ['ignore', 'ignore', 'inherit'] }).on('close', done))));
    assert.deepEqual(codes, [0, 0, 0]);
    assert.equal(readFileSync(log, 'utf8'), '()'.repeat(15), '占着的时候没有别人进来');
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('登记表里直接跑的一段代码不把路径拼进去：Windows 的反斜杠会被当成转义，路径走参数', () => {
  const reg = JSON.parse(readFileSync(path.join(tpl, 'features', 'registry.json'), 'utf8')), bad = [];
  for (const f of reg.features) for (const c of [f.check?.command, f.check?.deepCommand]) if (Array.isArray(c)) c.forEach((x, i) => { if (/^-[ce]$/.test(c[i - 1] || '') && x.includes('${')) bad.push(f.id); });
  assert.deepEqual(bad, []);
});

test('自定义命令按空格拆开，带空格的路径用双引号括起来', async () => {
  const { splitCommand } = await import('../engine/plugins/lib.mjs');
  assert.deepEqual(splitCommand('"C:\\Program Files\\nodejs\\node.exe" "D:\\我的 脚本\\a.mjs" --x 1'), ['C:\\Program Files\\nodejs\\node.exe', 'D:\\我的 脚本\\a.mjs', '--x', '1']);
  assert.deepEqual(splitCommand('node  a.mjs'), ['node', 'a.mjs']);
});

test('插件用工具自己环境里的 Python，不碰系统里没装依赖的 python3；没有环境的退回系统的或说清楚装什么；指定的优先', { skip: IS_WIN && '假的 Python 是 sh 写的' }, () => {
  const { dir, cb, wt } = fake();
  try {
    const vc = path.join(wt, 'templates', 'vibecut'), log = path.join(dir, 'log.txt'), sys = path.join(dir, 'sysbin'), work = path.join(dir, 'work');
    for (const f of ['engine/plugins', 'engine/core/root.mjs', 'engine/tools/portable.mjs', 'engine/tools/tool-dirs.mjs', 'engine/tools/hdr.mjs', 'engine/tool-dirs.json', 'scripts']) cpSync(path.join(tpl, f), path.join(vc, f), { recursive: true });
    // 假的 Python：记下是哪一个、跑的什么，照各个工具的样子交出文件
    const py = (f, name) => { rmSync(f, { force: true }); put(f, `#!/bin/sh\necho "${name} $*" >> "${log}"\nmkdir -p "${work}/htdemucs/in"; for x in sound htdemucs/in/vocals htdemucs/in/no_vocals; do echo x > "${work}/$x.wav"; done\n`); chmodSync(f, 0o755); };
    const venv = name => path.join(cb, 'tools', name, 'venv', 'bin', 'python');
    py(path.join(sys, 'python3'), 'system');
    const go = (id, env = {}) => {
      rmSync(log, { force: true }); mkdirSync(work, { recursive: true });
      const r = spawnSync(process.execPath, [path.join(vc, 'engine', 'plugins', id, 'run.mjs')], { encoding: 'utf8', cwd: dir, input: JSON.stringify({ input: path.join(dir, 'in.wav'), work, params: { size: 1024 }, fps: 30 }), env: { PATH: `${sys}:/usr/bin:/bin`, HOME: dir, VIBECUT_WORKSPACE: path.join(dir, 'empty'), ...env } });
      return { ...r, ran: existsSync(log) ? readFileSync(log, 'utf8') : '' };
    };
    for (const id of ['repair-clearvoice', 'denoise-df3']) { const r = go(id); assert.equal(r.status, 0, r.stderr); assert.match(r.ran, /^system .*\.py /, `${id} 没装环境，用系统的`); }
    for (const [id, what] of [['separate-demucs', /Demucs 没装/], ['matte-birefnet', /抠像要的 Python 环境没装/], ['steady-raft', /防抖要的 Python 环境没装/]]) { const r = go(id); assert.equal(r.status, 1); assert.match(r.stderr, what); assert.equal(r.ran, ''); }
    for (const n of ['clearvoice', 'demucs', 'birefnet-portrait']) py(venv(n), n);
    assert.match(go('repair-clearvoice').ran, /^clearvoice .*fix_wind_breath\.py /);
    assert.match(go('denoise-df3').ran, /^clearvoice .*denoise_speech\.py /);
    assert.match(go('separate-demucs').ran, /^demucs -m demucs -n htdemucs /);
    assert.match(go('matte-birefnet').ran, /^birefnet-portrait .*matte-video-birefnet\.py /);
    assert.match(go('steady-raft').ran, /^birefnet-portrait .*steady_video\.py /);
    py(path.join(dir, 'my own', 'py'), 'mine');
    assert.match(go('repair-clearvoice', { VIBECUT_PYTHON: `"${path.join(dir, 'my own', 'py')}"` }).ran, /^mine .*fix_wind_breath\.py /);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('直接用系统 python3 跑脚本：缺包时换到工具环境里重跑同一条命令，只换一次；那里也没有就说明白', { skip: IS_WIN && '假的 Python 是 sh 写的' }, () => {
  const { dir, cb, wt } = fake(), [cmd, ...pre] = python();
  try {
    const vc = path.join(wt, 'templates', 'vibecut'), scripts = path.join(vc, 'scripts');
    cpSync(path.join(tpl, 'scripts'), scripts, { recursive: true }); cpSync(path.join(tpl, 'engine', 'tool-dirs.json'), path.join(vc, 'engine', 'tool-dirs.json'));
    put(path.join(scripts, 'probe.py'), "import sys\nfrom tool_dirs import use_venv\nuse_venv('clearvoice/venv', 'no_such_pkg', must='soft' not in sys.argv)\nprint('went on')\n");
    const go = (...args) => spawnSync(cmd, [...pre, path.join(scripts, 'probe.py'), ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, VIBECUT_WORKSPACE: '', VIBECUT_VENV_TRIED: '', CATBOX_TOOLS_DIR: '' } });
    const none = go('a'); assert.equal(none.status, 1); assert.match(none.stderr, /没装 no_such_pkg/); assert.doesNotMatch(none.stderr, /Traceback/);
    assert.equal(go('soft').stdout.trim(), 'went on');
    const py = path.join(cb, 'tools', 'clearvoice', 'venv', 'bin', 'python'); rmSync(py, { force: true });
    put(py, '#!/bin/sh\necho "venv ran $2 $3"; exit 7\n'); chmodSync(py, 0o755);
    const r = go('a b', 'c'); assert.deepEqual([r.status, r.stdout.trim()], [7, 'venv ran a b c'], '参数、退出码原样带过去');
    rmSync(py); put(py, `#!/bin/sh\nexec ${[cmd, ...pre].join(' ')} "$@"\n`); chmodSync(py, 0o755);
    const twice = go('a'); assert.equal(twice.status, 1); assert.match(twice.stderr, /没装 no_such_pkg/, '那里也没有：不来回换');
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('平台给了 CATBOX_TOOLS_DIR：JS 和 Python 都先认它（模板是软链进来的也装到这一套）；明说了总目录的照说的', () => {
  const { dir, cb, ws } = fake(), had = process.env.CATBOX_TOOLS_DIR, given = path.join(dir, 'Other', 'tools');
  try {
    process.env.CATBOX_TOOLS_DIR = given;
    assert.equal(toolPath('fish-s2/model', { workspaces: [ws] }), path.join(given, 'fish-s2', 'model'));
    assert.equal(toolPath('fish-s2/model', { root: cb, workspaces: [ws] }), path.join(cb, 'tools', 'fish-s2', 'model'));
    markTool(path.join(given, 'fish-s2', 'model'));
    assert.equal(existsSync(path.join(given, 'fish-s2', 'tool.json')), true);
    const [cmd, ...pre] = python();
    const r = spawnSync(cmd, [...pre, '-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(tpl, 'scripts'))})\nimport tool_dirs as t\nprint(t.tool_path('fish-s2/model'))`], { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), path.join(given, 'fish-s2', 'model'), r.stderr);
  } finally { if (had === undefined) delete process.env.CATBOX_TOOLS_DIR; else process.env.CATBOX_TOOLS_DIR = had; rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
