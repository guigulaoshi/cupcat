// 剪辑页右栏：定死的几个标签（剪辑、录像、文件，剪辑标签换版本）和「文件」（目录树加小图、双击查看）。真的在浏览器里开。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME, serve, browser } from './browser.mjs';
import { until } from './until.mjs';

// 剪辑页要的接口都在页面里假着答；应用的 editpane 通道记下剪辑页说了什么
const FAKE = `(() => {
  try { if (!localStorage.getItem('cupcat-edit-session')) localStorage.setItem('cupcat-edit-session', 'p:樱花'); } catch {}
  window.__pane = [];
  window.webkit = { messageHandlers: { editpane: { postMessage: m => window.__pane.push(JSON.parse(JSON.stringify(m))) } } };
  const real = window.fetch.bind(window), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (u, o) => {
    const x = new URL(u, location.href);
    if (x.pathname === '/api/edit/sessions') return json({ sessions: [{ id: 'p:樱花', title: '樱花', local: true, live: false }], next: null });
    if (x.pathname === '/api/edit/engine') return json({ url: '/vibecut/?f=zh', file: 'project/剪辑.otio', versions: [{ label: '中文版', url: '/vibecut/?f=zh', file: 'project/剪辑.otio' }, { label: '双语版', url: '/vibecut/?f=en', file: 'project/剪辑.en.otio' }] });
    if (x.pathname === '/edit/cut/views') return json({ views: [{ name: '预览', url: '/x/preview' }] });
    if (x.pathname.startsWith('/api/edit/')) return json({});
    return real(u, o);
  };
})()`;

