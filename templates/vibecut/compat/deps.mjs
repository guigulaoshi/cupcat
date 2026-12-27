#!/usr/bin/env node
// 查剪辑要的依赖（Node、ffmpeg/ffprobe），缺了说清楚怎么装：不用密码的 Agent 自己装，要密码的交给用户。
// 用法：node compat/deps.mjs [--json]      全齐退出码 0，缺东西退出码 1
// 别的脚本 import { withToolPath, checkDeps, missingHint }：
//   withToolPath() 把常见安装目录补进 PATH（有的 Agent App 给命令的 PATH 里没有 /opt/homebrew/bin；Windows 上 winget 刚装的要新开终端才进 PATH）
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findChrome } from '../engine/tools/chrome.mjs';
import { IS_WIN as WIN, pathKey, which as findOnPath } from '../engine/tools/portable.mjs';

export const NODE_MIN = [22, 13];
const toolDirs = env => (WIN
  ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), env.ProgramFiles && path.join(env.ProgramFiles, 'ffmpeg', 'bin')].filter(Boolean)
  : ['/opt/homebrew/bin', '/usr/local/bin']);

export function withToolPath(env = process.env) {
  const key = pathKey(env), have = (env[key] || '').split(path.delimiter).filter(Boolean);
  const add = toolDirs(env).filter(d => existsSync(d) && !have.includes(d));
  if (add.length) env[key] = [...have, ...add].join(path.delimiter);
  return env[key];
}

// Windows 的 winget 等是「应用执行别名」（重解析点），existsSync 看不见，要 lstat
const there = f => { try { lstatSync(f); return true; } catch { return false; } };
const which = (name, env) => findOnPath(name, env);

export function checkDeps({ env = process.env, version = process.versions.node } = {}) {
  withToolPath(env);
  const [maj, min] = version.split('.').map(Number);
  const brew = WIN ? '' : which('brew', env), winget = WIN ? which('winget', env) || (env.LOCALAPPDATA && there(path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe')) ? 'winget' : '') : '';
  const items = [
    { id: 'node', ok: maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]), have: version, need: `${NODE_MIN.join('.')}+` },
    { id: 'ffmpeg', ok: Boolean(which('ffmpeg', env) && which('ffprobe', env)), have: which('ffmpeg', env) },
    // 导出带字幕、标题的画面要在后台 Chrome（或 Edge）里画
    { id: 'chrome', ok: Boolean(findChrome(env)), have: findChrome(env) },
  ];
  return { ok: items.every(x => x.ok), brew, winget, items };
}

// 缺的东西怎么装，写给 Agent 看
export function missingHint({ brew, winget, items, platform = process.platform }) {
  const isWin = platform === 'win32';
  const lack = items.filter(x => !x.ok).map(x => x.id);
  if (!lack.length) return '';
  const chromeOnly = lack.length === 1 && lack[0] === 'chrome';
  if (chromeOnly) return `缺 Chrome：导出带字幕、标题的画面要用它（Edge 也行）。${isWin ? '让用户从 https://www.google.com/chrome/ 装（或确认 Edge 没被卸掉）' : brew ? '你直接跑：brew install --cask google-chrome' : '让用户从 https://www.google.com/chrome/ 下载安装'}，或设 VIBECUT_CHROME 指向它。剪辑和不带文字的导出不受影响。`;
  const pkgs = lack.filter(id => id !== 'chrome').map(id => (id === 'node' ? 'node' : 'ffmpeg')).join(' ');
  const lines = [`缺：${lack.map(id => (id === 'node' ? `Node.js ${NODE_MIN.join('.')}+` : id === 'chrome' ? 'Chrome（导出文字画面用，Edge 也行）' : 'ffmpeg（含 ffprobe）')).join('、')}。`];
  if (isWin) lines.push(winget
    ? `这台 Windows 有 winget，不用管理员，你直接跑：${lack.filter(id => id !== 'chrome').map(id => (id === 'node' ? 'winget install OpenJS.NodeJS.LTS' : 'winget install Gyan.FFmpeg')).join('；')}（加 --accept-source-agreements --accept-package-agreements 免得卡在确认上）。装完新开的终端才有新 PATH；重跑刚才的命令，这里会自己找 WinGet\\Links。`
    : `这台 Windows 没有 winget：请用户从 https://www.gyan.dev/ffmpeg/builds/ 下载 ffmpeg，解压到 C:\\Program Files\\ffmpeg（里面有 bin\\ffmpeg.exe），再重跑刚才的命令。`);
  else if (brew) lines.push(`这台 Mac 有 Homebrew，不用密码，你直接跑：brew install ${pkgs}（几分钟），装完重跑刚才的命令。`);
  else lines.push(
    '这台 Mac 没有 Homebrew。装 Homebrew 要输开机密码，你别替用户输：请用户打开「终端」粘贴下面这行、按提示输密码：',
    '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"',
    `装好后你再跑：brew install ${pkgs}。`,
  );
  if (lack.includes('chrome')) lines.push(`Chrome 另装：${isWin ? '让用户从 https://www.google.com/chrome/ 装（或确认 Edge 没被卸掉）' : brew ? '你直接跑：brew install --cask google-chrome' : '让用户从 https://www.google.com/chrome/ 下载安装'}。`);
  lines.push('没装好之前剪辑页能打开，但放素材、导出会失败；别绕开这一步，也别说已经剪好了。');
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const r = checkDeps();
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ...r, hint: missingHint(r) }));
  else console.log(r.ok ? `依赖齐了：Node ${process.versions.node}，ffmpeg ${r.items[1].have}，Chrome ${r.items[2].have}` : missingHint(r));
  process.exit(r.ok ? 0 : 1);
}
