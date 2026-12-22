// 每条视频的「资料」页：这条视频收集来的资料，分三块——
// 资料清单：项目 AGENTS.md（见 common/chat-agents.mjs）里「## 资料」一节，每行「名称 — 地址或文件 — 什么时候用」；
// 文档：sources/ 下（含子目录）和 .catbox/docs/ 里的 .md、.txt；
// 图片：sources/ 下（含子目录）的图片，按所在目录分组。成片、原片这类视频音频是剪辑的素材，不在这里。
// GET /edit/materials/data?id= 给上面三块；GET /edit/materials/doc?id=&path= 给一篇文档的原文（只给上面那两处的 .md、.txt）。
// 只看项目目录里面（解开软链后还在里面才算），点开头的隐藏目录只认 .catbox/docs。
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { IMAGE } from './edit-files.mjs';
import { readAgents } from '../common/chat-agents.mjs';

const DOC = /\.(md|markdown|txt)$/i;
const DOC_MAX = 2 << 20;   // 一篇文档最多给 2MB
const byName = (a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });
const posix = p => p.split(path.sep).join('/');

// AGENTS.md 里「## 资料」（英文的写「## Materials」）那一节：每行「- 名称 — 地址 — 什么时候用」（地址可以包在反引号里）
export function parseLinks(text) {
  const out = [];
  let inside = false;
  for (const line of String(text || '').split('\n')) {
    if (/^##\s/.test(line)) { inside = /^##\s*(资料|Materials)\s*$/i.test(line.trim()); continue; }
    if (!inside) continue;
    const m = line.match(/^\s*[-*]\s+(.+)$/);
    if (!m) continue;
    const parts = m[1].split(/\s+[—–]\s+/).map(s => s.trim());
    const name = parts[0] || '', where = (parts[1] || '').replace(/^`|`$/g, ''), when = parts.slice(2).join(' — ');
    if (name) out.push({ name, where, when });
  }
  return out;
}

export function createEditMaterials({ dirFor, idForDir = () => '' }) {
  async function rootOf(id) {
    const where = await dirFor(id);
    if (!where?.dir) return null;
    try { return await realpath(where.dir); } catch { return null; }
  }
  // 项目里的这个相对路径：解开软链后还在项目里才算
  async function within(root, rel) {
    if (!rel || String(rel).split('/').includes('..')) return null;
    try { const full = await realpath(path.join(root, rel)); return full.startsWith(root + path.sep) ? full : null; } catch { return null; }
  }
  // 路径必须在 sources/ 或 .catbox/docs/ 下，扩展名是文档，且这两层之下不含点开头的隐藏目录或文件
  function docRelOk(rel) {
    const p = posix(String(rel || ''));
    if (!p || !DOC.test(p)) return false;
    const m = p.match(/^(?:sources|\.catbox\/docs)\/(.+)$/);
    if (!m) return false;
    const segs = m[1].split('/');
    return segs.every(s => s && !s.startsWith('.'));
  }
  // 递归列一个目录（不进点开头的目录），最多 4 层、2000 个文件
  async function walk(root, rel, depth = 0, out = []) {
    if (depth > 4 || out.length >= 2000) return out;
    const full = depth === 0 ? await within(root, rel) : path.join(root, rel);
    if (!full) return out;
    for (const e of (await readdir(full, { withFileTypes: true }).catch(() => [])).sort((a, b) => byName(a.name, b.name))) {
      if (out.length >= 2000) break;   // 一个目录里就超了的也停（只在进目录时看拦不住）
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(root, r, depth + 1, out);
      else if (e.isFile()) { const s = await stat(path.join(root, r)).catch(() => null); if (s) out.push({ path: r, name: e.name, size: s.size, at: Math.round(s.mtimeMs) }); }
    }
    return out;
  }
  // 资料清单里的地址：网址原样给；是项目里（或 .catbox 里）的文件就给相对项目的路径和种类，能在页里打开
  async function resolve(root, where) {
    if (/^https?:\/\//i.test(where)) return { url: where };
    for (const rel of [where, `.catbox/${where}`]) {
      const full = await within(root, rel);
      if (!full) continue;
      const s = await stat(full).catch(() => null);
      if (!s?.isFile()) continue;
      const p = posix(path.relative(root, full));
      return { path: p, kind: DOC.test(p) ? 'doc' : IMAGE.test(p) ? 'image' : 'file' };
    }
    return {};
  }
  async function data(id) {
    const root = await rootOf(id);
    if (!root) return null;
    const context = await readAgents(root);
    const links = [];
    for (const l of parseLinks(context)) links.push({ ...l, ...(await resolve(root, l.where)) });
    const sources = await walk(root, 'sources');
    const notes = (await walk(root, '.catbox/docs')).filter(f => DOC.test(f.name));
    const docs = [...sources.filter(f => DOC.test(f.name)), ...notes];
    const groups = new Map();
    for (const f of sources.filter(f => IMAGE.test(f.name))) {
      const dir = path.posix.dirname(f.path);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push({ path: f.path, name: f.name });
    }
    const images = [...groups].map(([dir, items]) => ({ dir, items }));
    return { links, docs, images };
  }
  // 一篇文档的原文：只给 sources/ 和 .catbox/docs/ 里的 .md、.txt（解开软链后同样要在这两处、不含隐藏段且扩展名允许）
  async function doc(id, rel) {
    const root = await rootOf(id);
    if (!root || !docRelOk(rel)) return null;
    const full = await within(root, rel);
    if (!full || !docRelOk(path.relative(root, full))) return null;
    const s = await stat(full).catch(() => null);
    if (!s?.isFile() || s.size > DOC_MAX) return null;
    return readFile(full, 'utf8');
  }
  async function handle({ req, url, send, res }) {
    if (req.method !== 'GET' || !url.pathname.startsWith('/edit/materials/')) return false;
    const id = url.searchParams.has('dir') ? idForDir(url.searchParams.get('dir')) : url.searchParams.get('id') || '';
    if (url.pathname === '/edit/materials/data') {
      const got = await data(id);
      if (!got) send(404, { error: '没有这条视频' }); else send(200, { ...got, id });
      return true;
    }
    if (url.pathname === '/edit/materials/doc') {
      const text = await doc(id, url.searchParams.get('path') || '');
      if (text == null) { send(404, { error: '没有这篇文档' }); return true; }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(text);
      return true;
    }
    return false;
  }
  return { handle, data, doc };
}
