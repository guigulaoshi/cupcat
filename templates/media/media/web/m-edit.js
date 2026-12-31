// 剪辑的手机版（m-edit.html，phone.mjs）：和电脑上的剪辑页（edit.js）同一套接口。
// 清单：GET /api/edit/sessions，一页一页取；最上面「新开」。点开一条：对话（电脑上这一条的终端会话，经局域网入口的 /term/ 转过来，term.js 的手机模式）、
// 预览（和电脑剪辑页右栏一样的标签：视频的几个版本、Agent 加的、发布）、素材（项目里的文件，能看、能下载；上传、录音都存进项目的 sources/）。
// 改名前存的界面设置（键名以 hive 开头）换成 cupcat 开头的新键名，换过就删旧的
try { for (const k of Object.keys(localStorage)) if (/^hive[-._]/.test(k)) { const n = `cupcat${k.slice(4)}`; if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k)); localStorage.removeItem(k); } } catch { /* 读不了 localStorage 就算了 */ }
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) });
const getJson = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不了就只管这一次 */ } } };

// 白色 / 深色：设置里换（settings.js 调 window.setTone），记在这部手机上；没选过跟手机系统走
const applyTone = t => { document.documentElement.dataset.mode = t; document.querySelector('meta[name="theme-color"]').content = t === 'dark' ? '#16171c' : '#ffffff'; };
window.setTone = t => { store.set('cupcat-m-tone', t); applyTone(t); reframe(); };
window.addEventListener('message', e => { if (e.data?.catbox === 'tone' && (e.data.tone === 'dark' || e.data.tone === 'light')) { applyTone(e.data.tone); reframe(); } });
applyTone(store.get('cupcat-m-tone', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
const tone = () => document.documentElement.dataset.mode;

let items = [], next = 0, loading = false, naming = false, pick = '', tab = store.get('cupcat-m-tab', 'talk');
const seen = store.get('cupcat-m-seen', {});
const look = id => { const s = items.find(x => x.id === id); if (s?.out && s.out !== seen[id]) { seen[id] = s.out; store.set('cupcat-m-seen', seen); } };
const list = $('list');

// —— 清单 ——
function fresh() {
  if (!naming) {
    const b = el('button', 'item fresh'); b.type = 'button';
    b.append(el('span', 'thumb letter', '＋'), el('span', 'name', '新开'));
    b.onclick = () => { naming = true; draw(); list.querySelector('input')?.focus(); };
    return b;
  }
  const form = el('form', 'newform'), input = el('input');
  input.setAttribute('aria-label', '项目名'); input.placeholder = '项目名'; input.maxLength = 60; input.autocomplete = 'off'; input.enterKeyHint = 'go';
  form.append(input);
  input.onblur = () => { if (!input.value.trim()) { naming = false; draw(); } };
  form.onsubmit = async e => {
    e.preventDefault();
    const name = input.value.trim(); if (!name) return;
    const r = await post('/api/edit/sessions', { name }).then(x => x.json()).catch(() => ({}));
    if (!r.id) { input.setAttribute('aria-invalid', 'true'); return; }
    naming = false; await refresh(); openItem(r.id, 'files');
  };
  return form;
}
function row(s) {
  const b = el('button', 'item'); b.type = 'button';
  const src = s.thumb ? `/api/edit/thumb?id=${encodeURIComponent(s.id)}` : s.cover ? `/api/accounts/cover?u=${encodeURIComponent(s.cover)}` : '';
  const pic = src ? el('img', 'thumb') : el('span', 'thumb letter', [...s.title][0] || '');
  if (src) { pic.alt = ''; pic.loading = 'lazy'; pic.src = src; }
  const name = el('span', 'name', s.title); name.setAttribute('translate', 'no');
  if (!src) pic.setAttribute('translate', 'no');
  b.append(pic, name);
  if (s.on && s.out > (seen[s.id] || 0)) b.append(el('i', 'on'));
  b.onclick = () => openItem(s.id);
  return b;
}
// 分段：草稿（还在做的）→ 定时（定好时还没发的）→ 已发布（收着，点标题才展开）；每段上面一道分隔线和段名
let sig = '', showPub = false;
// listed：清单读到过一次；还没读到时清单位置转圈，头一次就读失败写「没连上」加「重试」（不先画成空清单）
let listed = false, listFailed = false;
const spinner = (kind = '') => { const d = el('div', `cb-loading ${kind}`.trim()); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
const failBox = retry => { const d = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = retry; d.append(el('span', '', '没连上'), b); return d; };
function section(text, fold) {
  const b = el(fold ? 'button' : 'div', 'msec');
  b.append(el('span', '', text));
  if (fold) { b.type = 'button'; b.setAttribute('aria-expanded', String(showPub)); b.append(el('span', 'chev', '›')); b.onclick = () => { showPub = !showPub; draw(); fill(); }; }
  return b;
}
function replaceList(nodes) {
  if (naming && list.firstElementChild?.classList.contains('newform')) {
    while (list.children.length > 1) list.lastElementChild.remove();
    list.append(...nodes);
  } else {
    list.replaceChildren(fresh(), ...nodes);
  }
}
function draw() {
  const now = JSON.stringify([items, naming, seen, showPub, listed, listFailed]);
  if (now === sig) return;
  sig = now;
  const at = list.scrollTop;
  if (!listed) { replaceList([listFailed ? failBox(() => { listFailed = false; draw(); refresh(); }) : spinner('cb-page')]); return; }
  const doing = items.filter(x => !x.pub && !x.scheduled && !x.publishing), publishing = items.filter(x => x.publishing), ahead = items.filter(x => !x.pub && x.scheduled), done = items.filter(x => x.pub);
  replaceList([...(doing.length ? [section('草稿'), ...doing.map(row)] : []), ...(ahead.length ? [section('定时'), ...ahead.map(row)] : []), ...(publishing.length ? [section('发布中'), ...publishing.map(row)] : []), ...(done.length || next != null ? [section('已发布', true), ...(showPub ? done.map(row) : [])] : [])]);
  list.scrollTop = at;
}
const page = (offset, limit) => getJson(`/api/edit/sessions?offset=${offset}&limit=${limit}`);
async function more() {
  if (loading || next == null) return;
  loading = true;
  const j = await page(next, 30);
  loading = false;
  if (!j) return;
  items.push(...(j.sessions || []).filter(s => !items.some(x => x.id === s.id))); next = j.next; listed = true; listFailed = false;
  draw(); fill();
}
const fill = () => { if (!list.hidden && next != null && (showPub || !items.some(x => x.pub)) && list.scrollTop + list.clientHeight > list.scrollHeight - 300) more(); };
list.addEventListener('scroll', fill, { passive: true });
let listSent = 0, listSeen = 0, fileSent = 0, fileSeen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
async function refresh() {
  const n = ++listSent, had = Math.min(200, Math.max(30, items.length)), j = await page(0, had);
  if (!j) { if (!listed) { listFailed = true; draw(); } return; }
  if (n < listSeen) return;
  listSeen = n; listed = true; listFailed = false;
  const head = j.sessions || [];
  items = items.length > head.length && j.next != null ? [...head, ...items.slice(had).filter(s => !head.some(x => x.id === s.id))] : head;
  if (items.length <= head.length) next = j.next;
  if (pick) look(pick);
  draw(); fill();
}
setInterval(() => { if (!document.hidden && !naming) refresh(); }, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !naming) refresh(); });

// —— 点开一条 ——
// 手机返回键回到清单（点开时记一笔历史）
const detailMeta = new Map();
async function resolveItem(id) {
  const found = items.find(x => x.id === id) || detailMeta.get(id);
  if (found) return found;
  const info = await getJson(`/api/edit/info?id=${encodeURIComponent(id)}`);
  if (!info) return null;
  const meta = { id, title: info.title || '', local: !!info.local };
  detailMeta.set(id, meta);
  return meta;
}
function openItem(id, want) {
  pick = id; look(id);
  if (want) tab = want;
  const s = items.find(x => x.id === id) || detailMeta.get(id);
  $('title').textContent = s?.title || ''; $('title').setAttribute('translate', 'no');
  $('back').hidden = false; list.hidden = true; $('detail').hidden = false;
  if (history.state?.id !== id) history.pushState({ id }, '', `#${encodeURIComponent(id)}`);
  if (!s) void resolveItem(id).then(m => { if (m && pick === id && !$('title').textContent) $('title').textContent = m.title || ''; });
  showTab();
}
function closeItem() {
  pauseAll();
  pick = ''; $('back').hidden = true; list.hidden = false; $('detail').hidden = true;
  $('title').removeAttribute('translate');
  $('title').replaceChildren(Object.assign(el('img', 'mark'), { src: '/icon.svg', alt: '' }), '剪辑');
  refresh();
}
$('back').onclick = () => history.back();
window.addEventListener('popstate', e => {
  // 看着大图时按返回：只关大图，还停在这一条
  if ($('viewer').open) { $('viewer').close(); if (pick) history.pushState({ id: pick }, '', `#${encodeURIComponent(pick)}`); return; }
  if (e.state?.id) openItem(e.state.id); else closeItem();
});

for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => { tab = b.dataset.tab; store.set('cupcat-m-tab', tab); showTab(); };
function showTab() {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const k of ['talk', 'view', 'files']) $(k).hidden = k !== tab;
  if (tab !== 'view') pauseAll();
  if (tab === 'talk') talk(); else if (tab === 'view') view(); else files();
}

