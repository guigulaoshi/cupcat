// Agent 按编号点：滚到眼前，回它在页面上的坐标（参数 ref）（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
const e = (globalThis.__cupcatRefs || [])[ref];
if (!e || !e.isConnected) return { error: '找不到这个编号，先 read 一次' };
e.scrollIntoView({ block: 'center', inline: 'center' });
await new Promise(r => setTimeout(r, 150));
const r = e.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2;
for (let w = e.ownerDocument.defaultView; w && w !== window.top && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; }
return { x, y, name: (e.getAttribute('aria-label') || e.innerText || (e.type === 'password' ? '' : e.value) || '').trim().slice(0, 60) };
