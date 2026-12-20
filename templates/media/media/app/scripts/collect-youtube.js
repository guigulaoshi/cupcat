// youtube 工作室首页（频道信息中心）读订阅人数、近 28 天：定义 grab，跑的时候后面接 return await poll(grab)（2026-12-05 写的，用户：“YouTube 和 TikTok 应该也有发布管理”）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 页面上：“Current subscribers / 48”；“Summary / Last 28 days”下面一行一项、字段名和数中间是制表符（“Views	4.4K”“Watch time (hours)	20.5”）。界面是英文还是中文看谷歌账号的语言，两种都认
const knum = v => { const m = String(v || '').replace(/,/g, '').match(/^([\d.]+)\s*([KMB万亿])?/i); return m ? Math.round(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9, '万': 1e4, '亿': 1e8 }[(m[2] || '').toLowerCase()] || 1)) : null; };
let grab = () => { const L = lines(), i = L.findIndex(x => /^(Current subscribers|当前订阅人数|目前的订阅人数)$/.test(x));
  const tab = (re, label) => { const x = L.find(l => re.test(l)); const v = x && x.split('\t').map(s => s.trim()).filter(Boolean)[1]; return v ? { label, value: v, note: '' } : null; };
  const gained = i < 0 ? '' : (L.slice(i + 2, i + 4).find(x => /^[+-][\d,.]+/.test(x)) || '');
  const stats = [tab(/^(Views|观看次数)\t/, '观看次数'), tab(/^(Watch time \(hours\)|观看时长（小时）)\t/, '观看时长（小时）')].filter(Boolean);
  return { fans: i < 0 ? null : knum(L[i + 1]), period: '近28天', top: gained ? [{ label: '近28天订阅', value: gained.split(/\s/)[0], note: '' }] : [], stats, ready: stats.length >= 2 }; };