// —— 对话：电脑上这一条的终端会话（终端服务经局域网入口的 /term/ 转过来）——
// 点开过的各留一个框（最多四个），切回来不重新接
let termPath = '';
const terms = new Map(), thawed = new Set();
async function talk() {
  const id = pick;
  // 不在已经读到的那几页里（刷新后直接开着旧的一条）：单问这一条在不在本地
  const s = items.find(x => x.id === id) || await getJson(`/api/edit/info?id=${encodeURIComponent(id)}`);
  if (id !== pick) return;
  agentLabel();
  // 本地已经清掉的（定时的、已发布的）算已归档：只写「已归档」和「复活」，不露以前的对话
  const archived = !!s && !s.local && !thawed.has(id);
  $('revive').querySelector('p').hidden = !archived;
  if (archived || (s && s.live === false && !terms.has(id))) { for (const [, f] of terms) f.el.toggleAttribute('data-off', true); $('revive').hidden = false; return; }
  $('revive').hidden = true;
  termPath ||= (await getJson('/api/phone/term'))?.path || '';
  if (!termPath || id !== pick) return;
  let f = terms.get(id);
  if (f && f.tone !== tone()) { f.el.remove(); terms.delete(id); f = null; }
  if (!f) {
    const frame = el('iframe'); frame.setAttribute('aria-label', '对话');
    frame.src = `${termPath}term?${new URLSearchParams({ id, tone: tone(), phone: '1' })}`;
    $('termbox').append(frame);
    f = { el: frame, tone: tone(), at: 0 }; terms.set(id, f);
  }
  f.at = Date.now();
  for (const [k, x] of terms) x.el.toggleAttribute('data-off', k !== id);
  while (terms.size > 4) { const old = [...terms].filter(([k]) => k !== id).sort((a, b) => a[1].at - b[1].at)[0][0]; terms.get(old).el.remove(); terms.delete(old); }
}
// 复活：到全部对话记录里找做这个视频的那段接着聊，找不到就用设置里选的 Agent 新开（edit-projects.mjs 的 revive）
$('revive').querySelector('button').onclick = async e => {
  const b = e.currentTarget, id = pick, it = items.find(x => x.id === id);
  if (it && !it.local && it.live) { thawed.add(id); talk(); return; }
  b.disabled = true;
  const ok = await post('/api/edit/revive', { id }).then(r => r.ok).catch(() => false);
  b.disabled = false;
  if (!ok) return;
  if (it) it.live = true;
  thawed.add(id);
  if (pick === id) talk();
};
// 这一条现在用的 Agent、模型、强度
async function agentLabel() {
  const id = pick;
  const now = id ? await getJson(`/api/edit/model?id=${encodeURIComponent(id)}`) : null;
  if (!now || pick !== id) return;
  const cap = v => v ? v[0].toUpperCase() + v.slice(1) : '';
  $('agent').textContent = [now.models?.find(m => m.agent === now.agent)?.group || now.agent, cap(now.model), cap(now.effort)].filter(Boolean).join(' · ');
}
// 重开：收掉电脑上这一条的会话，再按现在的设置开（按这一条现在的 Agent、模型强度）
$('restart').onclick = async () => {
  const id = pick;
  if (!id || !termPath || !confirm('用现在的设置重开这段对话？')) return;
  await fetch(`${termPath}api/close?id=${encodeURIComponent(id)}`, { method: 'POST' }).catch(() => {});
  const f = terms.get(id); if (f) { f.el.remove(); terms.delete(id); }
  talk();
};

