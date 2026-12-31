// 等数据要有加载动画：页面要读的接口还没回来时，要填数据的地方转蜂蜜色的圈（/loading.css 的 .cb-loading），数据来了圈没了；
// 头一次就读失败写「没连上」（.cb-fail），不画成「没有」「—」或空列表。真的在浏览器里开，接口在页面里拦住：先扣着不放，再放行或让它失败。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, sleep, serve, browser } from './browser.mjs';
import { until as waitFor } from './until.mjs';

// 页面只剩在等扣着的 n 条：再过两帧让拿到别的数据后的重画也画完，这时看到的就是「等数据」的样子
const waiting = async (b, n) => { await waitFor(() => b.run(`__settled(${n})`), `页面只剩在等扣着的 ${n} 条`); await b.run(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`); };

// 拦住地址合 pattern 的接口：hold 扣着（__release() 放行），fail 直接失败。
// __settled(n)：扣着的已经有 n 条、别的接口都回完了——页面这时只剩在等扣着的数据
const gate = (pattern, mode, before = '') => `(() => {
  ${before}
  const real = window.fetch.bind(window), re = new RegExp(${JSON.stringify(pattern)}), held = [];
  let busy = 0;
  window.__release = () => { window.__open = true; held.splice(0).forEach(go => go()); };
  window.__settled = n => held.length >= n && !busy;
  window.fetch = (u, o) => {
    const path = new URL(typeof u === 'string' ? u : u.url, location.href).pathname;
    if (!re.test(path) || window.__open) { busy++; const done = () => { busy--; }; const p = real(u, o); p.then(r => r.clone().arrayBuffer()).then(done, done); return p; }
    if (${JSON.stringify(mode)} === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
    return new Promise((ok, no) => held.push(() => real(u, o).then(ok, no)));
  };
})()`;

// 数据页停在哪个标签（列表 / 日历）记在本机
const LIST = `localStorage.setItem('cupcat-accounts-tab', 'list');`, CAL = `localStorage.setItem('cupcat-accounts-tab', 'calendar');`;
const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试';

test('等数据转圈、读失败写「没连上」：数据、直播记录、设置、剪辑清单、资料、文件、手机剪辑、直播台信息流', { skip }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  let script = null;
  // 开一页：先装好拦截，等 ready 成立
  const visit = async (path, pattern, mode, ready, w = 1280, h = 860, before = '') => {
    if (script) await b.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
    script = (await b.send('Page.addScriptToEvaluateOnNewDocument', { source: gate(pattern, mode, before) })).result.identifier;
    await b.open(`${base}${path}`, w, h, ready).catch(e => { throw new Error(`${path}（${mode}）：${e.message}`); });
  };
  const until = (expr, what) => waitFor(() => b.run(expr), what);
  try {
    // 数据页：汇总那块先转圈，读到了换成三张卡；读失败写没连上，不画「—」
    await visit('/accounts', '^/api/(accounts/stats|lives)$', 'hold', `!!document.querySelector('#sumright .cb-loading')`, 1280, 860, LIST);
    await waiting(b, 1);
    assert.ok(await b.run(`!!document.querySelector('#sumright .cb-loading') && !document.querySelector('#sumright .card-num')`), '数据还没回来：转圈，不先画「—」');
    await b.run('__release()');
    await until(`!document.querySelector('#sumright .cb-loading') && !!document.querySelector('#sumright .card-num')`, '数据来了圈要没');
    await visit('/accounts', '^/api/(accounts/stats|lives)$', 'fail', `!!document.querySelector('#sumright .cb-fail')`, 1280, 860, LIST);
    assert.ok(await b.run(`!document.querySelector('#sumright .card-num, #sumright .cb-loading')`), '读失败：没连上，不画「—」和空列表');

    // 日历：先转圈，读到了再画格子，不先画空日历
    await visit('/accounts', '^/api/calendar$', 'hold', `!!document.querySelector('.calbox .calgrid .cb-loading')`, 1280, 860, CAL);
    await waiting(b, 1);
    assert.ok(await b.run(`!document.querySelector('.calbox .calgrid .calmonth, .calbox .calgrid table, .calbox .calgrid .days')`) && await b.run(`!!document.querySelector('.calbox .calgrid .cb-loading')`), '日历没读到：只转圈');
    await b.run('__release()');
    await until(`!document.querySelector('.calbox .cb-loading') && document.querySelector('.calbox .calgrid').children.length > 0`, '日历读到了换成格子');
    await visit('/accounts', '^/api/calendar$', 'fail', `!!document.querySelector('.calbox .calgrid .cb-fail')`, 1280, 860, CAL);

    // 直播记录：三栏都转圈；读失败不说「还没有直播记录」
    await visit('/lives', '^/api/lives', 'hold', `document.querySelectorAll('#livelist .cb-loading, #livedetail .cb-loading, #livefeed .cb-loading').length === 3`);
    await b.run('__release()');
    await until(`!document.querySelector('#livelist .cb-loading') && !!document.querySelector('#livelist .lnone')`, '直播记录读到了（空的）：圈没了，写还没有');
    await visit('/lives', '^/api/lives', 'fail', `!!document.querySelector('#livelist .cb-fail')`);
    assert.ok(await b.run(`!document.querySelector('#livelist .lnone')`), '读失败不说「还没有直播记录」');

    // 设置页：值的位置转小圈，不写「…」
    await visit('/settings', '^/api/(backup|platforms|connections)$', 'hold', `document.querySelectorAll('#root .cb-loading.inline').length >= 2`);
    assert.ok(await b.run(`![...document.querySelectorAll('#root .val')].some(v => v.textContent.trim() === '…')`));
    await b.run('__release()');
    await until(`!document.querySelector('#root .cb-loading')`, '设置读到了圈要没');

    // 剪辑页清单：先转圈；poll 先回来后空清单放行也要收起转圈；读失败写没连上
    await visit('/edit', '^/api/edit/sessions$', 'hold', `!!document.querySelector('#editlist .cb-loading')`);
    await waiting(b, 1);
    assert.ok(await b.run(`!document.querySelector('#editlist .edsec')`), '清单没回来不先画分组');
    await b.run('__release()');
    await until(`!document.querySelector('#editlist .cb-loading')`, '空项目清单读到了（poll 先回）圈也要没');
    await visit('/edit', '^/api/edit/sessions$', 'fail', `!!document.querySelector('#editlist .cb-fail')`);

    // 资料：先转圈；读失败不说「还没有收集资料」
    await visit('/materials?id=p%3Ax', '^/edit/materials/data$', 'hold', `!!document.querySelector('#list .cb-loading')`);
    await visit('/materials?id=p%3Ax', '^/edit/materials/data$', 'fail', `!!document.querySelector('#list .cb-fail')`);
    assert.ok(await b.run(`!document.querySelector('.mat-empty')`), '读失败不说还没有收集资料');
    // 没有这条视频（接口回 404）是空的，不是没连上
    await visit('/materials?id=p%3Ax', '^$', 'hold', `!document.querySelector('#list .cb-loading')`);
    assert.ok(await b.run(`!!document.querySelector('.mat-empty') && !document.querySelector('#list .cb-fail')`), '没有这条视频显示空态');

    // 文件：目录树和小图都先转圈；读失败写没连上
    await visit('/files?id=p%3Ax', '^/edit/files/list$', 'hold', `!!document.querySelector('#tree .cb-loading') && !!document.querySelector('#grid .cb-loading')`);
    await visit('/files?id=p%3Ax', '^/edit/files/list$', 'fail', `!!document.querySelector('#tree .cb-fail') && !!document.querySelector('#grid .cb-fail')`);
    // 项目目录不存在（接口回 404）是空的，不是没连上
    await visit('/files?id=p%3Ax', '^$', 'hold', `!document.querySelector('#tree .cb-loading, #grid .cb-loading')`);
    assert.ok(await b.run(`!document.querySelector('#tree .cb-fail, #grid .cb-fail')`), '目录不存在不说没连上');

    // 手机剪辑：清单先转圈；读失败写没连上
    await visit('/m/edit', '^/api/edit/sessions$', 'hold', `!!document.querySelector('#list .cb-loading')`, 390, 800);
    await visit('/m/edit', '^/api/edit/sessions$', 'fail', `!!document.querySelector('#list .cb-fail')`, 390, 800);

    // 直播台信息流：头一次读到之前转圈
    await visit('/studio', '^/api/feed$', 'hold', `!!document.querySelector('#stream-list .cb-loading')`);
    await b.run('__release()');
    await until(`!document.querySelector('#stream-list .cb-loading')`, '信息流读到了圈要没');

    // 转圈用的样式和图都取得到
    for (const p of ['/loading.css', '/loading.svg']) assert.equal((await fetch(`${base}${p}`)).status, 200, p);
    assert.deepEqual(b.errors, [], '页面脚本不该抛错');
  } finally { await b.close(); await site.done(); }
});

// 同一个接口先后问两次：头一次扣着（答 was），后一次马上答 now；__late() 再放头一次
const lateGate = (pattern, was, now, before = '') => `(() => {
  ${before}
  const real = window.fetch.bind(window), re = new RegExp(${JSON.stringify(pattern)}), say = x => new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } });
  let n = 0, go; window.__asked = () => n; window.__late = () => go(say(${JSON.stringify(was)}));
  window.fetch = (u, o) => (re.test(new URL(typeof u === 'string' ? u : u.url, location.href).pathname) && !o?.method ? (++n === 1 ? new Promise(ok => { go = ok; }) : Promise.resolve(say(${JSON.stringify(now)}))) : real(u, o));
})()`;
test('先问的晚回来，不盖掉后问的：顶栏警告、数据、日历、直播记录、剪辑清单、资料、人设、手机剪辑、设置', { skip }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, ''), at = Date.now(), focus = `dispatchEvent(new Event('focus'))`, has = t => `document.body.innerText.includes('${t}')`;
  const video = t => ({ id: 'v1', title: t, at, plays: 5, likes: 1 }), one = (t, id = 'p:新的') => ({ sessions: [{ id, title: t, at, local: true }], next: null });
  const pages = [
    ['顶栏警告', '/lives', '^/api/problems$', { problems: [] }, { problems: [{ id: 'x', platform: 'douyin', name: '抖音', kind: 'login', title: '新的', what: '一', fix: '二', action: 'open' }] }, 'void cupcatProblems()', `!document.getElementById('warn').hidden`],
    ['数据', '/accounts', '^/api/accounts/stats$', { latest: {} }, { latest: { douyin: { at, videos: [video('新的一条')] } } }, 'void cupcatSummary()', has('新的一条'), LIST],
    ['日历', '/accounts', '^/api/calendar$', { videos: [], lives: [] }, { videos: [{ at, title: '新的一条', platforms: [{ p: 'douyin', at }] }], lives: [] }, `document.querySelector('[role=tab][data-tab=list]').click(); document.querySelector('[role=tab][data-tab=calendar]').click()`, `!!document.querySelector('.ev.video')`, CAL],
    ['直播记录', '/lives', '^/api/lives$', { lives: [] }, { lives: [{ id: 'l1', start: at, minutes: 5, comments: 1, gifts: 0 }] }, 'void loadList()', `!!document.querySelector('.liveitem')`],
    ['剪辑清单', '/edit', '^/api/edit/sessions$', { sessions: [], next: null }, one('新的一条'), 'void refresh()', has('新的一条')],
    ['资料', '/materials?id=p%3Ax', '^/edit/materials/data$', { id: 'p:x', links: [], docs: [], images: [] }, { id: 'p:x', links: [], docs: [{ path: '新的.md', name: '新的.md', kind: 'doc', size: 1, at }], images: [] }, focus, `!!document.querySelector('.mat-docrow')`],
    ['人设', '/persona', '^/api/persona$', { text: '# 旧的', at: 1 }, { text: '# 新的', at }, focus, has('新的')],
    ['手机剪辑', '/m/edit', '^/api/edit/sessions$', { sessions: [], next: null }, one('新的一条'), 'void refresh()', has('新的一条')],
  ];
  let script = null;
  try {
    for (const [name, path, pattern, was, now, again, shown, before = ''] of pages) {
      if (script) await b.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
      script = (await b.send('Page.addScriptToEvaluateOnNewDocument', { source: lateGate(pattern, was, now, before) })).result.identifier;
      await b.open(`${base}${path}`, 1280, 860, `document.readyState === 'complete' && window.__asked?.() >= 1`).catch(e => { throw new Error(`${name}：${e.message}`); });
      await b.run(`(() => { ${again}; })()`); await waitFor(() => b.run(shown), `${name}：后问的画出来`);
      await b.run(`__late(); new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 0))`);
      assert.equal(await b.run(shown), true, `${name}：先问的晚到，盖掉了新的`);
    }
    // 设置页：接着存过的，存之前问的晚到了也不算
    await b.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
    script = (await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const real = window.fetch.bind(window); let hold = false, go; window.__hold = () => { hold = true; }; window.__late = () => go(); window.fetch = async (u, o) => { const r = await real(u, o); if (hold && !o?.method && String(u).endsWith('/api/platforms')) { hold = false; await new Promise(ok => { go = ok; }); } return r; }; })()` })).result.identifier;
    const btn = t => `[...[...document.querySelectorAll('.plat')].find(r => r.textContent.includes('YouTube')).querySelectorAll('.ppub button')].find(x => x.textContent === '${t}')`;
    await b.open(`${base}/settings?lang=zh`, 1280, 900, `document.querySelectorAll('.plat').length >= 13`); const to = await b.run(`${btn('开')}.getAttribute('aria-pressed') === 'true'`) ? '关' : '开';
    await b.run(`__hold(); ${focus}; ${btn(to)}.click()`); await waitFor(async () => (await (await fetch(`${base}/api/platforms`)).json()).publish.includes('youtube') === (to === '开'), '存上'); await waitFor(() => b.run(`(() => { try { __late(); return true; } catch { return false; } })()`), '先问的扣住了');
    await b.run(`new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 0))`); assert.equal(await b.run(`${btn(to)}.getAttribute('aria-pressed')`), 'true', '设置：存过的不退回去');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});
