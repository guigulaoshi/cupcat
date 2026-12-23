// 直播间的本地记录：收弹幕和礼物、记主播说的话（转写）、给直播台汇总信息流。
// 不自动生成话题：话题只有主播自己写的、从信息流挑上屏的观众发言和礼物。这里不联网、不调模型，全部可单测。
import { randomUUID } from 'node:crypto';

// 截断时不把一个 emoji 切成两半
const cut = (s, max) => s.slice(0, max).replace(/[\ud800-\udbff]$/, '');
export const clean = (value, max = 2000) => typeof value === 'string' ? cut(value.trim(), max) : '';
const KINDS = new Set(['chat', 'gift', 'like', 'enter', 'follow', 'other']);

export const freshState = () => ({
  version: 2, session: randomUUID(), startedAt: Date.now(),
  room: null,            // { id, title }
  seq: { a: 0, h: 0 },   // 短编号（信息流上屏、禁言靠它认是哪一条）
  audience: [],          // { ref, externalId, uid, author, text, at, used }；used 是以前的自动接话用的，不再看
  host: [],              // { ref, text, at, source }
  events: [],            // 进场、点赞、礼物：只记时间和种类，用来算热度
  knownEvents: [],
  gifts: [],             // { id, author, gift, count, value, at }：给主播大字鸣谢用
  turns: [],             // 主播说的话：{ id, role: 'host', text, at, ... }（旧存档里还有 role: 'cupcat' 的，不再用）
  cupcat: { running: false, status: 'paused', mood: '', turn: 0, lastTurnAt: 0, audienceCursor: 0, hostCursor: 0, memory: '' },
  totals: { messages: 0, people: 0 },
  updatedAt: Date.now()
});

export function setRoom(state, room, now = Date.now()) {
  const id = clean(String(room?.id ?? ''), 80), title = clean(room?.title, 120);
  if (!id) return false;
  if (state.room?.id === id) { if (title) state.room.title = title; return false; }
  // 换了直播间就是另一群人，另开一场对话。
  const next = freshState(), running = state.cupcat?.running;
  Object.assign(state, next, { room: { id, title }, startedAt: now, updatedAt: now });
  state.cupcat.running = !!running; state.cupcat.status = running ? 'listening' : 'paused';
  return true;
}

export const PLATFORMS = ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok'];
// platform：这批留言来自哪个平台。几个平台同时播时并进同一场，每条留言、每份礼物都记着出处。
export function ingestAudience(state, rows, now = Date.now(), { platform = 'douyin' } = {}) {
  if (!Array.isArray(rows) || rows.length > 500) throw new Error('每次最多接收 500 条弹幕');
  let added = 0;
  const known = new Set(state.audience.slice(-600).map(x => x.externalId).filter(Boolean));
  const knownEvents = state.knownEvents;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const kind = KINDS.has(row.kind) ? row.kind : 'chat', externalId = clean(String(row.externalId ?? ''), 80);
    const at = Number.isFinite(row.at) && Math.abs(row.at - now) < 600000 ? row.at : now;
    if (kind !== 'chat') {
      if (externalId) { if (knownEvents.includes(externalId)) continue; knownEvents.push(externalId); }
      state.events.push({ kind, at: now });
      if (kind === 'gift') noteGift(state, row, now, platform);
      continue;
    }
    const text = clean(row.text, 300);
    if (!text) continue;
    // 有的直播间给网页端的用户 ID 是打码的（所有人都是 111111），这时按昵称分人。
    const author = clean(row.author, 60), rawUid = clean(String(row.uid ?? ''), 60), own = rawUid && !/^(.)\1*$/.test(rawUid) ? rawUid : `name:${author}`, uid = platform === 'douyin' ? own : `${platform}:${own}`;
    if (externalId ? known.has(externalId) : state.audience.some(x => x.uid === uid && x.text === text && now - x.at < 120000)) continue;
    if (externalId) known.add(externalId);
    state.audience.push({ ref: `a${++state.seq.a}`, externalId, uid, author, text, at, ...(platform === 'douyin' ? {} : { platform }) });
    added++;
  }
  if (state.audience.length > 1500) {
    const drop = state.audience.length - 1500;
    state.audience.splice(0, drop);
    state.cupcat.audienceCursor = Math.max(0, state.cupcat.audienceCursor - drop);
  }
  if (knownEvents.length > 600) knownEvents.splice(0, knownEvents.length - 600);
  state.events = state.events.filter(x => now - x.at < 300000);
  state.totals.messages += added;
  state.updatedAt = now;
  return added;
}

