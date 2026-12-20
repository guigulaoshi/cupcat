// 在直播页面里只读：直播间的弹幕列表本来就把带编号的原始消息放在页面上，这里每半秒看一眼有没有新的。
// 不发任何请求，不改页面，只把新消息交给同一页面里的插件脚本。
(() => {
  if (window.__cupcatReader) return;
  window.__cupcatReader = true;
  const seen = new Set(), order = [];
  const KIND = { WebcastChatMessage: 'chat', WebcastEmojiChatMessage: 'chat', WebcastGiftMessage: 'gift', WebcastLikeMessage: 'like', WebcastMemberMessage: 'enter', WebcastSocialMessage: 'follow', WebcastFansclubMessage: 'other' };

  function originalList() {
    const el = document.querySelector('.webcast-chatroom___list .webcast-chatroom___item');
    if (!el) return null;
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber'));
    let fiber = key && el[key];
    for (let i = 0; i < 24 && fiber; i++, fiber = fiber.return) {
      const list = fiber.memoizedProps && fiber.memoizedProps.originalList;
      if (Array.isArray(list)) return list;
    }
    return null;
  }
  const remember = id => { seen.add(id); order.push(id); if (order.length > 4000) seen.delete(order.shift()); };
  // 抖音礼物不能漏抓，抓不到也要留下线索：
  // 1. 方法名带 Gift 的都当礼物（抖音改了名字也接得住）；礼物名字段找不到就从“送给主播 1个小心心”这类描述里解析，再不行记成“礼物”，不再悄悄丢掉。
  // 2. 记下读到的每种消息各几条、没名字的礼物长什么样（只记字段名，不记内容），跟着报到送给服务，存在本机，下次开播一看就知道礼物来没来。
  const stats = { methods: {}, giftNoName: 0, giftKeys: [], giftData: 0, giftDom: 0 };   // giftData：原始消息里读到的礼物；giftDom：只在聊天栏文字里认出来的礼物
  function giftOf(p) {
    const g = p.gift || p.gift_struct || p.giftStruct || {};
    let name = String(g.name || p.gift_name || p.giftName || ''), count = Number(p.total_count || p.repeat_count || p.combo_count || p.group_count) || 0;
    const said = String(p.common?.describe || p.describe || '');
    const m = said.match(/送(?:给主播|出了?)\s*(\d+)?\s*个?\s*([^\s×xX*]{1,20})\s*(?:[×xX*]\s*(\d+))?/);
    if (!name && m) name = m[2];
    if (!count && m) count = Number(m[1] || m[3]) || 0;
    if (!name) { stats.giftNoName++; stats.giftKeys = [...new Set([...Object.keys(p), ...Object.keys(g).map(k => `gift.${k}`)])].slice(0, 40); }
    return { name: name || '礼物', count: count || 1, value: Number(g.diamond_count || p.diamond_count) || 0 };
  }

  function fromData(list) {
    const out = [];
    for (const m of list) {
      const id = m && m.msg_id != null ? String(m.msg_id) : '';
      if (!id || seen.has(id)) continue;
      remember(id);
      const method = String(m.method || ''); stats.methods[method] = (stats.methods[method] || 0) + 1;
      const kind = KIND[method] || (/gift/i.test(method) ? 'gift' : 'other'), p = m.payload || {}, user = p.user || {};
      const item = { externalId: id, kind };
      if (kind === 'chat') {
        item.text = typeof p.content === 'string' && p.content ? p.content : (m.method === 'WebcastEmojiChatMessage' ? '[表情]' : '');
        if (!item.text) continue;
        item.author = String(user.nickname || ''); item.uid = String(user.id_str || user.id || '');
        if (/^(.)\1*$/.test(item.uid)) item.uid = '';   // 打码的 ID（所有人都是 111111）不能用来分人
        const at = Number(p.event_time) * 1000; if (at) item.at = at;
      } else if (kind === 'gift') {
        // 礼物要让主播能点名感谢：带上谁送的、送的什么、几个。
        item.author = String(user.nickname || ''); item.uid = String(user.id_str || user.id || '');
        if (/^(.)\1*$/.test(item.uid)) item.uid = '';
        const gift = giftOf(p); item.gift = gift.name; item.count = gift.count; item.value = gift.value;
        stats.giftData++; dataGifts.push({ key: giftKey(item.author, item.gift, item.count), at: Date.now() });
        item.gender = user.gender === 1 ? 'm' : user.gender === 2 ? 'f' : '';   // 鸣谢时叫大哥还是大姐；抖音没给就不叫
      }
      out.push(item);
    }
    return out;
  }

  // 礼物的备用读法：在直播台应用的抖音窗口里，原始消息里可能一条礼物都没有（Chrome 里同样的读法读得到 WebcastGiftMessage），原因还没查清，
  // 所以聊天栏里显示成“名字：送出了 小心心 × 1”的那一行也认成礼物。原始消息里已经读到的同一份（同一个人、同一个礼物、同样个数，半分钟内）就对掉，不重复报。
  const GIFT_LINE = /^(.{1,30}?)[：:]\s*送出了\s*(.{1,20}?)\s*[×xX*]\s*(\d{1,6})\s*$/;
  const giftKey = (author, gift, count) => `${author}\n${gift}\n${count}`;
  const dataGifts = [], giftDone = new WeakSet(); let giftSeq = 0;
  const lineOf = el => { let text = ''; const walk = n => { if (n.nodeType === 3) text += n.textContent; else if (n.nodeType === 1) { if (n.tagName === 'IMG') text += n.getAttribute('alt') || ''; else n.childNodes.forEach(walk); } }; walk(el); return text.replace(/\s+/g, ' ').trim(); };
  function giftsFromDom() {
    const out = [], now = Date.now();
    while (dataGifts.length && now - dataGifts[0].at > 30000) dataGifts.shift();
    for (const el of document.querySelectorAll('.webcast-chatroom___list .webcast-chatroom___item')) {
      if (giftDone.has(el)) continue;
      const m = GIFT_LINE.exec(lineOf(el)); if (!m) continue;
      giftDone.add(el);
      const author = m[1].trim(), gift = m[2].trim(), count = Number(m[3]) || 1, i = dataGifts.findIndex(g => g.key === giftKey(author, gift, count));
      if (i >= 0) { dataGifts.splice(i, 1); continue; }   // 原始消息里已经有这一份
      stats.giftDom++;
      out.push({ externalId: `dom-gift-${now}-${++giftSeq}`, kind: 'gift', author, uid: '', gift, count, value: 0, gender: '' });
    }
    return out;
  }

  // 备用：页面结构变了、拿不到原始消息时，退回去读屏幕上显示的文字（没有编号，只能按昵称加内容去重）。
  let domSeq = 0; const domDone = new WeakSet();
  function fromDom() {
    const out = [];
    for (const el of document.querySelectorAll('.webcast-chatroom___list .webcast-chatroom___item')) {
      if (domDone.has(el)) continue; domDone.add(el);
      let text = '';
      const walk = n => { if (n.nodeType === 3) text += n.textContent; else if (n.nodeType === 1) { if (n.tagName === 'IMG') text += n.getAttribute('alt') || ''; else n.childNodes.forEach(walk); } };
      walk(el); text = text.replace(/\s+/g, ' ').trim();
      if (GIFT_LINE.test(text)) continue;   // 礼物那一行归 giftsFromDom
      const m = text.match(/^(.{1,30}?)[：:]\s*(.+)$/);
      if (m) out.push({ externalId: '', kind: 'chat', author: m[1], uid: '', text: m[2], dom: ++domSeq });
    }
    return out;
  }

  // 读一次。弹幕列表只留最近十八九条（在真的抖音直播间里量的），两次读之间进来的超过这个数，多的就滚出去读不到了——
  // Chrome 把后台标签页降速到大约一分钟跑一次定时器时就会这样漏掉大量弹幕。
  // 所以列表一变（来了新弹幕，页面重画那一块）就马上读一次（MutationObserver 不受定时器降速影响）；每半秒一次的定时读留着兜底，顺便每秒报到。
  function read() {
    let reader = 'none', items = [];
    try { const list = originalList(); if (list) { reader = 'data'; items = fromData(list); } } catch { /* 换备用 */ }
    if (reader === 'none' && document.querySelector('.webcast-chatroom___list')) { try { items = fromDom(); reader = 'dom'; } catch { /* 这一拍先不读 */ } }
    try { items = items.concat(giftsFromDom()); } catch { /* 这一拍先不认 */ }   // 原始消息先读（先记下它的礼物），再看聊天栏里有没有它没给的礼物
    return { reader, items };
  }
  let watched = null, latest = 'none';
  const watcher = new MutationObserver(() => { const { reader, items } = read(); latest = reader; if (items.length) window.postMessage({ __cupcat: 'messages', reader, items }, location.origin); });
  setInterval(() => {
    const box = document.querySelector('.webcast-chatroom___list');
    if (box !== watched) { watcher.disconnect(); watched = box; if (box) watcher.observe(box, { childList: true, subtree: true }); }   // 直播间页面换了一块弹幕栏：跟着换
    const { reader, items } = read(); latest = reader;
    window.postMessage({ __cupcat: 'messages', reader: latest, items, stats }, location.origin);
  }, 500);
})();
