// 转粉率：近 30 天新增播放 ÷ 净增粉丝，只和这个平台自己的上一段比（api.mjs 用自己存的历史算）
export default async (box, { el, big, dot, platforms, names, onStats, api, t }) => {
  const get = async () => (await api('')).platforms;
  const draw = data => {
    const head = el('div', 'card-head'), list = el('div', 'convlist');
    head.append(el('h2', '', t('转粉率')), el('span', 'card-sub', t('每涨 1 个粉丝的播放')));
    for (const p of platforms) {
      const x = data[p]; if (!x) continue;
      const row = el('div', 'convrow'), name = el('span', 'fname'), per = x.now?.per;
      name.append(dot(p), names[p]);
      row.append(name, el('b', '', per ? t('约 {} 次', big(per)) : t('数据还不够')), el('small', '', per && x.before?.per ? t('之前 {} 次', big(x.before.per)) : ''));
      row.classList.toggle('lack', !per);
      if (x.now?.plays != null) row.title = t('近 {} 天：新增播放 {}，净增粉丝 {}', x.now.days, x.now.plays.toLocaleString('zh-CN'), x.now.fans.toLocaleString('zh-CN'));
      list.append(row);
    }
    box.replaceChildren(head, list.childElementCount ? list : el('div', 'card-none', t('数据还不够')));
  };
  draw(await get());
  return onStats(() => { get().then(draw).catch(() => { /* 没取到就留着上次的 */ }); });
};
