// 在 CatBox 总仓库的 chats/ 下找用自媒体模板（template: "media"）的那段对话：先看这一层，再往下找，最多 depth 层；没有给空。
// 没有副作用，谁都能先引（paths.mjs 一引就会按当前目录定主目录，要先定主目录的脚本引这个）。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const isMediaChat = dir => { try { return JSON.parse(readFileSync(path.join(dir, '.catbox', 'chat.json'), 'utf8'))?.template === 'media'; } catch { return false; } };
export function findMediaChat(chatsDir, depth = 3) {
  if (depth < 0 || !existsSync(chatsDir)) return '';
  let kids = [];
  try { kids = readdirSync(chatsDir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => path.join(chatsDir, d.name)).sort(); } catch { return ''; }
  for (const k of kids) if (isMediaChat(k)) return k;
  for (const k of kids) { const f = findMediaChat(k, depth - 1); if (f) return f; }
  return '';
}
