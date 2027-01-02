// 独立的项目/工作区根目录查找（零 CatBox / cupcat 强依赖）：
// 优先读环境变量 VIBECUT_WORKSPACE / CUPCAT_MAIN_ROOT；
// 在 CatBox 总仓库里跑（不管站在哪个目录），用自媒体模板（media）的那段对话的目录；
// 站在总仓库外面、当前目录像视频工作区（含 project/、videos/ 或 .local/）的用当前目录；都不是的回仓库根，不在 Git 里回当前目录。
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

// cwd 往上找：它自己在哪段用自媒体模板的对话里（repo 以内）
function chatAround(cwd, repo) {
  for (let d = cwd; d.startsWith(repo + path.sep); d = path.dirname(d)) {
    try { if (JSON.parse(readFileSync(path.join(d, '.catbox', 'chat.json'), 'utf8')).template === 'media') return d; } catch { /* 不是对话 */ }
  }
  return '';
}
// 在 cwd 里跑、程序在仓库 repo 里（不在 Git 里是 ''）时用哪个工作区。
// 站在总仓库里的一律用自媒体那段对话：单条视频的目录里也有 project/，不能当成工作区（那下面没有装过工具）
export function pickRoot(cwd, repo) {
  const inside = d => !!d && (cwd === d || cwd.startsWith(d + path.sep)), chat = repo ? mediaChat(path.join(repo, 'chats')) : '';
  if (chat && inside(repo)) return chatAround(cwd, repo) || chat;
  if (!inside(appRoot) && isWorkspaceDir(cwd)) return cwd;
  return chat || repo || cwd;
}

// 用户自己的剪辑数据（选了哪种实现 functions.json、自己做的实现 plugins/、它们要的模型 models.json）放哪：
// 工作区是一段对话的放它的 .catbox/edit/（跟着快照走），别的放 .local/vibecut/；升级模板都不动它。VIBECUT_USER_DIR 可以换（测试用）
export function userDir() {
  if (process.env.VIBECUT_USER_DIR) return path.resolve(process.env.VIBECUT_USER_DIR);
  const root = findMainRoot();
  return existsSync(path.join(root, '.catbox')) ? path.join(root, '.catbox', 'edit') : path.join(root, '.local', 'vibecut');
}

export function findMainRoot() {
  const envRoot = process.env.VIBECUT_WORKSPACE || process.env.CUPCAT_MAIN_ROOT;
  if (envRoot) return envRoot;
  if (found) return found;
  let repo = '';
  try {
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (path.basename(common) === '.git') repo = path.normalize(path.dirname(common));
  } catch { /* 不在 Git 里 */ }
  return (found = pickRoot(process.cwd(), repo));
}
