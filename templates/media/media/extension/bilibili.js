// B站直播间：弹幕列表、礼物气泡、“房间观众”的人数。
(() => {
  if (self.__cupcatBilibili) return;
  self.__cupcatBilibili = true;
  const seen = self.cupcatSeen(), text = self.cupcatText, giftCounts = new WeakMap();
  let giftSeq = 0;
  // 礼物单价：从页面下方的礼物栏里读“名字 → 多少电池”。1 电池 = 0.1 元，正好是服务那边的计价单位。礼物栏里没有的（比如盲盒开出来的）算 0。
  function prices() {
    const map = new Map();
    for (const node of document.querySelectorAll('.gift-panel .gift-item')) { const name = text(node.querySelector('.gift-label')), m = /(\d+)\s*电池/.exec(text(node.querySelector('.panel-price'))); if (name && m) map.set(name, Number(m[1])); }
    return map;
  }
  self.cupcatReader({
    platform: 'bilibili', chat: '#chat-items',
    isRoom: () => !!document.querySelector('#chat-items'),
    // 活动直播间把真正的页面套在 /blanc/房间号 的内嵌页里，两种地址都认。
    roomId: () => (location.pathname.match(/^\/(?:blanc\/)?(\d+)/) || [])[1] || '',
    roomTitle: () => document.title.replace(/\s*-\s*哔哩哔哩直播.*$/, '').trim(),
    // 在线人数：右侧“房间观众(1076)”那个页签上的数。读不到就不报。
    online() { for (const node of document.querySelectorAll('.tab-list .item')) { const m = /房间观众\(([^)]+)\)/.exec(text(node)); if (m) return self.cupcatNumber(m[1]); } return null; },
    collect() {
      const out = [];
      for (const node of document.querySelectorAll('#chat-items .danmaku-item')) {
        const d = node.dataset, id = d.id_str || `${d.uid}:${d.ts}:${d.ct}`;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (!d.danmaku) continue;
        const at = Number(d.timestamp) * 1000;
        out.push({ externalId: `bili-${id}`, kind: 'chat', uid: d.uid || '', author: d.uname || '', text: d.danmaku, ...(at ? { at } : {}) });
      }
      // 礼物气泡：同一个气泡连击时数字会涨，涨了再报一次（服务那边按“同一人同一种礼物 15 秒内”并成一份，取大的数）。
      let price = null;
      for (const node of document.querySelectorAll('.super-gift-item, #chat-items .gift-item')) {
        const author = text(node.querySelector('.user-name, .username')), gift = text(node.querySelector('.gift-name'));
        if (!author || !gift) continue;
        const digits = text(node.querySelector('.gift-pic-count, .gift-count, .gift-num, .gift-total-count')).match(/\d+/g), count = digits ? Number(digits.at(-1)) || 1 : 1;
        if ((giftCounts.get(node) || 0) >= count) continue;
        giftCounts.set(node, count);
        price ||= prices();
        out.push({ externalId: `bili-gift-${Date.now()}-${++giftSeq}`, kind: 'gift', author, gift, count, value: price.get(gift) || 0 });
      }
      return out;
    },
    // 往回取（列表上的弹幕会漏，往回多取几条、重复的丢掉）：每 3 秒取一次B站自己的“最近 10 条弹幕”
    // （进直播间时页面也是用它垫上前面的几条），编号 id_str 和列表上的 data-id_str 是同一个，和上面共用 seen，列表读到过的不会再报。
    // 列表没画出来的（刷得快时B站网页会丢一部分）就从这里补上。带着这个页面自己的登录状态去取，不登录时名字是打码的（和列表一样）。
    async backfill(room) {
      const res = await fetch(`https://api.live.bilibili.com/xlive/web-room/v1/dM/gethistory?roomid=${encodeURIComponent(room)}&room_type=0`, { credentials: 'include' });
      const rows = (await res.json())?.data?.room || [], out = [];
      for (const m of rows) {
        const id = m.id_str || (m.uid != null && m.check_info?.ts ? `${m.uid}:${m.check_info.ts}:${m.check_info.ct}` : '');
        if (!id || seen.has(id) || !m.text) continue;
        seen.add(id);
        const at = Date.parse(String(m.timeline || '').replace(' ', 'T') + '+08:00');
        out.push({ externalId: `bili-${id}`, kind: 'chat', uid: String(m.uid || ''), author: m.nickname || '', text: m.text, ...(Number.isFinite(at) ? { at } : {}) });
      }
      return out;
    },
  });
})();
