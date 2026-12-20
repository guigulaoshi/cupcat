// 电脑直播的直播间网页：每个平台一个网页开着主播自己的直播间，读评论的脚本插进去（room-common.mjs），
// 读到的评论、人数送给本机服务。选中的那个盖在直播台信息流那一栏上（位置由直播台页面报过来），没选中的垫在 CatBox 页面底下照常运行（host.mjs）。
// 开哪几个、默认地址由直播台页面告诉应用（op: rooms）；主播在地址栏里改过的地址记在应用里，比默认的优先（小红书除外，每场都不一样）。
// 小红书那一栏不登录（登着主播本人的号看不了自己的直播间），直播间地址由登着主播号的一个藏起来的网页去“按小红书号搜人”那一页找（extension/xhs-look.js）：
// 直播台说小红书开始推流了、主播点了「回直播间」或「开播了」、刷新时这一栏不在直播间里，就去找；没找到隔 1、2、4 分钟各再找一次就停（不频繁刷新，会被禁）。
import { WebContentsView, ipcMain, session } from 'electron';
import path from 'node:path';
import { extra, call, shutters, onRaise, show, stash, drop, shut, wake } from './host.mjs';
import { guardPopups } from './popups.mjs';
import { wire, stamps, changedPatterns } from './room-common.mjs';
import { APP_DIR, BASE, pref, setPref, webPartition } from './paths.mjs';

const ALLOW = ['source', 'voice', 'speech'];
const GUEST = 'xiaohongshu', FIND_WAIT = [60e3, 120e3, 240e3];
const views = new Map(), defaults = {};
// 这个平台现在露在标签里的是哪个网页
let shown = '', finder = null, findTries = 0, findTimer = 0, watchTimer = 0, last = {};
// parked：收了摊（直播台页面还在后台，它说的开直播间、找小红书都先记着，换回来再做）；lastFound：这一场小红书直播间的地址；findLater：收摊时说过开播了
let parked = false, lastFound = '', findLater = false;

const isFinder = u => { try { const x = new URL(u); return x.hostname.endsWith('xiaohongshu.com') && x.pathname.startsWith('/search_result'); } catch { return false; } };
const inRoom = p => { try { return new URL(views.get(p)?.webContents.getURL() || '').pathname.startsWith('/livestream/'); } catch { return false; } };
const address = p => (p === GUEST ? null : pref(`room.${p}`)) || defaults[p] || 'about:blank';

function make(p, { asFinder = false } = {}) {
  const guest = p === GUEST && !asFinder;
  const v = new WebContentsView({ webPreferences: { focusOnNavigation: false,
    preload: path.join(APP_DIR, 'preload-room.cjs'), contextIsolation: true, sandbox: false, nodeIntegrationInSubFrames: true, backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required', session: session.fromPartition(guest ? 'cupcat-guest' : webPartition()), additionalArguments: asFinder ? ['--cupcat-finder'] : [],
  } });
  const wc = v.webContents;
  if (asFinder) wc.cupcatFinder = true; else wc.cupcatRoom = { base: BASE, allow: ALLOW };
  wc.setAudioMuted(true);
  guardPopups(wc);
  wc.on('render-process-gone', () => setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 300));
  v.setBounds({ x: 0, y: 0, width: asFinder ? 1100 : 420, height: asFinder ? 820 : 720 });
  // 先垫在底下
  stash(v);
  return v;
}
function view(p) {
  if (views.has(p)) return views.get(p);
  const v = make(p);
  views.set(p, v);
  const wc = v.webContents;
  wc.on('did-finish-load', () => tellUrl(p));
  wc.on('did-navigate-in-page', () => tellUrl(p));
  // 搜人那一页不在这一栏里开（这一栏没登录，开不出来）：空着，等找到这一场的直播间再开
  const first = address(p);
  if (!(p === GUEST && isFinder(first))) wc.loadURL(first).catch(() => {});
  return v;
}
// 窗口现在开着哪个地址：告诉直播台页面，地址栏跟着写
const front = p => views.get(p);
const tellUrl = p => { const u = front(p)?.webContents.getURL(); if (u) call('desktop', `window.cupcatRoomUrl?.(...${JSON.stringify([p, u])})`); };

