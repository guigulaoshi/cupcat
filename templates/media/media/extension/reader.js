// 抖音以外的平台共用的报到部分：每个平台自己的脚本只管“从页面上读出新发言、新礼物、在线人数”，这里负责每秒向本机服务报到一次。
// 这些平台都只读页面上已经显示出来的东西：不向平台发任何请求，不改页面，不取声音。每条都带着平台的名字，和抖音并进同一场直播。
// backfill（可选）：
// 页面上的列表会被平台自己丢掉一些（刷得快时只画一部分、游客身份看不全），平台自己有“最近几条”的接口的，每隔几秒往回取一次，和列表共用同一个“见过的编号”，重复的丢掉。
self.cupcatReader = function ({ platform, isRoom, roomId, roomTitle, online, collect, chat, opener, backfill, backfillEvery = 3000 }) {
  let queue = [], offlineUntil = 0, beating = false, done = [];   // done：做完的房间管理指令，下次报到时带回去
  const send = (path, body) => new Promise(resolve => {
    try { chrome.runtime.sendMessage({ path, body }, answer => resolve(chrome.runtime.lastError ? { offline: true } : answer || {})); }
    catch { resolve({ gone: true }); }   // 插件被重新加载，旧页面里的脚本作废
  });
  async function beat() {
    const id = roomId();
    if (!id || !isRoom()) return;   // 不是直播间页面
    queue.push(...collect()); if (queue.length > 1000) queue = queue.slice(-1000);
    const now = Date.now();
    if (beating || now < offlineUntil) return;
    beating = true;
    const messages = queue.splice(0, 400), count = online();
    const report = done.splice(0);
    // app：在直播台应用的直播间窗口里跑（见 server.mjs 的 appRooms）
    const answer = await send('source', { platform, room: { id, title: roomTitle() }, reader: 'dom', visible: !document.hidden, ...(self.webkit?.messageHandlers?.cupcat ? { app: true } : {}), ...(count != null ? { online: count } : {}), stage: self.cupcatStage?.(), ...(self.cupcatStats ? { stats: self.cupcatStats() } : {}), messages, ...(report.length ? { done: report } : {}) });
    for (const order of answer.orders || []) void self.cupcatAct?.(order, { chat, opener }).then(r => done.push({ id: order.id, ...r }), e => done.push({ id: order.id, ok: false, reason: String(e?.message || e) }));   // 主播在直播台上点的禁言、踢出
    if (answer.gone) { clearInterval(timer); clearInterval(puller); return; }
    if (answer.offline || answer.error) { queue = messages.concat(queue).slice(-1000); done.unshift(...report); offlineUntil = now + 3000; }
    beating = false;
  }
  const timer = setInterval(beat, 1000);
  let puller = 0;
  if (backfill) {
    let pulling = false;
    puller = setInterval(async () => {
      const id = roomId();
      if (pulling || !id || !isRoom()) return;
      pulling = true;
      try { const rows = await backfill(id); if (rows?.length) { queue.push(...rows); if (queue.length > 1000) queue = queue.slice(-1000); } }
      catch { /* 接口一时不通：下一轮再取，列表照读 */ }
      pulling = false;
    }, backfillEvery);
  }
};
// 小工具：记住见过的编号（最多四千个）、取一个节点里的字、把“1.2万”这样的数变成数字。
self.cupcatSeen = function () { const seen = new Set(), order = []; return { has: id => seen.has(id), add(id) { seen.add(id); order.push(id); if (order.length > 4000) seen.delete(order.shift()); } }; };
self.cupcatText = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
self.cupcatNumber = text => { const m = /([\d.]+)\s*(万?)/.exec(String(text || '').replace(/,/g, '')); return m ? Math.round(parseFloat(m[1]) * (m[2] ? 10000 : 1)) : null; };
