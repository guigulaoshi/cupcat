// 直播管理：左边历次直播，右边选中那一场——几个数、各平台人数走势（叠起来的面积图）、评论、我说的话（语音转写）。
// 数据：GET /api/lives（列表）、/api/lives/<编号>（一场）；正在播的那一场每 10 秒更新一次（只换数据，不整页重画）。
const $ = id => document.getElementById(id);
const NAMES = { douyin: '抖音', weixin: '视频号', xiaohongshu: '小红书', bilibili: 'B站', weibo: '微博', youtube: 'YouTube', tiktok: 'TikTok', x: 'X' };
const ORDER = ['douyin', 'weixin', 'xiaohongshu', 'bilibili'];
const color = p => (ORDER.includes(p) ? `var(--pc-${p})` : 'var(--mute)');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const spinner = () => { const d = el('div', 'cb-loading cb-pane'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
const failBox = retry => { const d = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = retry; d.append(el('span', '', '没连上'), b); return d; };
const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); return e; };
const big = n => (n >= 1e4 ? `${(n / 1e4).toFixed(n >= 1e5 ? 0 : 1)}万` : n.toLocaleString('zh-CN'));
const clock = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const date = ms => new Date(ms).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
const mins = m => (m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`);

let pick = '', lives = [], timer = 0;
// 在 Mac 应用里这一页开了就一直留着，换到别的页只是垫到底下（mac/Studio.swift）。垫在底下时不定时取数；
// 换回来时看一眼列表变了没有（多了一场、数变了），变了才重画，没变就原样不动（滚到哪儿还在哪儿）。
// listed：头一次的列表取回来了没有（页面刚开、还在取的时候不用再取一遍）
let covered = false, listed = false;
window.cupcatCovered = () => { covered = true; clearTimeout(timer); };
window.cupcatShown = async () => {
  covered = false;
  if (!listed) return;
  let next; try { next = (await (await fetch('/api/lives')).json()).lives || []; } catch { return; }
  if (JSON.stringify(next) !== JSON.stringify(lives)) loadList(); else if (lives.find(l => l.id === pick)?.live) loadDetail();
};
addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on) void window.cupcatShown(); });   // 猫窝右栏里切回这一页
let listSent = 0, listSeen = 0, detailSent = 0, detailSeen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
async function loadList() {
  const n = ++listSent; let next; try { const r = await fetch('/api/lives'); if (!r.ok) throw new Error(); next = (await r.json()).lives || []; } catch {
    // 读失败：列过的照旧留着；还没列过就说一声没连上（不说「还没有直播记录」），点「重试」再读
    if (!listed) { $('livelist').replaceChildren(...[$('pageslot')].filter(Boolean), failBox(() => { $('livelist').replaceChildren(...[$('pageslot')].filter(Boolean), spinner()); loadList(); })); $('livedetail').replaceChildren(); $('livefeed').replaceChildren(); }
    else again();
    return;
  }
  if (n < listSeen) return;
  listSeen = n; lives = next; listed = true;
  if (!lives.some(l => l.id === pick)) pick = lives[0]?.id || '';
  // 列表上面不写标题；最上面是直播里的几页（#pageslot），留着
  const box = $('livelist'), slot = $('pageslot'); box.replaceChildren(...(slot ? [slot] : []));
  if (!lives.length) box.append(el('p', 'lnone', '还没有直播记录'));
  for (const l of lives) {
    const b = el('button', 'liveitem'); b.type = 'button'; b.setAttribute('aria-pressed', String(l.id === pick));
    // 每一场分两行：第一行日期和时间，第二行评论数、礼物数、在线人数积分
    const top = el('span', 'lday', date(l.start)); top.append(el('span', 'lclock', clock(l.start))); if (l.live) top.append(el('em', 'onair', '在播'));
    b.append(top, el('span', 'lnums', `评论 ${big(l.comments)}　礼物 ${big(l.gifts)}${l.watch ? `　积分 ${big(l.watch)}` : ''}`));
    b.onclick = () => { pick = l.id; loadList(); };
    box.append(b);
  }
  await loadDetail();
}

// 正在播的一场这次没读成：过一会儿接着读，页面不就此停住
function again() {
  if (lives.find(l => l.id === pick)?.live && !covered) { clearTimeout(timer); timer = setTimeout(loadList, 10000); }
}

async function loadDetail() {
  clearTimeout(timer);
  const box = $('livedetail');
  // 一场都没有时信息流空着
  if (!pick) { box.replaceChildren(); $('livefeed').replaceChildren(); return; }
  const id = pick, n = ++detailSent;
  let rec; try { const r = await fetch(`/api/lives/${encodeURIComponent(id)}`); if (!r.ok) throw new Error(); rec = await r.json(); } catch { rec = null; }
  // 等的时候换了一场：晚到的不盖掉现在这一场
  if (id !== pick || n < detailSeen) return;
  if (rec) detailSeen = n;
  // 读失败：中栏还在转圈（头一次读）就换成没连上，右栏空着；读到过的照旧留着
  if (rec && !rec.summary) { if (box.querySelector(':scope > .cb-loading')) { box.replaceChildren(); $('livefeed').replaceChildren(); } return; }
  if (!rec) { if (box.querySelector(':scope > .cb-loading')) { box.replaceChildren(failBox(() => { box.replaceChildren(spinner()); loadDetail(); })); $('livefeed').replaceChildren(); } else again(); return; }
  const s = rec.summary;
  // 中栏上面不写日期和起止时间，左栏选中的就是这一场
  const nums = el('div', 'lstats');
  for (const [v, label] of [[mins(s.minutes), '时长'], [s.peakAll ? big(s.peakAll) : '—', '高峰在线'], [s.watch ? big(s.watch) : '—', '在线人数积分'], [big(s.comments), '评论'], [big(s.people), '发评论的人'], [big(s.gifts), '礼物'], [big(s.words || 0), '我说的话（字）']]) { const d = el('div'); d.append(el('b', '', v), el('span', '', label)); nums.append(d); }
  box.replaceChildren(nums, crowdChart(rec));
  feed(rec);
  loadClips(rec);
  if (s.live && !covered) timer = setTimeout(() => (document.hidden ? loadDetail() : loadList()), 10000);
}

// 各平台在线人数：叠起来的面积图（和直播画面上的人数图一个画法），横轴是这一场的时间；鼠标放上去看那一刻各平台多少人，点一下评论和转写跳到那一刻
function crowdChart(rec) {
  const wrap = el('div', 'lchart');
  const pts = rec.viewers || [];
  if (pts.length < 2) {   // 没数据也把图的位置留出来，版面不跳
    const plot = el('div', 'lplot empty');   // 空着占位，不写说明
    const axis = el('div', 'laxis'); axis.append(el('span', '', clock(rec.start)), el('span', '', rec.end ? clock(rec.end) : '现在'));
    wrap.append(el('h3', '', '在线人数'), plot, axis); return wrap;
  }
  const plats = [...new Set(pts.flatMap(p => Object.keys(p.counts || {})))].filter(p => pts.some(x => x.counts[p] > 0)).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
  const W = 1000, H = 220, t0 = pts[0].at, t1 = pts.at(-1).at, most = Math.max(1, ...pts.map(p => plats.reduce((n, k) => n + (p.counts[k] || 0), 0)));
  const x = t => ((t - t0) / Math.max(1, t1 - t0)) * W, y = v => H - (v / most) * (H - 12);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'area', role: 'img', 'aria-label': '各平台在线人数' });
  const base = pts.map(() => 0);
  for (const p of plats) {
    const top = pts.map((q, i) => base[i] + (q.counts[p] || 0));
    const d = `M${pts.map((q, i) => `${x(q.at).toFixed(1)},${y(top[i]).toFixed(1)}`).join('L')}L${pts.map((q, i) => `${x(q.at).toFixed(1)},${y(base[i]).toFixed(1)}`).reverse().join('L')}Z`;
    svg.append(svgEl('path', { d, fill: color(p) }));
    top.forEach((v, i) => { base[i] = v; });
  }
  const line = svgEl('line', { y1: 0, y2: H, class: 'cursor' }); line.style.display = 'none'; svg.append(line);
  const tip = el('div', 'ltip'); tip.hidden = true;
  const legend = el('div', 'llegend'); for (const p of plats) { const s = el('span'); const d = el('i'); d.style.background = color(p); s.append(d, `${NAMES[p] || p} 高峰 ${big(rec.summary.peak[p] || 0)}`); legend.append(s); }
  const axis = el('div', 'laxis'); axis.append(el('span', '', clock(t0)), el('span', '', `${big(most)} 人`), el('span', '', clock(t1)));
  const plot = el('div', 'lplot'); plot.append(svg, tip);
  const at = e => { const r = svg.getBoundingClientRect(), t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0); let k = 0; for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].at - t) < Math.abs(pts[k].at - t)) k = i; return pts[k]; };
  svg.onpointermove = e => {
    const q = at(e), r = svg.getBoundingClientRect(), px = ((q.at - t0) / Math.max(1, t1 - t0)) * r.width;
    line.setAttribute('x1', x(q.at)); line.setAttribute('x2', x(q.at)); line.style.display = '';
    tip.hidden = false; tip.replaceChildren(el('b', '', clock(q.at)), ...plats.filter(p => q.counts[p] > 0).map(p => { const s = el('span'); const d = el('i'); d.style.background = color(p); s.append(d, `${NAMES[p] || p} ${big(q.counts[p])}`); return s; }));
    tip.style.left = `${Math.min(px + 12, r.width - 150)}px`;
  };
  svg.onpointerleave = () => { tip.hidden = true; line.style.display = 'none'; };
  svg.onclick = e => jump(at(e).at);
  wrap.append(el('h3', '', '在线人数'), legend, plot, axis);
  return wrap;
}

// 「提取口播」标签里最上面：这一场的录像（OBS 在本机录的原画，videos/直播录像/ 里最多留 10G，早的会被删掉）。
// 不自动播放；点候选的时间、在这个标签里点人数图，录像跳到那一刻。同一场刷新时不重建播放器。
let shown = null, made = null;
function player(rec) {
  // 当时还没有录像的空壳不算数：录像到了要建播放器
  if (made?.dataset.id === rec.id && made.childElementCount) return made;
  const wrap = made = el('div', 'lplayer'); wrap.dataset.id = rec.id;
  const list = rec.recordings || [];
  if (!list.length) return wrap;
  const v = el('video'); v.controls = true; v.preload = 'metadata'; v.playsInline = true;
  // OBS 切成好几个文件时，首尾相接（间隔不到 5 秒）的算一段：按段列按钮，一个文件放完自动接下一个
  const runs = [];
  for (const f of list) { const r = runs.at(-1); if (r && f.start - r.at(-1).end < 5000) r.push(f); else runs.push([f]); }
  const files = el('div', 'lfiles');
  const load = (f, at) => {
    shown = { rec, f, load, wrap };
    if (v.dataset.name !== f.name) { v.dataset.name = f.name; v.src = `/api/lives/${encodeURIComponent(rec.id)}/video?name=${encodeURIComponent(f.name)}`; }
    if (at != null) { const go = () => { v.currentTime = Math.max(0, at); }; if (v.readyState >= 1) go(); else v.addEventListener('loadedmetadata', go, { once: true }); }
    for (const b of files.children) b.setAttribute('aria-pressed', String(runs[b.dataset.run].includes(f)));
  };
  v.addEventListener('ended', () => {
    const i = list.indexOf(shown?.f), next = list[i + 1];
    if (next && next.start - shown.f.end < 5000) { load(next, 0); v.play().catch(() => {}); }
  });
  if (runs.length > 1) runs.forEach((r, k) => { const b = el('button', '', `${clock(r[0].start)}–${clock(r.at(-1).end)}`); b.type = 'button'; b.dataset.run = k; b.onclick = () => load(r[0]); files.append(b); });
  wrap.append(v);
  if (files.children.length) { const tools = el('div', 'ltools'); tools.append(files); wrap.append(tools); }
  load(list[0]);
  return wrap;
}
// 录像跳到直播里的某一刻（毫秒）：找录到那一刻的那一段
function seek(t) {
  if (!shown?.wrap.isConnected) return;
  const f = (shown.rec.recordings || []).find(r => r.start <= t && t <= r.end);
  if (!f) return;
  shown.load(f, (t - f.start) / 1000);
}

// 信息流的「提取口播」标签（服务的 clips.mjs，做法见 templates/live/skills/live-clips）：标签里点开始，服务准备材料、Agent 挑候选，候选列在同一个标签里，「剪这条」交给剪辑页
let clips = { id: '', state: 'idle', candidates: [], picked: {} }, clipTimer = 0;
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body || {}) });
async function loadClips(rec) {
  clearTimeout(clipTimer);
  let j; try { j = await (await fetch(`/api/clips/${encodeURIComponent(rec.id)}`)).json(); } catch {
    // 正在提取时一次没问到：接着问
    if (clips.id === rec.id && rec.id === pick && ['preparing', 'judging'].includes(clips.state)) clipTimer = setTimeout(() => loadClips(rec), 4000);
    return;
  }
  if (rec.id !== pick) return;
  const was = JSON.stringify(clips);
  clips = { id: rec.id, state: j.state || 'idle', error: j.error || '', candidates: j.candidates || [], picked: j.picked || {}, live: !!rec.live, has: !!(rec.recordings || []).length };
  if (JSON.stringify(clips) !== was) feed(rec);
  if (['preparing', 'judging'].includes(clips.state)) clipTimer = setTimeout(() => loadClips(rec), 4000);
}
async function startClips() {
  const rec = shown?.rec; if (!rec) return;
  clips.state = 'preparing'; FTAB = 'clips'; feed(rec);
  await post(`/api/clips/${encodeURIComponent(rec.id)}/start`).catch(() => {});
  loadClips(rec);
}
function clipList(rec) {
  const list = el('div', 'lcol clips');
  const at = s => clock(rec.start + s * 1000);
  // 最上面一行是开始 / 进度 / 重来：在播、没有录像、正在跑时按不了
  const mine = clips.id === rec.id, busy = mine && ['preparing', 'judging'].includes(clips.state), state = mine ? clips.state : 'idle';
  const go = el('button', 'clipgo', busy ? (state === 'preparing' ? '准备材料…' : '挑候选…') : rec.live ? '下播后才能提取' : !(rec.recordings || []).length ? '这场没有录像' : state === 'error' ? '提取失败，重来' : state === 'done' ? '重新提取' : '开始提取');
  go.type = 'button'; go.onclick = startClips; go.disabled = busy || !!rec.live || !(rec.recordings || []).length || !mine;
  go.setAttribute('aria-busy', String(busy));
  const top = el('div', 'cliptop'); top.append(go);
  if (state === 'error' && clips.error) top.append(el('span', 'cliperr', clips.error));
  list.append(top);
  clips.candidates.forEach((c, n) => {
    const card = el('article', 'clip');
    const head = el('div', 'cliphead'); head.append(el('b', '', c.title), el('span', `lvl l${['直接能剪', '补录后能剪', '只够合集'].indexOf(c.level)}`, c.level));
    const when = el('button', 'clipwhen', `${at(c.from)}–${at(c.to)}`); when.type = 'button'; when.onclick = () => seek(rec.start + c.from * 1000);
    card.append(head, el('p', 'clippoint', c.point), when);
    for (const [k, v] of [['缺', c.missing], ['风险', c.risk]]) if (v) card.append(el('p', 'clipnote', `${k}：${v}`));
    const go = el('button', 'clipcut', clips.picked[n] ? '已交给剪辑' : '剪这条'); go.type = 'button'; go.disabled = !!clips.picked[n];
    go.onclick = async () => {
      go.disabled = true; go.textContent = '截原片…';
      const r = await post(`/api/clips/${encodeURIComponent(rec.id)}/pick`, { n }).then(x => x.json()).catch(() => ({ error: '没连上' }));
      if (r.project) { clips.picked[n] = r.project; go.textContent = '已交给剪辑'; window.webkit?.messageHandlers?.shell?.postMessage({ op: 'mode', mode: 'edit', item: r.project }); } else { go.disabled = false; go.textContent = '剪这条'; go.title = r.error || ''; }
    };
    card.append(go);
    list.append(card);
  });
  return list;
}
// 右栏信息流：标签「全部」（各平台的评论和礼物，不含我说的话）、每个平台一个、「礼物」、「我说的话」（单独一个，不进「全部」）。
// 都按时间倒序、最新的在最上面；礼物在哪个标签里都高亮；名字按平台上色。选的哪个标签换场次也留着。
let FTAB = window.catboxKeep?.get('feed') || 'all';
function feed(rec) {
  const box = $('livefeed'), same = box.dataset.view === `${rec.id}|${FTAB}`, keep = same ? box.querySelector('.lcol')?.scrollTop : null;   // 同一场、同一个标签刷新时留在原处；换了就回到最上面（最新的）
  box.dataset.view = `${rec.id}|${FTAB}`;
  const minute = t => `第 ${Math.max(0, Math.floor((t - rec.start) / 60e3))} 分`;
  const items = [...(rec.comments || []).map(c => ({ ...c, kind: 'c' })), ...(rec.gifts || []).map(g => ({ ...g, kind: 'g' }))];
  const plats = [...ORDER.filter(p => items.some(x => x.platform === p)), ...[...new Set(items.map(x => x.platform).filter(p => p && !ORDER.includes(p)))]];
  const tabs = [['all', '全部', items.length], ...plats.map(p => [p, NAMES[p] || p, items.filter(x => x.platform === p).length]), ['gift', '礼物', items.filter(x => x.kind === 'g').length], ['me', '我说的话', (rec.host || []).length], ['clips', '提取口播', clips.id === rec.id && clips.candidates.length ? clips.candidates.length : null]];
  if (!tabs.some(([k]) => k === FTAB)) FTAB = 'all';
  const bar = el('div', 'ftabs'); bar.setAttribute('role', 'tablist');
  for (const [k, text, n] of tabs) { const b = el('button', '', text); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(k === FTAB)); if (ORDER.includes(k)) b.dataset.p = k; if (n != null) b.append(el('small', '', String(n))); b.onclick = () => { FTAB = k; window.catboxKeep?.set('feed', k); feed(rec); }; bar.append(b); }
  let list = el('div', 'lcol');
  if (FTAB === 'clips') list = clipList(rec);
  else if (FTAB === 'me') {
    for (const h of [...(rec.host || [])].sort((a, b) => b.at - a.at)) { const r = el('p', 'line me'); r.dataset.at = h.at; r.title = minute(h.at); const said = el('span', '', h.text); said.setAttribute('translate', 'no'); said.dataset.notr = ''; r.append(el('time', '', clock(h.at)), said); list.append(r); }
  } else {
    const shown = items.filter(x => FTAB === 'all' || (FTAB === 'gift' ? x.kind === 'g' : x.platform === FTAB)).sort((a, b) => b.at - a.at);
    for (const c of shown) {
      const r = el('p', c.kind === 'g' ? 'line gift' : 'line'); r.dataset.at = c.at; r.title = `${NAMES[c.platform] || '平台不明'}　${clock(c.at)}　${minute(c.at)}`;
      const who = el('b', '', c.author || '观众'); if (c.platform) who.dataset.p = c.platform; if (c.author) { who.setAttribute('translate', 'no'); who.dataset.notr = ''; }
      // 观众写的字、礼物名是数据，不翻
      const what = el('span', '', c.kind === 'g' ? '送了 ' : c.text);
      if (c.kind === 'g') { const gift = el('span', '', `${c.gift}${c.count > 1 ? ` ×${c.count}` : ''}`); gift.setAttribute('translate', 'no'); gift.dataset.notr = ''; what.append(gift); } else { what.setAttribute('translate', 'no'); what.dataset.notr = ''; }
      r.append(el('time', '', clock(c.at)), who, what);
      list.append(r);
    }
  }
  // 录像只在「提取口播」标签里，夹在标签和候选之间；同一个标签里刷新时播放器不动（拿出来再放回去会停播），只换它前后的标签和列表
  const pl = FTAB === 'clips' ? player(rec) : null;
  if (pl?.parentNode === box) { for (const n of [...box.children]) if (n !== pl) n.remove(); box.insertBefore(bar, pl); box.append(list); }
  else box.replaceChildren(...[bar, pl, list].filter(Boolean));
  if (keep != null) list.scrollTop = keep;
}
function jump(t) {
  seek(t);
  for (const box of document.querySelectorAll('.lcol')) {
    const line = [...box.querySelectorAll('.line')].find(l => Number(l.dataset.at) <= t);   // 倒序：第一条不晚于那一刻的
    if (line) { box.scrollTop = line.offsetTop - box.offsetTop - 8; line.classList.add('flash'); setTimeout(() => line.classList.remove('flash'), 1200); }
  }
}
// 三栏中间两条线能拖，中栏默认窄：左栏 250–400、中栏 240–640，松手记在这个应用里，双击回默认，聚焦后左右方向键也能调
const COLS = { left: { css: '--lleft', key: 'cupcat-lives-left', min: 250, max: 400, el: () => $('livelist') }, mid: { css: '--lmid', key: 'cupcat-lives-mid', min: 240, max: 640, el: () => $('livedetail') } };
const setCol = (c, px) => { if (px) document.documentElement.style.setProperty(c.css, `${px}px`); else document.documentElement.style.removeProperty(c.css); try { if (px) localStorage.setItem(c.key, String(px)); else localStorage.removeItem(c.key); } catch { /* 存不了就只管这一次 */ } };
for (const c of Object.values(COLS)) { try { const w = Number(localStorage.getItem(c.key)); if (w >= c.min && w <= c.max) document.documentElement.style.setProperty(c.css, `${w}px`); } catch { /* 同上 */ } }
for (const bar of document.querySelectorAll('.lsplit')) {
  const c = COLS[bar.dataset.col], fit = w => Math.round(Math.max(c.min, Math.min(c.max, w))), width = () => c.el().getBoundingClientRect().width;
  bar.onpointerdown = e => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = width(); bar.classList.add('dragging');
    bar.onpointermove = m => document.documentElement.style.setProperty(c.css, `${fit(w0 + m.clientX - x0)}px`);
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null; bar.classList.remove('dragging'); setCol(c, fit(width())); };
  };
  bar.ondblclick = () => setCol(c, 0);
  bar.onkeydown = e => { const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0; if (!step) return; e.preventDefault(); setCol(c, fit(width() + step)); };
}
loadList();
