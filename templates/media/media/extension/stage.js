// 直播间页面上看得到的“平台那边的情况”，比如是不是被封、被中断，要实时反映在直播台上。
// 每个平台的读取脚本每秒报到时带上它：kind / notice：页面上（聊天栏、礼物、链接、页脚以外）有没有出现像“因违规被中断”“直播已结束”这样的字；
// alert 是违规、封禁、警告这一类，off 是已下播、未开播这一类。在不在播由服务和直播台拿它加上在线人数（页面上的人数元素）判断。
// 不看画面：网页元素本身就能说明在不在播，用不着读视频画面。
// 各平台被封、被中断时页面具体写什么没法事先验证（不能真去被封一次），所以按字面认，宁可多报，由主播看一眼判断。三秒看一次。
self.cupcatStage = self.cupcatStage || (() => {
  const ALERT = /违规|封禁|封号|禁播|禁止直播|被关闭|被中断|中断直播|切断|整改|警告|处罚|限流|banned|suspended|violat|restricted|terminated|community guidelines strike/i;
  const OFF = /直播已结束|直播结束|已下播|暂未开播|未开播|主播不在|主播暂时离开|stream (has )?ended|live (has )?ended|is offline|not live right now|is not live/i;
  const SKIP = /chat|comment|danmu|danmaku|barrage|bullet|message|msg|gift|item-list|webcast-chatroom|footer|nav|menu|sidebar|recommend|related/i;
  const quiet = el => { for (let n = el; n && n !== document.body; n = n.parentElement) { if (/^(A|INPUT|TEXTAREA|FOOTER|NAV|SCRIPT|STYLE|NOSCRIPT)$/.test(n.tagName)) return true; if (SKIP.test(`${n.tagName} ${n.id} ${n.getAttribute('class') || ''} ${n.getAttribute('data-e2e') || ''}`)) return true; } return false; };
  function scan() {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let off = '';
    for (let node = walk.nextNode(), seen = 0; node && seen < 6000; node = walk.nextNode(), seen++) {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text.length < 2 || text.length > 90) continue;
      const alert = ALERT.test(text);
      if (!alert && !OFF.test(text)) continue;
      const el = node.parentElement;
      if (!el || quiet(el) || !(el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? el.getClientRects().length)) continue;
      if (alert) return { kind: 'alert', notice: text };
      off ||= text;
    }
    return off ? { kind: 'off', notice: off } : { kind: '', notice: '' };
  }
  let cached = { kind: '', notice: '' }, scannedAt = 0;
  return () => { if (Date.now() - scannedAt > 3000) { scannedAt = Date.now(); try { cached = scan(); } catch { cached = { kind: '', notice: '' }; } } return { ...cached }; };
})();

// 直播间网页的画面停掉（场景特效照常动，停的只是直播间页面里的视频）：
// 直播时显卡同时在给直播台应用和 Chrome 里开着的各平台直播间解码、画直播画面，OBS 会有不少帧渲染跟不上（编码几乎不卡）。这些页面只用来读评论，画面没人看。
// 所以直播间页面上在放的视频一律暂停（停在最后一帧，不再解码），评论照读（评论走平台自己的连接，不靠播放器）。
// 在不在播只看网页元素（stage 的字、在线人数），画面一律停着、不再隔一阵放几秒看它走没走。
// 不停的情况：抖音在听主播声音时（声音是从这个视频里取的，content.js 的 cupcatKeepVideo）；主播自己点了播放（点完 5 秒内视频放起来了），那个视频就由他，不再管。
// 只管直播间页面（看普通视频、刷首页不管）；YouTube 的聊天框是嵌在直播页里的子网页，管的是外面那一页的画面。
self.cupcatQuiet = self.cupcatQuiet || (() => {
  const ROOM = /^(live\.douyin\.com\/\d|live\.bilibili\.com\/(blanc\/)?\d|www\.xiaohongshu\.com\/livestream\/|www\.tiktok\.com\/@[^/]+\/live|channels\.weixin\.qq\.com\/platform\/live|(www|studio)\.youtube\.com\/live_chat)/;
  const none = { state: () => null };
  if (!ROOM.test(location.host + location.pathname)) return none;
  const ours = new WeakSet(), owned = new WeakSet();
  let touched = 0;
  const doc = () => { try { return /youtube\.com$/.test(location.host) ? window.top.document : document; } catch { return document; } };
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { touched = Date.now(); }, true);
  try { if (window.top !== window) for (const t of ['pointerdown', 'keydown']) window.top.addEventListener(t, () => { touched = Date.now(); }, true); } catch { }
  const videos = () => { const d = doc(), list = [...d.querySelectorAll('video')], app = d.querySelector('wujie-app'); if (app?.shadowRoot) list.push(...app.shadowRoot.querySelectorAll('video')); return list; };   // 视频号的直播页在影子 DOM 里
  const hold = v => { try { v.pause(); } catch { } };
  function tick() {
    const now = Date.now(), keep = !!self.cupcatKeepVideo?.();
    for (const v of videos()) {
      if (owned.has(v)) continue;
      if (keep) { if (ours.has(v)) { ours.delete(v); if (v.paused) v.play().catch(() => { }); } continue; }
      if (v.ended) continue;
      if (!ours.has(v)) { if (!v.paused && v.readyState >= 3 && v.clientWidth >= 80) { ours.add(v); hold(v); } continue; }
      if (!v.paused) { if (now - touched < 5000) { owned.add(v); ours.delete(v); } else hold(v); }   // 平台自己又放起来了就再停；主播自己点的放就由他
    }
  }
  setInterval(tick, 1000);
  return none;
})();

