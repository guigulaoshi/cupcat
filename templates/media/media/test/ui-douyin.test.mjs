// 读评论的插件脚本：抖音直播间的弹幕、礼物、在线人数。帮手在 browser.mjs。
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { web, CHROME, browser, box } from './browser.mjs';
import { until } from './until.mjs';

// 读评论的脚本每半秒定时读一遍、报一次（带 stats 的那种消息，页面里数在 ticks）：按读了几遍等，不按时间等
const tick = async (b, n, what) => { const from = await b.run('window.ticks || 0'); await until(() => b.run(`(window.ticks || 0) >= ${from + n}`).catch(() => false), what); };

// 抖音弹幕不漏抓：页面上的弹幕列表只留最近十八九条，两次读之间进来的多了就滚出去了。
test('抖音的弹幕一进列表就读：四分之一秒里来 50 条（每条各是页面重画一次）、列表只留 19 条，也一条不漏；不靠半秒一次的定时读', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const reader = await readFile(path.join(web, '..', 'extension', 'page.js'), 'utf8');
  // 仿抖音：弹幕栏里每条是一个 .webcast-chatroom___item，React 把原始消息放在上层组件的 originalList 里（只留最后 19 条）
  const page = `<div class="webcast-chatroom___list"></div>
    <script>window.got = new Set(); addEventListener('message', e => { for (const m of e.data?.items || []) got.add(m.externalId); });
      let list = [], n = 0; const box = document.querySelector('.webcast-chatroom___list');
      window.burst = (count, gap = 0) => new Promise(done => { let left = count; const one = () => { add(); if (--left > 0) setTimeout(one, gap); else done(); }; one(); });   // 一条一条进来，每条是单独的一次（抖音每收到一帧消息重画一次）
      function add() { {
        list = [...list, { msg_id: ++n, method: 'WebcastChatMessage', payload: { content: '第' + n + '条', user: { nickname: 'u' + n, id_str: String(1000 + n) } } }].slice(-19);
        const item = document.createElement('div'); item.className = 'webcast-chatroom___item'; item.textContent = 'u' + n + '：第' + n + '条';
        box.prepend(item); while (box.children.length > 19) box.lastChild.remove();
        for (const el of box.children) el.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { originalList: list }, return: null } };
      } }</script>
    <script>${reader}</script>`;
  const http = await import('node:http'), site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${page}`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/123456789` });
    await until(() => b.run(`document.readyState === 'complete' && typeof burst === 'function'`), '仿抖音页面载完');
    await b.run('burst(1)');   // 先来一条：弹幕栏出现了，读的那边盯上它
    await until(() => b.run('got.size === 1'), '读到头一条');
    await b.run('burst(50, 5)');                  // 四分之一秒里进 50 条：半秒一次的定时读最多赶上一次，单靠它会漏掉一大半（滚出去的再也读不到，等多久都凑不齐）
    await until(() => b.run('got.size >= 51'), '50 条都读到');
    assert.equal(await b.run('got.size'), 51, '一条不漏');
  } finally { await b.close(); site.close(); }
});

// 抖音礼物的备用读法（只读原始消息会漏掉抖音礼物）：聊天栏里“名字：送出了 礼物 × 个数”那一行也认成礼物；原始消息里已经有的那一份对掉，不重复
test('抖音的礼物：聊天栏文字里的“送出了 × N”也认成礼物，和原始消息里读到的同一份不重复；各读到几条跟着报出去', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const reader = await readFile(path.join(web, '..', 'extension', 'page.js'), 'utf8');
  const list = [
    { msg_id: 1, method: 'WebcastChatMessage', payload: { content: '你好', user: { nickname: '甲', id_str: '11' } } },
    { msg_id: 2, method: 'WebcastGiftMessage', payload: { user: { nickname: '乙', id_str: '12' }, gift: { name: '玫瑰', diamond_count: 1 }, repeat_count: 2 } },
  ];
  const page = `<div class="webcast-chatroom___list"><div class="webcast-chatroom___item">甲：你好</div><div class="webcast-chatroom___item">乙：送出了 <img alt="">玫瑰 × 2</div></div>
    <script>window.got = []; window.stats = null; window.ticks = 0; addEventListener('message', e => { if (e.data?.__cupcat !== 'messages') return; got.push(...(e.data.items || [])); if (e.data.stats) stats = e.data.stats; if ('stats' in e.data) ticks++; });
      document.querySelector('.webcast-chatroom___item').__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { originalList: ${JSON.stringify(list)} }, return: null } };
      window.more = () => { const d = document.createElement('div'); d.className = 'webcast-chatroom___item'; d.innerHTML = '己<span>：</span>送出了 小心心 × 1'; document.querySelector('.webcast-chatroom___list').append(d); };</script>
    <script>${reader}</script>`;
  const http = await import('node:http'), site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${page}`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/123456789` });
    await tick(b, 1, '定时读过一遍、盯上弹幕栏');
    await b.run('more()');
    await until(() => b.run(`got.some(m => m.author === '己')`), '聊天栏新出的礼物行读到了');
    await tick(b, 1, '再定时读一遍（看会不会重复报）');
    assert.deepEqual(await b.run(`got.filter(m => m.kind === 'gift').map(m => [m.author, m.gift, m.count, /^dom-gift-/.test(m.externalId)])`), [['乙', '玫瑰', 2, false], ['己', '小心心', 1, true]], '原始消息里有的那份不重复；只在聊天栏里出现的照样认成礼物');
    assert.deepEqual(await b.run(`got.filter(m => m.kind === 'chat').map(m => m.text)`), ['你好'], '礼物那一行不当成聊天');
    const st = await b.run('stats');
    assert.deepEqual([st.giftData, st.giftDom], [1, 1]);
  } finally { await b.close(); site.close(); }
});

