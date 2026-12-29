// 「数据」页的可选卡片：原来三张照旧、新的两张默认关且不取数据；打开、关掉、排序记得住；数变了跟着重画；中英文、手机宽度不溢出
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CHROME, serve, browser } from './browser.mjs';
import { until } from './until.mjs';
import { groupRecord, ingest, platformReadRecord, toRecords } from '../common/db.mjs';

const DAY = 864e5, NOW = Date.now();
// 拆包检查（platform/bin/pack-check.mjs）逐个当某个功能包不存在各跑一遍：少了谁，别的都照常
const WITHOUT = (process.env.CATBOX_TEST === '1' && process.env.CATBOX_PACKS_WITHOUT || '').split(',');
const has = id => !WITHOUT.includes(id), only = (...ids) => ids.filter(has);
const ORDER = only('followers', 'heat', 'frequency', 'conversion', 'growth');
const post = (p, n, play) => ({ id: `${p}:${n}`, at: NOW - n * DAY, title: `视频${n}`, dur: 60, play, like: 3, comment: 1, share: 0, collect: 0 });

test('可选卡片：默认样子、开关、排序、按需取数、重画、中英文和手机', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), base = site.url.replace(/\/studio$/, ''), db = process.env.INTERACTION_STORE_DB;
  const save = (stats, at) => ingest([...Object.entries(stats).map(([p, x]) => platformReadRecord(p, { fans: x.fans }, at)), ...toRecords(stats, at)], { db });
  const b = await browser();
  const shot = async name => { if (process.env.SHOT) await writeFile(path.join(process.env.SHOT, `${name}.png`), Buffer.from((await b.send('Page.captureScreenshot', {})).result.data, 'base64')); };
  try {
    for (let n = 40; n >= 0; n -= 2) await save({
      douyin: { fans: 1000 + (40 - n) * 30, videos: [post('douyin', 45, 9000 + (40 - n) * 900), ...(n <= 8 ? [post('douyin', 8, 4000 * (9 - n))] : [])] },
      bilibili: { fans: 400 - (40 - n), videos: [post('bilibili', 8.1, 500)] }, ...(n % 4 ? {} : { weixin: { fans: 90, videos: [post('weixin', 8.2, 50)] } }),
    }, NOW - n * DAY);
    await ingest([groupRecord([['douyin:8', 'bilibili:8.1', 'weixin:8.2']])], { db });
    const slots = () => b.run(`[...document.querySelectorAll('#overview > .card-slot')].map(x => x.dataset.card).join()`);
    const asked = p => b.run(`performance.getEntriesByType('resource').some(x => new URL(x.name).pathname.startsWith('/api/accounts/packs/${p}'))`);
    const ready = what => until(() => b.run(`${what} && !document.querySelector('#overview .card-wait')`), what);
    const drawn = [has('conversion') && `document.querySelectorAll('.convrow').length === 3`, has('growth') && `!!document.querySelector('[data-card=growth] .hline')`].filter(Boolean).join(' && ');
    const open = (lang, w, h) => b.open(`${base}/accounts?lang=${lang}`, w, h, `!!document.querySelector('#overview .card-slot')`);
    await open('zh', 1280, 860);
    await ready(`document.querySelectorAll('#overview .heatsvg').length === ${only('heat', 'frequency').length}`);
    assert.equal(await slots(), only('followers', 'heat', 'frequency').join(), '和原来一样三张、同样的顺序');
    assert.equal(await b.run(`new Set([...document.querySelectorAll('#overview > .card-slot')].map(x => x.getBoundingClientRect().top)).size`), 1, '并排一行');
    assert.deepEqual([await asked('growth'), await asked('conversion')], [false, false], '关着的不取数据');
    assert.equal(await b.run(`!!document.querySelector('.cardtools [data-cards-fresh]')`), true, '有新卡片，亮小点');
    await shot('default');

    // 编辑：打开两张新的
    const press = expr => b.run(`(${expr}).click()`);
    await press(`document.querySelector('.cardtools button')`);
    await until(() => b.run(`document.querySelectorAll('.cards-dlg .cards-item').length === ${ORDER.length}`), '每张都列出来');
    await shot('edit');
    for (const id of only('growth', 'conversion')) await press(`document.getElementById('cards-sw-${id}')`);
    await ready(drawn);
    await until(async () => JSON.parse(await readFile(path.join(site.dir, 'cards.json'), 'utf8').catch(() => '{}')).stats?.on?.[ORDER.at(-1)] === true, '存在本机数据目录，没碰对话的');
    if (has('conversion') && has('growth')) await press(`document.querySelector('.cards-item[data-card=conversion] [data-move=up]')`);
    assert.equal(await slots(), ORDER.join());
    await press(`document.querySelector('.cards-top button')`);
    const text = sel => b.run(`document.querySelector('${sel}').innerText`);
    if (has('conversion')) assert.match(await text('[data-card=conversion]'), /抖音\s*约 [\d.万]+ 次/);
    if (has('conversion')) assert.match(await text('[data-card=conversion]'), /B站\s*数据还不够/, '掉粉的不算');
    if (has('growth')) {
      assert.match(await text('[data-card=growth]'), /\+29\/天/, '抖音每天 +30、B站 -1、视频号 0');
      assert.equal(await b.run(`(() => { const n = document.querySelector('[data-card=growth] .hline').getAttribute('d').split(/[ML]/).filter(Boolean).map(p => Number(p.split(',')[1])); return Math.max(...n) - Math.min(...n) < 2; })()`), true, '几个平台不同天读到：合计是平的，不成锯齿');
      // 只看一个平台：负的也画得出
      await b.run(`(() => { const s = document.querySelector('[data-card=growth] select'); s.value = 'bilibili'; s.dispatchEvent(new Event('change')); })()`);
      assert.match(await text('[data-card=growth]'), /-1\/天/);
      assert.equal(await b.run(`(() => { const s = document.querySelector('[data-card=growth] svg').getBoundingClientRect(), l = document.querySelector('[data-card=growth] .hline').getBoundingClientRect(); return l.top >= s.top && l.bottom <= s.bottom; })()`), true, '掉粉的线不画到图外面');
      await b.run(`(() => { const s = document.querySelector('[data-card=growth] select'); s.value = ''; s.dispatchEvent(new Event('change')); })()`);
    }
    await shot('all');

    // 数变了：卡片跟着换，那一块不重建
    await b.run(`document.getElementById('overview').mark = 1`);
    await save({ douyin: { fans: 9000, videos: [post('douyin', 1, 10)] } }, NOW + 1000);
    await b.run(`window.cupcatSummary()`);
    if (has('followers')) await until(() => b.run(`/^9,\\d{3}$/.test(document.querySelector('[data-card=followers] .card-num').textContent)`), '粉丝换成新的');
    assert.equal(await b.run(`document.getElementById('overview').mark`), 1);

    // 刷新还在；手机宽度、英文：不残留中文、不横向溢出
    for (const [w, h, lang] of [[390, 800, 'zh'], [390, 800, 'en'], [1280, 860, 'en']]) {
      await open(lang, w, h);
      await ready(drawn);
      assert.equal(await slots(), ORDER.join());
      assert.equal(await b.run(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#overview > .card-slot')].every(x => x.scrollWidth <= x.clientWidth + 1)`), true, `${w} ${lang} 不溢出`);
      if (lang === 'en') await until(() => b.run(`!/[\\u4e00-\\u9fff]/.test(document.getElementById('overview').innerText + document.querySelector('.cardtools').innerText)`), '英文没有残留中文').catch(async () => assert.fail(await b.run(`document.getElementById('overview').innerText`)));
      await shot(`${lang}-${w}`);
    }
    // 一个功能包坏了：只有它自己说显示不了，别的照常
    if (has('growth') && has('conversion')) {
      await b.run(`(() => { const real = window.fetch; window.fetch = (u, o) => String(u).includes('/packs/growth/') ? Promise.resolve(new Response('{"error":"x"}', { status: 500 })) : real(u, o); document.documentElement.lang = 'zh-CN'; })()`);
      await until(() => b.run(`!!document.querySelector('[data-card=growth] .card-msg') && document.querySelectorAll('.convrow').length === 3`), '只坏自己');
    }
    // 平台后台标签里没有「编辑卡片」
    await b.run(`document.querySelector('#acctabs [data-tab=douyin]').click()`);
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.cardtools')).display`), 'none');
    assert.deepEqual(b.errors ?? [], []);
  } finally { await b.close?.(); await site.done(); }
});
