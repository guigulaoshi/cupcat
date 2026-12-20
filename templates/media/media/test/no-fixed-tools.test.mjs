// 外部命令按 PATH 找：不写死 Homebrew 或系统自带的路径（Intel Mac、Windows、Linux、工具清单装进 tools/ 的都找不到）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SKIP = new Set(['node_modules', 'test', 'platform', '.local']);
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (SKIP.has(e.name) ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(mjs|js)$/.test(e.name) ? [path.join(d, e.name)] : []));

test('程序里不写死 ffmpeg、ffprobe 的路径', () => {
  const bad = [];
  for (const f of walk(root)) readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (/['"`](\/opt\/homebrew|\/usr\/local|\/usr)\/bin\/(ffmpeg|ffprobe)['"`]/.test(l)) bad.push(`${path.relative(root, f)}:${i + 1}`); });
  assert.deepEqual(bad, []);
});
