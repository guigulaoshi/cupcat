// TikTok 直播间（www.tiktok.com/@某人/live）：读右边聊天栏的发言和顶上的在线人数。
// 在真的直播间核对过：每条发言是 [data-e2e="chat-message"]，作者在 [data-e2e="message-owner-name"]，紧跟在它后面的那一块是内容；
// 进场提示是 [data-e2e="enter-message"]（不算发言）；在线人数在 [data-e2e="person-count"]。消息节点上没有编号，所以按节点本身认“见没见过”。
// 礼物：网页上的礼物是飘过去的横幅，不进聊天栏，这次没核对到稳定的读法，先不读。
(() => {
  if (self.__cupcatTiktok) return;
  self.__cupcatTiktok = true;
  const seen = new WeakSet(), text = self.cupcatText;
  let seq = 0;
  // 主播没在播时，这一页写着“No LIVE”，左边一列是平台推荐的别人的直播（带人数）——这时不算直播间，人数也不读（不然没开播也会报出别人的几百人）。
  // 观众在聊天栏里打出这几个词不算
  const over = () => /No LIVE|LIVE has ended|直播已结束/i.test((document.body?.innerText || '').replace(document.querySelector('[data-e2e="live-chat-container"]')?.innerText || '\0', ''));   // innerText：只看页面上显示出来的字（textContent 会把页面里 script 的内容也算进去）
  self.cupcatReader({
    platform: 'tiktok', chat: '[data-e2e="live-chat-container"]',
    isRoom: () => !!document.querySelector('[data-e2e="live-chat-container"]') && !over(),
    roomId: () => (location.pathname.match(/^\/@([\w.-]+)\/live/) || [])[1] || '',
    roomTitle: () => document.title.replace(/\s*-\s*TikTok LIVE.*$/, '').replace(/\s*is LIVE\s*$/, '').trim(),
    // 人数只读这个直播间顶上那一条里的：左边一列推荐的别人的直播每个都有一个 person-count（都在 live-side-nav-channel 里）。
    online: () => { const n = [...document.querySelectorAll('[data-e2e="live-people-count"], [data-e2e="person-count"]')].find(x => !x.closest('[data-e2e="live-side-nav-channel"], [data-e2e="live-side-nav-item"], a[href]')); return n ? self.cupcatNumber(text(n)) : null; },
    collect() {
      const out = [];
      for (const node of document.querySelectorAll('[data-e2e="live-chat-container"] [data-e2e="chat-message"]')) {
        if (seen.has(node)) continue;
        seen.add(node);
        const owner = node.querySelector('[data-e2e="message-owner-name"]'), author = text(owner);
        const body = owner?.nextElementSibling, words = body ? [...body.childNodes].map(c => c.nodeType === 3 ? c.textContent : c.tagName === 'IMG' ? c.alt || '' : c.textContent).join('').replace(/\s+/g, ' ').trim() : '';
        if (author && words) out.push({ externalId: `tt-${Date.now()}-${++seq}`, kind: 'chat', author, text: words });
      }
      return out;
    },
  });
})();
