#!/usr/bin/env node
// 兼容层：在 CatBox 以外的 Agent App 里打开「直播」页。直播台在自媒体服务里，起服务和打开方法照用自媒体的 compat/open-ui.mjs。
// 用法：node compat/open-ui.mjs <自媒体对话目录> [--port 4319] [--json]
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ensurePage, howToOpen } from '../../media/compat/open-ui.mjs';

export const openLive = (dir, opts = {}) => ensurePage(dir, { ...opts, tab: 'live' });

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = n => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const json = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
  const port = flag('--port');
  const dir = args[0];
  if (!dir) { console.error('用法：node compat/open-ui.mjs <自媒体对话目录> [--port 4319] [--json]'); process.exit(1); }
  try {
    const r = await openLive(dir, port ? { port: Number(port) } : {});
    if (json) console.log(JSON.stringify(r));
    else console.log(`「直播」页：${r.url}（${r.started ? '刚在后台起好' : '已在跑，直接用'}）\n${howToOpen(r.url, '直播')}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
