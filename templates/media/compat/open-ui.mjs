#!/usr/bin/env node
// 兼容层：在 CatBox 以外的 Agent App（Claude 桌面、豆包、Codex、WorkBuddy…）里打开自媒体页面（默认 /accounts，可传 --tab live|accounts|settings）。
// 用法：node compat/open-ui.mjs <对话目录> [--tab accounts] [--port 4319] [--json]
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { svcPort } from '../media/lib/portable.mjs';

const tplDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGE = '数据';
const DEFAULT_PORT = Number(process.env.CUPCAT_PORT) || svcPort(4319);
const up = async url => { try { return (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };

export async function ensurePage(dir, { port = DEFAULT_PORT, tab = 'accounts' } = {}) {
  const slug = ['live', 'lives', 'accounts', 'settings'].includes(tab) ? tab : 'accounts';
  const url = `http://127.0.0.1:${port}/${slug}`;
  if (await up(url)) return { url, port, started: false };
  const script = path.join(tplDir, 'media', 'scripts', 'start.mjs');
  if (!existsSync(script)) throw new Error(`找不到自媒体服务启动脚本（${script}）`);
  const child = spawn(process.execPath, [script, 'server'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, CUPCAT_MAIN_ROOT: real(dir), CUPCAT_PORT: String(port) } });
  child.unref();
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    if (await up(url)) return { url, port, started: true };
  }
  throw new Error(`自媒体服务没起来：到 <对话目录> 里手动跑 node ${script} 看报错`);
}

export function howToOpen(url, page = PAGE) {
  return [
    `现在把「${page}」页打开给用户：`,
    `- Claude 桌面 App：调 preview_start，传 url: "${url}"，开在侧边栏；回话末尾提醒用户「右边没看到的话，按 ⇧⌘B 打开浏览器栏」。`,
    `- 豆包：调 present_files 交付这个网址（${url}），对话里会出现一张网页卡片；它不会自己弹到右栏，回话里提醒用户「点对话里的卡片，就在右栏打开」，别说已经打开了。`,
    `- 别的 App（Codex、Antigravity、WorkBuddy、OpenClaw 等）：用自己的预览或浏览器工具打开；都没有就 open ${url}`,
    '之后数据一改页面自己刷新，不用重开。',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = n => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const json = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
  const port = Number(flag('--port') || DEFAULT_PORT);
  const tab = flag('--tab') || 'accounts';
  const dir = args[0];
  if (!dir) { console.error('用法：node compat/open-ui.mjs <对话目录> [--tab accounts|live|settings] [--port 4319] [--json]'); process.exit(1); }
  try {
    const r = await ensurePage(dir, { port, tab });
    if (json) console.log(JSON.stringify(r));
    else console.log(`「${PAGE}」页：${r.url}（${r.started ? '刚在后台起好' : '已在跑，直接用'}）\n${howToOpen(r.url)}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
