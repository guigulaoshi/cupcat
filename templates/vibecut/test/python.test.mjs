// scripts/ 里的 Python 测试（test_*.py）也跟着 npm test 一起跑：在那个目录里跑 python -m unittest。没有 Python、缺依赖时写明原因跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { python } from '../engine/tools/portable.mjs';

const dir = path.resolve(import.meta.dirname, '..', 'scripts'), [py, ...pre] = python();
const run = (...args) => spawnSync(py, [...pre, '-B', ...args], { cwd: dir, encoding: 'utf8', timeout: 120000, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
const names = readdirSync(dir).filter(n => /^test_.*\.py$/.test(n)).map(n => n.slice(0, -3));
const ready = run('-c', 'print("ok")');

test('scripts/ 里有 Python 测试', () => assert.ok(names.includes('test_speech_boundaries'), String(names)));
for (const name of names) {
  test(`Python 测试 ${name}`, t => {
    if (ready.status !== 0) return t.skip(`没有能用的 Python（${py}）：${ready.error?.message || ready.stderr}`);
    const r = run('-m', 'unittest', '-q', name);
    // 只有第三方模块没装才算缺依赖；自己目录里的脚本引不到是真的坏了
    const lack = /ModuleNotFoundError: No module named '([\w.]+)'/.exec(r.stderr)?.[1];
    if (lack && !readdirSync(dir).includes(`${lack}.py`) && !/^check_|^test_/.test(lack)) return t.skip(`没装 Python 模块 ${lack}`);
    assert.equal(r.status, 0, r.error?.message || r.stderr);
    assert.match(r.stderr, /Ran [1-9]\d* tests?/, '一条都没跑到');
  });
}
