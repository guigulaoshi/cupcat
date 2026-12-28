// 界面测试共用的帮手：起一个假的服务（serve）、开一个无界面的 Chrome（browser）、量元素位置（box）、找被裁掉的东西（CLIP_SCAN）。
// 直播台界面的回归测试：起一个假的服务，用无界面的 Chrome 真的打开直播台页面，真的按住分隔线拖、点预览上的按钮。
// 为什么要有：改样式和脚本时容易把紧挨着的规则和代码一起删掉（比如小框撑满整页、整页能滚动，三栏之间的分隔线拖不动），
// 只测服务的测试发现不了。这里测的是“页面真的能用”。
// 这台机器上没有 Chrome 就跳过（CUPCAT_CHROME 可以指到别的 Chromium 内核浏览器）；不靠浏览器的那一条照跑。
// 界面测试按页面分成几个文件（ui-*.test.mjs），node --test 让它们并行跑，整套测试不用等一分半。
import './isolate.mjs';   // 先换掉真库
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.mjs';
import { memorySetting } from '../common/settings.mjs';

// 测试用的主播资料（真的那份在自媒体数据库里，测试不读它）
export const TEST_PROFILE = { plate: '自媒体主播', rooms: { douyin: 'https://live.douyin.com/7654321', bilibili: 'https://live.bilibili.com/1234567' } };

export const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

// 只用纯命令行版 chrome-headless-shell：后台静默运行，不激活图形程序、不抢前台焦点；找不到就跳过界面测试（不退回 Chrome）
function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(homedir(), '.cache', 'ms-playwright');
}
function findHeadlessShell() {
  const cache = cacheDir();
  try {
    const dirs = readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()));
    for (const d of dirs) {
      for (const [arch, exe] of [['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'], ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'], ['chrome-headless-shell-linux64', 'chrome-headless-shell'], ['chrome-headless-shell-win64', 'chrome-headless-shell.exe']]) {
        const bin = path.join(cache, d, arch, exe);
        if (existsSync(bin)) return bin;
      }
    }
  } catch { /* 没有缓存目录 */ }
  return '';
}

export const CHROME = process.env.CUPCAT_CHROME || findHeadlessShell();

export const sleep = ms => new Promise(r => setTimeout(r, ms));
// 反复读到满足为止（读的时候页面出错当没读到），给的时间按机器忙时算宽；到点了也返回最后读到的，交给后面的断言报出具体哪不对
export async function settle(read, ok, ms = 20000) {
  const end = Date.now() + ms; let got;
  for (;;) { got = await Promise.resolve().then(read).catch(() => undefined); if (ok(got)) return got; if (Date.now() > end) return got; await sleep(100); }
}

