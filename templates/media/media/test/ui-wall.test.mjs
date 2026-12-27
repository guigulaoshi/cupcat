// 上屏页面（wall.html）：直播画面上的话题、名牌、背景、贴图、人数图。帮手在 browser.mjs。
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { CHROME, settle, serve, browser, box } from './browser.mjs';
import { until } from './until.mjs';

test('上屏页面：观众发言上屏时上面一行是「用户名：」（平台的颜色，不放平台的标），下面是说的话；勾了不写用户名就是「网友：」', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', ''), post = (path, body) => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
    await post('source', { platform: 'xiaohongshu', room: { id: 'x1', title: '直播间' }, reader: 'dom', visible: true, messages: [{ externalId: 'm1', kind: 'chat', uid: 'u1', author: '路过的人', text: '三十五岁转行还来得及吗' }] });
    const rec = (await (await fetch(`${base}/api/feed`)).json()).records.find(r => r.text === '三十五岁转行还来得及吗');
    assert.equal((await post('control', { action: 'stack', op: 'add', id: rec.id })).status, 200);
    await b.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: `${base}/wall?backdrop=1` });
    // 换句时字先乱跳再定下来：中文乱跳换的也是汉字，要等到字和原话一样、没有还在跳的字（.glitch）才算定下来
    const got = await settle(() => b.run(`(() => { const f = document.querySelector('#topic .from'); return f ? { logo: !!f.querySelector('img'), line: f.textContent, color: getComputedStyle(f).color, said: document.querySelector('#topic .said')?.textContent, glitch: !!document.querySelector('#topic .glitch') } : null; })()`), g => g?.said === '三十五岁转行还来得及吗' && !g.glitch);
    delete got?.glitch;
    assert.deepEqual(got, { logo: false, line: '路过的人：', color: 'rgb(255, 122, 140)', said: '三十五岁转行还来得及吗' });
    assert.equal((await post('control', { action: 'settings', anon: true })).status, 200);
    const hid = await settle(() => b.run(`(() => { const f = document.querySelector('#topic .from'); return [f.textContent, getComputedStyle(f).color]; })()`), h => h?.[0] === '网友：');
    assert.deepEqual(hid, ['网友：', 'rgb(255, 122, 140)'], '勾了不写用户名：只写网友，颜色还是小红书的');
    assert.equal(site.app.snapshot().settings.anon, true);
    assert.equal((await post('control', { action: 'settings', anon: false })).status, 200);
    assert.equal(await settle(() => b.run(`document.querySelector('#topic .from').textContent`), t => t === '路过的人：'), '路过的人：', '取消勾选：用户名回来');
    // 一摞：提问、回答不分两块，每次上屏都往同一块里叠；再上一条接在后面，各带各的用户名；撤下一条只少那一条
    await post('source', { platform: 'xiaohongshu', room: { id: 'x1', title: '直播间' }, reader: 'dom', visible: true, messages: [{ externalId: 'm2', kind: 'chat', uid: 'u2', author: '过来人', text: '来得及，先从副业开始' }] });
    const ans = (await (await fetch(`${base}/api/feed`)).json()).records.find(r => r.text === '来得及，先从副业开始');
    assert.equal((await post('control', { action: 'stack', op: 'add', id: ans.id })).status, 200);
    const items = `[...document.querySelectorAll('#topic .item')].map(n => [n.querySelector('.from')?.textContent, n.querySelector('.said').textContent])`;
    const two = await settle(() => b.run(items), t => t?.length === 2 && t[1][1] === '来得及，先从副业开始');
    assert.deepEqual(two, [['路过的人：', '三十五岁转行还来得及吗'], ['过来人：', '来得及，先从副业开始']], '接在后面');
    const below = await b.run(`(() => { const [q, a] = [...document.querySelectorAll('#topic .item')].map(n => n.getBoundingClientRect()); return a.top >= q.bottom - 1 && a.bottom <= innerHeight * .6; })()`);
    assert.equal(below, true, '后上的在下面，不往下压到人脸');
    assert.equal(await b.run(`document.getElementById('reply').classList.contains('on')`), false, '话题下面那块回答（#reply）不用');
    assert.equal((await post('control', { action: 'stack', op: 'drop', id: rec.id })).status, 200);
    // 撤下一条后剩下那条会重播文字乱跳的动画：等文字定下来，不只等到剩一条
    const left = await settle(() => b.run(items), l => l?.length === 1 && l[0][1] === '来得及，先从副业开始');
    assert.deepEqual(left, [['过来人：', '来得及，先从副业开始']], '单独撤下第一条');
  } finally { await b.close(); await site.done(); }
});

