// 直播台页面（studio.html）：真的在浏览器里打开，拖、点、改字。帮手在 browser.mjs。
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { web, CHROME, sleep, settle, serve, browser, box, CLIP_SCAN } from './browser.mjs';
import { until as waitFor } from './until.mjs';

// 等页面安静下来：放着的过渡、动画（不算一直转的那种）都放完，再过两帧让跟着重画的也画完
const STILL = `!document.getAnimations().some(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)`;
const FRAMES2 = `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`;
const still = async (page, what) => { await waitFor(() => page.run(STILL), `${what}：动画放完`); await page.run(FRAMES2); };
// 页面里的定时先记下来不跑，测试说放才放（防抖之类：不真等）
const HOLD_TIMERS = `window.held = []; window.realSetTimeout = setTimeout; window.realClearTimeout = clearTimeout; setTimeout = (f, ms) => held.push({ f, ms, on: true }); clearTimeout = id => { if (held[id - 1]) held[id - 1].on = false; };`;
const FREE_TIMERS = `setTimeout = realSetTimeout; clearTimeout = realClearTimeout;`;

test('直播台页面在真浏览器里：整页一屏不滚动、预览是 9:16；三栏的分隔线真的拖得动、记得住、双击复位、右栏留得住；预览上的改字和改图小框开在预览里面', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    for (const [width, height] of [[1512, 950], [1280, 720]]) {
      await b.open(site.url, width, height);
      const page = await b.run(`({ scroll: document.documentElement.scrollHeight, inner: innerHeight, bodyScroll: document.body.scrollHeight })`);
      assert.ok(page.scroll <= page.inner && page.bodyScroll <= page.inner, `${width}×${height} 时整页不该能滚动：${JSON.stringify(page)}`);
      const screen = await b.run(box('.screen')), last = await b.run(box('.lookbar')), stage = await b.run(`({ scroll: document.querySelector('.stage').scrollHeight, client: document.querySelector('.stage').clientHeight })`);
      assert.ok(stage.scroll <= stage.client + 1, `${width}×${height} 时左栏里的东西应该都放得下：${JSON.stringify(stage)}`);
      assert.ok(Math.abs(screen.h / screen.w - 16 / 9) < .02, `预览应该是 9:16：${JSON.stringify(screen)}`);
      assert.ok(last.bottom <= page.inner, `${width}×${height} 时左栏最下面那一项应该在这一屏里`);
    }
    // 右栏那么窄：预览在最上面、看得见，下面的操作和信息流滚得到
    await b.open(site.url, 544, 846);
    const narrow = await b.run(`(() => { const h = s => document.querySelector(s).getBoundingClientRect(); const m = document.querySelector('main'); return { stage: h('.stage').height, screen: h('.screen').height, top: h('.screen').top, ops: h('.ops').top, feed: h('.feed').top, scroll: m.scrollHeight - m.clientHeight, flow: getComputedStyle(m).overflowY }; })()`);
    assert.ok(narrow.screen > 200 && narrow.stage >= narrow.screen && narrow.top < narrow.ops && narrow.ops < narrow.feed && narrow.scroll > 0 && narrow.flow === 'auto', `窄屏时预览该在最上面、整页能滚：${JSON.stringify(narrow)}`);
    await b.open(`${site.url}?all=1`);   // 全列：推流那几行的样子拿 YouTube 那一行测（平时不列，见下面直播间标签那条）
    // 样式表里写的每一条规则浏览器都认（2026-11-23 替换注释时留下半行残句，把紧跟着的名字那条规则整条吞了，别的检查都没发现）
    const lost = await b.run(`(async () => {
      const source = await (await fetch('/studio.css')).text(), norm = t => t.replace(/["'\\s]/g, '');
      const wanted = [...source.replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').matchAll(/^\\s*([.#:a-zA-Z*][^{};]*?)\\s*\\{/gm)].map(m => m[1]).filter(t => !/^(from|to)$/.test(t));
      const seen = new Set(), walk = list => { for (const r of list) { if (r.selectorText) seen.add(norm(r.selectorText)); if (r.cssRules) walk(r.cssRules); } };
      walk(document.querySelector('link[href="/studio.css"]').sheet.cssRules);
      return wanted.filter(t => !seen.has(norm(t)));
    })()`);
    assert.deepEqual(lost, [], '这些规则浏览器没认出来（多半是前面有残缺的注释或括号）');
    // 预览上方那一行写着 Agent 在干什么，并且就在预览的上面
    const agent = await b.run(box('#agent')), frame = await b.run(box('.screen'));
    assert.ok(agent.h > 10 && agent.bottom <= frame.y + 1, `状态那一行应该在上面：${JSON.stringify([agent, frame])}`);
    assert.match(await b.run(`document.getElementById('agent').textContent`), /^$|歇着|待命/);   // 没在直播时什么都不写
    assert.deepEqual(await b.run(`[agentDoing({ cupcat: { status: 'listening', running: true }, voice: { pending: true } }), agentDoing({ cupcat: { status: 'listening', running: true }, voice: { active: true, speaking: true } }), agentDoing({ cupcat: { status: 'listening', running: true }, voice: { active: true } }).text]`),
      [{ busy: true, text: '正在把你说的话转成文字' }, { busy: false, text: '在听你说话' }, '待命']);
    // 界面上不放说明怎么用的话
    const words = await b.run(`document.body.innerText + ' ' + [...document.querySelectorAll('[placeholder]')].map(n => n.placeholder).join(' ')`);
    for (const phrase of ['点这里', '以后才', '以后这里', '回车上屏', 'Esc 取消', '写空就不显示', '不写就照', '转成文字以后', '打开以后']) assert.ok(!words.includes(phrase), `界面上不该有说明性的话：${phrase}`);
    // 你说的话：最新的在最上面
    await b.hold();
    await b.run(`drawSaid({ turns: [{ id: 't1', role: 'host', text: '第一段', at: 1 }, { id: 'h', role: 'cupcat', text: '旧版自动接话', at: 2 }, { id: 't2', role: 'host', text: '第二段', at: 3 }] })`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#said li p')].map(n => n.textContent)`), ['第二段', '第一段'], '转写最新的在最上面');
    await b.release();
    // 没有通栏的顶条：中间栏和右栏从窗口顶上开始；名字在左栏最上面，指示灯在左栏最下面
    const tops = await b.run(`['.stage', '.ops', '.feed'].map(sel => Math.round(document.querySelector(sel).getBoundingClientRect().top))`);
    const bar = await b.run(box('.bar'));
    assert.ok(tops.every(t => t === tops[0]) && bar.bottom <= tops[0] + 1 && bar.y <= 4, `顶上是一条通栏，三栏一样高、都从它下面开始：${JSON.stringify([bar, tops])}`);
    assert.ok(agent.y >= bar.y && agent.bottom <= bar.bottom + 1 && agent.w > 300, `Agent 状态在顶上那一条里，占着名字右边的空白：${JSON.stringify(agent)}`);
    const brand = await b.run(box('.brand')), obsline = await b.run(box('.obsline')), left = await b.run(box('.stage'));
    const looks = await b.run(box('.lookbar'));
    assert.ok(brand.bottom <= bar.bottom + 1 && brand.right <= agent.x && obsline.y > frame.bottom && obsline.right <= left.right + 1 && obsline.bottom <= looks.y + 1, '名字在顶上那一条的左边、OBS 那一行在特效上面');
    // 每个平台在左栏只出现一次（一个标志、一行），状态和推流码合在这一行里
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.push .head > :first-child')].map(i => i.alt || i.textContent).sort()`), ['B站', '小红书', '抖音', '视频号', 'YouTube', 'TikTok'].sort(), '左栏里每个平台只有一个标志');
    const row = platform => b.run(`(() => { const li = document.querySelector('.push img[alt="${platform}"]').closest('li'), k = li.querySelector('.keybtn'); return { status: li.querySelector('.status').textContent, buttons: [...li.querySelectorAll('.head > button:not(.keybtn):not(.helpbtn)')].filter(x => !x.hidden).map(x => x.textContent), key: k ? [k.classList.contains('has-key') ? '有码' : '没码', k.disabled] : null }; })()`);
    await b.hold();   // 下面这一大段都是塞进去的假状态：服务每两秒推一次真的，先拦住，不然冲掉
    await b.run(`outputs = { bilibili: { saved: false, state: 'off' }, xiaohongshu: { saved: true, state: 'off' }, youtube: { saved: true, state: 'live', since: Date.now() - 65000 } }; joined = { youtube: { connected: true, online: 1234, title: '间' }, douyin: { connected: true, online: 88 } }; paintPush()`);
    assert.deepEqual(await row('B站'), { status: '未设置', buttons: ['开始'], key: ['没码', false] }, '没贴码：写「未设置」，钥匙空心、灰，「开始」照样在');
    assert.deepEqual(await b.run(`[...document.querySelector('.push img[alt="B站"]').closest('li').querySelectorAll('.head > button')].map(x => x.className.split(' ')[0])`), ['keybtn', 'go', 'helpbtn'], '一行从右往左：「?」、「开始」、推流码钥匙');
    await b.run(`window.sentPush0 = []; window.realFetch0 = fetch; fetch = (u, o) => { const body = o?.body && JSON.parse(o.body); if (body?.action === 'push') { sentPush0.push(body.op); return Promise.resolve(new Response(JSON.stringify(body.op === 'reveal' ? { server: '', key: '' } : { ok: true }))); } return realFetch0(u, o); }; document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.go').click()`);
    await waitFor(() => b.run(`!document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.keypop').hidden`), '点「开始」弹出填推流码的小窗');
    assert.deepEqual(await b.run(`[document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.keypop').hidden, sentPush0]`), [false, ['reveal']], '没码时点「开始」先弹出填推流码的小窗，不去推');
    await b.run(`document.body.click(); fetch = realFetch0`);
    assert.deepEqual(await row('小红书'), { status: '未开播', buttons: ['开始'], key: ['有码', false] }, '有码：钥匙是实心绿的');
    // 点钥匙：弹出小窗（浮着，不撑开这一行），填着现在的地址和推流码；改了停一下自己存；两格删空是清掉；再点一下、点别处、按 Esc 关上
    await b.run(`window.sentPush = []; const realFetch = fetch; fetch = (u, o) => { const body = o?.body && JSON.parse(o.body); if (body?.action === 'push') { sentPush.push(body); return Promise.resolve(new Response(JSON.stringify(body.op === 'reveal' ? { server: 'rtmp://live.example.com/app', key: 'abc123' } : { ok: true }))); } return realFetch(u, o); }`);
    const xhs = `document.querySelector('.push img[alt="小红书"]').closest('li')`;
    const liH = await b.run(`${xhs}.getBoundingClientRect().height`);
    await b.run(`outputs = { bilibili: { saved: false, state: 'off' }, xiaohongshu: { saved: true, state: 'off' }, youtube: { saved: true, state: 'live', since: Date.now() - 65000 } }; joined = { youtube: { connected: true, online: 1234, title: '间' }, douyin: { connected: true, online: 88 } }; paintPush(); ${xhs}.querySelector('.keybtn').click()`);
    await waitFor(() => b.run(`!${xhs}.querySelector('.keypop').hidden`), '点钥匙弹出小窗');
    const pop = await b.run(`(() => { const li = ${xhs}, f = li.querySelector('.keypop'), [sv, ky] = f.querySelectorAll('input'), r = f.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { hidden: f.hidden, server: sv.value, key: ky.value, onTop: f.contains(hit), liH: li.getBoundingClientRect().height, menus: document.querySelectorAll('.keymenu').length }; })()`);
    assert.deepEqual({ ...pop, liH: Math.round(pop.liH) === Math.round(liH) }, { hidden: false, server: 'rtmp://live.example.com/app', key: 'abc123', onTop: true, liH: true, menus: 0 }, '弹出小窗、显示现在的地址和推流码，这一行不被撑开，没有菜单');
    const gap = await b.run(`(() => { const r = ${xhs}.querySelector('.keypop').getBoundingClientRect(), c = ${xhs}.closest('.ops').getBoundingClientRect(); return [Math.round(r.left - c.left), Math.round(c.right - r.right)]; })()`);
    assert.ok(gap[0] >= 6 && gap[1] >= 6, `小窗左右离中栏的边都留着空，框线和阴影不被切掉：${gap}`);
    // 改了停一下（studio.js 800 毫秒防抖）才存：打字时排的定时先扣着，确认还没存，再放
    await b.run(`${HOLD_TIMERS} (() => { const ky = ${xhs}.querySelectorAll('.keypop input')[1]; ky.value = 'xyz789'; ky.dispatchEvent(new Event('input')); })(); ${FREE_TIMERS}`);
    assert.deepEqual([await b.run(`held.filter(t => t.on).map(t => t.ms)`), await b.run(`sentPush.filter(x => x.op === 'save').length`)], [[800], 0], '打完字排了 800 毫秒后存，还没存');
    await b.run(`held.filter(t => t.on).forEach(t => t.f())`);
    await waitFor(() => b.run(`${xhs}.querySelector('.keynote').textContent === '已保存'`), '停下来以后存上');
    assert.deepEqual(await b.run(`sentPush.filter(x => x.op === 'save').map(x => [x.server, x.key])`), [['rtmp://live.example.com/app', 'xyz789']], '改了停一下就自己存');
    assert.equal(await b.run(`${xhs}.querySelector('.keynote').textContent`), '已保存');
    await b.run(`outputs = { bilibili: { saved: false, state: 'off' }, xiaohongshu: { saved: true, state: 'off' }, youtube: { saved: true, state: 'live', since: Date.now() - 65000 } }; joined = { youtube: { connected: true, online: 1234, title: '间' }, douyin: { connected: true, online: 88 } }; paintPush(); ${xhs}.querySelector('.keybtn').click()`);
    assert.deepEqual(await b.run(`[${xhs}.querySelector('.keypop').hidden, ${xhs}.querySelectorAll('.keypop input')[1].value]`), [true, ''], '再点一下关上（关上以后格子里不留推流码）');
    await b.run(`outputs = { bilibili: { saved: false, state: 'off' }, xiaohongshu: { saved: true, state: 'off' }, youtube: { saved: true, state: 'live', since: Date.now() - 65000 } }; joined = { youtube: { connected: true, online: 1234, title: '间' }, douyin: { connected: true, online: 88 } }; paintPush(); ${xhs}.querySelector('.keybtn').click()`);
    await waitFor(() => b.run(`!${xhs}.querySelector('.keypop').hidden`), '点钥匙弹出小窗');
    await b.run(`${HOLD_TIMERS} (() => { for (const box of ${xhs}.querySelectorAll('.keypop input')) { box.value = ''; box.dispatchEvent(new Event('input')); } })(); ${FREE_TIMERS}`);
    assert.deepEqual(await b.run(`held.filter(t => t.on).map(t => t.ms)`), [800], '两格都删了：前一格排的取消，只留最后一次');
    await b.run(`held.filter(t => t.on).forEach(t => t.f())`);
    await waitFor(() => b.run(`sentPush.some(x => x.op === 'clear')`), '停下来以后清掉');
    assert.ok(await b.run(`sentPush.some(x => x.op === 'clear')`), '两格都删空就是清掉');
    await b.run(`document.body.click()`);
    assert.equal(await b.run(`${xhs}.querySelector('.keypop').hidden`), true, '点别处关上');
    assert.equal(await b.run(`sentPush.filter(x => x.op === 'clear').length`), 1, '关上时没有多存、多清');
    await b.run(`fetch = realFetch; outputs = { bilibili: { saved: false, state: 'off' }, xiaohongshu: { saved: true, state: 'off' }, youtube: { saved: true, state: 'live', since: Date.now() - 65000 } }; joined = { youtube: { connected: true, online: 1234, title: '间' }, douyin: { connected: true, online: 88 } }; paintPush(); `).catch(() => {});
    // 每个平台一个「?」，点开是怎么开播
    assert.equal(await b.run(`document.querySelectorAll('.push .helpbtn').length`), 6, '六个平台每个都有「?」');
    assert.equal(await b.run(`[...document.querySelectorAll('.push .helppop')].every(p => p.hidden)`), true, '平时不显示');
    await b.run(`document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.helpbtn').click()`);
    const bpop = await b.run(`(() => { const p = document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.helppop'), r = p.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); const col = p.closest('li').getBoundingClientRect(); return { hidden: p.hidden, text: p.textContent, onTop: p.contains(hit), w: r.width, inView: r.right <= innerWidth && r.x >= 0 && r.x >= col.x - 1 && r.right <= col.right + 1 }; })()`);
    assert.ok(!bpop.hidden && bpop.onTop && bpop.inView && bpop.w > 200, `点「?」弹出来、在最上面、整个在窗口里：${JSON.stringify({ ...bpop, text: '' })}`);
    assert.match(bpop.text, /B站怎么开播.*开始直播.*关闭直播/s);
    // 最下面那一行点开，这一栏滚到露出整个泡泡
    const low = await b.run(`(() => { const li = [...document.querySelectorAll('.push li')].filter(x => x.querySelector('.helpbtn') && x.offsetHeight).at(-1); li.querySelector('.helpbtn').click(); const p = li.querySelector('.helppop'), col = p.closest('main'); return Math.round(p.getBoundingClientRect().bottom - col.getBoundingClientRect().bottom); })()`);
    assert.ok(low <= 0, `最下面的泡泡整个在看得见的范围里：超出 ${low}`);
    await b.run(`document.body.click()`);
    await b.run(`document.querySelector('.push img[alt="小红书"]').closest('li').querySelector('.helpbtn').click()`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.push .helppop')].filter(p => !p.hidden).map(p => p.querySelector('b').textContent)`), ['小红书怎么开播'], '一次只开一个');
    assert.match(await b.run(`document.querySelector('.push img[alt="小红书"]').closest('li').querySelector('.helppop').textContent`), /zhibo\/obs.*验证码/s);
    await b.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    assert.equal(await b.run(`[...document.querySelectorAll('.push .helppop')].every(p => p.hidden)`), true, 'Esc 收起');
    await b.run(`document.querySelector('.push img[alt="抖音"]').closest('li').querySelector('.helpbtn').click(); document.body.click()`);
    assert.equal(await b.run(`[...document.querySelectorAll('.push .helppop')].every(p => p.hidden)`), true, '点别处收起');
    // 视频号、抖音默认走虚拟摄像头：这一行没有推流码钥匙，「开始」只在应用里有（让应用重新打开直播间）
    const camRow = name => b.run(`(() => { const li = document.querySelector('.push img[alt="${name}"]').closest('li'); return [!!li.querySelector('.keybtn:not([hidden])'), !!li.querySelector('.go:not([hidden])'), li.className]; })()`);
    assert.deepEqual(await camRow('视频号'), await camRow('抖音'), '视频号和抖音一样走虚拟摄像头');
    assert.equal((await camRow('抖音'))[0], false, '走虚拟摄像头的没有推流码钥匙');
    assert.equal(await b.run(`!!document.querySelector('#grabkeys, .fetchkey')`), false, '推流码只能手贴，没有自动拿的按钮');
    const yt = await row('YouTube');
    assert.match(yt.status, /^在推 01:0\d｜1,234 人在看$/); assert.deepEqual([yt.buttons, yt.key], [['停止'], ['有码', false]], '在推：推流和在线人数合在一句里；推着的时候钥匙也点得开（看得到）');
    assert.deepEqual(await b.run(`[...document.querySelector('.push img[alt="YouTube"]').closest('li').querySelectorAll('.keypop input')].map(i => i.readOnly)`), [true, true], '推着的时候小窗里的两格改不了');
    assert.equal((await row('抖音')).status, '88 人在看');
    // 直播间页面接上了但那边没在播：写「未开播」，不写「弹幕已接上」
    await b.run(`window.keptJ = joined; window.keptO = outputs; joined = { bilibili: { connected: true, online: null, kind: '' }, douyin: { connected: true, online: 88, kind: 'off', notice: '直播已结束' }, youtube: { connected: true, online: 42, kind: '' }, weixin: { connected: true, online: null, kind: '' } }; outputs = { bilibili: { saved: true, state: 'off' }, youtube: { saved: true, state: 'off' }, weixin: { saved: true, state: 'off' } }; paintPush()`);
    const offRows = [(await row('B站')).status, (await row('抖音')).status, (await row('YouTube')).status, (await row('视频号')).status];
    const tone = name => b.run(`(() => { const s = document.querySelector('.push img[alt="${name}"]').closest('li').querySelector('.status'); return [s.dataset.tone, getComputedStyle(s, '::before').animationName]; })()`);
    const tones = { bili: await tone('B站'), yt: await tone('YouTube'), wx: await tone('视频号'), xhs: await tone('小红书') };
    const colors = await b.run(`['B站', 'YouTube', '小红书'].map(n => getComputedStyle(document.querySelector('.push img[alt="' + n + '"]').closest('li').querySelector('.status')).color)`);
    // 在线人数是 0 不写：在播的写「在播」，在推的只写推了多久
    await b.run(`joined = { ...joined, youtube: { connected: true, online: 0, kind: '' }, bilibili: { connected: true, online: 0, kind: '' } }; outputs = { ...outputs, bilibili: { saved: true, state: 'live', since: Date.now() - 5000 } }; paintPush()`);
    const zeroRows = [(await row('YouTube')).status, (await row('B站')).status];
    await b.run(`joined = keptJ; outputs = keptO; paintPush()`);
    assert.equal(zeroRows[0], '在播', '0 人在看不写，写在播');
    assert.match(zeroRows[1], /^在推 00:0\d$/, '在推的时候 0 人也不跟在后面');
    assert.deepEqual(offRows,['未开播', '未开播', '42 人在看', '未开播'], '只看网页元素、不看画面：读不到在线人数、页面写着直播已结束都是未开播；读得到人数又没写下播才是在播');
    // 颜色和小圆点
    assert.deepEqual(tones, { bili: ['off', 'none'], yt: ['live', 'tone-throb'], wx: ['off', 'none'], xhs: ['unset', 'none'] }, '未开播琥珀、开播了绿点一跳一跳、未设置灰圈');
    assert.equal(new Set(colors).size, 3, `三种状态三种颜色：${colors}`);
    // 直播间报警
    assert.equal(await b.run(`document.getElementById('alarm').hidden`), true, '没事的时候没有报警');
    await b.run(`joined.youtube = { connected: true, online: 1234, kind: 'alert', notice: '因违规被中断直播' }; outputs.bilibili = { saved: true, state: 'connecting', droppedAt: Date.now() - 5000, why: 'Connection reset' }; paintPush()`);
    assert.deepEqual(await b.run(`document.getElementById('alarm').getAnimations().forEach(a => a.finish()); /* 刚报警时底色在闪，闪完是什么色就量什么色 */ [document.getElementById('alarm').hidden, document.getElementById('alarm').textContent, getComputedStyle(document.getElementById('alarm')).backgroundColor]`), [false, 'B站：平台断开了推流，正在重连：Connection reset；YouTube：直播间显示“因违规被中断直播”', 'rgb(229, 52, 43)']);
    assert.deepEqual([(await row('YouTube')).status, await b.run(`document.querySelector('.push img[alt="YouTube"]').closest('li').className`)], ['直播间显示“因违规被中断直播”', 'alarm'], '那个平台那一行也写红');
    await b.run(`joined.youtube = { connected: true, online: 1234, kind: 'off', notice: '直播已结束' }; outputs.bilibili = { saved: false, state: 'off' }; paintPush()`);
    assert.equal(await b.run(`document.getElementById('alarm').textContent`), 'YouTube：在推，可直播间显示“直播已结束”');
    await b.run(`joined.youtube = { connected: true, online: 1234, kind: '' }; paintPush()`);
    assert.equal(await b.run(`document.getElementById('alarm').hidden`), true, '好了就撤下；不再有“直播间的画面停了”（2026-11-30 起不看画面）');
    await b.release();
    // —— 中间栏：上面是六个平台在线人数的叠加面积图，下面是 DJ 台；转写在右栏「我说的」那一页 ——
    const heatBox = await b.run(box('.heat')), djBox = await b.run(box('.ops .dj')), mid = await b.run(box('.ops'));
    assert.ok(heatBox.h > 150 && heatBox.bottom <= djBox.y + 1 && djBox.h > 150 && djBox.bottom <= mid.bottom + 1, `曲线图在上、DJ 台在下，都在中间栏里：${JSON.stringify([heatBox, djBox])}`);
    assert.equal(await b.run(`document.querySelector('.ops .said')`), null, '中间栏里不再有转写');
    await b.hold();
    await b.run(`drawSaid({ turns: [{ id: 't1', role: 'host', text: '第一段', at: 1 }, { id: 't2', role: 'host', text: '第二段', at: 3 }] }); document.querySelector('#tabs [data-tab="said"]').click()`);   // 前面放开过，状态刷新会把手画的两条清掉，这里再画一次
    assert.deepEqual(await b.run(`[!document.getElementById('saidbox').hidden, document.getElementById('stream-list').hidden, document.querySelector('.filters').hidden, getComputedStyle(document.querySelector('.filters')).display, document.querySelectorAll('#said li').length]`), [true, true, true, 'none', 2], '「我说的」那一页：只有转写，没有筛选和观众列表');
    await b.release();
    assert.ok((await b.run(box('#saidbox'))).h > 200, '转写那一页占住右栏剩下的高度');
    await b.run(`document.querySelector('#tabs [data-tab="all"]').click()`);
    assert.deepEqual(await b.run(`[document.getElementById('saidbox').hidden, document.getElementById('stream-list').hidden]`), [true, false]);
    // 各平台在线人数叠在一起
    assert.deepEqual(await b.run(`[document.querySelectorAll('#heat-svg polygon.band').length, document.querySelectorAll('#heat-legend, #heat-svg g.tag').length, document.getElementById('heat-total').textContent]`), [0, 0, ''], '还没有人：一层都不画，也没有图例和标；标题不写人数（0 不写）');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.heat')).backgroundColor`), 'rgb(241, 242, 245)', '人数图垫很浅的灰底');
    const emptyRoom = await b.run(`(() => { const svg = document.getElementById('heat-svg').getBoundingClientRect(), grid = [...document.querySelectorAll('#heat-svg line.grid')].map(l => l.getBoundingClientRect().right); return Math.round(svg.right - Math.max(...grid)); })()`);
    assert.ok(emptyRoom <= 12, `没人的时候图右边不留一大块空：${emptyRoom}px`);
    const base = site.url.replace('/studio', ''), say = (platform, id, n, online) => fetch(`${base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: true, platform, room: { id, title: '间' }, online, messages: Array.from({ length: n }, (_, i) => ({ externalId: `${id}-${i}`, uid: `u${i}`, author: `观众${i}`, text: `第 ${i} 句`, kind: 'chat' })) }) });
    await say('douyin', '900', 3, 300); await say('bilibili', 'b1', 2, 12000);
    const tags = await settle(() => b.run(`[...document.querySelectorAll('#heat-svg g.tag')].map(g => [g.dataset.platform, g.querySelector('image').getAttribute('href'), g.querySelector('text').textContent, g.getBoundingClientRect().top])`), x => x?.length >= 2);
    assert.deepEqual(tags.map(t => t.slice(0, 3)), [['bilibili', '/logo/bilibili.png', '1.2万'], ['douyin', '/logo/douyin.png', '300']], '图里每一层旁边标平台的标和现在的人数（一万以上写“万”），0 的不标；上面的层标在上面');
    assert.ok(tags[1][3] - tags[0][3] >= 14, `两个标不重叠：${JSON.stringify(tags)}`);
    // 右边留的空只够放这几个标：标的右边离图的右边不超过 12px，也不出图
    const room = await b.run(`(() => { const svg = document.getElementById('heat-svg').getBoundingClientRect(), ends = [...document.querySelectorAll('#heat-svg g.tag')].map(g => g.getBoundingClientRect().right); return [Math.round(svg.right - Math.max(...ends))]; })()`);
    assert.ok(room[0] >= 0 && room[0] <= 12, `标贴着右边、不出图：${room}`);
    assert.deepEqual(await b.run(`[document.getElementById('heat-total').textContent, !!document.querySelector('#heat-svg text.sum')]`), ['总人数 1.2万', false], '标题只写总人数，图里不再写合计');
    const bands = await b.run(`[...document.querySelectorAll('#heat-svg polygon.band')].map(g => { const pts = g.getAttribute('points').split(' ').map(p => p.split(',').map(Number)), half = pts.length / 2; return { p: g.dataset.platform, top: pts[half - 1][1], bottom: pts[half][1] }; })`);
    assert.deepEqual(bands.map(x => x.p), ['douyin', 'bilibili'], '只画有人的平台，抖音在最下面');
    assert.ok(Math.abs(bands[0].top - bands[1].bottom) < .2 && bands[1].top < bands[1].bottom && bands[0].top < bands[0].bottom, `一层叠在另一层上面：${JSON.stringify(bands)}`);
    assert.ok(await b.run(`!!document.querySelector('#heat-svg polyline.total')`), '最上面一条边是合计');
    const plot = await b.run(box('#heat-plot'));
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: plot.x + plot.w - 55, y: plot.y + plot.h / 2 });
    assert.match(await b.run(`document.getElementById('heat-tip').hidden ? '' : document.getElementById('heat-tip').textContent`), /B站 1\.2万 人.*抖音 300 人合计 1\.2万 人/, '鼠标移上去能看到那一刻各平台和合计各多少人');
    assert.doesNotMatch(await b.run(`document.getElementById('heat-tip').textContent`), /TikTok|YouTube|视频号|小红书/, '没在播的平台不列');
    // 每条发言左边一个把手，拖到画面上：整个画面是一块落点，接在屏上那一摞后面。已经在屏上的那条写「撤下」。
    await b.hold();
    await b.run(`tab = 'all'; person = null; data.records = [{ id: 'z2', kind: 'chat', platform: 'douyin', author: '乙', text: '另一句', at: Date.now() }, { id: 'z1', kind: 'chat', platform: 'douyin', author: '甲', text: '问题', at: Date.now() }]; onStack = 'chat:z1'; onAired = new Set(['douyin|甲']); draw(true)`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#stream-list li')].map(li => [li.dataset.key, li.querySelector('.put').textContent, li.querySelector('.put').classList.contains('drag'), !!li.querySelector('.puts'), li.querySelector('.who button').classList.contains('aired')])`), [['z1', '撤下', false, false, true], ['z2', '', true, false, false]], '在屏上的写「撤下」，别的是把手；没有「问」「答」两个键了；上过屏的人名字高亮');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('#stream-list .who .aired')).backgroundColor`), 'rgb(245, 185, 46)', '高亮是蜂蜜色的底');
    const cols = await b.run(`['.ops', '.stage', '.feed'].map(sel => Math.round(document.querySelector(sel).getBoundingClientRect().left))`);
    assert.ok(cols[0] < cols[1] && cols[1] < cols[2], `左栏是直播操作，中栏是画面，右栏信息流：${cols}`);
    // 屏上已有两条：每一条一块「替换」，最后一条下面是「新添」。先断开服务推的状态，不然推来的真状态（屏上没有东西）会把造的这份盖掉
    await b.run(`events.close(); last = { ...(last || {}), stack: [{ key: 'k1', id: 'z1', kind: 'chat', platform: 'douyin', author: '甲', text: '问题' }, { key: 'k2', id: null, kind: 'host', platform: 'host', text: '我自己写的' }], stackBoxes: [{ key: 'k1', top: .05, bottom: .15 }, { key: 'k2', top: .15, bottom: .25 }, { key: 'gone', top: .3, bottom: .4 }] }`);
    const dropTo = async (sel, side = 'quiet') => {
      const fx = side === 'loud' ? .75 : .25;
      await b.run(`window.dropped = []; window.fetchWas = fetch; fetch = async (u, o) => { if (u === '/api/control') { dropped.push(JSON.parse(o.body)); return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); } return fetchWas(u, o); }`);
      const g = await b.run(box('#stream-list li[data-key="z2"] .drag'));
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: g.x + g.w / 2, y: g.y + g.h / 2, button: 'left', clickCount: 1 });
      const shown = await b.run(`[document.getElementById('drops').hidden, !!document.querySelector('.dropghost'), document.querySelector('.dropghost')?.textContent]`);
      const zones = await b.run(`(() => { const s = document.querySelector('.screen').getBoundingClientRect(); return [...document.querySelectorAll('#drops [data-to]')].map(d => { const r = d.getBoundingClientRect(); return [d.dataset.to, d.dataset.key || '', d.textContent, Math.round((r.top - s.top) / s.height * 100), Math.round((r.bottom - s.top) / s.height * 100)]; }); })()`);
      const z = sel ? await b.run(box(`#drops ${sel}`)) : { x: 4, y: 4, w: 2, h: 2 };
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: z.x + z.w * fx, y: z.y + z.h / 2, button: 'left' });
      const over = await b.run(`[...document.querySelectorAll('#drops .over')].map(x => x.dataset.to)`);
      const lit = await b.run(`[...document.querySelectorAll('#drops i.side')].map(x => [x.classList.contains('quiet') ? 'quiet' : 'loud', x.textContent, x.classList.contains('on')])`);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: z.x + z.w * fx, y: z.y + z.h / 2, button: 'left', clickCount: 1 });
      const out = { shown, zones, over, lit, sent: await b.run(`dropped`), gone: await b.run(`[document.getElementById('drops').hidden, !!document.querySelector('.dropghost'), document.body.classList.contains('dropping')]`) };
      await b.run(`fetch = fetchWas`);
      return out;
    };
    const added = await dropTo('[data-to="add"]');
    assert.deepEqual(added.zones.map(x => x.slice(0, 3)), [['add', '', '乙：另一句'], ['replace', 'k1', '替换'], ['replace', 'k2', '替换']], `落点：新添一块（里面的虚线框写着这一条的名字和话），屏上每条一块替换（已经撤下的不算）：${JSON.stringify(added.zones)}`);
    assert.ok(Math.abs(added.zones[0][3] - 25) <= 2 && added.zones[0][4] >= 99, `新添从最后一条下边到画面底：${added.zones[0]}`);
    assert.ok(Math.abs(added.zones[1][3] - 5) <= 2 && Math.abs(added.zones[1][4] - 15) <= 2, `替换贴着那一条：${added.zones[1]}`);
    assert.deepEqual({ ...added, zones: undefined }, { shown: [false, true, '乙另一句'], zones: undefined, over: ['add'], lit: [['quiet', '不朗读', true], ['loud', '朗读', false]], sent: [{ action: 'stack', op: 'add', id: 'z2', read: false }], gone: [true, false, false] }, '拖到下面左半边：新添，不念');
    // 画面从中间分左右：松在右半边，上屏并且马上念
    const aloud = await dropTo('[data-to="add"]', 'loud');
    assert.deepEqual([aloud.lit, aloud.sent], [[['quiet', '不朗读', false], ['loud', '朗读', true]], [{ action: 'stack', op: 'add', id: 'z2', read: true }]], '拖到右半边：新添并且念');
    const swapLoud = await dropTo('[data-key="k1"]', 'loud');
    assert.deepEqual(swapLoud.sent, [{ action: 'stack', op: 'replace', key: 'k1', id: 'z2', read: true }], '替换也一样分左右');
    const swapped = await dropTo('[data-key="k1"]');
    assert.deepEqual([swapped.over, swapped.sent], [['replace'], [{ action: 'stack', op: 'replace', key: 'k1', id: 'z2', read: false }]], '拖到已有的那条上：替换它');
    // 屏幕写满了：只有替换，没有新添
    await b.run(`last.stackFull = true`);
    const full = await dropTo('[data-key="k2"]');
    assert.deepEqual([full.zones.map(x => x[0]), full.sent], [['replace', 'replace'], [{ action: 'stack', op: 'replace', key: 'k2', id: 'z2', read: false }]], '写满了只能替换');
    await b.run(`last.stackFull = false`);
    const missed = await dropTo('');
    assert.deepEqual([missed.over, missed.sent, missed.gone, missed.lit.map(x => x[2])], [[], [], [true, false, false], [false, false]], '松在别处：不上屏，两半都不亮');
    // 屏上每一条各一块热区，只有一个「撤下」，只管那一条；鼠标指到哪条虚线只框哪条。改字、朗读的按钮没有了：念不念在拖的时候定，自己写一句在中栏的框里
    await b.run(`last.stack[1].making = true; paintStack(last.stack)`);
    const tools = sel => b.run(`[...document.querySelectorAll('${sel} .tools button')].map(x => [x.dataset.do, x.textContent.trim(), !!x.querySelector('svg'), x.hidden, x.title])`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#itemzones .zone.item')].map(z => { const s = document.querySelector('.screen').getBoundingClientRect(), r = z.getBoundingClientRect(); return [z.dataset.key, Math.round((r.top - s.top) / s.height * 100), Math.round((r.bottom - s.top) / s.height * 100)]; })`), [['k1', 5, 15], ['k2', 15, 25]], '一条一块，贴着那一条在画面上的位置');
    assert.deepEqual(await tools('.zone.item[data-key="k1"]'), [['drop', '', true, false, '撤下']]);
    assert.deepEqual(await tools('.zone.item[data-key="k2"]'), [['drop', '', true, false, '撤下']], '在念的那条也只有撤下');
    assert.equal(await b.run(`document.getElementById('stacklist')`), null, '没有清单长条');
    assert.equal(await b.run(`document.querySelector('.zone[data-where="topic"]:not(.item)')`), null, '预览上没有「写一句上屏」那支笔');
    // 鼠标指到第一条：只有它描虚线、露出图标，第二条没有
    const z1 = await b.run(box('.zone.item[data-key="k1"]'));
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: z1.x + z1.w / 3, y: z1.y + z1.h / 2 });
    assert.deepEqual(await b.run(`['k1', 'k2'].map(k => getComputedStyle(document.querySelector('.zone.item[data-key="' + k + '"] .tools')).display)`), ['flex', 'none'], '图标只在鼠标指的那一条上');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.zone.item[data-key="k1"]')).outlineStyle`), 'dashed', '指到的那条描虚线');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.zone.item[data-key="k2"]')).outlineColor`), 'rgba(0, 0, 0, 0)', '没指到的那条不描线');
    await b.run(`window.sent = []; window.fetchWas = fetch; fetch = async (u, o) => { if (u === '/api/control') { sent.push(JSON.parse(o.body)); return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); } return fetchWas(u, o); }`);
    await b.run(`document.querySelector('.zone.item[data-key="k2"] [data-do="drop"] svg').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await waitFor(() => b.run(`sent.length`), '点撤下以后发出请求');
    assert.deepEqual(await b.run(`sent`), [{ action: 'stack', op: 'drop', key: 'k2' }], '撤的是点的那一条');
    // 图标在按钮正中
    const off = await b.run(`(() => { delete document.getElementById('itemzones').dataset.sig; paintStack(last.stack); const z = document.querySelector('.zone.item[data-key="k1"]'); z.focus(); return [...z.querySelectorAll('.tools .ico')].map(x => { const r = x.getBoundingClientRect(), v = x.querySelector('svg').getBoundingClientRect(); return [Math.round((v.left + v.width / 2) - (r.left + r.width / 2)), Math.round((v.top + v.height / 2) - (r.top + r.height / 2))]; }); })()`);
    assert.ok(off.length === 1 && off.every(([x, y]) => Math.abs(x) <= 1 && Math.abs(y) <= 1), `图标在按钮正中：${JSON.stringify(off)}`);
    await b.run(`fetch = fetchWas; paintStack([])`);
    assert.equal(await b.run(`document.querySelectorAll('#itemzones .zone.item').length`), 0, '屏上没东西：没有单条的热区');
    await b.run(`data.records = [{ id: 'z1', kind: 'chat', platform: 'douyin', author: '甲', text: '问题', at: Date.now() }]; onAired = new Set(); draw(true)`);
    // 能点的东西不显示成灰色：页面上每个没被禁用、看得见的按钮，字不是灰的、也不半透明
    const grayButtons = await b.run(`(() => { const gray = c => { const m = c.match(/[0-9.]+/g); if (!m) return false; const [r, g, bl] = m.map(Number); return Math.max(r, g, bl) - Math.min(r, g, bl) < 18 && r > 60 && r < 200; };
      return [...document.querySelectorAll('button, select, a[href]')].filter(el => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && Number(getComputedStyle(el).opacity) > .05)
        .filter(el => gray(getComputedStyle(el).color) || Number(getComputedStyle(el).opacity) < .95).map(el => (el.id || el.className) + '「' + (el.textContent.trim() || el.title).slice(0, 10) + '」'); })()`);
    assert.deepEqual(grayButtons, [], '能点的按钮都不是灰色的');
    // 白色 / 深色：顶栏上没有了；齿轮打开正中的弹窗，第一行就是它
    assert.equal(await b.run(`!!document.getElementById('tone') || !!document.querySelector('.modebar')`), false, '顶栏和滤镜下面都没有白色 / 深色了');
    assert.equal(await b.run(`getComputedStyle(document.body).backgroundColor`), 'rgb(255, 255, 255)', '默认白色');
    // 设置是整页：顶栏下面全是设置，左边一栏分类
    await b.run(`localStorage.removeItem('cupcat-settings-tab'); document.getElementById('gear').click()`);
    let setPage = await b.run(`(() => { const p = document.querySelector('.setpage').getBoundingClientRect(), bar = document.querySelector('.bar').getBoundingClientRect(); return { open: !document.querySelector('.setpage').hidden, full: Math.abs(p.top - bar.bottom) < 2 && p.left === 0 && Math.abs(p.right - innerWidth) < 1 && Math.abs(p.bottom - innerHeight) < 1, nav: [...document.querySelectorAll('.setnav button')].map(x => x.textContent), rows: [...document.querySelectorAll('.setbody .setrow .setlabel')].map(x => x.textContent) }; })()`);
    // 通用页下面还有备份那几行，是另外取了数才画出来的，有几行看取到没有；这里只认最前面两行。各 Tab 自己的设置只有部分登记了 prefs 才出一栏，现在只有剪辑登记了；它和下面几栏要等清单，都出来了再比
    await waitFor(async () => { setPage.nav = await b.run(`[...document.querySelectorAll('.setnav button')].map(x => x.textContent)`); return ['剪辑', '服务'].every(x => setPage.nav.includes(x)); });
    assert.deepEqual({ ...setPage, rows: setPage.rows.slice(0, 2) }, { open: true, full: true, nav: ['通用', '平台', 'Agent', '剪辑', '规范', '数据库', '文件', '日志', '服务'], rows: ['页面颜色', '语言'] }, '设置是顶栏下面的整页，左边分类，通用里最前面是页面颜色和语言');
    await b.run(`[...document.querySelectorAll('.setrow')[0].querySelectorAll('button')].find(x => x.textContent === '深色').click()`);
    const dark = await b.run(`[document.documentElement.dataset.mode, getComputedStyle(document.body).backgroundColor, localStorage.getItem('catbox.tone'), document.documentElement.scrollHeight <= innerHeight]`);
    assert.deepEqual(dark, ['dark', 'rgb(22, 23, 28)', 'dark', true], '深色：整页变深、记下来、还是一屏');
    // 设置里「直播」那一栏和开灯没有了
    assert.equal(await b.run(`localStorage.getItem('cupcat-live-light')`), null);
    await b.run(`window.cupcatTone('light')`);
    assert.equal(await b.run(`document.documentElement.dataset.mode || 'light'`), 'light', '应用让换（另一个版本那边换了）就照着换');
    // Agent 页只有生图一块（对话用哪个在对话页自己选）：标题和下拉一行（产品、模型强度一个），下面是指令；产品里能加新的
    await b.run(`[...document.querySelectorAll('.setnav button')].find(x => x.textContent === 'Agent').click()`);
    const parts = async () => settle(() => b.run(`[...document.querySelectorAll('.agentpart')].map(p => { const r = p.querySelector('.agentrow'), bs = [...r.children].map(c => c.getBoundingClientRect()); return [p.querySelector('.agenthead').textContent, r.children.length, Math.max(...bs.map(x => x.top)) < Math.min(...bs.map(x => x.bottom)), !!p.querySelector('textarea.cmd'), p.querySelector('.agentrow select').lastElementChild.value, p.querySelector('.agentrow').getBoundingClientRect().bottom <= p.querySelector('textarea.cmd').getBoundingClientRect().top] })`), v => v?.length);
    assert.deepEqual(await parts(), [['生图', 3, true, true, '__add', true]], '只有生图，标题和下拉在一行，指令在下面');
    // 生图默认跟对话一样；模型强度一个下拉：最好的那个分高、中，别的只有一项
    assert.equal(await b.run(`document.querySelector('.agentpart.agent-image select[aria-label="生图用的产品"]').value`), 'same');
    const tuneOpts = await b.run(`[...document.querySelector('.agentpart.agent-image select[aria-label="生图的模型和强度"]').options].map(o => o.textContent)`);
    assert.ok(tuneOpts.length > 2 && / · 高$/.test(tuneOpts[0]) && / · 中$/.test(tuneOpts[1]) && !/ · /.test(tuneOpts[2]), tuneOpts.join());
    // 改了先不存，点「保存」才存（换 Agent 要把剪辑页的对话交给新的，是个大动作）
    const saveState = () => b.run(`[document.querySelector('.agentsave')?.disabled, document.querySelector('.agentsave')?.textContent]`);
    assert.deepEqual(await saveState(), [true, '切换'], '没改：切换点不动');
    await b.run(`(() => { const s = document.querySelector('.agentpart.agent-image select[aria-label="生图的模型和强度"]'); s.selectedIndex = 1; s.dispatchEvent(new Event('change')); })()`);
    const until = async (probe, want) => settle(() => b.run(probe), v => JSON.stringify(v) === JSON.stringify(want));
    assert.deepEqual(await until(`[document.querySelector('.agentsave').disabled, document.querySelector('.agentpart.agent-image select[aria-label="生图的模型和强度"]').value.split('|')[1]]`, [false, 'medium']), [false, 'medium'], '改了：页面上照改的样子、切换点得动');
    const imgEffort = `fetch('/api/agents').then(r => r.json()).then(d => d.imageTune?.[d.image]?.effort || '')`;
    assert.equal(await b.run(imgEffort), 'high', '还没点保存：设置没存');
    await b.run(`document.querySelector('.agentsave').click()`);
    assert.equal(await until(imgEffort, 'medium'), 'medium', '点了保存：存上了');
    assert.deepEqual(await until(`[document.querySelector('.agentsave').disabled, document.querySelector('.agentsave').textContent]`, [true, '切换']), [true, '切换'], '存好了：切换又点不动');
    await b.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await b.run(`document.querySelector('.setpage').hidden`), true, '按 Esc 关上');
    assert.equal(await b.run(`getComputedStyle(document.body).backgroundColor`), 'rgb(255, 255, 255)', '切回白色');
    await b.run(`onStack = ''; draw(true)`);
    // 鼠标停在信息流上时不跟着滚
    await b.run(`tab = 'all'; person = null; data.records = Array.from({ length: 40 }, (_, i) => ({ id: 'r' + i, kind: 'chat', platform: 'douyin', author: 'u' + i, text: '第' + i + '条', at: Date.now() - (40 - i) * 1000 })); draw(true)`);
    // 只有鼠标停在「问」「答」上才不滚，别处一律滚回最上面
    const askAt = await b.run(`(() => { const li = [...document.querySelectorAll('#stream-list li')][3], r = li.querySelector('.put').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, key: li.dataset.key }; })()`);
    const under = () => b.run(`document.elementFromPoint(${askAt.x}, ${askAt.y})?.closest('li')?.dataset.key`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: askAt.x, y: askAt.y });
    await b.run(`for (let i = 40; i < 45; i++) data.records.push({ id: 'r' + i, kind: 'chat', platform: 'douyin', author: 'u' + i, text: '第' + i + '条', at: Date.now() }); draw(true)`);
    // 2026-12-03 起：鼠标在信息流上（哪儿都算）就停住，新的不插进来，顶上浮“↑ N 条新的”；点它或鼠标离开就放进来、回到最上面
    assert.deepEqual([await under(), await b.run(`document.querySelector('#stream-list li').dataset.key`), await b.run(`document.querySelector('.newmore').hidden`), await b.run(`document.querySelector('.newmore').textContent`)], [askAt.key, 'r39', false, '↑ 5 条新的'], '鼠标在信息流上：停住不动，新的先不放进来，顶上提示有几条新的');
    const sayAt = await b.run(`(() => { const r = [...document.querySelectorAll('#stream-list li')][3].querySelector('.say').getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height / 2 }; })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sayAt.x, y: sayAt.y });
    await b.run(`data.records.push({ id: 'r45', kind: 'chat', platform: 'douyin', author: 'u45', text: '新的', at: Date.now() }); draw(true)`);
    assert.equal(await b.run(`document.querySelector('.newmore').textContent`), '↑ 6 条新的', '鼠标在一条的字上也停住');
    await b.run(`document.querySelector('.newmore').click()`);
    assert.deepEqual([await b.run(`document.getElementById('stream-list').scrollTop`), await b.run(`document.querySelector('#stream-list li').dataset.key`), await b.run(`document.querySelector('.newmore').hidden`)], [0, 'r45', true], '点“↑ N 条新的”：新的放进来、回到最上面');
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await b.run(`document.getElementById('stream-list').scrollTop = 200; data.records.push({ id: 'r46', kind: 'chat', platform: 'douyin', author: 'u46', text: '更新的', at: Date.now() }); draw(true)`);
    assert.equal(await b.run(`document.getElementById('stream-list').scrollTop`), 0, '往下翻过、鼠标不在上面：也滚回最上面');
    await b.release();
    assert.equal(await b.run(`document.querySelectorAll('.zone').length`), 1);             // 名牌（标题、改图、「改这一行」都去掉了）

    // —— 分隔线 ——
    const widths = () => b.run(`({ left: Math.round(document.querySelector('.stage').getBoundingClientRect().width - 16), mid: Math.round(document.querySelector('.ops').getBoundingClientRect().width - 40), feed: Math.round(document.querySelector('.feed').getBoundingClientRect().width), saved: localStorage.getItem('cupcat.studio.columns') })`);
    const grab = async col => { const r = await b.run(box(`.split[data-col="${col}"]`)); return [r.x + r.w / 2, r.y + 200]; };
    const start = await widths();
    await b.drag(...await grab('left'), 120); await b.drag(...await grab('mid'), 90);
    const dragged = await widths();
    assert.deepEqual([dragged.left - start.left, dragged.mid - start.mid], [120, 90], '拖了多少，栏就该宽多少');
    assert.deepEqual(JSON.parse(dragged.saved), { left: dragged.left, mid: dragged.mid });
    await b.open(site.url);
    const again = await widths();
    assert.deepEqual([again.left, again.mid], [dragged.left, dragged.mid], '重新打开以后还是上次的宽度');
    await b.drag(...await grab('mid'), 700);
    const wide = await widths();   // 往右拖到头：要么中间栏到了自己的上限（680），要么右边的信息流只剩 280，不会再少
    assert.ok(wide.mid > again.mid && wide.feed >= 280 && (wide.feed === 280 || wide.mid === 680), `拖到头：${JSON.stringify(wide)}`);
    await b.run(`for (const bar of document.querySelectorAll('.split')) bar.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    const reset = await widths();
    assert.deepEqual([reset.left, reset.mid, reset.saved], [start.left, start.mid, '{}'], '双击分隔线回到默认');

    // —— 中间栏上下那条线：按住上下拖，曲线图变高、转写变矮；记得住；双击复位 ——
    const rows = () => b.run(`({ heat: Math.round(document.querySelector('.heat').getBoundingClientRect().height), said: Math.round(document.querySelector('.ops .dj').getBoundingClientRect().height), saved: JSON.parse(localStorage.getItem('cupcat.studio.columns') || '{}').heat ?? null })`);
    const hbar = await b.run(box('.hsplit')), rows0 = await rows();
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hbar.x + hbar.w / 2, y: hbar.y + hbar.h / 2, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 5; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hbar.x + hbar.w / 2, y: hbar.y + hbar.h / 2 + 16 * i, button: 'left' });
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hbar.x + hbar.w / 2, y: hbar.y + hbar.h / 2 + 80, button: 'left', clickCount: 1 });
    const rows1 = await rows();
    assert.ok(Math.abs(rows1.heat - rows0.heat - 80) <= 1 && Math.abs(rows0.said - rows1.said - 80) <= 1 && rows1.saved === rows1.heat, `往下拖 80：上面高 80、下面矮 80（差一像素算对），并且记住：${JSON.stringify([rows0, rows1])}`);
    await b.open(site.url);
    assert.equal((await rows()).heat, rows1.heat, '重新打开以后还是上次的高度');
    await b.run(`document.querySelector('.hsplit').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual([(await rows()).heat, (await rows()).saved], [rows0.heat, null], '双击回到默认');

    // —— 预览上的小框 ——
    const inside = async sel => { const s = await b.run(box('.screen')), p = await b.run(box(sel)); assert.ok(p.w > 60 && p.x >= s.x - 1 && p.right <= s.right + 1, `${sel} 应该开在预览里面：${JSON.stringify([s, p])}`); };
    await b.run(`document.querySelector('.zone[data-where="plate"] [data-do="edit"]').click()`);
    assert.equal(await b.run(`document.getElementById('editor').hidden`), false); await inside('#editor');
    assert.equal(await b.run(`document.querySelectorAll('#editor button').length`), 0, '改字的小框里没有按钮');
    await b.escape();                                                                              // 没有「取消」按钮：按 Esc 关
    assert.equal(await b.run(`document.getElementById('editor').hidden`), true);
    assert.deepEqual(await b.run(`[document.querySelectorAll('.zone[data-where="art"], #artform, #prompt').length, document.querySelectorAll('.zone').length]`), [0, 1], '预览上不再有改图；也没有「改这一行」');
    // —— 输入框里的回车：直接上屏；Shift+回车、⌘+回车是换行 ——
    await b.run(`document.querySelector('.zone[data-where="plate"] [data-do="edit"]').click(); const box = document.getElementById('edit'); box.value = '回车上屏'; box.focus(); box.setSelectionRange(4, 4)`);
    await b.enter(8);                                                                              // Shift+回车
    assert.deepEqual(await b.run(`[document.getElementById('edit').value, document.getElementById('editor').hidden]`), ['回车上屏\n', false], 'Shift+回车应该是换行，小框还开着');
    await b.enter(4);                                                                              // ⌘+回车
    assert.equal(await b.run(`document.getElementById('edit').value`), '回车上屏\n\n', '⌘+回车也是换行');
    await b.run(`document.getElementById('edit').value = '回车上屏'`);
    await b.enter();
    await waitFor(async () => site.app.snapshot().settings.plate === '回车上屏');
    assert.equal(site.app.snapshot().settings.plate, '回车上屏', '回车应该直接上屏');
    await waitFor(async () => await b.run(`document.getElementById('editor').hidden`));
    assert.equal(await b.run(`document.getElementById('editor').hidden`), true, '上屏以后小框收起');

    const button = await b.run(`(() => { const c = getComputedStyle(document.getElementById('camera')); return { radius: parseFloat(c.borderTopLeftRadius), border: c.borderTopStyle }; })()`);
    assert.ok(button.radius >= 8 && button.border === 'solid', '按钮的样式规则还在');

    assert.deepEqual(b.errors, [], '页面脚本不该抛错');
  } finally { await b.close(); await site.done(); }
});

test('直播台：OBS 没连上时，摄像头那个按钮就是「打开 OBS」，点了真去打开、等着的时候按不动；最下面那个不重复', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve({ connected: false }), b = await browser();
  try {
    await b.open(site.url, 1512, 950, `document.getElementById('camera').textContent === '打开 OBS'`);
    assert.deepEqual(await b.run(`[document.getElementById('camera').disabled, document.getElementById('setup').hidden]`), [false, true]);
    assert.deepEqual(await b.run(`(() => { const s = document.getElementById('lens'); return [s.hidden, s.disabled, document.getElementById('lensbtn').disabled]; })()`), [false, true, true], 'OBS 没连上时选摄像头的下拉、旋转按钮也在，灰着');
    await b.run(`document.getElementById('camera').click()`);
    await waitFor(async () => site.shown.length);
    assert.equal(site.shown.length, 1, '点了真去打开 OBS');
    assert.deepEqual(await b.run(`[document.getElementById('camera').textContent, document.getElementById('camera').disabled]`), ['正在打开 OBS…', true]);
    assert.deepEqual(b.errors, [], '页面脚本不该抛错');
  } finally { await b.close(); await site.done(); }
});

test('直播台：选麦克风、选摄像头单独一行（左麦克风、右摄像头），一直在，选了就换；只有一个摄像头也在；OBS 没连上时灰着', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve({ cameras: [{ id: 'cam-1', name: 'Logitech Webcam C925e' }, { id: 'cam-2', name: 'FaceTime 高清摄像头' }], mics: [{ id: 'default', name: '系统默认' }, { id: 'dji-rx', name: 'Wireless Mic Rx' }], warm: '#ffe3a8' }), b = await browser();
  try {
    await b.open(site.url);
    await waitFor(async () => !(await b.run(`document.getElementById('lens').disabled`)));
    assert.deepEqual(await b.run(`(() => { const s = document.getElementById('lens'); return [s.disabled, [...s.options].map(o => o.textContent), s.value]; })()`), [false, ['Logitech C925e', 'FaceTime 高清摄像头'], 'cam-1'], '名字里的 Webcam 去掉');
    const row = await b.run(`(() => { const r = id => document.getElementById(id).getBoundingClientRect(), c = r('camera'), s = r('lens'), k = r('lensbtn'), m = r('mic'), w = r('micwave'), pen = r('pen'), scr = r('preview'), stage = document.querySelector('.stage').getBoundingClientRect(), p = document.querySelector('.push').getBoundingClientRect(); return { penInMiddle: !!document.getElementById('pen').closest('.ttsrow') && Math.abs(pen.top - document.getElementById('volbtn').getBoundingClientRect().top) < 3 && document.getElementById('volpop').hidden && !document.querySelector('.heat .ttsrow') && document.querySelector('.ttsrow').getBoundingClientRect().top > document.querySelector('.hsplit').getBoundingClientRect().bottom - 1 && document.querySelector('.hsplit').getBoundingClientRect().top > document.querySelector('.heat').getBoundingClientRect().bottom - 1, cam: [Math.round(c.top), Math.round(s.top), c.right <= s.left, Math.round(c.width), Math.round(Math.max(s.right, k.right)), Math.round(k.top), s.right <= k.left], mic: [Math.round(m.top), Math.round(w.top), m.right <= w.left, Math.round(w.right), Math.round(m.top - s.bottom)], col: Math.round(stage.right) }; })()`);
    // 两行：开关、选摄像头、控制台一行，选麦克风和波形一行；画笔在中栏
    assert.ok(Math.abs(row.cam[0] - row.cam[1]) < 3 && Math.abs(row.cam[5] - row.cam[1]) < 3 && row.cam[2] && row.cam[6], `摄像头那一行：开关、选摄像头、控制台按钮同一行：${JSON.stringify(row)}`);
    // 音量是个喇叭按钮，点开才有拖条，再点收起
    await b.run(`document.getElementById('volbtn').click()`);
    assert.deepEqual(await b.run(`[document.getElementById('volpop').hidden, document.getElementById('volbtn').getAttribute('aria-pressed'), document.getElementById('ttsvol').getBoundingClientRect().width > 60]`), [false, 'true', true], '点开出拖条');
    await b.run(`document.getElementById('volbtn').click()`);
    assert.equal(await b.run(`document.getElementById('volpop').hidden`), true, '再点收起');
    assert.ok(row.penInMiddle, `画笔在音量那一行，这一行在分隔线下面，分隔线在人数图那一块下面：${JSON.stringify(row)}`);
    assert.ok(Math.abs(row.mic[0] - row.mic[1]) < 3 && row.mic[2] && row.mic[4] >= 0, `麦克风那一行：选麦克风和波形同一行、在摄像头那一行下面：${JSON.stringify(row)}`);
    assert.ok(row.cam[3] < 50 && row.cam[4] <= row.col + 1 && row.mic[3] <= row.col + 1, `开关是小图标按钮、下拉和波形不超出这一栏：${JSON.stringify(row)}`);
    assert.deepEqual(await b.run(`(() => { const s = document.getElementById('mic'); return [s.disabled, [...s.options].map(o => o.textContent), s.value]; })()`), [false, ['系统默认', 'Wireless Mic Rx'], 'default']);
    await b.run(`(() => { const s = document.getElementById('mic'); s.value = 'dji-rx'; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => site.micked.length);
    assert.deepEqual(site.micked, ['dji-rx'], '选了麦克风就叫 OBS 换');
    // 麦克风开关：没有声音进来是灰的；点一下静音，静音了是红的、划一道
    // 按钮的样子由 paintMicBtn 照 OBS 的状态和最近有没有声音画（每半秒画一遍）：这里直接叫它画一遍再看，不等那半秒
    await b.run(`paintMicBtn()`);
    assert.deepEqual(await b.run(`(() => { const m = document.getElementById('micbtn'); return [m.disabled, m.classList.contains('quiet-mic'), m.classList.contains('on-air'), /几秒没有声音/.test(m.title)]; })()`), [false, false, true, true], '开着就是绿的，没声音也不变灰，没声音只写在提示里');
    await b.run(`document.getElementById('micbtn').click()`);
    await waitFor(async () => site.muted.length);
    assert.deepEqual(site.muted, [true], '点一下叫 OBS 静音');
    await waitFor(async () => await b.run(`document.getElementById('micbtn').classList.contains('active')`));
    assert.deepEqual(await b.run(`(() => { const m = document.getElementById('micbtn'); return [m.classList.contains('active'), m.querySelectorAll('path').length >= 2, m.title]; })()`), [true, true, '打开麦克风（现在静音）'], '静音了：红、划一道');
    await b.run(`(() => { const s = document.getElementById('lens'); s.value = 'cam-2'; s.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => site.picked.length);
    assert.deepEqual(site.picked, ['cam-2']);
    // 重接摄像头按钮：在摄像头那一行、控制台按钮旁边，点一下服务让 OBS 把这台断开再接上
    const relens = await b.run(`(() => { const e = document.getElementById('relens'), k = document.getElementById('lensbtn').getBoundingClientRect(), r = e.getBoundingClientRect(); return { sameRow: Math.abs(r.top - k.top) < 3, before: r.right <= k.left + 1, svg: !!e.querySelector('svg'), label: e.getAttribute('aria-label'), disabled: e.disabled }; })()`);
    assert.deepEqual(relens, { sameRow: true, before: true, svg: true, label: '重接摄像头', disabled: false }, `重接摄像头按钮在摄像头那一行：${JSON.stringify(relens)}`);
    await b.run(`document.getElementById('relens').click()`);
    await waitFor(async () => site.reopened.length);
    assert.equal(site.reopened.length, 1, '点了重接：服务叫 OBS 重接一次');
    // 摄像头控制台：一个图标按钮，点开在这一行上面弹出一张卡片——取景小图、变焦和色调两根滑杆、旋转按钮
    assert.deepEqual(await b.run(`['camera', 'lensbtn'].map(id => { const e = document.getElementById(id); return [!!e.querySelector('svg'), e.textContent.trim(), e.title, e.disabled]; })`), [[true, '', '关摄像头', false], [true, '', '摄像头控制台', false]]);
    const green = `document.getElementById('camera').classList.contains('on-air') && getComputedStyle(document.getElementById('camera')).backgroundColor`;
    await waitFor(async () => await b.run(green) === 'rgb(18, 161, 80)');   // 按钮颜色有一点过渡
    assert.equal(await b.run(green), 'rgb(18, 161, 80)', '摄像头开着：开关是绿的');
    await b.run(`document.getElementById('lensbtn').click()`);
    const pop = await b.run(`(() => { const p = document.getElementById('console'), r = p.getBoundingClientRect(), row = document.querySelector('.camrow').getBoundingClientRect(), s = document.getElementById('tintpick'); return [p.hidden, s.type, r.bottom <= row.top, s.value, document.getElementById('zoom').value, !!p.querySelector('#turn svg'), !!p.querySelector('#framer #frame')]; })()`);
    assert.deepEqual(pop, [false, 'range', true, '60', '100', true, true], `控制台：${pop}`);
    await b.run(`(() => { const s = document.getElementById('tintpick'); s.value = 100; s.dispatchEvent(new Event('input')); })()`);
    await waitFor(async () => site.tinted.length);
    assert.deepEqual(site.tinted, ['#ffd06e'], '色调拉到最右是最暖');
    await b.run(`(() => { const s = document.getElementById('tintpick'); s.value = -100; s.dispatchEvent(new Event('input')); })()`);
    await waitFor(async () => site.tinted.length >= 2);
    assert.deepEqual(site.tinted.at(-1), '#cfe0ff', '拉到最左是最冷');
    // 变焦拉到 2 倍：取景框（竖屏比例，横着的 1920×1080 上最大是 31.6% 宽、整个高）变成一半大，告诉 OBS
    await b.run(`(() => { const z = document.getElementById('zoom'); z.value = 200; z.dispatchEvent(new Event('input')); })()`);
    await waitFor(async () => site.framed.length);
    assert.deepEqual(site.framed.at(-1), { zoom: 2, x: .5, y: .5 });
    const fr = await b.run(`(() => { const f = document.getElementById('frame').getBoundingClientRect(), r = document.getElementById('raw').getBoundingClientRect(); return [Math.round(f.width / r.width * 100), Math.round(f.height / r.height * 100), document.getElementById('zoomval').textContent]; })()`);
    assert.deepEqual(fr, [16, 50, '2.0×'], `取景框是一半大：${fr}`);
    // 按住框里拖：框往右挪（原画面里 x 变大）
    const raw = await b.run(`(() => { const r = document.getElementById('raw').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width]; })()`);
    await b.drag(raw[0], raw[1], raw[2] / 5);
    await waitFor(async () => site.framed.at(-1).x > .6);
    assert.ok(Math.abs(site.framed.at(-1).x - .7) < .03 && site.framed.at(-1).zoom === 2, `往右拖了五分之一：${JSON.stringify(site.framed.at(-1))}`);
    // 拖右下角往右：框变大（变焦变小），左上角不动（上一下已经松手、取景也报给 OBS 了，框停在新位置上）
    assert.equal(await b.run(`document.getElementById('raw').classList.contains('dragging')`), false, '上一下拖完已经松手');
    const grip = await b.run(`(() => { const g = document.querySelector('.grip[data-corner="se"]').getBoundingClientRect(), r = document.getElementById('raw').getBoundingClientRect(), f = document.getElementById('frame').getBoundingClientRect(); return [g.left + g.width / 2, g.top + g.height / 2, r.width, (f.left - r.left) / r.width]; })()`);
    await b.drag(grip[0], grip[1], grip[2] * .1);
    await waitFor(async () => site.framed.at(-1).zoom !== 2);
    const grown = site.framed.at(-1), left = await b.run(`(() => { const r = document.getElementById('raw').getBoundingClientRect(), f = document.getElementById('frame').getBoundingClientRect(); return (f.left - r.left) / r.width; })()`);
    assert.ok(grown.zoom > 1.1 && grown.zoom < 1.4 && Math.abs(left - grip[3]) < .02, `拉角：框变大、左上角不动（差一两个像素算不动）：${JSON.stringify(grown)} ${left} / ${grip[3]}`);
    assert.equal(await b.run(`document.getElementById('zoomval').textContent`), `${grown.zoom.toFixed(1)}×`, '变焦的数跟着框变');
    // 框外面按住拖：重新画一个框
    assert.equal(await b.run(`document.getElementById('raw').classList.contains('dragging')`), false, '上一下拖完已经松手');
    const at = await b.run(`(() => { const r = document.getElementById('raw').getBoundingClientRect(); return [r.left + r.width * .05, r.top + r.height * .1, r.width]; })()`);
    await b.drag(at[0], at[1], at[2] * .2);
    await waitFor(async () => Math.abs(site.framed.at(-1).x - .15) <= .03);
    const drawn = site.framed.at(-1);
    assert.ok(Math.abs(drawn.x - .15) < .03 && Math.abs(drawn.zoom - .316 / .2) < .1, `画出一个新框：${JSON.stringify(drawn)}`);
    // 小图本身拖不走（Mac 应用里按住拖图片会变成把图片拖出去，取景框就拖不动了）
    assert.deepEqual(await b.run(`[document.getElementById('lensshot').draggable, getComputedStyle(document.getElementById('lensshot')).pointerEvents]`), [false, 'none']);
    // 卡片比这一栏窄、阴影深：一眼看得出是浮在上面的
    assert.ok(await b.run(`document.getElementById('console').getBoundingClientRect().width <= 300 && getComputedStyle(document.getElementById('console')).boxShadow.includes('0.32')`), '卡片窄、阴影深');
    // 竖着的摄像头（转了 270°）：小图的框是窄高的、比例对，里面的画面转过来以后正好填满框，不变形
    const tall = await b.run(`(() => { const z0 = view.zoom; view.rotation = 270; view.zoom = 4; paintView(false); const f = document.getElementById('framer').getBoundingClientRect(), r = document.getElementById('raw').getBoundingClientRect(); view.rotation = 0; view.zoom = z0; paintView(false); return [Math.round(f.width / f.height * 1000) / 1000, Math.round(f.height), Math.round(r.width), Math.round(r.height), Math.round(f.width), Math.round(f.height)]; })()`);
    assert.ok(Math.abs(tall[0] - 1080 / 1920) < .01 && tall[1] <= 190 && Math.abs(tall[2] - tall[4]) <= 1 && Math.abs(tall[3] - tall[5]) <= 1, `竖着的框：${tall}`);
    // 框比原画面大：滑块能拉到 0.3×；小图缩小，整个框都在小窗里看得见
    const out = await b.run(`(() => { const z0 = view.zoom, x0 = view.x; view.zoom = .5; view.x = .9; paintView(false); const f = document.getElementById('framer').getBoundingClientRect(), fr = document.getElementById('frame').getBoundingClientRect(), r = document.getElementById('raw').getBoundingClientRect(); view.zoom = z0; view.x = x0; paintView(false); return { inside: fr.left >= f.left - 1 && fr.right <= f.right + 1 && fr.top >= f.top - 1 && fr.bottom <= f.bottom + 1, smaller: r.width < f.width - 5, min: document.getElementById('zoom').min }; })()`);
    assert.deepEqual(out, { inside: true, smaller: true, min: '30' }, '缩小时整个框都看得见');
    // 横屏（预览矮）时控制台上面放不下就往下弹，整个在左栏里
    const below = await b.run(`(() => { obs = { ...obs, wide: true }; paintCamera(); toggleConsole(false); toggleConsole(true); const c = document.getElementById('console').getBoundingClientRect(), st = document.querySelector('.stage').getBoundingClientRect(); const r = { inside: c.top >= st.top - 1 && c.bottom <= st.bottom + 1, below: document.getElementById('console').classList.contains('below') }; obs = { ...obs, wide: false }; paintCamera(); toggleConsole(false); toggleConsole(true); r.tallAbove = !document.getElementById('console').classList.contains('below'); return r; })()`);
    assert.deepEqual(below, { inside: true, below: true, tallAbove: true }, `横屏往下弹、整个看得见；竖屏照旧在上面：${JSON.stringify(below)}`);
    // 横屏时直播台的排法
    const lay = await b.run(`(() => { obs = { ...obs, connected: true, wide: true }; paintCamera(); const r = s => document.querySelector(s).getBoundingClientRect(), sc = r('.screen'), st = r('.stage'), op = r('.ops'), fd = r('.feed');
      const out = { spans: Math.abs(sc.left - (op.left + 20)) < 2 && Math.abs(sc.right - (st.right - 8)) < 2, ratio: Math.round(sc.width / sc.height * 100) / 100, below: st.top >= sc.bottom - 1 && op.top >= sc.bottom - 1, twoCols: op.right - 20 <= st.left + 8, feedTop: Math.abs(fd.top - sc.top) < 2 };
      onAirNow = true; paintCamera(); out.locked = document.getElementById('wide').disabled && document.getElementById('tall').disabled; onAirNow = false; paintCamera(); out.unlocked = !document.getElementById('wide').disabled;
      obs = { ...obs, wide: false }; paintCamera(); const back = r('.screen'); out.back = document.querySelector('.screen').parentElement.classList.contains('stage') && back.right <= r('.stage').right + 1; return out; })()`);
    assert.deepEqual(lay, { spans: true, ratio: 1.78, below: true, twoCols: true, feedTop: true, locked: true, unlocked: true, back: true }, `横屏：预览横跨左栏和中栏、16:9，下面还是两栏，信息流从顶上开始；直播中横竖屏按钮变灰；竖屏回到左栏：${JSON.stringify(lay)}`);
    await b.run(`document.body.click()`);
    assert.equal(await b.run(`document.getElementById('console').hidden`), true, '点外面收起');
    // 标题栏右上角原来的齿轮（选旧版自动接话的 Agent 和模型）2026-12-01 随旧版自动接话去掉；2026-12-02 齿轮回来了，里面是“认同一个视频用哪个 Agent”（settings.js）
    assert.deepEqual(await b.run(`[!!document.getElementById('gear'), document.getElementById('gear').previousElementSibling?.id === 'modes', !!document.getElementById('model')]`), [true, true, false], '齿轮紧跟在页面切换那一排后面；旧版自动接话的模型选择没回来');
    // 齿轮那一格和文字标签一样高、底边齐
    await b.run(`(() => { const m = document.getElementById('modes'); m.innerHTML = '<button type="button" role="tab" aria-selected="true">直播</button><button type="button" role="tab" aria-selected="false">剪辑</button>'; m.hidden = false; })()`);
    await b.run(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);   // 换了标签以后排一遍版（量尺寸时浏览器本来就会排，过两帧是让跟着尺寸变的回调也跑完）
    const tabs = await b.run(`(() => { const t = document.querySelector('#modes button').getBoundingClientRect(), g = document.getElementById('gear').getBoundingClientRect(); return [Math.round(g.height - t.height), Math.round(g.bottom - t.bottom)]; })()`);
    assert.deepEqual(tabs, [0, 0], `齿轮和标签一样高、底边齐：${JSON.stringify(tabs)}`);
    await b.run(`(() => { const m = document.getElementById('modes'); m.replaceChildren(); m.hidden = true; })()`);
    assert.equal(await b.run(`document.querySelector('.zone [data-do="next"]')`), null, '话题热区里没有「下一条」');
    assert.deepEqual(b.errors, [], '页面脚本不该抛错');
    // 横屏时下面两栏中间那条线只在两栏之间分宽度，预览（两栏加起来）不变；窗口高了预览照旧 16:9
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
    await b.run(`events.close(); obs = { ...obs, connected: true, wide: true }; paintCamera()`); await still(b, '换成横屏');   // 先断开状态推送：不让服务推来的状态把手设的横屏刷回去
    const measure = () => b.run(`(() => { const g = s => document.querySelector(s).getBoundingClientRect(), sc = g('.screen'), bar = document.querySelector('.split[data-col="mid"]').getBoundingClientRect(); return { w: Math.round(sc.width), ratio: Math.round(sc.width / sc.height * 100) / 100, sum: Math.round(g('.stage').width + g('.ops').width), left: Math.round(g('.ops').width), x: bar.left + bar.width / 2, y: bar.top + 120 }; })()`);
    const m0 = await measure();
    await b.drag(m0.x, m0.y, 60);
    const m1 = await measure();
    assert.ok(m0.ratio === 1.78 && m1.ratio === 1.78 && m1.w === m0.w && Math.abs(m1.sum - m0.sum) <= 1 && m1.left > m0.left + 40, `高窗口里还是 16:9；拖中线只改两栏比例、预览宽不变：${JSON.stringify([m0, m1])}`);
    // 横屏时拖右边那条线：两栏按原来的比例一起变，预览跟着变宽
    const rbar = await b.run(`(() => { const r = document.querySelector('.split[data-col="left"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 300 }; })()`);
    const before = await b.run(`(() => { const g = s => document.querySelector(s).getBoundingClientRect(); return { l: g('.stage').width, m: g('.ops').width, w: g('.screen').width }; })()`);
    await b.drag(rbar.x, rbar.y, 120);
    const after = await b.run(`(() => { const g = s => document.querySelector(s).getBoundingClientRect(), sc = g('.screen'); return { l: g('.stage').width, m: g('.ops').width, w: sc.width, ratio: Math.round(sc.width / sc.height * 100) / 100 }; })()`);
    assert.ok(Math.abs(after.l / after.m - before.l / before.m) < .03 && after.l + after.m > before.l + before.m + 100 && after.w > before.w + 80 && after.ratio === 1.78, `两栏按比例一起变宽、预览跟着变宽、还是 16:9：${JSON.stringify([before, after])}`);
    await b.run(`localStorage.removeItem('cupcat.studio.columns'); document.documentElement.style.removeProperty('--left'); document.documentElement.style.removeProperty('--mid'); obs = { ...obs, wide: false }; paintCamera()`);
  } finally { await b.close(); await site.done(); }
  const one = await serve({ cameras: [{ id: 'cam-1', name: '罗技 C925e' }] }), c = await browser();
  try {
    await c.open(one.url); await waitFor(async () => !(await c.run(`document.getElementById('lens').disabled`)));
    assert.deepEqual(await c.run(`(() => { const s = document.getElementById('lens'); return [s.hidden, s.disabled, [...s.options].map(o => o.textContent)]; })()`), [false, false, ['罗技 C925e']], '只有一个摄像头也出下拉');
  } finally { await c.close(); await one.done(); }
});

test('直播台：栏边不切东西——阴影、焦点框都不被左栏、中栏、信息流裁掉；摄像头控制台、「?」说明、横屏时也一样', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url);
    const states = {};
    states.平时 = await b.run(CLIP_SCAN);
    await waitFor(() => b.run(`!document.getElementById('lensbtn').disabled`), '摄像头控制台按钮就绪');
    await b.run(`document.getElementById('lensbtn').click()`); await waitFor(() => b.run(`!document.getElementById('console').hidden`), '摄像头控制台打开'); await still(b, '摄像头控制台'); states.摄像头控制台 = await b.run(CLIP_SCAN); await b.run(`document.body.click()`);
    await b.run(`document.querySelector('.push img[alt="B站"]').closest('li').querySelector('.helpbtn').click()`); await waitFor(() => b.run(`!!document.querySelector('.helppop:not([hidden])')`), '「?」说明打开'); await still(b, '「?」说明'); states.说明 = await b.run(CLIP_SCAN); await b.run(`document.body.click()`);
    await b.run(`events.close(); obs = { ...obs, connected: true, wide: true }; paintCamera()`); await still(b, '换成横屏'); states.横屏 = await b.run(CLIP_SCAN);
    assert.deepEqual(states, { 平时: [], 摄像头控制台: [], 说明: [], 横屏: [] });
    // 滤镜那几格：选中那一格的外框不压到上下左右相邻的格
    await b.run(`document.getElementById('lookbtn').click()`); await waitFor(() => b.run(`!document.getElementById('looks').hidden`), '滤镜格子打开'); await still(b, '滤镜格子'); states.滤镜 = await b.run(CLIP_SCAN);
    const overlap = await b.run(`(() => { const rows = [...document.querySelectorAll('.look')].filter(r => !r.hidden), px = v => parseFloat(v) || 0, out = []; for (const on of rows) { const cs = getComputedStyle(on); const ring = px(cs.outlineWidth) + px(cs.outlineOffset); for (const other of rows) { if (other === on) continue; const a = on.getBoundingClientRect(), b = other.getBoundingClientRect(); const side = a.top < b.bottom && b.top < a.bottom; const gap = side ? (b.left >= a.right ? b.left - (a.right + ring) : a.left - ring - b.right) : b.top >= a.bottom ? b.top - (a.bottom + ring) : a.top - ring - b.bottom; if (gap < 2) out.push(on.dataset.theme + '→' + other.dataset.theme + ' ' + Math.round(gap)); } } return out; })()`);
    assert.deepEqual([overlap, states.滤镜], [[], []], '选中的外框和相邻那一格之间至少留 2px；弹出的格子不被栏边切掉');
  } finally { await b.close(); await site.done(); }
});