// —— 预览：和电脑剪辑页右栏一样的标签 ——
const tabCache = new Map(), vpick = store.get('cupcat-m-variant', {}), views = new Map();
async function tabsOf(id) {
  const hit = tabCache.get(id);
  if (hit && Date.now() - hit.at < 60000) return hit;
  const q = `id=${encodeURIComponent(id)}`;
  const [v, x] = await Promise.all([getJson(`/edit/cut/api/variants?${q}`), getJson(`/edit/cut/views?${q}`)]);
  const tabs = [];
  if (v) {
    if (v.variants?.length) for (const it of v.variants) tabs.push({ key: `v:${it.id}`, label: it.label, src: `/edit/cut/${v.source === 'vibecut' ? 'film' : ''}?${q}&variant=${encodeURIComponent(it.id)}` });
    else tabs.push({ key: 'v:', label: '视频', src: `/edit/cut/?${q}` });
  }
  (x?.views || []).forEach((it, i) => tabs.push({ key: `x:${i}:${it.name}`, label: it.name, src: it.url }));
  tabs.push({ key: 'sheet', label: '发布', src: `/edit/cut/sheet?${q}` });
  const out = { tabs, def: v?.default ? `v:${v.default}` : tabs[0].key, at: Date.now() };
  if (v && x) tabCache.set(id, out);
  return out;
}
const pauseFrame = f => { try { const w = f.contentWindow; (w.cupcatPause || (() => w.document.querySelectorAll('video, audio').forEach(m => m.pause())))(); } catch { /* 还没加载好 */ } };
function pauseAll() { for (const [, x] of views) pauseFrame(x.el); for (const m of document.querySelectorAll('.viewer video, .viewer audio')) m.pause(); }
async function view() {
  const id = pick;
  const item = await resolveItem(id);
  if (id !== pick || tab !== 'view') return;
  // 已归档的什么都不放
  if (!item?.local) { $('vtabs').replaceChildren(); for (const [, x] of views) { x.el.toggleAttribute('data-off', true); pauseFrame(x.el); } return; }
  const { tabs, def } = await tabsOf(id);
  if (id !== pick || tab !== 'view') return;
  const t = tabs.find(x => x.key === vpick[id]) || tabs.find(x => x.key === def) || tabs[0];
  $('vtabs').replaceChildren(...(tabs.length > 1 ? tabs : []).map(x => {
    const b = el('button', '', x.label); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(x.key === t.key));
    b.onclick = () => { vpick[id] = x.key; store.set('cupcat-m-variant', vpick); view(); };
    return b;
  }));
  const key = `${id}|${t.key}`;
  let f = views.get(key);
  if (f && f.tone !== tone()) { f.el.remove(); views.delete(key); f = null; }
  if (!f) {
    const frame = el('iframe'); frame.setAttribute('aria-label', t.label);
    frame.src = `${t.src}${t.src.includes('?') ? '&' : '?'}tone=${tone()}`;
    $('vstage').append(frame);
    f = { el: frame, tone: tone(), at: 0 }; views.set(key, f);
  }
  f.at = Date.now();
  for (const [k, x] of views) { x.el.toggleAttribute('data-off', k !== key); if (k !== key) pauseFrame(x.el); }
  while (views.size > 3) { const old = [...views].filter(([k]) => k !== key).sort((a, b) => a[1].at - b[1].at)[0][0]; views.get(old).el.remove(); views.delete(old); }
}
// 换了白色 / 深色：开着的那一块跟着换
function reframe() { if (pick) showTab(); }

