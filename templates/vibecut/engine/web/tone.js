// 哈基杯剪辑的白色 / 深色：跟其他页面用同一个选择（web/topbar.js）。应用在页面一开始设好 window.__catboxTone，换了颜色调 window.catboxTone；
// 手机端和浏览器默认跟随宿主主题或系统 prefers-color-scheme，放在 <head> 里同步跑，不先闪一下另一种颜色。
// 改名前存的界面设置（快捷键、布局、栏宽，键名以 beeedit 开头）换成 vibecut 开头的新键名，换过就删旧的
try { for (const k of Object.keys(localStorage)) if (k.startsWith('beeedit')) { const n = `vibecut${k.slice(7)}`; if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k)); localStorage.removeItem(k); } } catch { /* 读不了 localStorage 就算了 */ }
(() => {
  const KEY = 'cupcat-studio-mode';
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const paint = tone => {
    if (tone === 'dark') document.documentElement.dataset.mode = 'dark';
    else if (tone === 'light') document.documentElement.dataset.mode = 'light';
    else delete document.documentElement.dataset.mode;
  };
  const host = () => {
    if (window.__catboxTone === 'dark' || window.__catboxTone === 'light') return window.__catboxTone;
    if (window.__cupcatTone === 'dark' || window.__cupcatTone === 'light') return window.__cupcatTone;
    if (window.parent && window.parent !== window) {
      try {
        const cs = window.parent.getComputedStyle(window.parent.document.documentElement).colorScheme || '';
        if (cs === 'dark' || cs === 'light') return cs;
      } catch { /* 跨域退回系统深浅色 */ }
    }
    return '';
  };
  const inShell = () => window.parent !== window && /^\/svc\/\d+\//.test(location.pathname);
  const saved = () => {
    if (inShell()) return '';
    try {
      const v = localStorage.getItem(KEY) || localStorage.getItem('cupcat-studio-mode') || '';
      return v === 'dark' || v === 'light' ? v : '';
    } catch { return ''; }
  };
  const pick = () => host() || saved() || (mq?.matches ? 'dark' : 'light');
  window.catboxTone = window.cupcatTone = paint;
  addEventListener('message', e => { if (e.data?.catbox === 'tone') paint(e.data.tone || pick()); });
  // 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
  addEventListener('message', e => { if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`); });
  addEventListener('storage', e => { if (!inShell() && (e.key === KEY || e.key === 'cupcat-studio-mode') && e.newValue) paint(e.newValue); });
  mq?.addEventListener?.('change', () => paint(pick()));
  try { new BroadcastChannel('catbox-theme').onmessage = () => setTimeout(() => paint(pick()), 80); } catch { /* 忽略 */ }
  paint(pick());
})();

// 外壳的返回（安卓返回键、边缘返回手势）先关这页最上面的弹窗：开着 dialog 或 popover 时报给外壳 { catbox: 'overlay', open }，
// 外壳发 { catbox: 'back' } 来就关掉最上面那个；不在外壳里（单独打开）不报。
// 不用 dialog、拿别的元素画的弹层写 data-overlay，用 hidden 开关，收到 catboxback 事件自己关
(() => {
  // 一页里载了两份这段代码的只接一份：两份各关一层，一次返回会关掉两层
  if (window.top === window || window.catboxBackWired) return;
  window.catboxBackWired = true;
  const topOne = () => [...document.querySelectorAll('dialog[open], :popover-open, [data-overlay]:not([hidden])')].pop();
  let was = false;
  const report = () => { const now = !!topOne(); if (now !== was) { was = now; window.top.postMessage({ catbox: 'overlay', open: now }, '*'); } };
  new MutationObserver(report).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'popover', 'hidden'] });
  document.addEventListener('toggle', report, true);
  addEventListener('message', e => {
    if (e.source !== window.top || e.data?.catbox !== 'back') return;
    const t = topOne();
    if (t?.matches('[data-overlay]')) t.dispatchEvent(new Event('catboxback')); else if (t?.matches('dialog[open]')) t.close(); else t?.hidePopover?.();
    was = false; report();
  });
})();
