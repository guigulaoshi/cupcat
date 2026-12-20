// 小红书网页直播间（www.xiaohongshu.com/livestream/…）：右侧的聊天列表里发言和礼物混在一起，页签上有“在线人数”。
// 这个页面不给用户编号，只有昵称；也看不到礼物的价钱，礼物的金额记成 0（只知道谁送了什么、几个）。
(() => {
  if (self.__cupcatXiaohongshu) return;
  self.__cupcatXiaohongshu = true;
  const seen = self.cupcatSeen(), text = self.cupcatText;
  self.cupcatReader({
    platform: 'xiaohongshu', chat: '.live-chat .chat-area',
    isRoom: () => !!document.querySelector('.live-chat .chat-area'),
    roomId: () => (location.pathname.match(/^\/livestream\/(\w+)/) || [])[1] || '',
    roomTitle: () => document.title.replace(/的小红书直播间$/, '').trim(),
    online: () => self.cupcatNumber(text(document.querySelector('.xhs-multi-tab-count-number'))),
    collect() {
      const out = [];
      // 列表是“只画看得见的那几条”的，节点会被反复利用；每条消息自己的编号在 custom-key 上。
      for (const node of document.querySelectorAll('.chat-area .virtual-list-item[custom-key]')) {
        const id = node.getAttribute('custom-key'), item = node.querySelector('.msg-item');
        if (!id || !item || seen.has(id)) continue;
        seen.add(id);
        const author = text(item.querySelector('.nickname'));
        if (!author) continue;
        if (item.classList.contains('msg-item-gift')) {
          const gift = item.querySelector('.xhs-gift-icon')?.getAttribute('alt') || text(item.querySelector('.gift-action-text')), count = Number((text(item.querySelector('.gift-count')).match(/\d+/) || [1])[0]) || 1;
          if (gift) out.push({ externalId: `xhs-${id}`, kind: 'gift', author, gift, count, value: 0 });
        } else {
          const said = text(item.querySelector('.content'));
          if (said) out.push({ externalId: `xhs-${id}`, kind: 'chat', author, text: said });
        }
      }
      return out;
    },
  });
})();
