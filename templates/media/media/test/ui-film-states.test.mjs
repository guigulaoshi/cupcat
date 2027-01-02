// 手机预览页（/edit/cut/film）的不顺当的时候：换版本后旧版本的回话晚到不算数；断网点导出能再点；导出没成写明原因、不露命令和路径；
// 预览接口出错说连不上；英文界面各状态不剩中文。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';
import { until as waitFor } from './until.mjs';
import { LEFT_CHINESE, pageFile, takeCues } from './film-page.mjs';

const skip = !CHROME && '这台机器上没有 chrome-headless-shell';

// answers：路径 → (url, req) => 回什么；回 null 就断开
async function open(t, answers, query = '&lang=zh') {
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    if (await pageFile(res, url)) return;
    let rawBody = '';
    if (req.method === 'POST') { for await (const c of req) rawBody += c; }
    else req.resume();
    const make = answers[url.pathname], got = make ? await make(url, req, rawBody, res) : { code: 404 };
    if (res.writableEnded || res.headersSent) return;
    if (got === null) return req.socket.destroy();
    json(got.code ? {} : got, got.code || 200);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser(); await ed.send('Emulation.setScrollbarsHidden', { hidden: true });   // 手机上滚动条浮着不占宽；Windows 的浏览器默认占一条
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); });
  const until = (cond, what) => waitFor(() => ed.run(cond), async () => `${what}；页面上是 ${await ed.run('document.body.innerText')}`);
  await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/film?id=${encodeURIComponent('p:样片')}${query}`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
  return { ed, until, text: s => ed.run(`document.querySelector('${s}').textContent`) };
}
const two = { variants: [{ id: '', label: '横屏' }, { id: 'tall', label: '竖屏' }] };
const ready = key => ({ key, status: 'complete', available: true, mp4: true, mp4Url: `/${key}.mp4`, segments: 1, duration: 6, width: 320, height: 240 });

test('换了版本：旧版本晚到的预览、导出状态都不算数', { skip }, async t => {
  let release;
  const held = new Promise(r => { release = r; });
  const slow = (url, b) => (url.searchParams.get('variant') ? b('tall') : held.then(() => b('wide')));
  const { ed, until, text } = await open(t, {
    '/edit/cut/api/variants': () => two,
    '/edit/cut/stream': url => slow(url, ready),
    '/edit/cut/export': url => slow(url, k => (k === 'tall' ? { status: 'idle' } : { status: 'done', name: '横.mp4', url: '/wide-final.mp4' })),
  });
  await until(`document.querySelectorAll('#vtabs button').length === 2`, '两个版本');
  await ed.run(`document.querySelector('#vtabs button:last-child').click()`);
  await until(`document.getElementById('v').src.endsWith('/tall.mp4') && !document.getElementById('export').hidden`, '竖屏的预览和导出');
  release();
  // 旧的两个回话都到了页面以后再看
  await until(`performance.getEntriesByType('resource').filter(e => /cut\\/(stream|export)/.test(e.name) && /variant=$/.test(e.name) && e.responseEnd > 0).length >= 2`, '旧回话到了');
  await ed.run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(await ed.run(`document.getElementById('v').src.endsWith('/tall.mp4')`), true);
  assert.equal(await text('#export'), '导出');
});

test('导出：断网能再点；没成写明原因；预览接口出错说连不上，不当成正在生成', { skip }, async t => {
  let down = true, why = 'loudness', broken = false;
  const { ed, until, text } = await open(t, {
    '/edit/cut/stream': () => (broken ? { code: 500 } : { key: 'k', status: 'failed', message: '没出来' }),
    '/edit/cut/export': (_u, req) => (req.method === 'GET' ? { status: 'idle' } : down ? null : { status: 'failed', why }),
  });
  await until(`!document.getElementById('export').hidden`, '导出按钮');
  await ed.run(`document.getElementById('export').click()`);
  await until(`document.getElementById('export-why').textContent === '没连上电脑' && !document.getElementById('export').disabled`, '断网说一声、按钮能再点');
  down = false;
  for (const [code, say] of [['loudness', /还没做响度/], ['别的', /导出没成/]]) {
    why = code;
    await ed.run(`document.getElementById('export').click()`);
    await until(`${say}.test(document.getElementById('export-why').textContent)`, code);
  }
  assert.match(await text('#note'), /点这里再试一次/);
  broken = true;
  await ed.run(`document.getElementById('note').click()`);
  await until(`/连不上电脑/.test(document.getElementById('note').textContent)`, '接口 500');
});

test('英文界面：生成中、出好、失败、素材、上传、导出各状态不剩中文，用户起的名不翻', { skip }, async t => {
  let stream = { key: 'k', status: 'rendering', message: '正在出 37%', segments: 2 }, exp = { status: 'running', progress: 12 };
  const { ed, until } = await open(t, {
    '/edit/cut/api/variants': () => two,
    '/edit/cut/stream': () => stream, '/edit/cut/export': () => exp,
    '/edit/cut/assets': () => ({ media: [{ id: 'm', name: '预览', kind: 'video', duration: 75, used: true }, { id: 'n', name: '素材', kind: 'image', missing: true }] }),
    '/api/edit/upload': () => ({ code: 400 }),
  }, '&lang=en');
  const left = () => ed.run(LEFT_CHINESE);
  await until(`/Making the preview/.test(document.getElementById('buf-text').textContent)`, '生成中');
  await until(`/Exporting/.test(document.getElementById('export').textContent)`, '导出中');
  assert.deepEqual(await left(), []);
  // 响度没达标的几种说法
  const detail = '实测 -17.0 LUFS / -0.2 dBTP，目标 -14±1 LUFS / ≤ -1 dBTP';
  // 正在自动调的：只在按钮上看得出在忙，底下不写；调不成、要用户动手的才写
  const label = await ed.run(`document.getElementById('export').textContent`);
  exp = { status: 'fixing', why: 'loud', detail, attempt: 1, maxAttempts: 2 };
  await until(`document.getElementById('export').textContent !== ${JSON.stringify(label)} && document.getElementById('export').disabled`, '按钮上有进度');
  assert.equal(await ed.run(`document.getElementById('export-why').hidden`), true); assert.deepEqual(await left(), []);
  exp = { status: 'running', progress: 1 }; await until(`/Exporting 1%/.test(document.getElementById('export').textContent)`, '又在导');
  for (const s of [{ status: 'failed', why: 'loud', detail }, { status: 'failed', why: 'loud', detail, exhausted: true, attempt: 2, maxAttempts: 2 }, { status: 'failed', why: 'loudness' }]) {
    await ed.run(`paintExport(${JSON.stringify(s)})`);
    await until(`/Loudness|loudness/.test(document.getElementById('export-why').textContent)`, JSON.stringify(s));
    assert.deepEqual(await left(), []);
  }
  stream = ready('k'); exp = { status: 'done', name: 'x.mp4', url: '/x.mp4' };
  await until(`exportState?.status === 'done' && document.getElementById('note').matches(':empty') && document.getElementById('tl-dur').textContent === '00:06' && /^Export$/.test(document.getElementById('export').textContent)`, '出好了');
  assert.ok(await ed.run(`document.querySelector('.bar').offsetHeight <= 20`), '出好了不写时长和多少 p，那一行收起来');
  assert.deepEqual(await left(), []);
  await ed.run(`document.querySelector('[data-card=assets]').click()`);
  await until(`document.querySelectorAll('#a-list .a-row').length === 2`, '素材');
  await ed.run(`(() => { const d = new DataTransfer(); d.items.add(new File(['x'], '外拍.mp4')); const p = document.getElementById('pick'); p.files = d.files; p.dispatchEvent(new Event('change')); })()`);
  await until(`/Not uploaded/.test(document.getElementById('a-up').textContent)`, '没传上');
  assert.deepEqual(await left(), []);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#a-list .a-name')].map(n => n.textContent)`), ['预览', '素材']);
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true);
});

test('未播放前：按视频真实比例撑开并挂上当前版本首帧封面，不塌成默认扁黑框', { skip }, async t => {
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ({ key: 'k', status: 'complete', available: true, mp4: true, mp4Url: '/k.mp4', poster: true, posterUrl: '/k-poster.jpg', segments: 1, duration: 31, width: 540, height: 720 }),
    '/edit/cut/export': () => ({ status: 'idle' }),
  });
  await until(`document.getElementById('v').src.endsWith('/k.mp4')`, '视频已就绪');
  const box = await ed.run(`(() => { const v = document.getElementById('v'), r = v.getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), poster: v.getAttribute('poster'), preload: v.preload, ratio: v.style.aspectRatio }; })()`);
  assert.equal(box.poster, '/k-poster.jpg', '未播放前使用当前预览的首帧图');
  assert.equal(box.preload, 'metadata', 'MP4 预读元数据');
  assert.equal(box.ratio, '540 / 720', '按真实画幅撑开');
  assert.ok(box.h >= 380 && box.h <= 560, `竖屏 3:4 预览高度应合理撑满上方区域，实际 ${box.h}px`);
});

