// 房间管理（禁言、踢出）的指令：主播在直播台信息流里点一个人的「禁言」「踢出」并确认，这里记一条，
// 那个平台的直播间页面下一次报到时领走，在页面上替主播点平台自己的按钮，再把成没成报回来（见 extension/stage.js 的 cupcatAct）。
// 页面十五秒没来领（没开着那个平台的直播间）、领走二十秒没回话，就算没成，写明原因。
const ACTS = { mute: '禁言', kick: '踢出' };
const NAMES = { douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书', weixin: '视频号', youtube: 'YouTube', tiktok: 'TikTok' };
const WAIT = 15000, ANSWER = 20000, KEEP = 100;

// clean：把页面报来的字截短、去掉怪字符（room.mjs 的 clean）；onChange：指令的状态变了
export function createOrders({ clean, onChange }) {
  let orders = [], seq = 0;
  const expire = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const o of orders) {
      if (o.state === 'waiting' && now - o.at > WAIT) { o.state = 'failed'; o.reason = `没开着${o.platformName}的直播间页面（要在 Chrome 里用主播的号开着）`; changed = true; }
      if (o.state === 'sent' && now - o.sentAt > ANSWER) { o.state = 'failed'; o.reason = '直播间页面没回话'; changed = true; }
    }
    if (changed) onChange();
  }, 2000);
  expire.unref?.();
  return {
    // said：信息流里那条发言（服务端自己查的，页面只传编号）。返回指令编号。
    add(said, act) {
      if (!ACTS[act]) throw new Error('不支持的操作');
      if (!said) throw new Error('这条发言已经不在了');
      const platform = said.platform || 'douyin';
      const uid = String(said.uid || '').replace(new RegExp(`^${platform}:`), '').replace(/^name:/, '');
      const order = { id: `o${++seq}`, act, platform, platformName: NAMES[platform] || platform, author: said.author, uid, state: 'waiting', reason: '', at: Date.now() };
      orders.push(order);
      if (orders.length > KEEP) orders.shift();
      onChange();
      return order.id;
    },
    // 直播间页面报到：先记下它带回来的结果（done），再把这个平台还没领的指令交给它
    take(platform, done, now = Date.now()) {
      let changed = false;
      for (const d of Array.isArray(done) ? done.slice(0, 20) : []) {
        const o = orders.find(x => x.id === d?.id && x.platform === platform && x.state === 'sent');
        if (o) { o.state = d.ok ? 'done' : 'failed'; o.reason = d.ok ? '' : clean(d.reason, 80) || '没成'; changed = true; }
      }
      const out = [];
      for (const o of orders) if (o.platform === platform && o.state === 'waiting') { o.state = 'sent'; o.sentAt = now; out.push({ id: o.id, act: o.act, author: o.author, uid: o.uid }); changed = true; }
      if (changed) onChange();
      return out;
    },
    view: () => orders.slice(-20).map(({ id, act, platform, author, state, reason, at }) => ({ id, act, platform, author, state, reason, at })),
    close: () => clearInterval(expire),
  };
}
