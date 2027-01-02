// 每条视频的「资料」页：自动扫描整个项目目录（加 .catbox/docs/），排除隐藏/缓存/衍生/子对话/工程内部文件与音视频素材，分四块展示——
// 文稿（scripts）：project/文稿/ 下的文本，以及 project/ 根和项目根的文稿文件（如 文案.txt、口播稿.txt、大纲.md）；
// 资料清单（links）：项目 AGENTS.md（见 common/chat-agents.mjs）里「## 资料」一节，每行「名称 — 地址或文件 — 什么时候用」；
// 文档与附件（docs）：其余目录里的所有非音视频、非图片文件（Markdown/纯文本页内阅读，PDF 页内预览，其他附件安全下载）；
// 图片（images）：项目里所有非排除目录的图片，按所在目录分组（含 sources/、drafts/配图、drafts/沟通截图、drafts/封面 等）。
// GET /edit/materials/data?id= 给上面四块；
// GET /edit/materials/doc?id=&path= 给一篇文本类文稿/文档的原文；
// GET /edit/materials/file?id=&path= 给 PDF（页内预览）或其他附件（带 Content-Disposition: attachment 安全下载）。
// 只看项目目录里面（解开软链后还在里面才算），隐藏目录只认 .catbox/docs，子对话目录（含 .catbox/chat.json）不混入。
import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { AUDIO, IMAGE, VIDEO } from './edit-files.mjs';
import { readAgents } from '../common/chat-agents.mjs';

const TEXT_DOC = /\.(md|markdown|txt|srt|vtt|csv|tsv|json)$/i;
const PDF = /\.pdf$/i;
const DOC_MAX = 2 << 20;   // 一篇文本文档最多给 2MB
const SKIP_DIRS = new Set(['剪辑.made', 'recordings', 'node_modules', '__pycache__', 'dist', 'build']);
const SKIP_ROOT_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'package.json', 'package-lock.json']);
// 剪辑自己存的：清单、版本、批注和它的画面、素材分析和名字、工程的历史、工程用的动画副本，插件做出来的文件夹
const SKIP_PATHS = new Set(['project/deliverables.json', 'project/剪辑版本.json', 'project/cues.json', 'project/素材分析.json', 'project/素材名字.json']);
const SKIP_UNDER = /^project\/(历史|批注画面|graphics|剪辑[^/]*\.made)(\/|$)/;
const byName = (a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });
const posix = p => p.split(path.sep).join('/');

// 钥匙、登录态、数据库：不列、不给看、不给下载（跟平台「文件」页同一套，见 platform/core/files.mjs 的 KEY_FILE）
const SECRET = /(^|\/)(\.ssh|\.gnupg)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|\.(keystore|jks|pem|key|p12|pass|(sqlite3?|db)(-wal|-shm|-journal)?)$|(^|\/)(?:.*(?:secret|credential|oauth).*|(?:.*-)?tokens?\.json|(?:key|keys|cookies|auth|devices|bili-live-open|youtube-client)\.json|(?:tablet|phone)-key)$/i;

function kindFor(rel) {
  if (IMAGE.test(rel)) return 'image';
  if (PDF.test(rel)) return 'pdf';
  if (TEXT_DOC.test(rel)) return 'doc';
  return 'file';
}

function isInternalFile(rel) {
  const p = posix(rel), base = path.posix.basename(p);
  if (SKIP_PATHS.has(p) || SKIP_UNDER.test(p)) return true;
  if (!p.includes('/') && SKIP_ROOT_FILES.has(base)) return true;
  if (/\.otio(\.lock)?$/i.test(base)) return true;
  if (SECRET.test(p)) return true;
  return false;
}

