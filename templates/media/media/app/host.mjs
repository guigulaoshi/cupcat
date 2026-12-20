// 自媒体在 CatBox 窗口里的那一层：直播间、平台后台这些网页（各模块自己开的视图）放在哪、页面在哪、哪一页露着。
// 自媒体的页面是 CatBox 右栏的页签（模板 template.json 的 tabs）；页面经 window.webkit.messageHandlers.<通道> 说话（CatBox 外壳的 bridge），说的位置是相对页面自己的。
// 这里把它换成窗口里的位置：show(页, 视图, 位置) 盖在那一页的框上（框藏了、挪了跟着收起、挪过去），stash(视图) 垫在 CatBox 页面底下照常运行（不用 setVisible 藏，藏了直播间会停读评论）。
// 一页的框从藏着变成露出来算“换上来”（onRaise）；
import { powerSaveBlocker } from 'electron';
import { whereTo } from './goto.mjs';
import { createAwake } from './awake.mjs';
export { markSynthetic } from './focus.mjs';

let ctx = null;
// 每一页认哪个地址（只看路径：试用时页面从别的端口出；「直播」页 /live 里嵌着电脑直播 /studio；直播记录 /lives 是自媒体对话自己的页签）
const PAGE_OF = {
  live: u => u.pathname === '/live',
  desktop: u => u.pathname === '/studio',
  lives: u => u.pathname === '/lives',
  accounts: u => u.pathname === '/accounts' && u.hash !== '#settings',
};
const LIVE_MODES = new Set(['desktop']);
export const modeOf = url => { try { const u = new URL(url); return Object.keys(PAGE_OF).find(m => PAGE_OF[m](u)) || ''; } catch { return ''; } };

// 各模块登记：extra[页] = { handlers: [通道], on: { 通道: (消息) => {} } }；换上来时 onRaise 里的每个函数被叫（参数是哪一页）；shutters[页] 收掉那一页的直播间网页
export const extra = {}, onRaise = [], shutters = {};
// 每一页现在是右栏哪个框（hv:<项目>|<页签>），露没露着；liveTab 是「直播」页里当前选中的子标签，liveOffset 是子标签栏的高度（像素）
const host = {}, on = {};
const settingsOn = new Set();
let liveTab = 'desktop', liveOffset = 0;
export const state = { get win() { return ctx?.win || null; } };
export const isOn = m => !!on[m] && !settingsOn.has(m) && (!LIVE_MODES.has(m) || !host.live || m === liveTab);

// 在那一页里跑一段：右栏里地址对得上的框都跑（回第一个的结果）
export async function call(m, js) {
  if (!ctx) return null;
  let first = null, got = false;
  for (const f of ctx.subframes()) {
    if (modeOf(f.url) !== m) continue;
    const r = await f.executeJavaScript(js).catch(() => null);
    if (!got) { first = r; got = true; }
  }
  return first;
}

// —— 视图摆在哪 ——
const want = new Map();
function placeOne(v, w) {
  const root = ctx?.root, f = host[w.mode] && ctx.frame(host[w.mode]);
  if (!root || v.webContents?.isDestroyed()) return;
  if (!f || !isOn(w.mode)) { root.addChildView(v, 0); return; }
  const dy = LIVE_MODES.has(w.mode) && host.live ? liveOffset : 0;
  const x = Math.max(f.x + w.rect.x, f.clip.x), y = Math.max(f.y + dy + w.rect.y, f.clip.y);
  const right = Math.min(f.x + w.rect.x + w.rect.width, f.clip.x + f.clip.w), bottom = Math.min(f.y + dy + w.rect.y + w.rect.height, f.clip.y + f.clip.h);
  if (right - x < 2 || bottom - y < 2) { root.addChildView(v, 0); return; }
  root.addChildView(v);
  v.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(right - x), height: Math.round(bottom - y) });
}
// 盖在 m 那一页上，rect 是相对那一页的 { x, y, width, height }
export function show(m, v, rect) { want.set(v, { mode: m, rect }); placeOne(v, want.get(v)); }
// 垫在页面底下照常运行；size 给的话至少这么大（太小的网页有的平台会换成手机排版）
export function stash(v, size) {
  want.delete(v);
  ctx?.root?.addChildView(v, 0);
  if (size) { const b = v.getBounds(); if (b.width < size.width || b.height < size.height) v.setBounds({ x: 0, y: 0, ...size }); }
}
export function drop(v) { want.delete(v); try { ctx?.root?.removeChildView(v); } catch { /* 已经不在了 */ } }
const replace = () => { for (const [v, w] of want) placeOne(v, w); keepAwake(); };
// 查问题用：窗口里叠着哪些视图（从底到顶）
export const describe = () => ({
  views: (ctx?.root?.children || []).map(v => ({ page: v === ctx.page, url: v.webContents?.getURL() || '', bounds: v.getBounds(), shown: want.get(v)?.mode || '', rect: want.get(v)?.rect })),
  pages: Object.fromEntries(Object.keys(PAGE_OF).map(m => [m, { frame: host[m] || '', on: !!on[m], settings: settingsOn.has(m), at: host[m] ? ctx.frame(host[m]) : null }])),
});

