// youtube 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（2026-12-05 写的）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 在工作室页面里调它自己的作品接口（list_creator_videos，带着登录：SAPISID 算出的 SAPISIDHASH）。一页 30 条，按发布时间从新到旧，翻到 days 以前为止。
// 只算公开的和定时发布的；私享、不公开、草稿不算（和抖音“仅自己可见不算”一样）。播放用 externalViewCount（工作室“观看次数”那一栏），转发、收藏 YouTube 没有
const grabVideos = once(async () => {
  const cfg = window.ytcfg; if (!cfg?.get) return [];
  const ck = n => (document.cookie.match(new RegExp(`(?:^|; )${n}=([^;]*)`)) || [])[1];
  const sid = ck('SAPISID') || ck('__Secure-3PAPISID'); if (!sid) return [];
  const sha1 = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
  const ts = Math.floor(Date.now() / 1000), origin = location.origin;
  const headers = { 'Content-Type': 'application/json', Authorization: `SAPISIDHASH ${ts}_${await sha1(`${ts} ${sid} ${origin}`)}`, 'X-Origin': origin, 'X-Goog-AuthUser': String(cfg.get('SESSION_INDEX') ?? 0) };
  if (cfg.get('DELEGATED_SESSION_ID')) headers['X-Goog-PageId'] = cfg.get('DELEGATED_SESSION_ID');
  const mask = { videoId: true, title: true, description: true, timePublishedSeconds: true, lengthSeconds: true, privacy: true, status: true, publicMetrics: { all: true }, scheduledPublishingDetails: { all: true } };
  const all = []; let token = '';
  for (let k = 0; k < pagesMax * 2; k++) {
    const body = { filter: { and: { operands: [{ channelIdIs: { value: cfg.get('CHANNEL_ID') } }, { videoOriginIs: { value: 'VIDEO_ORIGIN_UPLOAD' } }] } }, order: 'VIDEO_ORDER_DISPLAY_TIME_DESC', pageSize: 30, mask, context: cfg.get('INNERTUBE_CONTEXT'), ...(token ? { pageToken: token } : {}) };
    const j = await (await fetch(`/youtubei/v1/creator/list_creator_videos?alt=json&key=${cfg.get('INNERTUBE_API_KEY')}`, { method: 'POST', credentials: 'include', headers, body: JSON.stringify(body) })).json();
    const list = j.videos || []; all.push(...list);
    token = j.nextPageToken;
    if (!token || !list.length || list.some(v => +v.timePublishedSeconds * 1000 < WINDOW)) break;
    await rest(1500, 4000);
  }
  // 定时发布：scheduledPublishingDetails 里那个“…Seconds”的时间在以后
  const planned = v => { const d = v.scheduledPublishingDetails || {}; const s = Object.entries(d).find(([key, x]) => /seconds/i.test(key) && +x > 0)?.[1]; return s && +s * 1000 > Date.now() ? +s * 1000 : 0; };
  return all.map(v => ({ v, when: planned(v) })).filter(({ v, when }) => when || v.privacy === 'VIDEO_PRIVACY_PUBLIC').map(({ v, when }) => { const m = v.publicMetrics || {}, n = x => (x == null ? undefined : +x);
    return { id: `youtube:${v.videoId}`, dur: +v.lengthSeconds || 0, title: clean(v.title), alt: clean(v.description), cover: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`, at: when || +v.timePublishedSeconds * 1000, scheduled: !!when, play: n(m.externalViewCount ?? m.viewCount), like: n(m.likeCount), comment: n(m.commentCount) }; });
});