test('剪辑页右栏：剪辑、录像、文件三个定死的标签，Agent 加的预览页不进来；不能关、不能拖；剪辑有几个版本时标签上点版本换；看哪个记在本机', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
    const edit = site.url.replace('/studio', '/edit');
    await b.open(edit, 1400, 860, `document.querySelectorAll('#vtabs .vtab').length >= 3`);
    const tabs = () => b.run(`[...document.querySelectorAll('#vtabs .vtab')].map(t => [t.querySelector('.vlabel').textContent, t.querySelector('.vver')?.textContent || '', t.getAttribute('aria-selected') === 'true'])`);
    const shown = () => b.run(`(() => { const m = window.__pane.filter(x => x.op === 'show' || x.op === 'none').at(-1); return m.op === 'none' ? 'none' : m.id + ' ' + new URL(m.url).pathname + new URL(m.url).search; })()`);
    // 头一回看剪辑（第一个版本）；没有「工具」、没有 ×、拖不动
    assert.deepEqual(await tabs(), [['剪辑', '中文版', true], ['录像', '', false], ['文件', '', false]]);
    assert.deepEqual(await b.run(`[!!document.querySelector('.vclose, .toolgrid, .vtab[data-key=tools]'), [...document.querySelectorAll('.vtab')].some(t => t.draggable)]`), [false, false]);
    assert.equal(await shown(), 'p:樱花|bee:剪辑.otio /vibecut/?f=zh&tone=light');
    // 点版本：出菜单（框先收下去），点双语版就换。右栏大小一变就异步发 rect，可能排在 lift 后面，所以只看最后一条 lift
    await b.run(`document.querySelector('.vver').click()`);
    assert.deepEqual(await b.run(`[[...document.querySelectorAll('.vmenu button')].map(x => x.textContent), document.querySelector('.vmenu').hidden, window.__pane.filter(m => m.op === 'lift').at(-1)]`).then(([a, h, m]) => [a, h, m.op, m.on]), [['中文版', '双语版'], false, 'lift', false]);
    await b.run(`[...document.querySelectorAll('.vmenu button')].find(x => x.textContent === '双语版').click()`);
    await until(async () => await shown() === 'p:樱花|bee:剪辑.en.otio /vibecut/?f=en&tone=light', '点了双语版，右栏换成双语版');
    assert.equal(await shown(), 'p:樱花|bee:剪辑.en.otio /vibecut/?f=en&tone=light');
    assert.equal((await tabs())[0][1], '双语版');
    assert.ok(await b.run(`document.querySelector('.vmenu').hidden && window.__pane.some(m => m.op === 'lift' && m.on === true)`), '菜单收了，框放回来');
    // 点文件：露出来
    await b.run(`document.querySelector('.vtab[data-key=files] .vlabel').click()`);
    await until(async () => (await shown()).includes('|files '), '点文件，文件露出来');
    assert.equal(await shown(), 'p:樱花|files /files?id=p%3A%E6%A8%B1%E8%8A%B1&tone=light');
    // 录像：每次换回来要重开；在录亮红点
    await b.run(`document.querySelector('.vtab[data-key=rec] .vlabel').click()`);
    await until(() => b.run(`window.__pane.filter(m => m.op === 'show').at(-1).id.endsWith('|rec')`), '点录像，录像露出来');
    assert.equal(await b.run(`window.__pane.filter(m => m.op === 'show').at(-1).reopen`), true);
    await b.run(`window.cupcatPaneBusy(['p:樱花|rec'])`);
    assert.equal(await b.run(`document.querySelector('.vtab[data-key=rec]').hasAttribute('data-busy')`), true);
    await b.run(`window.cupcatPaneBusy([])`);
    // 应用说那个框没存上、有在录的：切到那个标签
    await b.run(`window.cupcatTabRefused('p:樱花|files')`);
    await until(async () => (await tabs())[2][2], '切到文件那个标签');
    assert.deepEqual((await tabs()).map(t => t[2]), [false, false, true]);
    // 重开页面：看的哪个、哪个版本都还在
    await b.open(edit, 1400, 860, `document.querySelectorAll('#vtabs .vtab').length >= 3`);
    assert.deepEqual(await tabs(), [['剪辑', '双语版', false], ['录像', '', false], ['文件', '', true]]);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('文件：左栏是项目目录树、右边是这一层的目录和文件小图；点左栏的目录或双击右边的目录就看那一层', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url.replace('/studio', '/files?id=p%3A%E6%A8%B1%E8%8A%B1'), 1000, 700, `!!document.getElementById('grid')`);
    const DATA = { '': { path: '', dirs: ['project', 'sources'], files: [{ name: '封面.jpg', size: 2048, at: 1, kind: 'image' }, { name: '文案.txt', size: 10, at: 1, kind: 'text' }] },
      sources: { path: 'sources', dirs: [], files: [{ name: 'a.mov', size: 5e6, at: 2, kind: 'video' }] }, project: { path: 'project', dirs: [], files: [] } };
    await b.run(`(() => { const D = ${JSON.stringify(DATA)}; window.__thumbs = []; window.fetch = async u => { const x = new URL(u, location.href); return new Response(JSON.stringify(D[x.searchParams.get('path')] || null), { status: D[x.searchParams.get('path')] ? 200 : 404 }); }; window.dispatchEvent(new Event('focus')); })()`);
    // 小图的请求要等读完（成功或失败；失败的图换成图标、img 拿掉）才记进 performance 里：等记上了、格子里也没有还在读的图
    await until(() => b.run(`document.querySelectorAll('.node .label').length === 3 && document.querySelectorAll('.cell .fname').length === 4 && performance.getEntriesByType('resource').some(x => new URL(x.name).pathname === '/edit/files/thumb') && [...document.querySelectorAll('#grid img')].every(i => i.complete)`), '目录树和这一层的格子画出来、小图都读完');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.node .label')].map(x => x.textContent)`), ['樱花', 'project', 'sources']);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.cell .fname')].map(x => x.textContent)`), ['project', 'sources', '封面.jpg', '文案.txt']);
    assert.deepEqual(await b.run(`performance.getEntriesByType('resource').map(x => new URL(x.name)).filter(x => x.pathname === '/edit/files/thumb').map(x => x.searchParams.get('path'))`), ['封面.jpg'], '只给图片视频要小图');
    const box = await b.run(`(() => { const t = document.getElementById('tree').getBoundingClientRect(), g = document.getElementById('grid').getBoundingClientRect(); return [t.left === 0, Math.round(g.left) === Math.round(t.right), g.right === innerWidth]; })()`);
    assert.deepEqual(box, [true, true, true], '左右两栏');
    await b.run(`document.querySelector('.cell.dir[data-name=sources]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await until(() => b.run(`document.querySelector('.node[aria-current]')?.dataset.path === 'sources' && document.querySelectorAll('.cell').length === 1`), '双击目录看那一层');
    assert.deepEqual(await b.run(`[[...document.querySelectorAll('.cell .fname')].map(x => x.textContent), document.querySelector('.node[aria-current]').dataset.path, !!document.querySelector('.cell[data-kind=video]')]`), [['a.mov'], 'sources', true]);
    await b.run(`document.querySelector('.node[data-path=project] .label').click()`);
    await until(() => b.run(`document.querySelector('.node[aria-current]')?.dataset.path === 'project' && !document.querySelector('.cell')`), '点左栏的目录看那一层');
    assert.deepEqual(await b.run(`[document.querySelectorAll('.cell').length, document.querySelector('.node[aria-current]').dataset.path]`), [0, 'project']);
    // 英文界面：目录名碰巧跟界面上的字一样也不翻
    await b.run(`(() => { postMessage({ catbox: 'lang', lang: 'en' }, '*'); window.fetch = async () => new Response(JSON.stringify({ path: '', dirs: ['素材'], files: [{ name: '封面', size: 1, at: 1, kind: 'text' }] })); window.dispatchEvent(new Event('focus')); })()`);
    await until(() => b.run(`document.documentElement.lang === 'en' && document.querySelectorAll('.cell').length === 2 && !!document.querySelector('.twist[aria-label="Collapse"]')`), '换成英文重画');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.cell .fname'), document.querySelectorAll('.node .label')[1]].map(x => x.textContent)`), ['素材', '封面', '素材']);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('文件查看：双击视频就放、双击图片放大（点一下看原始像素），右边是详情和拷贝路径；Esc 关、→ 下一个', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.open(site.url.replace('/studio', '/files?id=p1'), 1000, 700, `!!document.getElementById('grid')`);
    const LIST = { path: '', dirs: [], files: [{ name: 'a.mov', size: 5e6, at: 1, kind: 'video' }, { name: 'b.jpg', size: 2048, at: 1, kind: 'image' }, { name: 'c.heic', size: 9e6, at: 1, kind: 'image' }] };
    const INFO = { 'a.mov': { name: 'a.mov', path: '/Users/x/videos/樱花/a.mov', size: 5e6, at: 1, kind: 'video', width: 1080, height: 1920, duration: 61.5, fps: 29.97, bitrate: 12.5e6, vcodec: 'hevc', bits: 10, hdr: 'HLG', acodec: 'aac', sampleRate: 48000, channels: 2 } };
    await b.run(`(() => { const L = ${JSON.stringify(LIST)}, I = ${JSON.stringify(INFO)}; window.__copied = []; navigator.clipboard.writeText = async t => { window.__copied.push(t); };
      window.fetch = async u => { const x = new URL(u, location.href), f = x.searchParams.get('path'); const body = x.pathname.endsWith('/list') ? L : I[f] || { name: f, path: '/p/' + f, size: 1, at: 1, kind: 'image', width: 4032, height: 3024 }; return new Response(JSON.stringify(body)); };
      window.dispatchEvent(new Event('focus')); })()`);
    await until(() => b.run(`document.querySelectorAll('.cell').length === 3`), '这一层的三个文件画出来');
    await b.run(`document.querySelector('.cell[data-name="a.mov"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await until(() => b.run(`document.querySelectorAll('.viewer .facts dd').length >= 7`), '双击视频打开查看，详情读出来');
    const v = await b.run(`(() => { const v = document.querySelector('.viewer video'), u = new URL(v.src); return [u.pathname, u.searchParams.get('path'), v.autoplay && document.activeElement === v, [...document.querySelectorAll('.facts dt')].map(x => x.textContent), [...document.querySelectorAll('.facts dd')].slice(0, 7).map(x => x.textContent)]; })()`);
    assert.deepEqual(v, ['/edit/files/raw', 'a.mov', true, ['大小', '分辨率', '时长', '帧率', '码率', '视频编码', '色深', '音频', '修改时间'], ['4.8 MB', '1080 × 1920（竖）', '1:02', '29.97 fps', '12.5 Mbps', 'HEVC (H.265)', '10 bit · HLG']]);
    await b.run(`document.querySelector('.copy-path').click()`);
    await until(() => b.run(`window.__copied.length`), '点了拷贝路径');
    assert.deepEqual(await b.run(`window.__copied`), ['/Users/x/videos/樱花/a.mov']);
    // 换成英文：详情和按钮跟着换，文件名、路径不动
    await b.run(`postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
    await until(() => b.run(`document.querySelector('.facts dt').textContent === 'Size'`), '详情换成英文');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.facts > *')].map(x => x.textContent).filter(t => /[㐀-鿿]/.test(t))`), []);
    assert.deepEqual(await b.run(`['.vname', '.where', '.shut'].map(s => { const e = document.querySelector('.viewer ' + s); return e.textContent || e.getAttribute('aria-label'); })`), ['a.mov', '/Users/x/videos/樱花/a.mov', 'Close']);
    await b.run(`postMessage({ catbox: 'lang', lang: 'zh' }, '*')`);
    await until(() => b.run(`document.querySelector('.facts dt').textContent === '大小'`), '换回中文');
    // → 下一个：网页能看的图直接用原图，点一下看原始像素
    for (const type of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await until(() => b.run(`document.querySelector('.viewer img')?.src.includes('b.jpg')`), '→ 换到下一张图');
    assert.deepEqual(await b.run(`(() => { const i = document.querySelector('.viewer img'), u = new URL(i.src); i.click(); return [u.pathname, u.searchParams.get('path'), document.querySelector('.viewer .stage').classList.contains('actual'), document.querySelectorAll('.viewer').length]; })()`), ['/edit/files/raw', 'b.jpg', true, 1]);
    // 看原始像素时 → 不换下一个；再点一下回整张，→ 才换
    // 按键处理和换下一个（files.js view 重画查看框）都是同步的：按键事件发完，要换早就换了
    for (const type of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    assert.equal(await b.run(`new URL(document.querySelector('.viewer img').src).searchParams.get('path')`), 'b.jpg');
    await b.run(`document.querySelector('.viewer img').click()`);
    // 浏览器看不了的 HEIC 用大图
    for (const type of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await until(() => b.run(`document.querySelector('.viewer img')?.src.includes('c.heic')`), '→ 换到 HEIC');
    assert.deepEqual(await b.run(`(() => { const u = new URL(document.querySelector('.viewer img').src); return [u.pathname, u.searchParams.get('size')]; })()`), ['/edit/files/thumb', 'big']);
    await b.escape();
    await until(() => b.run(`document.querySelectorAll('.viewer').length === 0`), 'Esc 关掉查看');
    assert.equal(await b.run(`document.querySelectorAll('.viewer').length`), 0);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('剪辑清单：本地项目右键出「删除」，点了清单里就没了、换到下一条；已经发布的那条右键不出菜单', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      try { localStorage.setItem('cupcat-edit-session', 'p:不要了'); } catch {}
      window.__deleted = [];
      let list = [{ id: 'p:不要了', title: '不要了', local: true }, { id: 'p:留着', title: '留着', local: true }, { id: 'v:1', title: '发过的', local: false, pub: false, scheduled: false }];
      const real = window.fetch.bind(window), json = v => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (u, o) => {
        const x = new URL(u, location.href);
        if (x.pathname === '/api/edit/sessions/delete') { const id = JSON.parse(o.body).id; window.__deleted.push(id); list = list.filter(s => s.id !== id); return json({ trashed: 'x' }); }
        if (x.pathname === '/api/edit/sessions') return json({ sessions: list, next: null });
        if (x.pathname === '/api/edit/engine') return new Response('{}', { status: 404 });
        if (x.pathname.startsWith('/api/edit/') || x.pathname.startsWith('/edit/cut/')) return json({});
        return real(u, o);
      };
    })()` });
    await b.open(site.url.replace('/studio', '/edit'), 1400, 860, `document.querySelectorAll('.editem').length === 4`);
    const names = () => b.run(`[...document.querySelectorAll('.editem')].filter(x => x.querySelector('.name').textContent !== '新开').map(x => x.querySelector('.name').textContent + (x.getAttribute('aria-pressed') === 'true' ? '*' : ''))`);
    assert.deepEqual(await names(), ['不要了*', '留着', '发过的']);
    const right = name => b.run(`(() => { const r = [...document.querySelectorAll('.editem')].find(x => x.querySelector('.name').textContent === '${name}').getBoundingClientRect(); document.elementFromPoint(r.left + 20, r.top + 10).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 })); return !document.querySelector('.rowmenu').hidden; })()`);
    assert.equal(await right('发过的'), false, '不在本地的不删');
    assert.equal(await right('不要了'), true);
    assert.deepEqual(await b.run(`[...document.querySelectorAll('.rowmenu button')].map(x => x.textContent)`), ['删除']);
    await b.run(`document.querySelector('.rowmenu button').click()`);
    await until(async () => JSON.stringify(await names()) === JSON.stringify(['留着*', '发过的']), '删掉以后清单里没了、换到下一条');
    assert.deepEqual([await b.run(`window.__deleted`), await names(), await b.run(`document.querySelector('.rowmenu').hidden`)], [['p:不要了'], ['留着*', '发过的'], true]);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('对话页底下选 Agent 和模型：剪辑页把这一段能选的模型和现在用的告诉对话页，对话页选了剪辑页交给服务、框换新的；换一条告诉那一条的', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      try { localStorage.setItem('cupcat-edit-session', 'p:甲'); } catch {}
      window.__picks = [];
      // 对话页那一层（框里）：记下剪辑页告诉它的；提供 __send 避免 contentWindow.eval 撞 CSP script-src 'self'
      if (window !== top) { window.__got = []; window.__use = []; window.__send = d => parent.postMessage(d, '*'); addEventListener('message', e => { if (e.data?.cupcat === 'tune') __got.push(e.data); if (e.data?.cupcat === 'usage') __use.push(e.data); }); }
      const now = { 'p:甲': { agent: 'claude', model: 'opus', effort: '' }, 'p:乙': { agent: 'codex', model: 'gpt-6', effort: 'high' } };
      const models = [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['low', 'high'] }, { agent: 'antigravity', model: 'gemini-4-neon', name: 'Gemini 4 Neon', group: 'Antigravity', efforts: ['low', 'high'] }];
      const real = window.fetch.bind(window), json = v => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (u, o) => {
        const x = new URL(u, location.href);
        if (x.pathname === '/api/edit/model' && o?.method === 'POST') { const j = JSON.parse(o.body); window.__picks.push(j); const same = now[j.id]?.agent === j.agent; now[j.id] = { agent: j.agent, model: j.model, effort: j.effort }; return json(same ? { live: true } : { moved: true }); }
        if (x.pathname === '/api/edit/model') return json({ models, tunes: {}, ...now[x.searchParams.get('id')] });
        if (x.pathname === '/api/edit/usage') return json({ windows: [{ key: 'five', label: '5 小时', left: x.searchParams.get('model') === 'opus' ? 61 : 90 }], byModel: Object.fromEntries((x.searchParams.get('models') || '').split(',').filter(Boolean).map(m => [m, [{ key: 'five', label: '5 小时', left: m === 'opus' ? 61 : 90 }]])) });
        if (x.pathname === '/api/edit/sessions') return json({ sessions: [{ id: 'p:甲', title: '甲', local: true, live: true }, { id: 'p:乙', title: '乙', local: true, live: true }], next: null });
        if (x.pathname === '/api/edit/engine') return new Response('{}', { status: 404 });
        if (x.pathname.startsWith('/api/edit/') || x.pathname.startsWith('/edit/cut/')) return json({});
        return real(u, o);
      };
    })()` });
    const chat = `[...document.querySelectorAll('#editterm iframe.term')].find(x => !x.hasAttribute('data-off'))`;
    const told = () => b.run(`${chat}?.contentWindow.__got?.at(-1) || null`);
    const pickIn = v => b.run(`${chat}.contentWindow.__send(Object.assign({ cupcat: 'pick' }, ${JSON.stringify(v)}))`);
    await b.open(site.url.replace('/studio', '/edit'), 1400, 860, `!!${chat}?.contentWindow.__got?.length`);
    assert.equal(await b.run(`document.querySelectorAll('.midbar select').length`), 0, '顶上不放选框');
    let t = await told();
    await b.run(`new Promise(r => { const f = () => (${chat}.contentWindow.__use?.length ? r() : setTimeout(f, 50)); f(); })`);
    assert.deepEqual(await b.run(`${chat}.contentWindow.__use.at(-1)`), { cupcat: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 61 }], byModel: { opus: [{ key: 'five', label: '5 小时', left: 61 }] } }, '额度查了交给对话页，这一家每个模型的也带上');
    assert.deepEqual([t.agent, t.model, t.models.map(m => m.name)], ['claude', 'opus', ['Opus', 'Gemini 4 Neon']]);
    const frame = () => b.run(`(() => { const f = ${chat}; return f ? (f.dataset.n ||= String(Math.random())) : ''; })()`);
    const before = await frame();
    await pickIn({ agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' });
    await until(async () => (await told())?.model === 'gemini-4-neon' && (await frame()) !== before, '换了一家：交给服务、框换新的、新框里告诉了现在用的');
    t = await told();
    assert.deepEqual([await b.run(`window.__picks.map(p => [p.id, p.agent, p.model, p.effort].join('/'))`), t?.model], [['p:甲/antigravity/gemini-4-neon/high'], 'gemini-4-neon']);
    assert.ok(before && (await frame()) !== before, '框换了新的');
    // 同一个 Agent 里换强度：对话当场换，框不换，下拉更新
    const kept = await frame();
    await pickIn({ agent: 'antigravity', model: 'gemini-4-neon', effort: 'low' });
    await until(async () => (await told())?.effort === 'low', '同一家换强度，下拉更新');
    assert.equal(await frame(), kept, '框没换');
    assert.equal((await told())?.effort, 'low');
    // 选的就是现在的：不送
    // 跟在后面再从对话页发一条记号：同一个来源的消息按顺序到，记号到了，前面那条已经处理完（要送早就送了）
    await b.run(`window.__marks = 0; addEventListener('message', e => { if (e.data?.cupcat === 'mark') __marks++; })`);
    await pickIn({ agent: 'antigravity', model: 'gemini-4-neon', effort: 'low' });
    await b.run(`${chat}.contentWindow.__send({ cupcat: 'mark' })`);
    await until(() => b.run(`window.__marks`), '对话页发的记号到了');
    assert.equal(await b.run(`window.__picks.length`), 2);
    await b.run(`[...document.querySelectorAll('.editem')].find(x => x.querySelector('.name')?.textContent === '乙').click()`);
    await until(async () => (await told())?.model === 'gpt-6', '换一条，告诉那一条的');
    assert.equal((await told())?.model, 'gpt-6');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await site.done(); }
});

