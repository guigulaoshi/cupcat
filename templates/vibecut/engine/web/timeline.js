// 剪辑的时间轴：画刻度、轨道头、片段、播放头、标记，处理鼠标——点选、框选、拖动换位置和换轨道、拖边裁剪、左右全选工具、
// 拖素材进来（落在片段中间是替换）、刻度上拖播放头、滚轮缩放（触控板左右划横滚，⌥+滚轮横滚，⇧+滚轮上下滚）。改工程一律交给 ui.act(操作)，跟快捷键、命令行同一套核心库。
// ui 是 app.js 给的：{ project, sel, state, act(op), select(ids, add), seek(f), render(), toast(msg) }。
import { end, findItem, FITS, fits, EditError, beatsIn } from '../core/model.mjs';
import { apply } from '../core/ops.mjs';
import { snapPoints, snap } from '../core/snap.mjs';
import { leftOf, rightOf } from '../core/select.mjs';
import { mainSlot } from '../core/drop.mjs';
import { ICONS } from './icons.js';
import { thumbs, paintFilm } from './thumbs.js';
import { wave, peaksOf, paintWave } from './wave.js';
import { fades } from '../core/render.mjs';
import { decorProblem, needsCover } from '../core/decor.mjs';

// 轨道头多宽、刻度多高、各种轨道多高（像素）
export const HEAD = 132;
const HEIGHT = { main: 64, video: 52, audio: 44, text: 32, sticker: 32, effect: 32 };
// 离片段边多近算拖边、拖素材落在片段两头多宽算插入、离吸附点多近吸上去、按下以后挪多远才算拖（像素）
// EDGE：片段两头多宽算边；ROLL：两段挨着时剪切点左右多宽算中线
const EDGE = 8, ROLL = 3, INSERT_ZONE = 40, SNAP_PX = 8, DRAG_PX = 3;
// 拖到时间轴左右边上这么宽的地方，时间轴跟着滚；最快每帧滚多少像素
const SCROLL_ZONE = 40, SCROLL_SPEED = 24;
const TYPE_WORD = { text: '文字', sticker: '贴纸', effect: '特效', video: '视频', audio: '音频' };

const h = (tag, cls, attrs = {}) => { const el = document.createElement(tag); if (cls) el.className = cls; for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v); return el; };
const heightOf = t => HEIGHT[t.role === 'main' ? 'main' : t.type];

