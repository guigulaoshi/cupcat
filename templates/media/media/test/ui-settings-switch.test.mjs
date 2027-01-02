// 设置里的平台开关（设置页 /settings、顶栏齿轮里的「平台」）：连点几个都存上；存不上的说一声，开关回到服务里的样子
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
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

test('齿轮里的平台在窄框里（右栏）：名字单占一行，开关不盖住名字、不超出右边', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    await b.open(`${base}/lives?lang=zh`, 545, 846, `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`);
    await b.run(`void window.cupcatOpenSettings('platforms')`);
    await until(() => b.run(`document.querySelectorAll('.platrow:not(.plathead)').length > 0`), '平台行画出来');
    const bad = await b.run(`[...document.querySelectorAll('.platrow:not(.plathead)')].flatMap(r => { const n = r.querySelector('.platname').getBoundingClientRect(); return [...r.querySelectorAll('.setseg')].map(s => s.getBoundingClientRect()).filter(s => s.top < n.bottom - 1 || s.right > innerWidth + 0.5).map(s => r.textContent.slice(0, 8)); })`);
    assert.deepEqual(bad, []);
    assert.ok(await b.run(`document.querySelector('.setnav').getBoundingClientRect().bottom <= document.querySelector('.setbody').getBoundingClientRect().top + 1`), '分类排在内容上面');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('设置里换生图用的 Agent：点「切换」存上，页面照新的画、不报错', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const pick = `document.querySelector('.agent-image select[aria-label="生图用的产品"]')`;
  try {
    await b.open(`${base}/lives?lang=zh`, 1280, 900, `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`);
    await b.run(`void window.cupcatOpenSettings('agent')`);
    await until(() => b.run(`[...${pick}.options].some(o => o.value === 'antigravity')`), '生图那一行画出来');
    await b.run(`(() => { const s = ${pick}; s.value = 'antigravity'; s.dispatchEvent(new Event('change')); })()`);
    await until(() => b.run(`document.querySelector('.agentsave')?.disabled === false && ${pick}.value === 'antigravity'`), '可以切换');
    await b.run(`document.querySelector('.agentsave').click()`);
    await until(async () => (await (await fetch(`${base}/api/agents`)).json()).image === 'antigravity', '存上');
    await until(() => b.run(`document.querySelector('.agentsave')?.textContent === '切换' && ${pick}?.value === 'antigravity'`), '存完照新的画');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

// 读设置清单的请求先攒着，__let() 才放行；__bad 时回错
const HOLD_PREFS = `(() => { const real = window.fetch.bind(window), held = []; window.__let = () => { window.__open = true; held.splice(0).forEach(f => f()); };
  window.fetch = async (url, opts) => { if (new URL(url, location.href).pathname === '/api/prefs') { if (!window.__open) await new Promise(ok => held.push(ok)); if (window.__bad) return new Response('{"error":"x"}', { status: 500 }); } return real(url, opts); }; })()`;
test('设置左栏一次画齐：清单没到时先画通用三样、下面转圈，到了后面几栏一起出来，先画的不挪位置；读不到清单也照样列出别的', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const nav = () => b.run(`[...document.querySelectorAll('.setnav > *')].map(x => [x.tagName === 'HR' ? '—' : x.querySelector('.cb-loading') ? '圈' : x.textContent, Math.round(x.getBoundingClientRect().left), Math.round(x.getBoundingClientRect().top)])`), names = v => v.map(x => x[0]);
  const top = ['通用', '平台', 'Agent'], rest = ['规范', '数据库', '文件', '日志', '服务'];
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD_PREFS });
    for (const width of [1280, 545]) for (const bad of [false, true]) {
      await b.open(`${base}/lives?lang=zh`, width, 900, `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`);
      await b.run(`sessionStorage.clear(); window.__bad = ${bad}; document.getElementById('gear').click()`);
      const was = await nav(); assert.deepEqual(names(was), [...top, '圈'], `宽 ${width}`);
      await b.run('window.__let()'); await until(async () => names(await nav()).includes('服务'), '后面几栏出来');
      const now = await nav(); assert.deepEqual(names(now), [...top, '—', ...(bad ? [] : ['剪辑', '—']), ...rest], `宽 ${width}`);
      assert.deepEqual(now.slice(0, 3), was.slice(0, 3), `宽 ${width}：先画的没挪`);
    }
    assert.deepEqual(b.errors.filter(e => !/500/.test(JSON.stringify(e))), []);
  } finally { await b.close(); await site.done(); }
});