test('发布卡片：展示封面/空态、文案与标签编辑写回、外语平台联动英文标题、排期与平台状态，英文模式不剩中文且无横向溢出', { skip }, async t => {
  const posts = []; let gate = null, down = false;
  const whenMs = Date.now() + 5 * 3600 * 1000;
  let deliverData = {
    videos: [],
    covers: [],
    copy: [{ name: '标题', text: '样片标题' }, { name: '简介', text: '样片简介' }],
    tags: ['日常', '科技'],
    plan: { at: '', platforms: ['douyin', 'bilibili'] },
  };
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/deliver': (_u, req, raw) => {
      if (req.method === 'POST') {
        const body = JSON.parse(raw || '{}');
        if (down) return { code: 500 };
        posts.push(body); if (gate) return gate.then(() => ({}));
        if ('title' in body) deliverData.copy[0] = { name: '标题', text: body.title };
        if ('titleEn' in body) {
          const hit = deliverData.copy.find(c => c.name === '英文标题');
          if (hit) hit.text = body.titleEn;
          else if (body.titleEn) deliverData.copy.splice(1, 0, { name: '英文标题', text: body.titleEn });
        }
        if ('tags' in body) deliverData.tags = [...deliverData.tags.filter(x => !body.tags.drop?.includes(x)), ...(body.tags.add || [])];
        if ('plan' in body) deliverData.plan = { ...deliverData.plan, ...body.plan, times: { ...deliverData.plan.times, ...body.plan.times } };
        return { title: deliverData.copy[0]?.text || '', titleEn: deliverData.copy.find(c => c.name === '英文标题')?.text || '', tags: deliverData.tags, plan: deliverData.plan };
      }
      return deliverData;
    },
    '/api/edit/sessions': () => ({ sessions: [{ id: 'p:样片', title: '样片', scheduled: true, when: whenMs }] }),
    '/api/calendar': () => ({ videos: [{ title: '样片', at: whenMs, scheduled: true, platforms: [{ p: 'douyin', at: whenMs, scheduled: true }, { p: 'bilibili', at: Date.now() - 3600 * 1000, scheduled: false }] },
      { title: '样片', at: whenMs, scheduled: true, planned: true, platforms: [{ p: 'youtube', at: whenMs, scheduled: true }] }] }),   // 只是排好、还没去平台定的不写「已定时」
  }, '&lang=zh');

  await ed.run(`document.querySelector('#cards button[data-card="publish"]').click()`);
  await until(`document.querySelector('#publish .p-input-title')?.value === '样片标题'`, '发布面板已加载');
  assert.equal(await ed.run(`document.querySelector('#publish .p-none')?.textContent`), '还没有封面', '缺封面显示空白默认态');
  assert.equal(await ed.run(`document.querySelector('#publish input[lang="en"]').parentElement.hidden`), true, '未选外语平台且无英文标题时隐藏英文标题框');
  await until(`document.querySelectorAll('#publish .p-st-row').length === 2`, '展示各平台发布状态');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#publish .p-st-row .p-st')].map(x => x.textContent)`), ['已定时', '已发出']);

  // 勾选 TikTok 露出英文标题并编辑保存
  await ed.run(`document.querySelector('#publish .p-plat[data-p="tiktok"]').click()`);
  await until(`!document.querySelector('#publish input[lang="en"]').parentElement.hidden`, '勾选外语平台露出英文标题框');
  await ed.run(`(() => { const i = document.querySelector('#publish input[lang="en"]'); i.value = 'Demo English Title'; i.dispatchEvent(new Event('change')); })()`);
  await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, '保存成功提示');
  assert.ok(posts.some(p => p.plan?.platforms?.includes('tiktok')), '平台改动已写回');
  assert.ok(posts.some(p => p.titleEn === 'Demo English Title'), '英文标题已写回');
  // 连着改两处：第一处存好、第二处还在存，不写「已保存」；没存上的那处，下回连它一起存
  const kind = () => ed.run(`document.querySelector('#publish .p-state').dataset.kind || ''`), type = (q, val) => ed.run(`(() => { const i = document.querySelector('#publish ${q}'); i.value = '${val}'; i.dispatchEvent(new Event('change')); })()`);
  let open1; const n = posts.length; gate = new Promise(r => { open1 = r; }); await type('.p-input-title', '改一'); await type('input[lang="en"]', 'Two');
  await until(`document.querySelector('#publish .p-state').textContent === '正在保存…'`, '在存'); for (const end = Date.now() + 8000; posts.length === n && Date.now() < end;) await ed.run(`1`);
  let open2; gate = new Promise(r => { open2 = r; }); open1(); for (const end = Date.now() + 8000; posts.length < n + 2 && Date.now() < end;) await ed.run(`1`);
  assert.deepEqual([posts.length, await kind()], [n + 2, ''], '第二处还在存'); open2(); gate = null; await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, '都存好了');
  down = true; await type('.p-input-title', '改二'); await until(`document.querySelector('#publish .p-state').dataset.kind === 'err'`, '没存上');
  down = false; await type('input[lang="en"]', 'Three'); await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, '存上了'); assert.deepEqual([posts.at(-1).title, posts.at(-1).titleEn], ['改二', 'Three']);
  // 只送动过的：开着这一页的时候电脑上定了时、加了标签，手机点平台、改标签不盖掉
  const saved = async (what, act) => { const had = posts.length; await ed.run(act); for (const end = Date.now() + 8000; posts.length === had && Date.now() < end;) await ed.run(`1`); await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, what); return posts.at(-1); };
  const at = '2040-06-08T04:00:00.000Z'; deliverData.plan = { ...deliverData.plan, at }; deliverData.tags = ['日常', '科技', '电脑加的'];
  assert.deepEqual(Object.keys((await saved('点平台', `document.querySelector('#publish .p-plat[data-p="x"]').click()`)).plan), ['platforms']);
  assert.deepEqual((await saved('去标签', `document.querySelector('#publish .p-tag-x').click()`)).tags, { drop: ['日常'] });
  assert.deepEqual([deliverData.plan.at, deliverData.tags], [at, ['科技', '电脑加的']]);
  // 分平台定时：改一个只送那个平台；没存上时连着改两个，下回一起送
  await ed.run(`document.querySelector('#publish .p-each-open').click()`);
  const isoOf = (...a) => new Date(...a).toISOString();
  assert.deepEqual((await saved('抖音单独定', `(() => { const i = document.querySelector('#publish .p-each-row[data-p="douyin"] input'); i.value = '2040-06-09T10:00'; i.dispatchEvent(new Event('change')); })()`)).plan, { times: { douyin: isoOf(2040, 5, 9, 10) } });
  const pick = (p, v) => ed.run(`(() => { const i = document.querySelector('#publish .p-each-row[data-p=${p}] input'); i.value = '${v}'; i.dispatchEvent(new Event('change')); })()`);
  down = true; await pick('bilibili', '2040-06-10T11:00'); await until(`document.querySelector('#publish .p-state').dataset.kind === 'err'`, '没存上');
  down = false; await pick('tiktok', '2040-06-11T12:00'); await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, '存上了');
  assert.deepEqual(posts.at(-1).plan, { times: { bilibili: isoOf(2040, 5, 10, 11), tiktok: isoOf(2040, 5, 11, 12) } });
  assert.deepEqual((await saved('抖音跟随', `document.querySelector('#publish .p-each-row[data-p="douyin"] .p-cp').click()`)).plan, { times: { douyin: '' } });
  assert.equal(await ed.run(`document.querySelector('#publish .p-each-open').textContent`), '各平台分开定时（2 个）');
  // 没存上就切走：回来还在，自己补存；连上网也补存
  const card = c => ed.run(`document.querySelector('#cards button[data-card="${c}"]').click()`), failed = `document.querySelector('#publish .p-state')?.dataset.kind === 'err'`;
  down = true; await type('.p-input-title', '改三'); await until(failed, '没存上');
  await ed.run(`document.querySelector('#publish .p-tag-add').click(); (() => { const i = document.querySelector('#publish .p-tag-input'); i.value = '手机加的'; i.blur(); })()`); await ed.run('pubQueue.then(() => 1)');
  await card('film'); await card('publish');
  await until(`document.querySelector('#publish .p-input-title')?.value === '改三' && [...document.querySelectorAll('#publish .p-tag-text')].map(x => x.textContent).join() === '科技,电脑加的,手机加的' && ${failed}`, '没存上的还在');
  down = false; await ed.run(`window.dispatchEvent(new Event('online'))`); await until(`document.querySelector('#publish .p-state').dataset.kind === 'saved'`, '连上网自己补存');
  assert.deepEqual([posts.at(-1).title, posts.at(-1).tags, deliverData.copy[0].text, deliverData.tags], ['改三', { add: ['手机加的'] }, '改三', ['科技', '电脑加的', '手机加的']]);

  // 英文模式 + 有封面：检查无残留中文、无横向溢出、按钮不折行
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  deliverData = {
    ...deliverData,
    covers: [{ name: '竖版 3:4', url: tinyPng }, { name: '横版 16:9', url: tinyPng }],
    plan: { ...deliverData.plan, times: { bilibili: '2040-06-10T04:00:00.000Z' } },   // 有单独定的：一进来就展开
  };
  const en = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/deliver': () => deliverData,
    '/api/edit/sessions': () => ({ sessions: [{ id: 'p:样片', title: '样片', scheduled: true, when: whenMs }] }),
    '/api/calendar': () => ({ videos: [{ title: '样片', at: whenMs, scheduled: true, platforms: [{ p: 'douyin', at: whenMs, scheduled: true }] }] }),
  }, '&lang=en');
  await en.ed.run(`document.querySelector('#cards button[data-card="publish"]').click()`);
  await en.until(`document.querySelectorAll('#publish .p-cover').length === 2 && document.querySelectorAll('#publish .p-st-row').length === 1`, '英文模式封面与状态渲染完成');
  const left = await en.ed.run(LEFT_CHINESE);
  assert.deepEqual(left, [], `英文模式发布页不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
  const wrapped = await en.ed.run(`[...document.querySelectorAll('#cards button, #publish button')].filter(b => b.offsetParent && b.getClientRects().length > 1).map(b => b.textContent)`);
  assert.deepEqual(wrapped, [], `按钮不应折行: ${wrapped.join(', ')}`);
  assert.equal(await en.ed.run(`document.querySelector('#publish .p-each-open').textContent + document.querySelectorAll('#publish .p-each-row.own:not([hidden])').length`), 'Set times per platform (1)1');
});

test('发布卡片：同名的另一条视频定了时，不当成这一条的；只有名字对得上又重名时不猜', { skip }, async t => {
  const when = Date.now() + 36e5;
  let sessions = [{ id: 'p:甲系列/样片', title: '样片', scheduled: true, when }, { id: 'p:样片', title: '样片', scheduled: false }];
  let asked = 0;
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'), '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/deliver': () => ({ videos: [], covers: [], copy: [{ name: '标题', text: '样片' }], tags: [], plan: { at: '', platforms: [] } }),
    '/api/edit/sessions': () => ({ sessions }),
    '/api/calendar': () => { asked++; return { videos: [{ title: '样片', at: when, scheduled: true, platforms: [{ p: 'douyin', at: when, scheduled: true }] }] }; },
  });
  // 发布状态是面板画好以后另外读的：记下那一次，等它读完、画完再数
  await ed.run('{ const real = loadPublishStatus; loadPublishStatus = box => (window.__status = real(box)); }');
  const rows = async n => {
    await ed.run('loadPublish()');
    await until(`document.querySelector('#publish .p-input-title')`, '发布面板');
    await ed.run('window.__status');
    assert.ok(asked >= n);   // 读完了才数：面板刚画好时，请求可能还没到服务这头
    return ed.run(`document.querySelectorAll('#publish .p-st-row').length`);
  };
  assert.equal(await rows(1), 0);
  sessions = [{ id: 'v:1', title: '样片', scheduled: true, when }, { id: 'v:2', title: '样片', scheduled: true, when }];
  assert.equal(await rows(2), 0);
  sessions = [{ id: 'v:1', title: '样片', scheduled: true, when }];
  await rows(3);
  await until(`document.querySelectorAll('#publish .p-st-row').length === 1`, '只有一条同名的才认');
});

test('预览缓冲与成片下载进度条：缓冲显示百分比与细条；点导出流式显示百分比/MB、可取消、完成提示；安卓事件与英文模式不剩中文', { skip }, async t => {
  let releaseChunk = null, reqCount = 0;
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'done', name: '样片.mp4', size: 20480, url: '/dl/final.mp4' }),
    '/dl/final.mp4': (_u, req, _b, res) => {
      reqCount++;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '20480' });
      res.write(Buffer.alloc(10240, 1));
      releaseChunk = () => { if (!res.writableEnded) { res.write(Buffer.alloc(10240, 2)); res.end(); } };
      res.on('close', () => { releaseChunk = null; });
    },
  }, '&lang=zh');

  await until(`exportState?.status === 'done' && document.getElementById('export').textContent === '导出'`, '已导出成片'); assert.equal(reqCount, 0, '以前导好的，不按不存');

  // 1. 预览缓冲进度：模拟已缓冲 3s / 6s（50%）并在等待缓冲状态
  await ed.run(`(() => {
    const v = document.getElementById('v');
    Object.defineProperty(v, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 3 }) });
    want = true; stalled = true;
    v.dispatchEvent(new Event('progress'));
  })()`);
  await until(`document.getElementById('buf-text').textContent === '正在缓冲 50%'`, '缓冲遮罩写着 50%');
  assert.equal(await ed.run(`document.getElementById('tl-buf').style.width === '50%' && !document.querySelector('.buf-bar, .v-buf') && !document.getElementById('v').controls`), true, '缓冲画在唯一的进度条上');

  // 2. 浏览器流式下载：第一块 50% 停住，能看到百分比/MB 与取消按钮；放完后显示已存到手机
  await ed.run(`document.getElementById('export').click()`);
  await until(`!document.getElementById('dl-box').hidden && /正在下载 50%/.test(document.getElementById('dl-text').textContent) && document.querySelector('#dl-bar i').style.width === '50%'`, '流式下载 50% 进度');
  assert.equal(await ed.run(`!document.getElementById('dl-cancel').hidden`), true, '下载中显示取消按钮');
  releaseChunk();
  await until(`document.getElementById('dl-text').textContent === '已存到手机' && document.querySelector('#dl-bar i').style.width === '100%'`, '下载完成提示');

  // 3. 再次点击并在中途取消
  await ed.run(`document.getElementById('export').click()`);
  await until(`!document.getElementById('dl-box').hidden && !document.getElementById('dl-cancel').hidden && /正在下载 50%/.test(document.getElementById('dl-text').textContent)`, '第二次下载到 50%');
  await ed.run(`document.getElementById('dl-cancel').click()`);
  await until(`document.getElementById('dl-box').hidden && !document.getElementById('export').disabled`, '取消后收起进度条并恢复按钮');
  assert.equal(reqCount, 2);

  // 4. 英文模式 + 安卓原生桥接进度事件：无残留中文、无横向溢出、按钮不折行
  const en = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'done', name: 'demo.mp4', size: 10 * 1024 * 1024, url: '/dl/demo.mp4' }),
    '/dl/demo.mp4': (_u, _req, _b, res) => { res.writeHead(200, { 'Content-Type': 'video/mp4' }); res.end('ok'); },
  }, '&lang=en');
  await en.until(`exportState?.status === 'done' && /^Export$/.test(document.getElementById('export').textContent)`, '英文模式成片就绪');
  await en.ed.run(`(() => {
    window.CatboxAndroid = {};
    const v = document.getElementById('v');
    Object.defineProperty(v, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 3 }) });
    want = true; stalled = true;
    v.dispatchEvent(new Event('progress'));
  })()`);
  await en.until(`/Buffering 50%/.test(document.getElementById('buf-text').textContent)`, '英文缓冲进度');
  await en.ed.run(`document.getElementById('export').click()`);
  // 安卓 App 不把存没存上告诉页面：只说交给手机了，不冒充存好了
  await en.until(`!document.getElementById('dl-box').hidden && /^Handed to your phone/.test(document.getElementById('dl-text').textContent) && document.getElementById('dl-bar').hidden`, '安卓只说交给手机了');
  await en.until(`!document.getElementById('export').disabled`, '按钮恢复');
  assert.deepEqual(await en.ed.run(`[document.getElementById('export').textContent, /^Handed to your phone/.test(document.getElementById('dl-text').textContent)]`), ['Export', true]);
  await en.ed.run(`savingExport = true; dlUrl = exportState.url`);
  await en.ed.run(`window.dispatchEvent(new CustomEvent('catbox-download', { detail: { state: 'downloading', loaded: 5 * 1024 * 1024, total: 10 * 1024 * 1024 } }))`);
  await en.until(`/Downloading 50%/.test(document.getElementById('dl-text').textContent)`, '安卓事件更新英文下载进度');
  const left = await en.ed.run(LEFT_CHINESE);
  assert.deepEqual(left, [], `英文模式下载与缓冲进度不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
  await en.ed.run(`window.dispatchEvent(new CustomEvent('catbox-download', { detail: { state: 'done', loaded: 10 * 1024 * 1024, total: 10 * 1024 * 1024 } }))`);
  await en.until(`/Saved to phone/.test(document.getElementById('dl-text').textContent)`, '安卓事件完成提示');
});

