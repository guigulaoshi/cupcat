// YouTube 直播间：读弹幕框（www.youtube.com/live_chat?v=…，看直播页面右边那一栏就是它，弹出的聊天窗口、YouTube 工作室里的也是它）。
// 在真的直播间核对过：每条发言是 yt-live-chat-text-message-renderer，自己的 id 是这条消息的编号，作者在 #author-name，内容在 #message（表情是图片，取它的 alt）。
// 付费留言（Super Chat）、付费贴纸、送会员按礼物记，金额按大约的汇率折成人民币（服务那边的单位是 0.1 元）；认不出的币种记 0。
// 在线人数：嵌在看直播的页面里时，从外面那一页读“多少人正在观看”；单独弹出的聊天窗口读不到就不报。
(() => {
  if (self.__cupcatYoutube) return;
  self.__cupcatYoutube = true;
  const seen = self.cupcatSeen(), text = self.cupcatText;
  const RATE = [[/^CN¥|^CNY|^RMB/, 1], [/^HK\$/, .92], [/^NT\$/, .23], [/^CA\$/, 5.2], [/^A\$/, 4.7], [/^NZ\$/, 4.3], [/^SGD|^S\$/, 5.4], [/^MX\$/, .4], [/^US\$|^\$/, 7.2], [/^€/, 7.8], [/^£/, 9.1], [/^JP¥|^￥|^¥/, .048], [/^₩/, .0052], [/^₹/, .086]];
  const yuan = amount => { const s = String(amount || '').replace(/\s/g, ''), rate = RATE.find(([re]) => re.test(s))?.[1], n = Number((s.match(/[\d.,]+/) || [''])[0].replace(/,/g, '')); return rate && n ? Math.round(n * rate * 10) : 0; };
  // 发言里的表情是图片：拼回成文字（取它的 alt，比如 :red_heart: 或 ❤）
  const said = node => [...(node?.childNodes || [])].map(c => c.nodeType === 3 ? c.textContent : c.tagName === 'IMG' ? c.alt || '' : c.textContent).join('').replace(/\s+/g, ' ').trim();
  // 聊天框默认是“Top chat / 热门聊天”，YouTube 会藏掉一部分消息，弹幕就抓不全（实测如此）。
  // 每隔几秒看一眼，不是“Live chat / 实时聊天（所有消息）”就切过去：菜单里第二项就是它（中英文界面都是这个顺序）。只改这个页面的显示，不发言、不改设置。
  async function allMessages() {
    const menu = document.querySelector('#live-chat-view-selector-sub-menu');
    if (!menu || menu.dataset.cupcatAll === '1') return;
    const pick = () => { const links = [...menu.querySelectorAll('tp-yt-paper-listbox a, a.yt-simple-endpoint')]; return links.find(a => /All messages|所有消息|所有訊息/.test(a.textContent)) || links[1]; };
    let all = pick();
    const chosen = a => { const item = a?.querySelector('tp-yt-paper-item'); return !!item && (item.classList.contains('iron-selected') || item.getAttribute('aria-selected') === 'true'); };
    if (all && chosen(all)) { menu.dataset.cupcatAll = '1'; return; }
    menu.querySelector('#trigger, tp-yt-paper-menu-button, #label')?.click();   // 先打开菜单再点（在真直播间里这样点得成）
    await new Promise(r => setTimeout(r, 500));
    all = pick();
    if (all) { all.click(); menu.dataset.cupcatAll = '1'; }
  }
  setInterval(() => { void allMessages(); }, 4000);
  self.cupcatReader({
    platform: 'youtube', chat: '#items',
    // YouTube 点名字不出菜单：把鼠标放到那一条上，点它右边的“⋮”，菜单里有“将用户超时 / Put user in timeout”“在此频道上隐藏用户 / Hide user on this channel”
    async opener(name) { const item = name.closest('yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer'); item?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); await new Promise(r => setTimeout(r, 200)); (item?.querySelector('#menu button, #menu-button button, yt-icon-button#menu-button') || name).click(); },
    isRoom: () => !!document.querySelector('yt-live-chat-app #items'),
    // 看直播页面里嵌着的聊天框，地址是 /live_chat?continuation=…、不带 v（实测），编号从外面那一页的地址取
    roomId() { const own = new URLSearchParams(location.search).get('v'); if (own) return own; try { return new URLSearchParams(window.top.location.search).get('v') || (window.top.location.pathname.match(/^\/(?:live|video)\/([\w-]{6,})/) || [])[1] || ''; } catch { return ''; } },
    roomTitle() { try { return (window.top.document.title || '').replace(/\s*-\s*YouTube.*$/, '').trim(); } catch { return ''; } },
    online() {
      try { const node = window.top.document.querySelector('#view-count, ytd-watch-info-text #info span'); const m = /([\d,.]+)\s*(万)?/.exec(node?.getAttribute('aria-label') || text(node)); return m ? self.cupcatNumber(m[0]) : null; } catch { return null; }
    },
    collect() {
      const out = [];
      for (const node of document.querySelectorAll('#items > yt-live-chat-text-message-renderer, #items > yt-live-chat-paid-message-renderer, #items > yt-live-chat-paid-sticker-renderer, #items > yt-live-chat-membership-item-renderer, #items > ytd-sponsorships-live-chat-gift-purchase-announcement-renderer')) {
        const id = node.id; if (!id || seen.has(id)) continue;
        seen.add(id);
        const author = text(node.querySelector('#author-name')), tag = node.tagName.toLowerCase();
        if (!author) continue;
        if (tag === 'yt-live-chat-text-message-renderer') { const words = said(node.querySelector('#message')); if (words) out.push({ externalId: `yt-${id}`, kind: 'chat', author, text: words }); continue; }
        const amount = text(node.querySelector('#purchase-amount, #purchase-amount-chip'));
        const gift = tag.includes('paid-message') ? 'Super Chat' : tag.includes('sticker') ? 'Super Sticker' : '会员';
        out.push({ externalId: `yt-${id}`, kind: 'gift', author, gift, count: 1, value: yuan(amount) });
        const words = said(node.querySelector('#message'));
        if (words) out.push({ externalId: `yt-${id}-say`, kind: 'chat', author, text: words });   // 付费留言带的话也算一句发言
      }
      return out;
    },
  });
})();