// 房间管理（禁言、踢人）：服务转来主播在直播台上点的「禁言」「踢出」（每一条都是主播自己点、自己确认的），
// 这里在直播间页面上替主播点平台自己的按钮：在聊天栏里找到这个人最近的一条发言，点他的名字（YouTube 点那一条的“⋮”菜单）打开平台自己的小卡片或菜单，
// 在里面找写着“禁言”（踢出：“踢出”“移出直播间”“拉黑”“隐藏用户”之类）的按钮点下去，再有一步“确定”就点确定。按的都是平台给主播（房管）的按钮，不绕过平台、不另发请求。
// 找不到这个人（他的发言已经滚出聊天栏了）、点开以后没有这个按钮（不是主播或房管的号、或者这个平台网页上没有这个功能）就照实报回去。
// 各平台被点开以后长什么样还没在真直播里核对过，按字面找按钮。
self.cupcatAct = self.cupcatAct || (() => {
  const WANT = { mute: /禁言|禁止发言|timeout|超时|^mute$|静音/i, kick: /踢出|踢人|移出直播间|移出|拉黑|加入黑名单|hide user|隐藏用户|block|kick/i };
  const OK = /^(确定|确认|好的|是|ok|confirm|禁言|踢出|移出|拉黑)$/i;
  const text = n => (n?.innerText || n?.textContent || '').replace(/\s+/g, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const shown = n => !!(n.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? n.getClientRects().length);
  const clickable = () => [...document.querySelectorAll('button, [role="button"], [role="menuitem"], a, li, span, div')].filter(n => shown(n) && text(n).length <= 12 && (n.matches('button, [role="button"], [role="menuitem"], a') || getComputedStyle(n).cursor === 'pointer'));
  async function waitFor(find, ms) { for (const end = Date.now() + ms; Date.now() < end; await sleep(120)) { const hit = find(); if (hit) return hit; } return null; }
  const press = n => { n.scrollIntoView?.({ block: 'center' }); for (const type of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) n.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); };
  // chat：聊天栏的选择器；opener(item, nameNode)：平台要特别的打开办法时给（YouTube 是那一条的菜单按钮）
  return async (order, { chat, opener } = {}) => {
    const box = document.querySelector(chat); if (!box) return { ok: false, reason: '页面上没有聊天栏' };
    const want = WANT[order.act]; if (!want) return { ok: false, reason: '不支持的操作' };
    // 聊天栏里写着这个名字的那个节点（“名字”或“名字：”），取最后一个（最近的发言）
    const names = [...box.querySelectorAll('*')].filter(n => n.children.length <= 1 && [order.author, `${order.author}：`, `${order.author}:`].includes(text(n)));
    const name = names.at(-1);
    if (!name) return { ok: false, reason: '聊天栏里找不到这个人的发言（太早的已经滚出去了）' };
    const before = new Set(clickable());
    opener ? await opener(name) : press(name);
    // 只认点开以后才出来的：本来就在页面上的同名按钮（播放器的「静音」之类）不是这个人的菜单
    const button = await waitFor(() => clickable().find(n => want.test(text(n)) && !before.has(n)), 2500);
    if (!button) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { ok: false, reason: `点开以后没有「${order.act === 'mute' ? '禁言' : '踢出'}」按钮（要用主播或房管的号开着直播间；这个平台网页上也可能没有）` }; }
    press(button);
    const confirm = await waitFor(() => clickable().find(n => n !== button && OK.test(text(n)) && !before.has(n)), 1500);
    if (confirm) press(confirm);
    return { ok: true };
  };
})();
