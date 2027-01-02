// 账号页：一排平台标签，选中的那个平台的创作者后台由 Mac 应用盖在 #slot 上（mac/Accounts.swift）。
// 页面只管：画标签、记住选的哪个、把 #slot 的位置告诉应用；网页本身、登录、Agent 的操作都在应用里。
const $ = id => document.getElementById(id);
// 和 app/accounts.mjs 的 ACCOUNT_HOMES 一样的顺序和名字；YouTube、TikTok 也有发布管理，开不开看设置「平台」
// 汇总分「列表」「日历」两个标签，放在各平台前面
const SUMS = ['list', 'calendar'];
const API = new Set(window.CUPCAT_PLATFORMS?.api || []);
const deck = window.webkit?.messageHandlers?.accounts;   // 应用里才有：告诉应用选的哪个平台、后台网页盖在哪儿（appShell、setTone 在 topbar.js）
const mobileLite = !deck && window.matchMedia?.('(max-width: 820px)').matches;
const ALL_TABS = [['list', '列表'], ['calendar', '日历'], ['douyin', '抖音'], ['weixin', '视频号'], ['xiaohongshu', '小红书'], ['bilibili', 'B站'], ['youtube', 'YouTube'], ['tiktok', 'TikTok'], ['instagram', 'Instagram']]
  // 设置「平台」里发布关掉的平台不出标签（/platforms.js）
  .filter(([k]) => SUMS.includes(k) || !window.CUPCAT_PLATFORMS || window.CUPCAT_PLATFORMS.publish.includes(k))   // 没有微博标签：微博和英文平台一样用 Chrome
  // Instagram 只走官方接口、没有后台网页：连上了才出标签
  .filter(([k]) => k !== 'instagram' || API.has(k));
// 手机端没有 Mac 后台网页，顶部只留「列表」「日历」，图表和列表里仍是全部平台的数据
const TABS = mobileLite ? ALL_TABS.filter(([k]) => SUMS.includes(k)) : ALL_TABS;
var ONLY = '';   // 只看哪个平台的作品（API 平台的标签）；空的是全部。var：pick() 在下面定义之前就会用到
const LOGOS = new Set(['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok', 'instagram']);
const TAB_KEY = 'cupcat-accounts-tab';

let tab = (() => { try { const t = localStorage.getItem(TAB_KEY); return t === 'summary' ? 'list' : t; } catch { return ''; } })();
if (!TABS.some(([k]) => k === tab)) tab = TABS[0][0];
const tools = document.createElement('div'); tools.className = 'tools';
const tool = (text, op, title) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title; b.dataset.op = op; b.onclick = () => deck?.postMessage({ op, tab }); return b; };
tools.append(tool('刷新数据', 'collect', '去各平台后台慢慢读一遍（几分钟；读完半小时内不再读）'));
tools.hidden = !deck;
// 「编辑卡片」：汇总页上面放哪几张卡片（cards.js），只在汇总的标签里有
const cardTools = document.createElement('div'); cardTools.className = 'tools cardtools';
const cardButton = document.createElement('button'); cardButton.type = 'button'; cardButton.textContent = '编辑卡片'; cardTools.append(cardButton);
$('acctabs').replaceChildren(...TABS.map(([key, name]) => {
  const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.tab = key;
  if (LOGOS.has(key)) { const img = document.createElement('img'); img.src = svcUrl(`/logo/${key}.png`); img.alt = ''; b.append(img); }
  b.append(name); b.onclick = () => pick(key); return b;
}), tools, cardTools);
$('slotnote').hidden = !!deck;
const NAMES = Object.fromEntries(ALL_TABS);

