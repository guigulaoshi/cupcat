// 电脑剪辑页的批注：播放器右下「批注」，侧栏「批注」页底下出对话框，画面冻在这一帧，能直接在上面圈；发送后进上面的列表，「执行」一起交给这条视频的 Agent、列表清空。
// 跟手机预览页（media/cut/film.js）是同一份 project/cues.json、同一组接口（/edit/cut/cues…），圈画和对话框也是同一个 cue-kit.js（对话框就是对话页那一个，样式在 say.css）。没有这组接口的（单独跑的剪辑服务）整个不出现。
const el = (tag, cls = '', text = null, attrs = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const btn = (cls, text, onClick) => { const b = el('button', cls, text, { type: 'button' }); b.onclick = onClick; return b; };

// host：file 工程文件；fps()、at()（播放头第几帧）、seek(帧)、pause()、playing()、spoken(秒)（那一秒的字幕）、stamp(秒)、toast、shown()（批注页露着没有）、show()（翻到批注页）、
// asleep()（页面睡着没有）、marked()（时间轴上的标记要重画）
export function mountCues(host) {
  const pane = document.getElementById('cues'), screen = document.getElementById('screen'), tab = document.querySelector('#side-tabs [data-tab="cues"]'), quick = document.getElementById('cue-add');
  const state = { ready: false, id: '', variant: '', cues: [], rev: '', broken: false, saving: false, sending: false };
  let draft = null, writes = 0, first = false;   // draft：正在写的这条
  const api = async (path, body) => {
    const r = await fetch(`/edit/cut/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    return { status: r.status, ok: r.ok, j: await r.json().catch(() => ({})) };
  };
  const mine = () => state.cues.filter(c => (c.variant || '') === state.variant).sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
  const thumbOf = m => (m?.url && ['image', 'video'].includes(m.kind) ? (m.kind === 'video' ? `${m.url}${m.url.includes('?') ? '&' : '?'}thumb=1` : m.url) : '');
  const pic = src => { const i = el('i', 'cue-pic'); if (src) { const img = el('img', '', null, { alt: '', loading: 'lazy' }); img.onerror = () => i.remove(); img.src = src; i.append(img); } return i; };

  // —— 页面：上面对话框（写的时候才有），下面列表 ——
  const canvas = el('canvas', '', null, { id: 'ink', role: 'img', 'aria-label': '圈画' });
  screen.append(canvas);
  const bar = el('div', 'cue-bar'), add = btn('cue-btn main', '批注'), all = btn('cue-btn', '执行', () => runAll()), list = el('div', 'cue-list');
  all.append(el('b', 'cue-n', '', { translate: 'no' }));
  let say = null;
  const ink = window.cueKit.ink(canvas, () => sync());
  say = window.cueKit.say({ id: () => state.id, variant: () => state.variant, toast: host.toast, onSend: () => void commit(), onClose: () => stop(), onDelete: () => void remove() });
  // 选版和版本树（cut-tree.js）
  const ver = btn('cue-btn', '版本', () => void tree.open());
  const tree = window.cutTree({ phone: false, base: '', id: () => state.id, variant: () => state.variant, toast: host.toast, graphic: at => `/vibecut/graphic?doc=${encodeURIComponent(host.file)}&at=${encodeURIComponent(at)}`, anchor: () => ver, view: host.view, went: host.went, busy: () => !!draft, asking: on => ver.toggleAttribute('data-new', on) });
  // 工程一变就看看有没有几版等着选、上一批批注说的几条改在哪（时间轴刻度上一条蓝线标着）；Agent 连着改，等停一下
  let chgs = [], timer = 0;
  function touched() { clearTimeout(timer); timer = setTimeout(() => void look(), 700); }
  async function look() {
    if (!state.ready) return;
    void tree.load().then(() => tree.ask(tree.tree?.ask?.id));
    const r = await api(`changes?${new URLSearchParams({ id: state.id, variant: state.variant, from: 'last', to: 'now' })}`).catch(() => null);
    if (r?.ok) { chgs = r.j.changes || []; host.marked(); }
  }
  bar.append(add, all, ver); pane.append(bar, list, say.el);
  // 添加新素材要用的上传脚本：有批注接口的服务才有
  const uploader = () => { if (!window.sendFile) document.head.append(el('script', '', null, { src: '/edit/cut/web/send-file.js' })); };
  // 点一下打开对话框，按住直接说、松手停
  for (const [b, tap] of [[quick, () => start()], [add, () => (state.broken ? load() : start())]]) window.cueKit.press(b, { tap, hold: () => { start(); if (!draft) return false; say.mic.talk(); }, up: () => say.mic.hush() });

  function sync() {
    if (!say) return;
    say.lock = state.saving;
    const n = mine().length;
    add.hidden = ver.hidden = !!draft; bar.hidden = !!draft;
    add.textContent = state.broken ? '重试批注' : '批注';
    add.disabled = !state.broken && !state.ready;
    quick.disabled = state.broken || !!draft;
    all.hidden = !n || !!draft; all.disabled = state.sending || state.saving;
    all.firstChild.data = state.sending ? '正在交给 Agent…' : '执行';
    all.lastChild.textContent = String(n);
  }
  function draw() {
    sync();
    const rows = mine();
    if (state.broken) list.replaceChildren(el('p', 'side-none', '待改批注没读出来，点「重试批注」'));
    else if (!rows.length) list.replaceChildren(el('p', 'side-none', draft ? '' : '看到要改的地方点「批注」，按住能直接说；攒够了一起执行'));
    else list.replaceChildren(...rows.map(c => {
      const row = el('div', 'cue-row', null, { 'data-cue-id': c.id }), jump = btn('cue-at', typeof c.time === 'number' ? host.stamp(c.time) : '--:--', () => go(c)), main = btn('cue-open', null, () => start(c)), info = el('span', 'cue-info');
      jump.setAttribute('aria-label', '跳到这个时间点');
      const media = c.media || [], names = media.map(m => m.name).join('、'), sub = (c.note && names) || c.after;
      info.append(el('span', 'cue-note', c.note || names, { translate: 'no' }));
      if (sub) info.append(el('span', 'cue-sub', sub, { translate: 'no' }));
      if (c.shot || media.length) main.append(pic(c.shot ? `/edit/cut/file/${encodeURIComponent(state.id)}/${c.shot.split('/').map(encodeURIComponent).join('/')}?r=${state.rev}` : thumbOf(media[0])));
      main.append(info); row.append(jump, main);
      return row;
    }));
    host.marked(); now();
  }
  const frameOf = c => Math.round((c.time || 0) * host.fps());
  function go(c) { if (!draft && typeof c.time === 'number') { host.pause(); host.seek(frameOf(c)); } }
  // 播放头到哪条，那条亮；停在那一帧时把它圈的地方画出来
  let shownMarks = '';
  function now() {
    if (!state.ready || draft) return;
    const f = host.at(), rows = mine(), on = rows.findLast(c => typeof c.time === 'number' && frameOf(c) <= f);
    for (const row of list.querySelectorAll('.cue-row')) row.classList.toggle('now', row.dataset.cueId === on?.id);
    const hit = host.playing() ? null : rows.find(c => c.marks && frameOf(c) === f), key = hit ? `${hit.id}:${state.rev}` : '';
    if (key !== shownMarks) { shownMarks = key; ink.show(hit?.marks); }
  }

  // —— 写一条：停在这一帧，时间轴、播放都按不动 ——
  function start(old = null) {
    if (draft || !state.ready || state.broken) return;
    host.pause();
    if (old && typeof old.time === 'number') host.seek(frameOf(old));
    const time = old?.time ?? Math.round(host.at() / host.fps() * 100) / 100, spoken = old?.after || host.spoken(time);
    uploader();
    draft = { old, id: old?.id || `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, time, spoken, rev: old?.rev || host.rev?.() || '' };
    document.body.classList.add('noting');
    shownMarks = ''; ink.show(old?.marks, true);
    host.show(); draw();
    say.open({ time: host.stamp(time), spoken, text: old?.note || '', media: old?.media || [], old: !!old });
  }
  function stop() {
    if (!draft || state.saving) return;
    draft = null; document.body.classList.remove('noting');
    say.close(); ink.show(null); shownMarks = '';
    draw();
  }
  // 画面上现在叠着的几张画布（动画的框压不进图里，位置照样记着）
  const layers = () => [...screen.querySelectorAll('canvas')].filter(c => c !== canvas && c.width && c.style.display !== 'none').sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));
  async function commit() {
    if (!draft || state.saving) return;
    const note = say.text, media = say.media, marks = ink.marks, d = draft, base = document.getElementById('picture');
    // 每条都带上这一刻的画面：工程后来改过，也对得上说的是哪里；没重新圈的、原来就有的不再存一遍
    const same = !!d.old?.shot && JSON.stringify(marks) === JSON.stringify(d.old.marks || []), shot = same ? '' : window.cueKit.shot(layers(), base.width, base.height, marks);
    const cue = { id: d.id, ...(d.old ? (d.old.variant ? { variant: d.old.variant } : {}) : state.variant ? { variant: state.variant } : {}), ...(d.rev ? { rev: d.rev } : {}), offset: d.old?.offset || 0, time: d.time, source: 'timeline', before: '', after: String(d.spoken || '').slice(0, 24),
      ...(media.length ? { media } : {}), ...(note ? { note } : {}), ...(marks.length ? { marks } : {}), ...(same ? { shot: d.old.shot } : {}) };
    // 正改着的那条可能刚在手机上交出去了：找不到就当新的一条加上
    const next = state.cues.some(c => c.id === cue.id) ? state.cues.map(c => (c.id === cue.id ? cue : c)) : [...state.cues, cue];
    if (await save(next, '已加入待改批注', shot ? { [cue.id]: shot } : null)) stop();
  }
  async function remove() { if (draft?.old && !state.saving && await save(state.cues.filter(c => c.id !== draft.old.id), '批注已删除')) stop(); }
  async function save(cues, said, shots) {
    state.saving = true; writes++; sync();
    try {
      const r = await api('cues', { id: state.id, base: state.rev, cues, ...(shots ? { shots } : {}) });
      if (r.status === 409 && Array.isArray(r.j.cues)) { state.cues = r.j.cues; state.rev = r.j.rev || ''; host.toast('别处刚改过批注，已刷新，请再点发送'); draw(); return false; }
      if (!r.ok || !Array.isArray(r.j.cues)) throw new Error(String(r.status));
      state.cues = r.j.cues; state.rev = r.j.rev || ''; host.toast(said);
      return true;
    } catch { host.toast('批注没存上，请重试'); return false; } finally { state.saving = false; draw(); }
  }
  async function runAll() {
    if (state.sending || !mine().length) return;
    state.sending = true; sync();
    try {
      const r = await api('cues/apply', { id: state.id, variant: state.variant });
      if (!r.ok) throw new Error(String(r.status));
      writes++;
      if (Array.isArray(r.j.cues)) { state.cues = r.j.cues; state.rev = r.j.rev || ''; }   // 交出去的从列表里撤掉
      touched(); host.toast('已交给 Agent，改好了这里跟着变');
    } catch { host.toast('没交出去，对话可能在等你回答，看一眼再试'); } finally { state.sending = false; draw(); }
  }
  // 读一遍：手机上加的、交出去的都跟过来。正在存的时候不读，免得把旧的盖回来
  async function load() {
    if (state.saving) return;
    const n = writes;
    const r = await api(`cues?file=${encodeURIComponent(host.file)}`).catch(() => null);
    if (n !== writes || state.saving) return;
    if (r?.status === 404 && !state.id) { state.none = true; return; }   // 没有这组接口
    if (!r && !state.ready) return;   // 服务没连上：下一轮再读
    const was = JSON.stringify([state.ready, state.broken, state.rev]);
    if (r?.ok && Array.isArray(r.j.cues)) Object.assign(state, { ready: true, broken: false, id: r.j.id, variant: r.j.variant || '', cues: r.j.cues, rev: r.j.rev || '' });
    else if (!state.ready) state.broken = true;
    else return;
    tab.hidden = quick.hidden = false;
    if (JSON.stringify([state.ready, state.broken, state.rev]) !== was) draw();
    if (!first && state.ready) { first = true; touched(); }
  }
  // 还有没执行的，隔几秒看一眼（手机上可能改了、交了）；别的时候翻到这一页、切回来时读
  setInterval(() => { if (!host.asleep() && document.visibilityState === 'visible' && (mine().length || (!state.ready && !state.broken && !state.none))) void load(); }, 5000);
  window.addEventListener('focus', () => { if (!host.asleep()) void load(); });
  void load();
  return { get on() { return !!draft; }, get list() { return state.ready ? mine() : []; }, get state() { return state; }, ink, start, stop, load, touched, tree, get changes() { return chgs; }, escape: () => { if (!say.menuOpen() && say.empty && !ink.marks.length) stop(); }, say, now, sleep: () => say.mic.halt() };
}