// —— 防休眠：电脑直播的直播间开着时应用不打盹 ——
// 每次页面露出、收起、换子标签后都对一遍：电脑直播那页不露着了就摘掉（上面盖着设置不算收起，直播还在跑）
const awake = createAwake(powerSaveBlocker, () => process.env.CUPCAT_TEST === '1');
// 下播收了摊的页（直播间网页已关）：防休眠放开，直到再开播、换直播间或页面再换上来
const resting = new Set();
const keepAwake = () => awake(!!on.desktop && !resting.has('desktop') && (!host.live || liveTab === 'desktop'));
// 下播：收掉那一页的直播间网页、放开防休眠
export function shut(m) { shutters[m]?.(); resting.add(m); keepAwake(); }
// 又要用了（开播、换直播间）：防休眠照旧
export function wake(m) { if (resting.delete(m)) keepAwake(); }

// 换上来了
async function raised(m) {
  resting.delete(m);
  keepAwake();
  for (const fn of onRaise) fn(m);
  call(m, 'window.cupcatShown?.()');
}

// 「剪这条」「去直播记录」这些：带到 CatBox 里那段对话的那个页签（哪段、哪页见 goto.mjs）
async function goTo(message) {
  const to = whereTo(await ctx.tree(), ctx.id, message);
  if (!to) return;
  await ctx.go(to.id, to.tab);
  if (!to.liveTab) return;
  // 「直播」页在另一段对话里，刚换过去时那一页可能还没载好：等它出来再换子标签
  for (let i = 0; i < 20 && !ctx.subframes().some(f => modeOf(f.url) === 'live'); i++) await new Promise(r => setTimeout(r, 150));
  void call('live', `window.cupcatLiveTab?.(${JSON.stringify(to.liveTab)})`);
}

export function start(c) {
  ctx = c;
  // shell 通道：设置整页开着时这一页的视图都收起来；liveTab 是「直播」页里换子标签；mode 是换页
  ctx.bridge('shell', u => !!modeOf(u), (message, f) => {
    const m = modeOf(f.url);
    if (message.op === 'settings') { if (message.open) settingsOn.add(m); else settingsOn.delete(m); replace(); }
    else if (message.op === 'liveTab' && LIVE_MODES.has(message.mode)) {
      host.live = ctx.hostOf(f) || host.live;
      const prev = liveTab;
      liveTab = message.mode;
      if (Number.isFinite(message.top) && message.top >= 0) liveOffset = Math.round(message.top);
      replace();
      if (liveTab !== prev && isOn(liveTab)) void raised(liveTab);
    }
    else if (message.op === 'mode') void goTo(message);
  });
  for (const [m, e] of Object.entries(extra)) for (const name of e.handlers || []) {
    ctx.bridge(name, u => modeOf(u) === m, (message, f) => {
      // 头一回说话（或换了个框）：认下它在哪个框；框正露着就算换上来了
      const was = host[m];
      host[m] = ctx.hostOf(f) || host[m];
      if (was !== host[m]) { const now = !!ctx.frame(host[m])?.on, up = now && !on[m]; on[m] = now; if (up) void raised(m); }
      e.on?.[name]?.(message);
    });
  }
  ctx.onFrames(frames => {
    const up = [];
    for (const m of Object.keys(PAGE_OF)) {
      const now = !!(host[m] && frames.get(host[m])?.on);
      if (now && !on[m]) up.push(m);
      on[m] = now;
    }
    replace();
    for (const m of up) void raised(m);
  });
}
