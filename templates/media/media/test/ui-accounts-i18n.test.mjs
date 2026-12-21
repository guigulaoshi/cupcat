// 账号页的「平台的后台网页在自媒体应用里打开。」在英文模式下要真的翻成英文：原文必须和 lang-en.js 的词典键一致
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, serve, browser } from './browser.mjs';
import { until } from './until.mjs';

test('英文模式下账号页空态说明翻成英文，不残留中文', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url.replace(/\/studio$/, '/accounts?lang=en'), 1280, 800, `!!document.getElementById('slotnote')`);
    await until(() => b.run(`/Platform dashboards/.test(document.getElementById('slotnote').textContent)`), '说明翻成英文').catch(() => {});
    const note = await b.run(`document.getElementById('slotnote').textContent`);
    assert.match(String(note), /Platform dashboards open in the Cupcat app/i, `英文模式下应翻成英文：${note}`);
    assert.doesNotMatch(String(note), /[\u4e00-\u9fa5]/, `英文模式下不该残留中文：${note}`);
  } finally { await b.close?.(); await site.done(); }
});
