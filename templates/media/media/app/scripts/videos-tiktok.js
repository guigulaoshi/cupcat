// tiktok 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（2026-12-05 写的）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// TikTok 的接口要签名（X-Bogus），所以去 Studio 的作品页（tiktokstudio/content）按页面上的字读：一条一行，依次是 时长、标题、发布时间（“Dec 4, 5:00 PM”，今年的不写年）、谁能看、观看、点赞、评论。
// 号从这一行里指向 /video/<号> 的链接取，封面是这一行的小图。往下滚加载更早的，滚到 days 以前或者不再多出来为止。只有自己能看的不算
const knum = v => { const m = String(v || '').replace(/,/g, '').match(/^([\d.]+)\s*([KMB万亿])?/i); return m ? Math.round(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9, '万': 1e4, '亿': 1e8 }[(m[2] || '').toLowerCase()] || 1)) : null; };
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const when = s => { let m = s.match(/^([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?,? (\d{1,2}):(\d{2})\s*([AP]M)$/), y = new Date().getFullYear(), d = null, year = '';
  if (m && m[1] in MON) { year = m[3]; d = new Date(year ? +year : y, MON[m[1]], +m[2], (+m[4] % 12) + (m[6] === 'PM' ? 12 : 0), +m[5]); }
  else if ((m = s.match(/^(?:(\d{4})[年-])?(\d{1,2})[月-](\d{1,2})日?\s+(\d{1,2}):(\d{2})$/))) { year = m[1]; d = new Date(year ? +year : y, +m[2] - 1, +m[3], +m[4], +m[5]); }
  if (!d) return null;
  // 没写年：落在两个月以后的是去年的
  if (!year && d - Date.now() > 60 * 864e5) d.setFullYear(d.getFullYear() - 1);
  return +d; };
const secs = s => { const p = String(s).split(':').map(Number); return p.every(Number.isFinite) ? p.reduce((a, b) => a * 60 + b, 0) : 0; };
const rowsNow = () => [...document.querySelectorAll('[data-tt="components_RowLayout_FlexRow"]')].filter(r => r.querySelector('a[href*="/video/"]'));
const readRow = r => { const id = (r.querySelector('a[href*="/video/"]').getAttribute('href').match(/\/video\/(\d+)/) || [])[1];
  const P = (r.innerText || '').split('\n').map(x => x.trim()).filter(Boolean), di = P.findIndex(x => when(x) != null);
  if (!id || di < 1) return null;
  const at = when(P[di]), who = P[di + 1] || '', nums = P.slice(di + 2).filter(x => /^[\d,.]+[KMB万]?$/i.test(x)).map(knum);
  return { id: `tiktok:${id}`, dur: secs(P[0]), title: clean(P.slice(/^\d+:\d{2}$/.test(P[0]) ? 1 : 0, di).join(' ')), alt: '', cover: r.querySelector('img')?.src || '', at, scheduled: at > Date.now(), only: /^(Only me|仅自己可见|私密)$/i.test(who), play: nums[0], like: nums[1], comment: nums[2] }; };
const grabVideos = async () => { const seen = new Map(); let stuck = 0;
  for (let k = 0; k < pagesMax * 3; k++) {
    const rows = rowsNow(); for (const r of rows) { const v = readRow(r); if (v && !seen.has(v.id)) seen.set(v.id, v); }
    if (!rows.length || [...seen.values()].some(v => !v.scheduled && v.at < WINDOW)) break;
    rows[rows.length - 1].scrollIntoView({ block: 'end', behavior: 'smooth' }); await rest(1800, 4000);
    const more = [...document.querySelectorAll('button')].find(b => /^(Load more|加载更多|查看更多)$/.test((b.innerText || '').trim())); if (more) { more.click(); await rest(1800, 4000); }
    // 作品列表边滚边换（页面上只留几行），所以看“滚过以后有没有新作品”，连着两次没有才停（2026-12-05：原来看行数变没变，只读到第一屏 9 条，后台写着 27 条）
    const before = seen.size; for (const r of rowsNow()) { const v = readRow(r); if (v && !seen.has(v.id)) seen.set(v.id, v); }
    if (seen.size === before && !more) { if (stuck++) break; } else stuck = 0;
  }
  return [...seen.values()].filter(v => !v.only).map(({ only, ...v }) => v); };
