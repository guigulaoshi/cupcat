// 涨粉曲线：每个有读数的日子一个点，近 10 天平均每天净增多少粉丝（api.mjs 用自己存的历史算）。
// 没读数的日子不补：两次读数隔 5 天以内直接连，再久断开
const GAP = 5;
const PICK = 'cupcat-growth-platform';
export default async (box, { el, big, trend, platforms, names, today, onStats, api, t }) => {
  const get = async () => (await api('')).platforms;
  let data = await get(), stop = () => {}, pick = '';
  try { pick = localStorage.getItem(PICK) || ''; } catch { /* 记不住就看全部 */ }
  const signed = n => `${n > 0 ? '+' : ''}${big(n)}`;
  const draw = () => {
    stop(); stop = () => {};
    const have = platforms.filter(p => data[p]?.length), on = have.includes(pick) ? [pick] : have;
    const select = el('select'); select.setAttribute('aria-label', t('看哪个平台'));
    for (const [value, text] of [['', t('全部平台')], ...have.map(p => [p, names[p]])]) { const o = el('option', '', text); o.value = value; select.append(o); }
    select.value = on.length === 1 && on[0] === pick ? pick : '';
    select.onchange = () => { pick = select.value; try { localStorage.setItem(PICK, pick); } catch { /* 同上 */ } draw(); };
    // 几个平台加在一起：各平台不一定同一天读到，每个平台取那天或之前 5 天内最近的一个点，再久的不算它
    const at = new Map();
    for (const d of new Set(on.flatMap(p => data[p].map(x => x.d)))) {
      const xs = on.map(p => data[p].findLast(x => x.d <= d && d - x.d <= GAP)).filter(Boolean);
      at.set(d, { v: xs.reduce((n, x) => n + x.net / x.days, 0), net: xs[0].net, days: xs[0].days, n: xs.length });
    }
    const days = [...at.keys()].sort((a, b) => a - b);
    if (days.length < 2) { const head = el('div', 'card-head'); head.append(el('h2', '', t('涨粉曲线'))); if (have.length) head.append(select); box.replaceChildren(head, el('div', 'card-none', t('数据还不够'))); return; }
    const line = []; for (let d = days[0]; d <= Math.max(today(), days.at(-1)); d++) line.push({ d, v: null, ...at.get(d) });
    const badge = el('span', 'card-sub'), now = at.get(days.at(-1)); badge.append(select, ' ', el('span', '', t('{}/天', signed(Math.round(now.v)))));
    stop = trend(box, t('涨粉曲线'), line, { badge, join: GAP, tip: p => (p.v == null ? t('这天没读数') : on.length > 1 ? t('{} 个平台，平均每天 {}', p.n, signed(Math.round(p.v))) : t('{} 天净增 {}，平均每天 {}', p.days, signed(p.net), signed(Math.round(p.v)))) });
  };
  draw();
  const off = onStats(() => { get().then(d => { data = d; draw(); }).catch(() => { /* 没取到就留着上次的 */ }); });
  return () => { off(); stop(); };
};
