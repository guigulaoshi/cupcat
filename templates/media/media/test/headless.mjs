import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// 只用纯命令行版 chrome-headless-shell：后台静默运行，不激活图形程序、不抢前台焦点；找不到就跳过界面测试（不退回 Chrome）
function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(homedir(), '.cache', 'ms-playwright');
}
function findHeadlessShell() {
  const cache = cacheDir();
  try {
    const dirs = readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()));
    for (const d of dirs) {
      for (const [arch, exe] of [['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'], ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'], ['chrome-headless-shell-linux64', 'chrome-headless-shell'], ['chrome-headless-shell-win64', 'chrome-headless-shell.exe']]) {
        const bin = path.join(cache, d, arch, exe);
        if (existsSync(bin)) return bin;
      }
    }
  } catch { /* 没有缓存目录 */ }
  return '';
}

export const CHROME = process.env.CUPCAT_CHROME || findHeadlessShell();
if (!CHROME && process.env.CATBOX_NEED_BROWSER === '1') {
  throw new Error('CATBOX_NEED_BROWSER=1 但未找到 chrome-headless-shell（推送档不允许静默跳过浏览器测试）');
}
