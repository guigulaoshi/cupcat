// 手机预览页时间轴的手势，挂在 window.tlZoom。单指拖播放位置（放大时拖到边上自己往前滚）；双指捏合放大缩小、一起移动是左右看，两根手指不用同时按下；双击在放大和全长之间换。
// 触控板：捏合（带 ctrlKey 的滚轮）放大缩小，左右滑是左右看。track 是露着的框，wide 是里面放大了的那条（里面的东西都按总长的百分之几摆，放大只改它的宽）。
window.tlZoom = ({ track, wide, view, total, can, at, seek, scrub }) => {
  const LEAST_S = 3, EDGE = 28;   // 放到最大时框里至少还有几秒；拖到离边这么近就自己滚
  let zoom = 1, pan = 0, last = 0;   // pan：框的左边在总长的几成
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), most = () => Math.max(1, total() / LEAST_S);
  const box = () => track.getBoundingClientRect(), fracOf = x => { const r = box(); return (x - r.left) / Math.max(1, r.width); };
  function apply() {
    zoom = clamp(zoom, 1, most()); pan = clamp(pan, 0, 1 - 1 / zoom);
    wide.style.width = `${zoom * 100}%`; wide.style.transform = pan ? `translateX(${-pan * 100}%)` : '';
    track.classList.toggle('zoomed', zoom > 1.001);
    view.style.left = `${pan * 100}%`; view.style.width = `${100 / zoom}%`;   // 底下小条：现在看的是整条里的哪一截
  }
  // 以框里 x 处为准放大到 z，那一刻不动
  function zoomAt(z, x) { const here = pan + x / zoom; zoom = clamp(z, 1, most()); pan = here - x / zoom; apply(); }
  const inside = f => f >= pan - 1e-6 && f <= pan + 1 / zoom + 1e-6;
  const reveal = (f, where = 0.5) => { if (zoom > 1 && !inside(f)) { pan = f - where / zoom; apply(); } };

  let mode = '', from = 0, born = 0, startX = 0, moved = false, grip = null, edge = 0, edgeX = 0, tap = null;   // mode：scrub 单指拖、pinch 双指、rest 双指抬起了一根，等它回来或者都抬起
  const go = x => { const f = clamp(pan + clamp(fracOf(x), 0, 1) / zoom, 0, 1); last = f; seek(f * total()); };
  function roll() {
    edge = 0;
    if (mode !== 'scrub' || zoom <= 1) return;
    const r = box(), push = edgeX < r.left + EDGE ? edgeX - r.left - EDGE : edgeX > r.right - EDGE ? edgeX - r.right + EDGE : 0;
    if (!push) return;
    const was = pan; pan += clamp(push / EDGE, -1.5, 1.5) * 0.012 / zoom; apply();
    if (pan !== was) { go(edgeX); edge = requestAnimationFrame(roll); }
  }
  function set(next) { if (mode === next) return; if (mode === 'scrub') { cancelAnimationFrame(edge); edge = 0; scrub(false); } mode = next; if (mode === 'scrub') scrub(true); }
  function press(x) { from = at(); born = performance.now(); startX = x; moved = false; edgeX = x; set('scrub'); go(x); }
  function drag(x) { if (Math.abs(x - startX) > 8) moved = true; edgeX = x; go(x); if (!edge) edge = requestAnimationFrame(roll); }
  function lift(x) {
    set('');
    const t = performance.now();
    if (moved || t - born > 400) { tap = null; return; }
    if (tap && t - tap.t < 320 && Math.abs(x - tap.x) < 24) { tap = null; if (zoom > 1.001) { zoom = 1; apply(); } else zoomAt(Math.min(most(), Math.max(4, total() / 20)), clamp(fracOf(x), 0, 1)); } else tap = { t, x };
  }

  // 触屏：每次都看屏幕上现在有哪几根手指，不管谁先谁后、隔了多久。有一根按在时间轴上、又有第二根（落在框外面也算），就是缩放
  const mine = t => track.contains(t.target);
  function touch(e) {
    const all = [...e.touches], on = all.filter(mine);
    if (!on.length || !can() || !(total() > 0)) { if (mode) { const t = e.changedTouches[0]; if (mode === 'scrub' && e.type === 'touchend' && t) lift(t.clientX); else set(''); } return; }
    if (all.length >= 2) {
      const [a, b] = [on[0], on[1] || all.find(t => t !== on[0])], key = [a.identifier, b.identifier].sort().join();
      const gap = Math.max(40, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), mid = fracOf((a.clientX + b.clientX) / 2);
      if (e.cancelable) e.preventDefault();   // 不让浏览器拿去放大整页、滚动
      if (mode !== 'pinch' || grip.key !== key) {
        // 第一根手指只是先放上来的：它带走的播放位置还回去；已经认真拖了一阵的留着
        if (mode === 'scrub' && !(moved && performance.now() - born > 400)) { seek(from); last = from / total(); }
        tap = null; set('pinch'); grip = { key, gap, zoom, here: pan + mid / zoom };
        return;
      }
      // 手指张开的距离有限、片子可以很长：缩放比手指张开的倍数走得快一点
      zoom = clamp(grip.zoom * (gap / grip.gap) ** 1.5, 1, most()); pan = grip.here - mid / zoom; apply();
      return;
    }
    if (mode === 'pinch' || mode === 'rest') { set('rest'); return; }
    const t = on[0];
    if (e.type === 'touchstart') { if (t.target.closest('.tl-pin')) return; if (e.cancelable) e.preventDefault(); press(t.clientX); } else if (mode === 'scrub' && e.type === 'touchmove') { if (e.cancelable) e.preventDefault(); drag(t.clientX); }
  }
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) window.addEventListener(t, touch, { capture: true, passive: false });
  // 按着不动时手机会当成长按选字、弹菜单，把手势抢走
  for (const t of ['contextmenu', 'selectstart']) track.addEventListener(t, e => e.preventDefault());

  // 鼠标、触控笔
  let held = null;
  track.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' || e.button || held !== null || !can() || !(total() > 0) || e.target.closest('.tl-pin')) return; held = e.pointerId; try { track.setPointerCapture(held); } catch { /* 合成的事件 */ } press(e.clientX); });
  track.addEventListener('pointermove', e => { if (e.pointerId === held) drag(e.clientX); });
  for (const t of ['pointerup', 'pointercancel']) track.addEventListener(t, e => { if (e.pointerId !== held) return; held = null; if (t === 'pointerup') lift(e.clientX); else set(''); });
  track.addEventListener('wheel', e => {
    if (!can() || !(total() > 0)) return;
    if (e.ctrlKey) { e.preventDefault(); zoomAt(zoom * Math.exp(-clamp(e.deltaY, -60, 60) * 0.012), clamp(fracOf(e.clientX), 0, 1)); } else if (zoom > 1 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); pan += e.deltaX / Math.max(1, box().width) / zoom; apply(); }
  }, { passive: false });
  apply();
  return {
    get zoom() { return zoom; }, get pan() { return pan; }, get busy() { return !!mode; },
    // 播放位置变了：放大着、刚才还看得见的，跟着翻过去；自己移开去看别处的不拽回来。jump 是从别处跳过来的（点批注、点段落），一定露出来
    follow(sec, jump = false) { const f = total() > 0 ? clamp(sec / total(), 0, 1) : 0; if (!mode) { if (jump) reveal(f); else if (inside(last)) reveal(f, 0.08); } last = f; },
    reset() { zoom = 1; pan = 0; last = 0; apply(); }, refit: apply,
  };
};