export function ingestHost(state, text, source = 'tab', now = Date.now()) {
  const value = clean(text, 600);
  if (!value) return null;
  const item = { ref: `h${++state.seq.h}`, text: value, at: now, source: clean(source, 20) || 'tab' };
  state.host.push(item);
  if (state.host.length > 400) { const drop = state.host.length - 400; state.host.splice(0, drop); state.cupcat.hostCursor = Math.max(0, state.cupcat.hostCursor - drop); }
  // 主播连着说的几段并成一个气泡，对话才像两个人轮流说话。
  const last = state.turns.at(-1);
  if (last?.role === 'host' && now - last.at < 20000 && last.text.length < 400) { last.text += value; last.at = now; last.refs.push(item.ref); }
  else state.turns.push({ id: randomUUID(), role: 'host', text: value, at: now, source: item.source, refs: [item.ref] });
  trimTurns(state);
  state.updatedAt = now;
  return item;
}
// 连击礼物会连着来好几条（数量一路涨），同一个人同一种礼物 15 秒内并成一条，数量取最大的。
// value：一个礼物值多少，单位是一毛钱（抖音的 1 抖币正好是一毛；别的平台由读页面的那一头折算好再送来）。
function noteGift(state, row, now, platform = 'douyin') {
  const author = clean(row.author, 60), gift = clean(row.gift, 30);
  if (!author || !gift) return;
  const count = Math.max(1, Math.min(99999, Math.round(Number(row.count)) || 1)), gifts = state.gifts ||= [];
  const recent = gifts.findLast(g => g.author === author && g.gift === gift && (g.platform || 'douyin') === platform && now - g.at < 15000);
  if (recent) { recent.count = Math.max(recent.count, count); recent.at = now; }
  else gifts.push({ id: randomUUID(), author, gift, count, value: Math.max(0, Number(row.value) || 0), gender: row.gender === 'm' || row.gender === 'f' ? row.gender : '', at: now, ...(platform === 'douyin' ? {} : { platform }) });
  if (gifts.length > 300) gifts.splice(0, gifts.length - 300);
}
// 礼物分十档，按这一份礼物一共值多少抖币（单价 × 个数），界线按对数走（每档大约是上一档的三倍，贴着抖音常见的 99、299、999 这类定价）。
// 面板上剪纸人的动作和特效跟着档走：1 点头 · 2 挥手 · 3 双手挥 · 4 鼓掌 · 5 作揖 · 6 鞠躬 · 7 跳起来欢呼 · 8 跳舞 · 9 转圈 · 10 翻跟头
export const GIFT_STEPS = [3, 10, 30, 99, 299, 999, 2999, 9999, 29999];
export const giftTier = total => 1 + GIFT_STEPS.filter(step => total >= step).length;
const trimTurns = state => { if (state.turns.length > 200) state.turns.splice(0, state.turns.length - 200); };

// 每分钟多少条弹幕，取最近 30 秒折算。
export function heat(state, now = Date.now()) {
  const recent = state.audience.filter(x => now - x.at < 30000);
  return { perMinute: recent.length * 2, people: new Set(recent.map(x => x.uid)).size };
}

// 直播台的汇总信息流：几个平台的发言和礼物按时间混在一起，外加“送过礼的人”——每人送了多少、说过什么。
// 同一个平台里按昵称认人（网页端的用户 ID 常常是打码的）；跨平台认不出是不是同一个人，分开算。只给本机的直播台，不给平板。
// 各平台的热度曲线：最近十分钟，每十秒一个点，每个点是“这一刻之前一分钟里的发言加礼物数”（所以单位就是 条/分钟，线是平滑往前滑的）。
export const HEAT = { step: 10000, points: 61, window: 60000 };
export function heatSeries(state, now = Date.now()) {
  const series = Object.fromEntries(PLATFORMS.map(p => [p, Array(HEAT.points).fill(0)])), first = now - HEAT.step * (HEAT.points - 1);
  for (const x of [...state.audience, ...(state.gifts || [])]) {
    const line = series[x.platform || 'douyin']; if (!line) continue;
    // 这一条落在哪些点的“前一分钟”里：从它出现的那一刻起，往后一分钟内的点都算上它
    const from = Math.max(0, Math.ceil((x.at - first) / HEAT.step)), to = Math.min(HEAT.points - 1, Math.floor((x.at + HEAT.window - first) / HEAT.step));
    for (let i = from; i <= to; i++) if (x.at + HEAT.window > first + i * HEAT.step) line[i]++;
  }
  return { now, step: HEAT.step, series };
}