test('批注：预览下面一排按钮、画面冻住、圈画，输入框跟对话页一样；能选已有素材、添加新素材、说话；发送进列表，执行后清空；读不出来不覆盖、没存上不丢；英文无残留中文', { skip }, async t => {
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  let failGet = true, failPost = true, rev = '', savedCues = [], postCount = 0, applied = 0, heard = 0, key = 'k', added = [], words = '放大特写', hush = null;
  const segs = [{ start: 0, end: 4.5, text: '开场介绍' }, { start: 12, end: 18, text: '这里展示核心对比画面' }];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ({ ...ready(key), rev: 'a1b2c3d4e5f60718', duration: 30, width: 720, height: 960 }),
    '/edit/cut/voice': async (_u, req, raw) => { if (req.headers['x-voice-partial']) return { skip: 'none' }; heard = raw.length; if (hush) await hush; return { text: words }; },
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/transcript': () => ({ segments: segs }),
    '/api/edit/upload': u => ({ ok: true, name: u.searchParams.get('name') }),
    '/edit/cut/assets': (_u, req, raw) => { if (req.method === 'POST') { added.push(...JSON.parse(raw).names); return { added: 1 }; } return { media: [{ id: 'm1', name: '对比图.png', kind: 'image', url: '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo.png' }, { id: 'm2', name: '配乐.mp3', kind: 'audio' }, { id: 'm3', name: '长镜头', kind: 'video', duration: 75, url: '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo.png' }, { id: 'm4', name: '没了的', kind: 'image', missing: true }] }; },
    '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo.png': (_u, _req, _b, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(tinyPng); },
    '/edit/cut/cues/apply': () => { applied++; const count = savedCues.length; savedCues = []; rev = ''; return { ok: true, count, cues: [], rev }; },
    '/edit/cut/cues': (_u, req, raw) => {
      if (req.method === 'GET') return failGet ? { code: 500 } : { version: 1, cues: savedCues, rev };
      postCount++;
      if (failPost) return { code: 500 };
      const at = { cues: savedCues, rev }, back = takeCues(at, raw); savedCues = at.cues; rev = at.rev; return back;
    },
  }, '&lang=zh');
  const shotTo = async name => { if (process.env.SHOT) await writeFile(`${process.env.SHOT}-${name}.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')); };
  const see = q => ed.run(`(() => { const e = document.querySelector('${q}'); return !!e && e.offsetParent !== null; })()`), box = q => ed.run(`(() => { const r = document.querySelector('${q}').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right }; })()`);

  await until(`!document.body.classList.contains('empty') && document.getElementById('tl-dur').textContent === '00:30'`, '预览与时间轴就绪');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#cards [data-card]')].map(b => b.textContent)`), ['预览', '素材', '发布']);
  // 读取失败：列表里说一声、给重试，这时不能加（免得覆盖写）
  await until(`document.querySelector('#cues-list button')?.textContent === '重试' && document.getElementById('cue-mark').disabled`, '读取失败给重试');
  failGet = false;
  await ed.run(`document.querySelector('#cues-list button').click()`);
  await until(`!document.getElementById('cue-mark').disabled`, '重试后恢复');
  assert.equal(postCount, 0, '读取失败期间未覆盖写');
  assert.equal(await see('#cue-send'), false, '无批注时没有「执行」');

  // 预览下面一排，写着字，都在屏幕里；只有一条进度条，骑在画面下沿
  const row = await ed.run(`(() => { const s = document.querySelector('.stage').getBoundingClientRect(), bs = [...document.querySelectorAll('.rail button')].filter(b => b.offsetParent), rs = bs.map(b => b.getBoundingClientRect()), t = document.querySelector('.tl-rail').getBoundingClientRect(); return { text: bs.map(b => b.textContent), line: new Set(rs.map(r => Math.round(r.y))).size, below: rs[0].top - s.bottom, right: Math.max(...rs.map(r => r.right)) <= innerWidth, off: Math.abs(t.top + t.height / 2 - s.bottom), n: document.querySelectorAll('[role=slider]').length }; })()`);
  assert.ok(row.line === 1 && row.below > 7 && row.below < 24 && row.right && row.off <= 1.5 && row.n === 1, JSON.stringify(row));
  assert.deepEqual(row.text, ['批注', '版本', '导出'], '没有刷新');
  await shotTo('list0');

  // 停在 15 秒点「批注」：底下出对话框，画面冻住——点画面不放、拖进度条不动
  await ed.run(`(() => { const v = document.getElementById('v'); window.__ct = 15; Object.defineProperty(v, 'error', { configurable: true, get: () => null }); Object.defineProperty(v, 'currentTime', { configurable: true, get: () => window.__ct, set: x => { window.__ct = x; } }); v.dispatchEvent(new Event('timeupdate')); })()`);
  await until(`document.getElementById('tl-prog').style.width === '50%'`, '进度条同步');
  await ed.run(`document.getElementById('cue-mark').click()`);
  await until(`!say.el.hidden && document.querySelector('.cue-when').textContent.startsWith('00:15这里展示核心对比画面')`, '出对话框，带着这一秒的口播');
  assert.deepEqual([await see('#cue-mark'), await see('#export'), await see('#v-play'), await see('.rail'), await see('.tl-track'), await see('.say textarea'), Math.round((await box('.say')).bottom)], [false, false, false, false, false, true, 700], '对话框贴底，别的都收起来');
  // 没画过的人：画面上演示能圈，盖在画面正中、不挡手指
  const hint = () => ed.run(`(() => { const h = document.querySelector('.ink-hint'), r = h.getBoundingClientRect(), c = document.getElementById('ink').getBoundingClientRect(); return [h.hidden ? '' : h.textContent, !!h.querySelector('svg'), h.hidden || (Math.abs(r.top - c.top) < 2 && Math.abs(r.height - c.height) < 2 && getComputedStyle(h).pointerEvents === 'none')]; })()`);
  assert.deepEqual(await hint(), ['在画面上圈出要改的地方', true, true]); await shotTo('guide');
  // 跟对话页的输入框是同一套样式：同样的圆角、发送钮、+ 和麦克风
  assert.deepEqual(await ed.run(`(() => { const g = (q, k) => getComputedStyle(document.querySelector(q))[k]; return [g('.say .box', 'borderRadius'), g('.say .sendbtn', 'width'), g('.say .sendbtn', 'borderRadius'), g('.say .tbtn.add', 'width'), g('.say textarea', 'fontSize')]; })()`), ['18px', '36px', '50%', '36px', '16px']);
  const st = await box('.stage'), mouse = (type, x, y) => ed.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', st.w * .8, st.bottom + 8); await mouse('mouseReleased', st.w * .8, st.bottom + 8);
  await ed.run(`window.played = 0; document.getElementById('v').play = () => { window.played++; return Promise.resolve(); }; document.getElementById('v').click(); document.getElementById('tl-track').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  assert.deepEqual(await ed.run(`[window.__ct, window.played]`), [15, 0], '写的时候画面不动');

  // 在画面上圈一笔、点一下；点画过的那一笔就擦掉；光圈不写不能发
  const ic = await box('#ink'), cx = ic.x + ic.w / 2, cy = ic.y + ic.h / 2;
  await mouse('mousePressed', cx - 60, cy); for (const [dx, dy] of [[-30, -40], [0, -50], [40, -20], [50, 20], [0, 50], [-50, 20]]) await mouse('mouseMoved', cx + dx, cy + dy); await mouse('mouseReleased', cx - 50, cy + 20);
  assert.deepEqual(await hint(), ['画错了，点一下那一笔就擦掉', false, true], '画了第一笔，说一次怎么擦');
  await mouse('mousePressed', cx, cy); await mouse('mouseReleased', cx, cy);
  assert.deepEqual(await ed.run(`[ink.marks.length, ink.marks[0].length > 4, ink.marks[1].length, document.querySelector('.sendbtn').disabled]`), [2, true, 1, true]);
  await mouse('mousePressed', cx + 4, cy + 4); await mouse('mouseReleased', cx + 4, cy + 4);
  assert.deepEqual([await ed.run(`[ink.marks.length, ink.marks[0].length > 4]`), (await hint())[0]], [[1, true], ''], '点那个点，点没了，圈还在');
  await mouse('mousePressed', cx - 30, cy - 38); await mouse('mouseReleased', cx - 30, cy - 38); assert.equal(await ed.run(`ink.marks.length`), 0, '点在圈的线上，圈擦掉');
  await mouse('mousePressed', cx - 60, cy); for (const [dx, dy] of [[0, -50], [50, 20], [-50, 20]]) await mouse('mouseMoved', cx + dx, cy + dy); await mouse('mouseReleased', cx - 50, cy + 20); assert.deepEqual([await ed.run(`ink.marks.length`), (await hint())[0]], [1, ''], '会了就不再说');

  // +：直接出已有素材，右上角能添加新的
  await ed.run(`document.querySelector('.tbtn.add').click()`);
  // 手机的返回先收起面板，再点开接着选
  await until(`!document.querySelector('.menu.pick[data-overlay]').hidden`, '面板开着');
  await ed.run(`document.querySelector('.menu.pick').dispatchEvent(new Event('catboxback'))`);
  assert.equal(await ed.run(`document.querySelector('.menu.pick').hidden`), true, '返回收起面板');
  await ed.run(`document.querySelector('.tbtn.add').click()`);
  await until(`document.querySelectorAll('.menu .pk').length === 3`, '像相册一样一格一格，音频也有');
  const cell = await box('.pk'); assert.ok(cell.w > 120 && Math.abs(cell.w - cell.h) < 1, `大图：${JSON.stringify(cell)}`);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.pk')].map(b => [b.querySelector('.pk-name').textContent, b.querySelector('.pk-long')?.textContent || ''])`), [['对比图.png', ''], ['长镜头', '1:15'], ['配乐.mp3', '']], '画面在前，视频写着多长');
  assert.deepEqual(await ed.run(`[document.querySelectorAll('.menu .item').length, [...document.querySelectorAll('.pk-top > *')].map(x => x.textContent)]`), [0, ['选已有素材', '添加新素材']]);
  // 收起又马上打开：前一次的清单这时才到，不重画、不冲掉已经选的
  await ed.run(`(() => { const real = window.fetch; let n = 0; window.__late = {}; window.fetch = (u, o) => { if (!String(u).includes('/edit/cut/assets?')) return real(u, o); const got = real(u, o); return ++n === 1 ? new Promise(ok => { window.__late.go = () => got.then(x => { ok(x); window.fetch = real; }); }) : got; }; const b = document.querySelector('.tbtn.add'); b.click(); b.click(); b.click(); b.click(); })()`);
  await until(`document.querySelectorAll('.menu .pk').length === 3`, '第二次打开的清单到了');
  await ed.run(`document.querySelectorAll('.pk-tick')[2].click(); window.__late.go().then(() => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r))))).then(() => { window.__late.done = true; })`);
  await until(`window.__late.done`, '晚到的那次也回来了');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.pk-tick')].map(b => b.getAttribute('aria-pressed'))`), ['false', 'false', 'true'], '刚选的还在');
  await ed.run(`document.querySelectorAll('.pk-tick')[2].click()`);
  await ed.run(`document.querySelectorAll('.pk-tick')[1].click(); document.querySelectorAll('.pk-tick')[0].click()`);
  await shotTo('pick');
  await ed.run(`document.querySelectorAll('.pk-tick')[1].click()`);
  assert.equal(await ed.run(`document.querySelector('.pk-done').textContent`), '用这 1 个', '点错了再点一下就不选');
  await ed.run(`document.querySelector('.pk-done').click()`);
  assert.deepEqual(await ed.run(`[document.querySelector('.menu').hidden, say.media.map(m => m.name), document.querySelectorAll('.pics .pic').length, document.querySelector('.sendbtn').disabled]`), [true, ['对比图.png'], 1, false]);
  await ed.run(`(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(20)], '新图.png', { type: 'image/png' })); const i = document.querySelector('.say input[type=file]'); i.files = d.files; i.dispatchEvent(new Event('change')); })()`);
  await until(`say.media.length === 2`, '新素材传好、加进素材表');
  assert.deepEqual([added, await ed.run(`say.media[1]`)], [['新图.png'], { name: '新图.png', kind: 'image', url: '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/%E6%96%B0%E5%9B%BE.png' }]);

  // 说话：录着直接点发送：对话框当场收起、这条马上进列表，在列表里转成字、存到电脑；没存上的写明、能重试，写的、圈的、附的都在
  await ed.run(`navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() { window.micOff = true; } }] });
    window.MediaRecorder = class { constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; } static isTypeSupported() { return true; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob([new Uint8Array(500)]) }); this.onstop(); } };
    (() => { const i = say.field; i.value = '这里'; i.setSelectionRange(2, 2); i.dispatchEvent(new Event('input')); })(); document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1' && !document.getElementById('rectime').hidden && !document.getElementById('recwave').hidden`, '录着');
  await shotTo('write');
  // 弹出键盘（地方只剩一半）：对话框整个露着，画面缩小，圈的还盖在画面上
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 1, mobile: false });
  await until(`innerHeight === 400 && document.querySelector('.say').getBoundingClientRect().bottom <= 400 && (() => { const a = document.getElementById('ink').getBoundingClientRect(), b = document.querySelector('.stage').getBoundingClientRect(); return a.bottom <= b.bottom + 1 && b.height > 40; })()`, '键盘弹出来也写得了');
  await shotTo('keys');
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: false });
  let speak = Promise.withResolvers(); hush = speak.promise;
  assert.deepEqual(await ed.run(`(() => { document.querySelector('.sendbtn').click(); const r = document.querySelector('#cues-list .cue-row'); return [say.el.hidden, noting, ink.marks.length, r?.querySelector('.cue-note').textContent, !!r?.querySelector('.cue-wait .cb-loading'), r?.querySelector('.cue-wait').textContent, document.querySelectorAll('#tl-pins .tl-pin').length, window.micOff]; })()`), [true, false, 1, '这里', true, '识别中', 1, true], '点下去那一刻就在列表里');
  await shotTo('sending'); speak.resolve(); hush = null;
  await until(`document.querySelector('.cue-wait .cue-again')?.textContent === '没存上，点这里再试' && document.querySelector('#cues-list .cue-note').textContent === '这里放大特写'`, '转成字了，没存上的写明');
  await shotTo('unsaved'); assert.equal(heard, 500);
  // 重开页面：没存上的还在，接着自己存
  assert.equal(await ed.run(`JSON.parse(localStorage.getItem('cupcat.cues.p:样片')).length`), 1);
  failPost = false; await ed.run(`document.querySelector('.cue-again').click()`); await until(`!document.querySelector('.cue-wait') && !localStorage.getItem('cupcat.cues.p:样片')`, '点一下再试就存上了');
  await until(`say.el.hidden && document.querySelectorAll('#cues-list .cue-row').length === 1 && document.querySelectorAll('#tl-pins .tl-pin').length === 1 && !document.getElementById('cue-send').hidden && !document.getElementById('cue-send').disabled && document.getElementById('cue-n').textContent === '1'`, '发送后存进列表');
  assert.equal(savedCues[0].rev, 'a1b2c3d4e5f60718', '记着对着哪个版本提的');
  assert.deepEqual([savedCues[0].time, savedCues[0].note, savedCues[0].media.map(m => m.name), savedCues[0].marks.length], [15, '这里放大特写', ['对比图.png', '新图.png'], 1]);
  await shotTo('list');

  // 再提一条：点开不自己听，点一下麦克风才听、再点一下停；按住「批注」直接说、松手停；什么都没说就说一声、不存空的
  await ed.run(`window.__mics = 0; { const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = c => { window.__mics++; return get(c); }; } document.getElementById('cue-mark').click()`);
  assert.deepEqual(await ed.run(`[say.el.hidden, window.__mics, document.querySelector('.tbtn.mic').dataset.rec || document.querySelector('.tbtn.mic').dataset.wait || '']`), [false, 0, ''], '点开不自己听');
  assert.equal((await hint())[0], '', '画过的人不再出引导');
  await ed.run(`document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1' && document.querySelector('.tbtn.add').offsetWidth > 0`, '点了才听，+ 也在');
  await shotTo('listen');
  await ed.run(`document.querySelector('.tbtn.mic').click()`);
  await until(`!document.querySelector('.tbtn.mic').dataset.rec && say.field.value === '放大特写'`, '点一下停、字出来');
  // 上一段还在识别：照样能点开接着录，两段按先后出字
  const tap = () => ed.run(`document.querySelector('.tbtn.mic').click()`), mic = (k, why) => until(`document.querySelector('.tbtn.mic').dataset.${k} === '1'`, why);
  speak = Promise.withResolvers(); hush = speak.promise;
  await tap(); await mic('rec', '录第二段'); await tap(); await mic('wait', '第二段在识别');
  await tap(); await mic('rec', '识别没好也能接着录'); await tap(); speak.resolve(); hush = null;
  await until(`!document.querySelector('.tbtn.mic').dataset.wait && say.field.value === '放大特写放大特写放大特写'`, '两段都出字');
  await ed.run(`document.querySelectorAll('.cue-when button')[1].click(); document.getElementById('cue-mark').click(); document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`, '又在听');
  words = ''; await ed.run(`document.querySelector('.sendbtn').click()`);
  await until(`document.querySelector('.cue-again')?.textContent === '没听到你说什么，点开再试'`, '没听到，列表里写明'); assert.equal(savedCues.length, 1, '空的不存');
  await ed.run(`document.querySelector('.cue-again').click(); document.querySelectorAll('.cue-when button')[1].click()`); assert.equal(await ed.run(`document.querySelectorAll('#cues-list .cue-row').length`), 1, '点开取消就拿掉');
  await ed.run(` document.getElementById('cue-mark').click(); document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`, '又在听');
  await ed.run(`document.querySelectorAll('.cue-when button')[1].click()`);
  // 手指按住：对话框出来（按钮收起来了）就在听，松手停、字出来，对话框留着等发送
  words = '放大特写';
  const spot = () => ed.run(`(() => { const r = document.getElementById('cue-mark').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`), finger = (type, p) => ed.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  await ed.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await finger('touchStart', await spot());
  await until(`!say.el.hidden && document.querySelector('.tbtn.mic').dataset.rec === '1' && !document.getElementById('cue-mark').offsetWidth`, '按住就在听');
  await until(`document.querySelector('.rectime').textContent !== '0:00'`, '按着一直在听');
  await finger('touchEnd');
  await until(`!document.querySelector('.tbtn.mic').dataset.rec && say.field.value === '放大特写' && !say.el.hidden`, '松手停、字出来');
  await ed.run(`document.querySelectorAll('.cue-when button')[1].click()`);
  // 手指点一下：只出对话框，不听
  await ed.run(`window.__mics = 0`);
  await finger('touchStart', await spot()); await finger('touchEnd');
  await until(`!say.el.hidden`, '点一下出对话框');
  assert.deepEqual(await ed.run(`[window.__mics, document.querySelector('.tbtn.mic').dataset.rec || '']`), [0, '']);
  await ed.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await ed.run(`document.querySelectorAll('.cue-when button')[1].click()`);
  assert.equal(postCount, 2, '都没存');

  // 点标记跳回 15 秒并高亮，圈的地方也画出来；按住进度条能拖
  await ed.run(`window.__ct = 0; document.querySelector('#tl-pins .tl-pin').click()`);
  assert.deepEqual(await ed.run(`[window.__ct, document.querySelector('#cues-list .cue-row').classList.contains('active'), ink.marks.length]`), [15, true, 1]);
  await mouse('mousePressed', st.w * .2, st.bottom); await mouse('mouseMoved', st.w * .8, st.bottom);
  assert.deepEqual(await ed.run(`[Math.abs(window.__ct - 24) < .1, document.querySelector('.stage').classList.contains('scrub'), ink.marks.length]`), [true, true, 0]);
  await mouse('mouseReleased', st.w * .8, st.bottom);
  // 点开那条：回到那一秒，圈的、写的、素材都在；取消就回去，什么都不改
  await ed.run(`document.querySelector('#cues-list .cue-main').click()`);
  assert.deepEqual(await ed.run(`[window.__ct, say.field.value, ink.marks.length, say.media.length, [...document.querySelectorAll('.cue-when button')].map(b => b.hidden)]`), [15, '这里放大特写', 1, 2, [false, false]]);
  await ed.run(`document.querySelectorAll('.cue-when button')[1].click()`);
  assert.deepEqual([await see('#cues-list'), await see('.say'), postCount], [true, false, 2]);
  // 执行：一起交出去，列表当场清空，又能提新的
  await ed.run(`document.getElementById('cue-send').click()`);
  await until(`document.getElementById('cue-toast').textContent === '已交给 Agent，改好了点「看新版」' && !document.querySelector('.cue-row') && !document.querySelector('.tl-pin') && document.getElementById('cue-send').hidden && !document.getElementById('cue-mark').disabled`, '执行后清空');
  assert.equal(applied, 1, '已调用 /edit/cut/cues/apply');
  savedCues = [{ id: 'c1', time: 3, note: '放大' }];

  // 英文模式验证无残留中文且无横向溢出
  const en = await open(t, {
    '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/transcript': () => ({ segments: segs }),
    '/edit/cut/assets': () => ({ media: [] }),
    '/edit/cut/cues': () => ({ version: 1, cues: savedCues, rev }),
  }, '&lang=en');
  await en.until(`document.querySelectorAll('#cues-list .cue-row').length === 1 && document.querySelector('#cue-send span').textContent === 'Run'`, '英文模式时间轴与交给 AI 改渲染完成');
  const left = await en.ed.run(LEFT_CHINESE);
  await en.ed.run(`document.getElementById('cue-mark').click()`);
  assert.equal(await en.ed.run(`[...document.querySelectorAll('#cues-panel button, .rail button')].filter(b => b.offsetParent).every(b => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= innerWidth)`), true, '按钮里的字放得下');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-en.png`, Buffer.from((await en.ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  assert.deepEqual(left, [], `英文模式预览时间轴不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
});

