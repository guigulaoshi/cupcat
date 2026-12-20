// bilibili 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 一页 30 条，往前翻到 90 天以前为止，最多 6 页
const grabVideos = once(async () => { const arcs = [];
  for (let pn = 1; pn <= pagesMax; pn++) {
    const j = await (await fetch(`/x/web/archives?status=pubed&pn=${pn}&ps=30&coop=1&interactive=1`, { credentials: 'include' })).json(), list = j.data?.arc_audits || [];
    arcs.push(...list);
    if (list.length < 30 || list.some(a => ((a.Archive?.ptime || a.Archive?.ctime) * 1000) < WINDOW)) break;
    await rest(1500, 4000);
  }
  await rest(1000, 3000);
  // 定时发布的（通过审核、等待发布：state -40，dtime 是定好的时间）另取一页
  try { const j = await (await fetch('/x/web/archives?status=is_pubing,not_pubed&pn=1&ps=30&coop=1&interactive=1', { credentials: 'include' })).json(); for (const a of j.data?.arc_audits || []) if (a.Archive?.dtime * 1000 > Date.now() && !arcs.some(b => b.Archive?.bvid === a.Archive.bvid)) arcs.push({ ...a, scheduled: true }); } catch { /* 读不到就只有已发布的 */ }
  return arcs.map(a => { const v = a.Archive || {}, s = a.stat || {}; return { id: `bilibili:${v.bvid}`, dur: v.duration || 0, title: clean(v.title), alt: clean(v.desc), cover: String(v.cover || '').replace(/^http:/, 'https:'), at: (a.scheduled ? v.dtime : v.ptime || v.ctime) * 1000, scheduled: !!a.scheduled, play: s.view, like: s.like, comment: s.reply, share: s.share, collect: s.favorite, coin: s.coin, danmaku: s.danmaku }; }); });
