// 听麦克风：应用自己听系统默认的麦克风，切成一句一句送给本机服务转成文字（直播台的「你说的话」用它）。
// 只在直播时听（一直听着的话麦克风指示灯一直亮）：两秒问一次服务在不在直播（/api/live），在播才开、不播就放开。
// 在一个看不见的网页（mic.html，单独的分区，只有它能用麦克风）里听，切句用 extension/segmenter.js（直播间取声音也用它，参数同一套）。
// 不独占麦克风，OBS 照样收得到同一只。没给权限时在直播台页面那行提示里写去哪里开。
import { WebContentsView, ipcMain, session, systemPreferences } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { call, onRaise } from './host.mjs';
import { APP_DIR, EXTENSION, BASE } from './paths.mjs';

const post = (api, body) => fetch(`${BASE}/api/${api}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }).then(r => r.json()).catch(() => ({}));

let view = null, wanted = false, problem = '', announcedAt = 0, voiceAt = 0;
const NO_PERMISSION = '麦克风没有接上：到「系统设置 → 隐私与安全性 → 麦克风」里允许 CatBox';

function page() {
  if (view) return view;
  const s = session.fromPartition('cupcat-mic');
  s.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'media'));
  s.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  view = new WebContentsView({ webPreferences: { focusOnNavigation: false, session: s, preload: path.join(APP_DIR, 'preload-mic.cjs'), contextIsolation: true, sandbox: false, backgroundThrottling: false } });
  const wc = view.webContents;
  wc.on('did-finish-load', () => { wc.executeJavaScript(readFileSync(path.join(EXTENSION, 'segmenter.js'), 'utf8')).then(() => { if (wanted) wc.send('mic', 'start'); }).catch(() => {}); });
  wc.on('render-process-gone', () => { view = null; if (wanted) setTimeout(listen, 1000); });
  wc.loadFile(path.join(APP_DIR, 'mic.html'));
  return view;
}
// 告诉服务“听麦克风”、开始转写。服务重启以后它又不听了，所以送出去的声音被丢掉时会再说一遍（最多五秒一次）
async function announce() {
  if (Date.now() - announcedAt < 5000) return;
  announcedAt = Date.now();
  await post('control', { action: 'settings', listen: 'mic' });
  await post('control', { action: 'start' });
}
async function listen() {
  // 只有 macOS 要（能）在这里要权限；别的系统打开麦克风时系统自己管
  if (systemPreferences.askForMediaAccess && systemPreferences.getMediaAccessStatus('microphone') !== 'granted' && !(await systemPreferences.askForMediaAccess('microphone'))) { problem = NO_PERMISSION; showProblem(); return; }
  problem = '';
  if (!wanted) return;   // 等授权的时候已经下播了
  const v = page();
  if (!v.webContents.isLoading()) v.webContents.send('mic', 'start');
  announce();
}
function release() {
  view?.webContents.send('mic', 'stop');
  post('voice', { speaking: false, source: 'mic' });
}
const showProblem = () => { if (problem) call('desktop', `(() => { const e = document.getElementById('error'); if (e && !e.textContent) e.textContent = ${JSON.stringify(problem)}; })()`); };

export function setup() {
  ipcMain.on('mic-voice', (e, speaking) => {
    if (e.sender !== view?.webContents || Date.now() - voiceAt < 300) return;
    voiceAt = Date.now();
    post('voice', { speaking: !!speaking, source: 'mic' });
  });
  ipcMain.on('mic-speech', async (e, audio) => {
    if (e.sender !== view?.webContents || typeof audio !== 'string') return;
    const r = await post('speech', { audio, source: 'mic' });
    if (r?.ignored && !r?.idle) announce();
  });
  ipcMain.on('mic-problem', (e, text) => { if (e.sender === view?.webContents) { problem = String(text || ''); showProblem(); } });
  // 两秒问一次在不在直播：在播才开麦克风（服务没起来就当不在播，也不听）
  setInterval(async () => {
    let live = false;
    try { live = (await (await fetch(`${BASE}/api/live`, { signal: AbortSignal.timeout(3000) })).json()).live === true; } catch { live = false; }
    if (live && !wanted) { wanted = true; listen(); } else if (!live && wanted) { wanted = false; release(); }
  }, 2000);
  onRaise.push(m => { if (m === 'desktop') showProblem(); });
}