// —— 素材 ——
const GROUPS = [['final', '成片'], ['drafts', '待审'], ['sources', '原片和上传的']];
const size = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
const fileStamp = f => (f && (f.at != null || f.size != null) ? `${Math.round(Number(f.at) || 0)}-${Number(f.size) || 0}` : '');
const fileUrl = (id, rel, v = '') => `/edit/cut/file/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
const VIDEO_FILE = /\.(mp4|m4v|mov|webm)$/i;
const fileThumb = url => `${url}${url.includes('?') ? '&' : '?'}thumb=1`;
async function files() {
  const box = $('filelist');
  // 先转圈；读失败写「没连上」加「重试」，不说「已经没有项目目录」
  if (box.dataset.id !== pick) { box.dataset.id = pick; box.replaceChildren(spinner()); }
  const n = ++fileSent, id = pick, j = await getJson(`/api/edit/files?id=${encodeURIComponent(id)}`);
  if (id !== pick || n < fileSeen) return;
  if (j) fileSeen = n;
  if (!j) { box.replaceChildren(failBox(() => { box.replaceChildren(spinner()); files(); })); return; }
  const local = !!j.local;
  for (const a of document.querySelectorAll('.actions .act')) a.toggleAttribute('hidden', !local);
  if (!local) { box.replaceChildren(el('p', 'empty', '这一条在电脑上已经没有项目目录')); return; }
  const out = [];
  for (const [dir, label] of GROUPS) {
    const mine = (j.files || []).filter(f => f.path.startsWith(`${dir}/`)).sort((a, b) => b.at - a.at);
    if (!mine.length) continue;
    out.push(el('h2', '', label));
    for (const f of mine) {
      const b = el('button', 'file'); b.type = 'button';
      const v = fileStamp(f);
      if (VIDEO_FILE.test(f.path)) {
        b.classList.add('file-video');
        const tile = el('span', 'file-thumb');
        tile.setAttribute('aria-hidden', 'true');
        const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        img.onerror = () => img.remove();
        img.src = fileThumb(fileUrl(id, f.path, v));
        tile.append(img);
        b.append(tile);
      }
      b.append(el('span', 'n', f.path.slice(dir.length + 1)), el('span', 's', size(f.size)));
      b.onclick = () => show(id, f.path, v);
      out.push(b);
    }
  }
  box.replaceChildren(...(out.length ? out : [el('p', 'empty', '还没有素材')]));
}
// 看一个素材：视频、声音、图片在这一页里放（不自动播放），别的交给手机浏览器（下载）
function show(id, rel, v = '') {
  const url = fileUrl(id, rel, v), stage = $('viewer').querySelector('.stage');
  let m;
  if (VIDEO_FILE.test(rel)) { m = el('video'); m.controls = true; m.playsInline = true; m.preload = 'metadata'; m.poster = fileThumb(url); }
  else if (/\.(m4a|mp3|wav|aac|ogg|opus)$/i.test(rel)) { m = el('audio'); m.controls = true; m.preload = 'metadata'; }
  else if (/\.(png|jpe?g|webp|gif)$/i.test(rel)) { m = el('img'); m.alt = ''; }
  else { const a = el('a'); a.href = url; a.download = rel.split('/').pop(); a.click(); return; }
  m.src = url; stage.replaceChildren(m); $('viewer').showModal();
}
$('viewer').querySelector('.close').onclick = () => $('viewer').close();
$('viewer').addEventListener('close', () => { pauseAll(); $('viewer').querySelector('.stage').replaceChildren(); });

// 上传：一个一个传，显示进度，每个都能取消；传完刷新清单，没传上的说明原因、留着能重试（cut/send-file.js）
const queue = [];
let busy = false;
function upload(file, name, audio, id = pick) {
  const li = el('li'), bar = el('progress'), pct = el('span', 'p', '等着'), retry = el('button', 'x', '重试'), cancel = el('button', 'x', '取消');
  bar.max = 1; bar.value = 0; retry.type = cancel.type = 'button'; retry.hidden = true;
  const label = el('span', 'n', name); label.setAttribute('translate', 'no');
  li.append(label, pct, retry, cancel, bar); $('jobs').append(li);
  const job = { file, name, audio, id, li, bar, pct, retry, sending: null };
  retry.onclick = () => { retry.hidden = true; pct.classList.remove('bad'); pct.textContent = '等着'; queue.push(job); void pump(); };
  cancel.onclick = () => {
    const at = queue.indexOf(job);
    if (at >= 0) queue.splice(at, 1);
    job.sending?.cancel();
    li.remove();
  };
  queue.push(job);
  void pump();
}
async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      job.pct.textContent = '0%';
      let got;
      try {
        job.sending = window.sendFile({ id: job.id, file: job.file, name: job.name, audio: job.audio, onProgress: p => { job.bar.value = p; job.pct.textContent = `${Math.round(p * 100)}%`; } });
        got = await job.sending.done;
      } catch {
        got = { ok: false };
      } finally {
        job.sending = null;
      }
      if (got?.same) { job.pct.textContent = '已经有了'; job.bar.value = 1; setTimeout(() => job.li.remove(), 3000); }
      else if (got?.ok) { job.li.remove(); if (pick === job.id && tab === 'files') files(); }
      else if (got?.why !== 'cancel') {
        job.bar.value = 0; job.retry.hidden = false; job.pct.classList.add('bad');
        job.pct.textContent = { stall: '没有进度，停下了', offline: '断开了，没传上' }[got?.why] || got?.error || '没传上';
      }
    }
  } finally {
    busy = false;
  }
}
$('pick').onchange = e => { for (const f of e.target.files) upload(f, f.name, false); e.target.value = ''; };
$('recfile').onchange = e => { for (const f of e.target.files) upload(f, `录音-${stamp()}${(f.name.match(/\.\w+$/) || ['.m4a'])[0]}`, true); e.target.value = ''; };

// 录音：网页里直接录（要 https，phone.mjs）；录完存成 录音-时间.webm 传上去，电脑那边转成 m4a。手机浏览器不给录就交给手机自带的录音
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
let rec = null, recTimer = 0, opening = false;   // opening：正在问麦克风，再点不再开一路
addEventListener('beforeunload', e => { if (rec || busy || queue.length) { e.preventDefault(); e.returnValue = ''; } });
const recBtn = $('rec'), recText = recBtn.querySelector('span');
recBtn.onclick = async () => {
  if (rec) { rec.stop(); return; }
  if (opening) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { $('recfile').click(); return; }
  let stream;
  opening = true;
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  recBtn.setAttribute('aria-busy', 'true');   // 连蓝牙耳机要一两秒
  try { stream = await (window.catboxListen ? window.catboxListen(audio) : navigator.mediaDevices.getUserMedia({ audio })); } catch { $('recfile').click(); return; } finally { opening = false; recBtn.removeAttribute('aria-busy'); }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const chunks = [], id = pick, started = Date.now(), name = `录音-${stamp()}`;
  rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 160000 } : {});
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    for (const t of stream.getTracks()) t.stop();
    clearInterval(recTimer); recBtn.setAttribute('aria-pressed', 'false'); recText.textContent = '录音';
    const blob = new Blob(chunks, { type: rec.mimeType || type }); rec = null;
    if (!blob.size) return;
    upload(blob, `${name}${/mp4/.test(blob.type) ? '.m4a' : '.webm'}`, true, id);
  };
  rec.start(1000);
  recBtn.setAttribute('aria-pressed', 'true');
  const tick = () => { const s = Math.floor((Date.now() - started) / 1000); recText.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  tick(); recTimer = setInterval(tick, 500);
};

// 开页：先取清单；地址里带着上次看的那一条（刷新页面）就直接点开
(async () => {
  await refresh();
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && /^[pv]:/.test(id)) { history.replaceState({ id }, '', location.hash); openItem(id); }
  else history.replaceState({}, '', location.pathname);
})();
