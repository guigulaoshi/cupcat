// 直播记录：一场直播一条，存在自媒体数据库里（live-store.mjs），直播记录页、日历、提取口播都从库里读；直播视频不存。
// - 什么时候算一场：服务看到“在直播”（liveNow：OBS 在推、某个平台在推、或直播间页面显示在播）就开一场；连着 3 分钟都不在播才算结束（断流重连不拆成两场）。
// - 记什么：开始、结束时间；各平台在线人数，每分钟一个点；这场里的评论、礼物、我说的话。边播边写库，每 30 秒记一次这场记到哪了（服务重启后接着记同一场）。
export const LIVE = { step: 60000, grace: 180e3, saveEvery: 30e3 };
const liveId = start => new Date(start).toISOString().replace(/[:.]/g, '-');
// 没记平台的是早期只读抖音时记的（和直播台信息流一样，当成抖音）
const pickAudience = x => ({ at: x.at, author: x.author || '', text: x.text || '', platform: x.platform || 'douyin', uid: x.uid || '' });
const pickHost = x => ({ at: x.at, text: x.text || '' });
const pickGift = x => ({ at: x.at, author: x.author || '', gift: x.gift || '', count: x.count || 1, value: x.value || 0, platform: x.platform || 'douyin' });
const key = x => `${x.at}|${x.author || ''}|${x.text || x.gift || ''}`;

// 在线人数积分（人·分钟）：各平台在线人数加在一起、沿时间累起来——相邻两个点取平均乘上隔了几分钟；
// 隔得太久（断流，超过 5 个记录间隔）的那一段不算。最高在线人数之外再看这个积分，才知道整场一共有多少人看了多久。
export function watchMinutes(viewers = []) {
  const total = s => Object.values(s.counts || {}).reduce((a, b) => a + (b || 0), 0);
  let sum = 0;
  for (let i = 1; i < viewers.length; i++) {
    const gap = viewers[i].at - viewers[i - 1].at;
    if (gap > 0 && gap <= LIVE.step * 5) sum += (total(viewers[i - 1]) + total(viewers[i])) / 2 * gap / 60e3;
  }
  return Math.round(sum);
}
// words：我说的话有多少字（不算空格和标点）；watch：在线人数积分
export function summary(rec) {
  const peak = {}, end = rec.end || rec.lastAt || rec.start;
  for (const s of rec.viewers || []) for (const [p, n] of Object.entries(s.counts || {})) peak[p] = Math.max(peak[p] || 0, n || 0);
  const peakAll = Math.max(0, ...(rec.viewers || []).map(s => Object.values(s.counts || {}).reduce((a, b) => a + (b || 0), 0)));
  const people = new Set((rec.comments || []).map(c => `${c.platform}|${c.uid || c.author}`)).size;
  // 按平台：最高在线、评论条数、礼物个数、发过评论的人数（数据页的直播卡一个平台一个小图）
  const platforms = {}, of = p => (platforms[p] ||= { peak: 0, comments: 0, gifts: 0, people: new Set() });
  for (const [p, n] of Object.entries(peak)) if (n) of(p).peak = n;
  for (const c of rec.comments || []) if (c.platform) { of(c.platform).comments++; of(c.platform).people.add(c.uid || c.author); }
  for (const g of rec.gifts || []) if (g.platform) of(g.platform).gifts += g.count || 1;
  for (const x of Object.values(platforms)) x.people = x.people.size;
  return { platforms, id: rec.id, start: rec.start, end: rec.end || null, live: !rec.end, minutes: Math.round((end - rec.start) / 60e3), peak, peakAll, watch: watchMinutes(rec.viewers), comments: (rec.comments || []).length, people, gifts: (rec.gifts || []).reduce((n, g) => n + (g.count || 1), 0), said: (rec.host || []).length, words: (rec.host || []).reduce((n, h) => n + String(h.text || '').replace(/[\s\p{P}]/gu, '').length, 0), history: !!rec.history };
}

