// 读数脚本共用的几个函数（lines、at、poll……），拼在每个平台的读数脚本前面（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 像人一样停一下：每次长短不一（翻页、滚动、点下一页之间都用它，不用固定的间隔）
const rest = (lo, hi) => sleep(lo + Math.random() * (hi - lo));
// 走接口的读法只问一回：poll / pollVideos 重试时只重读页面，不再一遍遍打平台接口
const once = fn => { let p = null; return () => (p ||= fn()); };
// 像人一样往下滚：找页面上真在滚的那一块，一次滚大半屏、分几下滚完，不一下跳到底
const humanScroll = async () => {
  const box = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a, b) => b.clientHeight - a.clientHeight)[0];
  const view = box ? box.clientHeight : innerHeight, total = view * (0.6 + Math.random() * 0.3), steps = 3 + Math.floor(Math.random() * 3);
  for (let i = 0; i < steps; i++) { const dy = total / steps; if (box) box.scrollBy({ top: dy }); else window.scrollBy({ top: dy }); await rest(80, 220); }
};
const deepText = () => { let t = document.body?.innerText || ''; for (const e of document.querySelectorAll('*')) if (e.shadowRoot) t += '\n' + (e.shadowRoot.textContent || ''); return t; };
const lines = () => deepText().split('\n').map(x => x.trim()).filter(Boolean);
const num = v => { if (v == null) return null; const m = String(v).replace(/,/g, '').match(/^[+-]?\d+(\.\d+)?/); if (!m) return null; let n = parseFloat(m[0]); if (/万/.test(v)) n *= 1e4; if (/亿/.test(v)) n *= 1e8; return Math.round(n); };
const isVal = x => /^[+-]?[\d,.]+(万|亿)?%?$/.test(x);
// 从第 from 行起找字段名 label（字符串就整行相等，正则就匹配），往后 3 行里第一个是数的那行是值，紧跟着的“较前…/环比…/累计”那行当备注
const metric = (L, label, from = 0, to = L.length) => {
  for (let i = from; i < Math.min(to, L.length); i++) {
    if (typeof label === 'string' ? L[i] !== label : !label.test(L[i])) continue;
    for (let j = i + 1; j <= i + 3 && j < L.length; j++) if (isVal(L[j])) { const next = L[j + 1] || ''; return { label: typeof label === 'string' ? label : L[i], value: L[j], note: /^(较前|环比|较昨日)/.test(next) ? next : isVal(next) && !isVal(L[j + 2] || '') ? `累计 ${next}` : '' }; }
  }
  return null;
};
const pick = (L, labels, from = 0, to) => labels.map(l => metric(L, l, from, to)).filter(Boolean);
const at = (L, re) => L.findIndex(x => re.test(x));
// 分视频：一条一条交 { title, at（毫秒）, play, like, comment, share, collect }；读到至少一条就算，最多等 15 秒
// 读多久以前的：平时 31 天，一次性全部时 days 很大（days、pagesMax 由应用传进来；pagesMax 是翻页 / 滚动的上限，平时 4 次就够一个月，全部时 60 次）
const WINDOW = Date.now() - (typeof days === 'number' ? days : 31) * 864e5;   // 读粉丝那一步不传 days
const pollVideos = async grab => { let list = []; for (let t = 0; t < 30; t++) { try { list = await grab(); } catch { list = []; } if (list.length) return list.filter(v => v.at >= WINDOW).slice(0, 2000); await sleep(500); } return list; };
const clean = t => String(t || '').replace(/https?:\/\/\S+/g, '').replace(/[​-‏﻿]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[\ud800-\udbff]$/, '');
const deepLines = () => { let t = document.body?.innerText || ''; const walk = r => { for (const e of r.querySelectorAll('*')) if (e.shadowRoot) { const b = e.shadowRoot.querySelector('body'); t += '\n' + (b?.innerText || ''); walk(e.shadowRoot); } }; walk(document); return t.split('\n').map(x => x.trim()).filter(Boolean); };
// 等数出来：页面常常先出一排 0、近期数据晚一步到，所以粉丝数大于 0、近期数据（有的话）也出来了才算读完；最多等 15 秒，到了就交现有的。
// 等满了粉丝数还明明白白是 0 的，就是真的 0（新开的号）；根本没找到粉丝数的才算没读到
const poll = async grab => {
  let r = {}, best = null;
  for (let t = 0; t < 30; t++) {
    // 落在登录页先别下结论：有的平台（小红书）应用刚开时会先跳登录页、过一会儿自己续上登录跳回来，等满 10 秒还在登录页才算没登录
    if (/passport|login|signin|sso/i.test(location.host + location.pathname)) { if (t >= 20) return { login: false, url: location.href }; await sleep(500); continue; }
    try { r = await grab(); } catch (e) { r = { error: String(e) }; }
    if (r.fans > 0) { best = r; if (r.ready ?? (r.stats?.length || r.period === '主页')) break; }   // ready：这个平台该有的几项都出来了
    await sleep(500);
  }
  if (best) return { ...best, url: location.href };
  if (r.fans === 0) return { ...r, url: location.href };
  return { ...r, fans: null, error: r.error || '没读到粉丝数（可能没登录，或者页面改版了）', url: location.href };
};
