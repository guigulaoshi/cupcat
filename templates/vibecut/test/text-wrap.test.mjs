// 字幕折行：英文按词断，不把一个词拆成两半；中文照旧一个字一断
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrap } from '../engine/web/text.js';

const ctx = { measureText: t => ({ width: [...t].length * 10 }) };   // 每个字 10 像素

test('英文按词折行', () => {
  const lines = wrap(ctx, 'Walking through the bamboo in Arashiyama.', 300);
  assert.deepEqual(lines, ['Walking through the bamboo in', 'Arashiyama.']);
  for (const l of lines) assert.ok([...l].length * 10 <= 300 && l === l.trim());
});
test('中文一个字一断', () => {
  assert.deepEqual(wrap(ctx, '三天两夜的京都慢慢走', 50), ['三天两夜的', '京都慢慢走']);
});
test('中英混排和超长单词', () => {
  assert.deepEqual(wrap(ctx, '去 Arashiyama 竹林', 80), ['去 Arashi', 'yama 竹林']);
  assert.deepEqual(wrap(ctx, 'short', 300), ['short']);
});
