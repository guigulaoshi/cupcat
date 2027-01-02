// 导出时要在后台无界面 Chrome 里画东西（字幕）：起一个只给它用的本机小服务（送剪辑的 web/、core/，再加上调用方给的文件），开一页空白页，回 run(表达式) 和 close()。
// Chrome 按系统常见位置找（mac 的 Chrome.app、Windows 的 Chrome 或自带的 Edge、Linux 的 google-chrome/chromium），VIBECUT_CHROME 可以换。不出声、不弹窗（不碰系统钥匙串）；进程退出时连 Chrome 一起收掉。
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handle } from '../serve.mjs';
import { children, dropWork, sweep, workDir } from './plugins.mjs';
import { IS_MAC, IS_WIN } from './portable.mjs';

// 本机能用的 Chrome 内核浏览器；找不到给 ''
export function findChrome(env = process.env) {
  if (env.VIBECUT_CHROME) return env.VIBECUT_CHROME;
  const win = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
  const list = IS_MAC
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
    : IS_WIN
      ? [...win.map(d => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')), ...win.map(d => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))]
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
  return list.find(f => f && existsSync(f)) || '';
}
const CHROME = findChrome();
const sleep = ms => new Promise(r => setTimeout(r, ms)), EXIT_MS = 5000;

// files：Map(地址 → 本机文件)，页面里 fetch、<img> 用得到；go(地址) 打开这个小服务上的一页；offline 时除了本机一概连不上。send 直接发 DevTools 命令
export async function openPage({ files = new Map(), offline = false } = {}) {
  if (!CHROME) throw new Error('导出带文字、动画的画面要用 Chrome（或 Edge），这台电脑上没找到；装上 Chrome 或设 VIBECUT_CHROME 指向它');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/blank.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><meta charset="utf-8"><body></body>'); }
    const file = files.get(url.pathname);
    if (file) { res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return createReadStream(file).on('error', () => res.end()).pipe(res); }
    if (!(await handle(req, res, url))) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await sweep(tmpdir(), 'vibecut-chrome-');
  const profile = workDir(path.join(tmpdir(), 'vibecut-chrome-'));
  const child = spawn(CHROME, ['--headless=new', '--mute-audio', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] : []), 'about:blank'], { stdio: 'ignore', windowsHide: true });
  // 地址指到不存在或不能跑的文件：spawn 异步报 error，不接整个导出进程就崩了；记下来，下面等端口时马上报
  let spawnErr = null;
  child.on('error', e => { spawnErr = e; });
  // 命令被打断时先等它退、再删它的目录（process.mjs）
  if (child.pid) children.add(child);
  let left = false;
  const over = new Promise(r => { child.once('exit', () => { left = true; children.delete(child); r(); }); if (!child.pid) child.once('error', r); });
  const kill = () => child.kill();
  process.once('exit', kill);
  let ws;
  const close = async () => {
    try { ws?.close(); } catch { /* 已经关了 */ }
    child.kill(); process.removeListener('exit', kill);
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    // 等它真退了再删：还在退的时候会把文件写回去。迟迟不退就强停
    let late; const hard = setTimeout(() => child.kill('SIGKILL'), EXIT_MS); await Promise.race([over, new Promise(r => { late = setTimeout(r, EXIT_MS * 2); })]); clearTimeout(hard); clearTimeout(late);   // 定时器不清，命令做完了还要多等它
    await dropWork(profile);
  };
  try {
    let port = 0;
    for (let i = 0; i < 450 && !port && !spawnErr && !left; i++) { await sleep(100); port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]) || 0; }
    if (!port) throw new Error(spawnErr ? `导出要用的后台 Chrome 起不来（${CHROME}：${spawnErr.code || spawnErr.message}）` : '导出要用的后台 Chrome 没起来');
    let target;
    for (let i = 0; i < 100 && !target && !left; i++) { const list = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).catch(() => null); target = Array.isArray(list) ? list.find(t => t.type === 'page') : null; if (!target) await sleep(100); }
    if (!target) throw new Error('导出要用的后台 Chrome 没起来');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; });
    let n = 0;
    const waiting = new Map();
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } };
    // 后台 Chrome 中途没了（崩了、被收了）或者一步两分钟还没回：这一步报错，不让导出一直卡着
    let gone = null;
    const fail = why => { gone ||= why; for (const done of waiting.values()) done({ gone }); waiting.clear(); };
    child.once('exit', () => fail('导出要用的后台 Chrome 中途退出了'));
    ws.onclose = () => fail('导出要用的后台 Chrome 断开了');
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      if (gone) return reject(new Error(gone));
      const id = ++n, timer = setTimeout(() => { waiting.delete(id); reject(new Error('后台 Chrome 两分钟没回话')); }, 120000);
      waiting.set(id, m => { clearTimeout(timer); m.gone ? reject(new Error(m.gone)) : resolve(m); });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const run = async expression => {
      const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n    at ')[0].replace(/^(?:Uncaught )?(?:Error: )+/, '') || '后台 Chrome 里出错');
      return r?.result?.value;
    };
    await send('Page.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/blank.html` });
    for (let i = 0; i < 50 && !(await run(`document.readyState === 'complete' && location.pathname === '/blank.html'`).catch(() => false)); i++) await sleep(100);
    // 打开一页（先回空白页，同一个地址再开也是新的一页）
    const go = async at => {
      const base = `http://127.0.0.1:${server.address().port}`, there = async (u, ok) => {
        await send('Page.navigate', { url: `${base}${u}` });
        for (let i = 0; i < 100; i++) { if (await run(ok).catch(() => false)) return; await sleep(50); }
        throw new Error('后台 Chrome 里这一页没打开');
      };
      await there('/blank.html', `location.pathname === '/blank.html'`);
      await there(at, `location.pathname === ${JSON.stringify(at.split('#')[0])}`);
    };
    return { run, send, go, close };
  } catch (e) { await close(); throw e; }
}
