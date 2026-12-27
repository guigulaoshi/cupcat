// 自媒体的对话服务：平台的对话服务（platform/term/service.mjs）配上自媒体的规矩——条目编号（p:项目、v:会话）、
// 一条在哪个目录、开什么命令去问主服务（edit-projects.mjs 的 resolve）、对话里新开了一段报给主服务记下、贴进来的文件存进视频项目的 drafts/。
// 由自媒体应用经 scripts/start.mjs 带起来（Agent 操作电脑的权限按谁带起来的算）。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { createTerm as createService, sessionEnv } from '../platform/term/service.mjs';
import { findMainRoot, idOk, runtime, secret } from '../common/paths.mjs';
import { svcPort, tagResponse } from '../lib/portable.mjs';

export { sessionEnv };

export function createTerm({ mainRoot = findMainRoot(), cupcatPort = Number(process.env.CUPCAT_PORT || svcPort(4319)), ...opts } = {}) {
  // 头一回主服务要把 Claude 应用的会话认一遍，可能要十几秒，所以多等一会儿
  const resolve = async id => { try { const r = await fetch(`http://127.0.0.1:${cupcatPort}/api/edit/resolve?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(90000) }); return r.ok ? await r.json() : null; } catch { return null; } };
  const onNative = (id, agent, native, cwd) => fetch(`http://127.0.0.1:${cupcatPort}/api/edit/native`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, agent, native, cwd }), signal: AbortSignal.timeout(10000) }).catch(() => {});
  const uploadDir = cwd => (path.dirname(cwd) === path.join(mainRoot, 'videos') ? path.join(cwd, 'drafts') : '');
  return createService({ idOk, resolve, onNative, uploadDir, ...opts });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { killAll, reapStale, usePidBook } = await import('../platform/agent/proc.mjs');
  // 上次意外退出留下的 Agent 进程先收掉；这次起的都记一笔，退出时（被收、Ctrl+C）连子进程一起收
  const pids = path.join(runtime, 'agent-pids.json');
  const reaped = reapStale(pids);
  if (reaped) console.log(`收掉上次留下的 Agent 进程 ${reaped} 个`);
  usePidBook(pids);
  process.on('exit', killAll);
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { killAll(); process.exit(0); });
  const term = await createTerm({ port: Number(process.env.CUPCAT_TERM_PORT || svcPort(4359)), runtimeDir: runtime, tokenFile: secret('term.json') });
  term.server.prependListener('request', (_req, res) => tagResponse(res));
  console.log(`终端服务：127.0.0.1:${term.port}`);
}
