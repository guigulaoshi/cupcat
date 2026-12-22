#!/usr/bin/env node
// 视频归档前手动跑：原片（sources/ 里的视频）逐个传 Google Photos，没发出去的成片也传，都核验完就删本地的视频文件和缓存；其余（工程、文稿、图片、音频、.catbox）留着，随 CatBox 每小时快照走。
//   node bin/archive-video.mjs [视频目录]       不给目录就用 CATBOX_CHAT_DIR，再不行用当前目录
//   node bin/archive-video.mjs [视频目录] --dry 只列出要传、要删的，不传不删
// 已经发出去的成片不另备；草稿和剪辑插件做出来的视频能重新做，直接删。规矩见 templates/media/skills/backup/SKILL.md「归档前清理」。
// 退出码：0 做完（或本来就没有要删的），2 有视频没核验完、本地没动，1 出错。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findMediaChat } from '../common/media-chat.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), dry = args.includes('--dry');
const dir = path.resolve(args.find(a => !a.startsWith('--')) || process.env.CATBOX_CHAT_DIR || process.cwd());
if (!existsSync(dir)) { console.error(`没有这个目录：${dir}`); process.exit(1); }

// 数据库、钥匙在自媒体主目录：先定好主目录再载模块（从视频目录里跑也不会认错）
if (!process.env.CUPCAT_MAIN_ROOT) {
  try {
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const main = findMediaChat(path.join(path.dirname(common), 'chats'));
    if (main) process.env.CUPCAT_MAIN_ROOT = main;
  } catch { /* 不在 Git 里：下面按视频目录上溯兜底 */ }
  if (!process.env.CUPCAT_MAIN_ROOT) {
    const up2 = path.resolve(dir, '..', '..');
    if (existsSync(path.join(up2, '.local', 'media', 'media.sqlite3'))) process.env.CUPCAT_MAIN_ROOT = up2;
  }
}
process.env.CATBOX_CONNECTIONS ||= '1';
const { ingest, readVideoRecords } = await import('../common/db.mjs');
const { createDrive } = await import('../common/google-drive.mjs');
const { findMainRoot, projectKeyFromDir, secretsFor } = await import('../common/paths.mjs');
const { publicationIndex, publicationManifest, publicationState, videoProjects } = await import('../common/video-publication.mjs');
const { ALBUM, createPhotos } = await import('../manage/google-photos.mjs');
const { photosRecord, toPhotos } = await import('../manage/video-backup.mjs');

// 视频名：对话名（平台给的），其次 chat.json 里的名字，最后是目录名
let chat = {};
try { chat = JSON.parse(readFileSync(path.join(dir, '.catbox', 'chat.json'), 'utf8')); } catch { /* 没有 */ }
const project = process.env.CATBOX_CHAT_NAME || chat.name || path.basename(dir);

