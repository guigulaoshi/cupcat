// douyin 后台首页读粉丝、近期数据：定义 grab，跑的时候后面接 return await poll(grab)（原样搬自原来的 mac/Accounts.swift 的 COLLECT，2026-12-05 重搬：12-04 搬错成了读作品的脚本，粉丝和近期数据一直没读到）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 抖音创作者中心首页：头像旁边“关注 / 粉丝 / 获赞”，下面“数据中心”近 7 日的几项（较前 7 日）
let grab = () => { const L = lines(), o = at(L, /^账号总览$/);
  return { fans: num(metric(L, /^粉丝/)?.value), period: L.find(x => /^统计周期/.test(x)) || '近7日',
    top: pick(L, ['获赞', '关注']), stats: o < 0 ? [] : pick(L, ['播放量', '主页访问量', '作品点赞', '作品分享', '作品评论', '净增粉丝'], o, o + 60) }; };
const grab0 = grab; grab = () => { const r = grab0(); r.ready = r.stats.length >= 5 && r.stats.every(m => /较前/.test(m.note)); return r; };
