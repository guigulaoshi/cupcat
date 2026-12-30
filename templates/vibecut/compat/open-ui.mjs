#!/usr/bin/env node
// 兼容层：在 CatBox 以外的 Agent App（Claude 桌面、豆包、Codex、OpenClaw…）里打开剪辑页。
// 各家 App 的特殊做法只写在 compat/ 里；剪辑核心代码（server.mjs、engine/）不为任何一家 App 改。
//
// 用法：node compat/open-ui.mjs <视频项目目录> [--port 4370] [--json]
// 一次性命令：本项目的剪辑服务没在跑就在后台起好（脱离本命令，命令立刻返回），
// 打印剪辑页网址，以及各家 App 怎么把它打开给用户。端口被别的服务占了就往后找空的。
import { spawn } from 'node:child_process';
import { openSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDeps, missingHint } from './deps.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 'free' = 没人听；对象 = 有服务（剪辑服务会带 ok/mode/dir）
async function probe(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return await r.json().catch(() => ({}));
  } catch (e) {
    return e?.cause?.code === 'ECONNREFUSED' ? 'free' : {};
  }
}

// WorkBuddy：它给命令套了沙箱，读文件要那一步命令还在跑时才放行；脱离命令的后台服务过后读什么都失败（页面白屏、全是 404）。
// 所以在 WorkBuddy 里不自己起，打印命令让它用自己的「后台任务」跑，确保项目文件在后续请求期间可读
export const inWorkBuddy = (env = process.env) => env.CODEBUDDY_BROKERED_FS_HOOK_ENABLED === '1' || Boolean(env.CODEBUDDY_SANDBOX_BROKER_SESSION_ID);
// 服务活着不算数，页面要真能拿到（上面那种读不到文件的，健康检查照样回 200）
const pageOk = async url => { try { return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; } };

async function start(dir, port) {
  const log = path.join(os.tmpdir(), `vibecut-editor-${port}.log`);
  const out = openSync(log, 'a');
  const child = spawn(process.execPath, [path.join(appDir, 'server.mjs'), '--dir', dir, '--port', String(port)], { detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  child.unref();
  for (let i = 0; i < 75; i++) {
    await sleep(200);
    const h = await probe(port);
    if (h !== 'free' && h.ok) return { pid: child.pid, log };
  }
  child.kill(); // 一直没起好的不留在后台
  throw new Error(`剪辑服务没起来，看日志：${log}`);
}

export async function ensureEditor(dir, { port = 4370, tries = 10 } = {}) {
  const want = real(dir);
  // 先整段找一遍本项目已经在跑的，没有才在第一个空端口起
  let free = 0;
  for (let p = port; p < port + tries; p++) {
    const h = await probe(p);
    const url = `http://127.0.0.1:${p}`;
    if (h === 'free') free ||= p;
    else if (h?.ok && h.mode === 'standalone' && h.dir && real(h.dir) === want && await pageOk(url)) return { url, port: p, started: false };
  }
  if (free) {
    const url = `http://127.0.0.1:${free}`;
    if (inWorkBuddy()) return { url, port: free, started: false, foreground: `node "${path.join(appDir, 'server.mjs')}" --dir "${want}" --port ${free}` };
    return { url, port: free, started: true, ...(await start(want, free)) };
  }
  throw new Error(`${port}–${port + tries - 1} 的端口都被别的服务占了，用 --port 换一段`);
}

export function howToOpen(url) {
  return [
    '现在把它打开给用户：',
    `- Claude 桌面 App：调 preview_start，传 url: "${url}"，开在侧边栏；回话末尾提醒用户「右边没看到的话，按 ⇧⌘B 打开浏览器栏」。`,
    `  preview_start 报不认 url（桌面 App 版本旧）：在工作目录写 .claude/launch.json，加一条 name 为「剪辑页」、runtimeExecutable 为 node、runtimeArgs 为 <本技能目录>/server.mjs --dir <剪辑目录> --port <端口>、port 为网址里的端口，再 preview_start 这个 name；先停掉刚才起的那个服务，免得端口冲突。`,
    `- 豆包：调 present_files 交付这个网址（${url}），对话里会出现一张「剪辑页」卡片；它不会自己弹到右栏，回话里提醒用户「点对话里的剪辑页卡片，就在右栏打开」，别说已经打开了。`,
    `- WorkBuddy：用右边自带的浏览器栏打开 ${url}。`,
    `- Codex 桌面 App：回话末尾写一行可点的网址 [剪辑页](${url})，它会变成「Web preview」卡片；提醒用户点卡片在右边打开，别说已经打开了（右栏常是空白新标签）。`,
    `- Antigravity：交给 Browser Previewer 子代理打开 ${url}（开在右边），别用 open 弹系统浏览器。`,
    `- 别的 App（OpenClaw 等）：用自己的预览或浏览器工具打开；都没有就 open ${url}`,
    '之后每改一步剪辑页自己换上新版本，不用重开。',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = n => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const json = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
  const port = Number(flag('--port') || 4370);
  const dir = args[0];
  if (!dir || dir.startsWith('-')) { console.error('用法：node compat/open-ui.mjs <视频项目目录> [--port 4370] [--json]'); process.exit(1); }
  // 先查依赖：缺了把怎么装印在最前面（剪辑页照样起，不然用户连页面都看不到）
  const lack = missingHint(checkDeps());
  if (lack && !json) console.log(`先装依赖——\n${lack}\n`);
  try {
    const r = await ensureEditor(dir, { port });
    if (json) console.log(JSON.stringify({ ...r, ...(lack ? { deps: lack } : {}) }));
    else if (r.foreground) console.log(`你在 WorkBuddy 里：它的沙箱会让脱离命令的后台服务读不到文件（剪辑页白屏），所以这次没替你起。\n用你的「后台任务」跑下面这条命令（别加 & 或 nohup），等它打印「已启动」再接着做：\n${r.foreground}\n剪辑页：${r.url}\n${howToOpen(r.url)}`);
    else console.log(`剪辑页：${r.url}（${r.started ? `刚在后台起好，日志 ${r.log}` : '本项目的剪辑服务已在跑'}）\n${howToOpen(r.url)}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
