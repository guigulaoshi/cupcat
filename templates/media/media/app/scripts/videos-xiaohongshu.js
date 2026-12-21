// xiaohongshu 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 笔记管理一次只加载十来条，往下滚才加载更多。滚多了页面会把上面的卸掉（只留眼前那一段），
// 所以每滚一次就读一次、边滚边攒（按编号去重），滚到出现 90 天以前的笔记（第一条常是置顶的老笔记，不算）或者滚不动了就停，最多 30 次
// 封面：每张笔记卡里有一张 xhscdn 的图，按卡里的发布时间对上
const noteCovers = () => { const m = new Map(); for (const c of document.querySelectorAll('.note-card')) { const t = c.querySelector('.note-card__time')?.textContent.trim(), img = [...c.querySelectorAll('img')].find(i => /xhscdn\.com/.test(i.src) && !/fe-platform/.test(i.src)); if (t && img) m.set(t, img.src.replace(/^http:/, 'https:')); } return m; };
// 标题和发布时间之间、标题上面可能夹着状态字（审核没通过的有「未通过」「查看修改建议」，还有「置顶」「审核中」这些）：往上跳过它们和时长才是标题
const NOT_TITLE = /^(查看修改建议|未通过|审核中|审核未通过|已驳回|置顶|仅自己可见|私密|\d{2}:\d{2})$/;
// 审核没通过：这条上面几行里有「未通过」（碰到上一条的数就停），标 rejected，数据页那一栏打惊叹号
const rejectedAbove = (L, i) => { for (let j = i - 1; j >= Math.max(0, i - 6); j--) { if (isVal(L[j])) return false; if (/^(未通过|审核未通过|已驳回)$/.test(L[j])) return true; } return false; };
const titleAbove = (L, i) => { for (let j = i - 1; j >= Math.max(0, i - 4); j--) if (!NOT_TITLE.test(L[j])) return clean(L[j]); return ''; };
// 时长在标题上面，中间可能隔着状态字；往上找，碰到上一条的数就停
const durAbove = (L, i) => { for (let j = i - 1; j >= Math.max(0, i - 6); j--) { if (isVal(L[j])) return ''; if (/^\d{2}:\d{2}$/.test(L[j])) return L[j]; } return ''; };
const readNotes = () => { const L = lines(), out = [], covers = noteCovers();
  for (let i = 1; i < L.length; i++) {
    // 定时发布的：标题、“定时发布”、“2026-12-05 09:00 （GMT+8:00 北京时间）”，没有数
    const sch = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*（GMT/.exec(L[i]);
    if (sch && L[i - 1] === '定时发布') { const at = Date.parse(sch[1].replace(' ', 'T') + ':00+08:00'); const d = L[i - 3] || ''; if (at > Date.now()) out.push({ id: `xiaohongshu:${at}`, dur: /^\d{2}:\d{2}$/.test(d) ? +d.slice(0, 2) * 60 + +d.slice(3) : 0, title: clean(L[i - 2]), cover: covers.get(L[i]) || '', at, scheduled: true }); continue; }
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(L[i]) || !L.slice(i + 1, i + 6).every(isVal)) continue;
    const n = L.slice(i + 1, i + 6).map(num);
    const at = Date.parse(L[i].replace(' ', 'T') + ':00+08:00'), dur = durAbove(L, i);
    out.push({ id: `xiaohongshu:${at}`, dur: dur ? +dur.slice(0, 2) * 60 + +dur.slice(3) : 0, title: titleAbove(L, i), cover: covers.get(L[i]) || '', at, ...(rejectedAbove(L, i) ? { rejected: true } : {}), play: n[0], comment: n[1], like: n[2], collect: n[3], share: n[4] });
  }
  return out; };
let notes = null;
const grabVideos = async () => {
  if (notes) return notes;
  if (!readNotes().length) return [];   // 页面还没出笔记：交空，pollVideos 过一会儿再看，不滚
  const got = new Map(); let before = -1, stall = 0;
  for (let k = 0; k < pagesMax * 3; k++) {
    const list = readNotes(); for (const v of list) got.set(v.id, v);
    const dates = [...got.values()].map(v => v.at).sort((a, b) => b - a);
    if ((dates.length > 3 && dates.at(-1) < WINDOW && dates.slice(0, -1).some(a => a < WINDOW))) break;
    stall = got.size === before ? stall + 1 : 0; if (stall >= 2) break;   // 连着两次没有新的：滚到底了
    before = got.size;
    await humanScroll(); await rest(1800, 4000);
  }
  notes = [...got.values()]; return notes; };