test('在 App 里存进手机：外壳答应了，进度就在这一页走，存好、没存上都写在这里；外壳不认得（旧的 App）照旧说交给手机了', { skip }, async t => {
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ready('k'), '/edit/cut/export': () => ({ status: 'done', name: '样片.mp4', size: 100, url: '/dl/final.mp4' }), '/dl/final.mp4': (_u, _q, _b, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); } }, '&lang=zh');
  await until(`exportState?.status === 'done'`, '导好的');
  // 套一层框当外壳：答应接进度
  await ed.run(`(() => { const f = document.createElement('iframe'); f.id = 'in'; f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:99;background:#fff'; window.said = []; window.stops = []; window.agree = true; window.addEventListener('message', e => { if (e.data?.catbox === 'save-cancel') stops.push(e.data.url); }); window.addEventListener('message', e => { if (e.data?.catbox === 'save-here' && !('ok' in e.data)) { said.push(e.data.url); if (agree) e.source.postMessage({ catbox: 'save-here', url: e.data.url, ok: true }, '*'); } }); f.src = location.href + '&in=1'; document.body.append(f); })()`);
  const w = `document.getElementById('in').contentWindow`, text = `${w}.document.getElementById('dl-text').textContent`, doc = `${w}.document`, press = q => ed.run(`${doc}.getElementById('${q}').click()`), tell = d => ed.run(`${w}.postMessage(${JSON.stringify({ catbox: 'download', ...d })}, '*')`);
  await ed.run('window.CatboxAndroid = {}; 1'); await until(`${doc}.getElementById('export') && !${doc}.getElementById('export').hidden && !${doc}.getElementById('export').disabled`, '框里也好了'); await press('export');
  await until(`${text} === '正在存到手机'`, '写在这一页'); assert.match(await ed.run('said[0]'), /^http.*\/dl\/final\.mp4\?download=1$/); const url = await ed.run('said[0]');
  await tell({ url: url.replace('final', 'other'), state: 'done' }); await tell({ url, state: 'downloading', loaded: 40, total: 100 }); await until(`/正在下载 40%/.test(${text})`, '一路走'); assert.equal(await ed.run(`${doc}.getElementById('export').disabled`), true);
  await tell({ url, state: 'done' }); await until(`${text} === '已存到手机' && !${w}.document.getElementById('export').disabled`, '存好了');
  await press('export'); await until(`${text} === '正在存到手机'`, '再存一次'); await tell({ url, state: 'failed' }); await until(`${text} === '下载没成，再试一次' && !${w}.document.getElementById('export').disabled`, '没存上');
  // 存到一半能取消：告诉外壳停，停好了才变回来
  await press('export'); await until(`${text} === '正在存到手机' && !${w}.document.getElementById('dl-cancel').hidden`, '能取消'); await press('dl-cancel'); await until(`stops.length === 1 && ${text} === '正在停下…'`, '告诉外壳'); assert.equal(await ed.run('stops[0]'), url); await tell({ url, state: 'cancelled' }); await until(`${w}.document.getElementById('dl-box').hidden && !${w}.document.getElementById('export').disabled`, '停好了');
  await ed.run('agree = false'); await press('export'); await until(`/^已交给手机下载/.test(${text})`, '旧的 App');
});

test('导出按钮：头一次没问到接着问，不会一直不出来；页面开着时工程又改过，点了先问清楚再存，不存旧成片', { skip }, async t => {
  let exp = { code: 500 }, posts = 0, stream = { ...ready('k'), rev: 'a', duration: 30 }; const got = [];
  const done = n => ({ status: 'done', name: '样片.mp4', size: 2, url: `/dl/${n}.mp4` }), file = n => (_u, _q, _b, res) => { got.push(n); res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '2' }); res.end('ok'); };
  const { ed, until } = await open(t, { '/edit/cut/stream': () => stream, '/edit/cut/export': (_u, req) => { if (req.method === 'POST') { posts++; exp = done('new'); return { status: 'running', progress: 1 }; } return exp; }, '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/dl/old.mp4': file('old'), '/dl/new.mp4': file('new') }, '&lang=zh');
  await until(`v.getAttribute('src')`, '预览来了'); assert.equal(await ed.run(`document.getElementById('export').hidden`), true); exp = done('old'); await until(`!document.getElementById('export').hidden && exportState.status === 'done'`, '接着问，出来了');
  // 工程改了，页面还不知道：点导出不存旧的，重导
  exp = { status: 'stale', url: '/dl/old.mp4' }; await ed.run(`document.getElementById('export').click()`); await until(`document.getElementById('dl-text').textContent === '已存到手机'`, '导好存了'); assert.deepEqual([posts, got], [1, ['new']]);
  // 预览说工程换了一版：自己补问
  exp = { status: 'stale' }; stream = { ...stream, rev: 'b' }; await ed.run('tick(false)'); await until(`exportState.status === 'stale'`, '补问过');
});

