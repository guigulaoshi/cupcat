// 本机工具和模型在哪：CatBox 里认总目录 tools/<名>/（工作树里也认主目录那份），没有再看工作区旧目录，都没有落到 tools/（装和下载用）；
// 脱离 CatBox 照旧目录。JS（tool-dirs.mjs）和 Python（tool_dirs.py）同一套规则；登记表、模型清单、降噪脚本都走它。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catboxRoot, legacyPath, toolPath, markTool, TOOL_DIRS } from '../engine/tools/tool-dirs.mjs';
import { python } from '../engine/tools/portable.mjs';

const tpl = fileURLToPath(new URL('..', import.meta.url));
const put = (f, body = '') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, body); };

// 假的 CatBox：主目录和工作树里都有 platform/tools.json，tools/ 只在主目录；另有一个旧布局的工作区
function fake() {
  const dir = mkdtempSync(path.join(tmpdir(), 'vibecut-tools-'));
  const cb = path.join(dir, 'CatBox'), wt = path.join(cb, '.worktrees', 'w'), ws = path.join(dir, 'ws');
  put(path.join(cb, 'platform', 'tools.json'), '{}');
  put(path.join(wt, 'platform', 'tools.json'), '{}');
  put(path.join(cb, 'tools', 'deepfilternet3', 'deep-filter'), 'x');
  put(path.join(cb, 'tools', 'demucs', 'hub', 'checkpoints', 'w.th'), 'x');
  put(path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', 'bin', 'python'), 'x');
  put(path.join(ws, '.local', 'audio-tools', 'venv', 'bin', 'demucs'), 'x');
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
    assert.equal(at('clearvoice/venv/bin/python'), path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', 'bin', 'python'));
    // 同一个工具一部分在 tools/、一部分还在旧目录（Demucs 的权重和 venv）
    assert.equal(at('demucs'), path.join(cb, 'tools', 'demucs'));
    assert.equal(at('demucs/venv/bin/demucs'), path.join(ws, '.local', 'audio-tools', 'venv', 'bin', 'demucs'));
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
      cv: path.join(ws, '.local', 'audio-tools', 'clearvoice', 'venv', 'bin', 'python'),
      venv: path.join(ws, '.local', 'audio-tools', 'venv', 'bin', 'demucs'),
      new: path.join(cb, 'tools', 'fish-s2', 'model'),
      old: path.join(ws, '.local', 'ai-cut', 'models', 'v.jit'),
    });
    assert.equal(JSON.parse(readFileSync(path.join(cb, 'tools', 'fish-s2', 'tool.json'), 'utf8')).name, TOOL_DIRS['fish-s2'].name);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('降噪脚本在 CatBox 的工作树里认主目录 tools/deepfilternet3，缺了报这个位置，不新建 .local', t => {
  const [cmd, ...pre] = python();
  if (spawnSync(cmd, [...pre, '-c', 'import fcntl'], { encoding: 'utf8' }).status !== 0) return t.skip('降噪脚本只在有 fcntl 的系统上跑');
  const { dir, cb, wt } = fake();
  try {
    const vc = path.join(wt, 'templates', 'vibecut');
    cpSync(path.join(tpl, 'scripts'), path.join(vc, 'scripts'), { recursive: true });
    cpSync(path.join(tpl, 'engine', 'tool-dirs.json'), path.join(vc, 'engine', 'tool-dirs.json'));
    const run = name => spawnSync(cmd, [...pre, path.join(vc, 'scripts', name), '--check'], { encoding: 'utf8', cwd: dir, env: { ...process.env, VIBECUT_WORKSPACE: '' } });
    const df = run('denoise_speech.py');
    assert.notEqual(df.status, 0);
    assert.match(df.stderr, new RegExp(`${path.join(cb, 'tools', 'deepfilternet3').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`), '假的 deep-filter 哈希不对，报出的是主目录 tools/ 那份');
    run('fix_wind_breath.py');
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
