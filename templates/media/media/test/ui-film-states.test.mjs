// 手机预览页（/edit/cut/film）的不顺当的时候：换版本后旧版本的回话晚到不算数；断网点导出能再点；导出没成写明原因、不露命令和路径；
// 预览接口出错说连不上；英文界面各状态不剩中文。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = !CHROME && '这台机器上没有 chrome-headless-shell';

// answers：路径 → (url, req) => 回什么；回 null 就断开
async function open(t, answers, query = '&lang=zh') {
  const cut = createEditCut({ vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/edit/cut/film') return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) });
    const file = /^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname) ? path.join(root, 'cut', path.basename(url.pathname)) : /^\/lang(-en)?\.js$/.test(url.pathname) ? path.join(root, 'web', url.pathname.slice(1)) : '';
    if (file) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(file)); }
    let rawBody = '';
    if (req.method === 'POST') { for await (const c of req) rawBody += c; }
    else req.resume();
    const make = answers[url.pathname], got = make ? await make(url, req, rawBody, res) : { code: 404 };
    if (res.writableEnded || res.headersSent) return;
    if (got === null) return req.socket.destroy();
    json(got.code ? {} : got, got.code || 200);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 160; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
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
  assert.equal(await text('#export'), '导出高清版');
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
  const left = () => ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (/[\\u4e00-\\u9fff]/.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`);
  await until(`/Making the preview/.test(document.getElementById('note').textContent)`, '生成中');
  await until(`/Exporting/.test(document.getElementById('export').textContent)`, '导出中');
  assert.deepEqual(await left(), []);
  // 响度没达标的几种说法
  const detail = '实测 -17.0 LUFS / -0.2 dBTP，目标 -14±1 LUFS / ≤ -1 dBTP';
  for (const [s, say] of [
    [{ status: 'fixing', why: 'loud', detail, attempt: 1, maxAttempts: 2 }, /Sent to Agent.*1\/2/], [{ status: 'fixing', why: 'loudness', attempt: 2, maxAttempts: 2 }, /Sent to Agent.*2\/2/],
    [{ status: 'running', progress: 1 }, null],
  ]) {
    exp = s;
    if (say) await until(`${say}.test(document.getElementById('export-why').textContent)`, JSON.stringify(s)); else await until(`/Exporting 1%/.test(document.getElementById('export').textContent)`, '又在导');
    assert.deepEqual(await left(), []);
  }
  for (const s of [{ status: 'failed', why: 'loud', detail }, { status: 'failed', why: 'loud', detail, exhausted: true, attempt: 2, maxAttempts: 2 }, { status: 'failed', why: 'loudness' }]) {
    await ed.run(`paintExport(${JSON.stringify(s)})`);
    await until(`/Loudness|loudness/.test(document.getElementById('export-why').textContent)`, JSON.stringify(s));
    assert.deepEqual(await left(), []);
  }
  stream = ready('k'); exp = { status: 'done', name: 'x.mp4', url: '/x.mp4' };
  await until(`/6 s/.test(document.getElementById('note').textContent) && /Save to phone/.test(document.getElementById('export').textContent)`, '出好了');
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
  assert.ok(box.h >= 400 && box.h <= 560, `竖屏 3:4 预览高度应合理撑满上方区域，实际 ${box.h}px`);
});

test('发布卡片：展示封面/空态、文案与标签编辑写回、外语平台联动英文标题、排期与平台状态，英文模式不剩中文且无横向溢出', { skip }, async t => {
  const posts = [];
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
        posts.push(body);
        if ('title' in body) deliverData.copy[0] = { name: '标题', text: body.title };
        if ('titleEn' in body) {
          const hit = deliverData.copy.find(c => c.name === '英文标题');
          if (hit) hit.text = body.titleEn;
          else if (body.titleEn) deliverData.copy.splice(1, 0, { name: '英文标题', text: body.titleEn });
        }
        if ('tags' in body) deliverData.tags = body.tags;
        if ('plan' in body) deliverData.plan = body.plan;
        return { title: deliverData.copy[0]?.text || '', titleEn: deliverData.copy.find(c => c.name === '英文标题')?.text || '', tags: deliverData.tags, plan: deliverData.plan };
      }
      return deliverData;
    },
    '/api/edit/sessions': () => ({ sessions: [{ id: 'p:样片', title: '样片', scheduled: true, when: whenMs }] }),
    '/api/calendar': () => ({ videos: [{ title: '样片', at: whenMs, scheduled: true, platforms: [{ p: 'douyin', at: whenMs, scheduled: true }, { p: 'bilibili', at: Date.now() - 3600 * 1000, scheduled: false }] }] }),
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

  // 英文模式 + 有封面：检查无残留中文、无横向溢出、按钮不折行
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  deliverData = {
    ...deliverData,
    covers: [{ name: '竖版 3:4', url: tinyPng }, { name: '横版 16:9', url: tinyPng }],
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
  const left = await en.ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (/[\\u4e00-\\u9fff]/.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`);
  assert.deepEqual(left, [], `英文模式发布页不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
  const wrapped = await en.ed.run(`[...document.querySelectorAll('#cards button, #publish button')].filter(b => b.offsetParent && b.getClientRects().length > 1).map(b => b.textContent)`);
  assert.deepEqual(wrapped, [], `按钮不应折行: ${wrapped.join(', ')}`);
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

test('预览缓冲与成片下载进度条：缓冲显示百分比与细条；点存到手机流式显示百分比/MB、可取消、完成提示；安卓事件与英文模式不剩中文', { skip }, async t => {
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

  await until(`document.getElementById('export').textContent === '存到手机'`, '已导出成片');

  // 1. 预览缓冲进度：模拟已缓冲 3s / 6s（50%）并在等待缓冲状态
  await ed.run(`(() => {
    const v = document.getElementById('v');
    Object.defineProperty(v, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 3 }) });
    want = true; stalled = true;
    v.dispatchEvent(new Event('progress'));
  })()`);
  await until(`document.getElementById('buf-text').textContent === '正在缓冲 50%' && document.querySelector('#buf-bar i').style.width === '50%'`, '缓冲遮罩显示 50% 进度条');
  assert.equal(await ed.run(`!document.getElementById('v-buf').hidden && document.querySelector('#v-buf i').style.width === '50%'`), true, '播放器底部细缓冲条显示 50%');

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
  await en.until(`/Save to phone/.test(document.getElementById('export').textContent)`, '英文模式成片就绪');
  await en.ed.run(`(() => {
    window.CatboxAndroid = {};
    const v = document.getElementById('v');
    Object.defineProperty(v, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 3 }) });
    want = true; stalled = true;
    v.dispatchEvent(new Event('progress'));
  })()`);
  await en.until(`/Buffering 50%/.test(document.getElementById('buf-text').textContent)`, '英文缓冲进度');
  await en.ed.run(`document.getElementById('export').click()`);
  await en.until(`!document.getElementById('dl-box').hidden && /Saving to phone/.test(document.getElementById('dl-text').textContent)`, '安卓降级展示带大小的不定进度条');
  await en.ed.run(`window.dispatchEvent(new CustomEvent('catbox-download', { detail: { state: 'downloading', loaded: 5 * 1024 * 1024, total: 10 * 1024 * 1024 } }))`);
  await en.until(`/Downloading 50%/.test(document.getElementById('dl-text').textContent)`, '安卓事件更新英文下载进度');
  const left = await en.ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (/[\\u4e00-\\u9fff]/.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`);
  assert.deepEqual(left, [], `英文模式下载与缓冲进度不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
  await en.ed.run(`window.dispatchEvent(new CustomEvent('catbox-download', { detail: { state: 'done', loaded: 10 * 1024 * 1024, total: 10 * 1024 * 1024 } }))`);
  await en.until(`/Saved to phone/.test(document.getElementById('dl-text').textContent)`, '安卓事件完成提示');
});

test('预览页可视化时间轴与待改批注（delta）：轨道标记针、按当前秒数打点、交给 AI 改、读取失败防清空与保存保草稿、英文无残留中文且无溢出', { skip }, async t => {
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  let failGet = true, failPost = true, rev = '', savedCues = [], postCount = 0, applied = 0;
  const segs = [{ start: 0, end: 4.5, text: '开场介绍' }, { start: 12, end: 18, text: '这里展示核心对比画面' }];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/transcript': () => ({ segments: segs }),
    '/edit/cut/assets': () => ({ media: [{ id: 'm1', name: '对比图.png', kind: 'image', url: '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo.png' }] }),
    '/edit/cut/file/p%3A%E6%A0%B7%E7%89%87/sources/demo.png': (_u, _req, _b, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(tinyPng); },
    '/edit/cut/cues/apply': () => { applied++; return { ok: true, count: savedCues.length }; },
    '/edit/cut/cues': (_u, req, raw) => {
      if (req.method === 'GET') return failGet ? { code: 500 } : { version: 1, cues: savedCues, rev };
      postCount++;
      if (failPost) return { code: 500 };
      const body = JSON.parse(raw || '{}');
      savedCues = body.cues || [];
      rev = `rev-${postCount}`;
      return { ok: true, version: 1, cues: savedCues, rev };
    },
  }, '&lang=zh');

  // 顶部回归 3 张子卡（预览 / 素材 / 发布），总时长同步到时间轴
  await until(`!document.body.classList.contains('empty') && document.getElementById('tl-dur').textContent === '00:30'`, '预览与时间轴就绪');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#cards button')].map(b => b.textContent)`), ['预览', '素材', '发布']);

  // P0：读取失败显示「重试批注」且不发起覆盖写
  await until(`document.getElementById('cue-mark').textContent === '重试批注'`, '读取失败显示重试批注');
  failGet = false;
  await ed.run(`document.getElementById('cue-mark').click()`);
  await until(`!document.getElementById('cue-mark').disabled && document.getElementById('cue-mark').textContent === '＋ 标记 00:00'`, '重试后恢复标记按钮');
  assert.equal(postCount, 0, '读取失败期间未覆盖写');
  assert.equal(await ed.run(`document.getElementById('cue-send').hidden`), true, '无批注时隐藏交给 AI 改按钮');

  // 模拟视频停在 15 秒（50%），按钮与时间轴进度同步
  await ed.run(`(() => { const v = document.getElementById('v'); Object.defineProperty(v, 'currentTime', { configurable: true, get: () => window.__ct ?? 15, set: x => { window.__ct = x; } }); v.dispatchEvent(new Event('timeupdate')); })()`);
  await until(`document.getElementById('cue-mark').textContent === '＋ 标记 00:15' && document.getElementById('tl-prog').style.width === '50%'`, '按钮与时间轴进度同步');
  await ed.run(`document.getElementById('cue-mark').click()`);
  await until(`!document.getElementById('cue-backdrop').hidden && document.getElementById('cue-ctx').textContent.includes('这里展示核心对比画面')`, '打开抽屉并自动附带当前秒数口播上下文');
  assert.equal(await ed.run(`document.getElementById('cue-ok').disabled`), true, '空点禁用');

  // P1：保存失败不关抽屉不丢草稿，恢复后保存成功并画出时间轴标记针与「交给 AI 改」按钮
  await ed.run(`document.querySelector('#cue-assets .cue-pick').click()`);
  await ed.run(`(() => { const i = document.getElementById('cue-note-in'); i.value = '这里放大特写'; i.dispatchEvent(new Event('input')); document.getElementById('cue-ok').click(); })()`);
  await until(`document.getElementById('cue-toast').textContent === '标记没存上，请重试'`, '保存失败提示');
  assert.equal(await ed.run(`document.getElementById('cue-backdrop').hidden`), false, '失败后抽屉保持打开');
  assert.equal(await ed.run(`document.getElementById('cue-note-in').value`), '这里放大特写', '草稿未丢失');
  failPost = false;
  await ed.run(`document.getElementById('cue-ok').click()`);
  await until(`document.getElementById('cue-backdrop').hidden && document.querySelectorAll('#cues-list .cue-row').length === 1 && document.querySelectorAll('#tl-pins .tl-pin').length === 1 && !document.getElementById('cue-send').hidden`, '保存成功并渲染时间轴标记针与交给 AI 改按钮');
  assert.equal(savedCues[0]?.time, 15, '记录精确时间点');

  // 点击时间轴标记针跳回 15 秒并高亮，点击「交给 AI 改」派发 delta
  await ed.run(`window.__ct = 0; document.querySelector('#tl-pins .tl-pin').click()`);
  assert.equal(await ed.run(`window.__ct`), 15, '点时间轴标记针跳转播放器到对应秒数');
  assert.equal(await ed.run(`document.querySelector('#cues-list .cue-row').classList.contains('active')`), true, '当前时间点自动高亮');
  await ed.run(`document.getElementById('cue-send').click()`);
  await until(`document.getElementById('cue-toast').textContent === '已交给 AI 修改，改完会自动清空'`, '一键交给 AI 改提示');
  assert.equal(applied, 1, '已调用 /edit/cut/cues/apply');

  // 英文模式验证无残留中文且无横向溢出
  const en = await open(t, {
    '/edit/cut/stream': () => ({ ...ready('k'), duration: 30 }),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/transcript': () => ({ segments: segs }),
    '/edit/cut/assets': () => ({ media: [] }),
    '/edit/cut/cues': () => ({ version: 1, cues: savedCues, rev }),
  }, '&lang=en');
  await en.until(`document.querySelectorAll('#cues-list .cue-row').length === 1 && /Send to AI/.test(document.getElementById('cue-send').textContent)`, '英文模式时间轴与交给 AI 改渲染完成');
  const left = await en.ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (/[\\u4e00-\\u9fff]/.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`);
  assert.deepEqual(left, [], `英文模式预览时间轴不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
});

