// 直播间网页的预加载脚本（每个框都跑，nodeIntegrationInSubFrames），往直播间里插读评论脚本。
// - 一开始：网页里的视频一律静音（网页自己的环境里，每半秒补一次）。
// - 在一个隔开的环境（CUPCAT_WORLD）里先造好读评论脚本要用的 chrome.runtime.sendMessage 和 webkit.messageHandlers.cupcat（脚本见了它就在结果里带 app: true），
//   经主进程（room-common.mjs）转给本机服务。
// - 网页 DOM 好了以后，照清单把脚本一个一个插进去：MAIN 世界的放网页自己的环境，别的放隔开的环境（一个脚本一段，和插件、原来的应用一样共享顶层变量）。
// - 小红书找直播间的那一页（--cupcat-finder）：在网页自己的环境里给 xhs-look.js 一个 webkit.messageHandlers.xhsroom，它把找到的地址交回来。
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const CUPCAT_WORLD = 1001;
const finder = process.argv.includes('--cupcat-finder');
const { mute, scripts } = ipcRenderer.sendSync('room-scripts', { url: location.href, main: process.isMainFrame });

if (mute) webFrame.executeJavaScript(mute).catch(() => {});
if (finder && process.isMainFrame) {
  contextBridge.exposeInMainWorld('webkit', { messageHandlers: { xhsroom: { postMessage: m => ipcRenderer.send('xhsroom', m) } } });
}
if (scripts.length) {
  contextBridge.exposeInIsolatedWorld(CUPCAT_WORLD, '__cupcatIpc', { send: m => ipcRenderer.invoke('cupcat', m) });
  const shim = `
    self.webkit = { messageHandlers: { cupcat: { postMessage: m => __cupcatIpc.send(m) } } };
    if (!self.chrome || !self.chrome.runtime) self.chrome = { runtime: { id: 'cupcat-app', lastError: null, sendMessage(message, done) {
      self.webkit.messageHandlers.cupcat.postMessage(message).then(answer => done && done(answer || {}), () => { chrome.runtime.lastError = { message: 'offline' }; try { done && done({}); } finally { chrome.runtime.lastError = null; } });
    } } };`;
  webFrame.executeJavaScriptInIsolatedWorld(CUPCAT_WORLD, [{ code: shim }]).catch(() => {});
  const go = () => {
    for (const s of scripts) {
      const run = s.world === 'main' ? webFrame.executeJavaScript(s.code) : webFrame.executeJavaScriptInIsolatedWorld(CUPCAT_WORLD, [{ code: s.code }]);
      run.catch(() => {});
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else go();
}