function findRoom(fresh = true) {
  const url = address(GUEST);
  if (!isFinder(url) || parked) return;
  if (fresh) findTries = 0;
  clearTimeout(findTimer);
  finder ||= make(GUEST, { asFinder: true });
  finder.webContents.loadURL(url).catch(() => {});
  // 页面没开出来（没登录被带去别处、断网）：脚本说不了话，到点当没找到
  findTimer = setTimeout(() => found(null), 30e3);
}
function found(raw) {
  clearTimeout(findTimer); findTimer = 0;
  finder?.webContents.loadURL('about:blank').catch(() => {});
  // 交回来的地址只认小红书直播间这一种样子（这句话是网页里的脚本说的，别的一律不开）
  if (typeof raw === 'string' && /^https:\/\/www\.xiaohongshu\.com\/livestream\/[0-9A-Za-z]+(\?xsec_token=[^&#\s]+&xsec_source=pc_search)?$/.test(raw)) { lastFound = raw; view(GUEST).webContents.loadURL(raw).catch(() => {}); return; }
  if (findTries >= FIND_WAIT.length) return;
  findTimer = setTimeout(() => findRoom(false), FIND_WAIT[findTries++]);
}

// 直播台页面说的：rooms 开哪几个；room 把某个平台的网页盖到信息流那一块上（platform 空就都收到底下）；go 换地址；reload 刷新；back 后退；home 回这个平台的直播间；onair 开始推流了
let lastRoom = null;
function message(m) {
  const p = String(m.platform || '');
  // 下播了（直播台说的，已经持续没在播一阵）：收摊
  if (m.op === 'offair') { if (!parked) shut('desktop'); return; }
  if (parked) {
    // 收过摊又开播、或者点了别的直播间：把直播间网页再开出来
    const again = m.op === 'onair' || (m.op === 'room' && p && p !== (lastRoom?.platform || ''));
    if (!again) {
      if (m.op === 'rooms' && Array.isArray(m.rooms)) for (const r of m.rooms) if (r?.platform) defaults[r.platform] = r.url;
      if (m.op === 'room') lastRoom = m;
      return;
    }
    unpark();
    wake('desktop');
  }
  if (m.op === 'rooms' && Array.isArray(m.rooms)) { for (const r of m.rooms) if (r?.platform) { defaults[r.platform] = r.url; view(r.platform); } return; }
  if (m.op === 'room') {
    lastRoom = m;
    shown = views.has(p) ? p : '';
    for (const [k, v] of views) {
      if (k === shown && m.rect) show('desktop', v, { x: Math.round(m.rect.x || 0), y: Math.round(m.rect.y || 0), width: Math.max(1, Math.round(m.rect.w || 0)), height: Math.max(1, Math.round(m.rect.h || 0)) });
      else stash(v);
    }
    tellUrl(p);
    return;
  }
  const wc = front(p)?.webContents;
  if (m.op === 'go') {
    const url = String(m.url || '').trim();
    if (!/^https?:\/\//.test(url)) return;
    if (p !== GUEST) setPref(`room.${p}`, url);
    wc?.loadURL(url).catch(() => {});
  } else if (m.op === 'reload') {
    // 小红书那一栏不在直播间里（还没找到、或者上一场的）：刷新就是重新找一次
    if (p === GUEST && isFinder(address(p)) && !inRoom(p)) findRoom(); else wc?.reload();
  } else if (m.op === 'onair') { if (p === GUEST) findRoom(); }
  else if (m.op === 'back') wc?.navigationHistory.goBack();
  else if (m.op === 'home') { if (p === GUEST && isFinder(address(p))) findRoom(); else wc?.loadURL(address(p)).catch(() => {}); }
}

// 收摊：直播间网页、找直播间的网页全关（登录留着，两个版本共用一份）
function close() {
  parked = true;
  clearTimeout(findTimer); findTimer = 0;
  for (const v of [...views.values(), finder].filter(Boolean)) { drop(v); v.webContents.close(); }
  views.clear(); finder = null; shown = '';
}

// 收过摊再开出来：照直播台上次说的那几个平台把直播间网页再开、小红书那一栏回到这一场找到过的直播间；收摊时说过开播了就再找一次
function unpark() {
  parked = false;
  for (const p of Object.keys(defaults)) view(p);
  if (lastFound && views.has(GUEST)) views.get(GUEST).webContents.loadURL(lastFound).catch(() => {});
  if (findLater) { findLater = false; findRoom(); }
}

export function setup() {
  wire();
  extra.desktop = { handlers: ['studio'], on: { studio: message } };
  shutters.desktop = close;
  // 收过摊再换上来：直播间网页再开出来、摆回原处
  onRaise.push(m => { if (m === 'desktop' && parked) { unpark(); if (lastRoom) message(lastRoom); } });
  ipcMain.on('xhsroom', (e, m) => { if (finder && e.sender === finder.webContents) found(m?.url); });
  // 读评论脚本一改就自己换上：每两秒看一眼 extension/ 里的脚本，改了哪个，就把用到它的那几个平台的网页刷新一次（刷新时预加载脚本会拿新的）
  last = stamps();
  watchTimer = setInterval(() => {
    const now = stamps(), patterns = changedPatterns(last, now);
    last = now;
    if (!patterns.length) return;
    for (const v of views.values()) { const u = v.webContents.getURL(); if (patterns.some(p => new RegExp(p).test(u))) v.webContents.reload(); }
  }, 2000);
}