// 「送礼的人」只算最近一场，不是历来所有送过礼的人：
// 会话里的发言和礼物按时间排，中间断了一个小时以上没有任何动静，就算上一场结束、下一场开始；最近一场从最后那次断开以后算起。
export const SHOW_GAP = 60 * 60 * 1000;
export function showStart(times) {
  const sorted = times.filter(Number.isFinite).sort((a, b) => a - b);
  let start = sorted[0] ?? 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] > SHOW_GAP) start = sorted[i];
  return start;
}

// 弹幕是不经主播挑、自动上画面的，所以先筛一遍：带联系方式、网址、引流的话或别的平台名字的不飞（平台审核会认画面上的这些）。
// 没飞的照样在直播台的信息流里。
const NOT_FLYABLE = [/\d{6,}/, /https?:|www\.|\.(com|cn|net|cc|top|vip)\b/i, /微信|威信|薇信|v信|vx|wx|weixin|wechat|qq|扣扣|加群|进群|二维码|私我|私信我|加我|主页有|看我主页/i,
  /抖音|快手|小红书|b站|哔哩|视频号|淘宝|拼多多|京东|闲鱼|youtube|油管|tiktok|推特|twitter|telegram|电报|ins\b|instagram/i];
export const flyable = text => { const t = String(text || '').replace(/\s+/g, ''); return !!t && !NOT_FLYABLE.some(re => re.test(t)); };

export function feed(state, now = Date.now()) {
  const where = x => x.platform || 'douyin', who = x => `${where(x)}|${x.author}`;
  const since = showStart([...state.audience, ...(state.gifts || [])].map(x => x.at));
  const chats = state.audience.map(x => ({ id: x.ref, kind: 'chat', platform: where(x), author: x.author, text: x.text, at: x.at }));
  const gifts = (state.gifts || []).map(g => ({ id: g.id, kind: 'gift', platform: where(g), author: g.author, gift: g.gift, count: g.count, yuan: Math.round((g.value || 0) * g.count * 10) / 100, at: g.at }));
  const givers = new Map();
  for (const g of gifts) { if (g.at < since) continue; const k = who(g), one = givers.get(k) || { platform: g.platform, author: g.author, yuan: 0, gifts: [], lastAt: 0, said: [] }; one.yuan = Math.round((one.yuan + g.yuan) * 100) / 100; one.gifts.push({ gift: g.gift, count: g.count, yuan: g.yuan, at: g.at }); one.lastAt = Math.max(one.lastAt, g.at); givers.set(k, one); }
  for (const c of chats) if (c.at >= since) givers.get(who(c))?.said.push({ text: c.text, at: c.at });
  for (const c of chats) if (c.at >= since && givers.has(who(c))) c.giver = true;
  const counts = {};
  for (const x of state.audience) { const p = where(x), c = counts[p] ||= { messages: 0, people: new Set() }; c.messages++; c.people.add(x.uid); }
  return { now, heat: heatSeries(state, now), records: [...chats, ...gifts].sort((a, b) => a.at - b.at).slice(-600),
    givers: [...givers.values()].map(g => ({ ...g, said: g.said.slice(-30) })).sort((a, b) => b.yuan - a.yuan || b.lastAt - a.lastAt),
    counts: Object.fromEntries(Object.entries(counts).map(([p, c]) => [p, { messages: c.messages, people: c.people.size }])) };
}

// 面板看到的内容：主播说的话、在不在听、热度。不含观众 ID。
export function view(state, now = Date.now()) {
  const h = heat(state, now), bins = Array(24).fill(0);
  for (const x of state.audience) { const i = 23 - Math.floor((now - x.at) / 5000); if (i >= 0 && i < 24) bins[i]++; }
  return { session: state.session, room: state.room, startedAt: state.startedAt, turns: state.turns.filter(t => t.role === 'host').slice(-80),   // 以前的自动接话说的话（role 不是 host）还留在存档里，不再给页面
    cupcat: { running: state.cupcat.running, status: state.cupcat.status },
    heat: { ...h, bins }, totals: { messages: state.totals.messages, people: new Set(state.audience.map(x => x.uid)).size },
    // 刚收到的礼物（8 秒内），新的在前，最多三条。面板第一次看到时让剪纸人出来致谢一次；这里多留几秒只是为了让刚连上的面板也赶得上。
    thanks: (state.gifts || []).filter(g => now - g.at < 8000).reverse().sort((a, b) => b.at - a.at).slice(0, 3).map(g => ({ id: g.id, author: g.author, gift: g.gift, count: g.count, gender: g.gender || '', tier: giftTier((g.value || 0) * g.count) })) };
}
