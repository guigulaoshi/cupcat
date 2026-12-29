// bilibili 后台首页读粉丝、近期数据：定义 grab，跑的时候后面接 return await poll(grab)。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 优先走创作中心同源接口 /x/web/index/stat（不依赖页面排版）；拿不到再退回页面文字和公开粉丝接口。接口都只问一回，poll 重试只重读页面。
const fmtDelta = v => (Number.isFinite(v) ? (v > 0 ? `+${v}` : String(v)) : null);
const statItem = (label, inc, total) => (Number.isFinite(inc) || Number.isFinite(total) ? { label, value: String(Number.isFinite(inc) ? inc : 0), note: Number.isFinite(total) ? `累计 ${total}` : '' } : null);
// 接口给的粉丝数：没给、不是数的是 null，0 就是 0
const count = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const stat = once(() => fetch('/x/web/index/stat', { credentials: 'include' }).then(r => r.json()).catch(() => null));
const follower = once(async () => { try { const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' })).json(); const mid = nav?.data?.mid; if (!mid) return null; const rel = await (await fetch(`https://api.bilibili.com/x/relation/stat?vmid=${mid}`)).json(); return rel?.code === 0 ? count(rel.data?.follower) : null; } catch { return null; } });
let grab = async () => {
  const L = lines(), period = L.find(x => /^统计截至/.test(x)) || '昨日';
  const income = pick(L, [/^\d+月\d+日收益$/, '近一年总收益']);
  try {
    const j = await stat();
    const d = j?.code === 0 ? j.data : null;
    const total = count(d?.total_fans);
    // 接口说 0、页面上却有数的，信页面
    if (total > 0 || (total === 0 && !(num(metric(L, '粉丝总数')?.value) > 0))) {
      const incFans = fmtDelta(Number(d.incr_fans));
      const top = [...(incFans != null ? [{ label: '今日粉丝数变化', value: incFans, note: '' }] : []), ...income];
      const stats = [
        statItem('播放量', Number(d.incr_click), Number(d.total_click)),
        statItem('评论', Number(d.incr_reply), Number(d.total_reply)),
        statItem('弹幕', Number(d.incr_dm), Number(d.total_dm)),
        statItem('点赞', Number(d.inc_like), Number(d.total_like)),
        statItem('分享', Number(d.inc_share), Number(d.total_share)),
        statItem('收藏', Number(d.inc_fav), Number(d.total_fav)),
        statItem('投币', Number(d.inc_coin), Number(d.total_coin)),
      ].filter(Boolean);
      return { fans: total, period, top, stats, ready: true };
    }
  } catch { /* 接口失败退回页面和公开接口 */ }
  const o = at(L, /^视频数据/);
  let fans = num(metric(L, '粉丝总数')?.value);
  const top = pick(L, ['今日粉丝数变化', /^\d+月\d+日收益$/, '近一年总收益']);
  const stats = o < 0 ? [] : pick(L, ['播放量', '评论', '弹幕', '点赞', '分享', '收藏', '投币'], o, o + 40);
  if (!(fans > 0)) {
    const f = await follower();
    if (f != null) fans = f;
  }
  return { fans, period, top, stats, ready: fans > 0 && (stats.length >= 5 || !L.length) };
};
