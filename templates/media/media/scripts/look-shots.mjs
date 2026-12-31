// 直播台滤镜格子里每套特效的小图：
// 每套特效在真浏览器里把直播画面的背景层照横屏开一遍、写一句话题，等动画放完截一张，存成 assets/looks/<特效>.jpg（进 Git），直播台从 /look/<特效>.jpg 拿。
// 用法（服务开着）：node scripts/look-shots.mjs [服务地址，默认 http://127.0.0.1:4319]。加了特效、换了背景就重跑一次。
// 只在这个页面里换特效（setTheme），不动服务里存的特效，直播画面不受影响。
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { svcPort } from '../lib/portable.mjs';

const base = process.argv[2] || `http://127.0.0.1:${svcPort(4319)}`;
const out = path.join(import.meta.dirname, '..', 'assets', 'looks');
const CHROME = process.env.CUPCAT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const THEMES = ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv'];   // 透明背景没有截图（背景是真实的房间，格子里是一张示意）
const sleep = ms => new Promise(r => setTimeout(r, ms));

const profile = await mkdtemp(path.join(tmpdir(), 'cupcat-shots-'));
const chrome = spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
try {
  let port = 0; for (let i = 0; i < 80 && !port; i++) { await sleep(125); port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]) || 0; }
  let target; for (let i = 0; i < 40 && !target; i++) { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); if (!target) await sleep(125); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const waiting = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } };
  const send = (method, params = {}) => new Promise(resolve => { const id = ++n; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 360, deviceScaleFactor: 2, mobile: false });
  await mkdir(out, { recursive: true });
  // 每套特效用自己的版面，不沿用服务眼下开着的那套（不然每格都带着那套特效的版面）
  const layouts = (await (await fetch(`${base}/api/layouts`)).json()).layouts || {};
  for (const theme of THEMES) {
    await send('Page.navigate', { url: `${base}/wall?backdrop=1` });
    for (let i = 0; i < 60 && !(await run(`typeof setTheme === 'function' && typeof events === 'object'`)); i++) await sleep(100);
    await run(`events.close(); showTv(null); setTheme('${theme}', .35, 2, 1); showLayout(${JSON.stringify(layouts[theme] || null)}); text = null; show('今晚聊点什么？')`);
    await sleep(theme === 'night' ? 4500 : 3000);   // 星空的字是星星聚出来的，等它聚完
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
    await writeFile(path.join(out, `${theme}.jpg`), Buffer.from(shot.result.data, 'base64'));
    console.log('截好了', theme);
  }
  ws.close();
} finally { const gone = chrome.exitCode !== null || chrome.signalCode !== null ? null : new Promise(r => chrome.once('exit', r)); chrome.kill(); let late; await Promise.race([gone, new Promise(r => { late = setTimeout(r, 5000); })]); clearTimeout(late); await rm(profile, { recursive: true, force: true }).catch(() => {}); }
