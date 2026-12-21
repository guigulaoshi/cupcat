// 读评论的插件脚本：YouTube、TikTok、推流设置页、替主播点禁言。帮手在 browser.mjs。
import './isolate.mjs';   // 先换掉真库和导出目录
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { web, CHROME, sleep, browser } from './browser.mjs';
import { until } from './until.mjs';

// YouTube、TikTok 的读法（仿的是照真的直播间核对过的结构）：在真浏览器里放一页仿真的弹幕栏，跑插件的读取脚本，看它报给服务的是什么。
test('插件读 YouTube、TikTok 直播间：发言、付费留言当礼物、在线人数；进场提示不算发言；同一条不报两次', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const ext = path.join(web, '..', 'extension'), [stage, reader, youtube, tiktok, bilibili] = await Promise.all(['stage.js', 'reader.js', 'youtube.js', 'tiktok.js', 'bilibili.js'].map(f => readFile(path.join(ext, f), 'utf8')));
  const stub = `<script>window.sent = []; window.chrome = { runtime: { sendMessage(m, cb) { sent.push(m.body); cb({}); }, lastError: null } };</script>`;
  const pages = {
    // 聊天框顶上的“Top chat / Live chat”菜单（YouTube 默认 Top chat 会藏消息）：点开菜单再点第二项
    '/live_chat': `<title>聊天</title><yt-sort-filter-sub-menu-renderer id="live-chat-view-selector-sub-menu"><div id="trigger" onclick="window.opened = (window.opened || 0) + 1"><span id="label-text">Top chat</span></div><tp-yt-paper-listbox>
      <a class="yt-simple-endpoint" onclick="window.view = 'top'"><tp-yt-paper-item class="iron-selected">Top chat Some messages may not be visible</tp-yt-paper-item></a>
      <a class="yt-simple-endpoint" onclick="window.view = 'all'"><tp-yt-paper-item>Live chat All messages are visible</tp-yt-paper-item></a></tp-yt-paper-listbox></yt-sort-filter-sub-menu-renderer><yt-live-chat-app><div id="items">
      <yt-live-chat-text-message-renderer id="msg1"><span id="author-name">小明</span><span id="message">你好<img alt="❤">世界</span></yt-live-chat-text-message-renderer>
      <yt-live-chat-text-message-renderer id="msg2"><span id="author-name">路人甲</span><span id="message">主播会不会因为违规被封</span></yt-live-chat-text-message-renderer>
      <yt-live-chat-viewer-engagement-message-renderer id="sys1"><span id="message">Welcome to live chat!</span></yt-live-chat-viewer-engagement-message-renderer>
      <yt-live-chat-paid-message-renderer id="pay1"><span id="author-name">大方</span><span id="purchase-amount">$5.00</span><span id="message">加油</span></yt-live-chat-paid-message-renderer>
    </div></yt-live-chat-app>${stub}<script>${stage}\n${reader}\n${youtube}</script>`,
    '/watch': `<title>Demo Live Stream - YouTube</title><span id="view-count" aria-label="7 watching now"></span><iframe id="chatframe" src="/live_chat?continuation=abc"></iframe>`,
    // B站：列表上画出来的一条，加上“最近 10 条”接口里列表没画出来的一条和重复的那条：往回补几条，重复的丢掉
    '/1234567': `<title>某场 - 哔哩哔哩直播，二次元弹幕直播平台</title><div id="chat-items"><div class="danmaku-item" data-id_str="d1" data-uid="7" data-uname="甲" data-danmaku="列表上的" data-timestamp="${Math.floor(Date.now() / 1000)}"></div></div>
      <script>window.asked = []; window.fetch = async url => { asked.push(String(url)); return { json: async () => ({ code: 0, data: { room: [{ id_str: 'd1', uid: 7, nickname: '甲', text: '列表上的', timeline: '2026-11-28 11:49:04' }, { id_str: 'd2', uid: 8, nickname: '乙', text: '列表没画出来的', timeline: '2026-11-28 11:49:05' }] } }) }; };</script>
      ${stub}<script>${stage}\n${reader}\n${bilibili}</script>`,
    '/@someone/live': `<title>某人 (@someone) is LIVE - TikTok LIVE</title><div data-e2e="person-count">1.2万</div><div data-e2e="live-chat-container">
      <div data-e2e="chat-message"><img><div><div data-e2e="message-owner-name">阿花</div><div>真好看 😭</div><div data-e2e="more-action-button"></div></div></div>
      <div data-e2e="enter-message"><div data-e2e="message-owner-name">路人</div><div>joined</div></div>
      <div data-e2e="chat-message"><div><div data-e2e="message-owner-name">杠精</div><div>你这样会被封号</div></div></div>
    </div><div class="room-tip"><p>该直播间因违规被中断</p></div><footer><a>违规举报</a></footer>${stub}<script>${stage}\n${reader}\n${tiktok}</script>`,
  };
  const http = await import('node:http'), site = http.createServer((req, res) => { const html = pages[new URL(req.url, 'http://x').pathname]; res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html ? `<!doctype html><meta charset="utf-8">${html}` : ''); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`, b = await browser();
  try {
    // 读取器每秒报到一次（reader.js）：等它再报一轮——这一轮里该有的都报了，也看得出同一条有没有再报一遍
    const nextBeat = async () => { const n = await b.run('window.sent.length'); await until(() => b.run(`window.sent.length > ${n}`), '读取器再报到一轮'); };
    const read = async url => { await b.send('Page.navigate', { url }); await until(() => b.run(`(window.sent || []).length > 0`).catch(() => false), '读取器头一回报到'); await nextBeat(); return b.run('window.sent'); };
    const yt = await read(`${base}/live_chat?v=abc123`);
    assert.deepEqual([yt[0].platform, yt[0].room.id], ['youtube', 'abc123']);
    const ytAll = yt.flatMap(x => x.messages);
    assert.deepEqual(ytAll.map(m => [m.kind, m.author, m.text || m.gift, m.value ?? null]), [['chat', '小明', '你好❤世界', null], ['chat', '路人甲', '主播会不会因为违规被封', null], ['gift', '大方', 'Super Chat', 360], ['chat', '大方', '加油', null]], '发言（表情拼回文字）、付费留言（$5 约 36 元）和它带的话；系统提示不要；第二秒不重复报');
    assert.deepEqual(yt.at(-1).stage, { kind: '', notice: '' }, '观众在聊天里说“违规”“封”不算直播间的提示');
    for (let i = 0; i < 60 && !(await b.run('window.view')); i++) await sleep(100);
    assert.deepEqual(await b.run('[window.opened, window.view]'), [1, 'all'], '聊天框从 Top chat 切到 Live chat（所有消息），先打开菜单再点');
    await b.send('Page.navigate', { url: `${base}/1234567` });
    let bili = []; for (let i = 0; i < 60 && bili.flatMap(x => x.messages).length < 2; i++) { await sleep(100); bili = await b.run('window.sent || []').catch(() => []); }
    await nextBeat(); bili = await b.run('window.sent');
    assert.deepEqual(bili.flatMap(x => x.messages).map(m => [m.externalId, m.author, m.text]), [['bili-d1', '甲', '列表上的'], ['bili-d2', '乙', '列表没画出来的']], 'B站：列表读到的加上往回取补上的，重复的只报一次');
    assert.match((await b.run('window.asked'))[0], /gethistory\?roomid=1234567/);
    // 看直播页面里嵌着的聊天框不带 v（是 /live_chat?continuation=…）：编号从外面那一页取，人数也从外面那一页读
    await b.send('Page.navigate', { url: `${base}/watch?v=live42` });
    let inner = null; for (let i = 0; i < 40 && !inner?.length; i++) { await sleep(100); inner = await b.run(`document.getElementById('chatframe').contentWindow.sent`).catch(() => null); }
    assert.deepEqual([inner[0].platform, inner[0].room.id, inner[0].room.title, inner[0].online], ['youtube', 'live42', 'Demo Live Stream', 7]);
    const tt = await read(`${base}/@someone/live`);
    assert.deepEqual([tt[0].platform, tt[0].room.id, tt[0].room.title, tt[0].online], ['tiktok', 'someone', '某人 (@someone)', 12000]);
    assert.deepEqual(tt.flatMap(x => x.messages).map(m => [m.kind, m.author, m.text]), [['chat', '阿花', '真好看 😭'], ['chat', '杠精', '你这样会被封号']], '进场提示不算发言');
    assert.deepEqual(tt.at(-1).stage, { kind: 'alert', notice: '该直播间因违规被中断' }, '直播间页面上出现“因违规被中断”：报上去；聊天里、页脚链接里的不算');
  } finally { await b.close(); await new Promise(r => site.close(r)); }
});

test('插件替主播点平台自己的按钮：在聊天栏里找到这个人、点名字、点卡片上的「禁言」和「确定」；找不到人、没有按钮照实报', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试' }, async () => {
  const stage = await readFile(path.join(web, '..', 'extension', 'stage.js'), 'utf8');
  const page = `<div id="chat-items"><div class="danmaku-item"><span class="user-name">捣乱的：</span><span>刷屏</span></div><div class="danmaku-item"><span class="user-name">好人：</span><span>你好</span></div></div><div id="card" hidden></div>
    <script>window.log = []; document.querySelector('.user-name').addEventListener('click', () => { const c = document.getElementById('card'); c.hidden = false; c.innerHTML = '<button id="ban">禁言</button>'; c.querySelector('#ban').onclick = () => { log.push('ban'); c.innerHTML = '<button id="ok">确定</button>'; c.querySelector('#ok').onclick = () => log.push('ok'); }; });</script><script>${stage}</script>`;
  const http = await import('node:http'), site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${page}`); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const b = await browser();
  try {
    await b.send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/` });
    await until(() => b.run(`document.readyState === 'complete' && typeof cupcatAct === 'function'`).catch(() => false), '页面和点按钮的脚本载完');
    assert.deepEqual(await b.run(`cupcatAct({ id: 'o1', act: 'mute', author: '捣乱的' }, { chat: '#chat-items' })`), { ok: true });
    assert.deepEqual(await b.run('log'), ['ban', 'ok'], '点了「禁言」又点了「确定」');
    assert.match((await b.run(`cupcatAct({ id: 'o2', act: 'mute', author: '不在这儿的人' }, { chat: '#chat-items' })`)).reason, /找不到这个人的发言/);
    assert.match((await b.run(`cupcatAct({ id: 'o3', act: 'kick', author: '好人' }, { chat: '#chat-items' })`)).reason, /没有「踢出」按钮/);
  } finally { await b.close(); await new Promise(r => site.close(r)); }
});
