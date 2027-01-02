// 剪辑的页面：照剪映摆——左上一栏分素材、字幕、属性、发布四页，右上播放器（中间那条线能拖），下面工具条和时间轴。读一个 OTIO 工程，所有改动都走核心库（经撤销历史），跟命令行、插件是同一套操作。
// 地址带 ?file=<本机路径> 时那个工程文件是原本（每步都存、别人改了重新读）；带 ?doc=<工程地址> 时只读那个工程、不存；?zoom=<每帧几像素> 定缩放（测试用）。window.vibecut 给测试看现在的工程、选中的、播放头和做过的操作。
import { fromOtio, toOtioString } from '../core/otio.mjs';
import { createProject, EditError, end, findItem, mainTrack, allItems, rootOf, versionsOf, offsetOf } from '../core/model.mjs';
import { createHistory, perform, undo, redo, view, LIMIT } from '../core/history.mjs';
import { carry, cutPoints, markerPoints, step, leftOf, rightOf } from '../core/select.mjs';
import { mountTimeline } from './timeline.js';
import { keymap, actionOf, label } from './keys.js';
import { openShortcuts } from './shortcuts.js';
import { ICONS } from './icons.js';
import { createPreview, mediaSrc, side } from './preview.js';
import { layoutText } from './text.js';
import { frameTexts } from '../core/render.mjs';
import { COVERS, boxAt, coverOf, decorOf, decorProblem, usedRange } from '../core/decor.mjs';
import { apply } from '../core/ops.mjs';
import { openReselect } from './reselect.js';
import { thumbs } from './thumbs.js';
import { wave, peaksOf, paintWhole } from './wave.js';
import { mountCues } from './cues.js';

const $ = id => document.getElementById(id);
const h = (tag, cls, attrs = {}) => { const el = document.createElement(tag); if (cls) el.className = cls; for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v); return el; };
const params = new URLSearchParams(location.search);
const TOOLS = [['select', '选择', 'toolSelect'], ['left', '向左全选', 'toolLeft'], ['right', '向右全选', 'toolRight']];
const LINK_TYPES = [['text', '文字'], ['sticker', '贴纸'], ['effect', '特效'], ['audio', '音频'], ['video', '视频']];

let history = null, keys = keymap(), clipboard = null, tl = null, preview = null, peek = null;
// 正在看版本树上以前的一版：{ project 那一版, at 看之前播放头在哪 }。只换画出来的（ui.project）；history 一直是文件里的这一版，存、重做、重读照旧
let viewing = null;
const done = [];
const ui = {
  get project() { return viewing?.project || history.present; },
  sel: new Set(),
  state: { playhead: 0, ppf: 2, tool: 'select', hover: null, rate: 0 },
  act, select, toast, render: () => render(),
  // 时间轴上点、拖播放头：放着的话停下
  seek: (f, stay) => { if (ui.state.rate) play(0); seek(f, stay); },
  hovered: () => drawPlayer(),
  // 拖边裁剪时播放器先看裁完的那一帧：project 是裁完的工程，f 是那一帧；给 null 收回
  peek: (project, f) => { peek = project ? { project, at: f } : null; drawPlayer(); },
  zoomed: () => drawZoom(),
  headsChanged: () => drawToolbar(),
  // 刻度上要标出来的：改过的几段、批注
  changeSpans: () => (notes?.changes || []).map(c => ({ from: Math.round(c.from * ui.project.fps), to: Math.round(c.to * ui.project.fps) })),
  cueFrames: () => (notes?.list || []).filter(c => typeof c.time === 'number').map(c => Math.round(c.time * ui.project.fps)),
};