export function mountTimeline(root, ui) {
  const scroll = h('div', 'tl-scroll'), sheet = h('div', 'tl-sheet'), ruler = h('div', 'tl-ruler'), corner = h('div', 'tl-corner'), ticks = h('div', 'tl-ticks');
  const rows = h('div', 'tl-rows'), playhead = h('div', 'tl-playhead'), guide = h('div', 'tl-guide'), hover = h('div', 'tl-hover'), marquee = h('div', 'tl-marquee'), slot = h('div', 'tl-slot'), insert = h('div', 'tl-insert');
  ruler.append(corner, ticks);
  // 左侧轨道头默认完全隐藏，给时间轴多留空间；工具栏上的按钮展开/收起，状态记在 localStorage
  const HEADS_KEY = 'vibecut-track-heads';
  let headsOn = (() => { try { return localStorage.getItem(HEADS_KEY) === '1'; } catch { return false; } })();
  root.toggleAttribute('data-heads', headsOn);
  const headW = () => (headsOn ? HEAD : 0);
  sheet.append(ruler, rows, guide, slot, insert, hover, marquee, playhead);
  scroll.append(sheet);
  root.append(scroll);
  playhead.append(h('div', 'tl-playhead-cap'));
  // 底下一条一直看得见的横向滚动条：平板上系统滚动条藏着，时间轴长了看不出能滚、也没处拖；
  // 拖滑块左右滚，点空处往那边翻一屏；滑块长短照看得见的占全长多少（系统的横向滚动条藏掉，见 engine.css）
  const hbar = h('div', 'tl-hbar'), thumb = h('div', 'tl-hbar-thumb');
  hbar.append(thumb);
  root.append(hbar);
  const barSpan = () => scroll.scrollWidth - scroll.clientWidth;
  function paintBar() {
    const max = barSpan(), hw = headW();
    hbar.hidden = max <= 1;
    if (hbar.hidden) return;
    hbar.style.left = `${hw}px`;
    hbar.style.right = `${scroll.offsetWidth - scroll.clientWidth}px`;
    const track = hbar.clientWidth, w = Math.max(36, Math.min(track, track * (scroll.clientWidth - hw) / (scroll.scrollWidth - hw)));
    thumb.style.width = `${w}px`;
    thumb.style.transform = `translateX(${(track - w) * Math.min(1, scroll.scrollLeft / max)}px)`;
  }
  scroll.addEventListener('scroll', paintBar, { passive: true });
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(paintBar); ro.observe(scroll); ro.observe(sheet); }
  hbar.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (e.target !== thumb) {
      const t = thumb.getBoundingClientRect();
      scroll.scrollLeft += (e.clientX < t.left ? -1 : 1) * (scroll.clientWidth - headW()) * 0.9;
      return;
    }
    const x0 = e.clientX, s0 = scroll.scrollLeft, room = hbar.clientWidth - thumb.offsetWidth, max = barSpan();
    thumb.setPointerCapture(e.pointerId);
    thumb.classList.add('dragging');
    const move = ev => { scroll.scrollLeft = s0 + (ev.clientX - x0) * (room > 0 ? max / room : 0); };
    const up = () => { thumb.classList.remove('dragging'); thumb.removeEventListener('pointermove', move); thumb.removeEventListener('pointerup', up); thumb.removeEventListener('pointercancel', up); };
    thumb.addEventListener('pointermove', move); thumb.addEventListener('pointerup', up); thumb.addEventListener('pointercancel', up);
  });

  const fx = f => headW() + f * ui.state.ppf;
  const sheetBox = () => sheet.getBoundingClientRect();
  const frameAt = clientX => Math.max(0, Math.round((clientX - sheetBox().left - headW()) / ui.state.ppf));
  const rowAt = clientY => [...rows.children].find(r => { const b = r.getBoundingClientRect(); return clientY >= b.top && clientY < b.bottom; }) || null;
  const total = () => Math.max(0, ...ui.project.tracks.flatMap(t => t.items.map(end)));

  // ——— 画 ———
  function render() {
    const p = ui.project, ppf = ui.state.ppf, hw = headW();
    sheet.style.width = `${hw + Math.max(total() + p.fps * 30, (scroll.clientWidth - hw) / ppf + p.fps) * ppf}px`;
    drawRuler();
    rows.replaceChildren(...p.tracks.map(t => {
      const row = h('div', `tl-row ${t.type}${t.role === 'main' ? ' main' : ''}${t.locked ? ' locked' : ''}${t.hidden ? ' hidden' : ''}${t.muted ? ' muted' : ''}`, { 'data-track': t.id });
      row.style.height = `${heightOf(t)}px`;
      const head = h('div', 'tl-head'), lane = h('div', 'tl-lane');
      const word = t.role === 'main' ? '主轨' : t.role === 'captions' ? '字幕' : TYPE_WORD[t.type];
      head.append(h('span', 'tl-type', { title: word }));
      head.firstChild.textContent = word;
      for (const [key, icon, title] of [['locked', 'lock', '锁定'], ...(t.type !== 'audio' ? [['hidden', 'eye', '隐藏']] : []), ...(['video', 'audio'].includes(t.type) ? [['muted', 'sound', '静音']] : [])]) {
        const b = h('button', `tl-flag${t[key] ? ' on' : ''}`, { type: 'button', title, 'data-flag': key, 'aria-pressed': String(!!t[key]) });
        // 隐藏、静音开着时图标带斜杠
        b.innerHTML = ICONS[t[key] && key !== 'locked' ? `${icon}Off` : icon];
        b.addEventListener('click', () => ui.act({ type: 'trackFlag', id: t.id, key }));
        head.append(b);
      }
      for (const c of t.items) lane.append(clipEl(p, t, c));
      row.append(head, lane);
      return row;
    }));
    films();
    place();
  }
  function clipEl(p, t, c) {
    const el = h('div', `tl-clip ${c.kind}${ui.sel.has(c.id) ? ' selected' : ''}${c.enabled ? '' : ' off'}${c.freeze ? ' freeze' : ''}`, { 'data-id': c.id });
    el.style.left = `${c.start * ui.state.ppf}px`; el.style.width = `${Math.max(1, c.duration * ui.state.ppf)}px`;
    const label = h('span', 'tl-name', c.freeze ? {} : { translate: 'no' });
    label.textContent = c.freeze ? '定格' : c.kind === 'text' ? c.props.text ?? c.name ?? '' : c.media ? ui.nameOf?.(c.media, c.name) ?? c.name : c.name;
    el.append(label);
    if (c.speed !== 1) { const s = h('span', 'tl-speed'); s.textContent = `${c.speed}x`; el.append(s); }
    // 插件做出来的素材（比如抠像）在片段上带个角标
    const badge = p.media[c.media]?.badge;
    if (badge) { const s = h('span', 'tl-badge'); s.textContent = badge; el.append(s); }
    // 挡着脸的、该挡没挡全的（不能导出）
    const why = decorProblem(p, c), veil = why ? '没挡全' : needsCover(p, c) ? '挡脸' : '';
    if (veil) { const s = h('span', `tl-badge${why ? ' bad' : ''}`, why ? { title: why } : {}); s.textContent = veil; el.append(s); }
    for (const m of c.markers) { const k = h('i', 'tl-cmark'); k.style.left = `${m.at * ui.state.ppf}px`; el.append(k); }
    for (const at of beatsIn(c)) { const k = h('i', 'tl-beat'); k.style.left = `${at * ui.state.ppf}px`; el.append(k); }
    // 淡入淡出：两头各一条斜线，看得出淡多长
    const fade = fades(p, c);
    for (const [side, secs] of [['in', fade.fadeIn], ['out', fade.fadeOut]]) if (secs > 0 && (c.kind === 'audio' || c.kind === 'video')) { const k = h('i', `tl-fade ${side}`); k.style.width = `${secs * p.fps * ui.state.ppf}px`; el.append(k); }
    // 视频的波形画在底下一条（声音分离出去的不画），音频的占满
    const sound = waveSource(p, c);
    if (sound) el.prepend(h('canvas', `tl-wave${c.kind === 'video' ? ' band' : ''}`));
    if ((c.kind === 'video' || c.kind === 'image') && thumbs(p, p.media[c.media])) el.prepend(h('div', 'tl-film'));
    return el;
  }
  // 片段上的缩略图和波形：只排看得见的那一段（左右各多排半屏），滚动、缩放以后再排；拖边的时候按裁完的样子排（p 是那时的工程）
  let filmed = null;
  function films(p = ui.project) {
    filmed = p;
    const ppf = ui.state.ppf, hw = headW(), lo = scroll.scrollLeft - hw - scroll.clientWidth / 2, hi = scroll.scrollLeft - hw + scroll.clientWidth * 1.5;
    for (const film of rows.querySelectorAll('.tl-film')) {
      const found = findItem(p, film.parentElement.dataset.id);
      if (!found) continue;
      const c = found.item, t = thumbs(p, p.media[c.media]), left = c.start * ppf;
      if (left > hi || left + c.duration * ppf < lo) { film.replaceChildren(); delete film.dataset.range; continue; }
      paintFilm(film, p, c, t, { height: heightOf(found.track) - 4, ppf, from: lo - left, to: hi - left });
    }
    for (const canvas of rows.querySelectorAll('.tl-wave')) {
      const found = findItem(p, canvas.parentElement.dataset.id);
      if (!found) continue;
      const c = found.item, url = waveSource(p, c), peaks = url && peaksOf(url, redraw);
      if (!peaks) continue;
      const left = c.start * ppf, full = heightOf(found.track) - 4;
      paintWave(canvas, p, c, peaks, { height: c.kind === 'video' ? Math.round(full * .35) : full, ppf, from: lo - left, to: hi - left });
    }
  }
  // 拖边、挪剪切点的中途照裁完的样子排
  const shown = () => (filmed && (drag?.kind === 'trim' || drag?.kind === 'roll') ? filmed : ui.project);
  // 波形载好了重排一次（同一时刻载好的几个只排一次）
  let redrawing = 0;
  const redraw = () => { redrawing ||= requestAnimationFrame(() => { redrawing = 0; films(shown()); }); };
  // 片段放的是哪个素材的声音：视频换过声音的用换上的，声音分离出去的、定格的不画
  const waveSource = (p, c) => {
    if (c.freeze || c.props.audioOff || (c.kind !== 'audio' && c.kind !== 'video')) return null;
    return wave(p.media[c.kind === 'video' && c.props.sound ? c.props.sound : c.media]);
  };
  let filming = 0;
  scroll.addEventListener('scroll', () => { filming ||= requestAnimationFrame(() => { filming = 0; films(shown()); }); }, { passive: true });
  // 刻度：间隔挑一个让两个数字之间至少 80 像素的
  function drawRuler() {
    const p = ui.project, ppf = ui.state.ppf, fps = p.fps;
    const steps = [1, 2, 5, 10, 15].map(n => n / fps).concat([1, 2, 5, 10, 15, 30, 60, 120, 300, 600]);
    const step = steps.find(s => s * fps * ppf >= 80) || 600;
    const span = (parseFloat(sheet.style.width) - headW()) / ppf / fps;
    const out = [];
    for (let s = 0; s <= span; s += step) {
      const f = Math.round(s * fps), tick = h('div', 'tl-tick');
      tick.style.left = `${fx(f)}px`;
      tick.textContent = step < 1 && f % fps ? `${f % fps}f` : clock(Math.round(s));
      out.push(tick);
      // 两个数字之间再分五格小刻度
      for (let i = 1; i < 5; i++) { const m = h('i', 'tl-minor'); m.style.left = `${fx(f + step * fps * i / 5)}px`; out.push(m); }
    }
    for (const m of p.markers) { const k = h('i', 'tl-mark'); k.style.left = `${fx(m.at)}px`; out.push(k); }
    for (const c of ui.changeSpans?.() || []) { const k = h('i', 'tl-chg'); k.style.left = `${fx(c.from)}px`; k.style.width = `${Math.max(6, (c.to - c.from) * ppf)}px`; out.push(k); }
    for (const f of ui.cueFrames?.() || []) { const k = h('i', 'tl-cue'); k.style.left = `${fx(f)}px`; out.push(k); }
    ticks.replaceChildren(...out);
  }
  const clock = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  // 播放头和预览轴的线放到位
  function place() {
    playhead.style.left = `${fx(ui.state.playhead)}px`;
    hover.hidden = !(ui.project.settings.preview && ui.state.hover != null);
    if (!hover.hidden) hover.style.left = `${fx(ui.state.hover)}px`;
  }
  // 播放头跑出看得见的地方就滚过去
  function follow() {
    const x = fx(ui.state.playhead), hw = headW(), left = scroll.scrollLeft + hw, right = scroll.scrollLeft + scroll.clientWidth - 40;
    if (x < left || x > right) scroll.scrollLeft = Math.max(0, x - hw - 40);
  }

  // ——— 鼠标 ———
  let drag = null;
  const pointerOn = (e, sel) => e.target.closest?.(sel);

  sheet.addEventListener('pointerdown', e => {
    if (e.button !== 0 || pointerOn(e, '.tl-head')) return;
    // Agent 在改的时候只能在刻度上挪播放头
    if (document.body.hasAttribute('data-locked') && !pointerOn(e, '.tl-ruler')) return;
    if (document.activeElement && document.activeElement !== root) document.activeElement.blur?.();
    root.focus({ preventScroll: true });
    if (ui.state.hover != null) { ui.state.hover = null; place(); }
    if (pointerOn(e, '.tl-ruler')) { drag = { kind: 'scrub' }; ui.seek(frameAt(e.clientX), true); }
    else {
      const hit = pointerOn(e, '.tl-clip'), at = frameAt(e.clientX), tool = ui.state.tool;
      // 锁定的轨道上的片段选不中，点它跟点空处一样
      const locked = hit && findItem(ui.project, hit.dataset.id)?.track.locked, el = locked ? null : hit;
      if (tool === 'left' || tool === 'right') { ui.select(tool === 'left' ? leftOf(ui.project, at) : rightOf(ui.project, at)); return; }
      if (el) {
        const id = el.dataset.id, g = grip(e);
        if (g?.kind === 'trim') { drag = { kind: 'trim', id: g.item.id, edge: g.edge, x0: e.clientX, s0: scroll.scrollLeft, el: rows.querySelector(`.tl-clip[data-id="${g.item.id}"]`), start: g.item.start, duration: g.item.duration }; ui.select([g.item.id], true); }
        else if (g?.kind === 'roll') drag = { kind: 'roll', id: g.item.id, left: g.left.id, cut: g.item.start, x0: e.clientX, s0: scroll.scrollLeft };
        else {
          // 组合里的点哪段都整组选中
          const toggle = e.metaKey || e.shiftKey, was = ui.sel.has(id), group = ui.project.groups.find(g => g.items.includes(id))?.items || [id];
          if (toggle) ui.select(was ? [...ui.sel].filter(x => !group.includes(x)) : [...ui.sel, id, ...group.filter(x => x !== id)], true);
          else if (!was) ui.select([id, ...group.filter(x => x !== id)], true);
          drag = { kind: 'move', id, x0: e.clientX, y0: e.clientY, s0: scroll.scrollLeft, armed: !toggle || !was, collapse: !toggle && was };
        }
      } else drag = { kind: 'marquee', x0: e.clientX, y0: e.clientY, sx0: e.clientX - sheetBox().left, add: e.metaKey || e.shiftKey, base: [...ui.sel] };
    }
    sheet.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  // 鼠标在片段的哪一处：两头 EDGE 像素是边，拖它裁这一段；边上紧挨着另一段时，剪切点左右 ROLL 像素是中线，拖它挪剪切点（左段变长、右段变短）
  function grip(e) {
    const hit = pointerOn(e, '.tl-clip'), f = hit && findItem(ui.project, hit.dataset.id);
    if (!f || f.track.locked || ui.state.tool === 'left' || ui.state.tool === 'right') return null;
    const box = hit.getBoundingClientRect(), c = f.item;
    const edge = box.width > EDGE * 2 && (e.clientX - box.left < EDGE ? 'start' : box.right - e.clientX < EDGE ? 'end' : null);
    if (!edge) return null;
    const other = f.track.items.find(x => x !== c && (edge === 'start' ? end(x) === c.start : x.start === end(c)));
    const off = edge === 'start' ? e.clientX - box.left : box.right - e.clientX;
    if (other && off < ROLL) return { kind: 'roll', item: edge === 'start' ? c : other, left: edge === 'start' ? other : c };
    return { kind: 'trim', item: c, edge };
  }
  sheet.addEventListener('pointermove', e => {
    // 光标：中线上是左右两个箭头；只裁一段只留那段那边的箭头
    if (!drag) { const g = grip(e); if (g) sheet.dataset.grip = g.kind === 'roll' ? 'roll' : `trim-${g.edge}`; else delete sheet.dataset.grip; }
    if (ui.project.settings.preview && !drag) { const f = pointerOn(e, '.tl-head') ? null : frameAt(e.clientX); if (f !== ui.state.hover) { ui.state.hover = f; place(); ui.hovered?.(f); } }
    if (!drag) return;
    dragTo(e);
    edgeScroll(e, dragTo);
  });
  function dragTo(e) {
    if (!drag) return;
    if (drag.kind === 'scrub') return ui.seek(frameAt(e.clientX), true);
    if (drag.kind === 'marquee') return marqueeTo(e);
    if (drag.kind === 'trim') return trimTo(e);
    if (drag.kind === 'roll') return rollTo(e);
    if (drag.kind === 'move') return moveTo(e);
  }
  // 拖到左右边上：一直滚，滚的时候照鼠标现在的位置再算一遍（run 是那时该做的事）
  let edgeLoop = 0, edgeEvent = null, edgeRun = null;
  function edgeScroll(e, run) {
    edgeEvent = e; edgeRun = run;
    if (!edgeLoop) edgeLoop = requestAnimationFrame(edgeStep);
  }
  function edgeStep() {
    edgeLoop = 0;
    if (!edgeRun) return;
    const r = scroll.getBoundingClientRect(), x = edgeEvent.clientX, left = r.left + headW();
    const v = x > r.right - SCROLL_ZONE ? Math.min(1, (x - r.right + SCROLL_ZONE) / SCROLL_ZONE) : x < left + SCROLL_ZONE ? -Math.min(1, (left + SCROLL_ZONE - x) / SCROLL_ZONE) : 0;
    if (!v) return;
    const before = scroll.scrollLeft;
    scroll.scrollLeft += Math.ceil(Math.abs(v) * SCROLL_SPEED) * Math.sign(v);
    if (scroll.scrollLeft !== before) edgeRun(edgeEvent);
    edgeLoop = requestAnimationFrame(edgeStep);
  }
  function stopEdge() { edgeRun = null; cancelAnimationFrame(edgeLoop); edgeLoop = 0; }
  sheet.addEventListener('pointerup', e => {
    const d = drag; drag = null;
    stopEdge();
    if (d?.kind === 'trim' || d?.kind === 'roll') ui.peek?.(null);
    guide.hidden = true; slot.hidden = true; marquee.hidden = true; insert.hidden = true;
    if (!d) return;
    if (d.kind === 'marquee' && !d.moved) { if (!d.add) ui.select([]); ui.seek(frameAt(e.clientX), true); return; }
    if (d.kind === 'marquee') return;
    if (d.kind === 'trim') { if (d.delta) ui.act({ type: 'trim', id: d.id, edge: d.edge, delta: d.delta }); else render(); return; }
    if (d.kind === 'roll') { if (d.delta) ui.act({ type: 'roll', id: d.id, delta: d.delta }); else render(); return; }
    if (d.kind === 'move') {
        if (!d.moved) { if (d.collapse) { const g = ui.project.groups.find(x => x.items.includes(d.id))?.items || []; ui.select([d.id, ...g.filter(x => x !== d.id)]); } return; }
      dropMove(d, e);
    }
  });
  sheet.addEventListener('pointerleave', () => { if (!drag) delete sheet.dataset.grip; if (ui.state.hover != null && !drag) { ui.state.hover = null; place(); ui.hovered?.(null); } });
  sheet.addEventListener('lostpointercapture', () => cancel());

  function marqueeTo(e) {
    const d = drag;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_PX) return;
    d.moved = true;
    // 起点记在时间轴上（滚动以后起点跟着时间轴走）
    const s = sheetBox(), ax = s.left + d.sx0, x1 = Math.min(ax, e.clientX), x2 = Math.max(ax, e.clientX), y1 = Math.min(d.y0, e.clientY), y2 = Math.max(d.y0, e.clientY);
    Object.assign(marquee.style, { left: `${x1 - s.left}px`, top: `${y1 - s.top}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
    marquee.hidden = false;
    // 碰到就算选中（剪映的框选）
    const hit = [...rows.querySelectorAll('.tl-row:not(.locked) .tl-clip')].filter(el => { const b = el.getBoundingClientRect(); return b.left < x2 && b.right > x1 && b.top < y2 && b.bottom > y1; }).map(el => el.dataset.id);
    ui.select(d.add ? [...new Set([...d.base, ...hit])] : hit, true);
  }

  function snapping(e) { return ui.project.settings.snap && !e.metaKey; }
  function showGuide(at) { guide.hidden = at == null; if (at != null) guide.style.left = `${fx(at)}px`; }

  // 挪剪切点：预览就是核心库挪完的样子（拉不过素材头尾、两段最短 1 帧都照它），播放器显示右段新的第一帧
  function rollTo(e) {
    const d = drag, ppf = ui.state.ppf;
    let dx = Math.round((e.clientX - d.x0 + scroll.scrollLeft - d.s0) / ppf), at = null;
    if (snapping(e)) { const s = snap(snapPoints(ui.project, { playhead: ui.state.playhead, skip: [d.id, d.left] }), [d.cut + dx], SNAP_PX / ppf); dx += s.delta; at = s.at; }
    showGuide(at);
    let next = null;
    try { next = apply(ui.project, { type: 'roll', id: d.id, delta: dx }).project; } catch (error) { if (!(error instanceof EditError)) throw error; }
    if (!next) return;
    d.delta = dx;
    ui.peek?.(next, findItem(next, d.id).item.start);
    for (const el of rows.querySelectorAll('.tl-clip')) {
      const x = findItem(next, el.dataset.id)?.item;
      if (x) { el.style.left = `${x.start * ppf}px`; el.style.width = `${Math.max(1, x.duration * ppf)}px`; }
    }
    for (const film of rows.querySelectorAll('.tl-film')) delete film.dataset.range;
    films(next);
  }
  function trimTo(e) {
    const d = drag, ppf = ui.state.ppf;
    let dx = Math.round((e.clientX - d.x0 + scroll.scrollLeft - d.s0) / ppf);
    const edgeAt = (d.edge === 'start' ? d.start : d.start + d.duration) + dx;
    let at = null;
    if (snapping(e)) { const s = snap(snapPoints(ui.project, { playhead: ui.state.playhead, skip: [d.id] }), [edgeAt], SNAP_PX / ppf); dx += s.delta; at = s.at; }
    showGuide(at);
    const delta = d.edge === 'start' ? dx : -dx;
    // 预览就是核心库裁完的样子（拉不过素材两头、碰到邻居停、最短 1 帧都照它）
    let c = null, next = null;
    try { next = apply(ui.project, { type: 'trim', id: d.id, edge: d.edge, delta }).project; c = findItem(next, d.id)?.item; } catch (error) { if (!(error instanceof EditError)) throw error; }
    if (!c) return;
    d.delta = delta;
    // 播放器显示裁到的那一帧：拖头是新的第一帧，拖尾是新的最后一帧
    ui.peek?.(next, d.edge === 'start' ? c.start : end(c) - 1);
    for (const el of rows.querySelectorAll('.tl-clip')) {
      const x = el === d.el ? c : findItem(next, el.dataset.id)?.item;
      if (x) { el.style.left = `${x.start * ppf}px`; el.style.width = `${Math.max(1, x.duration * ppf)}px`; }
    }
    // 缩略图跟着裁到哪显示到哪
    for (const film of rows.querySelectorAll('.tl-film')) delete film.dataset.range;
    films(next);
  }

  // 拖着的那几段（组合的一起）、它们原来在哪条轨道
  function moving(d) {
    const p = ui.project, ids = new Set(ui.sel.has(d.id) ? ui.sel : [d.id]);
    for (const g of p.groups) if (g.items.some(id => ids.has(id))) g.items.forEach(id => ids.add(id));
    return [d.id, ...[...ids].filter(id => id !== d.id)].map(id => findItem(p, id)).filter(f => f && !f.track.locked);
  }
  // 松手会新建一条轨道时，在它要插进去的地方画一条横线：next 是松手以后的工程（核心库算的），比 p 多出来的那条就是新的
  function showInsert(p, next) {
    const k = next ? next.tracks.findIndex(t => !p.tracks.some(x => x.id === t.id)) : -1;
    insert.hidden = k < 0;
    if (insert.hidden) return;
    const row = id => id && rows.querySelector(`.tl-row[data-track="${id}"]`), box = sheetBox();
    // 贴着它下面那条的上沿；下面没有（或者那条是新的）就贴着上面那条的下沿
    const below = next.tracks.slice(k + 1).map(t => row(t.id)).find(Boolean), above = next.tracks.slice(0, k).reverse().map(t => row(t.id)).find(Boolean);
    const y = below ? below.getBoundingClientRect().top : above ? above.getBoundingClientRect().bottom : rows.getBoundingClientRect().top;
    insert.style.top = `${y - box.top}px`;
  }
  // 松手的地方：哪条轨道（或者要新建一条）、新轨道开在那条的上面还是下面
  function target(d, e, kind) {
    const p = ui.project, row = rowAt(e.clientY), first = rows.firstElementChild?.getBoundingClientRect(), last = rows.lastElementChild?.getBoundingClientRect();
    const type = FITS[kind];
    // 轨道外新建的轨道开在同类那一组离主轨最远的地方：音频只能往下拖出去，别的只能往上
    if (!row) {
      if (first && e.clientY < first.top && type !== 'audio') return { newTrack: { type } };
      if (last && e.clientY >= last.bottom && type === 'audio') return { newTrack: { type } };
      return null;
    }
    const t = p.tracks.find(x => x.id === row.dataset.track), b = row.getBoundingClientRect();
    // 落在别的种类的轨道上放不进去：那条在主轨上面（文字、贴纸、特效、视频轨那几组）的话，给它新开一条自己这类的轨道；音频不能到主轨上面去
    if (!fits(kind, t)) return type !== 'audio' && p.tracks.indexOf(t) < p.tracks.findIndex(x => x.role === 'main') ? { newTrack: { type } } : null;
    return { track: t, side: e.clientY < b.top + b.height / 2 ? 'up' : 'down' };
  }
  function moveTo(e) {
    const d = drag;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_PX) return;
    if (!d.armed && !d.moved) return;
    if (!d.moved) { d.moved = true; d.list = moving(d); if (!d.list.length || d.list[0].item.id !== d.id) { drag = null; return; } }
    const p = ui.project, ppf = ui.state.ppf, list = d.list, anchor = list[0];
    let dx = Math.round((e.clientX - d.x0 + scroll.scrollLeft - d.s0) / ppf);
    dx = Math.max(dx, -Math.min(...list.map(f => f.item.start)));
    let at = null;
    if (snapping(e)) {
      const lo = Math.min(...list.map(f => f.item.start)) + dx, hi = Math.max(...list.map(f => end(f.item))) + dx;
      const s = snap(snapPoints(p, { playhead: ui.state.playhead, skip: list.map(f => f.item.id) }), [lo, hi], SNAP_PX / ppf);
      dx += s.delta; at = s.at;
    }
    // 落在放不进的地方：松手就不动
    d.dx = dx; d.to = target(d, e, anchor.item.kind); d.copy = e.altKey;
    // 磁吸开着进主轨：看鼠标落在剩下哪一段的前半还是后半，其余主轨片段挪到让出位置以后的样子
    const toMain = d.to?.track?.role === 'main' && p.settings.magnet;
    slot.hidden = !toMain;
    const mainEls = new Map([...rows.querySelectorAll('.tl-row.main .tl-clip')].map(el => [el.dataset.id, el]));
    for (const el of mainEls.values()) el.style.transform = '';
    // 进主轨的是拖着的那条轨道上的和本来就在主轨上的，核心库把它们按先后挨着插在最早那段的新位置上（按剩下各段的中点算插在哪）
    const into = new Set();
    let shift = dx;
    if (toMain) {
      const block = list.filter(f => f.track === anchor.track || f.track.role === 'main').map(f => f.item).sort((a, b) => a.start - b.start);
      const r = mainSlot(p, block.map(c => c.id), frameAt(e.clientX)), lo = block[0].start;
      // 跟核心库一样：哪段都不能挪到 0 前面
      shift = Math.max(r.at - lo, -Math.min(...list.map(f => f.item.start)));
      const k = r.layout.filter(c => c.start + c.duration / 2 <= lo + shift).length, x0 = k < r.layout.length ? r.layout[k].start : r.layout.reduce((n, c) => n + c.duration, 0);
      const width = block.reduce((n, c) => n + c.duration, 0);
      for (const c of r.layout) { const el = mainEls.get(c.id); if (el) el.style.transform = `translateX(${(c.start + (c.start >= x0 ? width : 0) - findItem(p, c.id).item.start) * ppf}px)`; }
      for (const c of block) into.add(c.id);
      d.slotAt = anchor.item.start + shift;
      slot.style.left = `${fx(x0)}px`;
      at = null;
    }
    showGuide(at);
    // 松手以后的样子先算一遍：会新建轨道就在那里画横线；拖出磁吸主轨的，主轨剩下的先合上
    let next = null;
    try { const op = opOf(d); next = op && apply(p, op).project; } catch (error) { if (!(error instanceof EditError)) throw error; }
    showInsert(p, next);
    if (!toMain && next) for (const [id, el] of mainEls) { const now = findItem(next, id)?.item, was = findItem(p, id).item; if (now && !into.has(id)) el.style.transform = `translateX(${(now.start - was.start) * ppf}px)`; }
    const mainRow = rows.querySelector('.tl-row.main').getBoundingClientRect();
    for (const f of list) {
      const el = rows.querySelector(`.tl-clip[data-id="${f.item.id}"]`);
      if (!el) continue;
      el.classList.add('dragging');
      const from = rows.querySelector(`[data-track="${f.track.id}"]`).getBoundingClientRect();
      const toRow = f.track !== anchor.track ? null : d.to?.track ? rows.querySelector(`[data-track="${d.to.track.id}"]`).getBoundingClientRect() : null;
      const x = dx;
      const y = into.has(f.item.id) ? mainRow.top - from.top : f.track !== anchor.track ? 0 : toRow ? toRow.top - from.top : e.clientY - d.y0;
      el.style.transform = `translate(${x * ppf}px, ${y}px)`;
    }
  }
  // 松手时做哪一步（null 是不做）：挪；按着 ⌥ 是复制一份贴过去（原来的不动）
  function opOf(d) {
    const anchor = d.list[0], ids = d.list.map(f => f.item.id), to = d.to;
    if (!to) return null;
    const at = to.track?.role === 'main' && ui.project.settings.magnet ? d.slotAt : anchor.item.start + d.dx;
    const still = !to.newTrack && to.track === anchor.track && at === anchor.item.start;
    if (d.copy) {
      if (still) return null;
      const base = Math.min(...d.list.map(f => f.item.start));
      return { type: 'paste', at: at - (anchor.item.start - base), items: d.list.map(f => ({ item: structuredClone(f.item), track: f.track !== anchor.track ? f.track.id : to.track?.id ?? null })) };
    }
    if (to.newTrack) return { type: 'move', ids, newTrack: to.newTrack, at };
    if (still && ids.length === 1) return null;
    return { type: 'move', ids, track: to.track.id, at, ...(to.side ? { side: to.side } : {}) };
  }
  function dropMove(d, e) {
    d.copy = e.altKey;
    const op = opOf(d);
    if (!op) return render();
    ui.act(op);
  }

  // ——— 从素材区拖进来（app.js 在按下素材时调 ui.mediaDrag） ———
  // what：{ kind, media?, item（要加的片段） }。回 { move(e), drop(e), cancel() }
  function dragIn(what) {
    let plan = null;
    const clear = () => { slot.hidden = true; guide.hidden = true; insert.hidden = true; rows.querySelectorAll('.tl-clip.replacing').forEach(el => el.classList.remove('replacing')); };
    const decide = e => {
      const s = scroll.getBoundingClientRect();
      if (e.clientX < s.left || e.clientX > s.right || e.clientY < s.top || e.clientY > s.bottom) return null;
      const p = ui.project, f = frameAt(e.clientX), to = target(null, e, what.kind) || { newTrack: { type: FITS[what.kind] } };
      if (to.newTrack) return { op: { type: 'add', item: itemOf(), newTrack: to.newTrack, at: f } };
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tl-clip'), c = el && findItem(p, el.dataset.id)?.item;
      // 落在同一类片段中间是替换（图片不替换视频）
      if (c && what.media && ['video', 'audio'].includes(c.kind) && what.kind === c.kind) {
        const b = el.getBoundingClientRect(), near = Math.min(e.clientX - b.left, b.right - e.clientX);
        if (near > INSERT_ZONE) return { op: { type: 'replace', id: c.id, media: what.media }, el };
      }
      if (to.track.role === 'main' && p.settings.magnet) { const r = mainSlot(p, [], f); return { op: { type: 'add', item: itemOf(), track: to.track.id, at: r.at }, slot: r.at }; }
      return { op: { type: 'add', item: itemOf(), track: to.track.id, at: f } };
    };
    const itemOf = () => what.item;
    return {
      move(e) {
        clear();
        plan = decide(e);
        if (!plan) return;
        if (plan.el) plan.el.classList.add('replacing');
        if (plan.slot != null) { slot.hidden = false; slot.style.left = `${fx(plan.slot)}px`; }
        let next = null;
        if (plan.op.type === 'add') try { next = apply(ui.project, plan.op).project; } catch (error) { if (!(error instanceof EditError)) throw error; }
        showInsert(ui.project, next);
      },
      over(e) { this.move(e); edgeScroll(e, ev => this.move(ev)); },
      drop(e) { stopEdge(); this.move(e); clear(); if (plan) ui.act(plan.op); },
      cancel() { stopEdge(); clear(); },
    };
  }

  // ——— 滚轮：直接滚就缩放（以鼠标处为准，⌘、捏合也一样）；触控板左右划照常横滚；⌥ 横着滚，⇧ 上下滚 ———
  scroll.addEventListener('wheel', e => {
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroll.clientHeight : 1, dx = e.deltaX * k, dy = e.deltaY * k;
    if (e.altKey) { e.preventDefault(); scroll.scrollLeft += dy || dx; return; }
    if (e.shiftKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); scroll.scrollTop += dy || dx; return; }
    // 横着划为主（触控板左右划）：交给浏览器横滚
    if (!e.metaKey && !e.ctrlKey && Math.abs(dx) > Math.abs(dy)) return;
    if (!dy) return;
    e.preventDefault();
    const f = (e.clientX - sheetBox().left - headW()) / ui.state.ppf;
    zoomTo(ui.state.ppf * Math.exp(-dy * (e.ctrlKey && !e.metaKey ? 0.01 : 0.003)), f, e.clientX - scroll.getBoundingClientRect().left);
  }, { passive: false });
  // 缩放到 ppf，让第 f 帧留在离左边 x 像素的地方
  function zoomTo(ppf, f = ui.state.playhead, x = fx(ui.state.playhead) - scroll.scrollLeft) {
    ui.state.ppf = Math.min(40, Math.max(fitPpf() / 2, ppf));
    render();
    scroll.scrollLeft = Math.max(0, headW() + f * ui.state.ppf - x);
    ui.zoomed?.();
  }
  const fitPpf = () => (scroll.clientWidth - headW() - 60) / Math.max(total(), ui.project.fps * 10);
  const fit = () => zoomTo(fitPpf(), 0, headW());
  function setHeads(on) {
    headsOn = !!on;
    root.toggleAttribute('data-heads', headsOn);
    try { if (headsOn) localStorage.setItem(HEADS_KEY, '1'); else localStorage.removeItem(HEADS_KEY); } catch { /* 存不下就只这一次有效 */ }
    render();
    ui.headsChanged?.(headsOn);
  }

  guide.hidden = slot.hidden = hover.hidden = marquee.hidden = insert.hidden = true;
  // 拖到一半不拖了（工程被别人改了、锁上了）
  function cancel() { stopEdge(); if (!drag) return; if (drag.kind === 'trim' || drag.kind === 'roll') ui.peek?.(null); drag = null; guide.hidden = slot.hidden = marquee.hidden = insert.hidden = true; render(); }
  // 主轨露在看得见的地方（轨道多的时候打开工程用）
  function showMain() {
    const r = rows.querySelector('.tl-row.main');
    if (!r) return;
    const s = scroll.getBoundingClientRect(), b = r.getBoundingClientRect();
    if (b.bottom > s.bottom) scroll.scrollTop += b.bottom - s.bottom + 8;
  }
  return { render, place, follow, zoomTo, fit, setHeads, dragIn, frameAt, cancel, showMain, get headWidth() { return headW(); }, get heads() { return headsOn; }, get scroll() { return scroll; }, get dragging() { return !!drag; } };
}
