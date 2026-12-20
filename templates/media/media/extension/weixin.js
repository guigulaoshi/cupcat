// 视频号：在应用里登录视频号助手网页版，按网页结构读它的直播页
// （channels.weixin.qq.com/platform/live/liveBuild，主播自己登录；直播中这一页右边有「评论」栏、左边「在线观众」、中间「核心数据」里有在线人数）。
// 只读页面上已经显示出来的东西，不发请求、不改页面。主播自己的直播间只有一个，直播间编号用“own”。
// 页面的类名还没摸清（应用里的网页看不到结构）：先按字认——找写着“评论”的标题，它所在的那一栏里一行一条，“名字：内容”。
// 同时把评论栏的结构（标签、类名、每种各几个，和前几条的样子）随报到一起送给服务（stats，服务存到本机 reader/weixin.json），照着再改成按类名读。
(() => {
  if (self.__cupcatWeixin) return;
  self.__cupcatWeixin = true;
  const text = self.cupcatText, seen = self.cupcatSeen();
  const leaves = root => [...root.querySelectorAll('*')].filter(e => !e.children.length && text(e));
  // 视频号助手是“微前端”（wujie）：直播页的内容画在 <wujie-app> 的影子 DOM（shadowRoot）里，document 上直接找不到（实测）。有就到里面找。
  const root = () => { const app = document.querySelector('wujie-app'); return app?.shadowRoot || document; };
  // 评论栏（实测类名）：右边那一块是 .lc-message，标签“评论”是 .lc-message__tab-inner。
  // 页面里别处（设置菜单里）也有藏起来的“评论”字样，所以按类名找、只认看得见的。
  const shown = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  function panel() {
    const r = root(), tab = [...r.querySelectorAll('.lc-message__tab-inner')].find(shown);
    let box = tab?.closest('.lc-message') || null;
    if (!box && tab) { box = tab; for (let i = 0; box && i < 8; i++, box = box.parentElement) if (box.getBoundingClientRect().height > 160) break; }
    if (!box) box = [...r.querySelectorAll('[class*="lc-message"]')].filter(shown).sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0] || null;
    return box;
  }
  // 一行一条：类名里带 item 的行；没有就取评论栏里子元素最多的那一层（标签那一排除外）。
  function rows(box) {
    const items = [...box.querySelectorAll('[class*="message__item"], [class*="msg-item"], [class*="comment-item"], [class*="__item"]')].filter(e => !e.querySelector('[class*="__item"]') && !e.closest('[class*="__tab"]'));
    if (items.length) return items;
    let best = null, n = 0;
    for (const e of box.querySelectorAll('*')) if (e.children.length > n && text(e) && !e.closest('[class*="__tab"]')) { best = e; n = e.children.length; }
    return best ? [...best.children] : [];
  }
  // 评论列表要停在最底下：
  // 列表是“只画看得见的那几条”（vue-recycle-scroller），一旦没在最底下，新评论根本不进页面，谁也读不到。
  // 所以每次读之前看一眼：没在最底下、最近 8 秒也没人在这一栏里滚（主播自己往上翻着看的时候不抢），就滚回最底下。只动这一栏的滚动位置，不点、不发东西。
  let touchedAt = 0;
  function stick(box) {
    const list = box.querySelector('.vue-recycle-scroller') || box.querySelector('[class*="scroller"]');
    if (!list) return;
    if (!list.__cupcatWatch) { list.__cupcatWatch = true; for (const t of ['wheel', 'touchmove', 'mousedown', 'keydown']) list.addEventListener(t, () => { touchedAt = Date.now(); }, { passive: true }); }
    if (Date.now() - touchedAt < 8000) return;
    if (list.scrollHeight - list.scrollTop - list.clientHeight > 30) list.scrollTop = list.scrollHeight;
  }
  const sig = e => (e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')).slice(0, 40);
  function probe() {
    const box = panel(), methods = {}, keys = [];
    if (!box) {
      const r = root(), all = [...r.querySelectorAll('*')];
      const deeper = all.filter(e => e.shadowRoot || e.tagName === 'IFRAME').map(e => `deep:${sig(e)}`.slice(0, 60));
      const hits = all.filter(e => /评论|在线人数|核心数据/.test(e.textContent || '') && !e.querySelector('*:not(br)')).slice(0, 25)
        .map(e => { const b = e.getBoundingClientRect(); return `${sig(e)}=${text(e).slice(0, 10)}@${Math.round(b.width)}x${Math.round(b.height)}`.slice(0, 60); });
      return { methods: { 'no-panel': 1, [`shadow:${r !== document}`]: 1, [`n:${all.length}`]: 1, [`win:${innerWidth}x${innerHeight}`]: 1, [`at:${location.pathname}`.slice(0, 60)]: 1 },
        giftKeys: [...deeper, ...hits, ...[...document.querySelectorAll('iframe, wujie-app')].map(f => `${f.tagName.toLowerCase()}:${(f.getAttribute('src') || '').split('?')[0]}`.slice(0, 60))].slice(0, 40) };
    }
    methods[`panel:${sig(box)}`.slice(0, 60)] = 1;
    for (const e of box.querySelectorAll('*')) { const k = `${sig(e.parentElement)}>${sig(e)}`.slice(0, 60); methods[k] = (methods[k] || 0) + 1; }
    for (const r of rows(box).slice(-4)) {
      keys.push(`row:${sig(r)}`.slice(0, 60));
      for (const l of leaves(r).slice(0, 6)) keys.push(`${sig(l)}=${text(l).slice(0, 12)}`.slice(0, 60));
    }
    const list = box.querySelector('.vue-recycle-scroller'); if (list) keys.push(`gap:${Math.round(list.scrollHeight - list.scrollTop - list.clientHeight)}`);   // 列表离最底下还有多远（0 才看得到新评论）
    const label = leaves(root()).find(e => text(e) === '在线人数');
    if (label) keys.push(`online:${sig(label.parentElement)}`.slice(0, 60));
    return { methods: Object.fromEntries(Object.entries(methods).slice(0, 60)), giftKeys: keys.slice(0, 40) };
  }
  self.cupcatReader({
    platform: 'weixin', chat: null,
    // 直播面板可能在页面里套的子网页里（manifest 里 all_frames），哪一层找得到“评论”那一栏就由哪一层读；直播页最外层找不到也报到一次，把有哪些子网页带回去
    isRoom: () => !!panel() || self === top,   // 最外层不管在哪一页都报到（没在播就是「未开播」），报告里带着它在哪个地址：跳到登录页之类一看就知道
    roomId: () => 'own',
    roomTitle: () => text(root().querySelector('[class*="title"]')) || '视频号直播',
    online() {   // 核心数据里“在线人数”下面（或旁边）的那个数
      const label = leaves(root()).find(e => text(e) === '在线人数');
      const box = label?.parentElement; if (!box) return null;
      const n = leaves(box).map(text).find(t => /^[\d.,]+万?$/.test(t));
      return n ? self.cupcatNumber(n) : null;
    },
    // 一条评论（实测）：.live-message-item 里 .message-username-desc 是“名字:”，.message-content 是内容（表情是 img.we-emoji，取它的 alt）；
    // 没有名字的那几行是“某某赞了直播”之类的提示，不收。列表是 vue-recycle-scroller，格子会换着装不同的评论，所以按“名字＋内容”认重，不按格子。
    // 同一个人发一模一样的话会被当成一条（少收一条，比重复收好）。
    collect() {
      const box = panel(), out = [];
      if (!box) return out;
      stick(box);
      const words = node => [...(node?.childNodes || [])].map(n => n.nodeType === 3 ? n.textContent : n.tagName === 'IMG' ? (n.getAttribute('alt') || '') : n.textContent).join('').replace(/\s+/g, ' ').trim();
      for (const item of box.querySelectorAll('.live-message-item')) {
        const author = text(item.querySelector('.message-username-desc')).replace(/[:：]\s*$/, '').trim(), said = words(item.querySelector('.message-content'));
        if (!author || !said) continue;
        const key = `${author}\u0001${said}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let h = 0; for (const c of key) h = (h * 31 + c.codePointAt(0)) | 0;
        out.push({ externalId: `wx-${(h >>> 0).toString(36)}-${said.length}`, kind: 'chat', author, text: said });
      }
      return out;
    },
  });
  // 结构随报到送过去（reader.js 报到时带 self.cupcatStats()；服务的 readerNotes 存到 reader/weixin.json）
  // 开没开播：在播就一直算在播，只有视频号那边直播断了才算停。
  // 视频号自己的判断（页面元素，不看画面）：直播页上有评论栏就是在播，
  // 评论栏没了（那边下播，页面变回“创建直播”）就是没播。只在最外层这一页判断（子网页里不报到）。
  if (self === top) self.cupcatStage = () => panel() ? { kind: '', notice: '' } : { kind: 'off', notice: '视频号没在直播' };
  // 没在播的时候，每半分钟回到直播页看一眼：那边一开播，这边下一次就接上，不用主播点「开播了」。在播时不动。
  // 没在播时视频号助手会把直播页跳回首页（/platform/，实测），所以是“回到直播页”而不是“刷新”；在登录页（没登录）时不动，等主播登录。
  if (self === top) {
    let idle = 0;
    setInterval(() => {
      idle = panel() ? 0 : idle + 1;
      if (idle < 30 || !location.pathname.startsWith('/platform')) return;
      if (document.querySelector('wujie-app')?.shadowRoot?.activeElement?.matches?.('input, textarea')) return;   // 主播正在这一页上打字，不打断
      idle = 0; location.href = 'https://channels.weixin.qq.com/platform/live/liveBuild';
    }, 1000);
  }
  let probedAt = 0;   // 服务半分钟才记一次，这边也半分钟才量一次
  self.cupcatStats = () => { if (Date.now() - probedAt < 30000) return undefined; probedAt = Date.now(); return probe(); };
})();
