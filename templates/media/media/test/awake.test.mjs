// 电脑直播的防休眠：露出来挂上，收起来摘掉，重复给同一个状态不重复挂
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAwake } from '../app/awake.mjs';

test('防休眠：电脑直播那页收起后摘掉，再露出来重新挂', () => {
  const log = [];
  let n = 0;
  const psb = { start: kind => { log.push(`start ${kind}`); return ++n; }, stop: id => log.push(`stop ${id}`) };
  const awake = createAwake(psb);
  assert.equal(awake(true), true);
  assert.equal(awake(true), true, '还露着不重复挂');
  assert.equal(awake(false), false);
  assert.equal(awake(false), false);
  assert.equal(awake(true), true);
  assert.deepEqual(log, ['start prevent-app-suspension', 'stop 1', 'start prevent-app-suspension']);
});

test('防休眠：跑测试时不真挂', () => {
  const psb = { start: () => { throw new Error('不该挂'); }, stop: () => {} };
  assert.equal(createAwake(psb, () => true)(true), false);
});