// DJ 台只有一个框，只收粘贴进来的图片；预览上能一下撤下贴图。
test('DJ 台的框：贴图片显示在框里并直接上屏；图片链接、YouTube 链接在框下面显示并上屏；打字回车上屏；预览上出一个框，拖了挪位置、拖角改大小、双击回默认；框上的「撤下」一下撤；别的链接、视频文件、音频不收', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const { createDj } = await import('../live/dj.mjs');
  const djDir = await mkdtemp(path.join(tmpdir(), 'cupcat-ui-dj-'));
  const fetchImpl = async url => /oembed/.test(url) ? new Response(JSON.stringify({ title: '测试视频', author_name: '某频道' })) : new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'Content-Type': 'image/jpeg' } });   // 不真的连外网
  const site = await serve({ dj: options => createDj({ dir: djDir, fetchImpl, ...options }) }), b = await browser();
  try {
    await b.open(site.url);
    assert.deepEqual(await b.run(`[document.getElementById('djq').dataset.hold, document.getElementById('djpick').hidden, document.getElementById('stickbox').hidden]`), ['打字、粘贴图片或链接', true, true], '只有一个框，还没有预览；没贴图时预览上没有框');
    const paste = data => b.run(`(async () => { const dt = new DataTransfer(); ${data}; const box = document.getElementById('djq'); box.focus(); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    const until = async (expr, want) => settle(() => b.run(expr), v => v === want);
    await paste(`const cv = document.createElement('canvas'); cv.width = 64; cv.height = 48; cv.getContext('2d').fillRect(0, 0, 64, 48); dt.items.add(new File([await new Promise(r => cv.toBlob(r, 'image/png'))], '截图.png', { type: 'image/png' }))`);
    assert.equal(await until(`document.querySelectorAll('#djq img').length`, 1), 1, '贴进来的图就显示在框里');
    assert.equal(await until(`document.querySelector('#djnow .meta b')?.textContent`, '截图'), '截图', '贴进来就上屏，下面是正贴着的那一行');
    assert.ok(site.app.snapshot().dj.visual, '不用再点「上屏」');
    assert.equal(await b.run(`document.getElementById('djpick').hidden`), true, '图在框里，下面不再放一遍');
    // 预览上的框：拖里面挪、拖角改大小、双击回默认（竖屏默认在画面的 5%–95% 宽、16%–76% 高，和 wall.css 一样）
    assert.equal(await until(`document.getElementById('stickbox').hidden`, false), false, '上屏着：预览上出框');
    let sb, pv;
    await waitFor(async () => {
      sb = await b.run(box('#stickbox')); pv = await b.run(box('#preview'));
      return sb && pv && sb.h > 0 && Math.abs(sb.w / sb.h - 64 / 48) < .03;
    }, '等贴图载入后虚线框按图片比例收紧').catch(() => {});
    // 框照图的比例收紧：64×48 的图放进默认那一块，宽占满、上下居中
    assert.ok(Math.abs((sb.x - pv.x) / pv.w - .05) < .02 && Math.abs(sb.w / pv.w - .9) < .02 && Math.abs(sb.w / sb.h - 64 / 48) < .03 && Math.abs((sb.y + sb.h / 2 - pv.y) / pv.h - .46) < .02, `框就是图在画面上那一块：${JSON.stringify([sb, pv])}`);
    const drag = async (x0, y0, x1, y1) => { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 }); await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 }); for (let i = 1; i <= 5; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 5, y: y0 + (y1 - y0) * i / 5, button: 'left', buttons: 1 }); await b.run(`new Promise(r => requestAnimationFrame(r))`); } await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 }); };
    await drag(sb.x + sb.w / 2, sb.y + sb.h / 2, sb.x + sb.w / 2, sb.y + sb.h / 2 + pv.h * .1);
    // 拖的途中也在报，等到松手那一次的位置出来为止（最多 4 秒；机器忙的时候固定等 0.3 秒不够）
    let saved; const wantY = (sb.y - pv.y) / pv.h + .1;
    await waitFor(() => { saved = site.app.snapshot().settings.sticker?.tall; return saved && Math.abs(saved.y - wantY) < .02; });
    assert.ok(saved && Math.abs(saved.y - (sb.y - pv.y) / pv.h - .1) < .02 && Math.abs(saved.x - .05) < .02 && Math.abs(saved.w - .9) < .01 && Math.abs(saved.w / saved.h * 9 / 16 - 64 / 48) < .03, `往下拖了画面高的 10%，存的就是图那一块：${JSON.stringify(saved)}`);
    const sb2 = await b.run(box('#stickbox'));
    await drag(sb2.x + 2, sb2.y + 2, sb2.x + pv.w * .2, sb2.y + 2);   // 拖左上角往右：变窄，右边不动
    // 等到松手那一次的大小出来为止（机器忙的时候固定等 0.2 秒不够）
    await waitFor(() => { saved = site.app.snapshot().settings.sticker.tall; return saved.w < .8; });
    assert.ok(Math.abs(saved.x + saved.w - .95) < .02 && saved.w < .8 && saved.w > .6, `拖角改大小：${JSON.stringify(saved)}`);
    await b.run(`document.getElementById('stickbox').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor(() => site.app.snapshot().settings.sticker.tall === undefined, '双击以后存回默认').catch(() => {});
    assert.equal(site.app.snapshot().settings.sticker.tall, undefined, '双击回默认');
    // 贴图的「撤下」和屏上每条字的是同一个图标：在虚线框右上角，鼠标指到框上才出
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await waitFor(() => b.run(`getComputedStyle(document.getElementById('unsticker')).display === 'none'`), '鼠标移开，撤下图标收起').catch(() => {});
    assert.deepEqual(await b.run(`(() => { const x = document.getElementById('unsticker'), z = document.querySelector('.zone .ico') || x; return [x.parentElement.id, x.title, !!x.querySelector('svg'), x.textContent.trim(), x.className, getComputedStyle(x).display] })()`), ['stickbox', '撤下', true, '', 'ico', 'none'], '框上一个垃圾桶图标，平时不显示');
    const sbx = await b.run(box('#stickbox')); await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(sbx.x + sbx.w / 2), y: Math.round(sbx.y + sbx.h / 2) });
    assert.equal(await until(`getComputedStyle(document.getElementById('unsticker')).display`, 'grid'), 'grid', '鼠标指到框上才出');
    const btn = await b.run(box('#unsticker'));
    assert.ok(btn.right <= sbx.right + 1 && btn.x > sbx.x + sbx.w / 2 && Math.abs(btn.y + btn.h / 2 - sbx.y) < 6, `在框的右上角：${JSON.stringify([btn, sbx])}`);
    await b.run(`document.getElementById('unsticker').click()`);
    await waitFor(async () => !(site.app.snapshot().dj.visual));
    assert.equal(site.app.snapshot().dj.visual, null, '一下撤下');
    assert.equal(await until(`document.getElementById('stickbox').hidden`, true), true, '撤下以后框收起');
    // 复制来的 data:image 图也算图片本身
    await paste(`dt.setData('text/plain', 'data:image/png;base64,' + btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10)))`);
    assert.equal(await until(`document.querySelector('#djnow .meta b')?.textContent`, '贴进来的图片'), '贴进来的图片', 'data:image 拆成文件贴进来');
    for (const [what, data] of [['别的链接', `dt.setData('text/plain', 'https://example.com/page')`], ['音频', `dt.items.add(new File([new Uint8Array([1, 2])], '歌.mp3', { type: 'audio/mpeg' }))`], ['视频', `dt.items.add(new File([new Uint8Array([1, 2])], '片.mp4', { type: 'video/mp4' }))`]]) {
      await b.run(`document.getElementById('djnote').textContent = ''`); await paste(data);
      await waitFor(() => b.run(`document.getElementById('djnote').textContent`), `${what}贴进来以后框下面写出说明`);
      assert.equal(await b.run(`document.getElementById('djnote').textContent`), '只收图片、图片链接和 YouTube 链接', `${what}不收`);
    }
    // 图片链接：服务把图取回来，框里是这条链接，框下面显示这张图，直接上屏
    await paste(`dt.setData('text/plain', 'https://img.example/pics/leaf.jpg?w=800')`);
    assert.equal(await until(`document.querySelector('#djpick .meta b').textContent`, 'leaf'), 'leaf', '图片链接：下面显示这张图');
    assert.deepEqual(await b.run(`[document.getElementById('djq').textContent, document.getElementById('djpick').hidden, /^\\/dj\\/local-/.test(new URL(document.querySelector('#djview img').src).pathname)]`), ['https://img.example/pics/leaf.jpg?w=800', false, true]);
    assert.equal(await until(`document.querySelector('#djnow .meta b')?.textContent`, 'leaf'), 'leaf', '直接上屏');
    // 打字：回车上屏，叠在话题那一摞最后，框清空；Shift 加回车是换行，不上屏；贴进来的普通字只是进框，回车才上屏
    const type = async text => { await b.run(`document.getElementById('djq').focus()`); await b.send('Input.insertText', { text }); };
    await type('大家好');
    assert.deepEqual(await b.run(`[document.getElementById('djq').textContent, document.getElementById('djq').dataset.done || '']`), ['大家好', ''], '放过链接的框里再打字：先清掉上一样');
    // 上屏都走 djRoute：数它叫了几次。按键的处理是同步的，按键事件发完它要叫早就叫了
    await b.run(`window.routed = 0; window.routeWas = djRoute; djRoute = t => { routed++; return routeWas(t); }`);
    await b.enter(8);
    assert.equal(await b.run(`routed`), 0, 'Shift 加回车不上屏');
    assert.equal(site.app.snapshot().stack.length, 0, 'Shift 加回车不上屏');
    await b.run(`document.getElementById('djq').replaceChildren()`); await type('大家好');
    await b.enter();
    await waitFor(async () => site.app.snapshot().stack.length);
    assert.deepEqual(site.app.snapshot().stack.map(x => [x.kind, x.text]), [['host', '大家好']], '打的字回车上屏');
    assert.equal(await until(`document.getElementById('djq').textContent`, ''), '', '上屏以后框清空');
    await paste(`dt.setData('text/plain', '贴进来的一句话')`);
    assert.deepEqual([await b.run(`document.getElementById('djq').textContent`), await b.run(`routed`), site.app.snapshot().stack.length], ['贴进来的一句话', 1, 1], '贴进来的字先进框（粘贴是同步进框的，没叫上屏）');
    await b.enter();
    await waitFor(async () => site.app.snapshot().stack.length >= 2);
    assert.equal(site.app.snapshot().stack.at(-1).text, '贴进来的一句话');
    // YouTube
    await paste(`dt.setData('text/plain', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')`);
    assert.equal(await until(`document.querySelector('#djpick .meta b').textContent`, '测试视频'), '测试视频', '贴 YouTube 链接：底下出小图和标题');
    assert.deepEqual(await b.run(`[document.querySelector('#djpick .meta span').textContent, new URL(document.querySelector('#djview img').src).pathname + new URL(document.querySelector('#djview img').src).search, !!document.querySelector('#djview .tube-mark')]`), ['某频道', '/api/dj/thumb?v=dQw4w9WgXcQ', true], '封面走本机、带播放标');
    assert.equal(await until(`!!document.querySelector('#djnow .tube-bar input')`, true), true, '贴进来就上屏，正放着的那一行有进度条');
    assert.equal(site.app.snapshot().dj.visual.kind, 'youtube');
    await fetch(site.url.replace('/studio', '/api/control'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'dj', op: 'tick', vid: 'dQw4w9WgXcQ', t: 30, dur: 212, paused: false }) });
    assert.match(await until(`/^0:3\\d \\/ 3:32$/.test(document.querySelector('#djnow .tube-time').textContent)`, true) && await b.run(`document.querySelector('#djnow .tube-time').textContent`), /^0:3\d \/ 3:32$/, '前景报回来的进度：播到几秒 / 一共多长');
    await b.run(`(() => { const r = document.querySelector('#djnow .tube-bar input'); r.value = 150; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => site.app.snapshot().dj.visual.at === 150);
    assert.equal(site.app.snapshot().dj.visual.at, 150, '拖进度条：前景跳到 150 秒');
    await b.run(`document.querySelector('#djnow .tube-toggle').click()`);
    await waitFor(async () => site.app.snapshot().dj.visual.paused);
    assert.equal(site.app.snapshot().dj.visual.paused, true, '点暂停就停');
    assert.equal(await until(`document.querySelector('#djnow .tube-toggle').title`, '接着放'), '接着放', '暂停以后按钮变「接着放」');
    // 音量和停止
    assert.deepEqual(await b.run(`[document.querySelector('#djnow .tube-vol input').value, document.querySelector('#djnow .tube-volnum').textContent]`), ['15', '15'], '默认小音量');
    await b.run(`(() => { const r = document.querySelector('#djnow .tube-vol input'); r.value = 42; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
    await waitFor(async () => site.app.snapshot().dj.visual.volume === 42);
    assert.deepEqual([site.app.snapshot().dj.visual.volume, site.app.snapshot().dj.visual.paused], [42, true], '拖音量：直播画面跟着调，别的不动');
    assert.equal(await until(`document.querySelector('#djnow .tube-volnum').textContent`, '42'), '42');
    assert.deepEqual(await b.run(`(() => { const s = document.querySelector('#djnow .tools button.stop'), r = s.getBoundingClientRect(); return [s.textContent, document.getElementById('djgo').textContent, r.width > 40]; })()`), ['停止', '停止', true], '停止是写着字的按钮，不是小图标');
    await b.run(`document.querySelector('#djnow .tools button.stop').click()`);
    await waitFor(async () => !(site.app.snapshot().dj.visual));
    assert.equal(site.app.snapshot().dj.visual, null, '点「停止」就停');
    assert.equal(site.app.snapshot().dj.volume, 42, '音量记住了');
  } finally { await b.close(); await site.done(); await rm(djDir, { recursive: true, force: true }); }
});