// 下级对话（带 .catbox/chat.json 的子目录）各自归档，这里一律不进去
const isChild = p => p !== dir && existsSync(path.join(p, '.catbox', 'chat.json'));
// 视频文件（和快照不收的一样）；缓存目录整个删
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf|braw|3gp)$/i;
const CACHE = new Set(['.cache', 'cache', '缓存', '__pycache__', 'node_modules']);
const videos = [];
async function walk(p, rel) {
  const st = await lstat(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) { if (isChild(p)) return; for (const n of await readdir(p)) if (!CACHE.has(n) && !n.startsWith('.')) await walk(path.join(p, n), rel ? `${rel}/${n}` : n); return; }
  if (st.isFile() && VIDEO.test(p)) videos.push({ file: p, rel, size: st.size });
}
await walk(dir, '');
const under = (f, top) => f.rel.split('/')[0] === top;
// 发出去了：和左栏、剪辑清单同一套判定，该发的平台都公开了才算；还有没到点的、没发的，成片照样备份（改期、补发还要用）
const real = p => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const videosRoot = path.join(real(findMainRoot()), 'videos'), key = projectKeyFromDir(videosRoot, real(dir));
const aliases = [...new Set([project, chat.name, path.basename(dir)].filter(Boolean))];
let pubRows;
if (key) {
  const all = await videoProjects(videosRoot), { rows, unmatched } = publicationIndex(all, readVideoRecords({ kind: 'publish' }));
  // 按显示名记的旧记录：别的视频也叫这个名字的不认
  const mine = aliases.filter(a => !all.some(p => p.name === a || (p.key !== key && p.chatName === a)));
  pubRows = [...(rows.get(key) || []), ...mine.flatMap(a => unmatched.get(a) || [])];
} else pubRows = readVideoRecords({ projects: aliases, kind: 'publish' });
pubRows.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id - b.id);
const published = publicationState(pubRows, await publicationManifest(dir)).status === 'published';
const send = videos.filter(f => under(f, 'sources') || (under(f, 'final') && !published));
const mb = n => `${(n / 1048576).toFixed(1)} MB`;
console.log(`「${project}」：${videos.length} 个视频 ${mb(videos.reduce((n, f) => n + f.size, 0))}；传 Photos ${send.length} 个${published ? '（成片已经发出去，不另备）' : ''}，核验完全部删掉`);
for (const f of videos) console.log(`  ${send.includes(f) ? '传 Photos 再删' : '直接删（能重新做或已发出去）'} ${f.rel}（${mb(f.size)}）`);
if (!videos.length) { console.log('本地没有视频文件，什么都不做'); process.exit(0); }
if (dry) process.exit(0);

const note = '归档时自动备份';
if (send.length) {
  const drive = createDrive({ dir: secretsFor('youtube-client.json', 'drive-token.json') });
  const s = await drive.status().catch(() => ({}));
  if (!s.photos) { console.error('Photos 没授权，本地一个都不删：到 CatBox「设置 › 连接」授权 Google'); process.exit(2); }
  const photos = createPhotos({ access: drive.access });
  // 相册里的名字是「视频名-原来的相对路径」，说明带视频名、路径和 SHA-256：不同视频里同名的原片不会被当成已经传过
  for (const f of send) {
    const p = await toPhotos({ photos, file: f.file, album: ALBUM, name: `${project}-${f.rel.replace(/\//g, '-')}`, note: `${project} ${f.rel}`, log: m => console.log(m) }).catch(e => { console.error(`${f.rel} 没传成：${e.message}`); return null; });
    if (p) await ingest([photosRecord(key || project, note, p)]);
    if (!p || p.status !== 'verified') { console.error(`${f.rel} 还没核验完（谷歌可能还在处理），本地一个都不删；过一会儿再跑这条命令，传过的不会重传`); process.exit(2); }
  }
}

// 都核验完：删本地的视频文件，再删缓存和空目录
let freed = 0;
for (const f of videos) { await rm(f.file, { force: true }); freed += f.size; }
async function caches(p) {
  for (const n of await readdir(p).catch(() => [])) {
    const q = path.join(p, n), st = await lstat(q).catch(() => null);
    if (!st?.isDirectory() || st.isSymbolicLink() || isChild(q) || (p === dir && n === '.catbox')) continue;
    if (CACHE.has(n)) await rm(q, { recursive: true, force: true }); else await caches(q);
  }
}
await caches(dir);
async function prune(p) {
  for (const n of await readdir(p).catch(() => [])) { const q = path.join(p, n); if ((await lstat(q)).isDirectory() && !isChild(q) && !(p === dir && n === '.catbox')) { await prune(q); await rmdir(q).catch(() => {}); } }
}
await prune(dir);
await ingest([{ record_type: 'video_record', project: key || project, kind: 'cleanup', target: 'local', status: 'deleted', message: `归档后删本地视频：${videos.length} 个 ${mb(freed)}，其余留着`, data: { dir, removed: videos.map(f => ({ path: f.rel, size: f.size, photos: send.includes(f) })) } }]);
console.log(`删好了：${videos.length} 个视频，腾出 ${mb(freed)}${send.length ? `；传过的在 Google Photos 相册「${ALBUM}」` : ''}`);