test('素材删除：行上有删除按钮，左滑也露出同一个；能删未用素材；时间轴在用素材 409 拒删并提示；英文模式无残留中文且无横向溢出', { skip }, async t => {
  let media = [
    { id: 'm1', name: '在用口播.mp4', kind: 'video', duration: 30, used: true },
    { id: 'source:废片.png', name: '废片', kind: 'image', duration: 0, used: false },
  ];
  const deleted = [];
  const { ed, until } = await open(t, {
    '/edit/cut/stream': () => ready('k'),
    '/edit/cut/export': () => ({ status: 'idle' }),
    '/edit/cut/cues': () => ({ version: 1, cues: [], rev: '' }),
    '/edit/cut/assets': () => ({ media }),
    '/edit/cut/assets/delete': (_u, _req, raw) => {
      const { mediaId } = JSON.parse(raw || '{}');
      const hit = media.find(x => x.id === mediaId);
      if (!hit) return { code: 404 };
      if (hit.used) return { code: 409 };
      deleted.push(mediaId);
      media = media.filter(x => x.id !== mediaId);
      return { ok: true, removed: mediaId };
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
  const left = await en.ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); return out; })()`);
  assert.deepEqual(left, [], `英文模式素材删除不应有残留中文: ${left.join(', ')}`);
  assert.equal(await en.ed.run(`document.documentElement.scrollWidth <= innerWidth`), true, '移动端无横向溢出');
});
