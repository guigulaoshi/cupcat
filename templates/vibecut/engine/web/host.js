// 剪辑页跟外壳打交道的几件事：旧设置改名、全屏避让、返回先关弹窗。深浅色归 tone.js（平台同步来的那份），这里只接应用叫的老名字 cupcatTone。放在 <head> 里紧跟 tone.js 同步跑。
// 改名前存的界面设置（快捷键、布局、栏宽，键名以 beeedit 开头）换成 vibecut 开头的新键名，换过就删旧的
try { for (const k of Object.keys(localStorage)) if (k.startsWith('beeedit')) { const n = `vibecut${k.slice(7)}`; if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k)); localStorage.removeItem(k); } } catch { /* 读不了 localStorage 就算了 */ }
// 自媒体以前记深浅色的键换成共用的
try { const old = localStorage.getItem('cupcat-studio-mode'); if (old) { if (!localStorage.getItem('catbox.tone')) localStorage.setItem('catbox.tone', old); localStorage.removeItem('cupcat-studio-mode'); } } catch { /* 读不了就算了 */ }
window.cupcatTone = t => window.catboxTone(t);
// 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
addEventListener('message', e => { if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`); });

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
