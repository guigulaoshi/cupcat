// 各平台在线人数图，画成一层层叠起来的面积曲线：直播台中栏那张，和投到直播画面上实时变动的那张用同一份画法，两边长得一样。最近十分钟、每十秒一个点，各平台的在线人数一层一层往上叠，最上面那条边就是合计。
// 叠的次序固定（抖音在最下面），颜色跟着平台走，不跟着多少走。读不到人数的平台那一层就是 0、不画。没有图例：每一层最右边旁边标平台的标和现在的人数，0 的不标。
// 合计写在图里面的右上角。字号、线宽都按 SVG 的坐标算，调用的人给多大的画布就画多大（直播画面上那张给的是固定的 480 宽，整张跟着框缩放）。
(() => {
  const ORDER = ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok'], SVG = 'http://www.w3.org/2000/svg';
  const COLORS = { douyin: '#eda100', bilibili: '#2a78d6', xiaohongshu: '#eb6834', weixin: '#1baf7a', youtube: '#8b5cf6', tiktok: '#d1468f' };
  const el = (tag, attrs = {}, text) => { const node = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); if (text != null) node.textContent = text; return node; };
  const people = n => n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '')}万` : n.toLocaleString('zh-CN');
  function niceMax(v) { if (v <= 4) return 4; const base = 10 ** Math.floor(Math.log10(v)); return [1, 1.2, 1.6, 2, 3, 4, 6, 8, 10].map(k => k * base).find(n => n >= v); }   // 纵轴的顶：比最大的数高一点的整数，中间那条线也是整数
  let measure = null;
  // svg：画在哪；heat：服务给的 { step, series: {平台: [61 个数]} }；W、H：画布多大（SVG 坐标）；
  // o.color(p) 平台的颜色；o.font 量字宽用的字体；o.at 鼠标指着第几个点（画一条竖线）；o.panel 画一块底（直播画面上用，图正好铺满框）
  function draw(svg, heat, W, H, o = {}) {
    if (!heat) return null;
    const n = heat.series[ORDER[0]].length, color = o.color || (p => COLORS[p]);
    // 右边留的空只够标最右边那几层（平台的标 + 人数）：没人的时候几乎不留，有人的时候照最长的那个数留，图右边不空出一大块
    const nowLabels = ORDER.map(p => heat.series[p][n - 1] || 0).filter(v => v > 0).map(people);
    measure ||= document.createElement('canvas').getContext('2d'); measure.font = `700 12px ${o.font || 'sans-serif'}`;
    const tagRoom = nowLabels.length ? Math.ceil(6 + 14 + 4 + Math.max(...nowLabels.map(t => measure.measureText(t).width)) + 4) : 0;
    const inset = o.panel ? 10 : 0, pad = { left: 34 + inset, right: Math.max(10, tagRoom) + inset, top: 8 + inset, bottom: 18 + inset };
    // 叠起来：每一层的下沿是它下面几层的和
    const stack = [], floor = Array(n).fill(0);
    for (const p of ORDER) { const low = floor.slice(), high = low.map((v, i) => v + (heat.series[p][i] || 0)); stack.push({ p, low, high }); for (let i = 0; i < n; i++) floor[i] = high[i]; }
    // 纵轴跟着数实时缩放：按眼下这十分钟里最高的合计重算，最高点只到大约八成高，留出往上涨的空
    const max = niceMax(Math.max(1, ...floor) * 1.25);
    const x = i => pad.left + (W - pad.left - pad.right) * i / (n - 1), y = v => pad.top + (H - pad.top - pad.bottom) * (1 - v / max);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const parts = [];
    if (o.panel) parts.push(el('rect', { class: 'panel', x: 0, y: 0, width: W, height: H, rx: 12 }));
    for (const v of [0, max / 2, max]) parts.push(el('line', { class: 'grid', x1: pad.left, x2: W - pad.right, y1: y(v), y2: y(v) }), el('text', { class: 'axis', x: pad.left - 5, y: y(v) + 3.5, 'text-anchor': 'end' }, people(v)));
    for (const [i, label, anchor] of [[0, '10 分钟前', 'start'], [(n - 1) / 2, '5 分钟前', 'middle'], [n - 1, '现在', 'end']]) parts.push(el('text', { class: 'axis', x: x(i), y: H - 4 - inset, 'text-anchor': anchor }, label));
    for (const s of stack) {
      if (!s.high.some((v, i) => v > s.low[i])) continue;   // 一直是 0 的平台不画
      const top = s.high.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`), bottom = s.low.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).reverse();
      parts.push(el('polygon', { class: 'band', fill: color(s.p), points: [...top, ...bottom].join(' '), 'data-platform': s.p }));
    }
    // 每一层在最右边（现在）那一段的正中，旁边一个平台的标、一个人数；挨得太近就往下挪开（不重叠），挪出图了再整体往上推。
    const tags = stack.filter(s => s.high[n - 1] > s.low[n - 1]).map(s => ({ p: s.p, v: s.high[n - 1] - s.low[n - 1], at: y((s.low[n - 1] + s.high[n - 1]) / 2) })).sort((a, b) => a.at - b.at);
    const gap = 17, lowest = H - pad.bottom - 7;
    for (let i = 1; i < tags.length; i++) tags[i].at = Math.max(tags[i].at, tags[i - 1].at + gap);
    for (let i = tags.length - 1; i >= 0; i--) tags[i].at = Math.min(tags[i].at, i === tags.length - 1 ? lowest : tags[i + 1].at - gap);
    for (const t of tags) {
      const g = el('g', { class: 'tag', 'data-platform': t.p }), x0 = x(n - 1) + 6;
      g.append(el('image', { href: `/logo/${t.p}.png`, x: x0, y: t.at - 7, width: 14, height: 14 }), el('text', { class: 'name', x: x0 + 18, y: t.at + 4 }, people(t.v)));
      parts.push(g);
    }
    if (floor.some(v => v > 0)) parts.push(el('polyline', { class: 'total', points: floor.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ') }));
    // 合计是 0 就不写
    if (floor[n - 1] && o.sum !== false) parts.push(el('text', { class: 'sum', x: W - pad.right - 4, y: pad.top + 15, 'text-anchor': 'end' }, `${o.panel ? '在线 ' : '合计 '}${people(floor[n - 1] || 0)}`));
    if (o.at >= 0) parts.push(el('line', { class: 'cross', x1: x(o.at), x2: x(o.at), y1: pad.top, y2: H - pad.bottom }));
    svg.replaceChildren(...parts);
    return { x, pad, W, n };
  }
  self.cupcatCrowd = { draw, people, ORDER, COLORS };
})();
