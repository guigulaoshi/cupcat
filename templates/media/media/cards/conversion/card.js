// 转粉率：近 30 天新增播放 ÷ 净增粉丝，只和这个平台自己的上一段比（服务端 manage/growth.mjs 用自己存的历史算）
export default async (box, { el, big, dot, platforms, names, onStats, signal }) => {
  const get = async () => { const r = await fetch('/api/accounts/conversion', { signal }); if (!r.ok) throw new Error(`conversion ${r.status}`); return (await r.json()).platforms || {}; };
  const draw = data => {
    const head = el('div', 'card-head'), list = el('div', 'convlist');
    head.append(el('h2', '', '转粉率'), el('span', 'card-sub', '每涨 1 个粉丝的播放'));
    for (const p of platforms) {
      const x = data[p]; if (!x) continue;
      const row = el('div', 'convrow'), name = el('span', 'fname'), per = x.now?.per;
      name.append(dot(p), names[p]);
      row.append(name, el('b', '', per ? `约 ${big(per)} 次` : '数据还不够'), el('small', '', per && x.before?.per ? `之前 ${big(x.before.per)} 次` : ''));
      row.classList.toggle('lack', !per);
      if (x.now?.plays != null) row.title = `近 ${x.now.days} 天：新增播放 ${x.now.plays.toLocaleString('zh-CN')}，净增粉丝 ${x.now.fans.toLocaleString('zh-CN')}`;
      list.append(row);
    }
    box.replaceChildren(head, list.childElementCount ? list : el('div', 'card-none', '数据还不够'));
  };
  draw(await get());
  return onStats(() => { get().then(draw).catch(() => { /* 没取到就留着上次的 */ }); });
};
