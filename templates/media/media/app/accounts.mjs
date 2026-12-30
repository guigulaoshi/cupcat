// 「数据」页里的六个平台创作者后台（ACCOUNT_HOMES），和 Agent 操作它们的指令。
// 每个平台一个网页，开了就不关：选中的那个盖在「数据」页的 slot 上，别的垫在 CatBox 页面底下照常运行（Agent 在后台照样能操作，host.mjs）。网页登录分区跟随 CatBox 外壳提供的 partition。
// 读数：用户要的时候（「数据」页的「刷新数据」、bin/page.mjs collect）和每晚一次的定时任务来叫时，把开着发布的平台的粉丝、近期数据、最近的作品读一遍，读完一个交一个给服务（/api/accounts/stats）；读数脚本在 scripts/。
// 一个平台读太久就跳过它接着读下一个，错误写进 app.log；应用自己不按时读（见下面「汇总」）。
// Agent 的指令（经 control.mjs）：views tabs open show go back reload read click type key scroll eval shot upload collect。
import { WebContentsView, session, dialog } from 'electron';
import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extra, state, call, isOn, show, stash, drop, describe, markSynthetic } from './host.mjs';
import { guardPopups } from './popups.mjs';
import { startControl } from './control.mjs';
import { APP_DIR, BASE, logError, pref, setPref, webPartition } from './paths.mjs';
import { LOGIN_PAGE, Moved, stay, steady, where } from './page-wait.mjs';

// 抖音、视频号、小红书、B站、YouTube、TikTok；微博不放；Instagram 只走官方接口，没有后台网页，也不放。开哪几个看设置「平台」的发布开关（YouTube、TikTok 默认关）
export const ACCOUNT_HOMES = [
  ['douyin', '抖音', 'https://creator.douyin.com/'],
  ['weixin', '视频号', 'https://channels.weixin.qq.com/platform'],
  ['xiaohongshu', '小红书', 'https://creator.xiaohongshu.com/'],
  ['bilibili', 'B站', 'https://member.bilibili.com/platform/home'],
  ['youtube', 'YouTube', 'https://studio.youtube.com/'],
  ['tiktok', 'TikTok', 'https://www.tiktok.com/tiktokstudio/content'],
];
const homeOf = p => ACCOUNT_HOMES.find(a => a[0] === p)?.[2];
// 读作品时先去哪一页（不写就是后台首页）
const VIDEO_URL = { xiaohongshu: 'https://creator.xiaohongshu.com/new/note-manager', weixin: 'https://channels.weixin.qq.com/platform/post/list', tiktok: 'https://www.tiktok.com/tiktokstudio/content' };
// 读粉丝时去哪一页（不写就是上面的后台首页）：TikTok 的「回首页」是作品页，粉丝在 Studio 首页
const COLLECT_URL = { tiktok: 'https://www.tiktok.com/tiktokstudio' };
const script = name => readFileSync(path.join(APP_DIR, 'scripts', `${name}.js`), 'utf8');
// Agent 读页面、点、填字的脚本跑在一个网页改写不到的隔离环境里（原来的 .defaultClient），编号（__cupcatRefs）留在那里
const APP_WORLD = 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 停一下，长短不一（读数时像人一样，不按固定节拍）
const rest = (lo, hi) => sleep(lo + Math.random() * (hi - lo));

const views = new Map();
let shown = '', slot = null, uploads = [], uploadsAt = 0, dialogs = [];
const UPLOAD_KEEP = 180e3;
const active = () => isOn('accounts');

// 一段函数体（可以 return、await），参数包成同名变量，在网页里（world 是 null）或隔离环境里跑
function run(wc, body, args = {}, world = null) {
  const code = `(async (${Object.keys(args).join(', ')}) => {\n${body}\n})(${Object.values(args).map(v => JSON.stringify(v)).join(', ')})`;
  return world == null ? wc.executeJavaScript(code, true) : wc.executeJavaScriptInIsolatedWorld(world, [{ code }], true);
}

