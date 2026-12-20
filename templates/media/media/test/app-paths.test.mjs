// CatBox 外壳给网页登录分区；独立运行时沿用旧分区。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setWebPartition, webPartition } from '../app/paths.mjs';

test('网页登录分区跟随外壳，并能回退到旧分区', () => {
  assert.equal(webPartition(), 'persist:logins');
  setWebPartition('persist:catbox');
  assert.equal(webPartition(), 'persist:catbox');
  setWebPartition('');
  assert.equal(webPartition(), 'persist:catbox');
  setWebPartition('persist:logins');
});
