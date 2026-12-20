// 英文界面的直播台：DJ 输入框的提示（data-hold）也换成英文；OBS 那一行的按钮不折成两行
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, sleep, serve, browser } from './browser.mjs';

test('英文直播台的输入框提示和 OBS 按钮', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(`${site.url}?lang=en`, 1440, 900, `!!document.getElementById('djq')`);
    await sleep(800);
    const got = await b.run(`(() => { const s = document.getElementById('setup'), lh = parseFloat(getComputedStyle(s).lineHeight) || 16;
      return { hold: document.getElementById('djq').dataset.hold, setup: s.textContent, oneLine: s.getBoundingClientRect().height < lh * 1.8 + 12 }; })()`);
    assert.equal(got.hold, 'Type, or paste an image or link');
    assert.equal(got.setup, 'Open OBS');
    assert.ok(got.oneLine, `「Open OBS」折成了两行：${JSON.stringify(got)}`);
  } finally { await b.close?.(); await site.done(); }
});
