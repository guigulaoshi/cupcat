// 在 CatBox 里跑时问平台：这个目录是哪段对话、它用哪个 Agent、模型、强度。没开平台、没有这段对话回 null。
// 没有全局默认 Agent：替一段对话叫的 Agent 用那段自己的。
import { realpath } from 'node:fs/promises';
import path from 'node:path';

export function createPlatformChats({ api = process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`, fetchImpl = fetch } = {}) {
  const base = String(api).replace(/\/$/, '');
  const real = dir => realpath(dir).catch(() => path.resolve(dir));
  async function list() {
    const r = await fetchImpl(`${base}/api/chat/list`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    const body = r?.ok ? await r.json().catch(() => null) : null;
    return Array.isArray(body) ? body : (body?.chats || body?.list || []);
  }
  // 每个目录是平台上的哪段对话：{ 目录: 对话 }。平台的编号带着上级（chat.json 里只有自己那一截），要跳过去、发话都用这里的
  async function chatsAt(dirs) {
    const chats = dirs.length ? await list() : [], at = new Map(), out = new Map();
    for (const c of chats) if (c?.id && typeof c.dir === 'string') at.set(await real(c.dir), c);
    for (const dir of dirs) { const hit = at.get(await real(dir)); if (hit) out.set(dir, hit); }
    return out;
  }
  // 这几个目录里第一个有对话的那段
  async function chatOf(...dirs) {
    const all = dirs.filter(Boolean), at = await chatsAt(all);
    return at.get(all.find(d => at.has(d))) || null;
  }
  // 相关对话的 Agent：dir 这段的，没有就是发起它的那段（home，自媒体那段）的
  async function agentFor(dir, home) {
    const chats = await list();
    if (!chats.length) return null;
    const at = new Map();
    for (const c of chats) if (c?.agent && typeof c.dir === 'string') at.set(await real(c.dir), c);
    for (const d of [dir, home]) { const hit = d && at.get(await real(d)); if (hit) return { agent: hit.agent, model: hit.model || '', effort: hit.effort || '' }; }
    return null;
  }
  return { chatOf, chatsAt, agentFor, base };
}
