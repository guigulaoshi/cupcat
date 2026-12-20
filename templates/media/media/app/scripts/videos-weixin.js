// weixin 读最近的作品（参数 days、pagesMax）：定义 grabVideos，跑的时候后面接 return await pollVideos(grabVideos)（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
// 视频管理一页二十条左右：读完这一页，还没到 90 天以前就点「下一页」接着读，最多 6 页（点的是页面自己的翻页链接，只是翻页）
// 封面：每条视频卡里一张 class="thumb" 的图（finder.video.qq.com），往上找到它所在卡片里的发布时间，按时间对上
const pageCovers = () => { const m = new Map(), walk = r => { for (const img of r.querySelectorAll('img.thumb')) { let n = img; for (let k = 0; k < 8 && n; k++, n = n.parentElement) { const d = /\d{4}年\d{2}月\d{2}日 \d{2}:\d{2}/.exec(n.innerText || ''); if (d) { if (!m.has(d[0])) m.set(d[0], img.src); break; } } } for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document); return m; };
const readPage = () => { const L = deepLines(), out = [], covers = pageCovers();
  for (let i = 1; i < L.length; i++) {
    // 视频管理页上的时间是这台电脑的本地时间（页面按浏览器的时区显示），按本地时间算发布时刻。
    // 编号还用以前当北京时间算出的那个数（weixin:<数>），不然已经存着的视频换了编号，和别的平台对不上
    // 定时发表的：标题一行，下一行“将于2026年12月04日 17:00发表”，没有数
    const sch = /^将于(\d{4})年(\d{2})月(\d{2})日 (\d{2}):(\d{2})发表$/.exec(L[i]);
    if (sch) { const key = Date.parse(`${sch[1]}-${sch[2]}-${sch[3]}T${sch[4]}:${sch[5]}:00+08:00`), at = new Date(+sch[1], sch[2] - 1, +sch[3], +sch[4], +sch[5]).getTime(), prev = L[i - 1]; if (at > Date.now()) out.push({ id: `weixin:${key}`, dur: 0, title: /^(删除|发表视频|免费不限次数|.*自动字幕.*)$/.test(prev) ? '' : clean(prev), cover: covers.get(`${sch[1]}年${sch[2]}月${sch[3]}日 ${sch[4]}:${sch[5]}`) || '', at, scheduled: true }); continue; }
    const d = /^(\d{4})年(\d{2})月(\d{2})日 (\d{2}):(\d{2})$/.exec(L[i]); if (!d) continue;
    let j = i + 1; if (L[j] === '已声明原创') j++;
    if (!L.slice(j, j + 5).every(isVal)) continue;   // “将于……发表”的没有数
    const n = L.slice(j, j + 5).map(num), prev = L[i - 1];
    const key = Date.parse(`${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:00+08:00`), at = new Date(+d[1], d[2] - 1, +d[3], +d[4], +d[5]).getTime();
    out.push({ id: `weixin:${key}`, dur: 0, title: /^(删除|发表视频|免费不限次数|.*自动字幕.*)$/.test(prev) ? '' : clean(prev), cover: covers.get(L[i]) || '', at, play: n[0], like: n[1], comment: n[2], share: n[3], collect: n[4] });
  }
  return out; };
const findNext = () => { let hit = null; const walk = r => { for (const e of r.querySelectorAll('a')) if (!hit && /下一页/.test(e.innerText || e.textContent)) hit = e; for (const e of r.querySelectorAll('*')) { if (!hit && e.shadowRoot) walk(e.shadowRoot); if (!hit && e.tagName === 'IFRAME') { try { if (e.contentDocument) walk(e.contentDocument); } catch {} } } }; walk(document); return hit; };   // 翻页是一个 <a>「下一页」，在影子 DOM 里；要在应用自己的脚本环境里找（网页环境被微前端改写了）
let pages = null;
const grabVideos = async () => {
  if (pages) return pages;
  const got = new Map();
  for (let k = 0; k < pagesMax; k++) {
    const list = readPage(); if (!list.length && k === 0) return [];
    for (const v of list) got.set(v.id, v);
    if (list.some((v, i) => v.at < WINDOW && !(k === 0 && i === 0))) break;   // 第一页最前面常是置顶的老视频，不算
    const next = findNext(); if (!next) break;
    next.click(); await rest(2500, 5500);
  }
  pages = [...got.values()]; return pages; };
