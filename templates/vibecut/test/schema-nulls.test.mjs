// 工程里的标记、组合里混进 null：校验回问题清单，不崩
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../engine/core/schema.mjs';

test('markers、groups 里有 null：报问题，不抛异常', () => {
  const problems = validate({ tracks: [{ id: 't1', type: 'video', role: 'main', locked: false, hidden: false, muted: false, items: [{ id: 'c1', markers: [null] }] }], markers: [null], groups: [null], media: {} });
  assert.ok(problems.includes('标记不对'), String(problems));
  assert.ok(problems.includes('组合不对'), String(problems));
});