test('Agent 正在改、放着的是以前出好的那版：写明是旧版、Agent 正在改；改完照常', { skip }, async t => {
  const old = { ...ready('k1'), rev: 'a', duration: 30 }; let stream = { status: 'working', busy: true, old };
  const { ed, until } = await open(t, { '/edit/cut/stream': () => stream, '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }) }, '&lang=zh');
  await until(`v.src.endsWith('/k1.mp4') && !document.getElementById('v-new').hidden`, '先放旧的、写明'); assert.deepEqual(await ed.run(`[document.getElementById('v-new').textContent, document.getElementById('v-new').disabled, document.getElementById('v-stop').hidden]`), ['你看的是旧版Agent 正在改', true, true]);
  await ed.run(`clearTimeout(timer); tries = 0; Object.defineProperty(document.getElementById('v'), 'error', { configurable: true, get: () => null }); 1`);
  stream = { ...ready('k2'), rev: 'b', duration: 30 }; await ed.run('tick(false)'); await until(`document.getElementById('v-new').textContent === '你看的是旧版看新版' && !document.getElementById('v-new').disabled`, '改完能换');
  // 工程没动过的：现在这一版就是出好的，不写旧版
  stream = { ...ready('k1'), rev: 'a', duration: 30 }; await ed.run('tick(false)'); await until(`document.getElementById('v-new').hidden`, '又是最新的');
});

test('导出能取消：在导、在调响度时底下有进度条和取消；点了先写正在停、不重复发，停好了变回导出；没停成的说一声、还能再点', { skip }, async t => {
  let exp = { status: 'running', progress: 35 }, posts = 0, fail = true, release = null;
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }), '/edit/cut/export': () => exp, '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/export/cancel': async () => { posts++; await new Promise(r => { release = r; }); if (fail) return { code: 500 }; exp = { status: 'idle' }; return exp; } }, '&lang=zh');
  const line = () => ed.run(`(() => { const b = document.getElementById('dl-box'), c = document.getElementById('dl-cancel'); return [b.hidden, document.getElementById('dl-text').textContent, c.hidden || c.offsetWidth === 0, document.getElementById('dl-bar').firstElementChild.style.width]; })()`);
  await until(`document.getElementById('dl-text').textContent === '正在导出'`, '在导'); assert.deepEqual(await line(), [false, '正在导出', false, '35%']);
  // 占着批注列表那一块，跟着页面排，不浮、不盖别的；只在预览页；写批注时让开，完了列表回来（下面取消以后）
  assert.deepEqual(await ed.run(`(() => { const b = document.getElementById('dl-box'), r = b.getBoundingClientRect(), bar = document.getElementById('export').getBoundingClientRect(), c = document.getElementById('dl-cancel').getBoundingClientRect(); return [getComputedStyle(b).position, r.top >= bar.bottom - 1 && r.top - bar.bottom < 40, document.getElementById('cues-panel').offsetHeight, r.height > 150, c.height >= 40 && c.right <= innerWidth]; })()`), ['static', true, 0, true, true]);
  await ed.run(`showCard('assets')`); assert.equal(await ed.run(`document.getElementById('dl-box').offsetWidth`), 0); await ed.run(`showCard('film')`);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-export.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.getElementById('dl-cancel').click()`); await until(`document.getElementById('dl-text').textContent === '正在停下…'`, '正在停'); assert.equal((await line())[2], true);
  await waitFor(() => release, '电脑收到取消'); release(); release = null; await until(`document.getElementById('cue-toast').textContent === '没停下来，再试一次' && !document.getElementById('dl-cancel').hidden`, '没停成');
  exp = { status: 'fixing', why: 'loud', attempt: 1, maxAttempts: 2 }; await ed.run(`exportCheck()`); await until(`document.getElementById('dl-text').textContent === '正在调响度，调好接着导' && !document.getElementById('dl-cancel').hidden`, '在调响度');
  fail = false; await ed.run(`document.getElementById('dl-cancel').click()`); await until(`document.getElementById('dl-text').textContent === '正在停下…'`, '又在停'); await waitFor(() => release, '电脑又收到取消'); release();
  await until(`document.getElementById('dl-box').hidden && document.getElementById('export').textContent === '导出' && !document.getElementById('export').disabled && document.getElementById('export-why').hidden`, '变回导出'); assert.ok(await ed.run(`document.getElementById('cues-panel').offsetHeight > 0`), '批注列表回来'); assert.equal(posts, 2); assert.equal(await ed.run('saveAfter'), false, '取消了就不自己存');
});

test('取消导出还没停下来就换版本：另一版的导出按钮照样出来，旧的那句回话不算数', { skip }, async t => {
  let release = null;
  const { until, ed, text } = await open(t, { '/edit/cut/api/variants': () => two, '/edit/cut/stream': u => ready(u.searchParams.get('variant') || 'main'),
    '/edit/cut/export': u => (u.searchParams.get('variant') ? { status: 'idle' } : { status: 'running', progress: 35 }),
    '/edit/cut/export/cancel': () => new Promise(r => { release = () => r({ status: 'idle' }); }) });
  await until(`!document.getElementById('dl-cancel').hidden && document.querySelectorAll('#vtabs button').length === 2`, '在导');
  await ed.run(`document.getElementById('dl-cancel').click()`); await until(`document.getElementById('dl-text').textContent === '正在停下…'`, '在停');
  await ed.run(`document.querySelectorAll('#vtabs button')[1].click()`);
  await until(`!document.getElementById('export').hidden && !document.getElementById('export').disabled && document.getElementById('dl-box').hidden`, '竖屏的导出按钮');
  release(); await until(`performance.getEntriesByType('resource').some(e => e.name.includes('export/cancel') && e.responseEnd > 0)`, '停下来的回话到了');
  assert.equal(await text('#export'), '导出');
});

test('工程一时是空的：手上的预览照看，不拿导出过的成片顶替；还没有预览时才放成片，出了预览换得回来。新的一版没出来：红条说没出来、点了再试', { skip }, async t => {
  let stream = { status: 'none' };
  const asked = [], { ed, until } = await open(t, { '/edit/cut/stream': u => { asked.push(u.searchParams.get('retry')); return stream; }, '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/deliver': () => ({ videos: [{ name: '成片', url: '/final.mp4' }] }) });
  const src = k => `document.getElementById('v').src.endsWith('/${k}.mp4')`, bar = () => ed.run(`(() => { const b = document.getElementById('v-new'); return b.hidden ? '' : [b.querySelector('b').textContent, b.disabled].join(); })()`);
  await until(src('final'), '没有预览：放成片');
  // 样片的地址都是假的，放不了：不当成播放出错
  await ed.run(`Object.defineProperty(document.getElementById('v'), 'error', { configurable: true, get: () => null })`);
  stream = { ...ready('k'), rev: 'a'.repeat(16) }; await ed.run('tick(false)'); await until(src('k'), '出了预览就换过来');
  stream = { status: 'none' }; await ed.run('tick(false)');
  assert.deepEqual(await ed.run(`[${src('k')}, shownRev]`), [true, 'a'.repeat(16)], '空的时候照看手上这版');
  await ed.run(`renew()`); await until(`document.getElementById('cue-toast').textContent === '现在没有新的预览' && !refreshing`, '点了发现没有，说一声'); assert.equal(await ed.run(src('k')), true);
  stream = { ...ready('k'), rev: 'a'.repeat(16) }; await ed.run('tick(false)'); assert.deepEqual([await ed.run(src('k')), await bar()], [true, '']);
  // 新的一版在出，然后没出来
  stream = { ...ready('k2'), status: 'rendering', mp4: false, mp4Url: '' }; await ed.run('tick(false)'); assert.equal(await bar(), '新版正在生成,true');
  stream = { key: 'k2', status: 'failed', busy: false }; await ed.run('tick(false)'); assert.equal(await bar(), '新版没出来，点此再试,false');
  stream = { ...ready('k2'), status: 'rendering', mp4: false, mp4Url: '' }; await ed.run(`document.getElementById('v-new').click()`); await until(`document.getElementById('v-new').disabled`, '再试'); assert.ok(asked.includes('1'));
  stream = ready('k2'); await ed.run('tick(false)'); await until(`${src('k2')} && document.getElementById('v-new').hidden`, '出来了就换上');
});

test('时间轴：双指捏合放大、一起移动左右看，不带走播放位置；单指拖照放大后的位置算、拖到边上自己滚；双击放大和还原；放得下才写字；改过的地方拖到时说改了什么；播放时跟着翻、自己移开的不拽回来', { skip }, async t => {
  const segments = Array.from({ length: 30 }, (_, i) => ({ start: i * 4, end: i * 4 + 3.8, text: `第${i}句口播` })), shots = Array.from({ length: 24 }, (_, i) => [i * 5, i * 5 + 5]);
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), rev: 'a', duration: 120, shots }), '/edit/cut/changes': () => ({ changes: [{ from: 60, to: 64, kind: 'picture', text: '换了「海边」' }] }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments }), '/edit/cut/cues': () => ({ version: 1, cues: [{ id: 'c1', time: 110, note: '这里' }], rev: 'r' }) }, '&lang=zh');
  await until(`document.querySelectorAll('#tl-shots i').length === 24 && document.querySelectorAll('#tl-chg i').length === 1 && document.querySelectorAll('.tl-pin').length === 1`, '两行都有'); assert.equal(await ed.run(`document.getElementById('tl-track').textContent.includes('口播')`), false, '时间轴上不放字幕');
  await ed.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await ed.run(`(() => { const v = document.getElementById('v'); window.__ct = 30; window.__run = false; for (const [k, get, set] of [['error', () => null], ['currentTime', () => window.__ct, x => { window.__ct = x; }], ['paused', () => !window.__run]]) Object.defineProperty(v, k, { configurable: true, get, ...(set ? { set } : {}) }); syncTimeline(); })()`);
  const r = await ed.run(`(() => { const r = document.getElementById('tl-track').getBoundingClientRect(), b = document.getElementById('cue-mark').getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width, h: r.height, clear: r.bottom < b.top }; })()`); assert.ok(r.h >= 54 && r.h <= 62 && r.clear, JSON.stringify(r));
  const shown = q => ed.run(`[...document.querySelectorAll('${q} u')].filter(u => u.offsetWidth).map(u => u.textContent)`), touch = async (type, ...xs) => { await ed.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map(([f, dy = 0], id) => ({ x: r.x + r.w * f, y: r.y + dy, id })) }); await ed.run(`new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))).then(() => 1)`); };
  const state = () => ed.run(`[Math.round(lane.zoom * 10) / 10, Math.round(lane.pan * 120 * 10) / 10, Math.round(window.__ct * 10) / 10]`);
  assert.deepEqual(await shown('#tl-shots'), [], '全长时放不下字，不写半个字');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-lane1.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  // 捏合：两指中间那一刻（第 60 秒）不动，放大 4 倍；第二根落在框外面一点也算；播放位置还在 30 秒
  await touch('touchStart', [0.45]); await touch('touchStart', [0.45], [0.55, 60]); await touch('touchMove', [0.35], [0.65, 60]); await touch('touchEnd');
  let [z, p, c] = await state(); assert.ok(z > 1.3 && c === 30, `${z} ${c}`); await ed.run(`lane.reset()`);
  await touch('touchStart', [0.4]); await touch('touchStart', [0.4], [0.6]); await touch('touchMove', [0.3], [0.7]); await ed.run(`1`); [z, p, c] = await state(); assert.deepEqual([z, c], [2.8, 30]); assert.ok(Math.abs(p + 60 / z - 60) < 1, '两指中间那一刻不动'); const wide = 0.1 * 4 ** (2 / 3); await touch('touchMove', [0.5 - wide], [0.5 + wide]);
  [z, p, c] = await state(); assert.deepEqual([z, p, c], [4, 45, 30]);
  await touch('touchMove', [0.4 - wide], [0.4 + wide]); assert.deepEqual(await state(), [4, 48, 30], '一起往左移：往后看'); await touch('touchEnd');
  assert.ok((await shown('#tl-shots')).includes('5 秒') && (await shown('#tl-chg'))[0] === '换了「海边」');
  const over = await ed.run(`(() => { const o = document.querySelector('.tl-over'), i = document.getElementById('tl-view').getBoundingClientRect(), r = o.getBoundingClientRect(); return [r.height > 0, Math.round((i.left - r.left) / r.width * 100), Math.round(i.width / r.width * 100), document.documentElement.scrollWidth <= innerWidth]; })()`); assert.deepEqual(over, [true, 40, 25, true]);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-lane2.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  // 单指：框里 45% 是第 61.5 秒，正在改过的地方，冒出改了什么，松手收起
  await touch('touchStart', [0.45]); assert.equal((await state())[2], 61.5); assert.deepEqual(await ed.run(`[document.getElementById('tl-tip').hidden, document.getElementById('tl-tip').textContent]`), [false, '换了「海边」']);
  await touch('touchMove', [0.99]); await until(`lane.pan * 120 > 60`, '拖到边上自己往前滚'); await touch('touchEnd'); assert.equal(await ed.run(`document.getElementById('tl-tip').hidden`), true);
  const kept = await state(); assert.ok(kept[0] === 4 && kept[2] > 85, String(kept));
  // 放着：放大的框跟着播放头翻；自己移开看别处的不拽回来；点批注一定露出来
  await ed.run(`lane.reset(); window.__ct = 10; syncTimeline()`); await touch('touchStart', [0.0]); await touch('touchStart', [0.0], [0.2]); await touch('touchMove', [0.4 - wide], [0.4 + wide]); await touch('touchEnd'); assert.deepEqual((await state()).slice(0, 2), [4, 0]);
  await ed.run(`window.__ct = 29; syncTimeline(); window.__ct = 31; syncTimeline()`); assert.ok((await state())[1] > 25, '翻过去了');
  await touch('touchStart', [0.7]); await touch('touchStart', [0.7], [0.9]); await touch('touchMove', [0.1], [0.3]); await touch('touchEnd'); const away = await state(); assert.ok(away[1] > 40, String(away));
  await ed.run(`window.__ct = 33; syncTimeline(); window.__ct = 33.3; syncTimeline()`); assert.equal((await state())[1], away[1]);
  await ed.run(`document.querySelector('.tl-pin').click()`); const [, left, now] = await state(); assert.ok(now === 110 && left <= 110 && left + 30 >= 110, `${left} ${now}`);
  // 双击：放大着的还原，全长的放大
  // 双击认两下隔多久：页面的钟由测试拨，机器再慢两下也只隔 100 毫秒，隔开的那次正好过了双击的时限
  const tap = async (f, gap = 100) => { await ed.run(`window.__now += ${gap}`); await touch('touchStart', [f]); await touch('touchEnd'); }; await ed.run(`window.__now = performance.now(); performance.now = () => window.__now; 1`);
  await tap(0.5); await tap(0.5); assert.equal((await state())[0], 1); await tap(0.5, 340); assert.equal((await state())[0], 1, '隔久了不算双击'); await tap(0.5); assert.ok((await state())[0] >= 4); await ed.run(`delete performance.now`);
  // 两根手指不用同时：第一根先按住、挪过一点，过一阵第二根才来；抬起一根再放回去；第一根落在画面上、第二根才在时间轴上——都能缩放，播放位置不跑
  const wait = ms => ed.run(`new Promise(r => { const t = performance.now(), go = () => (performance.now() - t > ${ms} ? r(1) : requestAnimationFrame(go)); go(); })`), zoomed = async () => (await state())[0];
  await ed.run(`lane.reset(); window.__ct = 30; syncTimeline()`);
  await touch('touchStart', [0.4]); await wait(700); assert.equal(await ed.run(`getSelection().toString()`), ''); await touch('touchStart', [0.4], [0.6]); await touch('touchMove', [0.2], [0.8]); assert.ok(await zoomed() > 3, '先按住一会儿再放第二根'); assert.equal((await state())[2], 30);
  await touch('touchMove', [0.4], [0.6]); const before = await zoomed(); await touch('touchEnd', [0.4]); assert.equal((await state())[2], 30, '抬起一根：剩下那根不拖走播放位置'); await touch('touchMove', [0.45]); assert.equal((await state())[2], 30);
  await touch('touchStart', [0.45], [0.65]); await touch('touchMove', [0.25], [0.85]); assert.ok(await zoomed() > before * 2, '放回去接着缩放'); await touch('touchEnd');
  await ed.run(`lane.reset()`); await touch('touchStart', [0.4, -150]); await touch('touchStart', [0.4, -150], [0.6]); await touch('touchMove', [0.0, -150], [1.0]); assert.ok(await zoomed() > 1.5, '第一根落在画面上'); await touch('touchEnd');
  assert.deepEqual([await ed.run(`lane.busy`), (await state())[2]], [false, 30]);
  // 写批注时画面冻住：手势都不动
  await ed.run(`openNote(null)`); const held = await state(); await touch('touchStart', [0.4]); await touch('touchStart', [0.4], [0.6]); await touch('touchMove', [0.1], [0.9]); await touch('touchEnd'); assert.deepEqual(await state(), held);
});

test('素材详情：行里不标用没用上，也没有「详情」按钮，点一行就弹窗、点删除和滑开着时不弹，录音也能放；弹窗里能放，底下一条能拖的进度条、标着用进片子的几秒，再往下只有一句拍了什么和片子里用在哪；抖不抖、能不能用、逐段说明都不出现；英文没有残留中文', { skip }, async t => {
  const fit = [{ from: 0, to: 2, ok: false }, { from: 2, to: 8, ok: true }, { from: 8, to: 10, ok: false }], one = { id: 'm1', name: 'one', kind: 'video', duration: 10, used: true, missing: false, fit, reviewing: 'wait', url: '/edit/cut/file/p%3Ax/a.mp4' };
  // 旧版服务会给的那些（fit、reviewing、逐段的好坏）混在里面：页面一样都不画
  let note = null, small = ''; const asked = [];
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/edit/cut/assets': () => ({ media: [one, { ...one, id: 'm2', used: false, name: 'two' }, { ...one, id: 'm3', kind: 'image', name: 'pic', fit: undefined }, { ...one, id: 'm4', kind: 'audio', name: 'voice', fit: undefined, url: '/edit/cut/file/p%3Ax/a.wav' }, { ...one, id: 'm5', name: 'gone', missing: true }, { ...one, id: 'm6', name: 'far', used: false, fit: undefined, url: undefined, outside: true }] }),
    '/edit/cut/assets/delete': () => new Promise(() => {}),
    '/edit/cut/assets/detail': u => {
      if (u.searchParams.get('media') === 'm4') return { ...one, id: 'm4', kind: 'audio', fit: undefined, seconds: 10, used: [{ at: 1, long: 4, from: 2, to: 6 }], note: null };
      return { ...one, id: u.searchParams.get('media'), seconds: 10, used: [{ at: 12, long: 3, from: 3, to: 6, steady: true }], note, ...(small ? { small } : {}) }; },
    '/edit/cut/small/p%3Ax/a.mp4': (u, _q, _r, res) => { asked.push(u.pathname); res.writeHead(404); return void res.end(); } }, '&lang=en');
  await ed.run(`showCard('assets')`); await until(`document.querySelectorAll('#a-list .a-row').length === 6`, '列出来');
  const rows = await ed.run(`[...document.querySelectorAll('#a-list .a-row')].map(r => { return [r.querySelector('.a-badge')?.textContent || '', r.querySelectorAll('svg').length, [...r.querySelectorAll('button')].map(x => x.textContent).join(), r.querySelector('.a-text').getAttribute('role')]; })`);
  assert.deepEqual(rows, [['', 0, 'Delete', 'button'], ['', 0, 'Delete', 'button'], ['', 0, 'Delete', 'button'], ['', 0, 'Delete', 'button'], ['File missing', 0, 'Delete', null], ['', 0, 'Delete', null]]);
  assert.match(await ed.run(`document.querySelectorAll('#a-list .a-row')[5].textContent`), /Outside this project/);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-assets.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  // 汇总那行不折：放不下时按钮换到下一行
  assert.deepEqual(await ed.run(`(() => { const s = document.getElementById('a-sum'), r = document.createRange(); r.selectNodeContents(s); const h = s.closest('.a-head').getBoundingClientRect(); return [new Set([...r.getClientRects()].map(x => Math.round(x.top))).size, s.scrollWidth <= s.clientWidth + 1, [...document.querySelectorAll('.a-head button')].every(b => b.getBoundingClientRect().right <= h.right)]; })()`), [1, true, true]);
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.a-row')].every(r => r.scrollWidth <= r.clientWidth + 1)`), true);
  assert.equal(await ed.run(`/AI|\\ds good/.test(document.getElementById('a-list').textContent) || !!document.querySelector('#a-list .a-steady')`), false, '列表里不标在看、不画细线');
  // 点删除、文件不在的那行、滑开着的那行都不弹；录音弹出来能放
  const opened = () => ed.run(`!!document.getElementById('a-detail')`), tap = async (n, sel = '.a-text') => { const at = await ed.run(`(() => { const r = document.querySelectorAll('#a-list .a-row')[${n}].querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); for (const type of ['mousePressed', 'mouseReleased']) await ed.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }); };
  await tap(1, '.a-del'); assert.equal(await opened(), false); await tap(4); assert.equal(await opened(), false); await tap(5); assert.equal(await opened(), false, '在外面的点了不弹黑框');
  await ed.run(`(() => { const row = document.querySelectorAll('#a-list .a-row')[2], fire = (type, x) => { const t = new Touch({ identifier: 1, target: row, clientX: x, clientY: 120 }); row.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); }; fire('touchstart', 260); fire('touchmove', 220); fire('touchmove', 170); fire('touchend', 170); row.querySelector('.a-text').click(); })()`); assert.equal(await opened(), false, '滑完那一下不算点');
  await tap(3); await until(`document.querySelector('#a-detail audio') && document.querySelector('#a-detail .ad-segs i')`, '录音弹出来');
  const face = name => until(`document.querySelector('#a-detail .v-play').getAttribute('aria-label') === '${name}'`, name); await face('Play recording');
  await ed.run(`(() => { const a = document.querySelector('#a-detail audio'); Object.defineProperty(a, 'paused', { configurable: true, get: () => false }); a.dispatchEvent(new Event('play')); })()`); await face('Pause');
  assert.deepEqual(await ed.run(`[getComputedStyle(document.querySelector('#a-detail .v-play')).display !== 'none', !!document.querySelector('#a-detail video')]`), [true, false], '放着时还看得到暂停；录音没有画面');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-sound.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.querySelector('#a-detail .pv-close').click()`); await until(`!document.getElementById('a-detail')`, '关掉');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-list.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await tap(0);
  await until(`document.querySelectorAll('#a-detail .ad-segs i').length === 1`, '详情');
  const span = await ed.run(`(() => { const l = document.querySelector('.ad-bar').getBoundingClientRect(), v = document.querySelector('#a-detail video'), i = document.querySelector('.ad-segs i'), r = i.getBoundingClientRect(); return { used: [Math.round((r.left - l.left) / l.width * 10), Math.round(r.width / l.width * 10), l.height / r.height > 3, getComputedStyle(i).backgroundColor === getComputedStyle(document.querySelector('.ad-key'), '::before').backgroundColor], keys: [...document.querySelectorAll('.ad-key')].map(x => x.textContent), one: !v.controls && document.querySelectorAll('#a-detail .ad-bar').length === 1, below: l.top >= v.getBoundingClientRect().bottom - 1 }; })()`);
  assert.deepEqual(span, { used: [3, 3, true, true], keys: ['In the film'], one: true, below: true }, '画面底下只有一条，底边一道黄的是用进片子的几秒，没有绿和红');
  await ed.run(`(() => { const f = document.querySelector('#a-detail video'); window.__at = []; f.play = () => { window.__played = (window.__played || 0) + 1; return Promise.resolve(); }; Object.defineProperty(f, 'currentTime', { configurable: true, get: () => window.__at.at(-1) || 0, set: x => window.__at.push(x) }); })()`);
  const lane = await ed.run(`(() => { const r = document.querySelector('#a-detail .ad-bar').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`); for (const type of ['mousePressed', 'mouseReleased']) await ed.send('Input.dispatchMouseEvent', { type, x: lane.x + lane.w / 2, y: lane.y + lane.h / 2, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  assert.ok(Math.abs(await ed.run(`window.__at.at(-1)`) - 5) < 0.2, '点进度条放到那里'); await ed.run(`document.querySelector('.ad-view').click()`); assert.equal(await ed.run('window.__played'), 1, '点画面就放');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-detail0.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  const words = () => ed.run(`[...document.querySelectorAll('#a-detail .ad-words > *')].map(x => x.textContent)`), text = await ed.run(`(() => { const c = document.getElementById('a-detail').cloneNode(true); c.querySelectorAll('[translate=no]').forEach(x => x.remove()); return c.textContent; })()`); assert.doesNotMatch(text, /[\u4e00-\u9fff]/, text);
  assert.deepEqual(await words(), ['Where it’s used in the film', '0:12–0:15Tap to watch'], '没看过的不写什么，也不叫人去点');
  await ed.run(`document.querySelector('#a-detail .pv-close').click()`); await until(`!document.getElementById('a-detail')`, '关掉');
  note = { summary: '海边散步', use: '开头', warn: '有路人露脸', sound: '不用原声', who: '路人', parts: [{ from: 0, to: 2, text: '开拍晃', good: false }, { from: 2, to: 8, text: '走路，光线好', good: true }] };
  await tap(0); await until(`document.getElementById('a-detail')?.textContent.includes('海边散步')`, '写着拍了什么'); assert.deepEqual(await words(), ['海边散步', 'Where it’s used in the film', '0:12–0:15Tap to watch']);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-detail1.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.querySelector('#a-detail .pv-close').click()`); await until(`!document.getElementById('a-detail') && !!document.getElementById('cue-toast')`, '关掉，提示还在页面上');
  // 有小版本先放小的，放不了换原片，不报错
  small = '/edit/cut/small/p%3Ax/a.mp4'; await tap(1); await until(`document.querySelector('#a-detail video')?.getAttribute('src')`, '有画面');
  await waitFor(() => asked.includes(small), '先要的是小版本'); await until(`document.querySelector('#a-detail video').getAttribute('src') === '${one.url}'`, '小的放不了，换原片');
});

test('素材用看过画面起的名字代替文件名：没起好先写文件名、转着圈，起好了原地换上；切英文跟着换；详情里还看得到文件名', { skip }, async t => {
  const title = { zh: '黄昏窗边男子自拍，镜头慢慢移向窗外夜景和街道', en: 'Riding an elevator up' }, media = [{ id: 'm1', name: 'IMG_1', kind: 'image', url: '/edit/cut/file/x/1.png', duration: 0, used: false, naming: true }, { id: 'm2', name: '录音', kind: 'audio', duration: 3, used: true }];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/assets': () => ({ media }), '/edit/cut/assets/detail': u => (u.searchParams.get('media') ? { ...media[0], seconds: 0, inUse: false, used: [], note: null } : { rev: 'r', same: true }),
  }, '&lang=zh');
  const names = `[...document.querySelectorAll('#a-list .a-name')].map(e => e.textContent)`;
  await ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
  await until(`document.querySelectorAll('.a-naming .cb-loading').length === 1`);
  assert.deepEqual(await ed.run(names), ['IMG_1', '录音']);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-naming.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`window.row1 = document.querySelector('#a-list .a-row')`);
  media[0] = { ...media[0], naming: undefined, title };
  await until(`document.querySelector('#a-list .a-name').textContent === '${title.zh}' && !document.querySelector('.a-naming')`);
  assert.equal(await ed.run(`window.row1.isConnected`), true, '原地换，不重画');
  await ed.run(`document.querySelector('#a-list .a-text').click()`);
  await until(`document.querySelector('#a-detail h3')?.textContent === '${title.zh}' && document.querySelector('.ad-file')?.textContent === 'IMG_1'`);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-named.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.getElementById('a-detail').close(); window.postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
  await until(`document.querySelector('#a-list .a-name').textContent === 'Riding an elevator up'`);
});

test('等数据的圈：素材、发布整页在等的落在整页那一点；画面上缓冲的在画面正中，字和取消在圈下面、不出画面', { skip }, async t => {
  const never = () => new Promise(() => {});
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ key: 'k', status: 'rendering', message: '正在出 40%' }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/assets': never, '/edit/cut/deliver': never });
  const shot = async n => { if (process.env.SHOT) await writeFile(`${process.env.SHOT}-ring-${n}.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')); };
  await until(`!document.getElementById('buf').hidden && !document.getElementById('buf-stop').hidden`, '画面上转圈');
  const at = await ed.run(`(() => { const r = s => document.querySelector(s).getBoundingClientRect(), g = r('.stage'), c = r('#buf .cb-cover'), t = r('#buf-text'), b = r('#buf-stop'); return { mid: c.top + c.height / 2 - g.top - g.height / 2, wide: c.width - g.width, gap: t.top - g.top - g.height / 2, order: b.top >= t.bottom, h: g.height, over: b.bottom - g.bottom, inside: b.bottom <= g.bottom && t.left >= g.left && t.right <= g.right }; })()`);
  await shot('buf');
  assert.ok(Math.abs(at.mid) <= 1 && Math.abs(at.wide) <= 1 && at.gap >= 11 && at.order && at.inside, JSON.stringify(at));
  for (const [card, box] of [['assets', '#a-list'], ['publish', '#publish']]) {
    await ed.run(`document.querySelector('#cards button[data-card="${card}"]').click()`);
    await until(`!!document.querySelector('${box} .cb-page')?.checkVisibility()`, `${card} 在等`);
    const [y, x] = await ed.run(`(() => { const e = document.querySelector('${box} .cb-page'), s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(); return [r.top + parseFloat(s.top) - 0.3 * (innerHeight - 26) - 2, r.left + parseFloat(s.left) + 11 - innerWidth / 2]; })()`);
    assert.ok(Math.abs(y) <= 1 && Math.abs(x) <= 1, `${card} ${y} ${x}`); await shot(card);
  }
});

