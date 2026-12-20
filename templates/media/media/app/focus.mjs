import { app, BrowserWindow } from 'electron';
import { appendFile, stat, rename } from 'node:fs/promises';
import path from 'node:path';
import { USER_DATA, TESTING } from './paths.mjs';

// 键盘焦点只跟着用户走：Chromium 里任何一个网页（藏着的也算）加载、刷新、调 window.focus()、被挪到最上面，都会把焦点抢过去，
// 用户在剪辑页、直播台打字打到一半就断了。所以记住用户自己点过、敲过的那一页（owner），别的网页自己拿到焦点就还回去。
// 应用自己换页时用 giveFocus 交过去；Agent 操作网页时模拟的点击、按键用 markSynthetic 先打招呼，不算用户点的。
export const USER_INPUT = new Set(['mouseDown', 'keyDown', 'rawKeyDown', 'gestureTap', 'touchStart']);
const touchedAt = new WeakMap(), syntheticAt = new WeakMap();
let owner = null, granted = null, grantedAt = 0;
export const markSynthetic = wc => syntheticAt.set(wc, Date.now());
// 测试时（CUPCAT_TEST=1）不真的给焦点：macOS 上给网页焦点会把窗口提到最前面、把应用叫到前台
const focusOn = wc => { if (!TESTING) wc.focus(); };
export function giveFocus(wc) { if (!wc || wc.isDestroyed()) return; owner = wc; granted = wc; grantedAt = Date.now(); focusOn(wc); }
app.on('web-contents-created', (_, wc) => {
  wc.on('input-event', (__, e) => { if (USER_INPUT.has(e.type) && Date.now() - (syntheticAt.get(wc) || 0) > 1000) touchedAt.set(wc, Date.now()); });
  wc.on('focus', () => {
    const mine = Date.now() - (touchedAt.get(wc) || 0) < 1500 || (wc === granted && Date.now() - grantedAt < 1500);
    // 单独弹出来的窗口（点链接开的）各管各的：只在同一个窗口里的网页之间还焦点
    const same = () => BrowserWindow.fromWebContents(wc)?.id === BrowserWindow.fromWebContents(owner)?.id;
    if (mine || !owner || owner.isDestroyed() || wc === owner || !same()) { owner = wc; return; }
    note(wc, owner);
    focusOn(owner);
  });
});

// 每次还焦点记一行（谁抢的、还给了谁），在应用数据目录（paths.mjs 的 USER_DATA）的 focus.log，超过 200 KB 换一份
async function note(from, to) {
  const LOG = path.join(USER_DATA, 'focus.log');
  const url = w => { try { return w.getURL().slice(0, 160); } catch { return ''; } };
  try {
    if ((await stat(LOG).catch(() => ({ size: 0 }))).size > 200e3) await rename(LOG, `${LOG}.1`);
    await appendFile(LOG, `${new Date().toISOString()} ${url(from)} → ${url(to)}\n`);
  } catch { }
}