// 横屏：人在左边，话题在右边
test('上屏页面横屏：话题在右边一栏、三套特效都是；名牌在左半边、人的下面；竖屏照旧话题在上面', { timeout: 60000, skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', '');
    const load = async (w, h, q) => { await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await b.send('Page.navigate', { url: `${base}/wall?${q}` }); await settle(() => b.run(`typeof show === 'function' && typeof events === 'object'`), Boolean); await until(() => b.run(`!!boot`), '收到服务开场的状态'); await b.run('events.close()'); };
    const topic = `(() => { const r = document.getElementById('topic').getBoundingClientRect(); return { left: r.left / innerWidth, right: r.right / innerWidth, top: r.top / innerHeight, bottom: r.bottom / innerHeight, wide: document.body.classList.contains('wide') }; })()`;
    await load(1920, 1080, 'backdrop=1');
    for (const theme of ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv']) {
      await b.run(`setTheme('${theme}', .35); show('主播听说你上了成都必夺榜，是真的吗', 'douyin')`);
      const t = await settle(() => b.run(topic), t => t?.wide && t.left > .5 && t.right < .99 && t.top > .05 && t.bottom < .95, 5000);
      assert.ok(t.wide && t.left > .5 && t.right < .99 && t.top > .05 && t.bottom < .95, `${theme}：话题在右边一栏 ${JSON.stringify(t)}`);
    }
    // 叠两条在横屏、各套特效都一样：后一条紧贴前一条下面，一组上下居中，小讲堂不出黑板（黑板下沿 86%）
    const qa = theme => b.run(`(async () => { setTheme('${theme}', .35); text = null; showStack([{ key: 'q', platform: 'bilibili', author: '提问的', text: '大厂裁员了，三十五岁转行还来得及吗' }, { key: 'a', platform: 'xiaohongshu', author: '过来人', text: '来得及，先从副业开始，攒半年存款再说' }]); finishAnim(); fit(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); const [t, r] = [...topic.children].map(n => n.getBoundingClientRect()); return { below: r.top >= t.bottom - 1 && !topic.children[0].hidden, mid: Math.round((t.top + r.bottom) / 2 / innerHeight * 100), bottom: Math.round(r.bottom / innerHeight * 100), right: r.left / innerWidth > .5 }; })()`);
    for (const theme of ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv']) {
      const q = await qa(theme);
      assert.ok(q.below && q.mid >= 40 && q.mid <= 60 && q.bottom <= (theme === 'board' ? 86 : 92) && q.right, `横屏 ${theme}：后一条在前一条下面、一组居中、在右边一栏：${JSON.stringify(q)}`);
    }
    await b.run(`showStack([])`);
    await load(1920, 1080, 'front=1');
    await b.run(`document.getElementById('plate').classList.add('on'); document.getElementById('plate-text').textContent = '自媒体正在读弹幕'; fitPlate()`);
    const plate = await b.run(`(() => { const r = document.getElementById('plate').getBoundingClientRect(); return { left: r.left / innerWidth, right: r.right / innerWidth, top: r.top / innerHeight }; })()`);
    assert.ok(plate.left >= 0 && plate.right <= .5 && plate.top > .6, `名牌在左半边下面：${JSON.stringify(plate)}`);
    await load(540, 960, 'backdrop=1');
    for (const theme of ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv']) {
      const q = await qa(theme);
      assert.ok(q.below && q.bottom <= (theme === 'board' ? 35 : 45), `竖屏 ${theme}：后一条在前一条下面、不压到人脸，小讲堂写在黑板上（黑板下沿 35%）：${JSON.stringify(q)}`);
    }
    await b.run(`showStack([])`);
    await b.hold();
    await b.run(`show('主播听说你上了成都必夺榜，是真的吗', 'douyin')`);
    const tall = await settle(() => b.run(topic), t => t && !t.wide && t.left < .2 && t.bottom < .5, 5000);
    assert.ok(!tall.wide && tall.left < .2 && tall.bottom < .5, `竖屏照旧话题在上面：${JSON.stringify(tall)}`);
  } finally { await b.close(); await site.done(); }
});