// ——— 工程文件：地址带 ?file=<本机路径> 时，工程文件是唯一的原本——每做一步就存进去；文件被别人（Agent 的命令）改了就重新读，
// 那一步也记进撤销历史；Agent 在改的时候锁着（能看能放，不能改）。带 ?doc=<地址> 的只读进来，不存 ———
const docFile = params.get('file'), docUrl = () => `/vibecut/doc?path=${encodeURIComponent(docFile)}`;
let rev = null, locked = false, unsaved = false, saving = Promise.resolve();
// 上次存进去以后界面做过的操作；撤销、重做、改视图这类不是操作的记成 null（撞上别人改过文件时没法在新版本上重做）
let pending = [];
// 读写文件一件一件排着做；哪一件出了错只提示，后面的照常排
function queue(job) { saving = saving.then(job).catch(error => { console.error(error); toast('工程文件读写出错'); }); return saving; }
// 界面改了工程以后调：排队存（连着几步只存最后的样子）
function changed() {
  if (!docFile) return;
  unsaved = true;
  queue(save);
}
// 发出去、没等到回话的几份（服务可能已经写进去了，只是回话丢了）：{ text, n }，n 是里面含着 pending 最前面几步。
// 再读到文件正好是其中一份，就当那几步已经存上，不在它上面重做一遍（加片段、分割重做会多出来）
let sent = [];
function landed(text, p) {
  const hit = sent.findLast(s => s.text === text || s.text === toOtioString(p));
  if (!hit) return false;
  if (pending) pending = pending.slice(hit.n);
  sent = [];
  unsaved = toOtioString(history.present) !== hit.text;
  return true;
}
async function save(tries = 0) {
  if (!unsaved) return;
  unsaved = false;
  const ops = pending;
  pending = [];
  // 没存成：发出去的这几步接回等着存的前面，存的时候又做的步排在后面，一步都不丢（有一样没法重做，整串就没法重做）
  const back = () => { pending = ops && pending ? [...ops, ...pending] : null; };
  const text = toOtioString(history.present);
  const res = await fetch(docUrl(), { method: 'PUT', headers: { 'If-Match': rev || '' }, body: text }).catch(() => null);
  const saved = res?.ok && await res.json().catch(() => null);
  if (saved) { rev = saved.rev; sent = []; notes?.touched(); return; }
  back();
  // 连不上、回话断在半路、服务这会儿写不进（5xx）：不知道写进去没有，记着，过一会儿再存，一步都不丢
  const lost = !res || res.ok || res.status >= 500;
  if (lost) sent = [...sent, { text, n: ops?.length || 0 }].slice(-5);
  // 文件在这之前被别人改过（界面手里的版本旧了）：读最新的，把这几步在新版本上重做一遍再存，不把用户刚做的退回去
  if (res?.status === 409 && (pending?.length || sent.length) && tries < 3) {
    const r = await rebase();
    if (r === 'ok') return save(tries + 1);
    if (r === 'locked') return;
  }
  // Agent 正占着工程（锁是在这一步做完以后才到的）：这几步先留着，等解锁后在它改完的版本上重做再存
  if (res?.status === 423 && pending?.length) { unsaved = true; setLocked(true); return; }
  // 没存进去：这几步在新版本上做不成，或者没法重做（撤销这类）——先同步锁状态再以文件为准重新读，不双重写入
  if (res && [409, 423].includes(res.status)) {
    if (res.status === 423) setLocked(true);
    await reload(false);
    toast(res.status === 423 ? 'Agent 正在改，这一步没做' : '工程刚被改过，这一步做不成，退回了');
    return;
  }
  // 服务说这份工程不对：以文件为准退回去
  if (!lost) { await reload(false); toast('这一步存不进去，退回了'); return; }
  // 过一会儿再存
  unsaved = true;
  toast('没存进去');
  setTimeout(() => { if (unsaved) queue(save); }, 2000);
}
// 读最新的文件，在它上面重做等着存的那几步（读的时候又做的也算上）；都做成了换上去、记下新版本、标成待存，回 'ok'；锁着留到解锁后重做回 'locked'；做不成回 'fail'（界面不动）
async function rebase() {
  const res = await fetch(docUrl(), { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return 'fail';
  if (res.headers.get('X-Vibecut-Lock')) {
    unsaved = true;
    setLocked(true, decodeURIComponent(res.headers.get('X-Vibecut-Doing') || ''));
    return 'locked';
  }
  let base, text;
  try { text = await res.text(); base = fromOtio(JSON.parse(text)); } catch { return 'fail'; }
  if (landed(text, base)) { rev = res.headers.get('ETag'); return 'ok'; }
  return !!pending?.length && replay(base, res.headers.get('ETag'), pending) ? 'ok' : 'fail';
}
function replay(base, etag, ops) {
  let h = { past: [...history.past, base].slice(-LIMIT), present: base, future: [] };
  try { for (const op of ops) h = perform(h, op); } catch (error) { if (error instanceof EditError) return false; throw error; }
  tl.cancel();
  history = { past: h.past, present: h.present, future: [] };
  rev = etag;
  pending = ops;
  unsaved = true;
  render();
  return true;
}
// 重新读文件。别人改的记成一步（能撤销）；keep 是 false 时界面现在这份不留（它没存进去）
async function reload(keep = true) {
  if (!keep) { pending = []; unsaved = false; sent = []; }
  const res = await fetch(docUrl(), { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return;
  let p, text;
  try { text = await res.text(); p = fromOtio(JSON.parse(text)); } catch { toast('工程文件读不懂'); return; }
  const now = res.headers.get('ETag');
  setLocked(!!res.headers.get('X-Vibecut-Lock'), decodeURIComponent(res.headers.get('X-Vibecut-Doing') || ''));
  if (now === rev && keep) return;
  // 界面还有没存的步：不盖掉，在这份新文件上重做（等着解锁再存的那几步也一样，Agent 改的照样看得见）；重做不了就留给存的时候处理
  if (unsaved && landed(text, p)) { rev = now; return; }
  if (unsaved) { if (pending?.length) replay(p, now, pending); return; }
  rev = now;
  notes?.touched();
  if (JSON.stringify(p) === JSON.stringify(history.present)) return;
  tl.cancel();
  history = { past: keep ? [...history.past, history.present].slice(-LIMIT) : history.past, present: p, future: [] };
  if (ui.state.playhead > total()) ui.state.playhead = ui.state.pos = total();
  render();
}
// 锁着的时候整页压暗铺斜纹、正中一块牌子：Agent 正在做什么（锁里记的那句，命令行写的；没写的是「干活」）
let lockLater = null;
// 正拖着素材或画面上的字（时间轴自己的拖动看 tl.dragging）
let holding = 0;
const dragging = () => !!tl?.dragging || holding > 0;
function setLocked(now, doing = '') {
  // 正拖着的时候锁来了：让这一下拖完（不缩回去），松手以后再压上；拖完那一步存的时候撞上锁，就留着等解锁再存
  if (now && !locked && dragging()) {
    if (!lockLater) requestAnimationFrame(function wait() { if (dragging()) return requestAnimationFrame(wait); const [n, d] = lockLater; lockLater = null; setLocked(n, d); });
    lockLater = [now, doing];
    return;
  }
  if (lockLater) { lockLater = [now, doing]; return; }
  const bar = $('agent-doing');
  bar.hidden = !now;
  if (now) {
    const card = h('div', 'card');
    card.innerHTML = ICONS.lock;
    const note = unsaved && pending?.length ? '你刚做的那一步留着，Agent 改完自动存上' : '改完自动解锁，这会儿先别动';
    card.append(Object.assign(h('b'), { textContent: `Agent 正在${doing || '干活'}` }), Object.assign(h('small'), { textContent: note }), h('i', 'sweep'));
    bar.replaceChildren(card);
  }
  if (now === locked) return;
  locked = now;
  document.body.toggleAttribute('data-locked', locked);
  // 正在框里写着：写了的先提交，跟拖到一半一样留着，等解锁再存
  const box = locked && document.activeElement?.matches?.('textarea, input') ? document.activeElement : null;
  if (box) { finishing = true; try { box.blur(); } finally { finishing = false; } }
  clearInterval(setLocked.check);
  // 锁着时自己隔一会儿问一下文件还锁不锁：推送是轮询的，锁来去太快（或者是存的时候被挡才知道锁着）就收不到「解锁了」
  if (locked) { tl?.cancel(); closeMenus(); setLocked.check = setInterval(() => { if (!window.__cupcatAsleep) queue(() => reload()); }, 1500); }
  // 解锁了：等着的那几步接着存
  else if (unsaved) queue(save);
}
// 锁着时整页压着的那层接住点击：点哪儿都是牌子晃一下
$('agent-doing').addEventListener('pointerdown', e => { e.preventDefault(); busy(); });
// 锁着的时候不让改：正中那块牌子晃一下
function busy() {
  if (locked) { const bar = $('agent-doing'); bar.classList.remove('nudge'); void bar.offsetWidth; bar.classList.add('nudge'); }
  return locked;
}
// 睡着（右栏切走了这一页）：不接推送、不画画面（画面要读视频）。应用可能在页面还没起来时就叫睡下，标记放在 window.__cupcatAsleep（app/review.mjs）
const asleep = () => !!window.__cupcatAsleep;
let feed = null, watchRetry = 0, watchTimer = 0;
function stopWatch() {
  clearTimeout(watchTimer);
  watchTimer = 0;
  watchRetry = 0;
  feed?.close();
  feed = null;
}
function watch() {
  // 已经断了不再重连的（服务回了错）换一条新的
  if ((feed && feed.readyState !== EventSource.CLOSED) || asleep()) return;
  clearTimeout(watchTimer);
  watchTimer = 0;
  feed?.close();
  const es = new EventSource(side(`/vibecut/watch?path=${encodeURIComponent(docFile)}`));
  feed = es;
  es.onopen = () => { watchRetry = 0; };
  // 排在正在存的后面：自己刚存的那一版不当成别人改的
  es.onmessage = e => { const now = JSON.parse(e.data); queue(async () => { setLocked(!!now.lock, now.doing); if (now.rev && now.rev !== rev) await reload(); }); };
  // 服务重启或回了非 200 状态，浏览器把 EventSource 关掉后不会自动重连：自己退避重连，连上后首条消息会对齐 rev
  es.onerror = () => {
    if (feed !== es || asleep() || es.readyState !== EventSource.CLOSED) return;
    feed = null;
    if (watchTimer) return;
    const delay = Math.min(5000, 300 * 2 ** watchRetry++);
    watchTimer = setTimeout(() => { watchTimer = 0; if (!asleep() && docFile) watch(); }, delay);
  };
}

// ——— 改工程：一步一步记进撤销历史；做不成的提示一下 ———
// finishing：锁来的时候手上正做着的那一步（框里写的、弹窗里选好的），锁着也收下，留着等解锁再存
let finishing = false;
function act(op) {
  if (viewing) { toast('在看以前的一版，回到这一版才能改'); render(); return null; }
  if (notes?.on && !finishing) { toast('先发送或取消正在写的批注'); render(); return null; }
  if (!finishing && busy()) { render(); return null; }
  const before = history.present;
  try { history = perform(history, op); } catch (error) {
    if (error instanceof EditError) { toast(error.message); render(); return null; }
    throw error;
  }
  done.push(op);
  const r = history.result;
  // 切不到东西（播放头不在片段上）也说一声
  if ((op.type === 'split' || op.type === 'splitAll') && history.present === before) toast('当前位置无法分割');
  if (['add', 'freeze', 'detachAudio'].includes(op.type) && typeof r === 'string') ui.sel = new Set([r]);
  if (op.type === 'paste' && Array.isArray(r)) ui.sel = new Set(r);
  if (history.present !== before) { pending?.push(op); changed(); }
  render();
  return r;
}
function select(ids, live = false) {
  ui.sel = new Set(ids);
  if (live) { for (const el of document.querySelectorAll('.tl-clip')) el.classList.toggle('selected', ui.sel.has(el.dataset.id)); drawToolbar(); if (paneVisible('props')) drawProps(); if (paneVisible('subs')) drawSubs(); textBox(); }
  else render();
}
const total = () => Math.max(0, ...allItems(ui.project).map(end));
// stay：在时间轴上点、拖的，时间轴不跟着翻页（播放头本来就在鼠标下面）
function seek(f, stay = false) {
  if (notes?.on) return;   // 正在写批注：画面冻在那一帧
  ui.state.playhead = Math.max(0, Math.round(f));
  // 放着的时候跳过去，从新位置接着放
  ui.state.pos = Math.max(0, f);
  tl.place(); if (!stay) tl.follow(); drawPlayer();
}
let toastTimer = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}

// ——— 画 ———
function render() {
  const ids = new Set(allItems(ui.project).map(c => c.id));
  for (const id of ui.sel) if (!ids.has(id)) ui.sel.delete(id);
  tl.render(); drawToolbar(); drawPlayer(); drawSide();
}
const pad = n => String(n).padStart(2, '0');
// 素材格上的时长：分:秒，一小时以上带小时
function span(f) {
  const s = Math.round(f / ui.project.fps), two = n => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}
function tc(f) {
  const fps = ui.project.fps, s = Math.floor(f / fps);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f % fps)}`;
}
const keyName = name => keys[name]?.length ? label(keys[name][0]) : '';

function button(icon, title, key, onClick, cls = '') {
  const b = h('button', `tb ${cls}`.trim(), { type: 'button', title: key ? `${title}（${keyName(key)}）` : title, 'data-action': key || icon, 'aria-label': title });
  b.innerHTML = ICONS[icon];
  b.addEventListener('click', onClick);
  return b;
}
function buildToolbar() {
  const bar = $('toolbar'), left = h('div', 'tb-group'), right = h('div', 'tb-group');
  const tool = h('div', 'tb-menu-wrap'), toolBtn = button('select', '选择', null, () => toggleMenu(toolMenu), 'tool');
  toolBtn.dataset.action = 'tool';
  toolBtn.insertAdjacentHTML('beforeend', `<span class="tb-caret">${ICONS.caret}</span>`);
  const toolMenu = h('div', 'tb-menu', { role: 'menu' });
  for (const [id, name, key] of TOOLS) {
    const item = h('button', 'tb-item', { type: 'button', role: 'menuitemradio', 'data-tool': id });
    item.innerHTML = `${ICONS[id]}<span>${name}</span><kbd>${keyName(key)}</kbd>`;
    item.addEventListener('click', () => { setTool(id); toolMenu.hidden = true; });
    toolMenu.append(item);
  }
  toolMenu.hidden = true;
  tool.append(toolBtn, toolMenu);
  left.append(button('tracks', '轨道头', null, () => tl.setHeads(!tl.heads), 'switch tl-flags-toggle'), h('i', 'tb-sep'),
    tool, h('i', 'tb-sep'),
    button('undo', '撤销', 'undo', () => run('undo')), button('redo', '恢复', 'redo', () => run('redo')), h('i', 'tb-sep'),
    button('split', '分割', 'split', () => run('split')), button('cutLeft', '向左裁剪', 'cutLeft', () => run('cutLeft')), button('cutRight', '向右裁剪', 'cutRight', () => run('cutRight')),
    button('delete', '删除', 'delete', () => run('delete')), button('freeze', '定格', 'freeze', () => run('freeze')));

  const link = h('div', 'tb-menu-wrap'), linkMenu = h('div', 'tb-menu', { role: 'menu' });
  const linkMore = h('button', 'tb tb-more', { type: 'button', title: '联动设置', 'data-action': 'linkTypes', 'aria-label': '联动设置' });
  linkMore.innerHTML = ICONS.caret;
  linkMore.addEventListener('click', () => toggleMenu(linkMenu));
  for (const [id, name] of LINK_TYPES) {
    const item = h('label', 'tb-item check');
    const box = h('input', '', { type: 'checkbox', 'data-link-type': id });
    box.addEventListener('change', () => act({ type: 'linkTypes', value: LINK_TYPES.map(([t]) => t).filter(t => linkMenu.querySelector(`[data-link-type="${t}"]`).checked) }));
    item.append(box, Object.assign(h('span'), { textContent: name }));
    linkMenu.append(item);
  }
  linkMenu.hidden = true;
  link.append(button('link', '联动', 'link', () => run('link'), 'switch'), linkMore, linkMenu);

  const zoom = h('input', 'tb-zoom', { type: 'range', min: '0', max: '1000', 'aria-label': '缩放', 'data-action': 'zoom' });
  zoom.addEventListener('input', () => tl.zoomTo(ppfOf(zoom.value)));
  right.append(button('magnet', '主轨磁吸', 'magnet', () => run('magnet'), 'switch'), button('snap', '自动吸附', 'snap', () => run('snap'), 'switch'), link,
    button('preview', '预览轴', 'preview', () => run('preview'), 'switch'), h('i', 'tb-sep'),
    button('zoomOut', '缩小', 'zoomOut', () => run('zoomOut')), zoom, button('zoomIn', '放大', 'zoomIn', () => run('zoomIn')), button('fit', '适应屏幕', 'zoomFit', () => run('zoomFit')),
    h('i', 'tb-sep'), button('keys', '快捷键', null, () => openShortcuts(map => { keys = map; buildToolbar(); drawToolbar(); })), button('features', '功能', null, () => window.cutFunctions.open(functionsFor)));
  bar.replaceChildren(left, right);
}
// 功能（functions.js）里点「更改」时说的是哪条视频
const functionsFor = { where: () => (docFile ? { file: docFile } : {}) };
function toggleMenu(menu) {
  const was = menu.hidden;
  for (const m of document.querySelectorAll('.tb-menu')) m.hidden = true; menu.hidden = !was;
  if (was) { const at = menu.parentElement.getBoundingClientRect(); menu.style.bottom = `${innerHeight - at.top + 4}px`; menu.style.left = `${Math.max(8, Math.min(at.left, innerWidth - menu.offsetWidth - 8))}px`; }
}
// 缩放条：每帧 0.02～40 像素，按对数排
const ZMIN = Math.log(0.02), ZMAX = Math.log(40);
const ppfOf = v => Math.exp(ZMIN + (ZMAX - ZMIN) * v / 1000);
function drawZoom() { const z = document.querySelector('.tb-zoom'); if (z) z.value = String(Math.round((Math.log(ui.state.ppf) - ZMIN) / (ZMAX - ZMIN) * 1000)); }
function drawToolbar() {
  const s = ui.project.settings, set = (action, on) => { const b = document.querySelector(`#toolbar [data-action="${action}"]`); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  set('tracks', !!tl?.heads); set('magnet', s.magnet); set('snap', s.snap); set('link', s.link); set('preview', s.preview);
  for (const box of document.querySelectorAll('[data-link-type]')) box.checked = s.linkTypes.includes(box.dataset.linkType);
  const t = TOOLS.find(x => x[0] === ui.state.tool), btn = document.querySelector('#toolbar [data-action="tool"]');
  btn.firstElementChild.outerHTML = ICONS[t[0]];
  btn.title = btn.ariaLabel = t[1];
  for (const item of document.querySelectorAll('[data-tool]')) item.setAttribute('aria-checked', String(item.dataset.tool === ui.state.tool));
  document.querySelector('#toolbar [data-action="undo"]').disabled = !!viewing || !history.past.length;
  document.querySelector('#toolbar [data-action="redo"]').disabled = !!viewing || !history.future.length;
  document.querySelector('#toolbar [data-action="delete"]').disabled = !ui.sel.size;
  document.body.dataset.tool = ui.state.tool;
  drawZoom();
}
function setTool(id) { ui.state.tool = id; drawToolbar(); }

// ——— 播放器：画面框按工程比例；画出播放头（开着预览轴、鼠标在时间轴上时是鼠标处）那一帧（preview.js 合成真画面、放声音） ———
function drawPlayer() {
  // 放着的时候不看裁边那一帧
  if (ui.state.rate && !textDrag) peek = null;
  const p = peek?.project || ui.project, last = Math.max(0, total() - 1);
  // 放着的时候只跟播放头；预览轴只在停着时跟鼠标。放到结尾停在最后一帧
  const hovering = !peek && !notes?.on && p.settings.preview && ui.state.hover != null && !ui.state.rate, at = peek ? peek.at : hovering ? ui.state.hover : ui.state.playhead;
  const f = peek ? peek.at : Math.min(Math.floor(at), last);
  $('screen').style.setProperty('--ar', String(p.width / p.height));
  preview ||= createPreview($('picture'), () => peek?.project || ui.project, on => { $('picture-loading').hidden = !on; }, () => docFile || '',
    id => { const c = allItems(ui.project).find(x => x.id === id); toast(`动画「${ui.project.media[c?.media]?.name || ''}」画不出来，让 Agent 看看`); });
  if (!asleep()) preview.show(f, hovering ? 0 : ui.state.rate);
  $('clock').textContent = tc(Math.min(at, total()));
  $('length').textContent = tc(total());
  // 放着的时候每帧都到这里：图标只在放、停换的时候换（每帧换的话，按下和松开之间按钮里的图标已经不是同一个，点不中）
  const icon = ui.state.rate ? 'pause' : 'play';
  nowSub();
  notes?.now();
  textBox();
  if ($('play').dataset.icon !== icon) { $('play').dataset.icon = icon; $('play').innerHTML = ICONS[icon]; $('play').title = ui.state.rate ? '暂停' : '播放'; }
}

// ——— 画面上的文字（文字轨上的，不是字幕）：点中选中，按住拖着挪位置（改 props.transform），松手算一步；选中的那条画个框 ———
let textDrag = null;
const isCaption = id => findItem(ui.project, id)?.track.role === 'captions';
// 屏幕上的点换成工程像素
function onScreen(e) { const r = $('screen').getBoundingClientRect(), p = ui.project, k = r.width / p.width; return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k, k }; }
const boxOf = (p, c) => layoutText($('picture').getContext('2d'), p, c)?.box;
// 鼠标下面那条文字（上面的先）
function textAt(e) {
  const p = ui.project, { x, y } = onScreen(e);
  return frameTexts(p, ui.state.playhead).reverse().find(c => { const f = findItem(p, c.id); if (!f || f.track.locked || isCaption(c.id)) return false; const b = boxOf(p, c); return b && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height; }) || null;
}
// 选中的文字在这一帧上：画面上给它画个框
function textBox() {
  const el = $('text-box'), p = peek?.project || ui.project, ids = [...ui.sel];
  const c = ids.length === 1 && !isCaption(ids[0]) ? frameTexts(p, ui.state.playhead).find(x => x.id === ids[0]) : null, b = c && boxOf(p, c);
  if (!b || ui.state.rate) { el.hidden = true; return; }
  const k = $('screen').getBoundingClientRect().width / p.width;
  Object.assign(el.style, { left: `${b.x * k}px`, top: `${b.y * k}px`, width: `${b.width * k}px`, height: `${b.height * k}px` });
  el.hidden = false;
}
function mountTextDrag() {
  const screen = $('screen');
  screen.addEventListener('pointermove', e => { if (!textDrag) screen.style.cursor = !locked && !notes?.on && textAt(e) ? 'move' : ''; });
  screen.addEventListener('pointerdown', e => {
    if (e.button !== 0 || locked || notes?.on) return;
    const c = textAt(e);
    if (!c) return;
    e.preventDefault();
    if (ui.state.rate) play(0);
    select([c.id], true);
    screen.setPointerCapture(e.pointerId);
    const from = onScreen(e), t0 = { x: 0, y: 0, scale: 1, ...c.props.transform };
    textDrag = { id: c.id, op: null };
    holding++;
    const move = ev => {
      const at = onScreen(ev), op = { type: 'props', ids: [c.id], props: { transform: { ...t0, x: Math.round(t0.x + at.x - from.x), y: Math.round(t0.y + at.y - from.y) } } };
      textDrag.op = op;
      try { peek = { project: apply(ui.project, op).project, at: ui.state.playhead }; } catch { return; }
      drawPlayer();
    };
    const up = () => {
      screen.removeEventListener('pointermove', move); screen.removeEventListener('pointerup', up); screen.removeEventListener('lostpointercapture', up);
      const op = textDrag?.op;
      holding--;
      textDrag = null; peek = null;
      if (op && (op.props.transform.x !== t0.x || op.props.transform.y !== t0.y)) act(op); else drawPlayer();
    };
    screen.addEventListener('pointermove', move); screen.addEventListener('pointerup', up); screen.addEventListener('lostpointercapture', up);
  });
}

