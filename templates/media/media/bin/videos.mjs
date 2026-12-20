// 给 CatBox 列「自媒体」下面的视频子对话：草稿（本机有项目目录、还没发的）在前，定时（定好时还没发的）其次，已发布（本机还有项目目录、该发的平台都发了的）在后，输出 JSON 数组。
// 每条 { name, dir, group, template: 'vibecut' }；固定三页（剪辑、录像、定时）由 templates/vibecut/template.json 提供。
// 自媒体服务一时连不上时沿用上一次取到的列表（存在 .local/media/videos-list.json），不把定时的降成草稿、不丢本机没项目目录的定时稿。
// 用法：node templates/media/media/bin/videos.mjs（在自媒体对话目录跑，templates/media/template.json 的 list 调它）
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = (process.env.CUPCAT_URL || 'http://127.0.0.1:4319').replace(/\/+$/, '');
const root = process.cwd(), videos = path.join(root, 'videos');
const has = p => stat(p).then(() => true, () => false);
const CACHE = path.join(root, '.local', 'media', 'videos-list.json');

// 剪辑清单：一页一页问，草稿和定时都在前面几页，问到没有为止（最多 5 页）
async function sessions() {
  const out = [];
  for (let offset = 0, i = 0; i < 5; i++) {
    const r = await fetch(`${BASE}/api/edit/sessions?offset=${offset}&limit=200`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`剪辑清单 ${r.status}`);
    const j = await r.json();
    out.push(...(j.sessions || []));
    if (j.next == null || !(j.sessions || []).length) break;
    offset = j.next;
  }
  return out;
}

const entry = (name, group, dirName = name) => ({ name, dir: path.join('videos', dirName), group, template: 'vibecut' });

const dirs = [];
for (const e of await readdir(videos, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !e.name.startsWith('.') && await has(path.join(videos, e.name, 'project'))) dirs.push(e.name);

let list = [];
try {
  const all = await sessions();
  const pub = new Set(all.filter(s => s.local && s.pub).map(s => s.id.slice(2)));
  const order = all.filter(s => s.local && !s.pub && !s.scheduled).map(s => s.id.slice(2));
  const drafts = [...order.filter(n => dirs.includes(n)), ...dirs.filter(n => !order.includes(n) && !pub.has(n))];
  const timed = new Set(all.filter(s => s.local && s.scheduled).map(s => s.id.slice(2)));
  const ahead = all.filter(s => !s.pub && s.scheduled).sort((a, b) => (a.when || 0) - (b.when || 0));
  const out = all.filter(s => s.local && s.pub).map(s => s.id.slice(2)).filter(n => dirs.includes(n));
  list = [
    ...drafts.filter(n => !timed.has(n)).map(n => entry(n, '草稿')),
    ...ahead.map(s => { const dn = s.id.startsWith('p:') ? s.id.slice(2) : s.title.replace(/[\/\\:]/g, '-'); return entry(s.title, '定时', dn); }),
    ...out.map(n => entry(n, '已发布')),
  ];
  await mkdir(path.dirname(CACHE), { recursive: true }).then(() => writeFile(CACHE, `${JSON.stringify(list)}\n`)).catch(() => {});
} catch {
  // 连不上服务：上次的列表照旧用，本机新冒出来的项目目录补在草稿里
  const last = await readFile(CACHE, 'utf8').then(JSON.parse).catch(() => []);
  const known = new Set(last.map(x => x.name));
  list = [...dirs.filter(n => !known.has(n)).map(n => entry(n, '草稿')), ...last];
}
process.stdout.write(`${JSON.stringify(list)}\n`);