// 读 Agent 设置的请求先攒着，__let() 才放行
const HOLD_AGENTS = `(() => { const real = window.fetch.bind(window); let held = []; window.__hold = true; window.__let = () => { window.__hold = false; held.splice(0).forEach(f => f()); };
  window.fetch = async (url, opts) => { if (new URL(url, location.href).pathname === '/api/agents' && !opts?.method) { const got = await real(url, opts); if (window.__hold) await new Promise(ok => held.push(ok)); return got; } return real(url, opts); }; })()`;
test('设置里的 Agent：没读到之前转圈；再打开时旧数据晚到，不盖掉刚选的', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const pick = `document.querySelector('.agent-image select[aria-label="生图用的产品"]')`;
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD_AGENTS });
    await b.open(`${base}/lives?lang=zh`, 1280, 900, `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`);
    await b.run(`void window.cupcatOpenSettings('agent')`);
    assert.deepEqual(await b.run(`[!!document.querySelector('.setbody .cb-loading'), !!${pick}]`), [true, false], '没读到：转圈，不画空的下拉框');
    await b.run('window.__let()');
    await until(() => b.run(`[...${pick}.options].some(o => o.value === 'antigravity')`), '读到了就画出来');
    await b.run(`window.cupcatCloseSettings(); window.__hold = true; window.__opened = window.cupcatOpenSettings('agent').then(() => { window.__done = true; }); void 0`);
    await b.run(`(() => { const s = ${pick}; s.value = 'antigravity'; s.dispatchEvent(new Event('change')); })()`);
    await until(() => b.run(`document.querySelector('.agentsave')?.disabled === false && ${pick}.value === 'antigravity'`), '选上了');
    await b.run('window.__let()'); await until(() => b.run('window.__done === true'), '旧的那份到了');
    assert.deepEqual(await b.run(`[${pick}.value, document.querySelector('.agentsave').disabled]`), ['antigravity', false], '还是刚选的');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('设置页与齿轮弹窗：所有平台（含无 png 的微博/X/Reddit/itch.io/GitHub/HN）都有彩色图标，无灰块占位', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const checkIcons = (rowSel, nameSel) => `(() => {
    const rows = [...document.querySelectorAll('${rowSel}')];
    const missing = rows.filter(r => !r.querySelector('${nameSel} img, ${nameSel} svg.platbadge')).map(r => r.textContent.trim());
    const blanks = rows.filter(r => r.querySelector('${nameSel} i')).map(r => r.textContent.trim());
    const badges = rows.filter(r => r.querySelector('${nameSel} svg.platbadge')).map(r => { const rc = r.querySelector('${nameSel} svg.platbadge').getBoundingClientRect(); return rc.width >= 16 && rc.height >= 16; });
    return { total: rows.length, missing, blanks, badgeCount: badges.length, badgesOk: badges.every(Boolean) };
  })()`;
  try {
    await b.open(`${base}/settings?lang=en`, 1280, 900, `document.querySelectorAll('.plat').length >= 13`);
    const pageRes = await b.run(checkIcons('.plat', '.pname'));
    assert.equal(pageRes.missing.length, 0);
    assert.equal(pageRes.blanks.length, 0);
    assert.ok(pageRes.badgeCount >= 6 && pageRes.badgesOk, '后 6 个平台渲染了 SVG 彩色徽章');
    assert.deepEqual(b.errors, []);

    await b.open(`${base}/lives?lang=en`, 1280, 900, `!!document.getElementById('gear') && typeof window.cupcatOpenSettings === 'function'`);
    await b.run(`void window.cupcatOpenSettings('platforms')`);
    await until(() => b.run(`document.querySelectorAll('.platrow:not(.plathead)').length >= 13`), '齿轮平台画出来');
    const modalRes = await b.run(checkIcons('.platrow:not(.plathead)', '.platname'));
    assert.equal(modalRes.missing.length, 0);
    assert.equal(modalRes.blanks.length, 0);
    assert.ok(modalRes.badgeCount >= 6 && modalRes.badgesOk, '齿轮弹窗里也有 SVG 彩色徽章');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('设置页在手机上（自媒体、直播两份，中英文）：不横向溢出，开关和名字不叠、按钮不折行、够大好点', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    for (const scope of ['', 'scope=live&']) for (const lang of ['zh', 'en']) for (const width of [360, 412]) {
      const at = `${scope || '自媒体 '}${lang} ${width}`;
      await b.open(`${base}/settings?${scope}lang=${lang}`, width, 800, `document.querySelectorAll('.plat').length >= 3`);
      await until(() => b.run(`!document.querySelector('.cb-loading')`), '读完');
      if (process.env.SHOT_DIR) { const shot = await b.send('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(process.env.SHOT_DIR, `${scope ? 'live' : 'media'}-${lang}-${width}.png`), Buffer.from(shot.data || shot.result.data, 'base64')); }
      assert.ok(await b.run('document.documentElement.scrollWidth <= innerWidth'), `${at}：不横向溢出`);
      assert.deepEqual(await b.run(`[...document.querySelectorAll('.plat-top')].filter(r => { const n = r.querySelector('.pname').getBoundingClientRect(), s = r.querySelector('.seg')?.getBoundingClientRect(); return s && (s.right > innerWidth || (s.left < n.right - 1 && s.top < n.bottom - 1 && s.bottom > n.top + 1)); }).map(r => r.textContent)`), [], `${at}：开关不盖住名字`);
      assert.deepEqual(await b.run(`[...document.querySelectorAll('.seg button, .btn')].filter(x => { const r = x.getBoundingClientRect(); return r.height < 40 || r.height > 46; }).map(x => x.textContent)`), [], `${at}：按钮够大、不折行`);
    }
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

// 套在一个外壳页里打开，记下页面发给外壳的消息
async function framed(b, base, at, ready) {
  await b.open(`${base}/icon.svg`, 1000, 800, 'true');
  await b.open(`${base}/settings?lang=zh`, 1000, 800, `!!document.querySelector('.plat')`);
  await b.run(`window.__said = []; addEventListener('message', e => { if (e.data?.catbox) __said.push(e.data); }); const f = document.createElement('iframe'); f.id = 'in'; f.style.cssText = 'width:900px;height:700px'; f.src = ${JSON.stringify(`${base}${at}`)}; document.body.replaceChildren(f); void 0`);
  await until(() => b.run(`(() => { try { const d = document.getElementById('in').contentDocument; return !!(${ready}); } catch { return false; } })()`), at);
}
const LOGGED_OUT = JSON.stringify({ list: ['douyin', 'bilibili', 'youtube-studio'].map(id => ({ id, connected: false })) });
test('没登录的平台有「去登录」，数据页一个都没登录时说先登录；点了都叫外壳打开「设置 › 连接」；合集页的按钮叫外壳在它下面建一集', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const real = window.fetch.bind(window), json = t => new Response(t, { headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (u, o) => { const p = new URL(u, location.href).pathname; return p === '/api/connections' ? json(${JSON.stringify(LOGGED_OUT)}) : p === '/edit/series/data' ? json(JSON.stringify({ name: '示例合集', counts: { total: 0 }, episodes: [] })) : real(u, o); }; })()` });
    const inside = `document.getElementById('in').contentDocument`;
    await framed(b, base, '/settings?lang=zh', `d.querySelectorAll('button.conn-go').length === 3`);
    await b.run(`${inside}.querySelector('button.conn-go').click()`);
    await until(() => b.run(`__said.some(x => x.catbox === 'open-settings' && x.tab === 'conn')`), '设置页叫外壳');
    await framed(b, base, '/accounts?lang=zh', `d.querySelector('.signin-hint button')`);
    await b.run(`${inside}.querySelector('.signin-hint button').click()`);
    await until(() => b.run(`__said.some(x => x.catbox === 'open-settings')`), '数据页叫外壳');
    await framed(b, base, '/series?id=p%3Ax&lang=en', `d.querySelector('.ser-new')?.textContent === 'Add the first episode'`);
    await b.run(`${inside}.querySelector('.ser-new').click()`);
    await until(() => b.run(`__said.some(x => x.catbox === 'new-chat' && x.template === 'vibecut' && x.child === true)`), '合集页叫外壳');
  } finally { await b.close(); await site.done(); }
});