// 直播间窗口：页面只管标签和位置，网页窗口是应用盖上来的。
test('信息流里的直播间标签：只在 Mac 应用里出现；点开把那一块的位置报给应用，切走叫应用收起；地址栏回车换地址、刷新', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url);
    assert.equal(await b.run(`document.getElementById('roomtabs').hidden`), true, '浏览器里打开没有直播间标签');
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.sent = []; window.webkit = { messageHandlers: { studio: { postMessage: m => sent.push(JSON.parse(JSON.stringify(m))) } } };` });
    await b.open(site.url);
    await waitFor(async () => await b.run(`sent.some(m => m.op === 'rooms')`));
    const rooms = await b.run(`sent.find(m => m.op === 'rooms').rooms`);
    assert.equal(rooms.map(r => r.platform).join(), 'douyin,bilibili,xiaohongshu,weixin', '页面一加载就告诉应用开哪几个直播间（YouTube、TikTok 不开）');
    assert.deepEqual(rooms.slice(0, 3).map(r => r.url), ['https://live.douyin.com/7654321', 'https://live.bilibili.com/1234567', 'https://www.xiaohongshu.com/'], '地址照主播资料（config/profile.json）开，没写的用平台首页');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#roomtabs button')].map(x => x.dataset.tab)`), ['room:douyin', 'room:bilibili', 'room:xiaohongshu', 'room:weixin']);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.push .head > :first-child')].map(i => i.alt || i.textContent).sort()`), ['B站', '小红书', '抖音', '视频号'].sort(), '平时 YouTube、TikTok 不列');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#where option')].map(o => o.value)`), ['', 'douyin', 'bilibili', 'xiaohongshu', 'weixin'], '信息流的平台筛选里也没有');
    await b.run(`document.querySelector('#roomtabs [data-tab="room:douyin"]').click()`);
    // 点开以后信息流列表收起、那一块变大，应用会再收到一次新位置：等报上去的就是那一块现在的位置
    await waitFor(() => b.run(`(() => { const m = sent.at(-1), r = document.getElementById('roomslot').getBoundingClientRect(); return m?.op === 'room' && m.platform === 'douyin' && document.getElementById('stream-list').hidden && JSON.stringify(m.rect) === JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }); })()`), '点了直播间标签，把那一块收好以后的位置报给应用');
    const got = await b.run(`(() => { const r = document.getElementById('roomslot').getBoundingClientRect(); return { last: sent.at(-1), r: [r.left, r.top, r.width, r.height].map(Math.round), list: document.getElementById('stream-list').hidden, box: document.getElementById('roombox').hidden }; })()`);
    assert.deepEqual(got.last, { op: 'room', platform: 'douyin', rect: { x: got.r[0], y: got.r[1], w: got.r[2], h: got.r[3] } }, '把那一块的位置报给应用');
    assert.ok(got.r[2] > 200 && got.r[3] > 300 && got.list && !got.box, `盖网页的那一块够大，信息流列表收起：${JSON.stringify(got)}`);
    await b.run(`cupcatRoomUrl('douyin', 'https://live.douyin.com/7654321')`);
    assert.equal(await b.run(`document.getElementById('roomurl').value`), 'https://live.douyin.com/7654321', '地址栏写着窗口开着的地址');
    await b.run(`(() => { const u = document.getElementById('roomurl'); u.focus(); u.value = 'https://live.douyin.com/1'; })()`); await b.enter();
    await b.run(`document.getElementById('roomreload').click()`);
    assert.deepEqual(await b.run(`sent.slice(-2)`), [{ op: 'go', platform: 'douyin', url: 'https://live.douyin.com/1' }, { op: 'reload', platform: 'douyin' }]);
    // 后退、回直播间
    await b.run(`document.getElementById('roomback').click(); document.getElementById('roomhome').click()`);
    assert.deepEqual(await b.run(`sent.slice(-2)`), [{ op: 'back', platform: 'douyin' }, { op: 'home', platform: 'douyin' }]);
    // 某个平台开始推流：只在刚开始推的那一下告诉应用（小红书这时去找这一场的直播间）
    await b.run(`events.close(); sent.length = 0; outputs = { xiaohongshu: { saved: true, state: 'connecting' }, bilibili: { saved: true, state: 'off' } }; noteAir(); outputs = { xiaohongshu: { saved: true, state: 'live' }, bilibili: { saved: true, state: 'off' } }; noteAir(); noteAir()`);
    assert.deepEqual(await b.run(`sent`), [{ op: 'onair', platform: 'xiaohongshu' }], '连上的那一下说一次，之后不重复');
    await b.run(`sent.length = 0; outputs = { xiaohongshu: { saved: true, state: 'off' } }; noteAir(); outputs = { xiaohongshu: { saved: true, state: 'live' } }; noteAir()`);
    assert.deepEqual(await b.run(`sent`), [{ op: 'onair', platform: 'xiaohongshu' }], '停了再推，再说一次');
    site.app.snapshot();
    await b.run(`document.querySelector('#tabs [data-tab="all"]').click()`);
    await waitFor(() => b.run(`sent.at(-1)?.op === 'room' && sent.at(-1).platform === ''`), '切回信息流，叫应用收起网页窗口').catch(() => {});
    assert.deepEqual(await b.run(`[sent.at(-1), document.getElementById('stream-list').hidden]`), [{ op: 'room', platform: '' }, false], '切回信息流：叫应用把网页窗口收到后面去');
  } finally { await b.close(); await site.done(); }
});

// 画笔
test('画笔：在预览上按住拖就画，笔迹送给服务、转到直播画面人前面那一层；能选颜色、粗细，撤一笔，关上调色板就全擦掉', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), c = await browser();
  try {
    await b.open(site.url);
    const base = site.url.replace('/studio', '');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `${base}/wall?front=1` });
    await waitFor(() => c.run(`typeof boot !== 'undefined' && !!boot && typeof ink === 'object'`).catch(() => false), '直播画面那一页载完、收到开场状态');
    assert.equal(await b.run(`document.getElementById('inkbar').hidden`), true, '平时没有工具条');
    await b.run(`document.getElementById('pen').click()`);
    assert.deepEqual(await b.run(`[document.getElementById('inkbar').hidden, document.body.classList.contains('inking'), getComputedStyle(document.getElementById('zones')).display, document.querySelectorAll('#inkcolors button').length, document.querySelectorAll('#inksizes button').length]`), [false, true, 'none', 6, 3], '按下笔：工具条出来，改字的热区收起');
    const barAt = await b.run(`(() => { const p = document.getElementById('pen').getBoundingClientRect(), r = document.getElementById('inkbar').getBoundingClientRect(); return { right: r.left >= p.right - 1, level: Math.abs((r.top + r.height / 2) - (p.top + p.height / 2)) < 4, inView: r.right <= innerWidth }; })()`);
    assert.deepEqual(barAt, { right: true, level: true, inView: true }, '颜色、粗细那一条从画笔往右打开，和画笔一样高');
    await b.run(`document.querySelectorAll('#inkcolors button')[2].click(); document.querySelectorAll('#inksizes button')[2].click()`);
    const pad = await b.run(box('#inkpad'));
    const stroke = async (x0, y0, x1, y1) => { await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pad.x + pad.w * x0, y: pad.y + pad.h * y0, button: 'left', clickCount: 1 }); for (let i = 1; i <= 8; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pad.x + pad.w * (x0 + (x1 - x0) * i / 8), y: pad.y + pad.h * (y0 + (y1 - y0) * i / 8), button: 'left' }); await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pad.x + pad.w * x1, y: pad.y + pad.h * y1, button: 'left', clickCount: 1 }); };
    await stroke(.2, .3, .8, .5);
    const lines = await settle(() => c.run(`ink.strokes.map(s => ({ color: s.color, size: s.size, points: s.points.length, first: s.points[0], last: s.points.at(-1) }))`), x => x?.[0]?.points >= 8);
    assert.equal(lines.length, 1, '直播画面那一层收到了一笔');
    assert.deepEqual([lines[0].color, lines[0].size], ['#ff5a4f', .024], '颜色、粗细照选的');
    assert.ok(Math.abs(lines[0].first[0] - .2) < .02 && Math.abs(lines[0].first[1] - .3) < .02 && Math.abs(lines[0].last[0] - .8) < .02 && Math.abs(lines[0].last[1] - .5) < .02, `坐标是画面的比例，和预览上画的位置一样：${JSON.stringify(lines[0])}`);
    assert.ok(await c.run(`(() => { const cv = document.getElementById('ink'), d = cv.getContext('2d').getImageData(Math.round(cv.width * .5), Math.round(cv.height * .4), 1, 1).data; return d[3] > 0; })()`), '直播画面那一层真的画上了');
    assert.equal(await b.run(`pad.strokes.length`), 1, '预览上也画着这一笔，没画重');
    await stroke(.3, .7, .6, .75);
    await waitFor(async () => (await c.run('ink.strokes.length')) >= 2);
    await b.run(`document.getElementById('inkundo').click()`);
    const both = async n => { await waitFor(async () => !(((await c.run('ink.strokes.length')) !== n || (await b.run('pad.strokes.length')) !== n))); return [await c.run('ink.strokes.length'), await b.run('pad.strokes.length')]; };   // 直播画面和直播台各收各的推送，先后差一点
    assert.deepEqual(await both(1), [1, 1], '撤一笔');
    assert.equal(await b.run(`document.getElementById('inkclear')`), null, '没有删除按钮');
    await b.escape();
    assert.deepEqual(await b.run(`[document.getElementById('inkbar').hidden, document.body.classList.contains('inking')]`), [true, false], 'Esc 退出画画');
    assert.deepEqual(await both(0), [0, 0], '关上调色板就全擦掉');
    await b.run(`document.getElementById('pen').click()`);
    await stroke(.2, .3, .8, .5);
    await waitFor(async () => (await c.run('ink.strokes.length')) >= 1);
    await b.run(`document.getElementById('pen').click()`);
    assert.deepEqual(await both(0), [0, 0], '再按一下笔关上，也全擦掉');
  } finally { await b.close(); await c.close(); await site.done(); }
});

// 特效盘和前景名牌：前景名牌可在预览上改字、终端风格、字大
test('名牌：终端风格、绿字、透明底、更高、字更大，最宽 92%，在预览上改字；听懂掌声和特效盘去掉了', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), c = await browser();
  try {
    await b.open(site.url);
    const base = site.url.replace('/studio', '');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `${base}/wall?front=1` });
    await waitFor(async () => (await c.run(`document.getElementById('plate')?.classList.contains('on')`).catch(() => false)));
    const plate = await c.run(`(() => { const p = document.getElementById('plate'), r = p.getBoundingClientRect(), t = document.getElementById('plate-text'); return { text: t.textContent, font: parseFloat(t.style.fontSize), color: getComputedStyle(t).color, bulbs: p.querySelectorAll('.bulbs i').length, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })()`);
    assert.equal(plate.text, '自媒体主播', '默认名牌');
    assert.equal(plate.bulbs, 0, '灯泡没了');
    assert.ok(Math.abs(plate.font - 540 * .064) < .5 && plate.color === 'rgb(77, 255, 145)', `字是画面宽的 6.4%、数字雨的绿：${JSON.stringify(plate)}`);
    assert.ok(Math.abs(plate.bottom - (960 * .93 - (plate.bottom - plate.top) / 2)) < 2 && plate.bottom - plate.top > 960 * .085 && plate.left > 0 && plate.right < 540 && Math.abs((plate.left + plate.right) / 2 - 270) < 2, `底边在 93% 高再往上半个名牌、居中、比原来高、不出界：${JSON.stringify(plate)}`);
    assert.equal(await c.run(`getComputedStyle(document.getElementById('plate-text'), '::after').content`), 'none', '名牌没有闪烁的光标');
    assert.equal(await c.run(`getComputedStyle(document.getElementById('plate')).backgroundColor`), 'rgba(0, 0, 0, 0)', '名牌底是透明的');
    const zone = await b.run(`(() => { const z = document.querySelector('.zone[data-where="plate"]'); return [parseFloat(z.style.top), parseFloat(z.style.height)]; })()`);
    assert.ok(Math.abs(zone[0] / 100 - plate.top / 960) < .02 && Math.abs((zone[0] + zone[1]) / 100 - plate.bottom / 960) < .02, `预览上名牌的热区照着新名牌摆：${zone}`);
    await b.run(`document.querySelector('.zone[data-where="plate"] [data-do="edit"]').click()`);
    assert.equal(await b.run(`document.getElementById('edit').value`), '自媒体主播', '改名牌：框里是现在的字');
    await b.run(`document.getElementById('edit').value = '主播夜谈'`); await b.enter();
    await waitFor(async () => (await c.run(`document.getElementById('plate-text').textContent`)) === '主播夜谈');
    assert.equal(await c.run(`document.getElementById('plate-text').textContent`), '主播夜谈', '回车就换上');
    assert.equal(site.app.snapshot().settings.plate, '主播夜谈', '跟着设置存盘');
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'plate', text: '自媒体主播的深夜读心术直播间欢迎各位' }) });
    await waitFor(async () => await c.run(`document.getElementById('plate-text').textContent.length > 10`));
    // 字体文件下完字宽会变、名牌再缩一遍（wall.js fitPlate）：等它缩到放得下
    await waitFor(() => c.run(`(() => { const r = document.getElementById('plate').getBoundingClientRect(); return r.width <= 540 * .92 + 1 && parseFloat(document.getElementById('plate-text').style.fontSize) < 540 * .064; })()`), '字多了名牌缩到放得下');
    const long = await c.run(`(() => { const r = document.getElementById('plate').getBoundingClientRect(); return { w: r.width, font: parseFloat(document.getElementById('plate-text').style.fontSize) }; })()`);
    assert.ok(long.w <= 540 * .92 + 1 && long.font < 540 * .064, `字多了：最宽 92%，字号缩小：${JSON.stringify(long)}`);
    // 滤镜：左栏一个「滤镜」按钮，点开是一格一格的图标，点一格就换，格子上的齿轮展开设置
    assert.deepEqual([await b.run(`document.getElementById('looks').hidden`), await b.run(`document.getElementById('lookname').textContent`)], [true, '黑客帝国'], '平时收着，按钮上写着现在用的是哪个');
    await b.run(`document.getElementById('lookbtn').click()`); await waitFor(() => b.run(`!document.getElementById('looks').hidden`), '滤镜格子打开');
    const pop = await b.run(`(() => { const r = document.getElementById('looks').getBoundingClientRect(); return { open: !document.getElementById('looks').hidden, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, expanded: document.getElementById('lookbtn').getAttribute('aria-expanded') }; })()`);
    assert.deepEqual(pop, { open: true, inside: true, expanded: 'true' }, '点开浮出格子，整块在窗口里面');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#looks .look')].map(r => r.dataset.theme + ':' + r.classList.contains('on'))`), ['matrix:true', 'board:false', 'mirror:false', 'night:false', 'noir:false', 'paper:false', 'retro:false', 'tv:false', 'clear:false'], '九格，默认黑客帝国，透明背景在最后');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#looks .look')].filter(r => !r.hidden).map(r => r.dataset.theme)`), ['matrix', 'board', 'clear'], '场景素材（assets/scenes/）没有的特效不列出来');
    assert.equal(await b.run(`[...document.querySelectorAll('#looks .look')].every(r => r.querySelector('svg.lookicon'))`), true, '每格一个图标（有截图时显示截图，见 look-shots.mjs）');
    assert.equal(await b.run(`document.querySelectorAll('.lookset:not([hidden])').length`), 0, '设置默认收着');
    await b.run(`document.querySelector('.look[data-theme="matrix"] .lookgear').click()`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.lookset')].map(x => x.hidden)`), [false, true, true, true, true, true, true, true, true], '点齿轮展开这一个');
    assert.ok((await b.run(`document.querySelector('.lookset[data-theme="matrix"]').textContent`)).includes('数字雨多亮'), '黑客帝国的设置里能调数字雨多亮');
    await b.run(`document.querySelector('.look[data-theme="board"] .lookgear').click()`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.lookset')].map(x => x.hidden)`), [true, false, true, true, true, true, true, true, true], '一次只开一个');
    await b.run(`document.querySelector('.look[data-theme="board"] .lookpick').click()`);
    await waitFor(async () => site.app.snapshot().settings.theme === 'board');
    assert.equal(site.app.snapshot().settings.theme, 'board', '点那一格就换特效');
    await waitFor(async () => (await b.run(`document.getElementById('lookname').textContent`)) === '博主小讲堂');
    assert.equal(await b.run(`document.getElementById('lookname').textContent`), '博主小讲堂', '按钮上跟着写新的');
    await b.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    assert.equal(await b.run(`document.getElementById('looks').hidden`), true, '按 Esc 收起');
    // 透明背景：点那一格先弹确认框，「先不换」不换，「露出背景」才换
    await b.run(`document.getElementById('lookbtn').click()`); await waitFor(() => b.run(`!document.getElementById('looks').hidden`), '滤镜格子打开');
    await b.run(`document.querySelector('.look[data-theme="clear"] .lookpick').click()`); await waitFor(() => b.run(`!document.getElementById('clearbox').hidden`), '弹出透明背景的确认框');
    assert.deepEqual([await b.run(`document.getElementById('clearbox').hidden`), await b.run(`document.activeElement.id`), site.app.snapshot().settings.theme], [false, 'clearno', 'board'], '点透明背景：先弹框（停在「先不换」），特效没换');
    await b.run(`document.getElementById('clearno').click()`); await waitFor(() => b.run(`document.getElementById('clearbox').hidden`), '「先不换」框收起');   // 「先不换」不发请求、当场收起
    assert.deepEqual([await b.run(`document.getElementById('clearbox').hidden`), site.app.snapshot().settings.theme], [true, 'board'], '「先不换」：框收起，还是原来的');
    await b.run(`document.getElementById('lookbtn').click()`); await waitFor(() => b.run(`!document.getElementById('looks').hidden`), '滤镜格子打开');
    await b.run(`document.querySelector('.look[data-theme="clear"] .lookpick').click()`); await waitFor(() => b.run(`!document.getElementById('clearbox').hidden`), '弹出透明背景的确认框');
    await b.run(`document.getElementById('clearyes').click()`);
    await waitFor(async () => site.app.snapshot().settings.theme === 'clear');
    assert.equal(site.app.snapshot().settings.theme, 'clear', '「露出背景」才换成透明背景');
    await waitFor(async () => await c.run(`document.body.classList.contains('clear')`));
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'topic', text: '透明背景上的话题' }) });
    await waitFor(async () => await c.run(`document.getElementById('topic').textContent.includes('透明背景上的话题')`));
    const clear = await c.run(`(() => { const t = document.getElementById('topic'), p = document.getElementById('plate'), ts = getComputedStyle(t), r = t.getBoundingClientRect(), q = p.getBoundingClientRect(); return { shown: ts.display !== 'none', color: ts.color, shadow: ts.textShadow.split('rgb(0, 0, 0)').length - 1 >= 3 && ts.textShadow.split('rgb').length - 1 >= 5, plateWide: q.width / innerWidth <= .751, top: r.bottom / innerHeight, plateTop: q.bottom / innerHeight, plateBg: getComputedStyle(p).backgroundImage, below: q.top >= r.bottom, align: ts.textAlign, wide: Math.round(r.width / innerWidth * 100) }; })()`);
    assert.deepEqual(clear, { shown: true, color: 'rgb(255, 255, 255)', shadow: true, top: clear.top, plateTop: clear.plateTop, plateBg: 'none', below: true, align: 'left', wide: 80, plateWide: true }, `透明背景：前景层写话题，白字黑影、左对齐、宽 80%；名牌没有底板、在话题下面：${JSON.stringify(clear)}`);
    assert.ok(clear.top < .3 && clear.plateTop > .8 && clear.plateTop < .92, `话题在画面上方，名牌在画面下面、比贴底高一点：${JSON.stringify(clear)}`);
    // 名牌照生图那张的样子用字叠出来、随时能改：行楷、金边、深红字面、奶白边
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'plate', text: '改过的名牌' }) });
    await waitFor(async () => (await c.run(`document.getElementById('plate-text').textContent`)) === '改过的名牌');
    const ink = await c.run(`(() => { const t = document.getElementById('plate-text'), s = getComputedStyle(t); return { text: t.textContent, font: s.fontFamily.split(',')[0], weight: s.fontWeight, color: s.color, shadow: (s.textShadow.match(/rgba?\\(/g) || []).length, after: getComputedStyle(t, '::after').content, shine: getComputedStyle(t, '::after').animationName + ' ' + getComputedStyle(t, '::after').animationDuration, tilt: s.transform }; })()`);
    assert.deepEqual(ink, { text: '改过的名牌', font: 'CupcatLantinghei', weight: '400', color: 'rgb(255, 210, 63)', shadow: 7, after: '"改过的名牌"', shine: 'plate-shine 3s', tilt: 'none' }, `名牌：可改的兰亭黑特粗，黄字黑影，不立体：${JSON.stringify(ink)}`);
    // 名牌多行：按回车分的行照原样，不自动折行，高度不限、往上长
    const plateLines = async said => {
      await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'plate', text: said }) });
      await waitFor(async () => (await c.run(`document.getElementById('plate-text').textContent`)) === said);
      return c.run(`(() => { const t = document.getElementById('plate-text'), p = document.getElementById('plate'), s = parseFloat(getComputedStyle(t).fontSize), a = t.getBoundingClientRect(), b = p.getBoundingClientRect(); return { lines: Math.round(t.offsetHeight / (s * 1.2)), size: s, wide: a.width / innerWidth, sits: Math.abs(a.bottom - b.bottom) < 2 }; })()`);
    };
    const one = await plateLines('自媒体主播'), three = await plateLines('自媒体主播\n大厂牛马\n聊职场'), stretched = await plateLines('一行很长很长很长很长很长很长很长很长的名牌');
    assert.ok(three.lines === 3 && three.size === one.size && three.sits && three.wide <= .751, `三行照原样、字不因为高度变小、底边贴着名牌那一块往上长：${JSON.stringify([one, three])}`);
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'plate', text: '名'.repeat(70) }) });
    assert.equal(site.app.snapshot().settings.plate.length, 60, '名牌最多 60 个字');
    await plateLines('自媒体主播');   // 写回短的，后面量别的特效的名牌宽度
    assert.ok(stretched.lines === 1 && stretched.wide <= .751 && stretched.size < one.size, `没按回车的长名牌不折行，只缩字：${JSON.stringify(stretched)}`);
    assert.equal(await c.run(`getComputedStyle(document.getElementById('topic')).fontFamily.split(',')[0]`), 'CupcatHannotate', '话题用手札体粗');
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'write', where: 'topic', text: '' }) });
    await c.hold();
    await c.run(`show('还有平台的标吗', 'bilibili', '网友：')`);
    assert.equal(await c.run(`document.querySelector('#topic .from img')`), null, '不放平台的标');
    // 网友名字固定大小、话题字最大画面宽的 6.6%，字多了缩小
    const sizes = async said => { await c.run(`show(${JSON.stringify(said)}, 'bilibili', '网友：')`); return c.run(`[parseFloat(getComputedStyle(document.querySelector('#topic .from')).fontSize), parseFloat(getComputedStyle(document.querySelector('#topic .said')).fontSize), innerWidth, Math.min(innerWidth, innerHeight)]`); };
    const brief = await sizes('短的'), lengthy = await sizes('很长的一段话'.repeat(14));
    assert.ok(Math.abs(brief[0] - brief[3] * .044) < 1 && brief[0] === lengthy[0], `名字固定大小：${brief} ${lengthy}`);
    // 字是定好的大小（一行 12 个字，约画面宽的 6.6%），字多了不再缩，往下长（透明背景也不缩字，叠几条都看得见）
    assert.ok(brief[1] <= brief[2] * .066 + 1 && lengthy[1] === brief[1], `话题字约 6.6%，字多了也不缩：${brief} ${lengthy}`);
    // 用户名按平台上色、翩翩体粗
    const named = {};
    for (const p of ['xiaohongshu', 'bilibili', 'weixin', 'douyin']) { await c.run(`show('颜色 ${p}', '${p}', '某人：')`); named[p] = await c.run(`(() => { const s = getComputedStyle(document.querySelector('#topic .from')); return [s.color, s.fontFamily.split(',')[0], s.textShadow.includes('rgb(255, 255, 255)')]; })()`); }
    assert.deepEqual(named, { xiaohongshu: ['rgb(255, 122, 140)', 'CupcatHanzipen', false], bilibili: ['rgb(111, 211, 255)', 'CupcatHanzipen', false], weixin: ['rgb(255, 210, 63)', 'CupcatHanzipen', false], douyin: ['rgb(0, 0, 0)', 'CupcatHanzipen', true] }, `用户名颜色：${JSON.stringify(named)}`);
    await c.release();
    await b.run(`document.getElementById('lookbtn').click()`); await waitFor(() => b.run(`!document.getElementById('looks').hidden`), '滤镜格子打开');
    await b.run(`document.querySelector('.look[data-theme="board"] .lookpick').click()`);
    await waitFor(async () => site.app.snapshot().settings.theme === 'board');
    await waitFor(async () => await c.run(`document.body.classList.contains('board')`));
    assert.equal(await c.run(`getComputedStyle(document.getElementById('topic')).display`), 'none', '换回别的：前景层不再写话题');
    await waitFor(async () => await c.run(`document.body.classList.contains('board')`));
    const metal = await c.run(`(() => { const p = getComputedStyle(document.getElementById('plate')), t = getComputedStyle(document.getElementById('plate-text')); return { bg: p.backgroundImage, color: t.color, font: t.fontFamily, width: document.getElementById('plate').getBoundingClientRect().width }; })()`);
    assert.ok(/repeating-linear-gradient/.test(metal.bg) && metal.color === 'rgb(74, 54, 18)' && /Songti/.test(metal.font), `博主小讲堂的名牌是金属铭牌：拉丝、刻进去的宋体字：${JSON.stringify(metal)}`);
    assert.ok(metal.width <= 540 * .8 + 1, `金属铭牌最宽占画面 80%：${metal.width}`);
    await waitFor(async () => await b.run(`document.querySelector('.look[data-theme="board"]').classList.contains('on')`));
    assert.equal(await b.run(`document.querySelector('.look[data-theme="board"]').classList.contains('on')`), true, '选中的那格亮起来');
    assert.equal(await b.run(`document.querySelectorAll('.fxboard, #fxgrid, .fx-tile').length`), 0, '特效盘去掉了');
    assert.equal(await c.run(`document.getElementById('fx')`), null);
    assert.equal((await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'effect', name: 'clap' }) })).status, 400);
  } finally { await b.close(); await c.close(); await site.done(); }
});

