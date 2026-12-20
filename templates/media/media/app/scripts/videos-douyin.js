// douyin 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 一页 20 条，往前翻到 90 天以前（置顶的老作品不算）为止，最多翻 10 页
const grabVideos = once(async () => { let all = [], cursor = 0;
  for (let k = 0; k < pagesMax * 2; k++) {
    const j = await (await fetch(`/janus/douyin/creator/pc/work_list?scene=star_atlas&device_platform=android&status=0&count=20&max_cursor=${cursor}`, { credentials: 'include' })).json();
    const list = j.aweme_list || []; all.push(...list);
    if (!j.has_more || !list.length || list.some(a => !a.is_pinned && a.create_time * 1000 < WINDOW)) break;
    cursor = j.max_cursor;
    await rest(1500, 4000);
  }
  const seen = new Set();
  // 仅自己可见的（还没定日期的商单、私密）不算；
  // 定时发布的（timer.status 0、发布时间在以后）照样读，标 scheduled，时间用定好的发布时间
  return all.filter(a => !seen.has(a.aweme_id) && seen.add(a.aweme_id)).filter(a => !a.status?.self_see && !a.status?.is_private && !a.status?.is_delete).map(a => { const s = a.statistics || {}, when = (a.timer?.public_time || a.create_time) * 1000, scheduled = a.timer?.status === 0 && when > Date.now(); return { id: `douyin:${a.aweme_id}`, dur: Math.round((a.video?.duration || a.duration || 0) / 1000), title: clean(a.item_title || a.desc), alt: clean(a.desc), cover: (a.Cover?.url_list || a.video?.cover?.url_list || [])[0] || '', at: when, scheduled, pinned: !!a.is_pinned, play: s.play_count, like: s.digg_count, comment: s.comment_count, share: s.share_count, collect: s.collect_count }; });; });
