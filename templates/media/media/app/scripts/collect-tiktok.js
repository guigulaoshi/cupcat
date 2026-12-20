// tiktok Studio 首页读粉丝、近 7 天：定义 grab，跑的时候后面接 return await poll(grab)。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 页面上：“Likes / 1.9K / · / Followers / 388 / · / Following / 11”；“Key metrics / Last 7 days”下面每项三行：字段名、数、比前 7 天（“-2.8K”“(-74.5%)”）。中英文界面都认
const knum = v => { const m = String(v || '').replace(/,/g, '').match(/^([\d.]+)\s*([KMB万亿])?/i); return m ? Math.round(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9, '万': 1e4, '亿': 1e8 }[(m[2] || '').toLowerCase()] || 1)) : null; };
let grab = () => { const L = lines(), f = L.findIndex(x => /^(Followers|粉丝)$/.test(x)), o = L.findIndex(x => /^(Key metrics|关键指标)$/.test(x));
  const one = (re, label, from) => { for (let i = from; i < L.length && i < from + 60; i++) if (re.test(L[i]) && /^[\d,.]+[KMB万]?$/i.test(L[i + 1] || '')) return { label, value: L[i + 1], note: /^[+-]/.test(L[i + 2] || '') ? `较前7日 ${L[i + 2]} ${/^\(/.test(L[i + 3] || '') ? L[i + 3] : ''}`.trim() : '' }; return null; };
  const likes = L.findIndex(x => /^(Likes|获赞)$/.test(x));
  const stats = o < 0 ? [] : [one(/^(Video views|视频观看次数)$/, '播放量', o), one(/^(Profile views|主页访问量)$/, '主页访问', o), one(/^(Likes|点赞)$/, '点赞', o), one(/^(Comments|评论)$/, '评论', o), one(/^(Shares|分享)$/, '分享', o)].filter(Boolean);
  return { fans: f < 0 ? null : knum(L[f + 1]), period: '近7日', top: likes >= 0 && likes < f ? [{ label: '获赞', value: L[likes + 1], note: '' }] : [], stats, ready: stats.length >= 4 }; };