// 房间管理
test('信息流里点「管理」→「禁言」→ 再点确认：服务记一条指令，那个平台的直播间页面来领、做完报回来，名字后面写结果', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url);
    const base = site.url.replace('/studio', ''), source = body => fetch(`${base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: true, platform: 'bilibili', room: { id: '1234567', title: '间' }, ...body }) }).then(r => r.json());
    await source({ messages: [{ externalId: 'b1', uid: '42', author: '捣乱的', text: '刷屏刷屏', kind: 'chat' }] });
    await waitFor(async () => await b.run(`!!document.querySelector('#stream-list li.chat .mod')`));
    await b.run(`document.querySelector('#stream-list li.chat .mod').click()`);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#stream-list li.chat .mod-act')].map(x => x.textContent)`), ['禁言', '踢出']);
    await b.run(`document.querySelector('#stream-list li.chat .mod-act.mute').click()`);
    assert.equal(await b.run(`document.querySelector('#stream-list li.chat .mod-act.mute').textContent`), '确认禁言', '点一次只是待确认');
    assert.equal(site.app.snapshot().orders.length, 0, '还没确认：什么都不做');
    await b.run(`document.querySelector('#stream-list li.chat .mod-act.mute').click()`);
    await waitFor(async () => site.app.snapshot().orders.length);
    assert.deepEqual(site.app.snapshot().orders.map(o => [o.act, o.platform, o.author, o.state]), [['mute', 'bilibili', '捣乱的', 'waiting']]);
    const got = await source({ messages: [] });
    assert.deepEqual(got.orders, [{ id: site.app.snapshot().orders[0].id, act: 'mute', author: '捣乱的', uid: '42' }], 'B站直播间页面报到时领走');
    assert.deepEqual((await source({ messages: [] })).orders, [], '领过的不再给');
    await source({ messages: [], done: [{ id: got.orders[0].id, ok: true }] });
    assert.equal(site.app.snapshot().orders[0].state, 'done');
    await waitFor(async () => (await b.run(`document.querySelector('#stream-list li.chat .mod-state')?.textContent || ''`)) === '已禁言');
    assert.equal(await b.run(`document.querySelector('#stream-list li.chat .mod-state').textContent`), '已禁言', '名字后面写结果');
    // 别的平台的页面领不走；没成的原因照写
    const ref = site.app.state().audience.at(-1).ref;
    await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'manage', act: 'kick', id: ref }) });
    const other = await fetch(`${base}/api/source`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ reader: 'dom', visible: true, platform: 'xiaohongshu', room: { id: 'x1', title: '间' }, messages: [] }) }).then(r => r.json());
    assert.deepEqual(other.orders, [], '小红书的页面领不走 B站的指令');
    const kick = await source({ messages: [] });
    await source({ messages: [], done: [{ id: kick.orders[0].id, ok: false, reason: '点开以后没有「踢出」按钮' }] });
    assert.deepEqual([site.app.snapshot().orders.at(-1).state, site.app.snapshot().orders.at(-1).reason], ['failed', '点开以后没有「踢出」按钮']);
    assert.equal((await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'manage', act: 'mute', id: 'nope' }) })).status, 400, '只认信息流里真有的发言');
  } finally { await b.close(); await site.done(); }
});