test('上屏页面的背景层：黑客帝国那套是数字雨（真的在落、在变）加琥珀色话题；黑板那套是昏暗房间、顶上一块矮黑板、黄粉笔话题；生图没了；换句时先乱跳再定下来；读心术提示已经去掉', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', '');
    await b.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: `${base}/wall?backdrop=1` });
    await settle(() => b.run(`document.getElementById('rain').width > 0 && typeof show === 'function'`), Boolean);
    // 开场的状态（state 事件）到了、照它画完：话题要写字也该写上了
    await until(() => b.run(`!!boot`), '收到服务开场的状态');
    await b.run(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    assert.deepEqual(await b.run(`[document.getElementById('topic').childNodes.length, getComputedStyle(document.getElementById('topic'), '::after').content]`), [0, 'none'], '开场话题是空的：画面上不写字，连光标也没有');
    await b.run(`events.close(); show('自媒体正在读弹幕')`);
    const sample = `(() => { const c = document.getElementById('rain'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0, sum = 0; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 20) { lit++; sum += i; } return [lit, sum, getComputedStyle(c).display, c.width]; })()`;
    const one = await settle(() => b.run(sample), x => x?.[0] > 200, 5000);   // 雨一帧一帧落下来：等画面上落满字
    const two = await settle(() => b.run(sample), x => x?.[1] !== one[1], 5000);   // 再等它落到别处
    assert.ok(one[2] === 'block' && one[3] === 540, `雨铺满画面：${one}`);
    assert.ok(one[0] > 200 && two[0] > 200, `画面上真有字在落：${one} / ${two}`);
    assert.notEqual(one[1], two[1], '雨在动');
    assert.equal(await b.run(`getComputedStyle(document.getElementById('shade')).display`), 'block', '顶上压一层暗影');
    assert.equal(await b.run(`document.querySelectorAll('#clean, #sketch, #book, #ai, #drawing, #dj, #fx-art, .art').length`), 0, '粉笔动画、生图、DJ 的那一块都没了');
    assert.equal((await fetch(`${base}/backdrop/a1.png`)).status, 404, '没有生图了');
    // 黑客帝国那套（默认）：琥珀色终端字、句尾光标，没有房间和黑板
    const look = await b.run(`(() => { const t = document.getElementById('topic'), st = getComputedStyle(t), r = document.createRange(); r.selectNodeContents(t); const box = r.getBoundingClientRect(); return { color: st.color, font: st.fontFamily, align: st.textAlign, top: box.top, bottom: box.bottom, left: box.left, size: parseFloat(t.style.fontSize), cursor: t.lastElementChild ? getComputedStyle(t.lastElementChild, '::after').content : 'none' }; })()`);
    assert.deepEqual([look.color, /SF Mono/.test(look.font), look.cursor, await b.run(`getComputedStyle(document.getElementById('room')).display`)], ['rgb(255, 200, 69)', true, '"▋"', 'none'], `黑客帝国：琥珀色终端字、方块光标、没有房间：${JSON.stringify(look)}`);
    assert.ok(look.align === 'left' && look.top >= 960 * .045 && look.top <= 960 * .06 && look.bottom <= 960 * .33 && look.size <= 540 * .096 + .5, `左对齐、在顶上那一块：${JSON.stringify(look)}`);
    // 换成黑板那套：昏暗房间、顶上一块矮黑板（下沿到 35%），话题黄粉笔写在黑板里，没有雨、没有光标
    await b.run(`setTheme('board', .35)`);
    await settle(() => b.run(`getComputedStyle(document.getElementById('room')).display === 'block' && !document.querySelector('#topic .ck, #topic .glitch')`), Boolean, 5000);   // 换好房间、粉笔写完
    const chalk = await b.run(`(() => { const t = document.getElementById('topic'), st = getComputedStyle(t), r = document.createRange(); r.selectNodeContents(t); const box = r.getBoundingClientRect(); return { color: st.color, font: st.fontFamily, align: st.textAlign, top: box.top, bottom: box.bottom, left: box.left, size: parseFloat(t.style.fontSize), cursor: t.lastElementChild ? getComputedStyle(t.lastElementChild, '::after').content : 'none' }; })()`);
    const wall = await b.run(`(() => { const w = document.getElementById('wall').getBoundingClientRect(); return [w.top, getComputedStyle(document.getElementById('room')).display, getComputedStyle(document.getElementById('rain')).display, getComputedStyle(document.getElementById('room')).backgroundImage]; })()`);
    assert.deepEqual([chalk.color, /Hannotate SC/.test(chalk.font), chalk.cursor], ['rgb(246, 211, 107)', true, 'none'], `黑板：黄粉笔手写体、没有光标：${JSON.stringify(chalk)}`);
    assert.ok(wall[1] === 'block' && wall[2] === 'none' && /\/theme\/room\.png/.test(wall[3]) && Math.abs(wall[0] - 960 * .35) < 2, `房间照片垫底、没有雨、黑板下沿在 35%：${wall}`);
    assert.ok(chalk.bottom <= wall[0] && chalk.top >= 960 * .05, `话题在黑板里面：${JSON.stringify(chalk)} / ${wall}`);
    await b.run(`setTheme('matrix', .35)`);
    // 换一句：先乱跳（还没定下来的字绿得发白），一秒多以后整句定下来
    await b.run(`events.close(); show('一千万美金，在美国算财务自由了吗？')`);
    const mid = await settle(() => b.run(`[!!document.querySelector('#topic .glitch'), document.getElementById('topic').textContent]`), m => m?.[0], 5000);
    assert.ok(mid[0] && mid[1] !== '一千万美金，在美国算财务自由了吗？', `换句时字在乱跳：${mid}`);
    assert.equal(mid[1].length, '一千万美金，在美国算财务自由了吗？'.length, '乱跳的时候字数不变');
    assert.deepEqual(await settle(() => b.run(`[document.getElementById('topic').textContent, document.querySelectorAll('#topic .glitch').length]`), x => x?.[1] === 0), ['一千万美金，在美国算财务自由了吗？', 0], '定下来就是那句话');
    // 没有读心术那行提示（旧版自动接话在想下一句）
    assert.equal(await b.run(`typeof showReading`), 'undefined');
    // 换话题的样子每套各有各的特色，不都学黑客帝国的乱跳
    await b.run(`setTheme('board', .35); show('粉笔写的话题')`);
    const board = await settle(() => b.run(`[document.querySelectorAll('#topic .ck').length, document.querySelectorAll('#topic .glitch').length, getComputedStyle(document.querySelector('#topic .ck')).animationName]`), x => x?.[0] === 6, 5000);
    assert.deepEqual(board, [6, 0, 'chalk-write'], `博主小讲堂：粉笔一个字一个字写出来，不乱跳：${board}`);
    assert.deepEqual(await settle(() => b.run(`[document.getElementById('topic').textContent, document.querySelectorAll('#topic .ck').length]`), x => x?.[1] === 0), ['粉笔写的话题', 0], '写完换回纯文字');
    // 场景那几套（魔镜、星空、黑白、旧报纸、90年代）：背景是生图静图垫底、上面放循环视频（本机运行目录 scenes/ 里的素材），没有数字雨；换话题各有各的样子：
    // 魔镜的字从紫光里亮起来；星空是星星聚成字（starForm，字先藏着、星星画在 #starfx 上）；黑白、旧报纸是铅字压下来
    // 素材没有（服务报的 sceneStamp 里没有这个文件）就不去要：不垫静图、不放视频、电视机图空着，免得一直 404
    await b.run(`setTheme('mirror', .35, 2, 1)`); await b.run(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);   // 换特效是当场换的，过两帧连跟着的重画也画完
    assert.deepEqual(await b.run(`[getComputedStyle(document.getElementById('scene')).backgroundImage, document.getElementById('scene-video').hasAttribute('src'), [...document.querySelectorAll('#tvset img')].some(i => i.hasAttribute('src'))]`), ['none', false, false], '没有场景素材时什么都不要');
    await b.run(`setTheme('matrix', .35)`);
    await b.run(`useStamps(Object.fromEntries(['mirror', 'night', 'noir', 'paper', 'retro', 'tv'].flatMap(t => ['tall', 'wide'].flatMap(o => [[t + '-' + o + '.jpg', 1], [t + '-' + o + '.mp4', 1]])).concat([['tv.png', 1], ['testcard.jpg', 1], ['newsroom.jpg', 1]])))`);
    for (const [theme, cls, anim] of [['mirror', 'mg', 'mirror-in'], ['night', 'sf', 'none'], ['noir', 'nr', 'press-in'], ['paper', 'nr', 'press-in'], ['retro', 'tp', 'tape-in']]) {
      await b.run(`setTheme('${theme}', .35, 2, 1); show('${theme}的新话题！')`);
      await settle(() => b.run(`document.querySelectorAll('#topic .${cls}').length === ${theme.length + 5} && !!document.getElementById('scene-video').getAttribute('src')`), Boolean, 5000);
      const fx = await b.run(`[document.querySelectorAll('#topic .${cls}').length, getComputedStyle(document.querySelector('#topic .${cls}')).animationName, getComputedStyle(document.getElementById('scene')).display, getComputedStyle(document.getElementById('rain')).display, getComputedStyle(document.getElementById('scene')).backgroundImage.includes('/scene/${theme}-tall.jpg'), (document.getElementById('scene-video').getAttribute('src') || '').split('?')[0]]`);   // 地址后面可能带 ?v=版本（换了图不拿缓存里的旧图）
      assert.deepEqual(fx, [theme.length + 5, anim, 'block', 'none', true, `/scene/${theme}-tall.mp4`], `${theme}：字一个个出来、静图垫底放视频、没有数字雨：${fx}`);
      if (theme === 'night') assert.equal(await b.run(`!!document.getElementById('starfx')?.isConnected`), true, '星空：星星画在 #starfx 上');
    }
    await b.run(`setTheme('matrix', .35)`);
    assert.deepEqual(await b.run(`[getComputedStyle(document.getElementById('scene')).display, document.getElementById('scene-video').getAttribute('src')]`), ['none', null], '换回黑客帝国：场景收起、视频停掉');
    assert.deepEqual(b.errors, [], '画背景时页面没报错');
  } finally { await b.close(); await site.done(); }
});

