// 剪辑画字幕和文字：预览（播放器画布）和导出（后台 Chrome 画成透明 PNG）都用这一个函数，所以两边的字一模一样。
// 样式和位置界面上不做，由 Agent 写进片段的 props：
//   props.text 字（\n 换行）；props.style { size 字高占画面高的几分之几（默认 .045）、color 字色、stroke 描边色、strokeWidth 描边占字高的几分之几（大于 1 当像素）、weight 粗细、font 字体 }；
//   props.transform { x, y 从默认位置挪多少像素、scale }。默认位置是画面横向正中、字的底边在画面高度 85% 处，太长的一行按画面宽 88% 折行。
export const TEXT_DEFAULTS = { size: .045, color: '#ffffff', stroke: '#000000', strokeWidth: .12, weight: 600, font: '"PingFang SC", "Hiragino Sans GB", sans-serif' };

// 描边宽（工程像素）：strokeWidth 本是占字高的比例；Agent 常按像素写成 4、6，大于 1 就当像素，免得描边比字还粗糊成黑块
export const strokePx = (s, size) => s.stroke && s.strokeWidth > 0 ? (s.strokeWidth > 1 ? s.strokeWidth : size * s.strokeWidth) : 0;

// 太长的一行折成几行：中日韩文字一个字一断，英文等按词断（词带着后面的空格），一个词比整行还长才拆字
const UNIT = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+\s*|\s+/g;
export function wrap(ctx, line, max) {
  const out = [], fits = t => ctx.measureText(t.trimEnd()).width <= max;
  // 单个词就比整行还长的，拆成一个个字再排
  const units = (line.match(UNIT) || ['']).flatMap(u => (fits(u) ? [u] : [...u]));
  let cur = '';
  for (const u of units) {
    if (!cur || fits(cur + u)) { cur += u; continue; }
    out.push(cur.trimEnd()); cur = u.trimStart();
  }
  return [...out, cur.trimEnd()];
}

// 片段 c 的字怎么摆：字号、几行、每行的基线位置，和整块字占的框（工程像素）。没字回 null
export function layoutText(ctx, p, c) {
  const text = String(c.props.text ?? c.name ?? '');
  if (!text.trim()) return null;
  const s = { ...TEXT_DEFAULTS, ...c.props.style }, t = { x: 0, y: 0, scale: 1, ...c.props.transform };
  const size = Math.max(1, Math.round(s.size * p.height * t.scale));
  ctx.save();
  ctx.font = `${s.weight} ${size}px ${s.font}`;
  const lines = text.split('\n').flatMap(l => wrap(ctx, l, p.width * .88)), width = Math.max(...lines.map(l => ctx.measureText(l).width));
  ctx.restore();
  const lead = Math.round(size * 1.25), x = p.width / 2 + t.x, bottom = p.height * .85 + t.y;
  const pad = strokePx(s, size);
  const top = bottom - (lines.length - 1) * lead - size;
  return { s, size, lines, lead, x, bottom, box: { x: x - width / 2 - pad, y: top - pad, width: width + pad * 2, height: bottom + size * .25 - top + pad * 2 } };
}

// 在 ctx 上画片段 c 的字（ctx 的大小就是工程画幅）
export function drawText(ctx, p, c) {
  const l = layoutText(ctx, p, c);
  if (!l) return;
  const { s, size, lines, lead, x, bottom } = l;
  ctx.save();
  ctx.font = `${s.weight} ${size}px ${s.font}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  lines.forEach((line, i) => {
    const y = bottom - (lines.length - 1 - i) * lead;
    const sw = strokePx(s, size);
    if (sw > 0) { ctx.lineWidth = Math.max(1, sw); ctx.strokeStyle = s.stroke; ctx.strokeText(line, x, y); }
    ctx.fillStyle = s.color; ctx.fillText(line, x, y);
  });
  ctx.restore();
}
