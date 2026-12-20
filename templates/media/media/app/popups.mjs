// 平台网页里点链接要开新窗口的：不另开窗口，在原来那个网页里打开，像正常浏览器的“在当前标签打开”。
// 已经带着地址的直接在原网页打开；先开一个空窗口、再往里填地址的（不少后台这么做），放一个藏起来的窗口接住，等到真地址再在原网页打开；
// weixin:// 这类打开别的 App 的地址不理。藏起来的窗口 30 秒没等到地址就关掉。
import { BrowserWindow } from 'electron';

const web = u => /^https?:\/\//i.test(u || '');

export function guardPopups(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (web(url)) { wc.loadURL(url); return { action: 'deny' }; }
    if (url && url !== 'about:blank') return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: { show: false, width: 400, height: 300, webPreferences: { focusOnNavigation: false, backgroundThrottling: false } } };
  });
  wc.on('did-create-window', child => {
    let done = false;
    const take = (e, url) => {
      if (done || !web(url)) return;
      done = true; e?.preventDefault?.();
      wc.loadURL(url);
      setTimeout(() => { if (!child.isDestroyed()) child.destroy(); }, 0);
    };
    child.webContents.on('will-navigate', e => take(e, e.url));
    child.webContents.on('will-redirect', e => take(e, e.url));
    child.webContents.on('did-start-navigation', e => { if (e.isMainFrame) take(e, e.url); });
    setTimeout(() => { if (!child.isDestroyed()) child.destroy(); }, 30000);
  });
}

export function setup() {}
