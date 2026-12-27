// 各技能目录里的 Python 测试（test_*.py）也跟着自媒体的 npm test 一起跑：找到有 test_*.py 的目录，在那个目录里跑 python -m unittest
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { python } from '../lib/portable.mjs';

const skills = path.resolve(import.meta.dirname, '..', '..');
const [py, ...pre] = python();
const SKIP = new Set(['node_modules', 'vendor', '.runtime', '__pycache__', 'android', '.git']);

async function dirsWithTests(dir, depth = 0, out = []) {
  const names = await readdir(dir, { withFileTypes: true }).catch(() => []);
  if (names.some(d => d.isFile() && /^test_.*\.py$/.test(d.name))) out.push(dir);
  if (depth < 4) for (const d of names) if (d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name)) await dirsWithTests(path.join(dir, d.name), depth + 1, out);
  return out;
}

for (const dir of await dirsWithTests(skills)) {
  test(`Python 测试：${path.relative(skills, dir)}`, () => {
    const r = spawnSync(py, [...pre, '-B', '-m', 'unittest', 'discover', '-q', '-s', '.', '-p', 'test_*.py'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.trim().slice(-2000));
  });
}