// DJ 台在黑板上：图片、视频占黑板那一块，原来的画让开，右下角写出处；视频照服务说的音量走。
// 在线人数图上屏：图要正好装进直播台拖好的框里
test('上屏页面的在线人数图：在人前面那一层，正好铺满直播台拖好的框（长宽比 1.6），横竖屏都对；撤下就没有', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', '');
    for (const [w, h, which] of [[540, 960, 'tall'], [1280, 720, 'wide']]) {
      await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await b.send('Page.navigate', { url: `${base}/wall?front=1` });
      await settle(() => b.run(`typeof showCrowd === 'function' && typeof events === 'object'`), Boolean);
      await b.run(`events.close(); showCrowd({ on: true, ${which}: { x: .1, y: .5, w: .4 } })`);
      await settle(() => b.run(`!!document.querySelector('#crowd-svg .panel')`), Boolean);
      const got = await b.run(`(() => { const r = e => { const x = e.getBoundingClientRect(); return [x.left, x.top, x.width, x.height].map(v => Math.round(v)); }; return { box: r(document.getElementById('crowd')), panel: r(document.querySelector('#crowd-svg .panel')), sum: document.querySelector('#crowd-svg .sum')?.textContent }; })()`);
      const W = Math.round(w * .4), H = Math.round(w * .4 / 1.6);
      assert.deepEqual(got.box, [Math.round(w * .1), Math.round(h * .5), W, H], `${which}：框在拖好的地方，高按 1.6 的比例算：${JSON.stringify(got)}`);
      assert.ok(got.panel.every((v, i) => Math.abs(v - got.box[i]) <= 1), `${which}：图正好铺满框（不留边、不出框）：${JSON.stringify(got)}`);
      assert.equal(got.sum, undefined, '没人在线：不写「在线 0」');
    }
    await b.run(`showCrowd({ on: false })`);
    assert.equal(await b.run(`getComputedStyle(document.getElementById('crowd')).display`), 'none', '撤下就没有');
    await b.send('Page.navigate', { url: `${base}/wall?backdrop=1` });
    await until(() => b.run(`typeof showCrowd === 'function' && !!boot`).catch(() => false), '背景层载完、收到开场状态');
    await b.run(`events.close(); showCrowd({ on: true })`);
    assert.equal(await b.run(`getComputedStyle(document.getElementById('crowd')).display`), 'none', '背景层不放');
  } finally { await b.close(); await site.done(); }
});