// 同一句错一分钟只报一次，免得心跳刷屏
const complained = new Map();
export function complain(text, now = Date.now()) { if (now - (complained.get(text) || 0) < 60e3) return; complained.set(text, now); console.error(text); }
export function createLives({ store, onFinish = null }) {
  let cur = null, offSince = 0, savedAt = 0;
  const seen = { comments: new Set(), host: new Set(), gifts: new Set() };
  const empty = () => ({ viewers: [], comments: [], host: [], gifts: [] });
  const load = m => ({ ...empty(), ...(store.read(m.id) || {}), ...m });
  const done = new Map();

  // 把会话里这场时间段内的评论、转写、礼物收进来（会话里只留最近的一批，所以直播时一路收，不等结束）
  function absorb(state, now) {
    if (!cur) return;
    const inRange = x => Number.isFinite(x?.at) && x.at >= cur.start - 60e3 && x.at <= now + 5e3;
    for (const [list, field, pick] of [[state.audience, 'comments', pickAudience], [state.host, 'host', pickHost], [state.gifts, 'gifts', pickGift]]) {
      for (const x of list || []) {
        if (!inRange(x)) continue;
        // 一条出错只跳过这一条，不连累后面的（会话里只留最近一批，这一轮没收进来的过一会儿就没了）
        try { const v = pick(x), k = key(v); if (!seen[field].has(k)) { seen[field].add(k); cur[field].push(v); store.add(cur, field, [v]); } }
        catch (e) { complain(`直播记录收${field}出错：${e.message}`); }
      }
    }
  }
  async function begin(now) {
    for (const s of Object.values(seen)) s.clear();
    for (const s of Object.values(offSeen)) s.clear();
    // 服务中途重启过：上一场还没结束、最后一次记录在 3 分钟内，就接着记那一场（不拆成两场）；更早的没结束的就按最后记录的时间算结束
    for (const m of store.lives()) {
      if (m.end) continue;
      if (now - m.lastAt < LIVE.grace) { cur = load(m); for (const f of Object.keys(seen)) for (const x of cur[f]) seen[f].add(key(x)); return; }
      store.add({ ...m, end: m.lastAt }, 'live');
    }
    cur = { id: liveId(now), start: now, end: null, lastAt: now, ...empty() };
    store.add(cur, 'live');
    await store.flush(true);
  }
  async function finish() {
    if (!cur) return;
    cur.end = cur.lastAt;
    offFrom = Math.max(offFrom ?? 0, cur.end);
    for (const f of Object.keys(seen)) for (const k of seen[f]) offSeen[f].add(k);
    store.add(cur, 'live');
    await store.flush(true);
    cur = null;
    void onFinish?.();
  }
  // 不在播时收到的评论、我说的话、礼物也进库（不挂在哪一场下面）；上一场结束以前的不算（那些已经记在那一场里）
  let offFrom = null;
  const offSeen = { comments: new Set(), host: new Set(), gifts: new Set() };
  async function offAir(state, now) {
    // 服务在直播中重启且之后没再开播：把超过宽限期仍未结束的旧场次收尾并触发 onFinish
    let closedAny = false;
    for (const m of store.lives()) {
      if (!m.end && Number.isFinite(now) && now - m.lastAt >= LIVE.grace) {
        store.add({ ...m, end: m.lastAt }, 'live');
        closedAny = true;
      }
    }
    if (offFrom == null) offFrom = Math.max(0, ...store.lives().map(m => m.end || m.lastAt));
    const none = { id: null };
    for (const [list, field, pick] of [[state?.audience, 'comments', pickAudience], [state?.host, 'host', pickHost], [state?.gifts, 'gifts', pickGift]]) {
      for (const x of list || []) if (Number.isFinite(x?.at) && x.at > offFrom) { const v = pick(x), k = key(v); if (!offSeen[field].has(k)) { offSeen[field].add(k); store.add(none, field, [v]); } }
    }
    await store.flush(closedAny);
    if (closedAny) void onFinish?.();
  }

  return {
    // 心跳里每两秒叫一次：live 现在在不在播，counts 各平台在线人数，state 当前会话
    async tick(now, { live, counts, state }) {
      if (live) {
        offSince = 0;
        if (!cur) await begin(now);
        cur.lastAt = now;
        const last = cur.viewers.at(-1);
        if (!last || now - last.at >= LIVE.step) { const point = { at: now, counts: { ...counts } }; cur.viewers.push(point); store.add(cur, 'viewers', [point]); }
        absorb(state, now);
        if (now - savedAt >= LIVE.saveEvery) { savedAt = now; store.add(cur, 'live'); }
        await store.flush();
      } else if (cur) {
        offSince ||= now; absorb(state, now); await store.flush();
        if (now - offSince >= LIVE.grace) await finish();
      } else await offAir(state, now);
    },
    current: () => cur,
    // 结束了的场次不会再变：汇总算一次记在内存里，之后列表不再把每场的全部评论、人数从库里读一遍
    async list() {
      const all = store.lives().filter(m => m.id !== cur?.id).map(m => {
        if (!m.end) return summary(load(m));
        const k = `${m.id}|${m.end}|${m.lastAt}`;
        if (done.has(k)) return done.get(k);
        // 这会儿没读出来（库被锁着）的不记：下次再读
        const got = store.read(m.id), sum = summary({ ...empty(), ...(got || {}), ...m });
        if (got) done.set(k, sum);
        return sum;
      });
      if (cur) all.push({ ...summary(cur), live: !offSince });
      return all.sort((a, b) => b.start - a.start);
    },
    async get(id) {
      if (cur?.id === id) return { ...cur, summary: summary(cur) };
      const m = store.lives().find(x => x.id === id);
      if (!m) return null;
      const rec = load(m);
      return { ...rec, summary: summary(rec) };
    },
    finish,
  };
}
