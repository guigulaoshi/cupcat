// 界面语言：中文 / English（设置 → 通用 → 语言）。
// 页面本身照旧用中文写；选了 English 时，这里把页面上的界面文字（字、按钮提示、输入框提示）按 lang-en.js 的对照表换成英文，
// 后来画出来的也跟着换（MutationObserver）。对照表里没有的原样留着，观众评论、视频标题这类内容不会碰巧跟界面字一模一样，不会被翻。
// 选择存在 localStorage 的 catbox.lang，几页共用；读取优先级：?lang=zh|en > postMessage > localStorage（catbox.lang） > 浏览器语言 > 兜底 en。换语言当场换、不重新加载页面，换完还停在设置的语言那一页：
// 换成英文时每处换过的字记下原来的中文，换回中文就照记下的放回去；别的页收到 storage 事件也当场换，直播台在播也不打断。
// 改名前存的界面设置（键名以 hive 开头）换成 cupcat 开头的新键名，换过就删旧的
try { for (const k of Object.keys(localStorage)) if (/^hive[-._]/.test(k)) { const n = `cupcat${k.slice(4)}`; if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k)); localStorage.removeItem(k); } } catch { /* 读不了 localStorage 就算了 */ }
(() => {
  const KEY = 'catbox.lang';
  const norm = v => (v === 'en' || v === 'zh' ? v : '');
  const paramLang = (() => { try { return norm(new URLSearchParams(location.search).get('lang')); } catch { return ''; } })();
  // 套在别的页里（直播台套在直播页里）：网址没写语言就跟外面那一页
  const parentLang = (() => { try { return norm(window.parent !== window && window.parent.cupcatLang?.()); } catch { return ''; } })();
  const savedLang = (() => { try { return norm(localStorage.getItem(KEY)); } catch { return ''; } })();
  const browserLang = typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
  let lang = paramLang || parentLang || savedLang || browserLang;
  window.cupcatLang = () => lang;
  window.cupcatSetLang = next => {
    if (next === lang) return;
    try { localStorage.setItem(KEY, next); } catch { /* 记不住就只换这一次 */ }
    use(next);
  };
  // 别的页换了语言：这一页也跟着换
  addEventListener('storage', e => { if (e.key === KEY && (e.newValue === 'en' || e.newValue === 'zh')) use(e.newValue); });
  // CatBox 外壳换语言发 { catbox: 'lang', lang }：当场换，不记进 localStorage（跟着外壳走）
  addEventListener('message', e => { const l = e.data?.catbox === 'lang' && e.data.lang; if (l === 'en' || l === 'zh') use(l); });
  // 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
  addEventListener('message', e => { if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`); });

  const dict = window.CUPCAT_EN || {}, patterns = window.CUPCAT_EN_PATTERNS || [];
  const HAN = /[㐀-鿿]/;
  // 一段字：去掉前后空白查表，查不到再试带数字、名字的句式
  // 句式里抓到的部分（比如“粉丝 1.2万”里的“1.2万”）也再查一遍表，最多套三层
  function tr(text, depth = 0) {
    if (!text || !HAN.test(text) || depth > 3) return null;
    const core = text.trim();
    let out = dict[core];
    if (out == null) for (const [re, to] of patterns) {
      const m = core.match(re);
      if (!m) continue;
      const sub = part => part == null ? '' : tr(part, depth + 1) ?? part;
      out = to.replace(/\$(?:<(\w+)>|(\d{1,2})|\$)/g, (tok, name, num) => tok === '$$' ? '$' : sub(name ? m.groups?.[name] : m[+num]));
      break;
    }
    return out == null ? null : text.replace(core, () => out);   // 换成函数：译文里带 $& 之类（评论、礼物名）不被当成替换符
  }
  // 分几行、一行里用全角空格隔成几截的提示：一截截换。第一行是标题这类用户内容的，元素上写 data-first-raw，那一行不动
  const trLines = (v, raw) => { if (!/[\n　]/.test(v)) return null; let hit = false; const out = v.split('\n').map((l, i) => (raw && !i ? l : l.split('　').map(x => { const t = tr(x); if (t != null) hit = true; return t ?? x; }).join('　'))).join('\n'); return hit ? out : null; };
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-hold'];
  // 换过的字记下原来的中文：字节点 → [中文, 英文]；元素 → { 属性: [中文, 英文] }
  const textWas = new WeakMap(), attrWas = new WeakMap();
  const setText = n => { const t = tr(n.data); if (t != null && t !== n.data) { textWas.set(n, [n.data, t]); n.data = t; } };
  // 输入框里正在写的、可编辑区域里的不动
  const skip = node => { const p = node.nodeType === 1 ? node : node.parentElement; return !p || !!p.closest('textarea, [contenteditable=""], [contenteditable="true"], script, style, [data-notr], [translate="no"]'); };
  // 提示（title、placeholder 这些）就算在输入框、可编辑区域上也换
  function fixAttrs(elm) {
    if (elm.closest('[data-notr], [translate="no"]:not(textarea, input)')) return;
    for (const a of ATTRS) { const v = elm.getAttribute(a); const t = v && ((elm.dataset.firstRaw == null ? tr(v) : null) ?? trLines(v, elm.dataset.firstRaw != null)); if (t != null && t !== v) { const was = attrWas.get(elm) || {}; was[a] = [v, t]; attrWas.set(elm, was); elm.setAttribute(a, t); } }
  }
  function walk(root) {
    if (root.nodeType === 3) { if (!skip(root)) setText(root); return; }
    if (root.nodeType !== 1) return;
    fixAttrs(root);
    if (skip(root)) return;
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = it.nextNode(); n; n = it.nextNode()) {
      if (n.nodeType === 1) fixAttrs(n);
      else if (!skip(n)) setText(n);
    }
  }
  // 要先拿到英文再排版的字（按宽度折行的）用它
  window.cupcatT = text => (lang === 'en' && tr(text)) || text;
  let watcher = null, titleWas = null;
  function start() {
    document.documentElement.lang = 'en';
    const title = tr(document.title); if (title) { titleWas = [document.title, title]; document.title = title; }
    walk(document.body);
    watcher = new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') walk(m.target);
        else if (m.type === 'attributes') fixAttrs(m.target);
        else for (const n of m.addedNodes) walk(n);
      }
    });
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  // 换回中文：停掉跟着换，把记下的中文放回去（页面后来自己改过的字不动）
  function stop() {
    watcher?.disconnect(); watcher = null;
    document.documentElement.lang = 'zh-CN';
    if (titleWas && document.title === titleWas[1]) document.title = titleWas[0];
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = it.currentNode; n; n = it.nextNode()) {
      if (n.nodeType === 3) { const w = textWas.get(n); if (w && n.data === w[1]) n.data = w[0]; continue; }
      const was = attrWas.get(n); if (!was) continue;
      for (const [a, [zh, en]] of Object.entries(was)) if (n.getAttribute(a) === en) n.setAttribute(a, zh);
      attrWas.delete(n);
    }
  }
  function use(next) {
    // 套在里面的页（同一个服务的）一起换
    for (const f of document.querySelectorAll('iframe')) { try { f.contentWindow?.postMessage({ catbox: 'lang', lang: next }, location.origin); } catch { /* 别处的页不管 */ } }
    if (next === lang) return;
    lang = next;
    if (next === 'en') { if (!watcher) start(); } else if (watcher) stop();
    dispatchEvent(new CustomEvent('cupcatlang', { detail: next }));
  }
  const boot = () => { if (lang === 'en') start(); };
  if (document.body) boot(); else addEventListener('DOMContentLoaded', boot);
})();

// 外壳的返回（安卓返回键、边缘返回手势）先关这页最上面的弹窗：开着 dialog 或 popover 时报给外壳 { catbox: 'overlay', open }，
// 外壳发 { catbox: 'back' } 来就关掉最上面那个；不在外壳里（单独打开）不报。
// 不用 dialog、拿别的元素画的弹层写 data-overlay，用 hidden 开关，收到 catboxback 事件自己关
(() => {
  // 一页里载了两份这段代码的只接一份：两份各关一层，一次返回会关掉两层
  if (window.top === window || window.catboxBackWired) return;
  window.catboxBackWired = true;
  const SEL = 'dialog[open], :popover-open, [data-overlay]:not([hidden])';
  const stack = [];
  const syncStack = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].isConnected || !stack[i].matches(SEL)) stack.splice(i, 1);
    for (const el of document.querySelectorAll(SEL)) if (!stack.includes(el)) stack.push(el);
    return stack.at(-1) || null;
  };
  let was = false;
  const report = () => { const now = !!syncStack(); if (now !== was) { was = now; window.top.postMessage({ catbox: 'overlay', open: now }, '*'); } };
  new MutationObserver(report).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'popover', 'hidden'] });
  document.addEventListener('toggle', report, true);
  addEventListener('message', e => {
    if (e.source !== window.top || e.data?.catbox !== 'back') return;
    const t = syncStack();
    if (t?.matches('[data-overlay]')) t.dispatchEvent(new Event('catboxback')); else if (t?.matches('dialog[open]')) t.close(); else t?.hidePopover?.();
    was = false; report();
  });
})();