// 网页弹“选文件”、alert、confirm：用调试协议接住。Agent 先交代过要传哪些文件就直接交；否则弹系统的选文件窗口给主播自己选。
// alert 直接过；confirm 一律按“取消”（不替主播答应），都记下来，下一个指令的结果里告诉 Agent
function watch(wc) {
  try { wc.debugger.attach('1.3'); } catch { return; }
  const cmd = (m, p) => wc.debugger.sendCommand(m, p).catch?.(() => {});
  cmd('Page.enable'); cmd('Page.setInterceptFileChooserDialog', { enabled: true });
  wc.debugger.on('message', async (_e, method, params) => {
    if (method === 'Page.javascriptDialogOpening') {
      const alert = params.type === 'alert';
      dialogs.push(alert ? `提示：${params.message}` : `${params.type === 'confirm' ? '确认框' : '对话框'}（已按取消）：${params.message}`);
      cmd('Page.handleJavaScriptDialog', { accept: alert });
    }
    if (method === 'Page.fileChooserOpened') {
      // 交代了几分钟还没点上传的作废：不能过后哪个网页弹选文件时悄悄交上去
      let files = Date.now() - uploadsAt < UPLOAD_KEEP ? uploads : []; uploads = [];
      if (!files.length) {
        const r = await dialog.showOpenDialog(state.win, { properties: ['openFile', ...(params.mode === 'selectMultiple' ? ['multiSelections'] : [])] });
        files = r.canceled ? [] : r.filePaths;
      }
      if (params.mode !== 'selectMultiple') files = files.slice(0, 1);
      if (params.backendNodeId) cmd('DOM.setFileInputFiles', { files, backendNodeId: params.backendNodeId });
    }
  });
}

function make(url, { keep = true } = {}) {
  const v = new WebContentsView({ webPreferences: { focusOnNavigation: false, session: session.fromPartition(webPartition()), backgroundThrottling: false, contextIsolation: true } });
  v.setBounds({ x: 0, y: 0, width: 1280, height: 860 });
  const wc = v.webContents;
  if (keep) { guardPopups(wc); watch(wc); }
  wc.on('render-process-gone', () => setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 300));
  wc.setAudioMuted(true);
  // 首屏被跳到登录页时 loadURL 会回 ERR_ABORTED，不当错
  wc.loadURL(url).catch(() => {});
  return v;
}
function view(p) {
  if (views.has(p)) return views.get(p);
  const home = homeOf(p);
  if (!home) return null;
  // 上次停在哪一页，重开还回那一页
  const v = make(pref(`account.${p}`, home));
  v.webContents.on('did-finish-load', () => { const u = v.webContents.getURL(); if (/^https?:/.test(u)) setPref(`account.${p}`, u); });
  // 数据页上的地址栏跟着走
  const tell = () => { const u = v.webContents.getURL(); if (u) call('accounts', `window.cupcatAccountUrl?.(...${JSON.stringify([p, u])})`); };
  v.webContents.on('did-navigate', tell); v.webContents.on('did-navigate-in-page', tell); v.webContents.on('did-finish-load', tell);
  views.set(p, v);
  place();
  return v;
}

