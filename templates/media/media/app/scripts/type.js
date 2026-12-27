// Agent 按编号填字（参数 ref、text、clear）（原样搬自原来的 mac/Accounts.swift，2026-12-04）。这是一段函数体：可以直接 return、await，参数由 app/accounts.mjs 包成同名变量传进来。
const e = (globalThis.__cupcatRefs || [])[ref];
if (!e || !e.isConnected) return { error: '找不到这个编号，先 read 一次' };
e.scrollIntoView({ block: 'center' }); e.focus();
if (e.tagName === 'SELECT') {
  // 下拉框：按选项的字或值选
  const option = [...e.options].find(o => o.text.trim() === text || o.value === text);
  if (!option) return { error: `下拉框里没有「${text}」，能选的是：${[...e.options].map(o => o.text.trim()).join('、').slice(0, 200)}` };
  e.value = option.value;
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
} else if (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') {
  const proto = e.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, 'value').set;
  set.call(e, (clear ? '' : e.value) + text);
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
} else {
  if (clear) { const s = e.ownerDocument.getSelection(); s.selectAllChildren(e); }
  e.ownerDocument.execCommand('insertText', false, text);
}
return { ok: true, value: e.type === 'password' ? '（密码框）' : (e.value ?? e.innerText ?? '').slice(0, 200) };
