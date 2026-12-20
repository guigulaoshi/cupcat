// 一条视频（一段对话）的规矩和长期上下文写在它自己的 AGENTS.md（规范 / 现状 / 资料三段）：
// 平常放对话目录根上（CLAUDE.md、GEMINI.md 软链到它，命令行顺着工作目录自己读）；目录自己是 Git 仓库的，根上那份归仓库，个人这份放 .catbox/AGENTS.md。
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const agentsFile = dir => (existsSync(path.join(dir, '.git')) ? path.join(dir, '.catbox', 'AGENTS.md') : path.join(dir, 'AGENTS.md'));
// 读的时候两处都认（.catbox/ 里的优先）
export const agentsCandidates = dir => [path.join(dir, '.catbox', 'AGENTS.md'), path.join(dir, 'AGENTS.md')];
export async function readAgents(dir) {
  for (const f of agentsCandidates(dir)) { const t = await readFile(f, 'utf8').catch(() => null); if (t != null) return t; }
  return '';
}
export async function writeAgents(dir, text) {
  const file = agentsFile(dir);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  if (file === path.join(dir, 'AGENTS.md')) for (const n of ['CLAUDE.md', 'GEMINI.md']) if (!(await lstat(path.join(dir, n)).catch(() => null))) await symlink('AGENTS.md', path.join(dir, n)).catch(() => {});
  return file;
}
