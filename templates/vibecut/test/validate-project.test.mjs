// 工程校验：素材是不是缓存只看它相对工程目录的路径，工程放在叫 cache、qa 之类的目录下不误判
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'validate_project.py');
const python = process.platform === 'win32' ? 'python' : 'python3';

test('缓存引用只看素材的相对路径', { skip: spawnSync(python, ['--version']).status !== 0 && '没有 Python' }, () => {
  // 没装 opentimelineio、jsonschema 也能载入脚本：先放两个空模块
  const code = `
import sys, types, json, importlib.util
for m in ('opentimelineio', 'jsonschema'): sys.modules[m] = types.ModuleType(m)
spec = importlib.util.spec_from_file_location('vp', sys.argv[1]); vp = importlib.util.module_from_spec(spec); spec.loader.exec_module(vp)
print(json.dumps([vp.cache_reference(p) for p in sys.argv[2:]]))
`;
  const r = spawnSync(python, ['-c', code, script, 'media/a.mp4', 'cache/a.mp4', 'media/renders/b.mov', 'qa/x.png'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [false, true, true, true]);
});
