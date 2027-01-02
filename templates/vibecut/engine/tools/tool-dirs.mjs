// 本机工具和模型在哪（清单 engine/tool-dirs.json，Python 那边是 scripts/tool_dirs.py，同一套规则）：
// 在 CatBox 里统一放总目录的 tools/<名>/，工作树里跑也认主目录那份；脱离 CatBox 时放工作区的旧目录（清单里的 legacy）。
// 平台起的进程带着 CATBOX_TOOLS_DIR（这一套的 tools/ 绝对路径），先认它：模板可能是软链进来的，按真实路径往上找不到 CatBox。
// 找一个文件或目录：tools/ 下有就用；没有再看旧目录；两边都没有，在 CatBox 里回 tools/ 下那个（装和下载都落到这里），不在回旧目录。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findMainRoot, mediaChat } from '../core/root.mjs';
import { IS_WIN } from './portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const TOOL_DIRS = JSON.parse(readFileSync(path.join(here, '..', 'tool-dirs.json'), 'utf8')).tools;

// CatBox 总目录：往上最外层带 platform/tools.json 的（工作树 .worktrees/<名>/ 里也有一份，要的是外面的主目录）；不在 CatBox 里回 ''
export function catboxRoot(from = here) {
  let hit = '';
  for (let d = path.resolve(from); ; d = path.dirname(d)) {
    if (existsSync(path.join(d, 'platform', 'tools.json'))) hit = d;
    if (path.dirname(d) === d) return hit;
  }
}

// tools/ 在哪：明说了 root 的照它，没说的先认 CATBOX_TOOLS_DIR；不在 CatBox 里回 ''
export function toolsDir(root) {
  const told = process.env.CATBOX_TOOLS_DIR || '';
  if (root === undefined && path.isAbsolute(told)) return path.resolve(told);
  const at = root ?? catboxRoot();
  return at ? path.join(at, 'tools') : '';
}

// 旧布局里的位置（相对工作区）：先认 legacyParts 里写的那一部分，再认整个工具的 legacy，都没写按 .local/audio-tools/<名>
export function legacyPath(rel) {
  const [name, ...rest] = rel.split('/').filter(Boolean);
  const t = TOOL_DIRS[name] || {};
  for (const [part, to] of Object.entries(t.legacyParts || {})) {
    const p = part.split('/');
    if (p.every((x, i) => rest[i] === x)) return path.join(to, ...rest.slice(p.length));
  }
  return path.join(t.legacy || path.join('.local', 'audio-tools', name), ...rest);
}

// 清单里虚拟环境的命令都写 venv/bin/<名>；Windows 上在 venv/Scripts/<名>.exe
export const venvRel = (rel, win = IS_WIN) => (win ? rel.replace(/(^|\/)venv\/bin\/([^/.]+)$/, '$1venv/Scripts/$2.exe') : rel);

// rel 是「工具名/工具里的路径」（正斜杠）；root 是 CatBox 总目录（'' 表示不在 CatBox），workspaces 是旧布局要看的工作区：默认是当前的工作区，加上 CatBox 里自媒体那段对话（在总目录外面跑命令也找得到）
export function toolPath(rel, { root, workspaces } = {}) {
  rel = venvRel(rel);
  const tools = toolsDir(root), chats = tools && path.join(path.dirname(tools), 'chats');
  const fresh = tools ? path.join(tools, ...rel.split('/').filter(Boolean)) : '';
  if (fresh && existsSync(fresh)) return fresh;
  const olds = [...new Set(workspaces || [findMainRoot(), chats && mediaChat(chats)])].filter(Boolean).map(w => path.join(w, legacyPath(rel)));
  return olds.find(p => existsSync(p)) || fresh || olds[0];
}

// 往 CatBox 的 tools/<名>/ 装东西前调：目录建好、没有 tool.json 就照清单写一份（平台按它列工具）；file 不在 tools/ 下什么都不做
export function markTool(file, { root, name, use } = {}) {
  const tools = toolsDir(root);
  if (!tools) return;
  const rel = path.relative(tools, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  const id = rel.split(path.sep)[0], dir = path.join(tools, id), info = TOOL_DIRS[id] || {};
  mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'tool.json');
  if (!existsSync(json)) writeFileSync(json, JSON.stringify({ name: info.name || name || id, kind: info.kind || 'model', use: info.use || use || '剪辑' }, null, 2) + '\n');
}