// 关掉这几个平台的后台网页（改走官方接口的）
function dropViews(list) {
  for (const p of list) {
    const v = views.get(p);
    if (!v) continue;
    views.delete(p);
    drop(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
  }
}

// 摆位置：选中的后台盖在「数据」页的 slot 上（那一页藏着时 host.mjs 先收着，露出来再盖上去）；别的垫在底下照常运行（给正常的大小，免得网页换成手机排版）
function place() {
  for (const [p, v] of views) {
    if (p === shown && slot && slot.width > 1) show('accounts', v, slot);
    else stash(v, { width: 1280, height: 860 });
  }
}

// 发布记录页说的：现在选的是哪个标签、slot 在哪（layout），去哪个地址（go）、回首页、刷新、后退、刷新数据
function message(m) {
  const p = String(m.tab || '');
  if (m.op === 'layout') {
    shown = p;
    if (m.rect) slot = { x: Math.round(m.rect.x || 0), y: Math.round(m.rect.y || 0), width: Math.round(m.rect.w || 0), height: Math.round(m.rect.h || 0) };
    if (shown) view(shown);
    place();
  } else if (m.op === 'home' && homeOf(p)) view(p)?.webContents.loadURL(homeOf(p));
  else if (m.op === 'go' && /^https?:\/\//.test(String(m.url || '')) && homeOf(p)) view(p)?.webContents.loadURL(String(m.url)).catch(() => {});
  else if (m.op === 'reload') views.get(p)?.webContents.reload();
  else if (m.op === 'back') views.get(p)?.webContents.navigationHistory.goBack();
  else if (m.op === 'collect') collect();
}

// —— 汇总：一个平台一个看不见的临时网页（同一份登录）去它后台，等数出来读下来；读完一个就交给服务存一个（partial），一轮读完再交一次（服务再问官方接口的平台、认新视频），再让数据页重画 ——
// 一个平台读太久（网页卡在登录页、脚本一直不返回）就不等了：关掉它的网页、记下错误交上去，接着读下一个；卡在登录页的记成登录失效。
// 用户手动要（「数据」页的「刷新数据」、bin/page.mjs collect）或 CatBox 定时任务来叫（最多每晚一次）才读，应用自己不按时读。像人一样慢慢看：打开后台先停几秒，换页、翻页、换平台之间都停一会儿，长短不一；
// 一轮读完 GAP 之内再叫读，不读，回一句多久以后再来（平台会把太勤的访问当成机器）
// LOGIN_WAIT：读之前等网页停在不是登录页的地方最多多久（小红书打开后要过一会儿才自己续上登录跳回来）
const PLATFORM_MS = 180e3, PLATFORM_ALL_MS = 900e3, LOGIN_WAIT = 60e3, GAP = 30 * 60e3;
let collecting = false, lastDone = 0;
const post = body => fetch(`${BASE}/api/accounts/stats`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) })
  .then(async r => { if (!r.ok) throw new Error(`服务回 ${r.status}${await r.text().then(t => ` ${t.slice(0, 200)}`).catch(() => '')}`); });
