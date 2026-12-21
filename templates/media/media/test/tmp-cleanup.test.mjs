// 测试跑完不在系统临时目录留东西：每条跑测试的命令都先加载 test/_tmp.mjs，它建的目录进程退出时整个删掉
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('跑测试的命令都先加载 _tmp.mjs；它把临时目录换成自己的一层，退出时删掉', () => {
  const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  for (const [name, cmd] of Object.entries(scripts).filter(([, c]) => c.includes('--test'))) assert.match(cmd, /--import \.\/test\/_tmp\.mjs/, name);
  const out = execFileSync(process.execPath, ['--import', './test/_tmp.mjs', '-e', 'const os = require("node:os"), fs = require("node:fs"); const d = fs.mkdtempSync(require("node:path").join(os.tmpdir(), "x-")); process.stdout.write(os.tmpdir() + "\\n" + d)'], { cwd: root, encoding: 'utf8' });
  const [own, made] = out.trim().split('\n');
  assert.match(path.basename(own), /^cupcat-run-/);
  assert.ok(made.startsWith(own), '用例建的目录在这一层里面');
  assert.ok(!existsSync(own), '退出后整个删掉');
});