test('素材删除：行上有删除按钮，左滑也露出同一个；能删未用素材；时间轴在用素材 409 拒删并提示；英文模式无残留中文且无横向溢出', { skip }, async t => {
  let media = [
    { id: 'm1', name: '在用口播.mp4', kind: 'video', duration: 30, used: true },
    { id: 'source:废片.png', name: '废片', kind: 'image', duration: 0, used: false },
  ];
  const deleted = [], outside = 'm9';
  let refused = '时间轴上正在用这个素材，不能直接删';
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/assets': () => ({ media }),
    '/edit/cut/assets/delete': (_u, _req, raw, res) => {
      const { mediaId, variant } = JSON.parse(raw || '{}');
      assert.equal(variant, '', '说清是在哪一版的列表里删的');
      const hit = media.find(x => x.id === mediaId);
      if (!hit) return { code: 404 };
      if (hit.used) { res.writeHead(409, { 'Content-Type': 'application/json' }); return void res.end(JSON.stringify({ error: refused })); }
      deleted.push(mediaId);
      media = media.filter(x => x.id !== mediaId);
      return { ok: true, removed: mediaId, trashed: mediaId !== outside };
    },
  }, '&lang=zh');

  await ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
  await until(`document.querySelectorAll('#a-list .a-row').length === 2`, '两个素材已列出');

  const swipe = n => ed.run(`(() => {
    const row = document.querySelectorAll('#a-list .a-row')[${n}];
    const fire = (type, x) => { const t = new Touch({ identifier: 1, target: row, clientX: x, clientY: 120 }); row.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    fire('touchstart', 260); fire('touchmove', 220); fire('touchmove', 170); fire('touchend', 170);
  })()`);
  assert.equal(await ed.run(`[...document.querySelectorAll('#a-list .a-del')].every(b => b.offsetWidth > 0 && b.getBoundingClientRect().right <= innerWidth)`), true, '删除按钮一直看得见');
  // 1. 左滑第一行（在用素材）露出删除键并点击 → 409 拒删并弹出提示，行不移除
  await swipe(0);
  await until(`'swipe' in document.querySelectorAll('#a-list .a-row')[0].dataset`, '左滑展开第一行删除键');
  await ed.run(`document.querySelectorAll('#a-list .a-row')[0].querySelector('.swipe-key').click()`);
  await until(`document.getElementById('cue-toast').textContent === '时间轴上正在用这个素材，不能直接删'`, '时间轴在用素材拒删提示');
  assert.equal(await ed.run(`document.querySelectorAll('#a-list .a-row').length`), 2, '在用素材未被删除');

  // 2. 直接点第二行（未用素材）上的删除按钮 → 成功删除并更新计数
  await ed.run(`document.querySelectorAll('#a-list .a-del')[1].click()`);
  await until(`document.querySelectorAll('#a-list .a-row').length === 1 && document.getElementById('cue-toast').textContent === '已移到电脑的废纸篓'`, '未用素材删除成功');
  assert.deepEqual(deleted, ['source:废片.png']);
  // 说不准用没用的：照服务说的写清楚，行留着；文件不在素材文件夹里的只从表里去掉，不说进了废纸篓
  refused = '有一版剪辑工程读不出来，说不准这个素材用没用，没删；先让 Agent 看看工程';
  await ed.run(`document.querySelector('#a-list .a-del').click()`);
  await until(`document.getElementById('cue-toast').textContent === ${JSON.stringify(refused)} && document.querySelectorAll('#a-list .a-row').length === 1`, '工程读不出来不删');
  media = [...media, { id: outside, name: '共享素材', kind: 'video', duration: 3, used: false }];
  await ed.run(`loadAssets()`);
  await ed.run(`document.querySelectorAll('#a-list .a-del')[1].click()`);
  await until(`document.getElementById('cue-toast').textContent === '已从素材表去掉，原文件没动'`, '不在素材文件夹里的');
  assert.equal(await ed.run(`document.getElementById('a-sum').textContent`), '1 个素材 · 时间轴上用了 1 个');

  // 3. 英文模式验证删除按钮与空溢出
  const en = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/assets': () => ({ media }),
  }, '&lang=en');
  await en.ed.run(`document.querySelector('#cards button[data-card="assets"]').click()`);
  await en.until(`document.querySelector('#a-list .a-del')?.textContent === 'Delete'`, '英文模式删除键翻译正确');
  const left = await en.ed.run(LEFT_CHINESE);
  assert.deepEqual(left, [], `英文模式素材删除不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
});

test('Agent 正在改：没有预览就只说一句；有的照看、照样能提批注；有新的一版不自己换，点「看新版」才换，从看到的地方接着', { skip }, async t => {
  let stream = { status: 'working', busy: true }, cues = [], posts = 0;
  const asked = [];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': u => { asked.push(u.searchParams.get('retry')); return stream; }, '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/assets': () => ({ media: [] }),
    '/edit/cut/cues': (_u, req, raw) => { if (req.method === 'POST') { posts++; const at = { cues }, back = takeCues(at, raw); cues = at.cues; return back; } return { ok: true, version: 1, cues, rev: String(cues.length) }; },
  }, '&lang=zh');
  const say = i => `document.getElementById('${i}').textContent`, src = k => `document.getElementById('v').src.endsWith('/${k}.mp4')`;
  await until(`${say('note')} === 'Agent 正在改，改完自动出预览'`, '说 Agent 正在改');
  assert.equal(await ed.run(`document.body.classList.contains('empty') && getComputedStyle(document.querySelector('.film')).display === 'none'`), true, '不放空的视频框');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-working.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  stream = { ...ready('k'), duration: 30, busy: true };
  await ed.run('tick(false)');
  await until(`!document.body.classList.contains('empty') && ${src('k')} && !document.getElementById('cue-mark').disabled`, 'Agent 在改也能提');
  await ed.run(`Object.defineProperty(document.getElementById('v'), 'error', { configurable: true, get: () => null }); document.getElementById('cue-mark').click(); (() => { const i = window.eval('say').field; i.value = '边改边提'; i.dispatchEvent(new Event('input')); document.querySelector('.sendbtn').click(); })()`);
  await until(`document.querySelectorAll('.cue-row').length === 1 && !document.querySelector('.cue-wait')`, '存上了');
  assert.equal(posts, 1);
  // 又在改：照看，不说什么
  stream = { status: 'working', busy: true };
  await ed.run('tick(false)');
  assert.deepEqual(await ed.run(`[${say('note')}, ${src('k')}, document.getElementById('v-new').hidden, !!document.getElementById('reload')]`), ['', true, true, false], '没新的什么都不写，也没有刷新按钮');
  // 改完出好了新的：不换，画面上写「看新版」；点了才换
  stream = { ...ready('k2'), duration: 30, busy: false };
  await ed.run('tick(false)');
  assert.deepEqual(await ed.run(`[${src('k')}, document.querySelector('#v-new b').textContent, document.getElementById('v-new').disabled]`), [true, '看新版', false]);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-new.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.getElementById('v-new').click()`);
  await until(`${src('k2')} && document.getElementById('v-new').hidden && !refreshing`, '点了才换');
  assert.equal(asked.at(-1), '1', '点的时候 Agent 还在改也照现在的样子出一版');
  // 改到一半出不来（挡脸还没补完这类）、这一轮没问成：照看旧的，一直问下去；出好了画面上写着有新的一版，点它就换
  const waits = async (what, change) => { const n = asked.length; change(); await ed.run('tick(false)'); for (const end = Date.now() + 20000; asked.length < n + 2 && Date.now() < end;) await ed.run(`1`); assert.ok(asked.length >= n + 2, `${what}：还在问`); };
  await waits('出不来', () => { stream = { status: 'failed', busy: true, message: '没出来' }; }); assert.deepEqual(await ed.run(`[${say('note')}, ${src('k2')}]`), ['', true], 'Agent 还在改：不说出不来');
  await waits('没连上', () => { stream = { code: 500 }; }); await waits('回的东西不对', () => { stream = { ...ready('k2'), shots: { length: 1 }, duration: 30 }; });
  stream = { status: 'failed', busy: false }; await ed.run('tick(false)'); await until(`${say('note')} === '预览没出来，点这里再试一次'`, 'Agent 没在改了才说');
  stream = { status: 'failed', busy: false, why: 'cover' }; await ed.run('tick(false)'); await until(`/还没找过脸/.test(${say('note')})`, '挡脸没做完的说清原因');
  // 新版还在出：马上说手上这版旧了，还不能点；写着批注也看得见
  const tag = () => ed.run(`(() => { const b = document.getElementById('v-new'), r = b.getBoundingClientRect(), s = document.querySelector('.stage').getBoundingClientRect(); return [b.innerText.split('\\n').map(x => x.trim()).filter(Boolean).join('|'), b.disabled, r.width >= s.width - 1 && r.top >= s.top - 1 && r.top < s.top + 2]; })()`);
  assert.equal(await ed.run(`document.getElementById('v-new').hidden`), true);
  stream = { ...ready('k3'), status: 'rendering', mp4: false, mp4Url: '', duration: 30, busy: false }; await ed.run('tick(false)'); await until(`!document.getElementById('v-new').hidden`, '新的还在出就说看的是旧版');
  assert.deepEqual(await tag(), ['你看的是旧版|新版正在生成', true, true]); assert.equal(await ed.run(src('k2')), true);
  stream = { ...ready('k3'), duration: 30, busy: false }; await ed.run('tick(false)'); await until(`!document.getElementById('v-new').disabled`, '出好了能点');
  await ed.run(`document.getElementById('cue-mark').click()`); await until(`document.body.classList.contains('noting')`, '写批注'); assert.equal((await tag())[0], '你看的是旧版', '写批注时也写着');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-oldnote.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`say.el.querySelector('.cue-when button:last-child').click()`); await until(`!document.body.classList.contains('noting')`, '取消批注'); assert.deepEqual(await tag(), ['你看的是旧版|看新版', false, true]);
  await ed.run(`window.postMessage({ catbox: 'shown', on: true }, '*')`); await until(`!document.getElementById('v-new').hidden && document.getElementById('v-new').offsetHeight > 30 && ${src('k2')}`, '切回来马上问，画面上写着看的是旧版');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-fresh.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  await ed.run(`document.getElementById('v-new').click()`); await until(`${src('k3')} && document.getElementById('v-new').hidden`, '点它就换');
  // 没有更新的：说一声
  await ed.run(`Object.defineProperty(document.getElementById('v'), 'error', { configurable: true, get: () => null }); renew()`);
  await until(`document.getElementById('cue-toast').textContent === '已经是最新的' && !refreshing`, '已经是最新的');
});

