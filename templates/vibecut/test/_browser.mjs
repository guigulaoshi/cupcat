// 剪辑界面测试共用：从 CATBOX_TOOLS、仓库旁边的 tools/ 或本机 node_modules 加载 Playwright，
// 优先起无头 chrome-headless-shell（不弹窗、不抢焦点）；找不到、起不来见 missing()。
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN } from '../engine/tools/portable.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PW_HOMES = ['playwright', 'browser-mcp'];
const toolsDir = [
  process.env.CATBOX_TOOLS,
  path.resolve(here, '..', '..', '..', 'tools'),
  path.resolve(here, '..', '..', '..', '..', '..', 'tools'),
].filter(Boolean).find(d => PW_HOMES.some(h => existsSync(path.join(d, h, 'node_modules', 'playwright')))) || '';

function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (IS_WIN) return path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(homedir(), '.cache', 'ms-playwright');
}

function headlessShell() {
  const cache = cacheDir();
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter(x => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const [arch, exe] of [
      ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
      ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
      ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
      ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
    ]) {
      const f = path.join(cache, d, arch, exe);
      if (existsSync(f)) return f;
    }
  }
  return undefined;
}

function loadPlaywright() {
  for (const h of PW_HOMES) {
    const p = toolsDir && path.join(toolsDir, h, 'node_modules', 'playwright');
    if (p && existsSync(p)) return require(p);
  }
  try { return require('playwright'); } catch { return null; }
}

export async function openBrowser() {
  const pw = loadPlaywright();
  if (!pw) return missing('没装 Playwright（装：npm i playwright && npx playwright install chromium-headless-shell）');
  const exe = headlessShell();
  return pw.chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) }).catch(e => missing(`无头浏览器起不来：${e.message}`));
}
// 平时缺浏览器就跳过界面测试；推送档（CATBOX_NEED_BROWSER）里算没过，不能整批没测还说全过
function missing(why) { if (process.env.CATBOX_NEED_BROWSER === '1') throw new Error(why); return null; }