// ——— 右键片段的菜单：常用的几样和重选时段 ———
const canReselect = f => f && !f.track.locked && ['video', 'audio'].includes(f.item.kind) && ui.project.media[f.item.media]?.duration > 0;
function reselect() {
  const f = ui.sel.size === 1 ? findItem(ui.project, selected()[0]) : null;
  if (!canReselect(f)) return toast('选中一段视频或音频才能重选时段');
  if (ui.state.rate) play(0);
  openReselect(ui.project, f.item, tc, at => { finishing = true; try { act({ type: 'slip', id: f.item.id, in: at }); } finally { finishing = false; } });
}
function clipMenu(e) {
  const el = e.target.closest('.tl-clip');
  e.preventDefault();
  closeMenus();
  if (!el || el.closest('.tl-row.locked')) return;
  if (!ui.sel.has(el.dataset.id)) select([el.dataset.id]);
  const f = findItem(ui.project, el.dataset.id), av = ['video', 'audio'].includes(f.item.kind), detached = f.item.props.audioOff || f.item.props.from;
  const menu = h('div', 'tb-menu clip-menu', { role: 'menu' });
  const item = (text, action, enabled = true) => {
    const b = h('button', 'tb-item', { type: 'button', role: 'menuitem', 'data-menu': action });
    b.disabled = !enabled;
    b.append(Object.assign(h('span'), { textContent: text }));
    const key = keys[action]?.[0];
    if (key) b.append(Object.assign(h('kbd'), { textContent: label(key) }));
    b.addEventListener('click', () => { menu.remove(); run(action); });
    return b;
  };
  menu.append(
    item('复制', 'copy'), item('剪切', 'cut'), item('粘贴', 'paste', !!clipboard), item('删除', 'delete'), h('div', 'tb-menu-sep'),
    item('分割', 'split'), item('定格', 'freeze', f.item.kind === 'video' && !f.item.freeze), item(detached ? '还原音频' : '分离音频', 'detachAudio', f.item.kind === 'video' || !!detached),
    item(f.item.enabled ? '停用片段' : '启用片段', 'toggleEnabled'), h('div', 'tb-menu-sep'),
    item('重选时段', 'reselect', av && canReselect(f)),
  );
  menu.style.position = 'fixed';
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(e.clientY, innerHeight - r.height - 4)}px`;
  menu.style.bottom = 'auto';
}
function closeMenus() { for (const m of document.querySelectorAll('.tb-menu')) if (m.classList.contains('clip-menu')) m.remove(); else m.hidden = true; }

// ——— 侧栏与双布局切换：两栏（左预览、右侧栏） / 三栏（左素材与发布、中预览、右字幕与属性） ———
const LEFT_TABS = new Set(['media', 'publish']);
let layoutMode = localStorage.getItem('vibecut.layout') === 'three' ? 'three' : 'two';
const keptTabs = window.catboxKeep?.get('tabs') || {}, tabIn = (box, v, or) => (v && document.querySelector(`#${box} button[data-tab="${CSS.escape(v)}"]`) ? v : or);   // 刷新前看的那几栏
let sideTab = tabIn('side-tabs', keptTabs.sideTab, 'media'), leftTab = tabIn('left-tabs', keptTabs.leftTab, 'media'), rightTab = tabIn('side-tabs', keptTabs.rightTab, 'subs');
const paneVisible = name => (layoutMode === 'three' ? leftTab === name || rightTab === name : sideTab === name);