test('选已有素材：几十个也是一格一格的方块，不挤扁、不叠在一起，能往下滚，点哪个选哪个', { skip }, async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64'), at = i => `/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo${i}.png`;
  const media = Array.from({ length: 46 }, (_, i) => (i < 40 ? { id: `m${i}`, name: `片段${i}`, kind: i % 5 ? 'video' : 'image', duration: i % 5 ? i + 3 : 0, used: i >= 33, url: `${at(i)}?v=1` } : { id: `m${i}`, name: `配音${i}`, kind: 'audio', duration: 83, used: false }));
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), duration: 30, width: 720, height: 960 }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/edit/cut/assets': () => ({ media }),
    ...Object.fromEntries(media.slice(0, 40).map((_, i) => [at(i), (_u, _r, _b, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); }])) }, '&lang=zh');
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 632, deviceScaleFactor: 1, mobile: false });
  await until(`!document.getElementById('cue-mark').disabled`, '能提');
  await ed.run(`document.getElementById('cue-mark').click(); document.querySelector('.tbtn.add').click()`);
  await until(`document.querySelectorAll('.pk').length === 46`, '都列出来');
  const bad = () => ed.run(`(() => { const r = [...document.querySelectorAll('.pk')].map(b => b.getBoundingClientRect()), g = document.querySelector('.pk-box'); return { flat: r.filter(x => x.width < 110 || Math.abs(x.width - x.height) > 1).length, stacked: r.filter((x, i) => r.some((y, j) => j > i && y.top < x.bottom - 1 && y.left < x.right - 1 && y.right > x.left + 1)).length, scroll: g.scrollHeight > g.clientHeight * 2, done: document.querySelector('.pk-done').getBoundingClientRect().bottom <= innerHeight }; })()`);
  assert.deepEqual(await bad(), { flat: 0, stacked: 0, scroll: true, done: true });
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-many.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  // 片子里用没用上分两组
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.pk-head')].map(h => [h.textContent, h.nextElementSibling.children.length, h.nextElementSibling.querySelector('.pk-name').textContent])`), [['没用上39', 39, '片段0'], ['已用上7', 7, '片段33']]);
  // 真点：滚到下面，点屏幕上看得见的一格角上的圈，选中的就是它
  const spot = await ed.run(`(() => { document.querySelectorAll('.pk')[31].scrollIntoView({ block: 'center' }); const r = document.querySelectorAll('.pk')[31].getBoundingClientRect(); return { x: r.right - 17, y: r.y + 17 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await ed.send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  assert.deepEqual(await ed.run(`[[...document.querySelectorAll('.pk.on .pk-name')].map(x => x.textContent), document.querySelector('.pk-done').textContent]`), [['片段31'], '用这 1 个']);
  await ed.run(`document.querySelector('.pk-done').click()`);
  assert.deepEqual(await ed.run(`say.media.map(m => m.name)`), ['片段31']);
  // 再点开：选过的还勾着
  await ed.run(`document.querySelector('.tbtn.add').click()`);
  await until(`document.querySelectorAll('.pk').length === 46`, '又列出来');
  assert.deepEqual(await ed.run(`[[...document.querySelectorAll('.pk.on .pk-name')].map(x => x.textContent), document.querySelector('.pk-done').textContent]`), [['片段31'], '用这 1 个']);
});

test('选素材时点画面原地看：视频直接放，左右划换一条，当场选上；返回还在原来的地方，返回键先退回格子', { skip }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pk-view-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=240x320:r=15:d=8', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(dir, 'a.mp4')]); await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', path.join(dir, 'a.mp4'), '-frames:v', '1', path.join(dir, 'a.png')]);
  const mp4 = await readFile(path.join(dir, 'a.mp4')), png = await readFile(path.join(dir, 'a.png')), at = i => `/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/v${i}.mp4`;
  const media = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, name: `片段${i}`, kind: 'video', duration: 8, used: i >= 20, url: at(i) }));
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), duration: 30, width: 720, height: 960 }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/edit/cut/assets': () => ({ media }),
    ...Object.fromEntries(media.map((_, i) => [at(i), (u, _r, _b, res) => { const small = u.searchParams.has('thumb'); if (i === 13 && !small) return { code: 404 }; res.writeHead(200, { 'Content-Type': small ? 'image/png' : 'video/mp4' }); res.end(small ? png : mp4); }])) }, '&lang=zh');
  await ed.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 632, deviceScaleFactor: 1, mobile: true }); await ed.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const shotTo = async n => { if (process.env.SHOT) await writeFile(`${process.env.SHOT}-${n}.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64')); };
  // 手指抬起以后，点按（click）是浏览器稍后才补发的：等页面收到了再往下看；按之前先等刚换的样子画出来，人也是看见了才点
  const tap = async s => { await ed.run(`new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok(1))))`); const p = await ed.run(`(() => { window.__clicked = false; addEventListener('click', () => { window.__clicked = true; }, { capture: true, once: true }); const r = document.querySelector(${JSON.stringify(s)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await ed.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }); await ed.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await until('window.__clicked', `点到 ${s}`); };
  const swipe = async dx => { const p = await ed.run(`(() => { const r = document.querySelector('.pk-stage').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 }; })()`); await ed.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }); for (const k of [0.3, 0.7, 1]) await ed.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + dx * k, y: p.y }] });
    // 划到位停一下再松手：带着惯性松手，紧接着的那一按会被浏览器当成「按住停下」、不算点击
    const at = Date.now() / 1000 + 0.3; await ed.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + dx, y: p.y }], timestamp: at }); await ed.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: at + 0.05 }); };
  const seeing = n => `document.querySelector('.pk-vtop span')?.textContent === '片段${n}'`;
  await until(`!document.getElementById('cue-mark').disabled`, '能提');
  await ed.run(`document.getElementById('cue-mark').click(); document.querySelector('.tbtn.add').click()`); await until(`document.querySelectorAll('.pk').length === 24`, '都列出来');
  await ed.run(`document.querySelectorAll('.pk')[11].scrollIntoView({ block: 'center' }); document.querySelectorAll('.pk')[11].id = 'mine'; 1`); const where = await ed.run(`document.querySelector('.pk-box').scrollTop`);
  await tap('#mine .pk-see'); await until(`${seeing(11)} && document.querySelector('.pk-stage video').currentTime > 0.2`, '点画面就放');
  assert.deepEqual(await ed.run(`[document.querySelector('.pk-vtop b').textContent, document.querySelector('.pk-box').hidden, document.querySelector('.pk-done').getBoundingClientRect().bottom <= innerHeight, document.querySelectorAll('.pk.on').length]`), ['12 / 24', true, true, 0], '只是看，没选上');
  await shotTo('see');
  await tap('.pk-vpick'); assert.deepEqual(await ed.run(`[document.querySelector('.pk-vpick').textContent, document.querySelector('.pk-done').textContent]`), ['已选上', '用这 1 个']);
  await swipe(-140); await until(`${seeing(12)} && document.querySelector('.pk-stage video').currentTime > 0`, '往左划看下一条'); assert.equal(await ed.run(`document.querySelector('.pk-vpick').textContent`), '选这个');
  await swipe(-140); await until(`${seeing(13)} && document.querySelector('.pk-stage').textContent === '这个视频放不了'`, '放不了的说一句'); await swipe(140); await until(seeing(12), '往右划回上一条');
  await ed.run(`document.querySelector('.menu.pick').dispatchEvent(new Event('catboxback'))`);
  assert.deepEqual(await ed.run(`[document.querySelector('.menu.pick').hidden, !!document.querySelector('.pk-view'), document.querySelector('.pk-box').scrollTop, [...document.querySelectorAll('.pk.on .pk-name')].map(x => x.textContent)]`), [false, false, where, ['片段11']], '返回键先退回格子，还在原来的地方');
  await tap('#mine .pk-tick'); assert.equal(await ed.run(`document.querySelectorAll('.pk.on').length`), 0, '点圈直接选、不打开'); await tap('#mine .pk-see'); await until(seeing(11), '又看'); await tap('.pk-vpick'); await tap('.pk-done');
  assert.deepEqual(await ed.run(`[document.querySelector('.menu.pick').hidden, !!document.querySelector('.pk-view'), say.media.map(m => m.name)]`), [true, false, ['片段11']], '看着就能直接用');
});

test('素材详情先同步到手机：点开当场出，不等电脑；重开页面、连不上也有；电脑上有新的自己跟上；没变的不重传', { skip }, async t => {
  const one = (summary, more = {}) => ({ id: 'm1', name: '口播', kind: 'video', duration: 10, used: true, missing: false, fit: [{ from: 0, to: 2, ok: false }, { from: 2, to: 10, ok: true }], url: '/edit/cut/file/p%3Ax/a.mp4', seconds: 10, used: [{ at: 12, long: 3, from: 3, to: 6 }], note: { summary, parts: [] }, ...more });
  let now = one('海边走路'), rev = 'r1', dead = false, never = new Promise(() => {}); const bulk = [];
  const { ed, until } = await open(t, { '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }), '/edit/cut/assets': () => (dead ? never : { media: [now] }),
    '/edit/cut/assets/detail': u => { if (dead || u.searchParams.has('media')) return never; bulk.push(u.searchParams.get('have')); return u.searchParams.get('have') === rev ? { rev, same: true } : { rev, media: [now] }; } }, '&lang=zh');
  await until(`details.map.size === 1`, '没点素材页就同步过来了');
  // 单条的接口一直不回：照样当场出
  const see = () => ed.run(`(() => { showCard('assets'); document.querySelector('#a-list .a-row .a-text').click(); const b = document.getElementById('a-detail'); const got = [b.textContent.includes('海边走路'), !!b.querySelector('.cb-loading'), b.querySelectorAll('.ad-segs i').length]; b.close(); return got; })()`);
  await ed.run(`showCard('assets')`); await until(`document.querySelectorAll('#a-list .a-row').length === 1`, '列出来'); assert.deepEqual(await see(), [true, false, 1], '点下去那一刻就有');
  await ed.run('syncDetails().then(() => 1)'); assert.equal(bulk.at(-1), 'r1', '带着手上那份的版本去问');
  now = one('在厨房做饭'); rev = 'r2'; await ed.run('syncDetails().then(() => 1)'); assert.equal(await ed.run(`details.map.get('m1').note.summary`), '在厨房做饭', '电脑上有新的跟上');
  now = one('海边走路'); rev = 'r3'; await ed.run('syncDetails().then(() => 1)');
  // 没用进片子的，照存着的那份列出来也还是没用上
  now = { ...one('海边走路'), used: [], inUse: false }; rev = 'r4'; await ed.run('syncDetails().then(() => 1)');
  dead = true; await ed.run('window.before = 1; location.reload()').catch(() => {}); await until(`!window.before && typeof openDetail === 'function' && document.readyState === 'complete'`, '重开'); assert.deepEqual(await see(), [true, false, 0], '电脑不回话，清单和详情也有'); assert.match(await ed.run(`document.getElementById('a-sum').textContent`), /0/);
});

test('进度条上一段颜色是一个镜头：占多长画多长、挨着的颜色不一样，点它就是拖到那里，不能单独选；放过的深、没放到的淡；没画面的地方空着；换上新的一版跟着换，上一批改过的几段在上面用线标着', { skip }, async t => {
  let stream = { ...ready('k1'), rev: 'a', duration: 30, shots: [[0, 6], [6, 7.5], [7.5, 21], [24, 30]] }, changed = [], bySeen = null;
  const asked = [], { ed, until } = await open(t, { '/edit/cut/changes': async u => { asked.push(`${u.searchParams.get('from')}:${u.searchParams.get('seen')}`); return { changes: bySeen ? await bySeen(u.searchParams.get('seen')) : changed }; }, '/edit/cut/stream': () => stream, '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/transcript': () => ({ segments: [] }), '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }) }, '&lang=zh');
  const lanes = () => ed.run(`(() => { const r = document.querySelector('.tl-rail').getBoundingClientRect(); return [...document.querySelectorAll('#tl-shots i')].map(i => { const b = i.getBoundingClientRect(); return [(b.left - r.left) / r.width * 30, b.width / r.width * 30].map(x => Math.round(x * 10) / 10); }); })()`);
  await until(`document.querySelectorAll('#tl-shots i').length === 4`, '分段');
  assert.deepEqual(await lanes(), [[0, 6], [6, 1.5], [7.5, 13.5], [24, 6]]);
  const seen = await ed.run(`(() => { const all = [...document.querySelectorAll('#tl-shots i')], c = all.map(i => getComputedStyle(i).backgroundColor), t = document.getElementById('tl-track').getBoundingClientRect(), r = document.querySelector('.tl-rail').getBoundingClientRect(), b = document.getElementById('cue-mark').getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width * 0.4, r.top + r.height / 2); return { differ: c.every((x, i) => !i || x !== c[i - 1]), tall: r.height >= 16, inTrack: r.top >= t.top && r.bottom <= t.bottom, clear: r.bottom < b.top && t.bottom <= b.top + 1, hit: !!hit.closest('#tl-track') && !hit.closest('#tl-shots'), hidden: document.getElementById('tl-shots').getAttribute('aria-hidden') }; })()`);
  assert.deepEqual(seen, { differ: true, tall: true, inTrack: true, clear: true, hit: true, hidden: 'true' });
  await ed.run(`(() => { const v = document.getElementById('v'); window.__ct = 0; Object.defineProperty(v, 'error', { configurable: true, get: () => null }); Object.defineProperty(v, 'currentTime', { configurable: true, get: () => window.__ct, set: x => { window.__ct = x; } }); window.__ct = 12; syncTimeline(); })()`);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#tl-shots i')].map(i => i.className)`), ['past', 'past', 'on', '']);
  assert.equal(await ed.run(`Math.round(parseFloat(document.querySelector('#tl-shots .on').style.getPropertyValue('--done')))`), 33, '正放着的那段放到哪深到哪');
  assert.equal(await ed.run(`document.querySelectorAll('#tl-chg i').length`), 0);
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-shots.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  stream = { ...ready('k2'), rev: 'b', busy: true, duration: 20, shots: [[0, 20]] }; changed = [{ from: 5, to: 10, kind: 'picture', text: 'x', notes: ['换海边', '亮一点'] }, { from: 15, to: 15, kind: 'picture', text: '', notes: ['声音大点'] }];
  await ed.run(`tick(false)`);
  assert.equal((await lanes()).length, 4, '没点不换');
  await ed.run(`renew()`);
  await until(`document.querySelectorAll('#tl-shots i').length === 1`, '跟着新的一版换');
  await until(`document.querySelectorAll('#tl-chg i').length === 2 && document.getElementById('cue-toast').textContent === '你说的 3 条，时间轴上蓝的就是'`, '改过的几段');
  const line = await ed.run(`(() => { const bar = document.querySelector('.tl-rail').getBoundingClientRect(), t = document.getElementById('tl-track').getBoundingClientRect(), [a, b] = [...document.querySelectorAll('#tl-chg i')].map(i => i.getBoundingClientRect()); return { at: Math.round((a.left - bar.left) / bar.width * 100), wide: Math.round(a.width / bar.width * 100), above: a.bottom <= bar.top && a.top >= t.top, seen: b.width >= 5, plain: getComputedStyle(document.querySelector('#tl-chg i')).backgroundImage }; })()`);
  assert.deepEqual([line, asked], [{ at: 25, wide: 25, above: true, seen: true, plain: 'none' }, ['last:', 'last:a']]);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#tl-chg u')].map(u => u.textContent)`), ['换海边；亮一点', '声音大点'], '写着你说的那句');
  // Agent 还在改时看的是半成品，不算一版；改完又变了，还是跟 a 比；关了页面再开还在
  stream = { ...ready('k3'), rev: 'c', duration: 20, shots: [[0, 20]] }; changed = [{ from: 2, to: 4, kind: 'picture', text: '换了一段' }]; await ed.run(`renew()`);
  await until(`document.getElementById('cue-toast').textContent === '改了 1 处，时间轴上蓝的就是' && document.querySelector('#tl-chg u').textContent === '换了一段'`, '在对话里说的写改了什么'); assert.equal(asked.at(-1), 'last:a');
  await ed.run(`window.__old = true; location.reload()`); await until(`!window.__old && document.querySelectorAll('#tl-chg i').length === 1`, '重开还在'); assert.equal(asked.at(-1), 'last:a');
  // 又存了一次、画面没变：跟刚看过的那版比是空的，接着跟再上一版比，蓝条不丢；关了页面再开也还在
  // 比到一半就关了页面也接得上
  let over; const half = new Promise(r => { over = () => r([]); }); bySeen = () => half; stream = { ...ready('k4'), rev: 'd', duration: 20, shots: [[0, 20]] }; await ed.run(`renew()`); for (const end = Date.now() + 8000; !asked.includes('last:c') && Date.now() < end;) await ed.run(`1`);
  asked.length = 0; bySeen = seen => (seen === 'a' ? changed : []); await ed.run(`window.__old = true; location.reload()`); await until(`!window.__old && typeof shownKey !== 'undefined' && shownKey === 'k4' && document.querySelectorAll('#tl-chg i').length === 1`, '蓝条还在'); over(); assert.deepEqual([...new Set(asked)], ['last:c', 'last:a']);
  await ed.run(`window.__old = true; location.reload()`); await until(`!window.__old && document.querySelectorAll('#tl-chg i').length === 1`, '重开还在'); assert.equal(asked.at(-1), 'last:a');
  bySeen = null; changed = null; stream = { ...ready('k6'), rev: 'e', duration: 20, shots: [[0, 20]] }; await ed.run(`renew()`); await until(`shownKey === 'k6' && !document.querySelector('#tl-chg i')`, '比不出来的不标');
  if (process.env.SHOT) await writeFile(`${process.env.SHOT}-chg.png`, Buffer.from((await ed.send('Page.captureScreenshot', {})).result.data, 'base64'));
  stream = { ...ready('k5'), duration: 20 }; await ed.run(`renew()`);
  await until(`!document.querySelector('#tl-shots i') && !document.getElementById('tl-track').classList.contains('shots')`, '没有镜头的照旧一条线');
});

