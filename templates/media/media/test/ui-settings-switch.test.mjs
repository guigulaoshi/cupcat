// 设置里的平台开关（设置页 /settings、顶栏齿轮里的「平台」）：连点几个都存上；存不上的说一声，开关回到服务里的样子
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, serve, browser } from './browser.mjs';
import { until } from './until.mjs';

// 改平台的请求先攒着，__let() 才放行；__down 时一律断网
const HOLD = `(() => { const real = window.fetch.bind(window), held = []; window.__let = () => { window.__open = true; held.splice(0).forEach(f => f()); };
  window.fetch = async (url, opts) => { if (new URL(url, location.href).pathname === '/api/platforms') { if (window.__down) throw new TypeError('Failed to fetch'); if (opts?.method === 'POST' && !window.__open) await new Promise(ok => held.push(ok)); } return real(url, opts); }; })()`;
const PAGES = [
  ['设置页', '/settings', `document.querySelectorAll('.plat').length >= 13`, '', `.plat`, '.ppub'],
  ['齿轮里的平台', '/lives', `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`, `window.cupcatOpenSettings('platforms')`, '.platrow:not(.plathead)', '.platcol:not(.platlive)'],
];
for (const [name, url, ready, enter, rowSel, cell] of PAGES) test(`${name}：连点两个平台的发布开关都存上；断网时写「没存上」，开关照服务里的画`, { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const saved = async () => (await (await fetch(`${base}/api/platforms`)).json()).publish;
  const button = (p, text) => `[...[...document.querySelectorAll('${rowSel}')].find(r => r.textContent.includes('${p}')).querySelectorAll('${cell} button')].find(x => x.textContent === '${text}')`;
  const on = p => b.run(`${button(p, '开')}.getAttribute('aria-pressed') === 'true'`);
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD });
    await b.open(`${base}${url}?lang=zh`, 1280, 900, ready);
    if (enter) await b.run(`void ${enter}`);
    await until(() => b.run(`!!${button('YouTube', '开')}`), '平台开关画出来');
    assert.deepEqual([await on('YouTube'), await on('TikTok')], [false, false]);
    await b.run(`${button('YouTube', '开')}.click(); ${button('TikTok', '开')}.click()`);
    assert.deepEqual([await on('YouTube'), await on('TikTok')], [true, true], '点了当场亮');
    await b.run('window.__let()');
    await until(async () => (await saved()).includes('tiktok'), '后点的存上');
    assert.ok((await saved()).includes('youtube'), '先点的也在');

    await b.run(`window.__down = true; ${button('YouTube', '关')}.click()`);
    await until(() => b.run(`document.querySelector('[role="alert"]')?.textContent === '没存上'`), '写出没存上');
    assert.equal(await on('YouTube'), true, '没存上的开关回到服务里的样子');
    await b.run(`window.__down = false; ${button('YouTube', '关')}.click()`);
    await until(async () => !(await saved()).includes('youtube'), '再点一次存上');
    assert.equal(await b.run(`!!document.querySelector('[role="alert"]')`), false);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});