test('顶栏警告：没问题时不在；读数出了问题就亮在顶栏最右端，点开写着出了什么事、怎么办；「去登录」换到那个平台；点外面、按 Esc 收起；开设置时让开', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url);
    assert.deepEqual(await b.run(`[!!document.getElementById('warn'), document.getElementById('warn').hidden, document.getElementById('gear').nextElementSibling.id]`), [true, true, 'warn']);
    const problems = [
      { id: 'douyin:login', platform: 'douyin', name: '抖音', kind: 'login', title: '抖音登录失效了', what: '刷新数据时抖音后台跳到了登录页，这次没读到新数据，页面上还是上一次读到的。', fix: '打开抖音后台重新登录，登好以后回到列表点「刷新数据」。', action: 'open' },
      { id: 'youtube:auth', platform: 'youtube', name: 'YouTube', kind: 'auth', title: 'YouTube授权失效了', what: '用官方接口读YouTube的数据被拒绝了（invalid_grant）。', fix: '在主浏览器里打开下面的地址，在授权页上点「允许」，然后回到列表点「刷新数据」。', action: 'copy', url: 'http://127.0.0.1:4319/api/youtube/auth' },
    ];
    await b.run(`(async () => { const f = window.fetch; window.__problems = ${JSON.stringify(problems)}; window.fetch = (u, ...a) => String(u).includes('/api/problems') ? Promise.resolve(new Response(JSON.stringify({ problems: window.__problems }))) : f(u, ...a); await window.cupcatProblems(); })()`);
    assert.deepEqual(await b.run(`[document.getElementById('warn').hidden, document.querySelector('#warn b').textContent, document.getElementById('warnpanel').hidden]`), [false, '2', true]);
    const at = await b.run(`(() => { const w = document.getElementById('warn').getBoundingClientRect(), g = document.getElementById('gear').getBoundingClientRect(), bar = document.querySelector('.bar').getBoundingClientRect(); return { after: w.left >= g.right - 1, right: Math.round((document.querySelector('.bar > .gear.refresh')?.getBoundingClientRect().left ?? bar.right) - w.right), level: Math.round(w.bottom - g.bottom), inside: w.right <= bar.right, h: Math.round(w.height - g.height) }; })()`);
    assert.ok(at.after && at.inside && at.right <= 40 && at.level === 0 && at.h === 0, `警告在顶栏最右端（刷新键左边）、和齿轮一样高：${JSON.stringify(at)}`);

    await b.run(`document.getElementById('warn').click()`);
    const card = await b.run(`(() => { const p = document.getElementById('warnpanel'), r = p.getBoundingClientRect(), w = document.getElementById('warn').getBoundingClientRect(); return { hidden: p.hidden, items: [...p.querySelectorAll('.warnitem')].map(i => [i.querySelector('h3').textContent, i.querySelectorAll('p').length, i.querySelector('button').textContent, i.querySelector('code')?.textContent || '']), below: r.top >= w.bottom, in: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, top: document.elementFromPoint(r.left + 30, r.top + 30)?.closest('#warnpanel') != null }; })()`);
    assert.deepEqual(card.items, [['抖音登录失效了', 2, '去登录', ''], ['YouTube授权失效了', 2, '复制地址', 'http://127.0.0.1:4319/api/youtube/auth']]);
    assert.ok(!card.hidden && card.below && card.in && card.top, `卡片开在按钮下面、整张在屏幕里、没被别的盖住：${JSON.stringify(card)}`);

    await b.escape();
    assert.equal(await b.run(`document.getElementById('warnpanel').hidden`), true, 'Esc 收起');
    await b.run(`document.getElementById('warn').click()`);
    await b.run(`document.getElementById('gear').click()`);
    assert.equal(await b.run(`document.getElementById('warnpanel').hidden`), true, '开设置时卡片让开');
    await b.run(`window.cupcatCloseSettings(); document.getElementById('warn').click()`);
    await b.run(`window.cupcatAccountsTab = p => { window.__went = p; }; document.querySelector('#warnpanel .warnitem button').click()`);
    assert.deepEqual(await b.run(`[window.__went, document.getElementById('warnpanel').hidden, localStorage.getItem('cupcat-open-account').split('|')[0]]`), ['douyin', true, 'douyin']);

    await b.run(`(async () => { window.__problems = []; await window.cupcatProblems(); })()`);
    assert.equal(await b.run(`document.getElementById('warn').hidden`), true, '问题没了，警告也没了');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('设置「平台」：直播那一格选关、虚拟摄像头、推流码，选了就存；直播台那一行跟着变（推流码有钥匙，虚拟摄像头没有）', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url, 1512, 950, `document.readyState === 'complete' && !!document.querySelector('.push li')`);
    const keyOf = name => b.run(`!!document.querySelector('.push img[alt="${name}"]').closest('li').querySelector('.keybtn')`);
    assert.equal(await keyOf('抖音'), false, '抖音默认走虚拟摄像头，没有钥匙');
    await b.run(`document.getElementById('gear').click(); [...document.querySelectorAll('.setnav button')].find(x => x.textContent === '平台').click()`);
    const cell = `[...document.querySelectorAll('.platrow')].find(r => r.textContent.includes('抖音')).querySelector('.platlive')`;
    const pressed = () => b.run(`[...${cell}.querySelectorAll('button')].map(x => [x.textContent, x.getAttribute('aria-pressed')])`);
    let now = [];
    if (!now.length) now = await waitFor(async () => { const x = await pressed(); return x.length && x; });
    assert.deepEqual(now, [['关', 'false'], ['虚拟摄像头', 'true'], ['推流码', 'false']], '直播一格三选一，抖音默认虚拟摄像头');
    await b.run(`[...${cell}.querySelectorAll('button')].find(x => x.textContent === '推流码').click()`);
    let saved = null;
    await waitFor(async () => { saved = await fetch(site.url.replace(/\/studio$/, '/api/platforms')).then(r => r.json()); return saved.liveMode.douyin === 'key'; });
    assert.equal(saved.liveMode.douyin, 'key', '选了推流码就存下来');
    assert.ok(saved.live.includes('douyin'), '直播还开着');
    // 服务存上了不等于页面知道存上了：页面拿到回话才记下「平台改过」（settings.js store，同时写 cupcat-platforms），之后关上才重新加载
    await waitFor(() => b.run(`!!localStorage.getItem('cupcat-platforms')`), '页面拿到存好的回话');
    // 关上设置页面重新加载，抖音那一行换成推流码的样子
    await b.run(`document.getElementById('gear').click()`);
    let key = false;
    if (!key) key = await waitFor(() => keyOf('抖音'));
    assert.equal(key, true, '抖音那一行有了推流码钥匙');
  } finally { await b.close(); await site.done(); }
});

