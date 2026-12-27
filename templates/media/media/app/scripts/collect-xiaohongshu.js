// xiaohongshu 后台首页读粉丝、近期数据：定义 grab，跑的时候后面接 return await poll(grab)（原样搬自原来的 mac/Accounts.swift 的 COLLECT，2026-12-05 重搬：12-04 搬错成了读作品的脚本，粉丝和近期数据一直没读到）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 小红书创作服务平台首页：“粉丝 12345”，下面“笔记数据总览”近 7 日（环比）
let grab = () => { const L = lines(), o = at(L, /^笔记数据总览$/);
  // 头像旁边这一块是数在上、字段名在下，往下取会取到下一项的数
  const above = k => { const i = L.indexOf(k); return i > 0 && isVal(L[i - 1]) ? L[i - 1] : null; };
  return { fans: num(metric(L, '粉丝')?.value ?? above('粉丝数') ?? metric(L, '粉丝数')?.value), period: L.find(x => /^统计周期/.test(x)) || '近7日',
    // 头像旁边这一块是数在上、字段名在下（“8 / 关注数 / 1.2万 / 粉丝数 / 3.4万 / 获赞与收藏”）：往上一行取
    top: [['获赞与收藏', '获赞与收藏'], ['关注数', '关注']].map(([k, label]) => { const i = L.indexOf(k); return i > 0 && isVal(L[i - 1]) ? { label, value: L[i - 1], note: '' } : null; }).filter(Boolean), stats: o < 0 ? [] : pick(L, ['曝光数', '观看数', '封面点击率', '视频完播率', '点赞数', '评论数', '收藏数', '分享数', '净涨粉', '新增关注', '取消关注', '主页访客'], o, o + 60) }; };
const grab0 = grab; grab = () => { const r = grab0(); r.ready = r.stats.length >= 8 && r.stats.some(m => num(m.value) > 0); return r; };
