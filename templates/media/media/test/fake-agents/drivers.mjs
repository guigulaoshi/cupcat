// 测试用：三种驱动都接到假 Agent 上（claude.mjs、codex.mjs、acp.mjs）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeDriver } from '../../platform/agent/drivers/claude.mjs';
import { createCodexDriver } from '../../platform/agent/drivers/codex.mjs';
import { createAcpDriver } from '../../platform/agent/drivers/acp.mjs';
import { agentEnv } from '../../platform/agent/proc.mjs';

export const fakes = path.dirname(fileURLToPath(import.meta.url));
export const env = agentEnv(process.env);
export const DRIVERS = {
  claude: (o, emit) => createClaudeDriver({ bin: path.join(fakes, 'claude.mjs'), env, ...o }, emit),
  codex: (o, emit) => createCodexDriver({ bin: path.join(fakes, 'codex.mjs'), env, ...o }, emit),
  antigravity: (o, emit) => createAcpDriver({ bin: path.join(fakes, 'acp.mjs'), env, ...o }, emit),
};
