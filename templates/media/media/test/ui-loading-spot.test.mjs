// 接口都没回来时，圈落在哪由 /loading.css 定死：整页在等的和外壳垫在框底下的圈同一点（center 30% / 26px），分栏的在自己那栏 30% 高处、几栏齐平；窄屏叠成一栏时只留一个、也在整页那一点。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { CHROME, serve, browser } from './browser.mjs';
import { until as waitFor } from './until.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试';
// 接口和推送一律不回（设置左栏有哪几项的清单照给，才点得到后面几页）
const DEAF = `(() => { const real = window.fetch.bind(window); window.fetch = (u, o) => (/^\\/(api(?!\\/prefs$)|edit|term)\\//.test(new URL(typeof u === 'string' ? u : u.url, location.href).pathname) ? new Promise(() => {}) : real(u, o));
  window.EventSource = class extends EventTarget { close() {} }; localStorage.setItem('cupcat-accounts-tab', 'list'); })()`;
// 看得见的大圈：上沿、中线，和它那一栏的上沿、高、中线
const SPOTS = `[...document.querySelectorAll('.cb-loading:not(.inline)')].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => { const s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(), page = e.classList.contains('cb-page'), box = page ? { top: 0, left: 0, width: innerWidth, height: innerHeight } : r;
  return { kind: page ? 'page' : e.classList.contains('cb-pane') ? 'pane' : 'block', in: e.parentElement.id, y: r.top + parseFloat(s.top), x: r.left + parseFloat(s.left) + parseFloat(s.width) / 2, w: s.width, top: box.top, height: box.height, mid: box.left + box.width / 2 }; })`;
const near = (a, b) => Math.abs(a - b) <= 1, at = h => 0.3 * (h - 26) + 2;

for (const [name, w, h] of [['电脑', 1280, 860], ['手机', 390, 780]]) test(`${name}宽度：接口没回来时，各页的圈都落在规定的那一点`, { skip }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, ''), narrow = w < 900;
  // 哪一页、等着的是哪几块；手机上叠成一栏的，第一块就在整页那一点
  const pages = { '/accounts': ['sumright'], '/materials?id=p%3Ax': ['list'], '/': ['stage'], '/m/edit': ['list'], '/lives': narrow ? ['livelist'] : ['livelist', 'livedetail', 'livefeed'], '/edit': ['editlist'], '/files?id=p%3Ax': ['tree', 'grid'], '/studio': ['stream-list'] };
  const whole = new Set(['/accounts', '/materials?id=p%3Ax', '/', '/m/edit', ...(narrow ? ['/lives', '/edit'] : [])]);
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: DEAF });
    for (const [p, boxes] of Object.entries(pages)) {
      await b.open(`${base}${p}`, w, h, `document.readyState === 'complete' && !!document.querySelector('.cb-loading')`);
      let got;
      await waitFor(async () => { got = await b.run(SPOTS); return got.length === boxes.length; }, () => `${p} 该转 ${boxes.length} 个圈，现在 ${JSON.stringify(got)}`);
      if (process.env.SHOT) await writeFile(`${process.env.SHOT}-${w}-${p.replace(/\W+/g, '_')}.png`, Buffer.from((await b.send('Page.captureScreenshot', {})).result.data, 'base64'));
      assert.deepEqual(got.map(x => x.in), boxes, p);
      for (const x of got) {
        const say = `${p} ${JSON.stringify(x)}`;
        assert.equal(x.w, '22px', say);
        if (whole.has(p)) assert.ok(near(x.y, at(h)) && Math.abs(x.x - w / 2) <= 8, say);
        else assert.ok(x.height > 100 && Math.abs(x.y - x.top - 0.3 * x.height + 5.8) <= 1 && near(x.x, x.mid), say);
      }
      assert.ok(got.every(x => near(x.y, got[0].y)), `${p} 几栏齐平：${JSON.stringify(got)}`);
    }
    // 手机剪辑点开一条：素材还没读到，圈跟清单那一页落在同一点
    await b.open(`${base}/m/edit`, w, h, `typeof openItem === 'function'`);
    await b.run(`localStorage.setItem('cupcat-m-tab', '"files"'); tab = 'files'; void openItem('p:x')`); await waitFor(() => b.run(`!!document.querySelector('#filelist > .cb-loading')?.checkVisibility()`), '素材在等');
    const [mine] = await b.run(SPOTS); assert.ok(mine.in === 'filelist' && near(mine.y, at(h)) && Math.abs(mine.x - w / 2) <= 8, JSON.stringify(mine));
    assert.ok(await b.run(`document.querySelector('.actions').getBoundingClientRect().bottom`) < mine.y, '不压着上传那排'); await b.run(`localStorage.removeItem('cupcat-m-tab')`);
    // 设置：左边那栏在，右边这一栏等着；圈在右栏正中，不跟着正文的窄宽度偏到左边
    await b.open(`${base}/lives`, w, h, `typeof window.cupcatOpenSettings === 'function'`);
    await b.run(`void window.cupcatOpenSettings('platforms')`); await waitFor(() => b.run(`document.querySelectorAll('.setnav button').length > 3`), '设置打开，左栏齐了');
    let panes = 0;
    for (let i = 0; i < await b.run(`document.querySelectorAll('.setnav button').length`); i++) {
      await b.run(`document.querySelectorAll('.setnav button')[${i}].click()`);
      const got = await b.run(`(() => { const p = document.querySelector('.setbody'), e = p.querySelector(':scope > .cb-loading:not(.inline)'); if (!e) return null; const s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(), o = p.getBoundingClientRect(); return { pane: e.classList.contains('cb-pane'), y: r.top + parseFloat(s.top) - o.top - 0.3 * p.clientHeight, x: r.left + parseFloat(s.left) + 11 - o.left - p.clientWidth / 2 }; })()`);
      if (!got) continue;
      panes++; assert.ok(got.pane && Math.abs(got.y + 5.8) <= 1 && Math.abs(got.x) <= 1, JSON.stringify(got));
      if (process.env.SHOT) await writeFile(`${process.env.SHOT}-${w}-settings${i}.png`, Buffer.from((await b.send('Page.captureScreenshot', {})).result.data, 'base64'));
    }
    assert.ok(panes > 0, '设置里有等着的那几页');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});