// 上电视：上下两台老式显像管电视，下面那台里是主播，上面那台里是问题
test('上屏页面上电视：人前面那一层摆两台电视；背景层在屏幕后面垫黑玻璃、话题写进上面那台的屏幕里；关了话题回原处', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', ''), { tvRects } = await import('../server.mjs'), tv = JSON.stringify(tvRects());
    const load = async q => { await b.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false }); await b.send('Page.navigate', { url: `${base}/wall?${q}` }); await settle(() => b.run(`typeof showTv === 'function' && typeof events === 'object'`), Boolean); await b.run('events.close()'); };
    const rect = sel => `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`;
    await load('front=1'); await b.run(`showTv(${tv})`);
    const t = tvRects().tall;
    assert.deepEqual(await b.run(rect('#tvset .bottom')), [t.bottom.box.x * 540, t.bottom.box.y * 960, t.bottom.box.w * 540, t.bottom.box.h * 960].map(Math.round), '下面那台在它的位置');
    assert.equal(await b.run(`getComputedStyle(document.getElementById('tvset')).display`), 'block');
    await load('backdrop=1'); await b.run(`setTheme('tv', .35, 2, 1); showTv(${tv}); text = null; show('主播你觉得AI会取代程序员吗', 'douyin')`);
    const s = t.top.screen, topicBox = await settle(() => b.run(rect('#topic')), x => x && x[0] >= s.x * 540 - 1 && x[1] >= s.y * 960 - 1 && x[0] + x[2] <= (s.x + s.w) * 540 + 1 && x[1] + x[3] <= (s.y + s.h) * 960 + 1, 5000);
    assert.ok(topicBox[0] >= s.x * 540 - 1 && topicBox[1] >= s.y * 960 - 1 && topicBox[0] + topicBox[2] <= (s.x + s.w) * 540 + 1 && topicBox[1] + topicBox[3] <= (s.y + s.h) * 960 + 1, `话题在上面那台的屏幕里：${JSON.stringify([topicBox, s])}`);
    assert.equal(await b.run(`getComputedStyle(document.querySelector('#tvglass .top')).display`), 'block', '屏幕后面垫黑玻璃');
    await b.run(`showTv(null)`);
    assert.deepEqual([await b.run(`document.body.classList.contains('tv')`), await b.run(`document.getElementById('topic').style.position`)], [false, ''], '关了：话题回原处');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

