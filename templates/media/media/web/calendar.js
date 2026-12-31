// 日历：发视频、直播按日子摆在日历上。两种看法：
// - 月：像 Google 日历，一周一行、周一在前；每天里一条一条：直播（红点，几点开始、多长）、视频（竖封面、标题、每个平台一根横条表示热度）。
// - 年：十二个小月历，每天下面小圆点（蜂蜜色 = 发了视频，红 = 直播了）；点某个月、某一天，进到那个月。
// 时间用这台电脑的时区（同一个视频各平台发的时间不同，按最早那个平台算哪天）。看法和看到哪记在这个应用里。
// 它是发布管理「分视频」里的一种看法（第一种是列表，第二种是日历），不在顶栏单独占一格：
// window.CupcatCalendar.mount(盒子, { heat }) 在盒子里画上面一行工具和日历；数据 GET /api/calendar。heat(一个平台的数) 回热度，权重由发布记录页面给（只写一处）。
// 视频下面每个平台一根横条，长短是这个平台的热度；不写几点发的。
// 条的比例尺：各平台和自己比——满格是这个平台近一年热度中位数的 FULL 倍，所以粉丝少的平台不吃亏，一眼看得出这条在哪个平台超出平常。
(() => {
const appShell = window.webkit?.messageHandlers?.shell;
const NAMES = { douyin: '抖音', weixin: '视频号', xiaohongshu: '小红书', bilibili: 'B站', youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', x: 'X' };
const ORDER = ['douyin', 'weixin', 'xiaohongshu', 'bilibili', 'youtube', 'tiktok', 'instagram'];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const big = n => (n >= 1e4 ? `${(n / 1e4).toFixed(n >= 1e5 ? 0 : 1)}万` : String(n));
const mins = m => (m >= 60 ? `${Math.floor(m / 60)}小时${m % 60 ? `${m % 60}分` : ''}` : `${m}分钟`);
const WEEK = ['一', '二', '三', '四', '五', '六', '日'];
const FULL = 5, YEAR = 365 * 864e5;
let ui = null;   // 现在画在哪个盒子里：{ title, view, grid }
let heatOf = () => 0;
// 各平台平常的热度（近一年发出去的视频的中位数）
let usual = {};

// 看法和看到哪：记在这个应用里
const KEY = 'cupcat-calendar';
let state = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const now = new Date();
let view = ['month', 'year'].includes(state.view) ? state.view : 'month';
let year = Number.isInteger(state.year) ? state.year : now.getFullYear(), month = Number.isInteger(state.month) ? state.month : now.getMonth();
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ view, year, month })); } catch { /* 同上 */ } };

