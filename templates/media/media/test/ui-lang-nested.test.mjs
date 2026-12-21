// 直播页里套着的直播台跟着外面的语言走：网址带 ?lang=en 时直播台也是英文；CatBox 外壳发 { catbox: 'lang' } 换语言时一起换
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, sleep, serve, browser } from './browser.mjs';
import { until } from './until.mjs';

const inner = `(() => { const w = document.querySelector('iframe[src^="/studio"]')?.contentWindow; return w ? { lang: w.cupcatLang?.(), obs: w.document.body.innerText.includes('打开 OBS') } : null; })()`;

test('直播台跟着直播页和外壳的语言', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url.replace(/\/studio$/, '/live?lang=en'), 1512, 950, `!!document.querySelector('iframe[src^="/studio"]')`);
    let got = null;
    for (let i = 0; i < 40 && !(got = await b.run(inner))?.lang; i++) await sleep(150);
    await until(async () => { got = await b.run(inner); return got?.lang === 'en' && !got.obs; }, '直播台换成英文、字也翻好').catch(() => {});
    assert.equal(got?.lang, 'en', `直播台应该跟着直播页用英文：${JSON.stringify(got)}`);
    assert.equal(got.obs, false, '英文时直播台里不该还写「打开 OBS」');
    await b.run(`postMessage({ catbox: 'lang', lang: 'zh' }, '*')`);
    await until(async () => { got = await b.run(inner); return got?.lang === 'zh' && got.obs; }, '直播台换回中文、字也换回来').catch(() => {});
    assert.equal(got?.lang, 'zh', `外壳换成中文，直播台也该换：${JSON.stringify(got)}`);
    assert.equal(got.obs, true);
  } finally { await b.close?.(); await site.done(); }
});

test('没给 ?lang= 时按浏览器语言（非 zh 兜底 en；zh 开头走 zh），键名统一为 catbox.lang', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve();
  const bEn = await browser({ lang: 'fr-FR' });
  const bZh = await browser({ lang: 'zh-CN' });
  try {
    await bEn.open(site.url, 1280, 800, `typeof window.cupcatLang === 'function'`);
    assert.equal(await bEn.run(`window.cupcatLang()`), 'en', '非中文浏览器应兜底 en');
    await bEn.run(`window.cupcatSetLang('zh')`);
    assert.equal(await bEn.run(`localStorage.getItem('catbox.lang')`), 'zh', '应写入统一键名 catbox.lang');

    await bZh.open(site.url, 1280, 800, `typeof window.cupcatLang === 'function'`);
    assert.equal(await bZh.run(`window.cupcatLang()`), 'zh', '中文浏览器应默认 zh');
  } finally { await bEn.close?.(); await bZh.close?.(); await site.done(); }
});