// 一个只为这条测试起的服务：OBS 是假的（连着、有摄像头）。
// mainRoot：换一个对话数据主目录（规范页读它的 AGENTS.md 和 .catbox/docs/）；不给就是这台电脑上的
export async function serve({ connected = true, cameras, mics, warm, dj, mainRoot } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-ui-')), pasted = [], shown = [], picked = [], tinted = [], framed = [], micked = [], muted = [], reopened = [];
  const app = await createApp({ dataFile: path.join(dir, 's.json'), tabletKey: '', editRoot: mainRoot, profile: TEST_PROFILE, profileStore: memorySetting({}),
    transcriber: { transcribe: async () => '', warm: async () => {}, close() {} },
    statusImpl: async () => ({ speech: true }),
    showObs: async () => { shown.push(Date.now()); },
    obs: () => ({ status: () => ({ connected, streaming: false, virtualcam: true, scene: '直播', problem: '', camera: 'on', ...(cameras ? { cameras, device: picked.at(-1) || cameras[0].id } : {}), ...(mics ? { mics, mic: micked.at(-1) || mics[0].id, micMuted: muted.at(-1) || false, micHere: true } : {}), ...(warm ? { warm: tinted.at(-1) || warm, view: { rotation: 0, zoom: framed.at(-1)?.zoom || 1, x: framed.at(-1)?.x ?? .5, y: framed.at(-1)?.y ?? .5, mirror: false, width: 1920, height: 1080, box: [.316, 1] } } : {}) }), pick: async id => { picked.push(id); }, reopen: async () => { reopened.push(Date.now()); }, pickMic: async id => { micked.push(id); }, micMute: async on => { muted.push(on); }, tint: async color => { tinted.push(color); }, framing: async v => { framed.push(v); }, lensShot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]), frame: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]), set: async () => {}, feed: async () => {}, reloadPages: async () => {}, wallAudio: async () => {}, close() {} }),
    dj });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  return { app, dir, pasted, shown, picked, reopened, micked, muted, tinted, framed, url: `http://127.0.0.1:${app.server.address().port}/studio`, done: async () => { await app.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}

// 往页面里塞假数据再量的时候，服务那边随时会送真的来（信息流一秒半取一次、状态有变就推），正好赶上就把假的冲掉，机器忙时更容易。
// hold() 以后这两样先拦着（已经在路上的也算），release() 放开、补上最后一次状态
const HOLD = `(() => {
  let held = false, late = null;
  const real = window.fetch;
  window.fetch = async (u, ...a) => {
    if (String(u) !== '/api/feed') return real(u, ...a);
    if (held) return new Promise(() => {});
    const r = await real(u, ...a);
    return { ok: r.ok, status: r.status, json: async () => { const j = await r.json(); return held ? new Promise(() => {}) : j; } };
  };
  const add = EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener = function (type, fn, ...rest) { return add.call(this, type, type === 'state' ? e => { if (held) late = () => fn(e); else fn(e); } : fn, ...rest); };
  window.__hold = on => { held = on; if (!on && late) { const f = late; late = null; f(); } };
})()`;
// 无界面的 Chrome，经它的调试口发指令。端口让它自己挑，从它写的文件里读回来。
// args：多给 Chrome 的启动参数（比如认测试用的自签名证书）
export async function browser({ args = [], lang = 'zh-CN' } = {}) {
  if (!CHROME || !existsSync(CHROME)) throw new Error('这台机器上没有 chrome-headless-shell（CUPCAT_CHROME 可以指到别的）');
  const profile = await mkdtemp(path.join(tmpdir(), 'cupcat-chrome-'));
  const headless = path.basename(CHROME).includes('headless-shell') ? ['--headless'] : ['--headless=new'];
  const child = spawn(CHROME, [...headless, '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-size=1512,950', ...args, 'about:blank'], { stdio: 'ignore' });
  // 测试进程被打断时一起收掉，不留没人管的 Chrome
  process.once('exit', () => child.kill());
  let port = 0; for (let i = 0; i < 80 && !port; i++) { await sleep(125); port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]) || 0; }
  assert.ok(port, 'Chrome 没起来');
  let target; for (let i = 0; i < 40 && !target; i++) { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); if (!target) await sleep(125); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const waiting = new Map(), errors = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); };
  const send = (method, params = {}) => new Promise(resolve => { const id = ++n; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => { const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || '页面里出错'); return r?.result?.value; };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD });
  // 几个测试的 Chrome 同时跑、机器忙时页面别被当成后台页：后台页的 requestAnimationFrame 停帧、定时器被拖慢，动画定不下来
  await send('Page.bringToFront'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (lang) {
    const userAgent = await run('navigator.userAgent');
    await send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: lang });
  }
  const open = async (url, width = 1512, height = 950, ready = `!!document.querySelector('.zone') && !document.getElementById('zones').hidden`) => { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await run('window.__navOld = 1').catch(() => {}); await send('Page.navigate', { url }); for (let i = 0; i < 60; i++) { await sleep(100); if (await run(`!window.__navOld && (${ready})`).catch(() => false)) return; } throw new Error('直播台页面没加载出来'); };
  // 真的按下、移动、松开鼠标（页面收到的是和人拖一样的指针事件）。
  const drag = async (x, y, dx) => { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); for (let i = 1; i <= 6; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * i / 6, y, button: 'left' }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y, button: 'left', clickCount: 1 }); };
  // 真的按一下 Esc。
  const escape = async () => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); };
  // 真的按一下回车（可以带 Shift 或 ⌘）。
  const enter = async (modifiers = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers }); };
  const hold = () => run('window.__hold(true)'), release = () => run('window.__hold(false)');
  return { send, run, open, drag, enter, escape, hold, release, errors, close: async () => { try { ws.close(); } catch { /* 已经关了 */ } const gone = child.exitCode !== null || child.signalCode !== null ? null : new Promise(r => child.once('exit', r)); child.kill(); await gone; await rm(profile, { recursive: true, force: true }).catch(() => {}); } };
}

export const box = sel => `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; })()`;

// 栏边不切东西：左栏、中栏、信息流会裁掉超出的部分，
// 扫一遍页面上每个东西：它的阴影、被键盘选中时的焦点框（真的让它进入键盘选中的样子再量）有没有伸出裁剪它的那一栏。浮在整页上的（position: fixed）不算。
export const CLIP_SCAN = `(() => { const out = [], px = v => parseFloat(v) || 0;
  const fixed = el => { for (let a = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') return true; return false; };
  const shadow = (cs, e) => { if (!cs.boxShadow || cs.boxShadow === 'none') return; for (const part of cs.boxShadow.split(/,(?![^(]*\\))/)) { if (/inset/.test(part)) continue; const [x = 0, y = 0, blur = 0, spread = 0] = part.replace(/rgba?\\([^)]*\\)|#[0-9a-f]+/gi, '').trim().split(/\\s+/).map(px); e.l = Math.max(e.l, blur + spread - x); e.r = Math.max(e.r, blur + spread + x); } };
  const before = document.activeElement;
  for (const el of document.querySelectorAll('body *')) {
    if (!el.getClientRects().length || fixed(el)) continue;
    const e = { l: 0, r: 0 }; shadow(getComputedStyle(el), e);
    if (el.matches('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea, [tabindex]')) { el.focus({ focusVisible: true, preventScroll: true }); if (document.activeElement === el) { const cs = getComputedStyle(el); if (cs.outlineStyle !== 'none') { const o = px(cs.outlineWidth) + px(cs.outlineOffset); e.l = Math.max(e.l, o); e.r = Math.max(e.r, o); } shadow(cs, e); el.blur(); } }
    if (!e.l && !e.r) continue;
    const r = el.getBoundingClientRect(); if (r.width < 2) continue;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a); if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      if (a.matches('.orient, .screen, #raw, .framer')) break;   // 这几块本来就是把里面裁成圆角或小图，不算
      const c = a.getBoundingClientRect(); if (r.right < c.left || r.left > c.right || r.bottom < c.top || r.top > c.bottom) break;
      const cut = Math.max(c.left - (r.left - e.l), (r.right + e.r) - c.right);
      if (cut > 1.5) out.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className).split(' ').join('.')) + ' 被 ' + (a.id ? '#' + a.id : '.' + String(a.className).split(' ')[0]) + ' 切掉 ' + Math.round(cut) + 'px');
      break;
    }
  }
  before?.focus?.({ preventScroll: true }); return [...new Set(out)]; })()`;
