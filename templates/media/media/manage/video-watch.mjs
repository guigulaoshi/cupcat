// 盯着已经公开的视频：上次读到是公开的、这次在读取范围里却不见了，或者平台说没过审、有地区不能看，就记一条提醒（accounts.mjs 的 problems 报到顶栏）。
// 每个平台一份状态，存在数据库 app_state（video_watch/平台）：
// { ids: { 编号: { at, title, miss? } }, flags: { 编号: { kind: 'gone'|'rejected'|'blocked', why, title, at, quiet? } } }
// at（flags 里的）是这条问题哪一轮出的：同一条问题一直是这个时刻，用户点过「已解决」就不再报；原因变了、好了又坏才换成新的。
const DAY = 864e5, WINDOW = 30 * DAY;   // 网页平时只读最近 31 天，留一天余量
const SHORT = 10;                       // 少于这么多条：没有翻页、滚动读不完的问题
// 视频号页面上没有视频编号，拿显示的发布时间当编号，电脑换个时区就全变了，认不准「不见了」
const NO_ID = new Set(['weixin']);
// 按页面上的字边滚边读的，偶尔会漏一条：连着两次没有才算；走接口的一次就算
const SCROLLED = new Set(['xiaohongshu', 'tiktok']);

// 这一次读到的能说明多早以后的都在：官方接口读全了的（full）不限；条数少的看最近 30 天；
// 条数多的可能没翻到底，从第二早的那条算起（最早的那条可能是置顶的老视频）
function since(videos, full, at) {
  if (full) return -Infinity;
  if (videos.length < SHORT) return at - WINDOW;
  const ats = videos.filter(v => !v.pinned).map(v => v.at).sort((a, b) => a - b);
  return Math.max(at - WINDOW, ats[1] ?? ats[0] ?? at);
}

// snap：这个平台这一次的读数；prev：上次存的状态（没有就是 null）。没读全（没登录、出错、一条都没读到、少了一大截）回 null，状态不动
export function watchVideos(platform, snap, at, prev = null) {
  if (snap?.login === false || snap?.videosError || !Array.isArray(snap?.videos)) return null;
  const videos = snap.videos.filter(v => v && typeof v.id === 'string' && Number.isFinite(v.at)), full = snap.full === true;
  if (!videos.length && !full) return null;
  const seen = new Set(videos.map(v => v.id)), from = since(videos, full, at), before = Object.entries(prev?.ids || {});
  const missing = NO_ID.has(platform) ? [] : before.filter(([id, x]) => !seen.has(id) && x.at >= from);
  if (!full && missing.length > Math.max(3, before.length * 0.3)) return null;

  const ids = {}, flags = {};
  const flag = (id, kind, why, title, quiet = false) => {
    const old = prev?.flags?.[id];
    flags[id] = old && old.kind === kind && old.why === why ? { ...old, title } : { kind, why, title, at, ...(quiet ? { quiet } : {}) };
  };
  for (const v of videos) {
    const title = v.title || v.alt || '';
    if (!v.scheduled && (full || v.at >= at - WINDOW - DAY)) ids[v.id] = { at: v.at, title };
    // 第一次读时就已经这样的老视频只记下、不报，免得刚装上就报一串
    const quiet = !prev && v.at < at - WINDOW;
    if (v.rejected) flag(v.id, 'rejected', v.why || '', title, quiet);
    else if (v.blocked) flag(v.id, 'blocked', v.blocked, title, quiet);
  }
  for (const [id, x] of missing) {
    const miss = (x.miss || 0) + 1;
    if (miss < (SCROLLED.has(platform) ? 2 : 1)) ids[id] = { ...x, miss };
    else flag(id, 'gone', '', x.title);
  }
  // 早先报过不见了的：又出现了就去掉，一个月以后也去掉
  for (const [id, x] of Object.entries(prev?.flags || {})) if (x.kind === 'gone' && !seen.has(id) && !flags[id] && x.at > at - WINDOW) flags[id] = x;
  return { ids, flags };
}

// 一条提醒的标题、出了什么事、怎么办
export function videoProblem(name, { kind, why, title }) {
  const which = `「${title || '（无标题）'}」`, look = `打开${name}后台看一眼这条视频；处理好了，或者是你自己改的，点「已解决」就不再提醒。`;
  if (kind === 'rejected') return { title: `${name}有视频没过审`, what: why ? `${which}没通过审核，平台给的原因：${why}。` : `${which}没通过审核。`, fix: look };
  if (kind === 'blocked') return { title: `${name}有视频在部分地区不能看`, what: `${which}播放受限：${why}。常见原因是版权认领。`, fix: look };
  return { title: `${name}有视频不见了`, what: `${which}上次读到还是公开的，这次不在公开的作品里了：可能被下架、没过审，也可能是你自己删了或改成了私享。`, fix: look };
}
