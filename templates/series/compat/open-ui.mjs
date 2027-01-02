#!/usr/bin/env node
// 兼容层：在 CatBox 以外的 Agent App 里打开「合集」页。页面在自媒体服务里，起服务和打开方法照用自媒体的 compat/open-ui.mjs。
// 用法：node compat/open-ui.mjs <自媒体对话目录> <合集目录> [--port 4319] [--json]
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensurePage, howToOpen } from '../../media/compat/open-ui.mjs';

const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };

export async function openSeries(mediaDir, seriesDir, opts = {}) {
  const r = await ensurePage(mediaDir, { ...opts, tab: 'accounts' });
  const url = `http://127.0.0.1:${r.port}/series?dir=${encodeURIComponent(real(seriesDir))}`;
  return { ...r, url };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = n => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const json = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
  const port = flag('--port');
  const [mediaDir, seriesDir] = args;
  if (!mediaDir || !seriesDir) { console.error('用法：node compat/open-ui.mjs <自媒体对话目录> <合集目录> [--port 4319] [--json]'); process.exit(1); }
  try {
    const r = await openSeries(mediaDir, seriesDir, port ? { port: Number(port) } : {});
    if (json) console.log(JSON.stringify(r));
    else console.log(`「合集」页：${r.url}（${r.started ? '刚在后台起好' : '已在跑，直接用'}）\n${howToOpen(r.url, '合集')}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
