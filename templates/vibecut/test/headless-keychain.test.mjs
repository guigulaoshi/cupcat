// 后台无界面 Chrome 用临时资料目录：不许去碰系统钥匙串，否则 Mac 上可能弹出钥匙串对话框、把导出卡住
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('导出和动画渲染起的 Chrome 都用假钥匙串', async () => {
  for (const f of ['../engine/tools/chrome.mjs', '../src/animation-render.mjs']) assert.match(await readFile(new URL(f, import.meta.url), 'utf8'), /'--use-mock-keychain'/);
});
