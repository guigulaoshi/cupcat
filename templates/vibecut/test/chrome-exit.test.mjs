// 后台 Chrome 用完关掉：不留没到点的定时器，剪辑命令做完就退，不多等
import assert from 'node:assert/strict';
import test from 'node:test';
import { findChrome, openPage } from '../engine/tools/chrome.mjs';

test('关掉后台 Chrome 以后没有还在等的定时器', { skip: !findChrome() && '没有 Chrome' }, async () => {
  const timers = () => process.getActiveResourcesInfo().filter(x => x === 'Timeout').length, before = timers(), page = await openPage();
  assert.equal(await page.run('1 + 1'), 2); await page.close();
  assert.equal(timers(), before);
});
