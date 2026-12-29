// 发布频次：前 10 天发了几个视频（同一个视频各平台算一个，单平台的也算），没发就是 0
export default (box, { el, moving, trend, stats, onStats }) => {
  let stop = () => {};
  const draw = () => {
    stop();
    const line = moving(stats().groups, () => 1).map(({ d, vals }) => ({ d, v: vals.length, n: vals.length }));
    if (!line.length) { const head = el('div', 'card-head'); head.append(el('h2', '', '发布频次')); box.replaceChildren(head, el('div', 'card-none', '数据还不够')); return; }
    stop = trend(box, '发布频次', line, { badge: `${line.at(-1).v} 条/10天`, tip: p => `前 10 天发了 ${p.n} 个视频`, gapless: true });
  };
  draw();
  const off = onStats(draw);
  return () => { off(); stop(); };
};
