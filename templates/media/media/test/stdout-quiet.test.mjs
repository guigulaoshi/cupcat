// 测试子进程里 console.log 不进标准输出（那是测试运行器收消息的通道），改到标准错误
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('测试预加载把 console.log / info / debug 改打到标准错误，不夹进测试运行器的消息通道', () => {
  const r = spawnSync(process.execPath, ['--import', './test/_tmp.mjs', '-e', "console.log('读数：一'); console.info('二'); console.debug('三')"], { cwd: path.dirname(import.meta.dirname), encoding: 'utf8' });
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /读数：一[\s\S]*二[\s\S]*三/);
});