// 贴图贴在前景：可以挡住脸，一键就能撤下
test('上屏页面的贴图：在人前面那一层、画面中间那一大块，整张放下、出处写在右下；背景层不放；撤下先淡出', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', '');
    await b.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: `${base}/wall?front=1` });
    await settle(() => b.run(`document.getElementById('plate').classList.contains('on')`), Boolean);
    await b.run(`events.close(); showSticker({ id: 'v1', kind: 'image', title: '黄叶', by: '某人', license: 'CC BY 4.0', url: '/icon.svg' })`);
    await until(() => b.run(`(() => { const img = document.querySelector('#sticker-media img'); return img?.naturalWidth > 0 && getComputedStyle(img).opacity === '1'; })()`), '贴图读出来、淡入完');
    const got = await b.run(`(() => { const box = el => { const x = el.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.top), Math.round(x.right), Math.round(x.bottom)]; }, img = document.querySelector('#sticker-media img');
      return { area: box(document.getElementById('sticker')), img: img && box(img), loaded: img?.naturalWidth, opacity: img && getComputedStyle(img).opacity, cap: document.getElementById('sticker-cap').textContent, z: [getComputedStyle(document.getElementById('sticker')).zIndex, getComputedStyle(document.getElementById('plate')).zIndex] }; })()`);
    assert.ok(got.area[0] >= 540 * .05 - 1 && got.area[2] <= 540 * .95 + 1 && got.area[1] >= 960 * .16 - 1 && got.area[3] <= 960 * .76 + 1, `画面中间那一大块：${JSON.stringify(got.area)}`);
    assert.ok(got.loaded > 0 && got.img[2] - got.img[0] > 540 * .8 && got.opacity === '1', `整张放下、淡入完：${JSON.stringify(got)}`);
    assert.equal(got.cap, '《黄叶》 某人 · CC BY 4.0');
    assert.ok(Number(got.z[0]) < Number(got.z[1]), '贴图压不住名牌');
    await b.run(`showSticker(null)`);
    assert.equal(await b.run(`getComputedStyle(document.querySelector('#sticker-media > .leaving')).animationName`), 'fx-out', '撤下先淡出');
    await until(() => b.run(`!document.getElementById('sticker').classList.contains('on') && !document.querySelector('#sticker-media *')`), '淡出完撤下');
    assert.deepEqual(await b.run(`[document.getElementById('sticker').classList.contains('on'), document.querySelectorAll('#sticker-media *').length, document.getElementById('sticker-cap').textContent]`), [false, 0, ''], '淡出完就撤下');
    // 视频的音量（满音量放歌会把说话盖住）：播放器静音着开，准备好了先调到服务给的音量再出声；之后改音量只调音量。
    // 测试不连 YouTube：地址拦掉，把“跟播放器说的话”接到一个数组里看。
    await b.send('Network.enable'); await b.send('Network.setBlockedURLs', { urls: ['*youtube*'] });
    await b.run(`showSticker({ id: 'yt-a', kind: 'youtube', vid: 'dQw4w9WgXcQ', title: '歌', seq: 1, at: 0, paused: false, volume: 15 })`);
    assert.match(await b.run(`document.querySelector('#sticker-media iframe.tube').src`), /[?&]mute=1(&|$)/, '播放器静音着开，不会一上来满音量响一下');
    await b.run(`window.said = []; tube.frame = { contentWindow: { postMessage: m => said.push(JSON.parse(m)) } }; tube.ready = true; tubeVolume(tube.want)`);
    assert.deepEqual(await b.run(`said.map(m => [m.func, ...m.args])`), [['setVolume', 15], ['unMute'], ['setVolume', 15]], '先调音量，再出声；出声以后再说一遍音量（播放器取消静音时会自己改）');
    await b.run(`said.length = 0; showSticker({ id: 'yt-a', kind: 'youtube', vid: 'dQw4w9WgXcQ', title: '歌', seq: 1, at: 0, paused: false, volume: 40 })`);
    assert.deepEqual(await b.run(`said.map(m => [m.func, ...m.args])`), [['setVolume', 40]], '拖音量：只调音量，不跳进度、不重开');
    await b.run(`said.length = 0; showSticker({ id: 'yt-a', kind: 'youtube', vid: 'dQw4w9WgXcQ', title: '歌', seq: 1, at: 0, paused: false, volume: 40 })`);
    assert.deepEqual(await b.run(`said`), [], '音量没变就不说话');
    await b.run(`showSticker(null)`);
    await until(() => b.run(`!document.querySelector('#sticker-media iframe')`), '淡出完播放器拿掉').catch(() => {});
    assert.equal(await b.run(`document.querySelectorAll('#sticker-media iframe').length`), 0, '停止：播放器整个拿掉，不留在后面接着响');
    await b.send('Page.navigate', { url: `${base}/wall?backdrop=1` });
    await until(() => b.run(`typeof showSticker === 'function' && !!boot`).catch(() => false), '背景层载完、收到开场状态');
    assert.equal(await b.run(`(() => { showSticker({ id: 'v1', kind: 'image', title: 'x', url: '/icon.svg' }); return getComputedStyle(document.getElementById('sticker')).display; })()`), 'none', '背景层不放贴图');
  } finally { await b.close(); await site.done(); }
});