function setLayout(mode, { persist = true, fresh = false } = {}) {
  const next = mode === 'three' ? 'three' : 'two';
  const changedLayout = next !== layoutMode;
  layoutMode = next;
  if (persist) localStorage.setItem('vibecut.layout', layoutMode);
  document.body.dataset.layout = layoutMode;
  const leftPane = $('left-pane'), splitLeft = $('split-left'), sidePane = $('side'), subsPane = $('subs');
  const three = layoutMode === 'three';
  leftPane.hidden = !three;
  splitLeft.hidden = !three;
  if (three) {
    if (changedLayout) {
      if (LEFT_TABS.has(sideTab)) leftTab = sideTab; else rightTab = sideTab;
    }
    leftPane.append($('media-list'), $('publish'));
  } else {
    if (changedLayout) sideTab = LEFT_TABS.has(sideTab) ? leftTab : rightTab;
    sidePane.insertBefore($('media-list'), subsPane);
    sidePane.append($('publish'));
  }
  for (const b of document.querySelectorAll('#layout-switch .layout-btn')) {
    const on = b.dataset.layout === layoutMode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  clampLayoutWidths();
  if (history) {
    drawSide(fresh || (three && leftTab === 'publish'));
    requestAnimationFrame(() => drawPlayer());
  }
}

// fresh：发布页的封面、文案重新读（翻到那一页时）；别的时候改了工程只重画素材和属性
function drawSide(fresh = false) {
  window.catboxKeep?.set('tabs', { sideTab, leftTab, rightTab });
  if (layoutMode === 'three') {
    for (const b of document.querySelectorAll('#left-tabs button[data-tab]')) b.classList.toggle('on', b.dataset.tab === leftTab);
    for (const b of document.querySelectorAll('#side-tabs button[data-tab]')) b.classList.toggle('on', b.dataset.tab === rightTab);
    for (const pane of document.querySelectorAll('#left-pane > [data-pane]')) pane.hidden = pane.dataset.pane !== leftTab;
    for (const pane of document.querySelectorAll('#side > [data-pane]')) pane.hidden = pane.dataset.pane !== rightTab;
  } else {
    for (const b of document.querySelectorAll('#side-tabs button[data-tab]')) b.classList.toggle('on', b.dataset.tab === sideTab);
    for (const pane of document.querySelectorAll('#side > [data-pane]')) pane.hidden = pane.dataset.pane !== sideTab;
  }
  if (paneVisible('media')) drawMedia();
  if (paneVisible('props')) drawProps();
  if (paneVisible('subs')) drawSubs();
  if (fresh && paneVisible('publish')) drawDeliver();
  if (fresh && paneVisible('cues')) void notes?.load();
}

// 排期里能选的平台（编号同发布记录），按这个次序摆
const PLAN_NAMES = [['douyin', '抖音'], ['wechat', '视频号'], ['xiaohongshu', '小红书'], ['bilibili', 'B站'], ['youtube', 'YouTube'], ['x', 'X'], ['tiktok', 'TikTok']];
// 本地时间的「年-月-日T时:分」和 UTC ISO 互换（日期时间框用本地时间）
const localStamp = iso => { const d = new Date(iso), p = n => String(n).padStart(2, '0'); return iso && Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}` : ''; };

// 发布：这支视频的标题、标签、排期和封面（交付清单，跟自媒体「发布」那一页同一份）。上面一行标题框（选了 TikTok 时下面再一行英文标题框），下面标签（× 删、+ 加），
// 再下面排期：定在什么时候（日期时间框，清空是还没定）、发到哪几个平台（点一下选上、再点取消）、要不要给哪个平台单独定时刻（「各平台分开定时」展开，没单独定的跟上面走）；然后一行「预览成片」（drawFinal）；最下面三版封面：
// 竖的在左，两张横的在右边上下叠着；点封面放大看。改了就写回清单（排好的在管理的日历上看得到）。每次翻到这一页重新读
// 一次存完再存下一次，按点的先后到服务那边；重画这一页也等存完再读，不把刚改的读成旧的
let delivering = Promise.resolve();
async function drawDeliver() {
  const url = `/vibecut/deliver?path=${encodeURIComponent(docFile)}`;
  if (docFile) $('publish').replaceChildren(h('div', 'cb-loading cb-pane'));
  await delivering;
  const m = docFile ? await fetch(url, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null) : null;
  // 读失败不画成空的清单（照着空的改会把清单里的标题、标签盖掉）
  if (docFile && !m) return $('publish').replaceChildren(Object.assign(h('p', 'side-none'), { textContent: '没连接' }));
  const covers = m?.covers || [], tags = [...(m?.tags || [])];
  let title = m?.copy?.find(c => c.name === '标题')?.text || '', titleEn = m?.copy?.find(c => c.name === '英文标题')?.text || '';
  const plan = { at: m?.plan?.at || '', platforms: [...(m?.plan?.platforms || PLAN_NAMES.map(([p]) => p).filter(p => p !== 'x'))], times: { ...m?.plan?.times } };
  const put = what => (delivering = delivering.then(() => fetch(url, { method: 'PUT', body: JSON.stringify(what) }).then(r => { if (!r.ok) throw new Error(); }).catch(() => toast('没存上'))));
  // 只送动过的：页面开着的时候手机、Agent 可能改过别的
  const saveTag = (how, t) => put({ tags: { [how]: [t] } });
  const savePlan = what => put({ plan: { [what]: plan[what] } });
  const titleBox = h('input', 'pub-title', { type: 'text', placeholder: '标题', 'aria-label': '标题' });
  titleBox.value = title;
  titleBox.addEventListener('change', () => { const v = titleBox.value.replace(/\s+/g, ' ').trim(); titleBox.value = v; if (v !== title) { title = v; put({ title }); } });
  titleBox.addEventListener('keydown', e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); titleBox.blur(); } });
  // TikTok 用的英文标题（不填就用中文标题）：只在选了 TikTok 时露出来
  const enBox = h('input', 'pub-title pub-title-en', { type: 'text', placeholder: 'English title', 'aria-label': '英文标题', lang: 'en' });
  enBox.value = titleEn;
  enBox.hidden = !plan.platforms.includes('tiktok');
  enBox.addEventListener('change', () => { const v = enBox.value.replace(/\s+/g, ' ').trim(); enBox.value = v; if (v !== titleEn) { titleEn = v; put({ titleEn }); } });
  enBox.addEventListener('keydown', e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); enBox.blur(); } });
  const tagRow = h('div', 'pub-tags');
  const drawTags = () => {
    const add = h('button', 'tag-add', { type: 'button', title: '加标签', 'aria-label': '加标签' });
    add.textContent = '+';
    add.addEventListener('click', () => {
      const box = h('input', 'tag-input', { type: 'text', 'aria-label': '新标签' });
      let done = false;
      const finish = keep => {
        if (done) return;
        done = true;
        const v = box.value.replace(/^#/, '').replace(/\s+/g, ' ').trim();
        if (keep && v && !tags.includes(v)) { tags.push(v); saveTag('add', v); }
        drawTags();
      };
      box.addEventListener('keydown', e => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); finish(true); tagRow.querySelector('.tag-add')?.click(); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      box.addEventListener('blur', () => finish(true));
      add.replaceWith(box);
      box.focus();
    });
    tagRow.replaceChildren(...tags.map(t => {
      const tag = h('span', 'tag'), x = h('button', 'tag-x', { type: 'button', title: '删掉这个标签', 'aria-label': `删掉标签 ${t}` });
      x.textContent = '×';
      x.addEventListener('click', () => { tags.splice(tags.indexOf(t), 1); saveTag('drop', t); drawTags(); });
      tag.append(Object.assign(h('span', 'tag-text'), { textContent: t }), x);
      return tag;
    }), add);
  };
  drawTags();
  const planRow = h('div', 'pub-plan'), when = h('input', 'pub-at', { type: 'datetime-local', 'aria-label': '定时' }), picks = h('div', 'pub-platforms', { role: 'group', 'aria-label': '发到哪些平台' });
  when.value = localStamp(plan.at);
  // 分开定时：要发的平台一行一个框，没单独定的显示上面的时刻、跟着它变
  const each = h('div', 'pub-each', { role: 'group', 'aria-label': '各平台分开定时' }), eachOpen = h('button', 'pub-each-open', { type: 'button' }), eachRows = new Map();
  let spread = plan.platforms.some(p => plan.times[p]);
  const syncEach = () => {
    const own = plan.platforms.filter(p => plan.times[p]).length;
    eachOpen.textContent = own ? `各平台分开定时（${own} 个）` : '各平台分开定时';
    eachOpen.setAttribute('aria-expanded', String(spread));
    each.hidden = !spread;
    for (const [p, { row, box, back }] of eachRows) {
      const mine = plan.times[p], stamp = localStamp(mine || plan.at);
      row.hidden = !plan.platforms.includes(p);
      row.classList.toggle('own', !!mine);
      back.hidden = !mine;
      if (box.value !== stamp) box.value = stamp;
    }
  };
  const setOwn = (p, at) => {
    if (at === (plan.times[p] || '')) return syncEach();
    if (at) plan.times[p] = at; else delete plan.times[p];
    syncEach();
    put({ plan: { times: { [p]: at } } });
  };
  for (const [p, name] of PLAN_NAMES) {
    const row = h('div', 'pub-each-row', { 'data-p': p }), label = h('label'), box = h('input', 'pub-at', { type: 'datetime-local' }), back = h('button', 'pub-each-back', { type: 'button', title: '跟上面的时间一致' });
    label.append(Object.assign(h('span'), { textContent: name }), box);
    back.textContent = '跟随';
    // 改成跟上面一样、或清空，就是不单独定
    box.addEventListener('change', () => { const t = box.value ? new Date(box.value) : null, at = t && Number.isFinite(t.getTime()) ? t.toISOString() : ''; setOwn(p, at === plan.at ? '' : at); });
    back.addEventListener('click', () => setOwn(p, ''));
    row.append(label, back);
    eachRows.set(p, { row, box, back });
    each.append(row);
  }
  eachOpen.addEventListener('click', () => { spread = !spread; syncEach(); });
  syncEach();
  when.addEventListener('change', () => {
    const t = when.value ? new Date(when.value) : null;
    const at = t && Number.isFinite(t.getTime()) ? t.toISOString() : '';
    if (at !== plan.at) { plan.at = at; savePlan('at'); syncEach(); }
  });
  picks.append(...PLAN_NAMES.map(([p, name]) => {
    const b = h('button', 'pub-platform', { type: 'button', 'data-p': p, 'aria-pressed': String(plan.platforms.includes(p)) });
    b.textContent = name;
    b.addEventListener('click', () => {
      const on = !plan.platforms.includes(p);
      plan.platforms = PLAN_NAMES.map(([x]) => x).filter(x => (x === p ? on : plan.platforms.includes(x)));
      b.setAttribute('aria-pressed', String(on));
      enBox.hidden = !plan.platforms.includes('tiktok');
      savePlan('platforms');
      syncEach();
    });
    return b;
  }));
  planRow.append(when, picks, eachOpen, each);
  const status = h('div', 'pub-status', { hidden: '' });
  void drawPlanStatus(status);
  const final = h('div', 'pub-final');
  void drawFinal(final);
  const grid = h('div', 'pub-covers');
  grid.append(...covers.map(c => {
    const img = h('img', null, { src: c.url, alt: c.name, title: c.name });
    img.addEventListener('click', () => showViewer({ kind: 'image', src: c.url, name: c.name }));
    img.addEventListener('error', () => img.remove());
    return img;
  }));
  $('publish').replaceChildren(titleBox, enBox, tagRow, planRow, status, final, covers.length ? grid : Object.assign(h('p', 'side-none'), { textContent: '还没有封面' }));
}

// 这一版导出的成片（final/ 里的那个文件）：导出过就有「预览成片」，点开弹窗直接放；旁边写跟现在的工程对不对得上。
// 这一行露着时隔几秒问一次：Agent 刚导好、工程又改了，都自己跟上
const FINAL_SAYS = { current: '跟当前工程一致', stale: '导出后工程又改过', partial: '成片不完整，要重新导出', unknown: '认不出是不是当前版本' };
async function drawFinal(box) {
  if (!docFile) return;
  box.replaceChildren(h('span', 'cb-loading inline'));
  let drawn = '', shown = [];
  const make = exporter(() => box.replaceChildren(...shown, ...make.parts));
  for (let first = true; first || box.isConnected; first = false) {
    if (first || (box.offsetParent && !document.hidden && !window.__cupcatAsleep)) {
      const m = await fetch(`/vibecut/final?path=${encodeURIComponent(docFile)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
      const key = JSON.stringify(m);
      // 问不到时留着上次的，第一次就问不到才写
      if ((m && key !== drawn) || !drawn) {
        drawn = key;
        const says = h('span', `pub-final-says ${m?.state || ''}`);
        says.textContent = !m ? '没连接' : FINAL_SAYS[m.state] || '这一版还没有导出成片';
        const open = m?.url && h('button', 'pub-final-open', { type: 'button' });
        if (open) {
          open.textContent = '预览成片';
          open.addEventListener('click', () => { if (ui.state.rate) play(0); showViewer({ kind: 'video', src: m.url, name: m.name, note: says.textContent, begin: true }); });
        }
        shown = open ? [open, says] : [says];
        box.replaceChildren(...shown, ...make.parts);
      }
      await make.look();
    }
    await new Promise(r => setTimeout(r, make.busy ? 1500 : 4000));
  }
}

// 「导出」：跟手机剪辑页同一组接口（/edit/cut/export，media/edit/cut-tools.mjs），导这一版到 final/；没有这组接口的（单独跑的剪辑服务）不出现
const EXPORT_WHY = {
  loudness: '还没做响度，先让 Agent 在工程里做好响度再导', loud: '响度没达到目标，让 Agent 调好再导',
  changed: '导出的时候工程改了，重新导一次', interrupted: '上次导到一半断了，重新导一次', failed: '导出没成，再试一次；还不行就让 Agent 看看', offline: '没连上电脑',
  captions: '有几句字幕在声音里对不上，让 Agent 对一遍再导',
};
function exporter(redraw) {
  const go = h('button', 'cue-btn', { type: 'button' }), halt = h('button', 'cue-btn', { type: 'button' }), why = h('span', 'pub-final-says stale');
  halt.textContent = '取消';
  const me = { parts: [], busy: false, look: () => call(false) };
  let sent = 0;
  const paint = s => {
    me.busy = ['running', 'fixing'].includes(s.status);
    go.textContent = s.status === 'running' ? `导出中 ${s.progress || 0}%` : s.status === 'fixing' ? '调响度中…' : '导出';
    go.disabled = me.busy; halt.disabled = false;
    why.textContent = s.status === 'failed' ? EXPORT_WHY[s.why] || EXPORT_WHY.failed : '';
    // 已经有对得上的成片就不用再导
    const parts = s.status === 'none' || s.status === 'done' ? [] : [go, ...(me.busy ? [halt] : []), ...(why.textContent ? [why] : [])];
    if (parts.length !== me.parts.length || parts.some((p, i) => p !== me.parts[i])) { me.parts = parts; redraw(); }
  };
  // post：开始导（tail 是 /cancel 就是停）；不是就问一次。先问的晚到就不用
  async function call(post, tail = '') {
    const { id, variant = '' } = notes?.state || {}, n = ++sent;
    if (!id) return;
    const r = await fetch(`/edit/cut/export${tail}${post ? '' : `?${new URLSearchParams({ id, variant })}`}`, post ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant }) } : { cache: 'no-store' }).then(x => (x.ok ? x.json() : null), () => null);
    if (n !== sent) return;
    if (r?.status) paint(r); else if (post) paint({ status: 'failed', why: 'offline' });
  }
  go.addEventListener('click', async () => { go.disabled = true; await saving; void call(true); });
  halt.addEventListener('click', () => { halt.disabled = true; void call(true, '/cancel'); });
  return me;
}

