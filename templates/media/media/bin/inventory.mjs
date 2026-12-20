// 给 CatBox「平台」的「工具」「存储」两页补上自媒体自己的：剪辑和直播用的模型、命令行工具、程序，缓存，视频项目、直播录像，自媒体的数据。
// 读自媒体服务数好存下的清单（.local/media/tools-cache.json，manage/tools.mjs 每 6 小时数一遍），不自己再数。
// 用法：node templates/media/media/bin/inventory.mjs（在仓库根目录跑，模板 template.json 的 inventory 调它），打出 { tools: [组], storage: [组] }
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const file = path.join(process.cwd(), '.local', 'media', 'tools-cache.json');
const got = await readFile(file, 'utf8').then(JSON.parse).catch(() => ({ groups: [] }));
const tools = [], storage = [];
const item = (i, more = {}) => ({ name: i.name, use: i.use || '', path: i.path, size: i.size || 0, ...(i.keep ? { keep: i.keep } : {}), ...more });
for (const g of got.groups || []) {
  const items = (g.items || []).filter(i => i?.name && i.path);
  if (!items.length) continue;
  if (g.side === '剪辑工具') tools.push({ name: `剪辑用的${g.name}`, items: items.map(i => item(i)) });
  else if (g.side === '其他工具') tools.push({ name: `直播和其他用的${g.name}`, items: items.map(i => item(i)) });
  else if (g.side === '缓存') storage.push({ name: `缓存（${g.name}）`, items: items.map(i => item(i, { cache: true })) });
  else if (g.side === '视频数据') storage.push({ name: g.name, items: items.map(i => item(i)) });
  else storage.push({ name: `自媒体的${g.name}`, items: items.map(i => item(i)) });
}
process.stdout.write(`${JSON.stringify({ tools, storage })}\n`);