test('批注发送当场完成：连发几条不等电脑，断着网也进列表；重开页面还在、通了自己存；没听到的能点开接着写；执行先等存完', { skip }, async t => {
  let cues = [], rev = '', down = true, words = '', applied = null, speak = null; const posts = [];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }), '/edit/cut/export': () => ({ status: 'idle' }), '/edit/cut/assets': () => ({ media: [] }), '/edit/cut/transcript': () => ({ segments: [] }),
    '/edit/cut/voice': async (_u, req) => { if (req.headers['x-voice-partial']) return { skip: 'none' }; const said = words; await speak?.promise; return { text: said }; },
    '/edit/cut/cues/apply': () => { applied = cues.map(c => c.note); cues = []; rev = 'z'; return { ok: true, cues, rev }; },
    '/edit/cut/cues': (_u, req, raw) => { if (req.method === 'GET') return { version: 1, cues, rev }; if (down) return null; posts.push(JSON.parse(raw).ops.length); const at = { cues, rev }, back = takeCues(at, raw); ({ cues, rev } = at); return back; },
  });
  const notes = () => ed.run(`[...document.querySelectorAll('#cues-list .cue-note')].map(x => x.textContent)`), clean = `!document.querySelector('.cue-wait')`;
  const setup = () => until(`!document.getElementById('cue-mark').disabled`, '能提').then(() => ed.run(`(() => { const v = document.getElementById('v'); window.__ct = 3; Object.defineProperty(v, 'currentTime', { configurable: true, get: () => window.__ct, set: x => { window.__ct = x; } }); window.write = (at, text) => { v.currentTime = at; document.getElementById('cue-mark').click(); say.field.value = text; say.field.dispatchEvent(new Event('input')); document.querySelector('.sendbtn').click(); return [noting, document.querySelectorAll('#cues-list .cue-row').length]; }; })()`));
  await setup();
  assert.deepEqual(await ed.run(`[write(3, '第一条'), write(5, '第二条'), write(8, '第三条')]`), [[false, 1], [false, 2], [false, 3]], '一条接一条，不等');
  await until(`document.querySelectorAll('.cue-again').length === 3`, '断着：写明没存上'); assert.deepEqual(await notes(), ['第一条', '第二条', '第三条']);
  // 没存上就执行：说一声，不交半截的
  await ed.run(`document.getElementById('cue-send').click()`); await until(`document.getElementById('cue-toast').textContent === '有批注还没存上，存好了再执行' && !document.getElementById('cue-send').disabled`, '先存完'); assert.equal(applied, null);
  // 重开：还在，通了自己存，一次存齐
  await ed.run('window.before = 1; location.reload()').catch(() => {}); await until(`!window.before && document.querySelectorAll('#cues-list .cue-row').length === 3`, '重开还在');
  down = false; await until(clean, '通了自己存'); assert.deepEqual([cues.map(c => c.note), posts.at(-1), await ed.run(`localStorage.getItem('cupcat.cues.p:样片')`)], [['第一条', '第二条', '第三条'], 3, null]);
  // 删掉也当场没
  await setup(); assert.equal(await ed.run(`(() => { document.querySelector('#cues-list .cue-main').click(); [...document.querySelectorAll('.cue-when button')].find(b => b.textContent === '删除').click(); return document.querySelectorAll('#cues-list .cue-row').length; })()`), 2); await until(clean, '删的也存上'); await waitFor(() => cues.length === 2, '电脑上也没了');
  // 说了没听出来：那条写明，点开原来的框接着写
  await ed.run(`navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] }); window.MediaRecorder = class { constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; } static isTypeSupported() { return true; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable({ data: new Blob([new Uint8Array(500)]) }); this.onstop(); }, 50); } }; document.getElementById('v').currentTime = 12; document.getElementById('cue-mark').click(); document.querySelector('.tbtn.mic').click()`);
  await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`, '录着'); await ed.run(`document.querySelector('.sendbtn').click()`); await until(`document.querySelector('.cue-again')?.textContent === '没听到你说什么，点开再试'`, '没听到'); assert.equal(cues.length, 2, '空的不存');
  await ed.run(`document.querySelector('.cue-again').click()`); assert.deepEqual(await ed.run(`[noting, say.el.hidden, document.querySelectorAll('.say').length]`), [true, false, 1]);
  words = '补一句'; await ed.run(`document.querySelector('.tbtn.mic').click()`); await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`, '又录');
  // 话还在转就关了页面：重开还在，写好的字和圈都在，写明没转成；点开接着写，这次存上
  speak = Promise.withResolvers(); await ed.run(`(() => { const i = say.field; i.value = '半句'; i.dispatchEvent(new Event('input')); document.querySelector('.sendbtn').click(); })()`);
  await until(`document.querySelectorAll('#cues-list .cue-row').length === 3 && !!document.querySelector('.cue-wait .cb-loading')`, '在转'); await ed.run('window.before = 1; location.reload()').catch(() => {});
  await until(`!window.before && document.querySelector('.cue-again')?.textContent === '没转成字，点开再试'`, '重开写明没转成'); assert.deepEqual(await notes(), ['第二条', '第三条', '半句']); assert.equal(cues.length, 2, '没弄完的不自己交'); speak.resolve(); speak = null;
  await setup(); await ed.run(`document.querySelector('.cue-again').click()`); assert.equal(await ed.run('say.field.value'), '半句');
  await ed.run(`navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] }); window.MediaRecorder = class { constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; } static isTypeSupported() { return true; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable({ data: new Blob([new Uint8Array(500)]) }); this.onstop(); }, 30); } }; (() => { const i = say.field; i.value = ''; i.dispatchEvent(new Event('input')); document.querySelector('.tbtn.mic').click(); })()`); await until(`document.querySelector('.tbtn.mic').dataset.rec === '1'`, '又录');
  // 话还在转就点执行：等它存完一起交
  await ed.run(`document.querySelector('.sendbtn').click(); document.getElementById('cue-send').click()`); await waitFor(() => applied, '交出去'); assert.deepEqual(applied, ['第二条', '第三条', '补一句']); await until(`document.querySelectorAll('#cues-list .cue-row').length === 0`, '列表清空');
});

test('待改批注跟着版本走：只列、只发现在看的这一版的；改着的那条被 AI 处理掉了，发送不丢写好的话、别处改的也还在', { skip }, async t => {
  let cues = [{ id: 'zh1', offset: 0, time: 1, note: '默认版的' }, { id: 'tall1', variant: 'tall', offset: 0, time: 2, note: '竖屏的' }], rev = 'r1', lost = '';
  const sent = [], asked = [];
  const { ed, until } = await open(t, {
    '/edit/cut/api/variants': () => two,
    '/edit/cut/stream': u => ({ ...ready(u.searchParams.get('variant') || 'main'), duration: 30 }),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/assets': () => ({ media: [] }),
    '/edit/cut/transcript': u => { asked.push(u.searchParams.get('variant')); return { segments: [{ start: 0, end: 30, text: u.searchParams.get('variant') === 'tall' ? '竖屏的口播' : '横屏的口播' }] }; },
    '/edit/cut/cues/apply': (_u, _req, raw) => { if (lost) { if (lost === 'sent') { cues = cues.filter(c => c.variant !== 'tall'); rev = 'r1a'; } return null; } sent.push(JSON.parse(raw)); return { ok: true, count: 1, cues, rev }; },
    '/edit/cut/cues': (_u, req, raw, res) => {
      if (req.method === 'GET') return { version: 1, cues, rev };
      const at = { cues, rev }, back = takeCues(at, raw); ({ cues, rev } = at); return back;
    },
  });
  const notes = `[...document.querySelectorAll('#cues-list .cue-note')].map(x => x.textContent).join()`;
  await until(`${notes} === '默认版的' && document.querySelectorAll('#tl-pins .tl-pin').length === 1 && document.querySelectorAll('#vtabs button').length === 2`, '只列默认版的');
  await ed.run(`document.querySelectorAll('#vtabs button')[1].click()`);
  await until(`${notes} === '竖屏的' && !document.getElementById('cue-mark').disabled && captionSegs[0]?.text === '竖屏的口播'`, '换了版本只列那一版的，字幕也换');
  assert.deepEqual([asked.at(0), asked.at(-1)], ['', 'tall']);
  await ed.run(`document.getElementById('cue-send').click()`);
  await until(`!cuesSending && document.getElementById('cue-toast').textContent === '已交给 Agent，改好了点「看新版」'`, '发出去');
  assert.deepEqual(sent, [{ id: 'p:样片', variant: 'tall' }]);
  // 交出去了、回话断在路上：重读一遍，电脑上已经撤掉就当交出去了，不叫人再点；真没交出去的才说没交
  const all = cues; lost = 'sent'; await ed.run(`document.getElementById('cue-toast').textContent = ''; document.getElementById('cue-send').click()`);
  await until(`!cuesSending && document.getElementById('cue-toast').textContent === '已交给 Agent，改好了点「看新版」' && ${notes} === ''`, '回话断了也看得出交出去了');
  cues = all; rev = 'r1b'; await ed.run('loadCues()'); lost = 'none'; await ed.run(`document.getElementById('cue-send').click()`);
  await until(`!cuesSending && /^没交出去/.test(document.getElementById('cue-toast').textContent) && ${notes} === '竖屏的'`, '真没交出去'); lost = '';
  // 打开竖屏那条改字，这时 AI 把它处理完清掉了
  await ed.run(`document.querySelector('#cues-list .cue-main').click()`);
  cues = cues.filter(c => c.id !== 'tall1'); rev = 'r2';
  await ed.run(`(() => { const i = say.field; i.value = '再放大一点'; i.dispatchEvent(new Event('input')); document.querySelector('.sendbtn').click(); })()`);
  await until(`say.el.hidden && ${notes} === '再放大一点' && !document.querySelector('.cue-wait')`, '别处改过：自己并上再存，不用再点');
  assert.deepEqual(cues.map(c => [c.id, c.variant, c.note, c.after]), [['zh1', undefined, '默认版的', undefined], ['tall1', 'tall', '再放大一点', '竖屏的口播']]);
});