// 路径必须在项目内且不在隐藏/排除目录或工程内部文件里（隐藏目录只放行 .catbox/docs/）
function relAllowed(rel) {
  const p = posix(String(rel || '')).replace(/^\/+/, '');
  if (!p || p.split('/').includes('..')) return false;
  if (isInternalFile(p)) return false;
  const segs = p.split('/');
  if (segs[0] === '.catbox') {
    if (segs[1] !== 'docs' || segs.length < 3) return false;
    return segs.slice(2).every(s => s && !s.startsWith('.') && !SKIP_DIRS.has(s));
  }
  return segs.every(s => s && !s.startsWith('.') && !SKIP_DIRS.has(s));
}

function isScriptPath(rel) {
  const p = posix(rel);
  if (!TEXT_DOC.test(p)) return false;
  if (p.startsWith('project/文稿/')) return true;
  // 项目根目录或 project/ 根目录直接放的 .md/.txt 文稿（如 project/文案.txt、大纲.md）
  const dir = path.posix.dirname(p);
  return (dir === '.' || dir === 'project') && /\.(md|markdown|txt)$/i.test(p);
}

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
  async function rootOf(id, dir = '') {
    const where = await dirFor(id);
    if (where?.dir) {
      try { return await realpath(where.dir); } catch { return null; }
    }
    if (!dir || !id) return null;
    const real = await realpath(dir).catch(() => null);
    if (!real || !idForDir(real)) return null;
    const s = await stat(real).catch(() => null);
    return s?.isDirectory() ? real : null;
  }
  // 项目里的这个相对路径：解开软链后还在项目里才算
  async function within(root, rel) {
    if (!rel || String(rel).split('/').includes('..')) return null;
    try { const full = await realpath(path.join(root, rel)); return full.startsWith(root + path.sep) ? full : null; } catch { return null; }
  }
  // 判断一个子目录是不是下级对话（含 .catbox/chat.json）：下级对话有自己的资料页，不混进父对话
  async function isSubChat(dirFull) {
    const s = await stat(path.join(dirFull, '.catbox', 'chat.json')).catch(() => null);
    return Boolean(s?.isFile());
  }
  // 校验路径是否在任何下级对话里
  async function inSubChat(root, rel) {
    const segs = posix(rel).split('/');
    let cur = root;
    for (let i = 0; i < segs.length - 1; i++) {
      if (segs[i].startsWith('.')) return false;
      cur = path.join(cur, segs[i]);
      if (await isSubChat(cur)) return true;
    }
    return false;
  }
  // 递归列一个目录（不进点开头的目录、排除目录和下级对话），最多 5 层（更深的不列，标 cut）；图片和别的文件各最多 2000 个，音视频和内部文件不占名额：
  // 一大堆抽帧图不会把后面目录里的文稿挤没
  const MAX = 2000;
  async function walk(root, rel, depth = 0, out = Object.assign([], { pics: 0, rest: 0, cut: false })) {
    const full = rel ? (depth === 0 ? await within(root, rel) : path.join(root, rel)) : root;
    if (!full) return out;
    for (const e of (await readdir(full, { withFileTypes: true }).catch(() => [])).sort((a, b) => byName(a.name, b.name))) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (await isSubChat(path.join(full, e.name))) continue;
        if (depth > 5) { out.cut = true; continue; }
        await walk(root, r, depth + 1, out);
      } else if (e.isFile()) {
        if (isInternalFile(r) || VIDEO.test(e.name) || AUDIO.test(e.name)) continue;
        if (depth > 5) { out.cut = true; continue; }
        const slot = IMAGE.test(e.name) ? 'pics' : 'rest';
        if (out[slot] >= MAX) { out.cut = true; continue; }
        const s = await stat(path.join(full, e.name)).catch(() => null);
        if (s) out[slot]++;
        if (s) out.push({ path: r, name: e.name, size: s.size, at: Math.round(s.mtimeMs) });
      }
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
      if (!relAllowed(p) || await inSubChat(root, p)) continue;
      return { path: p, kind: kindFor(p) };
    }
    return {};
  }
  async function data(id, dir = '') {
    const root = await rootOf(id, dir);
    if (!root) return null;
    const context = await readAgents(root);
    const links = [];
    for (const l of parseLinks(context)) links.push({ ...l, ...(await resolve(root, l.where)) });
    const here = await walk(root, ''), notes = await walk(root, '.catbox/docs'), all = [...here, ...notes];
    const scripts = [], docs = [], groups = new Map();
    for (const f of all) {
      if (IMAGE.test(f.name)) {
        const dir = path.posix.dirname(f.path);
        const key = dir === '.' ? '/' : dir;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ path: f.path, name: f.name });
        continue;
      }
      const item = { ...f, kind: kindFor(f.path) };
      if (isScriptPath(f.path)) scripts.push(item);
      else docs.push(item);
    }
    // 文稿优先按 project/文稿/ 在前、同目录按文件名排
    scripts.sort((a, b) => Number(b.path.startsWith('project/文稿/')) - Number(a.path.startsWith('project/文稿/')) || byName(a.path, b.path));
    docs.sort((a, b) => byName(a.path, b.path));
    const images = [...groups].sort((a, b) => byName(a[0], b[0])).map(([dir, items]) => ({ dir, items }));
    return { scripts, links, docs, images, ...(here.cut || notes.cut ? { cut: true } : {}) };
  }
  async function resolveSafeFile(id, rel, dir = '') {
    const root = await rootOf(id, dir);
    if (!root || !relAllowed(rel)) return null;
    const full = await within(root, rel);
    if (!full) return null;
    const realRel = posix(path.relative(root, full));
    if (!relAllowed(realRel) || await inSubChat(root, realRel)) return null;
    const s = await stat(full).catch(() => null);
    if (!s?.isFile()) return null;
    return { full, rel: realRel, stat: s };
  }
  // 一篇文本类文稿/文档的原文
  async function doc(id, rel, dir = '') {
    const got = await resolveSafeFile(id, rel, dir);
    if (!got || !TEXT_DOC.test(got.rel) || got.stat.size > DOC_MAX) return null;
    return readFile(got.full, 'utf8');
  }
  async function handle({ req, url, send, res }) {
    if (!['GET', 'HEAD'].includes(req.method) || !url.pathname.startsWith('/edit/materials/')) return false;
    const rawDir = url.searchParams.has('dir') ? url.searchParams.get('dir') || '' : '';
    const id = url.searchParams.has('dir') ? idForDir(rawDir) : url.searchParams.get('id') || '';
    if (url.pathname === '/edit/materials/data') {
      const got = await data(id, rawDir);
      if (!got) send(404, { error: '没有这条视频' }); else send(200, { ...got, id });
      return true;
    }
    if (url.pathname === '/edit/materials/doc') {
      const text = await doc(id, url.searchParams.get('path') || '', rawDir);
      if (text == null) { send(404, { error: '没有这篇文档' }); return true; }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(text);
      return true;
    }
    if (url.pathname === '/edit/materials/file') {
      const got = await resolveSafeFile(id, url.searchParams.get('path') || '', rawDir);
      if (!got || VIDEO.test(got.rel) || AUDIO.test(got.rel)) { send(404, { error: '没有这个文件' }); return true; }
      const download = url.searchParams.get('download') === '1';
      const isPdf = PDF.test(got.rel) && !download;
      const name = encodeURIComponent(path.posix.basename(got.rel));
      res.writeHead(200, {
        'Content-Type': isPdf ? 'application/pdf' : 'application/octet-stream',
        'Content-Length': String(got.stat.size),
        'Content-Disposition': isPdf ? `inline; filename*=UTF-8''${name}` : `attachment; filename*=UTF-8''${name}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') { res.end(); return true; }
      if (!res.destroyed) pipeline(createReadStream(got.full), res, () => {});
      return true;
    }
    return false;
  }
  return { handle, data, doc };
}
