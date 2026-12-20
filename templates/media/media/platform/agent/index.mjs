// Agent 模块的总入口：别的程序（自媒体各处、以后的旅游、孩子学习、邮件）只从这里拿。
// 这个目录不引外面的代码；设置存在哪（store）、一次性的活在哪个目录跑（workDir）、运行目录（runtimeDir）都由用的一方给。
// 对话页（chat.html、chat.js、chat.css）在同一个目录，由宿主（host.mjs）的接口供数据。
export { createAgents, findModels, runAgentCommand, jsonFrom, splitCommand, shellOf, tuneFlags, withTune, claudeDefaultModel, BUILTIN_AGENTS, AUTO_FLAGS, IMAGE_AGENTS, IMAGE_COMMANDS, IMAGE_MODELS } from './agents.mjs';
export { createAgentHost, cliVersion, versionNote, TESTED } from './host.mjs';
export { createSession, DRIVERS } from './session.mjs';
export { createUsage } from './usage.mjs';
export { phaseOf, SLOW_MS } from './phase.mjs';
export { createContexts, contextNote } from './context.mjs';
export { parseLog, readTail, toolLabel, logDirName } from './transcript.mjs';
export { claudeWork, codexWork, itemsWork, after, handoffText, handoffPrompt, backPrompt, handoffCommand, latestCodex, transcript, LEVELS } from './handoff.mjs';
export { explainError, whenText } from './plain.mjs';
export { agentEnv } from './proc.mjs';
export { readJson, writeJson } from './jsonfile.mjs';