test('设置页（/settings）是单页且平台信息只读；直播页（/live）整页是电脑直播台，直播记录是单独一页', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `const realFetch = window.fetch.bind(window); window.fetch = (url, opts) => new URL(url, location.href).pathname === '/api/connections' ? Promise.resolve(new Response(JSON.stringify({ list: [{ id: 'douyin', connected: true }, { id: 'bilibili', connected: false }] }), { headers: { 'Content-Type': 'application/json' } })) : realFetch(url, opts);` });
    await fetch(`${base}/api/platforms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ accounts: { douyin: { name: '测试号', handle: 'tester', home: 'https://www.douyin.com/user/demo' } }, rooms: { douyin: 'https://live.douyin.com/123456' } }),
    });
    await b.open(`${base}/settings`, 1280, 900, `document.querySelectorAll('.plat').length >= 13`);
    await waitFor(async () => !(await b.run(`document.querySelectorAll('.conn-state').length < 2`)));
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.conn-state')].slice(0, 2).map(x => x.textContent)`), ['已登录', '未登录'], '登录状态来自平台连接清单');
    assert.equal(await b.run(`document.querySelectorAll('.setnav, nav').length`), 0, '单页没有左栏 tab');
    assert.equal(await b.run(`document.querySelectorAll('input').length`), 0, '平台账号信息只读，没有手工输入框');
    const names = await b.run(`[...document.querySelectorAll('.plat .pname b')].map(x => x.textContent)`);
    assert.deepEqual(names, ['抖音', 'B站', '小红书', '视频号', 'YouTube', 'TikTok', 'Instagram', '微博', 'X', 'Reddit', 'itch.io', 'GitHub', 'Hacker News']);
    assert.equal(await b.run(`document.body.textContent.includes('自媒体')`), false, '不出现自媒体');
    assert.equal(await b.run(`document.body.textContent.includes('https://www.douyin.com/user/demo')`), false, '主页不铺长链接文字');
    assert.equal(await b.run(`document.body.textContent.includes('https://live.douyin.com/123456')`), false, '直播间不铺长链接文字');
    assert.equal(await b.run(`[...document.querySelectorAll('.meta a')].some(a => a.textContent === '主页' && a.href === 'https://www.douyin.com/user/demo')`), true, '主页显示为超链接');
    assert.equal(await b.run(`document.querySelectorAll('.meta .cpbtn').length`), 1, '主页有复制按钮');
    assert.deepEqual(await b.run(`[document.querySelectorAll('.plive').length, [...document.querySelectorAll('.meta a')].some(a => a.textContent === '直播间'), [...document.querySelectorAll('h2')].map(x => x.textContent)]`), [0, false, ['备份', '平台']], '自媒体的设置里没有直播那几样');

    // 直播的设置（直播对话「系统 › 设置」）：只列能直播的平台，各自怎么直播、直播间；没有备份、账号和发布
    await b.open(`${base}/settings?scope=live`, 1280, 900, `document.querySelectorAll('.plat').length >= 2`);
    const liveSet = await b.run(`({ h: [...document.querySelectorAll('h2')].map(x => x.textContent), names: [...document.querySelectorAll('.plat .pname b')].map(x => x.textContent), segs: [...document.querySelectorAll('.plat')].every(p => [...p.querySelectorAll('.plive .seg button')].map(x => x.textContent).join() === '关,虚拟摄像头,推流码'), pub: document.querySelectorAll('.ppub').length, room: [...document.querySelectorAll('.meta a')].some(a => a.textContent === '直播间' && a.href === 'https://live.douyin.com/123456'), home: [...document.querySelectorAll('.meta a')].some(a => a.textContent === '主页'), long: document.body.textContent.includes('https://live.douyin.com/123456'), inputs: document.querySelectorAll('input').length })`);
    assert.deepEqual({ ...liveSet, names: liveSet.names.slice(0, 2) }, { h: ['直播平台'], names: ['抖音', 'B站'], segs: true, pub: 0, room: true, home: false, long: false, inputs: 0 });
    assert.ok(liveSet.names.length < 13 && !liveSet.names.includes('GitHub'), `只列能直播的平台：${liveSet.names}`);
    await b.run(`[...document.querySelector('.plat .plive .seg').querySelectorAll('button')].find(x => x.textContent === '虚拟摄像头').click()`);
    await waitFor(async () => await b.run(`document.querySelector('.plat .plive .seg button[aria-pressed=true]')?.textContent`) === '虚拟摄像头');
    // 按钮亮了不一定已经存上：等服务那边存上
    let saved = null;
    await waitFor(async () => (saved = await (await fetch(`${base}/api/platforms`)).json()).liveMode?.douyin === 'cam', '服务存上虚拟摄像头').catch(() => {});
    assert.deepEqual([saved.live.includes('douyin'), saved.liveMode?.douyin], [true, 'cam'], '在直播的设置里选了就存');

    await b.open(`${base}/live`, 1280, 900, `!!document.querySelector('#frames iframe')`);
    assert.deepEqual(await b.run(`[document.querySelectorAll('#tabs, nav, [role=tab]').length, document.querySelectorAll('#frames iframe').length, new URL(document.querySelector('#frames iframe').src).pathname]`), [0, 1, '/studio'], '直播页没有标签栏，整页是电脑直播台');
    await waitFor(async () => await b.run(`document.querySelector('#frames iframe')?.contentDocument?.querySelector('.bar')`));
    assert.equal(await b.run(`getComputedStyle(document.querySelector('#frames iframe').contentDocument.querySelector('.bar')).display`), 'flex', '独立直播台保留页眉');
    await b.run(`document.querySelector('#frames iframe').contentDocument.documentElement.dataset.cupcat = '1'`);
    assert.equal(await b.run(`getComputedStyle(document.querySelector('#frames iframe').contentDocument.querySelector('.bar')).display`), 'none', '嵌入式直播子页去掉多余页眉');
    assert.equal(await b.run(`(() => { const f = document.querySelector('#frames iframe').getBoundingClientRect(); return f.top === 0 && Math.abs(f.height - innerHeight) < 1; })()`), true, '直播台顶到这一页最上面');
    // 直播记录是自媒体对话自己的页签，单独一页
    await b.open(`${base}/lives`, 1280, 900, `!!document.getElementById('livelist')`);
    assert.equal(await b.run(`!!document.getElementById('livefeed') && !!document.getElementById('livedetail')`), true);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

