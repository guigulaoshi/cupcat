// 各部分登记表的规矩和新老地址的换算。每个部分在自己的 part.mjs 里导出 registry：
// api 是这个部分接的接口（写老地址，结尾带 / 的是一串地址的前缀）；新地址是 /api/<部分>/ 接上老地址去掉 /api/ 的那段，老地址本来就在 /api/<部分>/ 下的不变；
// pages 是这个部分的页面和文件地址（不在 /api/ 下，没有新老之分）；settings 是设置（库里 app_state 的 settings）里归它的键；
// state 是 app_state 里归它的别的 namespace；tables 是自媒体数据库里归它的表；timers 是它自己跑的定时任务。
export const matches = (entry, p) => (entry !== '/' && entry.endsWith('/') ? p.startsWith(entry) : p === entry);
export const newAddress = (part, old) => (!old.startsWith('/api/') || old.startsWith(`/api/${part}/`) ? old : `/api/${part}/${old.slice(5)}`);
// 新地址换回老地址（各模块里认的还是老地址）；不是哪个部分登记过的新地址就回 null
export function oldAddress(registries, p) {
  for (const r of registries) {
    const head = `/api/${r.name}/`;
    if (!p.startsWith(head)) continue;
    const old = `/api/${p.slice(head.length)}`;
    if (r.api.some(e => !e.startsWith(head) && matches(e, old))) return old;
  }
  return null;
}
// 这个地址归哪个部分（老地址、新地址都认）
export function ownerOf(registries, p) {
  const old = oldAddress(registries, p) || p;
  return registries.find(r => [...r.api, ...r.pages].some(e => matches(e, old)))?.name || null;
}
