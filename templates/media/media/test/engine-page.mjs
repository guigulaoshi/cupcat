// 剪辑界面测试共用的帮手：假服务（只送剪辑页面、语言表、一个测试工程和它引用的素材）、示例工程、在无界面 Chrome 里真点真按的几个动作。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { browser, web } from './browser.mjs';
import { handle, handleFile, handleThumbs, handleWave, handleDoc, handleDeliver, handleGraphic, mediaPaths } from '../../../vibecut/engine/serve.mjs';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { toOtio, fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';

// 每帧 4 像素：9 秒的主轨整个在 1440 宽的窗口里
export const ZOOM = 4;

// 文字轨 [字 20-80]；主轨 [A 0-90][B 90-150][C 150-270]；音频轨 [乐 0-270]；素材 m1 口播、m2 空镜（无声）、m3 音乐
export function sample() {
  const p = createProject({ name: '示例' });
  p.media.m1 = { name: '口播', url: 'file:///test/a.mp4', duration: 1800, video: true, audio: true, width: 1080, height: 1440 };
  p.media.m2 = { name: '空镜', url: 'file:///test/b.mp4', duration: 600, video: true, audio: false, width: 1080, height: 1440 };
  p.media.m3 = { name: '音乐', url: 'file:///test/c.mp3', duration: 3000, video: false, audio: true, width: 0, height: 0 };
  p.seq = 3;
  const main = p.tracks[0];
  for (const [name, a, b] of [['A', 0, 90], ['B', 90, 150], ['C', 150, 270]]) main.items.push(makeItem(p, { name, start: a, duration: b - a, media: 'm1', in: a }));
  p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 20, duration: 60, props: { text: '字' } })], extra: {} });
  p.tracks.push({ id: 't8', type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'audio', name: '乐', start: 0, duration: 270, media: 'm3' })], extra: {} });
  return p;
}
// 页面读到的是存成 OTIO 再读回来的
export const loaded = p => fromOtio(JSON.parse(JSON.stringify(toOtio(p))));
// 核心库直接做这几步的结果
export function expected(p, ops) { let q = loaded(p); for (const op of ops) q = apply(q, op).project; return JSON.stringify(q); }

const KEYS = { Space: [' ', 32], Delete: ['Delete', 46], Backspace: ['Backspace', 8], Escape: ['Escape', 27], Home: ['Home', 36], End: ['End', 35], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], BracketLeft: ['[', 219], BracketRight: [']', 221], Backquote: ['`', 192], Equal: ['=', 187], Minus: ['-', 189], Enter: ['Enter', 13] };
const MOD = { Alt: 1, Ctrl: 2, Mod: 4, Shift: 8 };

