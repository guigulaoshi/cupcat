// 剪辑页：左栏是一条一条的视频（GET /api/edit/sessions，一页一页取，滑到底再取下一页），选中哪条，中间就是它的 Agent 的终端、右边是它的审片页。
// 清单列什么见 edit-projects.mjs：正在剪的在前，已经发布的在后。
// 中间是 Agent 的终端（地址由服务端现查了跳过去 /edit/term），右边是精简版 FableCut（/edit/cut/，见 edit-cut.mjs）；这一页只管清单、新开和三栏的宽度。
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const KEY = 'cupcat-edit-session';
let pick = (() => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } })();
// 以前记下的要是旧式的编号（清单改过规则），就当没选过
if (!/^[pv]:/.test(pick)) pick = '';
let items = [], next = 0, loading = false, naming = false;
// listed：清单读到过一次；还没读到时清单位置转圈，头一次就读失败写「没连上」（不先画成空清单）
let listed = false, listFailed = false;
const spinner = (inline = false) => { const d = el(inline ? 'span' : 'div', inline ? 'cb-loading inline' : 'cb-loading cb-pane'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
const failBox = retry => { const d = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = retry; d.append(el('span', '', '没连上'), b); return d; };
// 每条的 Agent 在干嘛（/api/edit/phases，见 platform/agent/phase.mjs）：在干活的整条底色流动；在等别的东西（上传、后台任务、定时）右边一个空心圈；
// 在等你（问了问题、要你批准，或者干完了你还没看过）右边一个实心黄点；干完了你也看过了，什么都不标。
// 看过到哪儿记的是终端服务给的那个时间（out），不和本机时钟比；选中的那条一直算看着
const SEEN_KEY = 'cupcat-edit-seen';
const seen = (() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch { return {}; } })();
function look(id) { const out = Math.max(items.find(x => x.id === id)?.out || 0, phases[id]?.out || 0); if (out && out !== seen[id]) { seen[id] = out; try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* 存不了就只管这一次 */ } } }
const tone = () => (document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light');
const list = $('editlist');

// 中间那一栏：Agent 的终端（跑在终端服务的会话里）。点开过的每一条各留一个框，换一条只是换哪一个露在上面。
// 终端的框点了才建，建了就留着；最多留 MAX_FRAMES 条，再多撤掉最久没看的——它的会话还在终端服务里跑着，再点开只是重新接上。
const MAX_FRAMES = 6, panes = new Map();
// 中栏顶上一条：选中的这条视频叫什么；点它展开这一条的本地目录、占多大、接的哪段 Agent 对话（/api/edit/info）
const midTitle = el('h2', 'midtitle'), midBar = el('div', 'midbar'), midBtn = el('button', 'midbtn'), midInfo = el('dl', 'midinfo'), emptyPane = el('p', 'editempty', '还没有视频项目');
midBtn.type = 'button'; midBtn.setAttribute('aria-expanded', 'false'); midBtn.append(midTitle, el('span', 'chev', '›'));
midBar.hidden = true;
midInfo.hidden = true;
emptyPane.hidden = true;
midBar.append(midBtn);
// 这一段对话用哪个模型、强度：用户只选模型，底下哪家的 Agent 来跑由服务定（edit/agent-handoff.mjs 的 catalog）。
// 选的按钮在对话页输入框下面（对话页在终端服务那边），两边经 postMessage 说：这边给 { cupcat: 'tune', models, agent, model, effort }，
// 那边选了回 { cupcat: 'pick', agent, model, effort }；这边交给 /api/edit/model（换了一家的由服务交接），再把框换新的
let tuneNow = null;
$('editterm').append(midBar, midInfo, emptyPane);
const fmtSize = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : '0');
let infoFor = '';
async function fillInfo() {
  const id = pick;
  { const dd = el('dd'); dd.append(spinner(true)); midInfo.replaceChildren(el('dt', '', '本地目录'), dd); }
  let j = null; try { const r = await fetch(`/api/edit/info?id=${encodeURIComponent(id)}`); if (r.ok) j = await r.json(); } catch { /* 服务在重启 */ }
  if (id !== pick || midInfo.hidden) return;
  if (!j) { midInfo.replaceChildren(el('dt', '', '本地目录'), el('dd', '', '读不到')); return; }
  const rows = [['本地目录', j.dir || '本地已清理'], ...(j.dir ? [['占用', fmtSize(j.size)]] : []), ['Agent 会话', j.session || '还没有']];
  midInfo.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', k === '本地目录' && j.dir || k === 'Agent 会话' && j.session ? 'sel' : '', v)]));
}
const setInfo = open => { midInfo.hidden = !open; midBtn.setAttribute('aria-expanded', String(open)); if (open) void fillInfo(); };
midBtn.onclick = () => setInfo(midInfo.hidden);
// 终端框：换了白色 / 深色就重开一次（会话不受影响）
function termOf(f, id) {
  if (f.term && f.tone !== tone()) { f.term.remove(); f.term = null; }
  if (!f.term) {
    const frame = el('iframe', 'term'); frame.setAttribute('aria-label', '终端'); frame.src = `/edit/term?${new URLSearchParams({ id, tone: tone() })}`;
    frame.toggleAttribute('data-off', true);
    frame.addEventListener('load', () => { if (pick === id) tellChat(); });
    $('editterm').append(frame);
    f.term = frame; f.tone = tone();
  }
  return f.term;
}
// 给这一条备好它的位置（终端框露出来时才建）
function ensureFrame(id) {
  let f = panes.get(id);
  if (!f) { f = { term: null, tone: tone(), at: 0 }; panes.set(id, f); }
  while (panes.size > MAX_FRAMES) { const oldest = [...panes].filter(([k]) => k !== id && k !== pick).sort((a, b) => a[1].at - b[1].at)[0][0]; dropPane(oldest); }
  return f;
}
function dropPane(id) { const f = panes.get(id); if (!f) return; f.term?.remove(); panes.delete(id); }
function hidePanes(except) { for (const [k, x] of panes) if (k !== except) x.term?.toggleAttribute('data-off', true); }
function termFrame(id) {
  const f = ensureFrame(id);
  f.at = Date.now();
  hidePanes(id);
  termOf(f, id).toggleAttribute('data-off', false);
  revivePane.hidden = true;
  return f;
}
// 这一条没有可接的会话（Claude 应用里、对话记录里都没认出来）：中间不开终端，放一个「复活」按钮。
// 点了由服务到全部对话记录里找做这个视频的那段（edit-projects.mjs 的 revive），找到就接着它聊，找不到就用设置里选的 Agent 新开。
// 本地已经清掉的（定时的、已发布的）算已归档：中间只写「已归档」和「复活」，不露以前的对话；点了复活才接上
const revivePane = el('div', 'revive'), reviveNote = el('p', 'revnote', '已归档'), reviveBtn = el('button', '', '复活');
reviveBtn.type = 'button'; revivePane.hidden = true; reviveNote.hidden = true; revivePane.append(reviveNote, reviveBtn); $('editterm').append(revivePane);
const thawed = new Set();
reviveBtn.onclick = async () => {
  const id = pick, s = items.find(x => x.id === id);
  if (s && !s.local && s.live) { thawed.add(id); termFrame(id); focusTerm(); warm(); return; }
  reviveBtn.disabled = true; reviveBtn.setAttribute('aria-busy', 'true');
  const r = await fetch('/api/edit/revive', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id }) }).then(x => x.ok).catch(() => false);
  reviveBtn.disabled = false; reviveBtn.removeAttribute('aria-busy');
  if (!r) return;
  if (s) s.live = true;
  thawed.add(id);
  // 以前开着的空 shell 服务那边已经收掉了，这一条的终端框也换新的
  dropPane(id);
  if (pick === id) { termFrame(id); focusTerm(); }
};
function showRevive(archived) { hidePanes(''); reviveNote.hidden = !archived; revivePane.hidden = false; }
const archivedNow = id => { const s = items.find(x => x.id === id); return !!s && !s.local && !thawed.has(id); };
// 选中的那一条先把会话开起来（Agent 起来要几秒），说第一句话时不用等；这段对话正在 Claude 应用里开着的不抢，等说话时再问
const opened = new Set();
function warm() {
  const s = items.find(x => x.id === pick);
  if (!s || !s.live || opened.has(pick) || covered || archivedNow(pick)) return;
  opened.add(pick);
  fetch('/api/edit/open', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id: pick }) }).catch(() => {});
}
// 右栏：几个定死的标签（剪辑、录像、文件；没有项目目录的是剪辑、发布，见 subapps.js）。不能关、不能拖。
// 剪辑有几个版本（中文版、双语版……）时标签上写着看的哪个，点它换。看哪个标签、哪个版本，每一条各记在本机（TKEY）。
// 每个标签一个框，换标签不重开。在自媒体应用里框不放在这一页里：由应用另开网页框盖在右栏的位置上（app/review.mjs），各自一个进程——
// 编辑器加载完还要忙好几秒，放在框里会把这一页（清单、终端）一起卡住。这一页只告诉应用露出哪一个、右栏在哪儿；浏览器里还是用框。
const paneShell = window.webkit?.messageHandlers?.editpane;
const viewRect = () => { const r = $('vstage').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
const lift = on => paneShell?.postMessage({ op: 'lift', on, rect: viewRect() });
if (paneShell) {
  new ResizeObserver(() => paneShell.postMessage({ op: 'rect', rect: viewRect() })).observe($('vstage'));
  // 设置弹窗开着的时候让原生的框收到后面去，不然挡住弹窗
  const gear = $('gear');
  if (gear) new MutationObserver(() => lift(gear.getAttribute('aria-expanded') !== 'true')).observe(gear, { attributes: true, attributeFilter: ['aria-expanded'] });
}
const { catalog } = window.CupcatSubapps;
const TKEY = 'cupcat-edit-tabs', ctxCache = new Map();
const tabState = (() => { try { return JSON.parse(localStorage.getItem(TKEY) || '{}') || {}; } catch { return {}; } })();
const saveTabs = () => { try { localStorage.setItem(TKEY, JSON.stringify(tabState)); } catch { /* 存不了就只管这一次 */ } };
// 以前记的「看哪个版本」（cupcat-edit-variant）接着用
const oldPick = (() => { try { return JSON.parse(localStorage.getItem('cupcat-edit-variant') || '{}') || {}; } catch { return {}; } })();
// 这一条视频的情况：本机有项目目录的，剪辑是时间轴工程（一个版本一个工程，项目的 project/剪辑.otio 等）；没有目录的是剪辑后台里的几个版本（FableCut）。
// 一分钟后重新问（Agent 可能加了版本、预览页）
async function contextOf(id) {
  if (ctxCache.has(id)) return ctxCache.get(id);
  // 没连上的不记着：下次再问
  let failed = false;
  const q = `id=${encodeURIComponent(id)}`, get = u => fetch(u).then(r => { if (r.status >= 500) failed = true; return r.ok ? r.json() : null; }).catch(() => { failed = true; return null; });
  const local = !!items.find(s => s.id === id)?.local;
  const b = local ? await get(`/api/edit/engine?${q}`) : null;
  const v = b ? null : await get(`/edit/cut/api/variants?${q}`);
  let versions = [], def = '';
  if (b) versions = (b.versions?.length ? b.versions : [{ label: '剪辑', url: b.url, file: b.file }]).map(it => ({ key: `bee:${it.file.split('/').pop()}`, label: it.label, src: it.url }));
  else if (v) {
    const list = v.variants || [];
    versions = list.length ? list.map(it => ({ key: `v:${it.id}`, label: it.label, src: `/edit/cut/?${q}&variant=${encodeURIComponent(it.id)}` })) : [{ key: 'v:', label: '视频', src: `/edit/cut/?${q}` }];
    if (v.default) def = `v:${v.default}`;
  }
  const ctx = { q, local, versions, def: def || versions[0]?.key || '' };
  if (!failed) { ctxCache.set(id, ctx); setTimeout(() => ctxCache.delete(id), 60000); }
  return ctx;
}
// 这一条看哪个标签、哪个版本：第一次看「剪辑」
function stateOf(id) {
  let s = tabState[id];
  if (!s) {
    s = { on: 'cut', ver: '' };
    const old = oldPick[id];
    if (/^(bee|v):/.test(old || '')) s.ver = old;
    tabState[id] = s; saveTabs();
  }
  return s;
}
const verOf = (ctx, s) => ctx.versions.find(v => v.key === s.ver) || ctx.versions.find(v => v.key === ctx.def) || ctx.versions[0];
// 一个标签在应用里（或框里）认的名字：剪辑一个版本一个（换版本不重开），别的一个标签一个
const frameKey = (id, app, ctx, s) => `${id}|${app.versions ? verOf(ctx, s).key : app.key}`;
// 在录的框（应用每两秒报一次，app/review.mjs）：标签上亮红点
let busyFrames = new Set();
const keyOfFrame = rest => (/^(bee|v):/.test(rest) ? 'cut' : rest);
const busyTab = (id, key) => [...busyFrames].some(k => k.startsWith(`${id}|`) && keyOfFrame(k.slice(id.length + 1)) === key);
window.cupcatPaneBusy = list => { busyFrames = new Set(list || []); markBusy(); };
function markBusy() {
  for (const t of $('vtabs').querySelectorAll('.vtab')) t.toggleAttribute('data-busy', busyTab(pick, t.dataset.key));
}
const menu = el('div', 'vmenu'); menu.setAttribute('role', 'menu'); menu.hidden = true; $('editview').append(menu);
async function drawPane(id) {
  const ctx = await contextOf(id);
  if (id !== pick) return;
  const apps = catalog(ctx), s = stateOf(id);
  if (!apps.length) { blankView(); return; }
  const app = apps.find(a => a.key === s.on) || apps[0];
  drawTabs(id, ctx, s, apps, app.key);
  $('vstage').toggleAttribute('data-blank', false);
  showFrame(frameKey(id, app, ctx, s), app.src(ctx, app.versions ? verOf(ctx, s) : null), app.name, !!app.reopen);
}
function showTab(id, key) { const s = tabState[id]; if (!s) return; s.on = key; saveTabs(); closeMenu(); void drawPane(id); }
// 应用要关的框说没存上、或退出时有在录的：切到那个标签给人看
window.cupcatTabRefused = frame => {
  const id = frame.slice(0, frame.indexOf('|')), s = tabState[id];
  if (!s) return;
  s.on = keyOfFrame(frame.slice(id.length + 1)); saveTabs();
  if (id === pick) void drawPane(id);
};
function drawTabs(id, ctx, s, apps, on) {
  const bar = $('vtabs');
  bar.hidden = false;
  bar.replaceChildren(...apps.map(app => {
    const t = el('div', 'vtab'); t.dataset.key = app.key; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(app.key === on));
    const b = el('button', 'vlabel', app.name); b.type = 'button'; b.onclick = () => showTab(id, app.key);
    t.append(b);
    // 剪辑有几个版本：标签上写着看的哪个，点它换
    if (app.versions && ctx.versions.length > 1) {
      const v = el('button', 'vver', verOf(ctx, s).label); v.type = 'button';
      v.setAttribute('aria-haspopup', 'menu'); v.setAttribute('aria-expanded', 'false');
      v.onclick = () => { if (app.key !== on) showTab(id, app.key); openMenu(id, ctx, s, v); };
      t.append(v);
    }
    return t;
  }));
  markBusy();
}
// 换版本的小菜单：开着时让应用把框收下去（不然盖住菜单）
function openMenu(id, ctx, s, anchor) {
  const now = verOf(ctx, s);
  menu.replaceChildren(...ctx.versions.map(v => {
    const b = el('button', '', v.label); b.type = 'button'; b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(v.key === now.key));
    b.onclick = () => { s.ver = v.key; showTab(id, 'cut'); };
    return b;
  }));
  const a = anchor.getBoundingClientRect(), box = $('editview').getBoundingClientRect();
  menu.style.left = `${a.left - box.left}px`; menu.style.top = `${a.bottom - box.top + 4}px`;
  menu.hidden = false; anchor.setAttribute('aria-expanded', 'true'); lift(false);
  menu.querySelector('[aria-checked="true"]')?.focus();
}
function closeMenu() {
  if (menu.hidden) return;
  menu.hidden = true; lift(true);
  $('vtabs').querySelector('.vver[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
}
document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest?.('.vver')) closeMenu(); });
menu.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeMenu(); } });
const MAX_VIEWS = 6, views = new Map();
// 右栏露出来的那个还没加载完时转圈（应用里由 app/review.mjs 告诉，浏览器里看框的 load）
const paneLoading = on => $('vstage').toggleAttribute('data-loading', !!on);
window.cupcatPaneLoading = paneLoading;
function blankView() {
  $('vtabs').hidden = true; $('vstage').toggleAttribute('data-blank', true); paneLoading(false); closeMenu();
  if (paneShell) { paneShell.postMessage({ op: 'none', rect: viewRect() }); return; }
  for (const [, x] of views) { x.el.toggleAttribute('data-off', true); pauseFrame(x.el); }
}
const RECORDER = `http://127.0.0.1:${window.__recorderPort || 64979}`;
// 切走的框立刻睡下（停播、放掉连接），露出来的叫醒；应用里由应用做（app/review.mjs）。别的来源的（录像，本机另一个端口）调不到，发消息叫它
const pauseFrame = f => { try { const w = f.contentWindow; (w.cupcatSleep || w.cupcatPause || (() => w.document.querySelectorAll('video, audio').forEach(m => m.pause())))(); } catch { f.contentWindow?.postMessage({ type: 'vibecut-recorder-sleep' }, '*'); } };
const wakeFrame = f => { try { f.contentWindow.cupcatWake?.(); } catch { f.contentWindow?.postMessage({ type: 'vibecut-recorder-wake' }, '*'); } };
// 外壳切走或切回整个「剪辑」页时（{ catbox: 'shown', on }），把里面当前露着的子框一并睡下或叫醒，避免后台一直占着麦克风、摄像头或预览连接
let shellShown = true;
window.addEventListener('message', e => {
  if (paneShell || e.data?.catbox !== 'shown' || typeof e.data.on !== 'boolean' || e.data.on === shellShown) return;
  shellShown = e.data.on;
  for (const [, x] of views) {
    if (x.el.hasAttribute('data-off')) continue;
    if (shellShown) { wakeFrame(x.el); if (x.loaded) paneLoading(false); }
    else pauseFrame(x.el);
  }
});
// 浏览器里录像在别的来源的框里：它自己报在不在录（vibecut-recorder-state），记进 busyFrames，在录的不关、不挤、不重开
window.addEventListener('message', e => {
  if (paneShell || e.origin !== RECORDER || e.data?.type !== 'vibecut-recorder-state') return;
  const hit = [...views].find(([, x]) => x.el.contentWindow === e.source);
  if (!hit) return;
  if (e.data.busy) busyFrames.add(hit[0]); else busyFrames.delete(hit[0]);
  markBusy();
});
window.addEventListener('cupcatlang', e => {
  const l = e.detail;
  if (l !== 'en' && l !== 'zh') return;
  for (const [, x] of views) { try { x.el.contentWindow?.postMessage({ catbox: 'lang', lang: l }, '*'); } catch {} }
});
function showFrame(key, url, label, reopen) {
  const langParam = window.cupcatLang?.() === 'en' ? '&lang=en' : '';
  const src = `${url}${url.includes('?') ? '&' : '?'}tone=${tone()}${langParam}`;
  if (paneShell) { paneShell.postMessage({ op: 'show', id: key, url: new URL(src, location.href).href, rect: viewRect(), reopen }); return; }
  let f = views.get(key);
  // 换了白色 / 深色的、要重开的（换回来时）：没在录就重新开
  if (f && !busyFrames.has(key) && (f.tone !== tone() || (reopen && f.el.hasAttribute('data-off')))) { f.el.remove(); views.delete(key); f = null; }
  if (!f) {
    const frame = el('iframe', 'view'); frame.setAttribute('aria-label', label); frame.src = `${src}&embed=1&parent=${encodeURIComponent(location.origin)}`;
    frame.allow = `microphone 'src' ${RECORDER}; camera 'src' ${RECORDER}`;
    const it = { el: frame, tone: tone(), loaded: false };
    // 加载完时已经切走了的（睡下时页面还没起来）再叫一次睡下；仍是当前框时清掉加载转圈
    frame.addEventListener('load', () => { it.loaded = true; if (!frame.hasAttribute('data-off')) paneLoading(false); if (frame.hasAttribute('data-off') || !shellShown) pauseFrame(frame); }, { once: true });
    $('vstage').append(frame);
    f = it; views.set(key, f);
  }
  f.at = Date.now(); paneLoading(!f.loaded);
  for (const [k, x] of views) { const off = k !== key, was = x.el.hasAttribute('data-off'); x.el.toggleAttribute('data-off', off); if (off || !shellShown) pauseFrame(x.el); else if (was) wakeFrame(x.el); }
  for (const [k] of [...views].filter(([k]) => k !== key && !busyFrames.has(k)).sort((a, b) => a[1].at - b[1].at)) { if (views.size <= MAX_VIEWS) break; views.get(k).el.remove(); views.delete(k); }
}
async function loadAgent(id) {
  const j = await fetch(`/api/edit/model?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (id !== pick || !Array.isArray(j?.models)) return;
  tuneNow = j;
  tellChat();
}
// 告诉对话页能选的和现在用的，再查这个模型还剩多少额度一并告诉它（额度查得慢，后到）
const tellChat = () => { const j = tuneNow; if (!j) return; panes.get(pick)?.term?.contentWindow?.postMessage({ cupcat: 'tune', models: j.models, tunes: j.tunes || {}, agent: j.agent, model: j.model, effort: j.effort }, '*'); void tellUsage(); };
let usageAt = 0;
async function tellUsage() {
  const j = tuneNow, id = pick;
  if (!j) return;
  usageAt = Date.now();
  const models = j.models.filter(m => m.agent === j.agent).map(m => m.model);
  const u = await fetch(`/api/edit/usage?agent=${encodeURIComponent(j.agent)}&model=${encodeURIComponent(j.model)}&models=${encodeURIComponent(models.join(','))}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (id !== pick || tuneNow !== j || !Array.isArray(u?.windows)) return;
  panes.get(pick)?.term?.contentWindow?.postMessage({ cupcat: 'usage', agent: j.agent, model: j.model, windows: u.windows, byModel: u.byModel || {} }, '*');
}
// 看着的时候过几分钟再查一次
setInterval(() => { if (!document.hidden && tuneNow && Date.now() - usageAt > 170000) void tellUsage(); }, 30000);
window.addEventListener('message', async e => {
  const d = e.data, j = tuneNow;
  // 对话里出了「换成 …」（可能是别的窗口换的）：重新取现在用的告诉对话页
  if (d?.cupcat === 'want-tune' && e.source === panes.get(pick)?.term?.contentWindow) { void loadAgent(pick); return; }
  if (d?.cupcat !== 'pick' || e.source !== panes.get(pick)?.term?.contentWindow || !j) return;
  const want = { agent: String(d.agent || ''), model: String(d.model || ''), effort: String(d.effort || '') };
  if (want.agent === j.agent && want.model === j.model && want.effort === j.effort) return;
  const id = pick;
  const r = await fetch('/api/edit/model', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, ...want }) }).then(x => x.json()).catch(() => null);
  // 同一个 Agent 里换的：对话当场换了，框不动，只更新下拉和额度
  if (r?.live) { if (pick === id) await loadAgent(id); return; }
  dropPane(id);
  if (pick === id) { termFrame(id); focusTerm(); await loadAgent(id); }
});
function open() {
  if (!pick) return;
  void loadAgent(pick);
  const s = items.find(x => x.id === pick);
  if (archivedNow(pick)) showRevive(true); else if (s && !s.live && !panes.has(pick)) showRevive(false); else termFrame(pick);
  // 已归档的右栏什么都不放
  if (s && !s.local) blankView(); else void drawPane(pick);
}
const focusTerm = () => panes.get(pick)?.term?.focus();
const choose = id => { look(pick); if (pick !== id) tuneNow = null; pick = id; look(id); try { localStorage.setItem(KEY, pick); } catch { /* 存不了就只管这一次 */ } draw(); open(); focusTerm(); warm(); };
const note = (what, data) => notes.push({ at: new Date().toISOString().slice(11, 23), what, ...data });

