#!/usr/bin/env node
// 看、改一段对话带的上下文（叠几份，比如剪辑技法加旅游视频的做法）：node templates/media/media/bin/context.mjs [add|remove <文件>] [--id <编号>]
// 不给编号就是自己这一段（剪辑页里开的会话环境里有 CUPCAT_EDIT_ID）。改了下次开这段对话时生效。
const args = process.argv.slice(2), at = args.indexOf('--id');
const id = at >= 0 ? args.splice(at, 2)[1] : process.env.CUPCAT_EDIT_ID || '';
const [verb, file] = args;
if (!id) { console.error('不知道是哪一段对话：加 --id <编号>（比如 p:示例视频）'); process.exit(2); }
import { svcPort } from '../lib/portable.mjs';

const base = `http://127.0.0.1:${process.env.CUPCAT_PORT || svcPort(4319)}/api/contexts`;
const call = (url, opts) => fetch(url, opts).catch(() => { console.error('连不上自媒体服务，先把它起起来'); process.exit(1); });
let r;
if (!verb) r = await call(`${base}?id=${encodeURIComponent(id)}`);
else if ((verb === 'add' || verb === 'remove') && file) r = await call(base, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, [verb]: file }) });
else { console.error('用法：context.mjs [add|remove <文件>] [--id <编号>]'); process.exit(2); }
const j = await r.json().catch(() => ({}));
if (!r.ok) { console.error(j.error || `没成（${r.status}）`); process.exit(1); }
console.log(`${id} 带的上下文：`);
for (const f of j.own) console.log(`  ${f}（这一条自己的）`);
for (const f of j.extra) console.log(`  ${f}`);
if (!j.files.length) console.log('  （没有）');