// 直播记录「提取口播」里点「剪这条」：服务开好项目后（回的是剪辑清单里的编号，见 clips.test.mjs），让应用跳到剪辑、打开这个项目
test('直播记录「剪这条」：开好项目就让应用跳到剪辑、点名打开它', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const rec = { id: 'L1', start: Date.now() - 3600e3, end: Date.now() - 60e3, platforms: ['douyin'], items: [], host: [], recordings: [{ name: 'a.mp4' }], summary: { minutes: 59, comments: 0, people: 0, gifts: 0 } };
  const fake = { '/api/lives': { lives: [{ id: 'L1', start: rec.start, comments: 0, gifts: 0 }] }, '/api/lives/L1': rec, '/api/clips/L1': { state: 'done', candidates: [{ title: '如何做好时间管理', level: '直接能剪', point: '观点', from: 10, to: 70 }], picked: {} }, '/api/clips/L1/pick': { project: 'p:如何做好时间管理' } };
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__sent = []; window.webkit = { messageHandlers: { shell: { postMessage: m => window.__sent.push(m) } } };
      const fake = ${JSON.stringify(fake)}, real = window.fetch.bind(window);
      window.fetch = (url, opts) => { const p = new URL(url, location.href).pathname; return fake[p] ? Promise.resolve(new Response(JSON.stringify(fake[p]), { headers: { 'Content-Type': 'application/json' } })) : real(url, opts); };` });
    await b.open(`${base}/lives`, 1512, 950, `!!document.querySelector('#livefeed [role="tab"]')`).catch(async e => { throw new Error(`${e.message}：${JSON.stringify(b.errors)}`); });
    await b.run(`[...document.querySelectorAll('#livefeed [role="tab"]')].find(x => x.textContent.startsWith('提取口播')).click()`);
    await waitFor(async () => await b.run(`!!document.querySelector('.clipcut')`));
    await b.run(`document.querySelector('.clipcut').click()`);
    await waitFor(async () => (await b.run('window.__sent')).length);
    assert.deepEqual((await b.run('window.__sent')).filter(m => m.op === 'mode'), [{ op: 'mode', mode: 'edit', item: 'p:如何做好时间管理' }]);
    assert.equal(await b.run(`document.querySelector('.clipcut').textContent`), '已交给剪辑');
  } finally { await b.close(); await site.done(); }
});

test('日历：剪辑页「发布」排好的那条点线框、平台色点，点一下跳到剪辑打开它', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  const at = Date.now();
  const fake = { '/api/calendar': { videos: [{ at, scheduled: true, planned: true, item: 'p:下周那条', title: '下周那条', cover: '', platforms: [{ p: 'douyin', at, scheduled: true }, { p: 'weixin', at, scheduled: true }] }], lives: [] } };
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__sent = []; window.webkit = { messageHandlers: { shell: { postMessage: m => window.__sent.push(m) } } };
      const fake = ${JSON.stringify(fake)}, real = window.fetch.bind(window);
      window.fetch = (url, opts) => { const p = new URL(url, location.href).pathname; return fake[p] ? Promise.resolve(new Response(JSON.stringify(fake[p]), { headers: { 'Content-Type': 'application/json' } })) : real(url, opts); };` });
    await b.open(`${base}/accounts`, 1512, 950, `!!document.querySelector('[role="tab"][data-tab="calendar"]')`).catch(async e => { throw new Error(`${e.message}：${JSON.stringify(b.errors)}`); });
    await b.run(`document.querySelector('[role="tab"][data-tab="calendar"]').click()`);
    await waitFor(async () => await b.run(`!!document.querySelector('.ev.video.planned')`));
    const chip = JSON.parse(await b.run(`(() => { const c = document.querySelector('.ev.video.planned'); return JSON.stringify({ text: c.textContent, dots: c.querySelectorAll('.pdots i').length, border: getComputedStyle(c).borderTopStyle, tip: c.title }); })()`));
    assert.equal(chip.text, '下周那条');
    assert.equal(chip.dots, 2);
    assert.equal(chip.border, 'dotted');
    assert.match(chip.tip, /抖音　排好了/);
    // 英文界面：悬停提示一行行都是英文，标题照原样
    await b.run(`window.postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
    const tip = await settle(() => b.run(`document.querySelector('.ev.video.planned')?.title || ''`), x => /Douyin/.test(x));
    assert.equal(tip.split('\n')[0], '下周那条'); assert.doesNotMatch(tip.split('\n').slice(1).join('\n'), /[\u4e00-\u9fff]/, tip);
    await b.run(`document.querySelector('.ev.video.planned').click()`);
    assert.deepEqual((await b.run('window.__sent')).filter(m => m.op === 'mode'), [{ op: 'mode', mode: 'edit', item: 'p:下周那条' }]);
  } finally { await b.close(); await site.done(); }
});

// 设置最下面一段是拿来看的：规范、数据库、文件、日志、服务（跟通用三样、各 Tab 自己的各隔一条线）
test('设置里的备份说明按在不在 CatBox 里写：单独跑时说只在本机，在 CatBox 里说随快照', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), was = process.env.CATBOX_CONNECTIONS, at = p => site.url.replace(/\/studio$/, p);
  // 设置弹窗（数据页的齿轮）和单独的设置页，两处写的一样
  const says = async want => {
    await b.open(at('/accounts'), 1512, 950, `!!document.getElementById('gear')`); await b.run(`document.getElementById('gear').click()`);
    await waitFor(() => b.run(`document.querySelector('.setpage')?.innerText.includes(${JSON.stringify(want)})`), async () => `设置弹窗里写着「${want}」，现在是 ${await b.run(`document.querySelector('.setpage')?.innerText`)}`);
    await b.open(at('/settings'), 900, 950, `document.body.innerText.includes('备份')`);
    await waitFor(() => b.run(`document.body.innerText.includes(${JSON.stringify(want)})`), async () => `设置页里写着「${want}」，现在是 ${await b.run('document.body.innerText')}`);
  };
  const lists = () => fetch(at('/api/connections')).then(async r => [r.status, await r.json()]);
  try {
    delete process.env.CATBOX_CONNECTIONS; await says('只在本机，请自己备份');
    assert.deepEqual(await lists(), [200, { list: [], standalone: true }], '单独跑时没有平台的连接：给空的，不是 404');
    process.env.CATBOX_CONNECTIONS = '1'; await says('随 CatBox 每小时快照');
  } finally { if (was == null) delete process.env.CATBOX_CONNECTIONS; else process.env.CATBOX_CONNECTIONS = was; await b.close(); await site.done(); }
});

test('设置里拿来看的几类：规范、数据库（只读）、文件、日志、服务', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  // 规范读的总纲和资料用一份假的对话目录，不读这台电脑上真的
  const fake = await mkdtemp(path.join(tmpdir(), 'cupcat-norms-'));
  await mkdir(path.join(fake, '.catbox', 'docs'), { recursive: true });
  await writeFile(path.join(fake, 'AGENTS.md'), '# 总纲\n\n- 一条规矩\n\n|甲|乙|\n|---|---|\n|一<br>二 H<sub>2</sub>O|`<br>` <br onclick=x()> <s>没关|\n');
  for (const n of ['档案', '选题', '做法', '素材', '记录']) await writeFile(path.join(fake, '.catbox', 'docs', `${n}.md`), `# ${n}\n\n一段说明。\n`);
  const site = await serve({ mainRoot: fake }), b = await browser();
  const go = name => b.run(`[...document.querySelectorAll('.setpage .setnav button')].find(x => x.textContent === ${JSON.stringify(name)}).click()`);
  try {
    await b.open(site.url.replace(/\/studio$/, '/accounts'), 1512, 950, `!!document.getElementById('gear')`);
    await b.run(`document.getElementById('gear').click()`);
    const navOf = async () => settle(() => b.run(`[...document.querySelectorAll('.setpage .setnav > *')].map(x => x.tagName === 'HR' ? '—' : x.textContent)`), v => v && ['剪辑', '服务'].every(x => v.includes(x)));
    const nav0 = await navOf();
    assert.deepEqual(nav0, ['通用', '平台', 'Agent', '—', '剪辑', '—', '规范', '数据库', '文件', '日志', '服务'], '通用三样在最上面，各 Tab 自己的在中间，拿来看的在最下面，各隔一条线');
    // 数据库：左边表和行数，点一张表就查出来，结果是表格；写不进去
    const { ingest } = await import('../common/db.mjs');
    await ingest([{ record_type: 'interaction', source: 'douyin', account_key: 'me', kind: 'live_chat', parent_external_id: 'x', body: '测试评论', occurred_at: '2026-12-06T14:00:00Z' }], { db: process.env.INTERACTION_STORE_DB });
    await b.run(`[...document.querySelectorAll('.setpage .setnav button')].find(x => x.textContent === '数据库').click()`);
    const dbView = async probe => settle(() => b.run(probe), Boolean);
    assert.ok(await dbView(`[...document.querySelectorAll('.dbtable .dbname')].map(x => x.textContent).includes('live_events')`), '左边列出表');
    await b.run(`[...document.querySelectorAll('.dbtable')].find(x => x.querySelector('.dbname')?.textContent === 'live_events').click()`);
    const grid = await dbView(`(() => { const h = [...document.querySelectorAll('.dbgrid th')].map(x => x.textContent); return h.length ? { body: h.includes('body'), cell: [...document.querySelectorAll('.dbgrid td')].some(x => x.textContent === '测试评论'), cols: document.querySelectorAll('.dbcol').length > 5 } : null; })()`);
    assert.deepEqual(grid, { body: true, cell: true, cols: true }, '点表查出内容、左边列出字段');
    await b.run(`document.querySelector('.dbsql').value = 'DELETE FROM live_events'; document.querySelector('.dbgo').click()`);
    assert.ok(/readonly|只能查询/i.test(await dbView(`document.querySelector('.dberr')?.textContent || ''`)), '写不进去');
    // 规范：左边点哪篇，右边排好版的原文
    assert.equal(await b.run(`localStorage.removeItem('cupcat-skill-side'); localStorage.removeItem('cupcat-skill-pick'); localStorage.removeItem('cupcat-skill-open'); [...document.querySelectorAll('.setpage .setnav button')].find(x => x.textContent === '规范').click(); !!document.querySelector('.setpage .setbody .cb-loading')`), true, '规范还没读到时转着圈，不是一片空白');
    const wait = async (expr, ok = v => !!v) => settle(() => b.run(expr), ok);
    assert.ok(await wait(`document.querySelector('.skilldoc .doch')?.textContent`), '技能那边默认打开第一篇，有标题');
    // <br> 换行、不带属性又关上了的行内标签照画，代码里的、带属性的、没关上的当字
    assert.deepEqual(await wait(`[...document.querySelectorAll('.skilldoc td')].map(x => x.innerHTML)`, v => v?.length), ['一<br>二 H<sub>2</sub>O', '<code>&lt;br&gt;</code> &lt;br onclick=x()&gt; &lt;s&gt;没关']);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.setbody .toolsides button')].map(x => x.textContent)`), ['刷新'], '上面只有一个刷新');
    // 总纲、一件事一篇（一行就是那一篇）、资料（点开是它下面的几篇），照干活先后排
    const tree = () => b.run(`[...document.querySelectorAll('.skillnav .skillitem')].map(n => [n.textContent, n.classList.contains('topic') ? 0 : n.classList.contains('d1') ? 1 : 2, n.getAttribute('aria-expanded')])`);
    let nav = await tree();
    // 各件事的技能都在模板里或随导出清单带上，私有总仓库和导出的仓库列的一样
    const tasks = ['写稿', '剪辑', '封面和配图', '发布', '备份和清理', '收摊', '抓取数据', '直播提取口播', '自媒体开发', '代码和游戏发布'];
    assert.deepEqual(nav.filter(x => x[1] === 0).map(x => x[0]), ['总纲', ...tasks, '资料'], '最上面一层是总纲、各件事、资料');
    assert.deepEqual(nav.filter(x => x[1] === 0 && x[2] != null).map(x => x[0]), ['剪辑', '发布', '抓取数据', '自媒体开发', '资料'], '带细则的技能和资料能展开，别的一行就是一篇');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.skillitem.topic[aria-expanded="false"]'), '::before').content`), '"＋"', '收着的前面是加号');
    assert.ok(!nav.some(x => /frontend-design|sync-agents|impeccable|workbench/.test(x[0])), '无关的、搬走的技能不列');
    assert.equal(await b.run(`document.querySelectorAll('.skilldoc .skillpath').length`), 0, '右边不显示文件路径');
    await b.run(`document.querySelector('.skillnav .skillitem[data-key="t:资料"]').click()`);
    nav = await tree();
    assert.ok(nav.filter(x => x[1] === 1).length >= 2, `资料点开列出下面几篇：${JSON.stringify(nav)}`);
    assert.ok(JSON.parse(await b.run(`localStorage.getItem('cupcat-skill-open')`)).includes('t:资料'), '哪些点开了记在这个应用里');
    const rowTall = await b.run(`Math.min(...[...document.querySelectorAll('.skillnav .skillitem')].map(x => x.getBoundingClientRect().height))`);
    assert.ok(rowTall >= 28, `每一行不能被压扁：${rowTall}`);
    await b.run(`[...document.querySelectorAll('.skillnav .skillitem')].find(x => x.textContent === '剪辑').click()`);
    assert.ok(/剪辑|创作/.test(await wait(`document.querySelector('.skilldoc .doch')?.textContent`, v => /剪辑|创作/.test(v || ''))), '点开剪辑那一篇');
    // 细则列在那个技能下面，从左边点、从正文的表里点都打得开；再点技能那一行回到说明
    assert.ok((await tree()).some(x => x[0] === '导出与交付' && x[1] === 1), '剪辑下面列出细则');
    await b.run(`[...document.querySelectorAll('.skillnav .skillitem')].find(x => x.textContent === '导出与交付').click()`);
    assert.ok(await wait(`document.querySelector('.skilldoc .doch')?.textContent`, v => v === '导出与交付'), '点细则打开那一份');
    await b.run(`[...document.querySelectorAll('.skillnav .skillitem')].find(x => x.textContent === '剪辑').click()`);
    assert.ok(await wait(`!![...document.querySelectorAll('.skilldoc td a.doclink')].find(a => a.textContent === '画面')`), '正文表里的细则是能点的链接');
    await b.run(`[...document.querySelectorAll('.skilldoc td a.doclink')].find(a => a.textContent === '画面').click()`);
    assert.ok(await wait(`document.querySelector('.skilldoc .doch')?.textContent`, v => v === '画面'), '从表里点开细则');
    await b.run(`[...document.querySelectorAll('.skillnav .skillitem')].find(x => x.textContent === '剪辑').click()`);
    assert.ok(/剪辑|创作/.test(await wait(`document.querySelector('.skilldoc .doch')?.textContent`, v => /剪辑|创作/.test(v || ''))), '回到技能说明');
    assert.ok(await wait(`document.querySelectorAll('.skilldoc p, .skilldoc li').length`, v => v > 3), '原文排成段落、列表');
    assert.equal(await b.run(`document.querySelector('.skilldoc').innerHTML.includes('<script')`), false);
    // 点哪一篇左边那一列都留在原来滚到的地方，不跳回顶上
    await b.run(`(() => { const s = document.createElement('style'); s.id = 'shortnav'; s.textContent = '.skillnav { max-height: 200px !important; }'; document.head.append(s); document.querySelector('.skillnav').scrollTop = 9999; })()`);
    const before = await b.run(`document.querySelector('.skillnav').scrollTop`);
    assert.ok(before > 100, `左边那一列能滚：${before}`);
    const lastItem = await b.run(`(() => { const x = [...document.querySelectorAll('.skillnav .skillitem')].at(-1); return x.textContent; })()`);
    await b.run(`[...document.querySelectorAll('.skillnav .skillitem')].at(-1).click()`);
    // 点开那一篇：它那一行成了正在看的、右边那篇读出来了（读完会再画一遍左边那一列）
    await waitFor(() => b.run(`(() => { const x = [...document.querySelectorAll('.skillnav .skillitem')].find(i => i.textContent === ${JSON.stringify(lastItem)}); return x?.getAttribute('aria-current') === 'true' && !!document.querySelector('.skilldoc .doch') && !document.querySelector('.skilldoc .cb-loading'); })()`), '点开底下那一篇');
    assert.ok(Math.abs(await b.run(`document.querySelector('.skillnav').scrollTop`) - before) < 40, '点了底下一篇，左边那一列不跳回顶上');
    await b.run(`document.getElementById('shortnav').remove()`);
    // 读过的存在这台电脑上：再打开时服务卡着不回，规范照样马上出来、不转圈；点刷新也不清掉正在看的
    const shown = `[!!document.querySelector('.setpage .setbody .cb-loading'), document.querySelectorAll('.skillnav .skillitem').length > 5, document.querySelectorAll('.skilldoc > *').length > 0]`;
    await b.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/skills*' }] });
    await b.open(site.url.replace(/\/studio$/, '/accounts'), 1512, 950, `!!document.getElementById('gear')`);
    await b.run(`if (document.querySelector('.setpage')?.hidden !== false) document.getElementById('gear').click()`);
    await navOf(); await go('规范');
    assert.deepEqual(await b.run(shown), [false, true, true], '服务卡着也马上显示上次读到的');
    await b.run(`document.querySelector('.setbody .toolsides .recount').click()`);
    assert.deepEqual(await b.run(shown), [false, true, true], '点刷新，正在看的留着');
    await b.send('Fetch.disable');
    assert.equal(await wait(`document.querySelector('.setbody .toolsides .recount')?.disabled`, v => v === false), false, '取回来了刷新按钮又能点');
    const until = async (probe, ok) => settle(() => b.run(probe), ok);
    await go('服务');
    const port = Number(new URL(site.url).port);
    assert.ok((await until(`document.querySelector('.setpage .setbody')?.textContent || ''`, v => v.includes(`端口 ${port}`))).includes(`端口 ${port}`), '服务：这个服务在跑、写着它的端口');
    assert.ok((await b.run(`document.querySelector('.setpage .setbody').textContent`)).includes('终端服务'), '列出旁边的终端服务');
    await go('剪辑');
    assert.ok(await until(`document.querySelector('.setpage .setbody [data-fn="denoise"]')?.textContent || ''`, v => v.includes('DeepFilterNet3')), '剪辑：画幅下面接着列各个功能用什么做的');
    assert.equal(await b.run(`document.querySelector('.setpage .setbody .setlabel').textContent`), '新视频的画幅');
    if (process.env.SHOT) await writeFile(path.join(process.env.SHOT, '自媒体设置-剪辑.png'), Buffer.from((await b.send('Page.captureScreenshot', {})).result.data, 'base64'));
    await go('日志');
    assert.deepEqual(await until(`[...document.querySelectorAll('.setpage .setseg button')].map(x => x.textContent)`, v => v.length === 2), ['全部', '只看出错'], '日志：能只看出错的');
    assert.deepEqual(b.errors, [], '页面脚本不该抛错');
  } finally { await b.close(); await site.done(); await rm(fake, { recursive: true, force: true }); }
});