// 透明背景下叠几条都在：版面给话题划了一块的特效也是一条接一条往下叠，不缩字、不藏前面的条
test('上屏页面透明背景：一条一条往下叠，每一条都在、字一样大；这一层把字的排法报给服务，直播台照它画虚线框', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const site = await serve(), b = await browser();
  try {
    const base = site.url.replace('/studio', ''), post = (path, body) => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
    assert.equal((await post('control', { action: 'look', op: 'theme', value: 'clear', sure: true })).status, 200);
    const said = ['三十五岁转行还来得及吗', '来得及，先从副业开始，别一上来就辞职', '同问', '我去年转的，现在挺好'];
    await post('source', { platform: 'xiaohongshu', room: { id: 'x1', title: '直播间' }, reader: 'dom', visible: true, messages: said.map((text, i) => ({ externalId: `c${i}`, kind: 'chat', uid: `u${i}`, author: `观众${i}`, text })) });
    const records = (await (await fetch(`${base}/api/feed`)).json()).records;
    await b.send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: `${base}/wall?front=1` });
    const look = `[...document.querySelectorAll('#topic .item')].map(n => { const r = n.getBoundingClientRect(); return [n.querySelector('.said').textContent, Math.round(r.height), Math.round(r.top), getComputedStyle(n.querySelector('.said')).fontSize]; })`;
    for (let n = 1; n <= said.length; n++) {
      assert.equal((await post('control', { action: 'stack', op: 'add', id: records.find(r => r.text === said[n - 1]).id })).status, 200);
      const got = await settle(() => b.run(look), g => g?.length === n) || [];
      assert.deepEqual(got.map(x => x[0]), said.slice(0, n), `叠到第 ${n} 条：前面的都还在`);
      assert.ok(got.every(x => x[1] > 20), `每一条都看得见（没有被藏起来）：${JSON.stringify(got)}`);
      assert.ok(got.every((x, i) => i === 0 || x[2] > got[i - 1][2]), `后上的在下面：${JSON.stringify(got)}`);
      assert.equal(new Set(got.map(x => x[3])).size, 1, '字一样大');
      if (n > 1) assert.equal(got[0][3], first, '再叠也不缩字');
      var first = got[0][3];
    }
    const snap = await settle(() => site.app.snapshot(), x => x.stackBoxes.length === said.length && x.stackType);
    assert.equal(snap.stackBoxes.length, said.length, '四条的位置都报上来了');
    assert.ok(Math.abs(snap.stackType.width - .8) < .01 && Math.abs(snap.stackType.left - .1) < .01 && snap.stackType.font > .02 && snap.stackType.from > .01, `字的排法报上来了：${JSON.stringify(snap.stackType)}`);
  } finally { await b.close(); await site.done(); }
});