// 最上面一条「新开」：点了变成一个输入框，写上项目名回车就建
function fresh() {
  if (!naming) {
    const b = el('button', 'liveitem editem'); b.type = 'button';
    b.append(el('span', 'thumb letter', '＋'), el('span', 'name', '新开'));
    b.onclick = () => { naming = true; draw(); list.querySelector('input')?.focus(); };
    return b;
  }
  const form = el('form', 'editnew'), input = el('input');
  input.setAttribute('aria-label', '项目名'); input.placeholder = '项目名'; input.maxLength = 60; input.autocomplete = 'off';
  form.append(input);
  const stop = () => { naming = false; draw(); };
  input.onkeydown = e => { if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229)) stop(); };
  input.onblur = () => { if (!input.value.trim()) stop(); };
  let creating = false;
  form.onsubmit = async e => {
    e.preventDefault();
    if (creating) return;
    const name = input.value.trim(); if (!name) return;
    creating = true; input.disabled = true;
    try {
      const r = await fetch('/api/edit/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ name, from: pick }) }).then(x => x.json()).catch(() => ({}));
      if (!r.id) { input.setAttribute('aria-invalid', 'true'); return; }
      naming = false; await refresh(); choose(r.id);
    } finally { creating = false; input.disabled = false; }
  };
  return form;
}
function row(s) {
  const b = el('button', 'liveitem editem'); b.type = 'button'; b.setAttribute('aria-pressed', String(s.id === pick));
  // 小图：正在剪的用本地的，已经发布的用平台上的封面（和发布记录页一样经服务代取）；都没有的用名字的头一个字垫上
  const src = s.thumb ? `/api/edit/thumb?id=${encodeURIComponent(s.id)}` : s.cover ? `/api/accounts/cover?u=${encodeURIComponent(s.cover)}` : '';
  const pic = src ? el('img', 'thumb') : el('span', 'thumb letter', [...s.title][0] || '');
  if (src) { pic.alt = ''; pic.loading = 'lazy'; pic.src = src; }
  const name = el('span', 'name', s.title); name.setAttribute('translate', 'no');
  if (!src) pic.setAttribute('translate', 'no');
  b.append(pic, name);
  const st = phases[s.id], phase = shown(s.id);
  if (phase) b.dataset.phase = phase;
  if (st?.why) b.title = st.why;
  if (phase === 'ask' || phase === 'wait') b.append(el('i', phase === 'ask' ? 'on' : 'hold'));
  b.onclick = () => choose(s.id);
  if (s.local && s.id.startsWith('p:')) b.oncontextmenu = e => { e.preventDefault(); rowMenu(s, e.clientX, e.clientY); };
  return b;
}
// 本地项目右键：「删除」把项目目录挪进废纸篓（找得回来），清单里随即拿掉；删的是开着的那条就换到下一条
const rowMenuEl = el('div', 'vmenu rowmenu'); rowMenuEl.hidden = true; rowMenuEl.setAttribute('role', 'menu'); document.body.append(rowMenuEl);
const hideMenu = () => { rowMenuEl.hidden = true; };
addEventListener('pointerdown', e => { if (!rowMenuEl.contains(e.target)) hideMenu(); }, true);
addEventListener('blur', hideMenu);
function rowMenu(s, x, y) {
  const del = el('button', '', '删除'); del.type = 'button'; del.setAttribute('role', 'menuitem');
  del.onclick = async () => {
    hideMenu();
    const r = await fetch('/api/edit/sessions/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id: s.id }) }).then(x => x.json()).catch(() => ({ error: '删不了' }));
    if (r.error) return;
    const at = items.findIndex(x => x.id === s.id);
    items = items.filter(x => x.id !== s.id);
    dropPane(s.id);
    if (pick === s.id) { const n = items[Math.min(at, items.length - 1)]; if (n) choose(n.id); else { pick = ''; tuneNow = null; hidePanes(''); revivePane.hidden = true; blankView(); draw(); } } else draw();
    await refresh();
  };
  rowMenuEl.replaceChildren(del);
  rowMenuEl.hidden = false;
  const r = rowMenuEl.getBoundingClientRect();
  rowMenuEl.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`; rowMenuEl.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  del.focus();
}
// 已经发布的默认收起：正在做的（本地还在的，包括定好时还没发的）一直列着，下面一个「已发布」，点了才展开；选中的是已发布的那条就展开
// 分段：草稿（还在做的）→ 定时（定好时还没发的）→ 已发布（收着，点标题才展开）；每段上面一道分隔线和段名
let showPub = false;
function section(text, fold) {
  const b = el(fold ? 'button' : 'div', 'edsec');
  b.append(el('span', '', text));
  if (fold) { b.type = 'button'; b.setAttribute('aria-expanded', String(showPub)); b.append(el('span', 'chev', '›')); b.onclick = () => { showPub = !showPub; draw(); fill(); }; }
  return b;
}
function replaceList(nodes) {
  if (naming && list.firstElementChild?.classList.contains('editnew')) {
    while (list.children.length > 1) list.lastElementChild.remove();
    list.append(...nodes);
  } else {
    list.replaceChildren(fresh(), ...nodes);
  }
}
function draw() {
  const at = list.scrollTop;
  if (items.find(x => x.id === pick)?.pub) showPub = true;
  const doing = items.filter(x => !x.pub && !x.scheduled && !x.publishing), publishing = items.filter(x => x.publishing), ahead = items.filter(x => !x.pub && x.scheduled), done = items.filter(x => x.pub);
  if (!listed) { replaceList([listFailed ? failBox(() => { listFailed = false; draw(); refresh(); }) : spinner()]); return; }
  replaceList([...(doing.length ? [section('草稿'), ...doing.map(row)] : []), ...(ahead.length ? [section('定时'), ...ahead.map(row)] : []), ...(publishing.length ? [section('发布中'), ...publishing.map(row)] : []), ...(done.length || next != null ? [section('已发布', true), ...(showPub ? done.map(row) : [])] : [])]);
  list.scrollTop = at;
  const current = items.find(x => x.id === pick);
  const name = current?.title || '';
  midBar.hidden = !current;
  emptyPane.hidden = !listed || !!current || items.length > 0;
  if (!current && !midInfo.hidden) setInfo(false);
  const renamed = midTitle.textContent !== name, switched = infoFor !== pick;
  if (renamed) { midTitle.setAttribute('translate', 'no'); midTitle.textContent = name; midTitle.title = name; }
  infoFor = pick;
  if (current && (renamed || switched) && !midInfo.hidden) void fillInfo();   // 两条同名时只看标题认不出换了
}
const get = async (offset, limit) => { try { const r = await fetch(`/api/edit/sessions?offset=${offset}&limit=${limit}`); return r.ok ? await r.json() : null; } catch { return null; } };
// 滑到底再取下一页；这一页取完还没铺满就接着取
async function more() {
  if (loading || next == null) return;
  loading = true;
  const j = await get(next, 30);
  loading = false;
  if (!j) return;
  items.push(...(j.sessions || []).filter(s => !items.some(x => x.id === s.id))); next = j.next; listed = true; listFailed = false;
  draw(); fill();
}
const fill = () => { if (next != null && (showPub || !items.some(x => x.pub)) && list.scrollTop + list.clientHeight > list.scrollHeight - 240) more(); };
list.addEventListener('scroll', fill, { passive: true });
// 重新取已经看到的那一段（最多 200 条）：名字、先后、哪条开着变了才重画
let sig = '', phases = {};
// 这一条左边画成哪样：干完了的看你看没看过，没看过的也是在等你
const shown = id => { const st = phases[id]; return st?.phase === 'done' ? (id !== pick && st.out > (seen[id] || 0) ? 'ask' : '') : st?.phase || ''; };
// 清单要不要重画：只看画出来的样子变没变（终端每出一个字时间都变，不能拿它比，不然一直重画、流光一直从头扫）
const drawn = () => JSON.stringify([items.map(x => [x.id, x.title, x.thumb, x.cover, x.pub, x.scheduled, x.publishing]), pick, naming, listed, listFailed, Object.keys(phases).sort().map(id => [id, shown(id), phases[id].why])]);
// 各条在干嘛问得勤一些（只问开着终端的那几条，服务那边记录没变就不重读）
let pollSent = 0, pollSeen = 0, listSent = 0, listSeen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
async function poll() {
  const n = ++pollSent, j = await fetch('/api/edit/phases').then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (!j || n < pollSeen) return;
  pollSeen = n; phases = j.phases || {};
  if (!covered) look(pick);
  const now = drawn();
  if (now !== sig) { sig = now; draw(); }
}
async function refresh() {
  const n = ++listSent, had = Math.min(200, Math.max(30, items.length)), j = await get(0, had);
  if (!j) { if (!listed) { listFailed = true; draw(); } return; }
  if (n < listSeen) return;
  listSeen = n; listed = true; listFailed = false;
  const head = j.sessions || [];
  items = items.length > head.length && j.next != null ? [...head, ...items.slice(had).filter(s => !head.some(x => x.id === s.id))] : head;
  if (items.length <= head.length) next = j.next;
  if (!pick && items[0]) pick = items[0].id;
  if (!covered) look(pick);
  const now = drawn();
  if (now !== sig) { sig = now; draw(); }
  open(); fill(); warm();
}
// 在 Mac 应用里这一页开了就一直留着：垫在底下时不取数，换回来看一眼清单变了没有
let covered = false;
window.cupcatCovered = () => { covered = true; paneShell?.postMessage({ op: 'pause' }); for (const [, x] of views) pauseFrame(x.el); };
window.cupcatShown = () => { covered = false; paneShell?.postMessage({ op: 'wake' }); refresh(); poll(); focusTerm(); };
// 别的页让应用跳过来时点名要开哪一项（直播记录的「剪这条」开的项目）：刷一遍清单再选中它
window.cupcatOpenItem = async id => { covered = false; await refresh(); if (items.some(x => x.id === id)) choose(id); };
setInterval(() => { if (!covered && !document.hidden && !naming) refresh(); }, 20000);
setInterval(() => { if (!covered && !document.hidden && !naming) poll(); }, 3000);
// 换白色 / 深色：两个框跟着换
new MutationObserver(open).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
refresh(); poll();

// 两条分隔线能拖：左栏 140–360、中栏 320–1200，松手记在这个应用里，双击回默认，聚焦后左右方向键也能调（写法照 lives.js）
const COLS = { left: { css: '--eleft', key: 'cupcat-edit-left', min: 140, max: 360, el: () => $('editlist') }, mid: { css: '--emid', key: 'cupcat-edit-mid', min: 320, max: 1200, el: () => $('editterm') } };
const setCol = (c, px) => { if (px) document.documentElement.style.setProperty(c.css, `${px}px`); else document.documentElement.style.removeProperty(c.css); try { if (px) localStorage.setItem(c.key, String(px)); else localStorage.removeItem(c.key); } catch { /* 同上 */ } };
for (const c of Object.values(COLS)) { try { const w = Number(localStorage.getItem(c.key)); if (w >= c.min && w <= c.max) document.documentElement.style.setProperty(c.css, `${w}px`); } catch { /* 同上 */ } }
for (const bar of document.querySelectorAll('.lsplit')) {
  const c = COLS[bar.dataset.col], main = bar.parentElement, fit = w => Math.round(Math.max(c.min, Math.min(c.max, w))), width = () => c.el().getBoundingClientRect().width;
  bar.onpointerdown = e => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = width(); bar.classList.add('dragging'); main.classList.add('dragging'); lift(false);
    bar.onpointermove = m => document.documentElement.style.setProperty(c.css, `${fit(w0 + m.clientX - x0)}px`);
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null; bar.classList.remove('dragging'); main.classList.remove('dragging'); setCol(c, fit(width())); lift(true); };
  };
  bar.ondblclick = () => setCol(c, 0);
  bar.onkeydown = e => { const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0; if (!step) return; e.preventDefault(); setCol(c, fit(width() + step)); };
}
