// 热度：只算发了三个平台以上的视频（只发一两个平台的多是商单，不算），前 10 天发的视频的平均热度，那 10 天没发就断开
export default (box, { el, big, heatOf, moving, trend, stats, onStats }) => {
  let stop = () => {};
  const draw = () => {
    stop();
    const multi = stats().groups.filter(g => new Set(g.items.map(v => v.p)).size >= 3);
    const line = moving(multi, heatOf).map(({ d, vals }) => ({ d, v: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null, n: vals.length }));
    const now = line.findLast(p => p.v != null)?.v;
    if (!line.length) { const head = el('div', 'card-head'); head.append(el('h2', '', '热度')); box.replaceChildren(head, el('div', 'card-none', '数据还不够')); return; }
    stop = trend(box, '热度', line, { badge: now != null ? big(Math.round(now)) : '—', tip: p => (p.v == null ? '前 10 天没发视频' : `前 10 天 ${p.n} 个视频，平均热度 ${big(Math.round(p.v))}`) });
  };
  draw();
  const off = onStats(draw);
  return () => { off(); stop(); };
};
