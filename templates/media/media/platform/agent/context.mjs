// 一段对话带哪些上下文：节点自己的那份（比如一支视频的约定），加上按需叠上去的几份（比如剪辑技法、旅游视频的做法）。
// 上级（仓库根的 CLAUDE.md、AGENTS.md）由各家命令行按工作目录自己读，这里不重复给。
// 只给路径、不塞全文：Agent 开始前先读，里面链到的再按需读，免得一下塞太多。
// 叠的那几份按节点编号（p:项目、以后的 a:应用）记在设置库里；接口 /api/contexts，Agent 用 bin/context.mjs 改。
import { existsSync } from 'node:fs';
import path from 'node:path';

// 给 Agent 的那段话（各驱动放进系统说明或第一句话前面）；没有就是空
export function contextNote(files) {
  if (!files.length) return '';
  return ['这一段对话的上下文：开始做之前先读下面这几份，里面链到的按需再读。和工作区里的文件对不上时信文件。', ...files.map(f => `- ${f}`)].join('\n');
}

// store：读写 { [节点编号]: [文件…] }；own：节点自己的那几份（存在的才算）；root：相对路径从这里算
export function createContexts({ store, own = async () => [], root }) {
  const all = async () => (await store.read({})) || {};
  const abs = f => (path.isAbsolute(f) ? f : path.join(root, f));
  const rel = f => (f.startsWith(`${root}${path.sep}`) ? path.relative(root, f) : f);
  async function list(id) {
    const mine = (await own(id)).filter(f => existsSync(abs(f))).map(rel), extra = ((await all())[id] || []).map(rel);
    return { own: mine, extra, files: [...new Set([...mine, ...extra])] };
  }
  async function change(id, { add, remove } = {}) {
    const f = add ? rel(abs(String(add))) : '';
    if (f && !existsSync(abs(f))) throw Object.assign(new Error(`没有这个文件：${add}`), { status: 400 });
    await store.update(saved => {
      const book = saved || {}, now = new Set(book[id] || []);
      if (f) now.add(f);
      if (remove) { now.delete(rel(abs(String(remove)))); now.delete(String(remove)); }
      if (now.size) book[id] = [...now]; else delete book[id];
      return book;
    }, {});
    return list(id);
  }
  const note = async id => contextNote((await list(id)).files);
  async function handle({ req, url, send, body }) {
    if (url.pathname !== '/api/contexts') return false;
    const id = url.searchParams.get('id') || '';
    if (req.method === 'GET') { send(200, await list(id)); return true; }
    if (req.method !== 'POST') return false;
    const j = (await body()) || {};
    try { send(200, await change(j.id || id, j)); } catch (e) { send(e.status || 500, { error: e.message }); }
    return true;
  }
  return { list, change, note, handle };
}