// 等 work 做完，最多等 ms；超时回 null（work 还在后面跑也不管它了）
const within = (work, ms) => { let timer; return Promise.race([work, new Promise(r => { timer = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(timer)); };
async function collect(all = false) {
  // 每一步都有上限（每个平台的超时、交给服务的超时），一轮总会读完
  if (collecting) return { error: '正在汇总，等一下' };
  const wait = lastDone + GAP - Date.now();
  if (wait > 0) { const min = Math.ceil(wait / 60e3); call('accounts', `window.cupcatCollectWait?.(${min})`); return { error: `刚读过，${min} 分钟以后再刷（读太勤会被平台当成机器）` }; }
  const round = Date.now();
  collecting = true;
  call('accounts', 'window.cupcatSummaryBusy?.(true)');
  const out = {}, common = script('collect-common');
  let saved = false, lost = 0;
  try {
    // 设置「平台」里发布关掉的不读（服务的 /api/platforms；问不到就照旧全读）
    const plat = await fetch(`${BASE}/api/platforms`, { signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => null), on = plat?.publish || null, api = plat?.api || [];
    // 走官方接口的平台（服务自己去问接口，见 youtube-api.mjs）：不读网页，开着的后台网页也关掉
    dropViews(api);
    let first = true;
    for (const [p, , start] of ACCOUNT_HOMES) {
      const home = COLLECT_URL[p] || start;
      if ((on && !on.includes(p)) || api.includes(p)) continue;
      // 没有读数脚本的平台不读（以后接新平台：先加后台标签，读数脚本写好了才读）
      if (!existsSync(path.join(APP_DIR, 'scripts', `collect-${p}.js`))) continue;
      // 换平台之间歇一会儿，不一个接一个连着开
      if (!first) await rest(8000, 20000);
      first = false;
      const v = make(home, { keep: false }), wc = v.webContents;
      const go = url => { if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {}); };
      // 垫在最底下，看不见，但照常画画面
      stash(v);
      // 在网页里跑读数脚本：先等网页停下来；跑到一半网页自己跳走了（续上登录跳回首页），等它再停下来重跑，再跑最多三回
      const runHere = async (body, args, world, moved = 0) => {
        await steady(wc, LOGIN_WAIT);
        try { return await stay(wc, run(wc, body, args, world)); } catch (e) { if (e instanceof Moved && moved < 3) return runHere(body, args, world, moved + 1); throw e; }
      };
      const read = async again => {
        // 在登录页等了一分钟还没自己登录上：就是掉了登录，不再重开重等
        if (!(await steady(wc, LOGIN_WAIT)) && !wc.isDestroyed()) return { login: false };
        let got;
        try { got = (await runHere(`${common}\n${script(`collect-${p}`)}\nreturn await poll(grab);`)) || { error: '没读到' }; } catch (e) { got = { error: e.message }; }
        // 落在登录页、或者读到一半出错：重开再读一次
        if (again && (got.login === false || (got.error && got.fans == null))) { await rest(15000, 30000); go(home); await rest(4000, 8000); return read(false); }
        return got;
      };
      // 读到一半超时的，已经读到的（粉丝这些）留着
      let got = null;
      const one = async () => {
        await rest(4000, 9000);
        got = await read(true);
        if (got.login !== false) {
          if (VIDEO_URL[p]) { await rest(3000, 8000); go(VIDEO_URL[p]); await rest(3000, 7000); } else await rest(2000, 5000);
          // 视频号是微前端，会改写网页环境里的查找函数：在隔离环境里读（DOM 一样，接口照样带登录）
          try { got.videos = await runHere(`${common}\n${script(`videos-${p}`)}\nreturn await pollVideos(grabVideos);`, { days: all ? 36500 : 31, pagesMax: all ? 60 : 4 }, p === 'weixin' ? APP_WORLD : null); } catch (e) { got.videosError = e.message; }
        }
        return got;
      };
      const ms = all ? PLATFORM_ALL_MS : PLATFORM_MS;
      const done = await within(one().catch(e => ({ error: e.message })), ms);
      if (done) got = done;
      else {
        const at = where(wc.isDestroyed() ? '' : wc.getURL()), why = `读了 ${ms / 1000} 秒没读完（停在 ${at || '空白页'}）`;
        if (got) got = { ...got, videosError: why };
        else got = { error: why, ...(LOGIN_PAGE.test(at) ? { login: false } : {}) };
      }
      out[p] = got;
      if (got.error || got.videosError) logError(`读数：${p} 没读全（${got.error || got.videosError}）`);
      drop(v);
      if (!wc.isDestroyed()) wc.close();
      try { await post({ stats: { [p]: got }, at: round, partial: true }); } catch (e) { lost++; logError(`读数：${p} 的数没交给服务`, e); }
    }
    await post({ stats: {}, at: round });
    // 有平台没交上的这一轮不算存好
    saved = !lost;
    lastDone = Date.now();
  } catch (e) {
    logError(`读数：这一轮没交齐（${Object.keys(out).join('、') || '还没读到平台'}）`, e);
  } finally {
    collecting = false;
    call('accounts', 'window.cupcatSummaryBusy?.(false); window.cupcatSummary?.()');
  }
  return saved ? { stats: out } : { stats: out, error: '读到的数没交给服务（见 app.log）' };
}

// 等页面稳下来：不在加载了、或者最多 8 秒
async function settle(wc) { for (let i = 0; i <= 32; i++) { if (!wc.isLoading() && i > 1) return; await sleep(250); } }
const KEYS = { enter: 'Enter', return: 'Enter', escape: 'Escape', tab: 'Tab', backspace: 'Backspace', space: 'Space', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };

// —— Agent 的指令 ——
async function handle(b) {
  const op = String(b.op || ''), p = String(b.platform || '');
  // 查问题用：窗口里叠着哪些视图（从底到顶）、各在哪、开着什么地址
  if (op === 'views') return describe();
  if (op === 'tabs') return { tabs: ACCOUNT_HOMES.map(([key, name]) => { const wc = views.get(key)?.webContents; return { platform: key, name, open: !!wc, url: wc?.getURL() || '', title: wc?.getTitle() || '', loading: wc?.isLoading() || false, shown: active() && shown === key }; }) };
  if (op === 'collect') return collect(b.all === true);
  if (op === 'show' && p === 'summary') { call('accounts', `window.cupcatAccountsTab?.(${JSON.stringify(p)})`); return { ok: true, visible: active() }; }
  const v = view(p);
  if (!v) return { error: `没有这个平台：${p}。能用的：${ACCOUNT_HOMES.map(a => a[0]).join(' ')}` };
  const wc = v.webContents;
  const out = await (async () => {
    switch (op) {
      case 'open': return { url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading() };
      case 'show': call('accounts', `window.cupcatAccountsTab?.(${JSON.stringify(p)})`); return { ok: true, visible: active() };
      case 'go': { if (!/^https?:\/\//.test(String(b.url || ''))) return { error: '地址不对' }; wc.loadURL(b.url).catch(() => {}); await settle(wc); return { url: wc.getURL(), title: wc.getTitle() }; }
      case 'back': wc.navigationHistory.goBack(); await settle(wc); return { url: wc.getURL() };
      case 'reload': wc.reload(); await settle(wc); return { url: wc.getURL() };
      case 'read': return run(wc, script('read'), { max: Number.isInteger(b.max) ? b.max : 300, textMax: Number.isInteger(b.textMax) ? b.textMax : 4000 }, APP_WORLD);
      case 'click': {
        const r = await run(wc, script('point'), { ref: Number.isInteger(b.ref) ? b.ref : -1 }, APP_WORLD);
        if (!r || typeof r.x !== 'number') return r || { error: '找不到这个编号' };
        // 直接把按下、抬起交给这个网页（不管它露没露在前面），网页看到的是真人点的
        const at = { x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 };
        markSynthetic(wc);
        wc.sendInputEvent({ type: 'mouseMove', ...at }); wc.sendInputEvent({ type: 'mouseDown', ...at }); wc.sendInputEvent({ type: 'mouseUp', ...at });
        await sleep(400); await settle(wc);
        return { ok: true, clicked: r.name || '', url: wc.getURL() };
      }
      case 'type': return run(wc, script('type'), { ref: Number.isInteger(b.ref) ? b.ref : -1, text: String(b.text ?? ''), clear: b.clear !== false }, APP_WORLD);
      case 'key': {
        const code = KEYS[String(b.key || '').toLowerCase()];
        if (!code) return { error: '不认得这个键（能用 Enter Escape Tab Backspace Up Down Left Right Space）' };
        markSynthetic(wc);
        wc.sendInputEvent({ type: 'keyDown', keyCode: code });
        if (['Enter', 'Space'].includes(code)) wc.sendInputEvent({ type: 'char', keyCode: code === 'Enter' ? '\r' : ' ' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: code });
        await sleep(300);
        return { ok: true };
      }
      case 'scroll': return run(wc, 'const el = ref >= 0 ? (globalThis.__cupcatRefs || [])[ref] : null; (el || window).scrollBy(0, dy); return { ok: true, y: Math.round(window.scrollY) };', { ref: Number.isInteger(b.ref) ? b.ref : -1, dy: Number.isFinite(b.dy) ? b.dy : 600 }, APP_WORLD);
      case 'eval': {
        // world: "app" 在应用自己的隔离环境里跑（网页改写不到）
        try { return { result: await run(wc, String(b.js || ''), {}, b.world === 'app' ? APP_WORLD : null) }; } catch (e) { return { error: e.message }; }
      }
      case 'shot': {
        const img = await wc.capturePage();
        if (img.isEmpty()) return { error: '截不到' };
        // 截图只给 Agent 当场看一眼：放系统临时目录，每截一张顺手删掉十分钟前的
        const dir = path.join(tmpdir(), 'cupcat-shots'); mkdirSync(dir, { recursive: true });
        for (const f of readdirSync(dir)) { const q = path.join(dir, f); try { if (Date.now() - statSync(q).mtimeMs > 600e3) unlinkSync(q); } catch { /* 删不掉下次再删 */ } }
        const file = path.join(dir, `${p}-${Math.floor(Date.now() / 1000)}.png`);
        writeFileSync(file, img.toPNG());
        return { file };
      }
      case 'upload': {
        const files = (Array.isArray(b.files) ? b.files : []).map(String);
        if (!files.length || !files.every(f => path.isAbsolute(f) && existsSync(f))) return { error: '文件不存在' };
        uploads = files; uploadsAt = Date.now();
        return { ok: true, next: '再 click 网页上的上传按钮，网页弹选文件时直接交这些文件' };
      }
      default: return { error: `不认得的指令：${op}` };
    }
  })();
  if (dialogs.length && out && typeof out === 'object') { out.dialogs = dialogs; dialogs = []; }
  return out;
}

export function setup() {
  extra.accounts = { handlers: ['accounts'], on: { accounts: message } };
  startControl(handle);
}
