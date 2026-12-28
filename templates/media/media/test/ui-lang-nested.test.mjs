// 直播页里套着的直播台跟着外面的语言走：网址带 ?lang=en 时直播台也是英文；CatBox 外壳发 { catbox: 'lang' } 换语言时一起换
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, sleep, serve, browser } from './browser.mjs';
import { until } from './until.mjs';

// 框里正在换页时还没有 body：回 null，等下一眼
const inner = `(() => { const w = document.querySelector('iframe[src^="/studio"]')?.contentWindow; return w?.document?.body ? { lang: w.cupcatLang?.(), obs: w.document.body.innerText.includes('打开 OBS') } : null; })()`;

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

test('直播页转发 safe 安全区和语言给直播台，子框重load后也补发最新值', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  const readSafe = `(() => {
    const w = document.querySelector('iframe[src^="/studio"]')?.contentWindow;
    if (!w?.document?.body) return null;   // 框里正在换页，还没有 body：等下一眼
    const root = w.document.documentElement, cs = w.getComputedStyle(w.document.body), bar = w.document.querySelector('.bar');
    return {
      lang: w.cupcatLang?.(),
      top: root.style.getPropertyValue('--safe-top'),
      exit: root.style.getPropertyValue('--safe-exit'),
      padTop: cs.paddingTop,
      barRight: bar ? w.getComputedStyle(bar).paddingRight : '',
    };
  })()`;
  try {
    await b.open(site.url.replace(/\/studio$/, '/live?lang=zh'), 1280, 800, `!!document.querySelector('iframe[src^="/studio"]')`);
    await until(async () => (await b.run(readSafe))?.lang === 'zh', '等直播台载完');
    await b.run(`postMessage({ catbox: 'safe', top: 44, right: 8, bottom: 20, left: 4, exit: 56 }, '*'); postMessage({ catbox: 'lang', lang: 'en' }, '*');`);
    let got = null;
    await until(async () => { got = await b.run(readSafe); return got?.top === '44px' && got?.exit === '56px' && got?.lang === 'en'; }, '直播台收到 safe 和 lang');
    assert.equal(got.padTop, '44px', '直播台 body 应避让 --safe-top');
    assert.equal(got.barRight, '88px', '直播台顶栏右边应避让 --safe-exit（32 + 56）');

    // 子框重新加载后，/live 的 load 监听应自动补发最新的 safe 与 lang
    await b.run(`(() => { const f = document.querySelector('iframe[src^="/studio"]'); f.contentWindow.__reloaded = 1; f.contentWindow.location.reload(); })()`);
    await until(async () => {
      const fresh = await b.run(`(() => { const w = document.querySelector('iframe[src^="/studio"]')?.contentWindow; return w && !w.__reloaded && w.cupcatLang?.() === 'en'; })()`);
      if (!fresh) return false;
      got = await b.run(readSafe);
      return got?.top === '44px' && got?.exit === '56px' && got?.lang === 'en';
    }, '子框重载后补发最新的 safe 和 lang');
    assert.equal(got.top, '44px');
    assert.equal(got.exit, '56px');
    assert.equal(got.lang, 'en');
  } finally { await b.close?.(); await site.done(); }
});