// 一个浏览器、一个假服务，一条条测试轮流用：open(工程) 换工程重新打开页面
export async function editor() {
  let project = sample(), docFile = null, stalled = null, watchFails = 0, extra = null, lag = null;
  // 正连着的读素材、推送请求各几条；stall() 以后读素材的请求先卡住，放行了才回
  const flight = { file: 0, watch: 0 }, hosts = new Set(), watchRes = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const kind = url.pathname === '/vibecut/file' ? 'file' : url.pathname === '/vibecut/watch' ? 'watch' : null;
    if (kind === 'watch' && watchFails > 0) { watchFails--; res.writeHead(503, { 'Access-Control-Allow-Origin': '*' }); res.end('重启中'); return; }
    if (kind) { flight[kind]++; hosts.add(`${kind}:${req.headers.host.split(':')[0]}`); res.on('close', () => flight[kind]--); }
    if (kind === 'watch') { watchRes.add(res); res.on('close', () => watchRes.delete(res)); }
    if (kind === 'file' && stalled) await stalled;
    if (lag) await lag(url);
    if (await handleDoc(req, res, url, file => file === docFile)) return;
    if (await handleGraphic(req, res, url, file => file === docFile)) return;
    if (await handleDeliver(req, res, url, file => file === docFile)) return;
    if (await handleFile(req, res, url, file => mediaPaths(project).has(file))) return;
    if (await handleThumbs(req, res, url, file => mediaPaths(project).has(file))) return;
    if (await handleWave(req, res, url, file => mediaPaths(project).has(file))) return;
    if (await handle(req, res, url)) return;
    if (extra && await extra(req, res, url)) return;
    if (['/lang.js', '/lang-en.js'].includes(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(web, url.pathname))); }
    if (url.pathname === '/doc.otio') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(toOtio(project))); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // 浏览器起不来就把服务也关了：不然它一直开着，测试进程永远退不出去
  let b; try { b = await browser(); } catch (e) { server.close(); throw e; }
  const base = `http://127.0.0.1:${server.address().port}/vibecut/?doc=/doc.otio&zoom=${ZOOM}`;
  const mouse = (type, x, y, extra = {}) => b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  const fresh = () => b.run('try { sessionStorage.clear(); } catch { /* 还没打开过页面 */ }').catch(() => {});
  const page = {
    b,
    // 每次都当新开的窗口：刷新后留在原处记的东西（sessionStorage）不带给下一条测试
    async open(p = sample(), query = '') { project = p; docFile = null; await fresh(); await b.open(base + query, 1440, 900, `document.body.dataset.ready === '1'`); },
    // 按工程文件打开（界面每步存进这个文件，文件变了界面跟着变）；p 是文件里现在的工程（素材放行按它）
    async openFile(file, p = sample()) { project = p; docFile = file; await b.open(`${base.replace('doc=/doc.otio', `file=${encodeURIComponent(file)}`)}`, 1440, 900, `document.body.dataset.ready === '1'`); },
    // 剪辑服务以外的接口（批注这些）由测试自己答：回 true 是答了
    answer(fn) { extra = fn; },
    // 每个请求先过一遍 fn(url)：装成慢网
    slow(fn) { lag = fn; },
    run: expr => b.run(expr),
    inflight: () => ({ ...flight }),
    // 读素材、推送请求用过的主机名（file:localhost 这样）
    hosts: () => [...hosts].sort(),
    stall() { let go; stalled = new Promise(r => { go = r; }); return () => { stalled = null; go(); }; },
    // 模拟服务重启：先断掉当前推送连接，再让接下来的 n 次推送请求回 503
    breakWatch(n = 1) { watchFails = n; for (const r of watchRes) r.destroy(); },
    project: async () => b.run('JSON.stringify(vibecut.project)'),
    selected: () => b.run('vibecut.selected'),
    playhead: () => b.run('vibecut.playhead'),
    // 片段上第 f 帧（时间轴上的帧）的屏幕坐标；fy 是片段高度的几分之几
    async clip(id, f, fy = .5) { return b.run(`(() => { const r = document.querySelector('.tl-clip[data-id="${id}"]').getBoundingClientRect(); return { x: ${f == null ? 'r.x + r.width / 2' : `vibecut.frameX(${f})`}, y: r.y + r.height * ${fy}, left: r.left, right: r.right }; })()`); },
    // 轨道上第 f 帧的屏幕坐标
    async lane(track, f, fy = .5) { return b.run(`(() => { const r = document.querySelector('.tl-row[data-track="${track}"] .tl-lane').getBoundingClientRect(); return { x: vibecut.frameX(${f}), y: r.y + r.height * ${fy} }; })()`); },
    async rect(sel) { return b.run(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })()`); },
    async click(at, modifiers = 0) { await mouse('mousePressed', at.x, at.y, { modifiers }); await mouse('mouseReleased', at.x, at.y, { modifiers }); },
    async clickOn(sel, modifiers = 0) { await b.run(`document.querySelector('${sel}').scrollIntoView({ block: 'nearest' })`); await page.click(await page.rect(sel), modifiers); },
    // 按住从 a 拖到 b，中间走几步；modifiers 是拖的时候按着的键
    // held：拖到地方、还没松手时要看的（回它的结果）
    async drag(a, to, { steps = 8, modifiers = 0, held } = {}) {
      await mouse('mousePressed', a.x, a.y);
      for (let i = 1; i <= steps; i++) await mouse('mouseMoved', a.x + (to.x - a.x) * i / steps, a.y + (to.y - a.y) * i / steps, { modifiers });
      const seen = await held?.();
      await mouse('mouseReleased', to.x, to.y, { modifiers });
      return seen;
    },
    async wheel(at, deltaY, modifiers = 0) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY, modifiers }); },
    // 按一下：'Mod+Shift+KeyB' 这种写法，跟 keys.js 一样。按键事件直接发给页面里有焦点的那个元素，不经过系统：
    // 经过系统的按键页面没接住时，macOS 会响一声提示音，测试一跑就响成一片
    async key(combo) {
      const parts = combo.split('+'), code = parts.pop(), modifiers = parts.reduce((n, m) => n | MOD[m], 0);
      const [key] = KEYS[code] || (code.startsWith('Key') ? [code.slice(3).toLowerCase()] : [code]);
      const init = { key: modifiers & MOD.Shift && key.length === 1 ? key.toUpperCase() : key, code, altKey: !!(modifiers & MOD.Alt), ctrlKey: !!(modifiers & MOD.Ctrl), metaKey: !!(modifiers & MOD.Mod), shiftKey: !!(modifiers & MOD.Shift), bubbles: true, cancelable: true, composed: true };
      await b.run(`(() => { const t = document.activeElement || document.body, o = ${JSON.stringify(init)}; t.dispatchEvent(new KeyboardEvent('keydown', o)); t.dispatchEvent(new KeyboardEvent('keyup', o)); })()`);
    },
    type: text => b.send('Input.insertText', { text }),
    seek: f => b.run(`vibecut.seek(${f})`),
    close: async () => { await b.close(); await new Promise(r => server.close(r)); },
  };
  return page;
}
