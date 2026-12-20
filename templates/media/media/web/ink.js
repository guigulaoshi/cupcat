// 画笔的笔迹（用鼠标在直播画面上画，能选颜色、能清空）：直播台的预览和 OBS 里叠在人前面那一层（/wall?front=1）都用这一份画。
// 一笔是一串点，坐标是画面宽、高的比例；粗细是画面宽的比例。圆头圆角，点和点之间用二次曲线连成顺的线；底下垫一层淡淡的暗影，画在亮的地方也看得清。
// 服务推来的是增量：all（刚连上时的全部）、draw（某一笔接上几个点）、undo（撤掉某一笔）、clear（全擦）。
self.cupcatInk = function (canvas) {
  const ctx = canvas.getContext('2d');
  let strokes = [], queued = false;
  function fit() {
    const box = canvas.getBoundingClientRect(), k = devicePixelRatio || 1, w = Math.round(box.width * k), h = Math.round(box.height * k);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }
  function line(s) {
    const W = canvas.width, H = canvas.height, p = s.points;
    if (!p.length) return;
    ctx.strokeStyle = ctx.fillStyle = s.color; ctx.lineWidth = Math.max(1, s.size * W);
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = s.size * W * .6;
    if (p.length === 1) { ctx.beginPath(); ctx.arc(p[0][0] * W, p[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); return; }
    ctx.beginPath(); ctx.moveTo(p[0][0] * W, p[0][1] * H);
    for (let i = 1; i < p.length - 1; i++) { const mx = (p[i][0] + p[i + 1][0]) / 2 * W, my = (p[i][1] + p[i + 1][1]) / 2 * H; ctx.quadraticCurveTo(p[i][0] * W, p[i][1] * H, mx, my); }
    ctx.lineTo(p.at(-1)[0] * W, p.at(-1)[1] * H); ctx.stroke();
  }
  function draw() { queued = false; fit(); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.lineCap = ctx.lineJoin = 'round'; for (const s of strokes) line(s); }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  new ResizeObserver(later).observe(canvas);
  return {
    get strokes() { return strokes; },
    apply(m) {
      if (m.op === 'all') strokes = (m.strokes || []).map(s => ({ ...s, points: [...s.points] }));
      else if (m.op === 'clear') strokes = [];
      else if (m.op === 'undo') strokes = strokes.filter(s => s.id !== m.id);
      else if (m.op === 'draw') { let s = strokes.find(x => x.id === m.id); if (!s) strokes.push(s = { id: m.id, color: m.color, size: m.size, points: [] }); s.points.push(...m.points); }
      later();
    },
    redraw: later,
  };
};