// 排期下面各平台实际定好没有：向自媒体问这支视频（工程在 <视频>/project/ 下，按 <视频> 名找）的剪辑清单和发布日历，
// 上面一行定在哪天几点、还有多久，下面每个平台一行「平台 时刻 已定时/已发出」；单独跑（没有自媒体）或还没定时就不显示
const STATUS_NAMES = { douyin: '抖音', weixin: '视频号', wechat: '视频号', xiaohongshu: '小红书', bilibili: 'B站', youtube: 'YouTube', tiktok: 'TikTok', weibo: '微博', x: 'X' };
async function drawPlanStatus(box) {
  const name = (docFile || '').split(/[\\/]/).slice(-3, -2)[0] || '';
  if (!name) return;
  const get = u => fetch(u, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
  const [sr, cr] = await Promise.all([get('/api/edit/sessions?offset=0&limit=200'), get('/api/calendar')]);
  const s = (sr?.sessions || []).find(x => x.scheduled && (x.id === `p:${name}` || x.title === name));
  if (!s) return;
  const cal = (cr?.videos || []).filter(v => !v.planned);   // 只是排好、还没去平台定的不算
  const sameTitle = v => !!(v.title && s.title && (v.title === s.title || v.title.includes(s.title) || s.title.includes(v.title)));
  const byTitle = cal.filter(v => v.scheduled && sameTitle(v));
  const byTime = cal.filter(v => v.at === s.when);
  const got = byTitle.length ? byTitle : byTime.length === 1 ? byTime : [];
  const seen = new Map();
  for (const v of got) for (const p of v.platforms || []) if (!seen.has(p.p) || p.at > seen.get(p.p).at) seen.set(p.p, { p: p.p, at: p.at || 0, on: !!p.scheduled });
  // 各平台时刻不一样时，上面一行写最近要发的那个
  const ahead = [...seen.values()].filter(x => x.on && x.at > Date.now()).map(x => x.at);
  const at = ahead.length ? Math.min(...ahead) : Number(s.when) || Math.max(0, ...[...seen.values()].map(x => x.at));
  if (!at && !seen.size) return;
  const clock = d => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const ms = at - Date.now(), hours = Math.round(ms / 36e5);
  const left = h('p', 'pub-left');
  const d0 = new Date(at), year = d0.getFullYear() !== new Date().getFullYear() ? `${d0.getFullYear()} 年 ` : '';
  const togo = ms <= 0 ? '已经到点' : hours < 48 ? `还有 ${Math.max(1, hours)} 小时` : `还有 ${Math.round(ms / 864e5)} 天`;
  left.textContent = at ? `定在 ${year}${d0.getMonth() + 1} 月 ${d0.getDate()} 日 周${'日一二三四五六'[d0.getDay()]} ${clock(d0)} · ${togo}` : '';
  const rows = [...seen.values()].map(({ p, at: t, on }) => {
    const row = h('div', 'pub-st-row'), d = new Date(t), out = !on && t && t <= Date.now();
    const st = h('span', `pub-st${out ? ' out' : ''}`);
    st.textContent = out ? '已发出' : '已定时';
    row.append(Object.assign(h('b'), { textContent: STATUS_NAMES[p] || p }), Object.assign(h('time'), { textContent: t ? (t === at ? clock(d) : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${clock(d)}`) : '' }), st);
    return row;
  });
  box.replaceChildren(left, ...rows);
  box.hidden = false;
}

// 点素材、点封面、点「预览成片」弹出来看：视频、音频带播放条（begin 才打开就放），图片原样；note 是名字后面的一句说明；读到之前转圈，放不了写一句话；点外面、点 ×、按 Esc 关
function showViewer({ kind, src, name, note = '', begin = false }) {
  const dialog = h('dialog', kind, { id: 'viewer', 'aria-label': name || '预览' }), head = h('div', 'viewer-head'), close = h('button', 'viewer-close', { type: 'button', 'aria-label': '关掉' });
  close.textContent = '×';
  head.append(Object.assign(h('h2', null, { translate: 'no' }), { textContent: name || '' }), ...(note ? [Object.assign(h('span', 'viewer-note'), { textContent: note })] : []), close);
  const el = kind === 'image' ? h('img', null, { src, alt: name || '' }) : h(kind, null, { src, controls: '', preload: 'metadata' });
  const body = h('div', 'viewer-body');
  body.append(el);
  if (kind === 'video') {
    const wait = h('div', 'cb-loading cb-cover');
    body.classList.add('waiting');
    body.append(wait);
    el.addEventListener('loadeddata', () => { wait.remove(); body.classList.remove('waiting'); });
    el.addEventListener('error', () => { if (el.getAttribute('src')) body.replaceChildren(Object.assign(h('p', 'viewer-bad'), { textContent: '这个视频放不了' })); });
  }
  dialog.append(head, body);
  const shut = () => dialog.close();
  close.addEventListener('click', shut);
  dialog.addEventListener('click', e => { if (e.target === dialog) shut(); });
  dialog.addEventListener('close', () => { if (el.pause) { el.pause(); el.removeAttribute('src'); el.load(); } dialog.remove(); });
  document.getElementById('viewer')?.close();
  document.body.append(dialog);
  dialog.showModal();
  close.blur();
  if (begin) el.play().catch(() => {});
  return dialog;
}

// 字幕：字幕轨上所有的字幕按时间排成一列，一条一个框，挨着往下改：回车改完跳到下一条，点哪条播放头就到哪条；放到哪条哪条亮
const captionTracks = p => p.tracks.filter(t => t.type === 'text' && t.role === 'captions');
const stamp = f => { const s = f / ui.project.fps; return `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}.${Math.floor(s * 10 % 10)}`; };
function drawSubs() {
  const pane = $('subs'), items = captionTracks(ui.project).flatMap(t => t.items).sort((a, b) => a.start - b.start), key = items.map(c => c.id).join();
  if (pane.dataset.key !== key || !pane.firstChild) {
    pane.dataset.key = key;
    if (!items.length) { pane.replaceChildren(Object.assign(h('p', 'side-none'), { textContent: '还没有字幕' })); return; }
    pane.replaceChildren(...items.map(c => {
      const row = h('div', 'sub-row', { 'data-id': c.id }), time = h('span', 'sub-time'), area = h('textarea', 'sub-text', { rows: 1, 'data-id': c.id });
      const commit = () => { const now = findItem(ui.project, c.id)?.item; if (now && area.value !== (now.props.text || '')) act({ type: 'text', id: c.id, value: area.value }); };
      area.addEventListener('focus', () => { const now = findItem(ui.project, c.id)?.item; if (!now) return; if (ui.state.rate) play(0); select([c.id], true); seek(now.start); });
      area.addEventListener('change', commit);
      area.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        commit();
        const next = row.nextElementSibling?.querySelector('textarea');
        if (next) next.focus(); else area.blur();
      });
      row.append(time, area);
      return row;
    }));
  }
  for (const row of pane.querySelectorAll('.sub-row')) {
    const c = findItem(ui.project, row.dataset.id)?.item, area = row.querySelector('textarea');
    if (!c) continue;
    row.querySelector('.sub-time').textContent = stamp(c.start);
    if (document.activeElement !== area) area.value = c.props.text || '';
    const picked = ui.sel.has(c.id);
    // 时间轴上新选中的那条：亮起来、滚到看得见的地方
    if (picked && !row.classList.contains('picked')) row.scrollIntoView({ block: 'nearest' });
    row.classList.toggle('picked', picked);
  }
  nowSub();
}
// 播放头在哪条字幕上，那条亮；放着的时候跟着滚，正在放的那条一直看得见
function nowSub() {
  if (!paneVisible('subs')) return;
  const f = ui.state.playhead;
  for (const row of $('subs').querySelectorAll('.sub-row')) {
    const c = findItem(ui.project, row.dataset.id)?.item, now = !!c && f >= c.start && f < end(c);
    if (now && !row.classList.contains('now') && ui.state.rate) row.scrollIntoView({ block: 'nearest' });
    row.classList.toggle('now', now);
  }
}

// 属性：选中一条字幕或文字时改它的字（回车或点别处算改完，Shift+回车换行）；选中一段视频、音频时换它的版本
function drawProps() {
  const pane = $('props'), ids = [...ui.sel], f = ids.length === 1 ? findItem(ui.project, ids[0]) : null, c = f?.item.kind === 'text' ? f.item : null;
  const field = pane.querySelector('textarea');
  // 正在打字的框不重画
  if (c && field && field.dataset.id === c.id && document.activeElement === field) return;
  // 正在填倍数、拖滑杆的不重画
  const typing = document.activeElement;
  if (typing && f && pane.contains(typing) && typing.matches('.prop-speed-in, .prop-speed-slide[data-drag]') && typing.dataset.id === f.item.id) return;
  if (!c) {
    const rows = f ? [...faceRows(f.item, f.track), ...speedRows(f.item, f.track), ...versionRows(f.item)] : [];
    pane.replaceChildren(...(rows.length ? rows : [Object.assign(h('p', 'side-none'), { textContent: f ? '这一段没有能在这里改的' : ids.length ? '一次选一段才能改' : '在时间轴上点一段，在这里改它的字、速度或版本' })]));
    return;
  }
  const box = h('div', 'prop'), label = h('label', null, { for: 'prop-text' }), area = h('textarea', null, { id: 'prop-text', 'data-id': c.id, rows: 4 });
  label.textContent = '文字';
  area.value = c.props.text || '';
  const commit = () => { const now = findItem(ui.project, c.id)?.item; if (now && area.value !== (now.props.text || '')) act({ type: 'text', id: c.id, value: area.value }); };
  area.addEventListener('change', commit);
  area.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); commit(); area.blur(); } });
  box.append(label, area);
  pane.replaceChildren(box);
}

// 视频、音频片段的速度：滑杆（对数刻度 0.1x–10x，1x 在正中、挨近了吸上去）拖着看数字、松手生效，一次拖动只记一步；
// 框里能填 0.1 到 100 倍（回车或离开框生效）。片段长度跟着倍数变（核心库的 speed 操作，跟命令行同一套）。定格的片段不能变速，不画
const SPEED_LO = 0.1, SPEED_HI = 10, SLIDE = 1000;
const slideOf = v => Math.round(Math.log(Math.min(SPEED_HI, Math.max(SPEED_LO, v)) / SPEED_LO) / Math.log(SPEED_HI / SPEED_LO) * SLIDE);
const speedOfSlide = n => { const v = SPEED_LO * (SPEED_HI / SPEED_LO) ** (n / SLIDE); return Math.abs(v - 1) < 0.04 ? 1 : Math.round(v * 100) / 100; };
function speedRows(c, track) {
  if ((c.kind !== 'video' && c.kind !== 'audio') || c.freeze) return [];
  const now = c.speed || 1, box = h('div', 'prop'), label = h('label', null, { for: 'prop-speed' }), line = h('div', 'prop-speed');
  label.textContent = '速度';
  const off = track.locked ? { disabled: '' } : {};
  const slider = h('input', 'prop-speed-slide', { 'data-id': c.id, type: 'range', min: '0', max: String(SLIDE), step: '1', 'aria-label': '速度', ...off });
  slider.value = String(slideOf(now));
  const input = h('input', 'prop-speed-in', { id: 'prop-speed', type: 'number', min: '0.1', max: '100', step: '0.05', inputmode: 'decimal', 'data-id': c.id, 'aria-label': '自定义倍数', ...off });
  const show = v => { input.value = String(Math.round(v * 100) / 100); };
  show(now);
  const cur = () => findItem(ui.project, c.id)?.item.speed || 1;
  // 改完（或改不了，比如素材不够长）都照工程里现在的倍数摆回滑杆和框
  const set = v => { if (Number.isFinite(v) && Math.abs(v - cur()) > 1e-9) act({ type: 'speed', id: c.id, value: v }); show(cur()); slider.value = String(slideOf(cur())); };
  // 按着拖的时候别的改动来了也不重画这一栏（松手才生效）
  slider.addEventListener('pointerdown', () => { slider.dataset.drag = '1'; });
  slider.addEventListener('input', () => show(speedOfSlide(Number(slider.value))));
  slider.addEventListener('change', () => { delete slider.dataset.drag; set(speedOfSlide(Number(slider.value))); });
  slider.addEventListener('pointerup', () => { delete slider.dataset.drag; });
  // 双击滑杆回到 1x
  slider.addEventListener('dblclick', () => set(1));
  const commit = () => { const v = Math.round(Number(input.value) * 100) / 100; if (!(v >= 0.1 && v <= 100)) { toast('变速在 0.1 到 100 倍之间'); show(cur()); return; } set(v); };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } e.stopPropagation(); });
  const x = h('span', 'prop-speed-x'); x.textContent = 'x';
  line.append(slider, input, x);
  box.append(label, line);
  return [box];
}

// 这一段里的脸：每人一行，一张小图、几种挡法。挡法记在人身上，同一个人在哪一段都一样；不用挡脸的工程不画，没找过、没找全的说一声
function faceRows(c, track) {
  const p = ui.project, m = decorOf(p, c.media), why = decorProblem(p, c);
  if (!m?.faces && !why) return [];
  const box = h('div', 'prop prop-faces'), label = h('label');
  label.textContent = '挡脸'; box.append(label);
  if (why) { const s = h('p', 'prop-warn'); s.textContent = '这一段有脸没找全，不能导出，让 Agent 重新找一次脸'; box.append(s); }
  const [a, b] = usedRange(p, c), seen = new Map(), stickers = [...new Set(Object.values(p.people || {}).map(x => x.cover?.media).filter(Boolean))];
  for (const t of m?.faces?.tracks || []) for (const r of t.runs) if (r[0][0] < b && r.at(-1)[0] >= a && !seen.has(t.who)) {
    const k = r.filter(q => q[0] >= a && q[0] < b).reduce((x, q) => (!x || q[3] * q[4] > x[3] * x[4] ? q : x), null) || [Math.max(a, r[0][0]), ...boxAt({ runs: [r] }, Math.max(a, r[0][0]))];
    seen.set(t.who, k);
  }
  for (const [who, [f, x, y, w, high]] of seen) {
    const line = h('div', 'prop-face'), img = h('img', null, { alt: '', loading: 'lazy' }), side = Math.max(2, Math.round(Math.min(m.width, m.height, Math.max(w * m.width, high * m.height) * 1.6))), at = (v, size) => Math.min(size - side, Math.max(0, Math.round(v * size - side / 2)));
    img.src = `${mediaSrc(m).replace('/vibecut/file?', '/vibecut/thumbs?')}&at=${f / p.fps}&box=${at(x, m.width)},${at(y, m.height)},${side}`;
    const name = h('span', 'prop-face-name', { translate: 'no' }); name.textContent = p.people?.[who]?.name || '';
    const now = coverOf(p, { who }), list = h('div', 'prop-choices', { role: 'group', 'aria-label': '怎么挡' });
    for (const [kind, text] of Object.entries(COVERS)) {
      if (kind === 'sticker' && !stickers.length) continue;
      const btn = h('button', 'prop-choice', { type: 'button', 'aria-pressed': String(now.kind === kind), ...(track.locked ? { disabled: '' } : {}) });
      btn.textContent = text;
      btn.addEventListener('click', () => { if (now.kind !== kind) act({ type: 'person', id: who, cover: { kind, ...(kind === 'sticker' ? { media: stickers[0] } : {}) } }); });
      list.append(btn);
    }
    line.append(img, name, list); box.append(line);
  }
  return seen.size || why ? [box] : [];
}

// 视频、音频片段的版本：同一个原片做出来的（降噪、抠像……）在这里点着换。视频分「画面」「声音」两行（声音只列跟现在的画面从原片同一帧做起的），音频只有「声音」；只有原片的不画
function versionRows(c) {
  const p = ui.project;
  if ((c.kind !== 'video' && c.kind !== 'audio') || !p.media[c.media]) return [];
  const all = versionsOf(p, c.media), root = rootOf(p, c.media), name = id => p.media[id].label || p.media[id].name || id;
  const row = (title, choices) => {
    if (choices.length < 2) return null;
    const box = h('div', 'prop'), label = h('label'), list = h('div', 'prop-choices', { role: 'group', 'aria-label': title });
    label.textContent = title;
    list.append(...choices.map(([text, on, op]) => {
      const b = h('button', 'prop-choice', { type: 'button', 'aria-pressed': String(on) });
      b.textContent = text;
      b.addEventListener('click', () => { if (!on) act(op); });
      return b;
    }));
    box.append(label, list);
    return box;
  };
  const pick = id => ({ type: 'version', id: c.id, media: id });
  if (c.kind === 'audio') return [row('声音', all.filter(id => p.media[id].audio).map(id => [id === root ? '原声' : name(id), c.media === id, pick(id)]))].filter(Boolean);
  const pictures = all.filter(id => p.media[id].video && p.media[id].duration > 0).map(id => [id === root ? '原片' : name(id), c.media === id, pick(id)]);
  const sounds = all.filter(id => !p.media[id].video && p.media[id].audio && offsetOf(p, id) === offsetOf(p, c.media)).map(id => [name(id), c.props.sound === id, pick(id)]);
  return [row('画面', pictures), row('声音', sounds.length ? [['原声', !c.props.sound, { type: 'props', ids: [c.id], props: { sound: null } }], ...sounds] : [])].filter(Boolean);
}

// 播放器和侧栏中间那条线：拖它改侧栏宽度；上下两栏中间那条线：拖它改时间轴高度。都记在本机，下次打开还是这样
// 侧栏在右、时间轴在下，所以往左、往上拖是变大
const SIDE_MIN = 160, LEFT_MIN = 160, PLAYER_MIN_TWO = 320, PLAYER_MIN_THREE = 220, TOP_MIN = 220, BOTTOM_MIN = 160;
const savedPx = key => { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : 0; };
function leftWidth(px) {
  const wsW = $('workspace').clientWidth;
  if (wsW <= 0) return px;
  const rightW = $('side').getBoundingClientRect().width || SIDE_MIN;
  const max = Math.max(LEFT_MIN, wsW - PLAYER_MIN_THREE - rightW - 10);
  const w = Math.round(Math.max(LEFT_MIN, Math.min(max, px)));
  $('workspace').style.setProperty('--left3', `${w}px`);
  return w;
}
function sideWidth(px) {
  const wsW = $('workspace').clientWidth;
  if (wsW <= 0) return px;
  if (layoutMode === 'three') {
    const leftW = $('left-pane').getBoundingClientRect().width || LEFT_MIN;
    const max = Math.max(SIDE_MIN, wsW - PLAYER_MIN_THREE - leftW - 10);
    const w = Math.round(Math.max(SIDE_MIN, Math.min(max, px)));
    $('workspace').style.setProperty('--side3', `${w}px`);
    return w;
  }
  const max = Math.max(240, wsW - PLAYER_MIN_TWO - 5);
  const w = Math.round(Math.max(240, Math.min(max, px)));
  $('workspace').style.setProperty('--side', `${w}px`);
  return w;
}
// 切布局或窗口缩放时把记住的栏宽收进当前容器宽度里，避免右侧栏（及右上角布局切换图标）被挤出视口
function clampLayoutWidths() {
  const ws = $('workspace'), wsW = ws.clientWidth;
  if (wsW <= 0) return;
  if (layoutMode === 'three') {
    const l = savedPx('vibecut.left3'), r = savedPx('vibecut.side3');
    const budget = Math.max(0, wsW - PLAYER_MIN_THREE - 10);
    if (l > 0 || r > 0) {
      if (budget < LEFT_MIN + SIDE_MIN) {
        ws.style.removeProperty('--left3');
        ws.style.removeProperty('--side3');
      } else {
        let lw = l || Math.round(budget / 2), rw = r || Math.round(budget / 2);
        if (lw + rw > budget) {
          const scale = budget / (lw + rw);
          lw = Math.max(LEFT_MIN, Math.floor(lw * scale));
          rw = Math.max(SIDE_MIN, budget - lw);
          if (lw + rw > budget) lw = Math.max(LEFT_MIN, budget - rw);
        }
        if (l > 0) ws.style.setProperty('--left3', `${lw}px`); else ws.style.removeProperty('--left3');
        if (r > 0) ws.style.setProperty('--side3', `${rw}px`); else ws.style.removeProperty('--side3');
      }
    } else {
      ws.style.removeProperty('--left3');
      ws.style.removeProperty('--side3');
    }
  } else {
    const s = savedPx('vibecut.side');
    if (s > 0) {
      const max = Math.max(240, wsW - PLAYER_MIN_TWO - 5);
      ws.style.setProperty('--side', `${Math.round(Math.max(240, Math.min(max, s)))}px`);
    } else {
      ws.style.removeProperty('--side');
    }
  }
}
// 时间轴这一块（工具条下面）多高
function bottomHeight(px) {
  const max = innerHeight - TOP_MIN - 5 - $('toolbar').offsetHeight;
  const h = Math.round(Math.max(BOTTOM_MIN, Math.min(max, px)));
  document.body.style.setProperty('--bottom', `${h}px`);
  return h;
}
function splitter(bar, keyOf, size, start, axis, dir = -1) {
  const getKey = typeof keyOf === 'function' ? keyOf : () => keyOf;
  if (axis === 'y') {
    const saved = savedPx(getKey());
    if (saved > 0) size(saved);
  }
  bar.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const at = ev => dir * (axis === 'x' ? ev.clientX : ev.clientY), p0 = at(e), s0 = start();
    bar.classList.add('dragging'); document.body.classList.add('splitting'); document.body.classList.toggle('rows', axis === 'y');
    const move = ev => size(s0 + at(ev) - p0);
    const up = ev => {
      bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('lostpointercapture', up);
      bar.classList.remove('dragging'); document.body.classList.remove('splitting', 'rows');
      localStorage.setItem(getKey(), String(size(s0 + at(ev) - p0)));
      render();
    };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('lostpointercapture', up);
  });
}
function mountSplit() {
  clampLayoutWidths();
  new ResizeObserver(clampLayoutWidths).observe($('workspace'));
  splitter($('split-left'), 'vibecut.left3', leftWidth, () => $('left-pane').getBoundingClientRect().width, 'x', 1);
  splitter($('split'), () => (layoutMode === 'three' ? 'vibecut.side3' : 'vibecut.side'), sideWidth, () => $('side').getBoundingClientRect().width, 'x', -1);
  splitter($('hsplit'), 'vibecut.bottom', bottomHeight, () => $('timeline').getBoundingClientRect().height, 'y', -1);
}

// ——— 素材：视频、图像、音频三段；按住拖到时间轴，点＋加到播放头处。格子按素材自己的宽高比，一样高 ———
// 图片放进时间轴先给 3 秒
const IMAGE_SECONDS = 3;
const mediaKind = m => m.graphic ? 'graphic' : !m.video ? 'audio' : m.duration > 0 ? 'video' : 'image';
const KIND_NAMES = [['video', '视频'], ['image', '图像'], ['graphic', '动画'], ['audio', '音频']];
// 素材栏只露原片：从它做出来的版本（降噪、抠像……）收在它这一格里（格子叠着画），片段在「属性」里换版本
function drawMedia() {
  const p = ui.project, list = $('media-list'), all = Object.entries(p.media).filter(([id]) => rootOf(p, id) === id).reverse();   // 后加进来的在前，刚传的不用翻
  list.replaceChildren(...KIND_NAMES.filter(([kind]) => all.some(([, m]) => mediaKind(m) === kind)).map(([kind, title]) => {
    const group = h('section', 'media-group', { 'data-kind': kind }), head = h('h3'), tiles = h('div', 'tiles');
    head.textContent = title;
    tiles.append(...tilesOf(all.filter(([, m]) => mediaKind(m) === kind)));
    group.append(head, tiles);
    return group;
  }));
}
// 素材、片段上写的名字：后台看过画面起的那个，没有的写文件名（片段改过名的照改的写）
ui.nameOf = (id, name) => { const p = ui.project, root = p?.media[id] && rootOf(p, id), hit = root && ui.named?.get(root); return hit && (!name || name === p.media[id].name || name === p.media[root].name) ? window.cueKit.nameOf(hit) : name || p?.media[id]?.name || id || ''; };
addEventListener('cupcatlang', () => { if (!ui.named?.size) return; if (paneVisible('media')) drawMedia(); tl.render(); });
function tilesOf(entries) {
  const p = ui.project;
  return entries.map(([id, m]) => {
    const kind = mediaKind(m), what = { kind: kind === 'graphic' ? 'video' : kind, media: id, name: m.name || '', duration: kind === 'image' ? IMAGE_SECONDS * p.fps : m.graphic ? m.fresh?.frames || 5 * p.fps : m.duration };
    const tile = h('div', `tile ${kind}${versionsOf(p, id).length > 1 ? ' stack' : ''}`, { 'data-media': id, title: ui.nameOf(id) }), name = h('span', 'tile-name', { translate: 'no' }), add = h('button', 'tile-add', { type: 'button', title: '添加到轨道', 'aria-label': '添加到轨道' });
    name.textContent = ui.nameOf(id);
    add.textContent = '+';
    add.addEventListener('click', () => addAtPlayhead(what));
    const shot = thumbs(p, m);
    if (kind !== 'audio') tile.style.aspectRatio = `${m.width || p.width} / ${m.height || p.height}`;
    if (shot) {
      // 素材的第一帧：拼图的第一张
      const pic = h('i', 'tile-thumb');
      pic.style.backgroundImage = `url("${shot.image || shot.url}")`;
      pic.style.backgroundSize = shot.image ? '100% 100%' : '2000% auto';
      tile.classList.add('shot');
      tile.append(pic);
    }
    if (kind === 'audio' && wave(m)) {
      // 音频素材格上画整条波形
      const art = h('canvas', 'tile-wave');
      tile.append(art);
      const paint = () => { const peaks = peaksOf(wave(m), paint); if (peaks && art.isConnected) { art.width = art.clientWidth || 160; art.height = art.clientHeight || 60; paintWhole(art, peaks, m.duration / p.fps); } };
      requestAnimationFrame(paint);
    }
    tile.append(name, add);
    if (kind !== 'image' && kind !== 'graphic') tile.append(Object.assign(h('span', 'tile-time'), { textContent: span(m.duration) }));
    tile.addEventListener('pointerdown', e => { if (e.button === 0 && !e.target.closest('.tile-add')) dragMedia(e, tile, what); });
    return tile;
  });
}
const itemOf = what => ({ kind: what.kind, name: what.name, duration: what.duration, ...(what.media ? { media: what.media } : {}), ...(what.props ? { props: what.props } : {}) });
function addAtPlayhead(what) {
  const p = ui.project, at = ui.state.playhead;
  if (['video', 'image'].includes(what.kind)) return act({ type: 'add', item: itemOf(what), track: mainTrack(p).id, at });
  const t = p.tracks.find(x => x.type === what.kind && !x.locked);
  act({ type: 'add', item: itemOf(what), ...(t ? { track: t.id } : { newTrack: { type: what.kind } }), at });
}
function dragMedia(e, tile, what) {
  const x0 = e.clientX, y0 = e.clientY;
  let ghost = null, drop = null;
  // 抓在页面根上：拖着的时候素材栏重画、格子换了，松手也收得到
  const root = document.documentElement;
  root.setPointerCapture(e.pointerId);
  holding++;
  const move = ev => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      ghost = tile.cloneNode(true); ghost.classList.add('ghost'); document.body.append(ghost);
      drop = tl.dragIn({ kind: what.kind, media: what.media, item: itemOf(what) });
    }
    ghost.style.transform = `translate(${ev.clientX + 8}px, ${ev.clientY + 8}px)`;
    drop.over(ev);
  };
  const up = ev => {
    root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', up); root.removeEventListener('pointercancel', up); root.removeEventListener('lostpointercapture', up);
    holding--;
    if (!ghost) { const m = ui.project.media[what.media]; if (ev.type === 'pointerup' && m) showViewer({ kind: what.kind, src: mediaSrc(m), name: ui.nameOf(what.media) }); return; }
    ghost.remove();
    if (ev.type === 'pointerup') drop.drop(ev); else drop.cancel();
  };
  root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up); root.addEventListener('lostpointercapture', up);
  e.preventDefault();
}

// ——— 播放：J K L 和空格；按帧走 ———
let last = 0, looping = false, loopSpan = null;   // loopSpan：选版时来回放的那一段
function loop(t) {
  if (!ui.state.rate) { looping = false; return; }
  try {
    const dt = last ? Math.min(0.25, Math.max(0, (t - last) / 1000)) : 0; last = t;
    ui.state.pos += ui.state.rate * ui.project.fps * dt;
    const stopAt = Math.max(0, total() - 1);
    if ((ui.state.rate > 0 && ui.state.pos >= stopAt) || (ui.state.rate < 0 && ui.state.pos <= 0)) { ui.state.pos = Math.min(stopAt, Math.max(0, ui.state.pos)); ui.state.rate = 0; }
    const pos = ui.state.pos;
    seek(loopSpan && pos >= loopSpan.to ? loopSpan.from : pos);
    ui.state.pos = loopSpan && pos >= loopSpan.to ? loopSpan.from : pos;
  } finally {
    if (ui.state.rate) requestAnimationFrame(loop); else looping = false;
  }
}
// 自媒体剪辑页切走这一页时叫它停（app/review.mjs、web/edit.js 的 cupcatPause）
window.cupcatPause = () => { if (ui.state.rate) play(0); };
// 切走时睡下：停播、关掉点开看的素材、关掉推送、放掉读视频的连接（应用里连同一个本机地址最多六条，睡着的页不占）；
// 切回来醒：重新接推送（接上就收到最新版本，改过就重读）、重画这一帧。还没起来的醒了不用做什么，boot 会接
window.cupcatSleep = () => { window.__cupcatAsleep = true; window.cupcatPause(); notes?.sleep(); document.getElementById('viewer')?.close(); document.getElementById('reselect-dialog')?.cupcatCancel?.(); stopWatch(); preview?.release(); };
window.cupcatWake = () => { window.__cupcatAsleep = false; if (!history) return; if (docFile) { watch(); queue(() => reload()); void notes?.load(); } drawPlayer(); };
window.addEventListener('message', e => {
  if (e.data?.catbox === 'shown' && typeof e.data.on === 'boolean') {
    if (e.data.on) window.cupcatWake();
    else window.cupcatSleep();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !asleep() && history) {
    if (docFile) watch();
    if (!ui.state.rate) drawPlayer();
  }
});
window.addEventListener('focus', () => { if (!asleep() && history && docFile) watch(); });
function play(rate) {
  if (rate && notes?.on) return;
  if (rate && asleep() && document.visibilityState === 'visible') { window.__cupcatAsleep = false; if (docFile) watch(); }
  const was = ui.state.rate;
  ui.state.rate = rate;
  if (rate && !was) {
    if (rate > 0 && ui.state.playhead >= total() - 1) ui.state.playhead = 0;
    ui.state.pos = ui.state.playhead; last = 0;
    if (!looping) { looping = true; requestAnimationFrame(loop); }
  }
  drawPlayer();
}

// ——— 快捷键和工具条按钮都走这里 ———
const selected = () => [...ui.sel];
function firstSelected(pred = () => true) { return selected().map(id => findItem(ui.project, id)).find(f => f && pred(f.item)) || null; }
const ACTIONS = {
  play: () => play(ui.state.rate ? 0 : 1),
  // 按住 K 点 L、J 是走一帧（Final Cut 的习惯）
  playForward: () => { if (kHeld) { play(0); seek(Math.min(Math.max(0, total() - 1), ui.state.playhead + 1)); } else play(ui.state.rate > 0 ? Math.min(8, ui.state.rate * 2) : 1); },
  playBackward: () => { if (kHeld) { play(0); seek(Math.max(0, ui.state.playhead - 1)); } else play(ui.state.rate < 0 ? Math.max(-8, ui.state.rate * 2) : -1); },
  stop: () => play(0),
  frameBack: () => seek(ui.state.playhead - 1),
  frameForward: () => seek(ui.state.playhead + 1),
  secondBack: () => seek(ui.state.playhead - ui.project.fps),
  secondForward: () => seek(ui.state.playhead + ui.project.fps),
  prevCut: () => seek(step(cutPoints(ui.project), ui.state.playhead, -1)),
  nextCut: () => seek(step(cutPoints(ui.project), ui.state.playhead, 1)),
  home: () => seek(0),
  end: () => seek(total()),
  delete: () => ui.sel.size && act({ type: 'delete', ids: selected() }),
  undo: () => { if (history.past.length && !busy()) { history = undo(history); done.push({ type: 'undo' }); pending = null; changed(); render(); } },
  redo: () => { if (history.future.length && !busy()) { history = redo(history); done.push({ type: 'redo' }); pending = null; changed(); render(); } },
  split: () => act({ type: 'split', ids: selected(), at: ui.state.playhead }),
  splitAll: () => act({ type: 'splitAll', at: ui.state.playhead }),
  cutLeft: () => act({ type: 'cut', side: 'left', ...(ui.sel.size ? { ids: selected() } : {}), at: ui.state.playhead }),
  cutRight: () => act({ type: 'cut', side: 'right', ...(ui.sel.size ? { ids: selected() } : {}), at: ui.state.playhead }),
  toolSelect: () => setTool('select'),
  toolLeft: () => setTool('left'),
  toolRight: () => setTool('right'),
  magnet: () => act({ type: 'setting', key: 'magnet', value: !ui.project.settings.magnet }),
  // 吸附、预览轴只管看，不算一步：不进撤销
  snap: () => { if (busy()) return; history = view(history, 'snap', !ui.project.settings.snap); pending = null; changed(); drawToolbar(); },
  link: () => act({ type: 'setting', key: 'link', value: !ui.project.settings.link }),
  preview: () => { if (busy()) return; history = view(history, 'preview', !ui.project.settings.preview); pending = null; changed(); drawToolbar(); if (!ui.project.settings.preview) { ui.state.hover = null; tl.place(); } drawPlayer(); },
  zoomIn: () => tl.zoomTo(ui.state.ppf * 1.5),
  zoomOut: () => tl.zoomTo(ui.state.ppf / 1.5),
  zoomFit: () => tl.fit(),
  toggleEnabled: () => ui.sel.size && act({ type: 'toggleEnabled', ids: selected() }),
  nextMarker: () => seek(step(markerPoints(ui.project), ui.state.playhead, 1)),
  prevMarker: () => seek(step(markerPoints(ui.project), ui.state.playhead, -1)),
  group: () => act({ type: 'group', ids: selected() }),
  ungroup: () => ui.sel.size && act({ type: 'ungroup', id: selected()[0] }),
  copy: () => { if (ui.sel.size) { const got = selected().map(id => findItem(ui.project, id)).filter(Boolean); clipboard = { items: got.map(f => ({ item: structuredClone(f.item), track: f.track.id })), ...carry(ui.project, got.map(f => f.item)) }; } },
  cut: () => { ACTIONS.copy(); ACTIONS.delete(); },
  paste: () => clipboard && act({ type: 'paste', ...clipboard, own: true, at: ui.state.playhead }),
  selectAll: () => select(ui.project.tracks.filter(t => !t.locked).flatMap(t => t.items.map(c => c.id))),
  deselect: () => { for (const m of document.querySelectorAll('.tb-menu')) m.hidden = true; select([]); },
  freeze: () => {
    const at = ui.state.playhead, on = c => c.kind === 'video' && c.start <= at && at < end(c);
    // 选了片段就只定格选中的那段；没选才是播放头下的主轨片段
    if (ui.sel.size && !firstSelected(on)) return toast('播放头不在选中的视频片段上');
    const f = firstSelected(on) || (() => { const c = mainTrack(ui.project).items.find(on); return c && { item: c }; })();
    if (!f) return toast('播放头不在视频片段上');
    act({ type: 'freeze', id: f.item.id, at });
  },
  detachAudio: () => {
    const f = firstSelected(c => c.kind === 'video' || c.kind === 'audio');
    if (!f) return;
    act({ type: f.item.props.audioOff || f.item.props.from ? 'restoreAudio' : 'detachAudio', id: f.item.id });
  },
  reselect,
};
const LOOK = new Set(['play', 'playForward', 'playBackward', 'stop', 'frameBack', 'frameForward', 'secondBack', 'secondForward', 'prevCut', 'nextCut', 'home', 'end', 'zoomIn', 'zoomOut', 'zoomFit', 'copy']);
function run(name) { if (!notes?.on && (!viewing || LOOK.has(name))) ACTIONS[name]?.(); }

// ——— 批注（cues.js）：写的时候画面冻住，时间轴、工具条都按不动 ———
let notes = null;
// 看版本树上以前的一版：画面和时间轴换成那一版，只能看不能改；null 换回来
async function viewNode(node, opt = {}) {
  const mine = viewNode.turn = (viewNode.turn || 0) + 1;
  play(0);
  let p = null;
  if (node) {
    const r = await fetch(`/edit/cut/tree/doc?${new URLSearchParams({ id: notes.state.id, variant: notes.state.variant, node })}`).catch(() => null);
    try { p = r?.ok ? fromOtio(await r.json()) : null; } catch { p = null; }
    if (mine !== viewNode.turn) return;
    if (!p) return toast('这一版没留下来');
  }
  const at = viewing ? viewing.at : ui.state.playhead;
  tl.cancel(); ui.sel = new Set();
  viewing = p && { project: p, at };
  if (!p) ui.state.playhead = ui.state.pos = Math.min(at, total());
  document.body.toggleAttribute('data-viewing', !!p);
  loopSpan = p && opt.to > opt.from ? { from: Math.round(opt.from * p.fps), to: Math.round(opt.to * p.fps) } : null;
  render();
  if (loopSpan) { seek(loopSpan.from); play(1); }
}
function mountNotes() {
  notes = mountCues({
    view: viewNode, went: () => { viewNode.turn = (viewNode.turn || 0) + 1; play(0); loopSpan = null; if (viewing) { viewing = null; document.body.removeAttribute('data-viewing'); render(); } queue(() => reload()); },
    file: docFile, toast, rev: () => String(rev || '').replace(/"/g, ''), fps: () => ui.project.fps, at: () => ui.state.playhead, playing: () => !!ui.state.rate, asleep, seek: f => seek(Math.min(f, Math.max(0, total() - 1))), pause: () => { if (ui.state.rate) play(0); drawPlayer(); },
    spoken: s => { const f = s * ui.project.fps; return captionTracks(ui.project).flatMap(t => t.items).find(c => f >= c.start && f < end(c))?.props.text || ''; },
    stamp: s => stamp(Math.round(s * ui.project.fps)),
    show: () => { if (layoutMode === 'three') rightTab = 'cues'; else sideTab = 'cues'; drawSide(); },
    marked: () => tl.render(),
    named: map => { const now = JSON.stringify([...map].map(([id, m]) => [id, m.title])); if (now === ui.namedAs) return; ui.namedAs = now; ui.named = map; if (paneVisible('media')) drawMedia(); tl.render(); },
  });
}

document.addEventListener('pointerdown', e => { for (const m of document.querySelectorAll('.tb-menu')) if (m.classList.contains('clip-menu') ? !m.contains(e.target) : !m.hidden && !m.parentElement.contains(e.target)) { if (m.classList.contains('clip-menu')) m.remove(); else m.hidden = true; } });
let kHeld = false;
document.addEventListener('keyup', e => { if (e.code === 'KeyK') kHeld = false; });
addEventListener('blur', () => { kHeld = false; });
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  if (e.code === 'Escape' && document.querySelector('.clip-menu')) { e.preventDefault(); closeMenus(); return; }
  // 在打字的框里按键不算快捷键；滑块、勾选框不算打字
  const field = e.target.closest?.('input:not([type="range"]):not([type="checkbox"]), textarea, [contenteditable="true"]');
  if (field) { if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229)) field.blur(); return; }
  if (notes?.on) { if (e.key === 'Escape') { e.preventDefault(); notes.escape(); } return; }   // 写了东西的按 Esc 不丢
  if (tl.dragging) { e.preventDefault(); return; }
  if (e.code === 'KeyK' && !e.repeat) kHeld = true;
  const name = actionOf(keys, e);
  if (!name) return;
  e.preventDefault();
  run(name);
});

// 空着时的两个按钮：导入素材（跟手机剪辑页同一条路：传进 sources/，登记进素材表）、把要说的话填进对话框。单独跑的剪辑服务没有这组接口，不出现
async function emptyActs(acts, say) {
  const act = (cls, text, on) => { const b = Object.assign(h('button', `cue-btn ${cls}`.trim(), { type: 'button' }), { textContent: text }); b.addEventListener('click', on); return b; };
  const ask = act('', '说想怎么剪', () => window.parent.postMessage({ catbox: 'draft', text: document.documentElement.lang === 'en' ? 'Edit a video from the media in sources/: ' : '用 sources/ 里的素材剪一条视频：' }, '*'));
  if (window.parent !== window) acts.append(ask);
  const id = docFile && await fetch(`/edit/cut/cues?file=${encodeURIComponent(docFile)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null).then(j => j?.id);
  if (!id || !acts.isConnected) return;
  const pick = h('input', null, { type: 'file', multiple: '', hidden: '', accept: 'video/*,image/*,audio/*' }), add = act('main', '导入素材', () => pick.click());
  acts.prepend(add, pick);
  pick.addEventListener('change', async () => {
    const files = [...pick.files], names = [], bad = [];
    pick.value = '';
    if (!files.length) return;
    add.disabled = true;
    try {
      if (!window.sendFile) await new Promise((ok, no) => { const s = h('script', null, { src: '/edit/cut/web/send-file.js' }); s.onload = ok; s.onerror = no; document.head.append(s); });
      for (const [i, file] of files.entries()) {
        const tell = part => { say.textContent = `正在导入 ${i + 1}/${files.length} · ${Math.round(part * 100)}%`; };
        tell(0);
        const got = await window.sendFile({ id, file, name: file.name, onProgress: tell }).done;
        if (got.ok) names.push(got.name); else bad.push(file.name);
      }
      if (names.length) {
        const r = await fetch('/edit/cut/assets', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, names }) }).catch(() => null);
        if (!r?.ok) bad.push(...names.splice(0));
      }
      say.textContent = bad.length ? `${bad.length} 个文件没导入，再试一次` : `已导入 ${names.length} 个素材，接着在对话里说想怎么剪`;
    } catch { say.textContent = '没连上，稍后再试'; } finally { add.disabled = false; }
  });
}
// 还没有视频（没有工程文件，或者时间轴上一段都没有）：不摆空的预览和时间轴，只写下一步做什么；隔几秒看一眼，有了就换成剪辑页
const hasClips = p => (p.tracks || []).some(t => (t.items || []).length);
function noVideo() {
  // 没有剪辑工程的（还没剪，或发完清掉了本地）照样看得到各平台定好没有
  const wrap = h('div', null, { id: 'no-video' }), status = h('div', 'pub-status', { hidden: '' });
  const line = (cls, text) => Object.assign(h('p', cls), { textContent: text }), acts = h('div', 'nv-acts'), say = h('p', 'nv-say', { role: 'status' });
  wrap.append(line('nv-title', '还没有视频'), line('nv-how', '先导入素材，再在对话里说想怎么剪；剪好了这里自己换成时间轴'), acts, say, status);
  document.body.replaceChildren(wrap);
  void emptyActs(acts, say);
  void drawPlanStatus(status);
  setInterval(async () => {
    try {
      const res = await fetch(docUrl(), { cache: 'no-store' });
      if (res.ok && hasClips(fromOtio(JSON.parse(await res.text())))) location.reload();
    } catch { /* 下次再看 */ }
  }, 5000);
}

async function boot() {
  const doc = params.get('doc');
  let p = createProject();
  let initialLock = false, initialDoing = '';
  if (docFile) {
    const res = await fetch(docUrl(), { cache: 'no-store' });
    if (res.status === 404) return noVideo();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    rev = res.headers.get('ETag');
    initialLock = !!res.headers.get('X-Vibecut-Lock');
    initialDoing = decodeURIComponent(res.headers.get('X-Vibecut-Doing') || '');
    const text = await res.text();
    try { p = fromOtio(JSON.parse(text)); } catch (error) { throw Object.assign(error, { badDoc: true }); }
  }
  else if (doc) p = fromOtio(await (await fetch(doc)).json());
  if (docFile && !hasClips(p)) return noVideo();
  history = createHistory(p);
  // 批注没写完翻到别的页：空的收掉；写了东西的先留在这里，不丢也不让画面一直停在圈画里
  const leaveNote = tab => { if (!notes?.on || tab === 'cues') return true; notes.escape(); if (notes.on) toast('批注还没写完，先发送或取消'); return !notes.on; };
  $('left-tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b && leaveNote(b.dataset.tab)) { leftTab = b.dataset.tab; drawSide(true); } });
  $('side-tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (b && leaveNote(b.dataset.tab)) {
      if (layoutMode === 'three') rightTab = b.dataset.tab;
      else sideTab = b.dataset.tab;
      drawSide(true);
    }
  });
  $('layout-switch').addEventListener('click', e => { const lb = e.target.closest('button[data-layout]'); if (lb) setLayout(lb.dataset.layout); });
  for (const b of document.querySelectorAll('#layout-switch .layout-btn')) {
    b.innerHTML = ICONS[b.dataset.layout === 'three' ? 'layoutThree' : 'layoutTwo'];
  }
  setLayout(layoutMode, { persist: false });
  mountSplit();
  mountTextDrag();
  $('play').addEventListener('click', () => run('play'));
  for (const on of ['scroll', 'resize']) (on === 'scroll' ? $('toolbar') : window).addEventListener(on, () => { for (const m of document.querySelectorAll('#toolbar .tb-menu')) m.hidden = true; });
  buildToolbar();
  tl = mountTimeline($('timeline'), ui);
  $('timeline').addEventListener('contextmenu', clipMenu);
  if (initialLock) setLocked(true, initialDoing);
  render();
  const zoom = Number(params.get('zoom'));
  if (zoom > 0) tl.zoomTo(zoom, 0, tl.headWidth); else tl.fit();
  tl.showMain();
  if (docFile) { watch(); mountNotes(); }
  $('boot-loading')?.remove();
  window.cutFunctions.reopen(functionsFor);
  document.body.dataset.ready = '1';
}
// 打不开（连不上、工程文件读不懂）：说一声，给重试
function bootFailed(error) {
  console.error(error);
  const again = Object.assign(h('button', 'boot-retry', { type: 'button' }), { textContent: '重试' });
  again.addEventListener('click', () => location.reload());
  const wrap = h('div', null, { id: 'no-video' });
  wrap.append(Object.assign(h('p'), { textContent: error?.badDoc ? '工程文件读不懂' : '没连上' }), again);
  document.body.replaceChildren(wrap);
}
self.vibecut = {
  get project() { return ui.project; },
  get history() { return history; },
  get done() { return done; },
  get selected() { return [...ui.sel]; },
  get playhead() { return ui.state.playhead; },
  get rate() { return ui.state.rate; },
  get rev() { return rev; },
  get locked() { return locked; },
  get notes() { return notes; },
  // 拖着的时候来了锁：先记着，松手才锁上（测试等它确认锁已经到了）
  get lockPending() { return !!lockLater; },
  // 存完了以后回（测试用）
  saved: () => saving,
  get tool() { return ui.state.tool; },
  get ppf() { return ui.state.ppf; },
  get scrollLeft() { return tl.scroll.scrollLeft; },
  zoom: ppf => tl.zoomTo(ppf, 0, tl.headWidth),
  seek: f => seek(f),
  // 做一步操作（跟界面上做的一样记进撤销）
  act: op => act(op),
  frameX: f => tl.scroll.getBoundingClientRect().left + tl.headWidth + f * ui.state.ppf - tl.scroll.scrollLeft,
  leftOf: at => leftOf(ui.project, at), rightOf: at => rightOf(ui.project, at),
  // 播放器画好第 f 帧以后回
  painted: f => preview.painted(f),
};
boot().catch(bootFailed);