test('剪辑页无视频项目时：隐藏空的标题栏与孤立箭头，居中显示空白默认态（中英文）', { skip: !existsSync(CHROME) }, async () => {
  const site = await serve(), b = await browser();
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      try { localStorage.removeItem('cupcat-edit-session'); } catch {}
      const real = window.fetch.bind(window), json = v => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (u, o) => {
        const x = new URL(u, location.href);
        if (x.pathname === '/api/edit/sessions') return json({ sessions: [], next: null });
        if (x.pathname.startsWith('/api/edit/')) return json({});
        return real(u, o);
      };
    })()` });
    for (const [lang, want] of [['zh', '还没有视频项目'], ['en', 'No video projects yet']]) {
      await b.open(`${site.url.replace('/studio', '/edit')}?lang=${lang}`, 1280, 820, `document.querySelector('#editterm .editempty') && !document.querySelector('#editterm .editempty').hidden`);
      assert.equal(await b.run(`getComputedStyle(document.querySelector('#editterm .midbar')).display`), 'none', `${lang} 隐藏空标题栏`);
      assert.equal(await b.run(`document.querySelector('#editterm .editempty').textContent.trim()`), want);
      assert.deepEqual(b.errors, []);
    }
  } finally { await b.close(); await site.done(); }
});