// 抖音礼物不漏抓
test('抖音的礼物：名字在 gift.name、只在“送给主播 3个小心心”这类描述里、方法名换了、什么都没有，都记成礼物，不悄悄丢掉；各种消息各读到几条跟着报出去', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const reader = await readFile(path.join(web, '..', 'extension', 'page.js'), 'utf8');
  const list = [
    { msg_id: 1, method: 'WebcastChatMessage', payload: { content: '你好', user: { nickname: '甲', id_str: '11' } } },
    { msg_id: 2, method: 'WebcastGiftMessage', payload: { user: { nickname: '乙', id_str: '12' }, gift: { name: '玫瑰', diamond_count: 1 }, repeat_count: 2 } },
    { msg_id: 3, method: 'WebcastGiftMessage', payload: { user: { nickname: '丙', id_str: '13' }, common: { describe: '丙:送给主播 3个小心心' } } },
    { msg_id: 4, method: 'WebcastGiftMessageV2', payload: { user: { nickname: '丁', id_str: '14' }, gift: { name: '跑车', diamond_count: 1200 } } },
    { msg_id: 5, method: 'WebcastGiftMessage', payload: { user: { nickname: '戊', id_str: '15' }, giftInfo: {} } },
  ];
  const page = `<div class="webcast-chatroom___list"><div class="webcast-chatroom___item">x</div></div>
    <script>window.got = []; window.stats = null; window.ticks = 0; addEventListener('message', e => { if (e.data?.__cupcat !== 'messages') return; got.push(...(e.data.items || [])); if (e.data.stats) stats = e.data.stats; if ('stats' in e.data) ticks++; });
      document.querySelector('.webcast-chatroom___item').__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { originalList: ${JSON.stringify(list)} }, return: null } };</script>
    <script>${reader}</script>`;
  const http = await import('node:http'), site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${page}`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/123456789` });
    await tick(b, 2, '定时读过两遍（第二遍看会不会重复报）');
    assert.deepEqual(await b.run(`got.filter(m => m.kind === 'gift').map(m => [m.author, m.gift, m.count])`), [['乙', '玫瑰', 2], ['丙', '小心心', 3], ['丁', '跑车', 1], ['戊', '礼物', 1]]);
    const st = await b.run('stats');
    assert.deepEqual([st.methods, st.giftNoName], [{ WebcastChatMessage: 1, WebcastGiftMessage: 3, WebcastGiftMessageV2: 1 }, 1]);
    assert.ok(st.giftKeys.includes('giftInfo') && st.giftKeys.includes('user'), '没名字的礼物记下它有哪些字段（不记内容）');
  } finally { await b.close(); site.close(); }
});

test('抖音网页直播间：读“在线观众 · 63”报给服务；弹出“长时间无操作，已暂停播放”就替主播点「继续播放」，原来静音的接着静音', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const content = await readFile(path.join(web, '..', 'extension', 'content.js'), 'utf8');
  const page = `<div class="webcast-chatroom"><div><div><span>在线观众</span><span>·</span><span>63</span></div><div>全部</div></div></div>
    <video muted></video>
    <script>window.sent = []; window.chrome = { runtime: { sendMessage(m, cb) { sent.push(m); cb && cb({}); }, lastError: null } };
      window.later = []; window.setTimeout = (f, ms) => later.push({ f, ms });   // 页面脚本里只有点完「继续播放」补静音用定时：记下来，测试说放才放
      window.pauseIt = () => { const w = document.createElement('div'); w.id = 'idle'; w.innerHTML = '<div><div><div>长时间无操作，已暂停播放</div><span>5</span></div><div class="btn">继续播放</div><div>使用客户端免弹窗</div></div>';
        w.querySelector('.btn').onclick = () => { w.remove(); window.resumed = (window.resumed || 0) + 1; document.querySelector('video').muted = false; }; document.body.append(w); };</script>
    <script>${content}</script>`;
  const http = await import('node:http'), site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${page}`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    // 页面脚本每秒报到一次（content.js beat），每次报到前先看有没有暂停的提示：数报到的轮数，不数时间
    const beats = () => b.run(`sent.filter(m => m.path === 'source').length`);
    const nextBeat = async what => { const n = await beats(); await until(async () => await beats() > n, what); };
    await b.send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/123456789` });
    await until(() => b.run(`sent.some(m => m.path === 'source')`).catch(() => false), '页面脚本头一回报到');
    assert.equal(await b.run(`sent.filter(m => m.path === 'source').at(-1)?.body.online`), 63);
    await b.run('pauseIt()');
    await until(() => b.run('window.resumed === 1'), '看到暂停的提示就点「继续播放」').catch(() => {});
    assert.equal(await b.run('window.resumed'), 1, '看到暂停的提示就点「继续播放」');
    assert.equal(await b.run(`!!document.getElementById('idle')`), false);
    // 点了「继续播放」页面会把声音打开；脚本点完排了两次补静音（content.js keepPlaying，300 和 1500 毫秒后），一次一次放
    const muted = () => b.run(`document.querySelector('video').muted`);
    assert.deepEqual([await b.run('later.map(t => t.ms)'), await muted()], [[300, 1500], false], '点完声音开了，排了两次补静音');
    await b.run('later[0].f()');
    assert.equal(await muted(), true, '原来静音的，接着播以后照样静音');
    await b.run(`document.querySelector('video').muted = false`);   // 页面过一会儿又把声音打开
    await b.run('later[1].f()');
    assert.equal(await muted(), true, '第二次补静音：页面后来又打开的声音也关上');
    await nextBeat('提示没了以后再报到一轮');
    assert.equal(await b.run('window.resumed'), 1, '没有提示就不点');
  } finally { await b.close(); await new Promise(r => site.close(r)); }
});
