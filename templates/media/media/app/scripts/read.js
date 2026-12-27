// Agent 读页面：可点的东西编上号存进 globalThis.__cupcatRefs（参数 max、textMax）（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
const items = [], refs = [];
const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
const shown = e => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
const label = e => (e.getAttribute('aria-label') || (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? (e.placeholder || (e.type === 'password' ? '' : e.value) || '') : '') || e.innerText || e.title || e.getAttribute('alt') || e.querySelector?.('img[alt]')?.alt || '').trim().replace(/\s+/g, ' ').slice(0, 80);
const walk = root => {
  for (const e of root.querySelectorAll(SEL)) {
    if (refs.length >= max) return;
    if (!shown(e)) continue;
    const id = refs.length; refs.push(e);
    const kind = e.getAttribute('role') || e.tagName.toLowerCase() + (e.type && e.tagName === 'INPUT' ? ':' + e.type : '');
    const extra = [e.disabled || e.getAttribute('aria-disabled') === 'true' ? '不可用' : '', e.checked || e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true' ? '已选' : '', e.tagName === 'A' ? (e.getAttribute('href') || '').slice(0, 80) : ''].filter(Boolean).join(' ');
    items.push(`[${id}] ${kind} ${label(e)}${extra ? ' (' + extra + ')' : ''}`);
  }
  // 没写成按钮、链接，但鼠标放上去是手形的（很多网站的按钮就是个 div）：最外面那一层也算能点
  for (const e of root.querySelectorAll(root.body ? 'body *' : '*')) {   // 影子 DOM 里没有 body
    if (refs.length >= max) return;
    if (refs.includes(e) || e.closest(SEL) || getComputedStyle(e).cursor !== 'pointer' || (e.parentElement && getComputedStyle(e.parentElement).cursor === 'pointer') || !shown(e) || !label(e)) continue;
    const id = refs.length; refs.push(e); items.push(`[${id}] 可点 ${label(e)}`);
  }
  for (const e of root.querySelectorAll('*')) {
    if (e.shadowRoot) walk(e.shadowRoot);
    if (e.tagName === 'IFRAME') { try { if (e.contentDocument) walk(e.contentDocument); } catch {} }
  }
};
walk(document);
globalThis.__cupcatRefs = refs;
const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, textMax);
return { url: location.href, title: document.title, items, text, more: refs.length >= max };