function pick(key) {
  tab = key; try { localStorage.setItem(TAB_KEY, key); } catch { /* 同上 */ }
  for (const b of document.querySelectorAll('#acctabs [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === key));
  // 「汇总」不是网页，是这一页自己画的；它的工具只有「刷新数据」，别的标签只有「后退」「回首页」「刷新」
  const sum = SUMS.includes(key) || API.has(key), view = SUMS.includes(key) ? key : 'list', only = API.has(key) ? key : '';
  if (sum && (VIEW !== view || ONLY !== only)) { VIEW = view; ONLY = only; lastSig = ''; }
  $('summary').hidden = !sum; $('slotnote').hidden = sum || !!deck;
  document.body.classList.toggle('backend', !sum);
  for (const b of tools.children) b.hidden = (b.dataset.op === 'collect') !== sum;
  cardTools.hidden = !sum;
  // 平台后台：上面一条后退、回首页、地址、刷新，和这个平台常去的地方
  $('accbar').hidden = sum || !deck; $('accurl').value = urls[key] || ''; $('accplaces').cupcatPaint?.();
  if (sum) loadSummary();   // 左栏在别的标签下也在，开页面时下面另读一次
  report();
}
// 地址栏：应用报来每个后台现在在哪一页；回车去那里；回首页去这个平台的作品、视频数据那一页（web/places.js 的第一个）
const urls = {};
window.cupcatAccountUrl = (p, url) => { urls[p] = url; if (p === tab && document.activeElement !== $('accurl')) $('accurl').value = url; };
const goTo = url => { if (/^https?:\/\//.test(url)) deck?.postMessage({ op: 'go', tab, url }); };
$('accurl').addEventListener('keydown', e => { if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; e.preventDefault(); let u = $('accurl').value.trim(); if (u && !/^https?:\/\//.test(u)) u = `https://${u}`; goTo(u); $('accurl').blur(); });
$('accback').onclick = () => deck?.postMessage({ op: 'back', tab });
$('accreload').onclick = () => deck?.postMessage({ op: 'reload', tab });
$('acchome').onclick = () => { const u = CupcatPlaces.home('accounts', tab); if (u) goTo(u); else deck?.postMessage({ op: 'home', tab }); };
CupcatPlaces.mount($('accplaces'), { kind: 'accounts', platform: () => SUMS.includes(tab) ? '' : tab, go: goTo, current: () => urls[tab] || '' });
// 告诉应用：选的哪个、#slot 在页面里的什么位置（左上角起算）
function report() {
  const r = $('slot').getBoundingClientRect();
  // API 平台的标签告诉应用“没选平台网页”，应用就不给它开网页
  deck?.postMessage({ op: 'layout', tab: API.has(tab) ? '' : tab, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
}
window.cupcatAccountsTab = key => { if (key === 'summary') key = VIEW; if (TABS.some(([k]) => k === key)) pick(key); };   // Agent 说 show summary：回到列表或日历
// 别的页的警告卡片点了「去登录」：换到那个平台的标签（topbar.js 的 goAccount）
addEventListener('storage', e => { if (e.key === 'cupcat-open-account' && e.newValue) window.cupcatAccountsTab(e.newValue.split('|')[0]); });
new ResizeObserver(report).observe($('slot')); addEventListener('resize', report);
pick(tab);
if (!SUMS.includes(tab)) setTimeout(() => loadSummary(), 0);   // 左栏一直在：不在汇总标签时也把粉丝、曲线画出来

// —— 汇总：不分平台，各平台的数汇在一起看 ——
// 三块：总数（全平台粉丝合计，各平台占多少）、近期（近 7 / 30 天新发视频的合计；各平台后台自己给的近期数并排，周期不一样不硬加）、分视频（同一个视频在各平台的数放一行）。
// 数是应用去各平台后台读的（Accounts.swift 的 collect / VIDEOS），存在服务里。
const PLATS = ALL_TABS.map(([k]) => k).filter(k => !SUMS.includes(k));
// 平台颜色用直播画面上观众名字的那一组（见 wall.css），定义在 accounts.css（深色页面抖音换成近白）
const COLOR = { douyin: 'var(--pc-douyin)', weixin: 'var(--pc-weixin)', xiaohongshu: 'var(--pc-xiaohongshu)', bilibili: 'var(--pc-bilibili)', youtube: 'var(--pc-youtube)', tiktok: 'var(--pc-tiktok)', instagram: 'var(--pc-instagram)' };
const big = n => n == null || Number.isNaN(n) ? '—' : Math.abs(n) >= 1e4 ? `${(n / 1e4).toFixed(Math.abs(n) >= 1e5 ? 1 : 2).replace(/\.?0+$/, '')}万` : Math.round(n).toLocaleString('zh-CN');
const when = at => { if (!at) return ''; const d = new Date(at), m = Math.round((Date.now() - at) / 60000); return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${d.getMonth() + 1}月${d.getDate()}日`; };
const day = at => { const d = new Date(at); return `${d.getMonth() + 1}月${d.getDate()}日`; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const dot = p => { const i = el('i', 'dot'); i.style.background = COLOR[p]; return i; };
window.cupcatSummaryBusy = on => { const b = document.querySelector('#acctabs .tools [data-op=collect]'); if (b) { b.disabled = on; b.classList.toggle('busy', on); } };   // 读数时「刷新数据」按钮转圈、按不了（不另写说明小字）
// 刚读过、还不能再刷：按钮上写几分钟以后再刷，过几秒换回来
window.cupcatCollectWait = min => { const b = document.querySelector('#acctabs .tools [data-op=collect]'); if (!b) return; b.textContent = `${min} 分钟后再刷`; clearTimeout(b.back); b.back = setTimeout(() => { b.textContent = '刷新数据'; }, 4000); };
window.cupcatSummary = () => { loadSummary(); window.cupcatProblems?.(); };
// 在 Mac 应用里这一页一直留着：每次换回来看一眼数变了没有（变了才重画，见 loadSummary）；手机或网页切回前台时同样自动复查一次
window.cupcatShown = () => loadSummary();
// 猫窝右栏里切回这一页不会有 focus：外壳发 shown 时也复查一次
addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on) loadSummary(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadSummary(); });
addEventListener('focus', () => loadSummary());


// 同一个视频在各平台合成一张卡：只按 Agent 认过的对照表（数据库里一组是一支作品）；程序按标题、时间对不齐，只认 Agent 认过的。
// 对照表里没有的视频单独一张，Agent 还没看过的标「待认」。
let GROUPS = [], JUDGED = new Set();
function cluster(items) {
  const byId = new Map(items.filter(v => v.id).map(v => [v.id, v])), used = new Set(), groups = [];
  const make = vs => {
    // 同一平台重发了（一组里这个平台两条以上）：数加在一起，记下发了几次，最早那条的时间、标题、封面（有播放的优先）
    const by = {};
    for (const v of [...vs].sort((a, b) => (b.play || 0) - (a.play || 0))) {
      const o = by[v.p];
      by[v.p] = !o ? { ...v, times: 1 } : { ...o, times: o.times + 1, at: Math.min(o.at, v.at), rejected: !!(o.rejected || v.rejected), ...Object.fromEntries(['play', 'like', 'comment', 'share', 'collect'].map(f => [f, (Number(o[f]) || 0) + (Number(v[f]) || 0)])) };
    }
    return { by, items: vs, at: Math.min(...vs.map(v => v.at)), scheduled: vs.every(v => v.scheduled),
      title: vs.map(v => v.title).filter(Boolean).sort((a, b) => (a.startsWith('#') - b.startsWith('#')) || (a.length > 40) - (b.length > 40) || a.length - b.length)[0] || '（没写标题）' };
  };
  for (const ids of GROUPS) { const vs = ids.map(id => byId.get(id)).filter(Boolean); if (!vs.length) continue; vs.forEach(v => used.add(v.id)); groups.push(make(vs)); }
  for (const v of items) if (!used.has(v.id)) groups.push({ ...make([v]), pending: !JUDGED.has(v.id) });
  return groups;
}
// 一个平台都没登录、也还没有数据：说先登录，给去「设置 › 连接」的钮（只在猫窝里；单独跑的没有这一页）
async function signInHint(box) {
  if (window.parent === window || !box) return;
  const got = await fetch('/api/connections').then(r => (r.ok ? r.json() : null), () => null);
  const mine = (got?.list || []).filter(c => ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube-studio', 'tiktok', 'instagram'].includes(c.id));
  if (!got || !box.isConnected) return;
  box.querySelector('.signin-hint')?.remove();
  if (got.standalone || !mine.length || mine.some(c => c.connected)) return;
  const tip = el('p', 'signin-hint'), go = el('button', '', '去登录');
  go.type = 'button';
  go.onclick = () => window.parent.postMessage({ catbox: 'open-settings', tab: 'conn' }, '*');
  tip.append(el('span', '', '还没有登录任何平台，登录后让 Agent 刷新数据就有粉丝和播放'), go);
  box.prepend(tip);
}
const sum = (list, f) => list.reduce((n, v) => n + (Number(v[f]) || 0), 0);


const spinner = () => { const d = el('div', 'cb-loading cb-page'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
const failBox = retry => { const d = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = retry; d.append(el('span', '', '没连上'), b); return d; };
var lastSig = '';   // var：页面一开始 pick() 就会用到它（let 在这之前用会报错）
var sumSent, sumSeen;   // 问的先后：后问的已经画上了，先问的晚到就不用（页面一开始就问，也用 var）
async function loadSummary(force = false) {
  const n = sumSent = (sumSent || 0) + 1;
  let data = { latest: {} }, ok = false;
  try { const r = await fetch('/api/accounts/stats'); if (r.ok) { data = await r.json(); ok = true; } } catch { /* 服务在重启 */ }
  // 往期直播（直播记录里的每一场）也进下面的列表，和视频按日期排在一起
  let lives = [];
  try { const r = await fetch('/api/lives'); if (r.ok) lives = ((await r.json()).lives || []).filter(l => Number.isFinite(l.start)); else ok = false; } catch { ok = false; }
  if (n < (sumSeen || 0)) return;
  // 读失败：画过的照旧留着；还没画过就说一声没连上（不画成「—」和空列表），点「重试」再读
  if (!ok) { if (!lastSig) $('sumright').replaceChildren(failBox(() => { $('sumright').replaceChildren(spinner()); loadSummary(true); })); return; }
  sumSeen = n;
  // 只有数据真的变了才重画，页面不会一直跳、截不了屏；重画时右栏保持原来的滚动位置
  const sig = JSON.stringify([data.groups, (data.judged || []).length, Object.values(data.latest || {}).map(x => [x.at, (x.videos || []).length]), VIEW, ONLY, lives.map(l => [l.id, l.live, l.minutes, l.comments])]);
  if (sig === lastSig && !force) { void signInHint(document.querySelector('#sumright .col.right')); return; }   // 可能刚登录好回来
  lastSig = sig; const keep = document.querySelector('#sumright .col.right')?.scrollTop || 0;
  GROUPS = data.groups || []; JUDGED = new Set(data.judged || []);
  const L = data.latest, stamp = Math.max(0, ...PLATS.map(p => L[p]?.at || 0));
  // 页面上不写“更新于……”，什么时候读的数放在「刷新数据」的鼠标提示里
  { const b = document.querySelector('#acctabs .tools [data-op=collect]'); if (b) b.title = stamp ? `上次读数：${when(stamp)}` : '去各平台后台把数读一遍'; }

  // Agent 正在认的时候，还没认过的新视频先不出卡（免得没合好就先露出来）：认完页面刷新一次再一起出来；
  // 不在认（比如认失败了）才把没认的显示成“待认”，数据不丢
  USUAL = usual(L);
  const running = !!data.match?.running;
  const videos = PLATS.flatMap(p => (L[p]?.videos || []).map(v => ({ ...v, p }))).filter(v => !running || JUDGED.has(v.id));   // 定时发布、还没发出去的也列出来，时序图不算它们

  // —— 三、分视频（右栏）：一条视频一张卡：封面缩略图、名字和日期、合计播放，再一个平台一行（热度条按播放长短画，后面是点赞、评论、转发、收藏） ——
  const s3 = el('section', 'block videos'), m = data.match || {};
  // 列表 / 日历的切换在上面那排标签里，这里只有认视频的小指示
  const h = el('div', 'vtitle');
  const spin = el('span', 'matchspin'); spin.id = 'matchspin'; spin.hidden = true;
  h.append(spin); s3.append(h); watchMatch();   // 不写说明，只在 Agent 正在认时说一声
   // 不放平台颜色图例，平台名在鼠标提示里
  const allGroups = cluster(videos).sort((a, b) => b.at - a.at), groups = VIEW === 'calendar' ? [] : allGroups.filter(g => !ONLY || g.by[ONLY]).map(g => ONLY ? { ...g, by: { [ONLY]: g.by[ONLY] }, items: g.items.filter(v => v.p === ONLY) } : g).slice(0, 400);   // API 平台的标签：只列这个平台发过的，卡里只画这个平台那一行；左栏照旧是全部   // 卡片最多 400 张；时序图用全部
  if (VIEW === 'calendar') { const cal = el('div', 'calbox'); s3.append(cal); window.CupcatCalendar?.mount(cal, { heat: itemHeat }); }
  // 直播卡和视频卡按时间排在一起（只看一个平台时，只列在这个平台播过的场次）
  LIVE_USUAL = liveUsual(lives);
  const shownLives = VIEW === 'calendar' ? [] : lives.filter(l => !ONLY || liveHas(l, ONLY));
  const rows = [...groups.map(g => ({ at: g.at, g })), ...shownLives.map(l => ({ at: l.start, l }))].sort((a, b) => (b.g?.scheduled ? 1 : 0) - (a.g?.scheduled ? 1 : 0) || b.at - a.at);
  // 定时发布、还没发的几条（排在最上面）一起套在一个虚线框里
  let schedBox = null;
  for (const { g, l } of rows) {
    if (l) { s3.append(liveCard(l)); continue; }
    const card = el('article', 'vcard'), thumb = el('div', 'thumb'); card.dataset.at = g.at;
    const covers = PLATS.map(p => g.by[p]?.cover).filter(Boolean).map(u => svcUrl(`/api/accounts/cover?u=${encodeURIComponent(u)}`));   // 经本机服务代取（平台的图有防盗链）
    if (covers.length) {
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
      let k = 0; img.onerror = () => { k++; if (k < covers.length) img.src = covers[k]; else img.remove(); };   // 这个平台的封面打不开（过期、防盗链）就换下一个平台的
      img.src = covers[0]; thumb.append(img);
    }
    const body = el('div', 'vbody'), head = el('div', 'vhead');
    // 名字、热度和日期放一行
    if (g.scheduled) card.classList.add('scheduled');
    const titleEl = el('b', '', g.title); titleEl.setAttribute('translate', 'no');
    head.append(titleEl, g.scheduled ? el('em', 'schedtag', '定时发布') : heatTag(g), el('small', 'vdate', g.scheduled ? whenAt(schedAt(g)) : day(g.at)));   // 热度紧跟名字，定时的写“定时”和几点；后面不写几个平台
    if (g.pending) { const tag = el('em', 'pending', '待认'); tag.title = 'Agent 还没看过这条，不知道它和别的平台哪条是同一个视频'; head.firstChild.after(tag); }
    body.append(head);
    // 播放、点赞、收藏、转发、评论五个小图并排，每个图里一个平台一根条
    const charts = g.scheduled ? schedRows(g) : byPlatform(g);
    body.append(charts); card.append(thumb, body);
    if (g.scheduled && g.at > Date.now() - 3600e3) { if (!schedBox) { schedBox = el('div', 'schedbox'); s3.append(schedBox); } schedBox.append(card); } else s3.append(card);
  }

  // 上下布局：顶部可选卡片，下方每期视频列表（或日历）。卡片那一块只建一次，重画时原样挪过来，告诉各张卡数变了
  STATS = { latest: L, groups: allGroups.filter(g => !g.scheduled) };
  const right = el('div', 'col right');
  right.append(cardBoard(), s3);
  $('sumright').replaceChildren(right);
  void signInHint(right);
  right.scrollTop = keep;
  fitNums(right);
  scrollDate(right);
}

// —— 汇总的看法（列表 / 日历）和视频卡里的小图 ——
const VIEW_KEY = 'cupcat-accounts-view';
var VIEW = SUMS.includes(tab) ? tab : API.has(tab) ? 'list' : (() => { try { return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list'; } catch { return 'list'; } })();
const METRICS = [['play', '播放'], ['like', '点赞'], ['collect', '收藏'], ['share', '转发'], ['comment', '评论']];
// 一根条：粗一点、上下贴着，数字写在条上（够长写在里面，太短跟在后面）
function barRow(pct, n, p, tip, label) {
  const row = el('div', 'crow'), bar = el('span', 'cbar'), fill = el('i'), num = el('b', '', big(n));
  fill.style.width = `${pct}%`; fill.style.background = COLOR[p]; bar.append(fill);
  if (pct >= 45) { num.className = 'in'; num.style.color = `var(--pc-${p}-ink)`; fill.append(num); } else { num.className = 'out'; num.style.left = `calc(${pct}% + 5px)`; bar.append(num); }
  if (label) { row.classList.add('labeled'); row.append(el('span', 'clabel', label)); }
  row.append(bar); row.title = tip; return row;
}
// 定时发布、还没发的：下面只用颜色点表示发到哪几个平台（还没有数）
const whenAt = at => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
// 定时的时间只写一次，在名字那一行：各平台是统一定的，取多数平台的那个时间，各平台下面不再写时间
const schedAt = g => { const n = new Map(); for (const v of g.items) n.set(v.at, (n.get(v.at) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]; };
function schedRows(g) {
  const box = el('div', 'schedrows');
  for (const p of PLATS) { if (!g.by[p]) continue; const r = dot(p); r.title = `${NAMES[p]} ${whenAt(g.by[p].at)} 发`; box.append(r); }
  return box;
}
// 按平台：一个平台一个图，每个图五根条（播放、点赞、收藏、转发、评论）。条按“这条是这个平台平常的几倍”比长短：
// 平常 = 这个平台最近 30 条（发出满 3 天的）这一项的中位数；4 倍以上顶满。条上写的还是原来的数。不画“平常水平”那道线。
// 不按“这一项 ÷ 粉丝数”比：粉丝很少的平台每个粉丝摊到的数会高出几十倍，别的平台的条全被压扁。
// 和自己平常比，粉丝多少都不影响，看得出这条在哪个平台超常发挥。
const CAP = 4;
var USUAL = {};   // 平台 → 每一项的“平常数”（中位数）
function usual(L) {
  const out = {}, cut = Date.now() - 3 * 864e5;
  for (const p of PLATS) {
    const vs = (L[p]?.videos || []).filter(v => !v.scheduled && v.at && v.at < cut).sort((a, b) => b.at - a.at).slice(0, 30);
    out[p] = Object.fromEntries(METRICS.map(([f]) => {
      const xs = vs.map(v => Number(v[f])).filter(Number.isFinite).sort((a, b) => a - b);
      const mid = xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : 0;
      return [f, mid];
    }));
  }
  return out;
}
// 手机上一个平台一行、各项各占一列：最上面写一次是哪几项（宽的屏幕上每根条自己写）
const heads = labels => { const row = el('div', 'vlabels'); row.append(...labels.map(x => el('span', '', x))); return row; };
function byPlatform(g) {
  const charts = el('div', 'vcharts platform'); charts.append(heads(METRICS.map(m => m[1])));
  for (const p of ONLY ? [ONLY] : PLATS) {
    if (!g.by[p]) { charts.append(el('div', 'vchart gap')); continue; }   // 没发到这个平台：这一格空着
    const box = el('div', 'vchart'); box.title = NAMES[p]; box.style.setProperty('--dot', COLOR[p]);   // 图上面不写平台名，靠颜色认
    // 平台审核没通过：这一栏右上角一个惊叹号
    if (g.by[p].rejected) { const w = el('i', 'vwarn', '!'); w.title = '审核没通过'; box.classList.add('rejected'); box.append(w); }
    for (const [f, label] of METRICS) {
      const n = Number(g.by[p][f]) || 0, base = USUAL[p]?.[f] || 0, r = n / Math.max(base, 1);
      const times = r >= 10 ? Math.round(r) : r.toFixed(1);
      box.append(barRow(n ? Math.max(2, Math.min(r, CAP) / CAP * 100) : 0, n, p, `${NAMES[p]}${g.by[p].times > 1 ? `（发了 ${g.by[p].times} 次，数加在一起）` : ''} ${label} ${n.toLocaleString('zh-CN')}，平常 ${Math.round(base).toLocaleString('zh-CN')}，是平常的 ${times} 倍${p === 'weixin' && f === 'collect' ? '（视频号是“喜欢”）' : ''}`, label));
    }
    charts.append(box);
  }
  return charts;
}

// 直播卡：左边一块写「直播」和时长，名字那一行是「直播」、最高同时在线、日期（时长不重复写）；下面一个平台一个小图，三根条：最高在线、评论、礼物。
// 条按“这个平台平常一场的几倍”比长短（平常 = 这个平台所有场次这一项的中位数），和视频卡一个看法
const LIVE_METRICS = [['peak', '在线'], ['comments', '评论'], ['gifts', '礼物']];
var LIVE_USUAL = {};
const liveHas = (l, p) => { const x = l.platforms?.[p]; return !!x && (x.peak || x.comments || x.gifts); };
function liveUsual(lives) {
  const out = {};
  for (const p of PLATS) out[p] = Object.fromEntries(LIVE_METRICS.map(([f]) => {
    const xs = lives.filter(l => !l.live && liveHas(l, p)).map(l => Number(l.platforms[p][f]) || 0).sort((a, b) => a - b);
    return [f, xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : 0];
  }));
  return out;
}
const minutes = n => (n >= 60 ? `${Math.floor(n / 60)} 小时${n % 60 ? ` ${n % 60} 分` : ''}` : `${n} 分钟`);
function liveCard(l) {
  const card = el('article', 'vcard livecard'), thumb = el('div', 'thumb livethumb'); card.dataset.at = l.start;
  thumb.append(el('b', '', l.live ? '直播中' : '直播'), el('small', '', minutes(l.minutes || 0)));
  const body = el('div', 'vbody'), head = el('div', 'vhead');
  const peak = el('span', 'vtotal', `最高在线 ${big(l.peakAll || 0)}`);
  peak.title = `${l.comments || 0} 条评论，${l.people || 0} 人说过话，${l.gifts || 0} 个礼物`;
  head.append(el('b', '', l.live ? '直播中' : '直播'), peak, el('small', 'vdate', day(l.start)));
  const charts = el('div', 'vcharts platform'); charts.append(heads(LIVE_METRICS.map(m => m[1])));
  for (const p of ONLY ? [ONLY] : PLATS) {
    if (!liveHas(l, p)) { charts.append(el('div', 'vchart gap')); continue; }
    const box = el('div', 'vchart'), x = l.platforms[p]; box.title = NAMES[p]; box.style.setProperty('--dot', COLOR[p]);
    for (const [f, label] of LIVE_METRICS) {
      const n = Number(x[f]) || 0, base = LIVE_USUAL[p]?.[f] || 0, r = n / Math.max(base, 1);
      box.append(barRow(n ? Math.max(2, Math.min(r, CAP) / CAP * 100) : 0, n, p, `${NAMES[p]} ${label === '在线' ? '最高同时在线' : label} ${n.toLocaleString('zh-CN')}，平常一场 ${Math.round(base).toLocaleString('zh-CN')}`, label));
    }
    charts.append(box);
  }
  body.append(head, charts); card.append(thumb, body);
  return card;
}

// 条里写不下数字（平台多了每格变窄）：挪到条后面；后面也放不下就贴着条的右边写在底色上
function fitNums(root) {
  if (matchMedia('(max-width: 820px)').matches) return;   // 手机上数字写在条上面，不用挪
  for (const b of root.querySelectorAll('.vcharts .cbar b.in')) {
    const fill = b.parentElement, bar = fill.parentElement;
    if (b.offsetWidth + 8 <= fill.offsetWidth) continue;
    b.className = 'out'; b.style.color = ''; bar.append(b);
    b.style.left = fill.offsetWidth + 5 + b.offsetWidth <= bar.offsetWidth ? `${fill.offsetWidth + 5}px` : `${Math.max(0, bar.offsetWidth - b.offsetWidth - 3)}px`;
  }
}

// 卡片右上角：热度（不写总播放数）。播放算 1、点赞 2、收藏和转发 3、评论 4，所有平台加起来
const HEAT = { play: 1, like: 2, collect: 3, share: 3, comment: 4 };
// 一个平台上一条视频的热度；一张卡的热度是它各平台的加起来
const itemHeat = v => Object.entries(HEAT).reduce((n, [f, w]) => n + (Number(v[f]) || 0) * w, 0);
const heatOf = g => g.items.reduce((n, v) => n + itemHeat(v), 0);
function heatTag(g) {
  const t = el('span', 'vtotal', `热度 ${big(heatOf(g))}`);
  t.title = `所有平台加起来：播放×1 + 点赞×2 + 收藏×3 + 转发×3 + 评论×4\n= ${sum(g.items, 'play').toLocaleString('zh-CN')} + ${sum(g.items, 'like').toLocaleString('zh-CN')}×2 + ${sum(g.items, 'collect').toLocaleString('zh-CN')}×3 + ${sum(g.items, 'share').toLocaleString('zh-CN')}×3 + ${sum(g.items, 'comment').toLocaleString('zh-CN')}×4`;
  return t;
}

// 认视频的小指示：
// Agent 在认的时候显示“认视频 已认 / 一共”，前面转圈；只改这几个字，**页面不重画**，认完了重画一次。
let matchTimer = null, wasRunning = false;
async function watchMatch() {
  clearTimeout(matchTimer);
  let m = null; try { m = await (await fetch('/api/accounts/match')).json(); } catch { /* 服务在重启 */ }
  const spin = $('matchspin');
  if (spin && m) {
    spin.hidden = !m.running;
    if (m.running) { spin.replaceChildren(el('i', 'cb-loading inline'), el('span', '', `${m.agent || 'Agent'} 认视频`), el('span', '', `${m.judged} / ${m.total}`)); spin.title = `${m.agent} 正在一批一批认同一个视频，认完这张页面会刷新一次`; }
  }
  if (wasRunning && m && !m.running) { wasRunning = false; loadSummary(true); return; }   // 认完了：重画一次
  wasRunning = !!m?.running;
  if (m?.running) matchTimer = setTimeout(watchMatch, 5000);
}

// —— 可选卡片和功能包：cards/<编号>/ 一个一个目录，约定见 CatBox 的 platform/docs/cards.md ——
// 交给卡片的：stats() 现在的数（latest 各平台最近一次读数和视频，groups 合好的视频、不含还没发的）、onStats(fn) 数变了叫一声（回取消用的函数）、
// trend(box, …) 时序图、moving(groups, pick) 前 10 天的移动窗口，和写数、画平台用的几样小工具。
var STATS = { latest: {}, groups: [] };
const statsFns = new Set();
let board = null, cardKit = null;
function cardBoard() {
  if (board) { for (const fn of statsFns) fn(); return board; }
  board = el('div', 'overview-grid'); board.id = 'overview';
  // 经猫窝转发时这一页在 /svc/<端口>/ 下面：卡片目录按这一页的地址算
  cardKit = window.createCards({ root: board, button: cardButton, api: '/api/accounts/cards', assets: new URL('accounts/cards', location.href).pathname, packs: '/api/accounts/packs', headers: { 'X-Cupcat': '1' }, lang: () => window.cupcatLang?.() || 'zh',
    ctx: { el, big: n => window.cupcatT?.(big(n)) ?? big(n), dot, heatOf, moving, trend, platforms: PLATS, names: NAMES, color: COLOR, today: () => dayOf(Date.now()), stats: () => STATS, onStats: fn => { statsFns.add(fn); return () => statsFns.delete(fn); } } });
  new MutationObserver(() => cardKit.relang()).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return board;
}

// 时序图：每天一个点；默认显示最近一个月，按住左右拖（或触控板左右滑）看更早的，双击回到最近一个月；鼠标移上去写那天的日期和数。
// 几张图看的是同一段时间，拖一张别的跟着走。图下面不写操作说明。
const DAY = 864e5, WIN = 10;
let heatEnd = null;   // 现在显示到哪一天（拖过就记着，重画时不跳回去）
const TRENDS = new Set();
const redrawTrends = (() => { let frame = 0; return () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; for (const t of TRENDS) t(); }); }; })();   // 拖的时候一帧最多重画一次
const dayOf = at => Math.floor((at - new Date(at).getTimezoneOffset() * 6e4) / DAY);   // 本地日期的第几天
// 前 10 天（含当天）的移动窗口：每天一个 { d, vals }，vals 是那 10 天里每个视频的 pick(g)（同一个视频各平台合在一起，按最早发的那天算日子）
function moving(groups, pick) {
  if (!groups.length) return [];
  const first = dayOf(Math.min(...groups.map(g => g.at))), last = dayOf(Date.now()), perDay = new Map(), out = [];
  for (const g of groups) { const d = dayOf(g.at); perDay.set(d, [...(perDay.get(d) || []), pick(g)]); }
  for (let d = first; d <= last; d++) { const vals = []; for (let k = d - WIN + 1; k <= d; k++) vals.push(...(perDay.get(k) || [])); out.push({ d, vals }); }
  return out;
}
// 画进 box，回收拾用的函数。series：每天一条、日子连着的 { d, v }，v 是 null 的那天没有数；badge 写在标题右边（字或元素）；tip(p) 是提示里的话；
// gapless：没有数当 0；join：没有数的日子不超过这么多天就把两头连起来，再长断开
function trend(box, name, series, { badge = '', tip: tipText, gapless = false, join = 0 }) {
  if (!series.length) return () => {};
  const first = series[0].d, last = series.at(-1).d;
  const at = d => series[d - first];
  const W = 260, H = 132, pad = { l: 34, r: 6, t: 8, b: 20 }, span = 30, svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'heatsvg'); svg.setAttribute('data-swipe', ''); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${name}，前 10 天移动窗口的曲线`);
  const tip = el('div', 'heattip'); tip.hidden = true;
  const head = el('div', 'card-head');
  head.append(el('h2', '', name));
  if (badge) head.append(badge instanceof Node ? badge : el('span', 'card-sub', badge));
  const wrap = el('div', 'heatwrap'); wrap.setAttribute('data-swipe', ''); wrap.append(svg, tip);
  if (heatEnd == null || heatEnd > last) heatEnd = last;
  const mk = (tag, attrs) => { const e = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  function draw() {
    const end = Math.min(last, Math.max(first + Math.min(span, last - first), heatEnd)), start = Math.max(first, end - span);
    const vis = series.slice(Math.max(0, start - first), end - first + 1), top = Math.max(1, ...vis.map(p => p.v || 0)) * 1.1, low = Math.min(0, ...vis.map(p => p.v || 0)) * 1.1;
    const x = d => pad.l + (d - start) / Math.max(1, end - start) * (W - pad.l - pad.r), y = v => pad.t + (1 - (v - low) / (top - low)) * (H - pad.t - pad.b);
    const parts = [];
    for (const v of low < 0 ? [low / 1.1, 0, top / 1.1] : [0, top / 2.2, top / 1.1]) { const yy = y(v); parts.push(mk('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy, class: 'hgrid' })); const t = mk('text', { x: pad.l - 4, y: yy + 3, class: 'hylabel' }); t.textContent = big(Math.round(v)); parts.push(t); }
    // 月份刻度：每个月 1 号一道，标“月”，1 月标年份
    // 横轴：一个月的窗口每周一个日子（1、8、15、22 号），月初写“几月”
    for (let d = start; d <= end; d++) { const dt = new Date(d * DAY + new Date().getTimezoneOffset() * 6e4 + DAY / 2), dd = dt.getDate(); if (![1, 8, 15, 22].includes(dd)) continue; const m = dt.getMonth() + 1; const t = mk('text', { x: x(d), y: H - 6, class: 'hxlabel' }); t.textContent = dd === 1 ? (m === 1 ? `${String(dt.getFullYear()).slice(2)}年` : `${m}月`) : `${m}/${dd}`; parts.push(t); }
    // 曲线和下面一层淡色（热度：没发视频的那几天断开）
    let path = '', area = '', run = [];
    const flush = () => { if (run.length > 1) { path += 'M' + run.map(p => `${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join('L'); area += `M${x(run[0].d).toFixed(1)},${y(0)}L` + run.map(p => `${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join('L') + `L${x(run.at(-1).d).toFixed(1)},${y(0)}Z`; } run = []; };
    for (const p of vis) { if (p.v != null || gapless) { if (run.length && p.d - run.at(-1).d > join + 1) flush(); run.push({ d: p.d, v: p.v || 0 }); } } flush();
    parts.push(mk('path', { d: area, class: 'harea' }), mk('path', { d: path, class: 'hline' }));
    const cursor = mk('line', { y1: pad.t, y2: H - pad.b, class: 'hcursor', visibility: 'hidden' }), dotEl = mk('circle', { r: 3, class: 'hdot', visibility: 'hidden' });
    parts.push(cursor, dotEl);
    svg.replaceChildren(...parts);
    svg.onpointermove = e => {
      if (dragging) return;
      const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W, d = Math.round(start + (px - pad.l) / (W - pad.l - pad.r) * (end - start)), p = at(d);   // 按日期直接取，不逐个找
      if (!p || d < start || d > end) { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); dotEl.setAttribute('visibility', 'hidden'); return; }
      const dt = new Date(d * DAY + new Date().getTimezoneOffset() * 6e4 + DAY / 2);
      cursor.setAttribute('x1', x(d)); cursor.setAttribute('x2', x(d)); cursor.setAttribute('visibility', 'visible');
      if (p.v != null) { dotEl.setAttribute('cx', x(d)); dotEl.setAttribute('cy', y(p.v)); dotEl.setAttribute('visibility', 'visible'); } else dotEl.setAttribute('visibility', 'hidden');
      tip.textContent = `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日　${tipText(p)}`;
      tip.hidden = false; tip.style.left = `${Math.min(r.width - 10, Math.max(10, e.clientX - r.left))}px`;
    };
    svg.onpointerleave = () => { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); dotEl.setAttribute('visibility', 'hidden'); };
  }
  TRENDS.add(draw);
  // 左右拖：按住往右拖看更早的；几张图一起动
  let dragging = null;
  const clampEnd = v => Math.round(Math.min(last, Math.max(first + Math.min(span, last - first), v)));
  svg.onpointerdown = e => { dragging = { x: e.clientX, end: heatEnd }; svg.setPointerCapture(e.pointerId); tip.hidden = true; svg.classList.add('grab'); };
  svg.addEventListener('pointerup', () => { dragging = null; svg.classList.remove('grab'); });
  svg.addEventListener('pointercancel', () => { dragging = null; svg.classList.remove('grab'); });
  svg.addEventListener('pointermove', e => { if (!dragging) return; const r = svg.getBoundingClientRect(), days = (e.clientX - dragging.x) / r.width * span * (W / (W - pad.l - pad.r)); heatEnd = clampEnd(dragging.end - days); redrawTrends(); });
  svg.addEventListener('wheel', e => { if (Math.abs(e.deltaX) < Math.abs(e.deltaY)) return; e.preventDefault(); heatEnd = clampEnd(heatEnd + e.deltaX / 3); redrawTrends(); }, { passive: false });
  svg.ondblclick = () => { heatEnd = last; redrawTrends(); };
  draw();
  box.replaceChildren(head, wrap);
  return () => { TRENDS.delete(draw); };
}

// 右栏滚动时，滚动条旁边浮出一个小标签写着现在滚到哪天发的视频；位置跟着滚动条走，停下一秒后淡出
function scrollDate(col) {
  const tag = document.querySelector('.scrolldate') || document.body.appendChild(Object.assign(el('div', 'scrolldate'), { hidden: true }));   // 整页只用一个
  let timer = null;
  col.addEventListener('scroll', () => {
    const top = col.getBoundingClientRect().top, card = [...col.querySelectorAll('.vcard')].find(c => c.getBoundingClientRect().bottom > top + 8);
    if (!card) return;
    const d = new Date(Number(card.dataset.at)), r = col.getBoundingClientRect(), frac = col.scrollTop / Math.max(1, col.scrollHeight - col.clientHeight);
    tag.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
    tag.style.top = `${r.top + 12 + frac * (r.height - 48)}px`; tag.style.right = `${innerWidth - r.right + 18}px`;
    tag.hidden = false; tag.classList.remove('fade');
    clearTimeout(timer); timer = setTimeout(() => { tag.classList.add('fade'); setTimeout(() => { if (tag.classList.contains('fade')) tag.hidden = true; }, 300); }, 1000);
  }, { passive: true });
}