test('直播记录一场都没有：左栏写「还没有直播记录」，不是空着一条线', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser(), base = site.url.replace(/\/studio$/, '');
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `const real = window.fetch.bind(window); window.fetch = (url, opts) => new URL(url, location.href).pathname === '/api/lives' ? Promise.resolve(new Response('{"lives":[]}', { headers: { 'Content-Type': 'application/json' } })) : real(url, opts);` });
    await b.open(`${base}/lives`, 1280, 900, `!!document.querySelector('#livelist .lnone')`);
    assert.equal(await b.run(`document.querySelector('#livelist .lnone').textContent`), '还没有直播记录');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('下播：在播过、又连着一阵没在播，才叫外壳收摊；一时断一下不算', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url);
    const r = await b.run(`(() => {
      const sent = [], timers = [];
      window.webkit = { messageHandlers: { studio: { postMessage: m => sent.push(m.op) } } };
      window.setTimeout = f => { timers.push(f); return timers.length; };
      window.clearTimeout = id => { if (id) timers[id - 1] = null; };
      const tick = () => { const fs = timers.splice(0); for (const f of fs) f?.(); };
      const out = [];
      onAirNow = false; noteOff(); tick(); out.push(sent.length);          // 没播过：不收
      onAirNow = true; noteOff(); onAirNow = false; noteOff();
      onAirNow = true; noteOff(); tick(); out.push(sent.length);           // 断一下又回来：不收
      onAirNow = false; noteOff(); tick(); out.push(sent.join());          // 连着没在播：收摊
      tick(); onAirNow = false; noteOff(); tick(); out.push(sent.length);  // 收过了不重复叫
      return out;
    })()`);
    assert.deepEqual(r, [0, 0, 'offair', 1]);
  } finally { await b.close(); await site.done(); }
});
