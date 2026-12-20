// 独立的项目/工作区根目录查找（零 CatBox / cupcat 强依赖）：
// 优先读环境变量 VIBECUT_WORKSPACE / CUPCAT_MAIN_ROOT；
// 其次看当前工作目录是否像视频工作区（含 project/、videos/ 或 .local/）；
// 若在 CatBox 总仓库里，回 chats/ 下用自媒体模板（media）的那段对话的目录，没有就回仓库根；不在 Git 里回当前工作目录。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..', '..');
let found = '';

const isWorkspaceDir = dir => Boolean(
  dir && (existsSync(path.join(dir, 'videos')) || existsSync(path.join(dir, 'project')) || existsSync(path.join(dir, '.local')))
);

// chats/ 下第一段用自媒体模板的对话（看各自 .catbox/chat.json 的 template）
export function mediaChat(chats) {
  let names = [];
  try { names = readdirSync(chats, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort(); } catch { return ''; }
  for (const name of names) {
    try { if (JSON.parse(readFileSync(path.join(chats, name, '.catbox', 'chat.json'), 'utf8')).template === 'media') return path.join(chats, name); } catch { /* 不是对话 */ }
  }
  return '';
}

export function findMainRoot() {
  const envRoot = process.env.VIBECUT_WORKSPACE || process.env.CUPCAT_MAIN_ROOT;
  if (envRoot) return envRoot;
  if (found) return found;
  const cwd = process.cwd();
  if (cwd !== appRoot && !cwd.startsWith(appRoot + path.sep) && isWorkspaceDir(cwd)) {
    return (found = cwd);
  }
  try {
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (path.basename(common) === '.git') {
      const repo = path.dirname(common);
      return (found = mediaChat(path.join(repo, 'chats')) || repo);
    }
  } catch { /* 不在 Git 里 */ }
  return (found = cwd);
}
