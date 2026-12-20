// weixin 后台首页读粉丝、近期数据：定义 grab，跑的时候后面接 return await poll(grab)（原样搬自原来的 mac/Accounts.swift 的 COLLECT，2026-12-05 重搬：12-04 搬错成了读作品的脚本，粉丝和近期数据一直没读到）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 视频号助手首页：“视频257 / 关注者148400”，下面“昨日数据”
let grab = () => { const L = lines(), f = L.find(x => /^关注者\s*\d/.test(x)), w = L.find(x => /^视频\s*\d/.test(x)), o = at(L, /^昨日数据$/);
  return { fans: f ? num(f.replace(/^关注者\s*/, '')) : null, period: '昨日', top: w ? [{ label: '视频', value: w.replace(/^视频\s*/, ''), note: '' }] : [],
    stats: o < 0 ? [] : pick(L, ['净增关注', '新增播放', '新增点赞', '新增', '新增评论', '新增分享'], o, o + 20) }; };
const grab0 = grab; grab = () => { const r = grab0(); r.ready = r.stats.length >= 3; return r; };
