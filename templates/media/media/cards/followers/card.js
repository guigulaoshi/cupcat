// 全网粉丝：总数和各平台的横条。读不到时沿用上次的数，不另写说明小字
export default (box, { el, big, dot, platforms, names, color, stats, onStats }) => {
  const draw = () => {
    const L = stats().latest, fans = platforms.map(p => ({ p, v: L[p]?.fans || 0 })).filter(x => x.v > 0).sort((a, b) => b.v - a.v);
    const known = platforms.some(p => L[p]?.fans != null), total = fans.reduce((n, x) => n + x.v, 0), most = Math.max(1, ...fans.map(x => x.v));
    const head = el('div', 'card-head'), chart = el('div', 'fanchart');
    head.append(el('h2', '', '全网粉丝'), el('b', 'card-num', known ? big(total) : '—'));
    // 一个平台一根条，和视频卡里的条一个样：粗一点、上下贴着，数字写在条上
    for (const x of fans) {
      const pct = x.v / most * 100, row = el('div', 'fanrow'), bar = el('span', 'cbar'), fill = el('i'), num = el('b', '', big(x.v)), name = el('span', 'fname');
      name.append(dot(x.p), names[x.p]);
      fill.style.width = `${pct}%`; fill.style.minWidth = '1px'; fill.style.background = color[x.p]; bar.append(fill);   // 按真实比例画，几十个粉丝的平台和几万的比就只有一个像素
      if (pct >= 45) { num.className = 'in'; num.style.color = `var(--pc-${x.p}-ink)`; fill.append(num); } else { num.className = 'out'; num.style.left = `calc(${pct}% + 5px)`; bar.append(num); }
      row.append(name, bar); row.title = `${names[x.p]} ${x.v.toLocaleString('zh-CN')} 粉丝，占全平台 ${Math.round(x.v / total * 100)}%`;
      chart.append(row);
    }
    box.replaceChildren(head, chart);
  };
  draw();
  return onStats(draw);
};