let byDay = new Map(), loaded = false;   // loaded：读到过一次（没读到之前日历位置转圈，不先画空日历）
const spin = () => { const d = el('div', 'cb-loading'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };   // 日子 → { videos: [], lives: [] }
let sent = 0, seen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
async function load() {
  const n = ++sent; let data;
  try { const r = await fetch('/api/calendar'); if (!r.ok) throw new Error(); data = await r.json(); } catch {
    // 读失败：画过的照旧留着；还没画过就在日历的位置说一声没连上（不先画一张空日历），点「重试」再读
    if (!loaded && ui) { const f = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = () => { ui.grid.replaceChildren(spin()); void load(); }; f.append(el('span', '', '没连上'), b); ui.grid.replaceChildren(f); }
    return;
  }
  if (n < seen) return;
  seen = n; loaded = true;
  byDay = new Map();
  const put = (at, kind, x) => { const k = dayKey(new Date(at)); if (!byDay.has(k)) byDay.set(k, { videos: [], lives: [] }); byDay.get(k)[kind].push(x); };
  for (const v of data.videos || []) put(v.at, 'videos', v);
  for (const l of data.lives || []) put(l.start, 'lives', l);
  for (const d of byDay.values()) { d.videos.sort((a, b) => a.at - b.at); d.lives.sort((a, b) => a.start - b.start); }
  usual = usualHeat(data.videos || []);
  draw();
}

// 各平台近一年发出去的视频的热度中位数（近一年没有就用全部的）
function usualHeat(videos, now = Date.now()) {
  const out = {};
  for (const p of ORDER) {
    const all = videos.flatMap(v => v.platforms.filter(x => x.p === p && !x.scheduled)), recent = all.filter(x => x.at > now - YEAR);
    const heats = (recent.length ? recent : all).map(heatOf).sort((a, b) => a - b);
    out[p] = heats.length ? heats[Math.floor(heats.length / 2)] : 0;
  }
  return out;
}
// 一条视频下面的横条：一个平台一根，长短 = 这个平台的热度 ÷（这个平台平常热度的 FULL 倍），最长满格
function heatBars(v) {
  const box = el('span', 'hbars');
  for (const p of ORDER) {
    const x = v.platforms.find(y => y.p === p);
    if (!x) continue;
    const bar = el('i'), share = usual[p] ? heatOf(x) / (usual[p] * FULL) : 0;
    bar.style.width = `${Math.max(3, Math.min(100, share * 100)).toFixed(1)}%`;
    bar.style.background = `var(--pc-${p})`;
    box.append(bar);
  }
  return box;
}
// 一条直播、一条视频
function liveChip(l) {
  const c = el('div', 'ev live'); c.append(el('i', 'ldot'), el('span', 'evt', `直播 ${clock(l.start)}`), el('small', '', mins(l.minutes)));
  c.title = `直播 ${clock(l.start)}–${l.end ? clock(l.end) : '现在'}，${mins(l.minutes)}\n${l.comments} 条评论${l.peakAll ? `，高峰在线 ${l.peakAll}` : ''}${l.gifts ? `，${l.gifts} 个礼物` : ''}`;
  return c;
}
function videoChip(v) {
  // 定时发布、还没发：虚线框，平台色点竖着排一列（还没有热度，也不写“定时”两个字）。
  // 剪辑页「发布」排好、还没去平台定时的（planned）：点线框，小图用剪辑清单那张，点一下去剪辑打开这条
  const c = el('div', v.planned ? 'ev video scheduled planned' : v.scheduled ? 'ev video scheduled' : 'ev video');
  const src = v.planned ? `/api/edit/thumb?id=${encodeURIComponent(v.item)}` : v.cover ? `/api/accounts/cover?u=${encodeURIComponent(v.cover)}` : '';
  if (src) { const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.src = svcUrl(src); img.onerror = () => img.remove(); c.append(img); }
  if (v.planned) c.onclick = () => appShell?.postMessage({ op: 'mode', mode: 'edit', item: v.item });
  const t = el('div', 'vtext'); t.append(el('span', 'evt', v.title));
  if (v.scheduled) {
    // 排好的还可能发 X（只发布、不读数，没有平台色，用中灰）
    const dots = el('span', 'pdots'); for (const p of [...ORDER, 'x']) if (v.platforms.some(x => x.p === p)) { const d = el('i'); d.style.background = `var(--pc-${p}, #8a8d99)`; dots.append(d); }
    t.append(dots);
  } else t.append(heatBars(v));
  c.append(t);
  c.dataset.firstRaw = '';
  c.title = `${v.title}\n${[...ORDER, 'x'].map(p => v.platforms.find(x => x.p === p)).filter(Boolean).map(x => `${NAMES[x.p]}　${v.planned ? `排好了　${clock(x.at)}` : x.scheduled ? '定时发布' : `热度 ${big(heatOf(x))}`}`).join('\n')}`;
  return c;
}

// 一个月的格子：周一在前，前后补上邻月的日子（灰）；size: big（月）/ mini（年）
function monthGrid(y, m, size) {
  const box = el('section', `mgrid ${size}`);
  if (size !== 'big') { const h = el('button', 'mname', `${m + 1}月`); h.type = 'button'; h.title = `看 ${y} 年 ${m + 1} 月`; h.onclick = () => { view = 'month'; year = y; month = m; keep(); draw(); }; box.append(h); }
  const head = el('div', 'wk'); for (const w of WEEK) head.append(el('span', '', w)); box.append(head);
  const days = el('div', 'days'), first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, count = new Date(y, m + 1, 0).getDate(), rows = Math.ceil((lead + count) / 7);
  if (size !== 'big') days.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;   // 月的行高在 CSS 里（至少 150，放得下竖封面）
  for (let i = 0; i < rows * 7; i++) {
    const d = new Date(y, m, i - lead + 1), k = dayKey(d), info = byDay.get(k), cell = el('div', 'day');
    if (d.getMonth() !== m) cell.classList.add('out');
    if (k === dayKey(new Date())) cell.classList.add('today');
    cell.append(el('b', 'dn', String(d.getDate())));
    if (info && d.getMonth() === m) {
      if (info.videos.some(v => !v.scheduled)) cell.classList.add('hv'); else if (info.videos.length) cell.classList.add('hs'); if (info.lives.length) cell.classList.add('hl');   // 活跃的日子整格上色，年历里一眼看得出哪些天发了视频、开了直播
      if (size === 'mini') {
        cell.title = [...info.lives.map(l => `直播 ${clock(l.start)}，${mins(l.minutes)}`), ...info.videos.map(v => v.title)].join('\n');
        cell.classList.add('has'); cell.onclick = () => { view = 'month'; year = y; month = m; keep(); draw(); };
      } else {
        const list = el('div', 'evs');
        for (const l of info.lives) list.append(liveChip(l));
        for (const v of info.videos) list.append(videoChip(v));
        cell.append(list);
      }
    }
    days.append(cell);
  }
  box.append(days);
  return box;
}

function draw() {
  if (!ui || !ui.grid.isConnected) return;
  for (const b of ui.view.children) b.setAttribute('aria-pressed', String(b.dataset.v === view));
  ui.title.textContent = view === 'month' ? `${year}年${month + 1}月` : `${year}年`;
  if (!loaded) return;   // 还没读到：日历位置留着转圈（或「没连上」），翻月只换标题
  const grid = ui.grid; grid.className = `calgrid ${view}`;
  if (view === 'month') { ui.title.textContent = `${year}年${month + 1}月`; grid.replaceChildren(monthGrid(year, month, 'big')); }
  else { ui.title.textContent = `${year}年`; grid.replaceChildren(...Array.from({ length: 12 }, (_, i) => monthGrid(year, i, 'mini'))); }
}
// 往前 / 往后：按现在的看法走一个月或一年
function step(dir) {
  if (view === 'year') year += dir;
  else { const t = new Date(year, month + dir, 1); year = t.getFullYear(); month = t.getMonth(); }
  keep(); draw();
}
// 在盒子里画：上面一行 ‹ 今天 › 哪个月 / 哪年、右边「月 / 年」，下面日历
function mount(box, { heat } = {}) {
  if (heat) heatOf = heat;
  const tools = el('div', 'caltools'), prev = el('button', '', '‹'), today = el('button', '', '今天'), next = el('button', '', '›'), title = el('h3', 'caltitle'), seg = el('div', 'calview');
  prev.type = next.type = today.type = 'button'; prev.title = '往前'; next.title = '往后'; prev.className = 'calprev'; next.className = 'calnext';
  for (const [v, text] of [['month', '月'], ['year', '年']]) { const b = el('button', '', text); b.type = 'button'; b.dataset.v = v; seg.append(b); }
  seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', '看多长');
  prev.onclick = () => step(-1); next.onclick = () => step(1);
  today.onclick = () => { const t = new Date(); year = t.getFullYear(); month = t.getMonth(); keep(); draw(); };
  seg.onclick = e => { const b = e.target.closest('button[data-v]'); if (b) { view = b.dataset.v; keep(); draw(); } };
  tools.append(prev, today, next, title, seg);
  const grid = el('div', 'calgrid');
  box.replaceChildren(tools, grid);
  ui = { title, view: seg, grid };
  if (loaded) draw(); else grid.append(spin());
  void load();
}
document.addEventListener('keydown', e => { if (!ui?.grid.isConnected || e.target.closest('input, textarea, select, .setpage')) return; if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); });
setInterval(() => { if (!document.hidden && ui?.grid.isConnected) load(); }, 5 * 60e3);   // 五分钟看一次有没有新的（新视频、新直播）
window.CupcatCalendar = { mount };
})();
