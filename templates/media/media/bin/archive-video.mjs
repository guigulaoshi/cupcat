#!/usr/bin/env node
// 视频归档前备份并清理。--batch 会先核验全部目录，全部通过才清理。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMediaChat } from '../common/media-chat.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), dry = args.includes('--dry'), batch = args.includes('--batch'), assertClean = args.includes('--assert-clean');
const paths = args.filter(a => !a.startsWith('--'));
if (args.some(a => a.startsWith('--') && !['--dry', '--batch', '--assert-clean'].includes(a)) || (batch ? !paths.length : paths.length > 1)) {
  console.error('用法：archive-video.mjs [视频目录] [--dry]，批量模式用 --batch <视频目录...>');
  process.exit(1);
}
const dirs = (paths.length ? paths : [process.env.CATBOX_CHAT_DIR || process.cwd()]).map(p => path.resolve(p));
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf|braw|3gp)$/i;
const CACHE = new Set(['.cache', 'cache', '缓存', '__pycache__', 'node_modules']);
const isChat = p => existsSync(path.join(p, '.catbox', 'chat.json'));
const mb = n => `${(n / 1048576).toFixed(1)} MB`;
const blocked = message => { throw Object.assign(new Error(message), { exitCode: 2 }); };
function optionalRead(p) {
  return readdir(p).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
}

async function inventory(dir) {
  const videos = [];
  async function walk(p, rel) {
    const st = await lstat(p);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      if (p !== dir && isChat(p)) return;
      for (const n of (await readdir(p)).sort()) if (!CACHE.has(n) && !n.startsWith('.')) await walk(path.join(p, n), rel ? `${rel}/${n}` : n);
    } else if (st.isFile() && VIDEO.test(p)) {
      videos.push({ file: p, rel, size: st.size, stamp: [st.dev, st.ino, st.mtimeMs, st.ctimeMs, st.size].join(':') });
    }
  }
  const st = await lstat(dir);
  if (!st.isDirectory()) blocked(`项目目录不存在或经过软链：${dir}`);
  await walk(dir, '');
  return videos;
}

async function checkDrafts(dir, project) {
  const at = path.join(dir, 'project', '.cache', 'recording', 'sessions');
  const drafts = [];
  for (const entry of await readdir(at, { withFileTypes: true }).catch(e => { if (e.code === 'ENOENT') return []; throw e; })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(at, entry.name), names = await optionalRead(folder);
    if (!names.some(n => n === 'session.json' || n.endsWith('.chunk'))) continue;
    let session;
    try { session = JSON.parse(readFileSync(path.join(folder, 'session.json'), 'utf8')); } catch { /* 读不懂的当成未保存 */ }
    if (session?.finished !== true) drafts.push(session?.name || entry.name);
  }
  if (drafts.length) blocked(`「${project}」还有 ${drafts.length} 段没保存的录音草稿（${drafts.join('、')}），先在「录像」页处理`);
}

// 数据库、钥匙在自媒体主目录：先定好主目录再载模块（从视频目录里跑也不会认错）
if (!process.env.CUPCAT_MAIN_ROOT) {
  try {
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const main = findMediaChat(path.join(path.dirname(common), 'chats'));
    if (main) process.env.CUPCAT_MAIN_ROOT = main;
  } catch { /* 不在 Git 里：下面按视频目录上溯兜底 */ }
  if (!process.env.CUPCAT_MAIN_ROOT) {
    const up2 = path.resolve(dirs[0], '..', '..');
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

async function plan(dir) {
  let chat = {};
  try { chat = JSON.parse(readFileSync(path.join(dir, '.catbox', 'chat.json'), 'utf8')); } catch { /* 单项目命令也支持普通文件夹 */ }
  const project = (!batch && process.env.CATBOX_CHAT_NAME) || chat.name || path.basename(dir);
  await checkDrafts(dir, project);
  const videos = await inventory(dir);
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
  // 能直接删的只有确定能重新做的和已经发出去的；放在别处的认不准，当原片传
  const remake = f => under(f, 'drafts') || /^project\/(?:.*\/)?[^/]+\.made\//.test(f.rel);
  const send = videos.filter(f => !remake(f) && !(under(f, 'final') && published));

  return { dir, project, key, published, videos, send };
}

function describe({ project, videos, send, published }) {
  console.log(`「${project}」：${videos.length} 个视频 ${mb(videos.reduce((n, f) => n + f.size, 0))}；传 Photos ${send.length} 个${published ? '（成片已经发出去，不另备）' : ''}，核验完全部删掉`);
  for (const f of videos) console.log(`  ${send.includes(f) ? '传 Photos 再删' : '直接删（能重新做或已发出去）'} ${f.rel}（${mb(f.size)}）`);
}

async function run() {
  const plans = [];
  for (const dir of dirs) plans.push(await plan(dir));
  if (assertClean) {
    for (const { project, videos } of plans) if (videos.length) blocked(`「${project}」还有本地视频，收摊核验后项目有变化`);
    return;
  }
  for (const p of plans) describe(p);
  if (dry) return;
  if (!batch && !plans[0].videos.length) { console.log('本地没有视频文件，什么都不做'); return; }
  if (plans.some(p => p.send.length)) {
    const drive = createDrive({ dir: secretsFor('youtube-client.json', 'drive-token.json') });
    const status = await drive.status().catch(() => ({}));
    if (!status.photos) blocked('Photos 没授权：到 CatBox「设置 › 连接」授权 Google');
    const photos = createPhotos({ access: drive.access });
    for (const { project, key, send } of plans) {
      if (!send.length) continue;
      const records = readVideoRecords({ project: key || project, kind: 'backup' });
      for (const f of send) {
        let saved;
        try {
          saved = await toPhotos({ photos, file: f.file, album: ALBUM, name: `${project}-${f.rel.replaceAll('/', '-')}`, note: `${key || project} ${f.rel}`, records, log: console.log });
        } catch (e) { blocked(`「${project}」${f.rel} 备份失败：${e.message}`); }
        await ingest([photosRecord(key || project, '归档时自动备份', saved)]);
        if (saved.status !== 'verified') blocked(`「${project}」${f.rel} 还没核验完，稍后可重试，传过的不会重传`);
      }
    }
  }
  // 上传期间有目录、文件、发布状态或草稿变化时，整批留在本地。
  for (const p of plans) {
    const current = await plan(p.dir);
    if (JSON.stringify(current) !== JSON.stringify(p)) blocked(`「${p.project}」在备份期间发生变化，请重试`);
  }
  if (batch && process.env.CUPCAT_WRAP_TREE) {
    const { validateBeforeCleanup } = await import('./wrap-up.mjs');
    await validateBeforeCleanup(JSON.parse(process.env.CUPCAT_WRAP_TREE));
  }
  for (const p of plans) await clean(p);
}

async function clean({ dir, project, key, videos, send }) {
  const isChild = p => p !== dir && isChat(p);
  // 都核验完：删本地的视频文件，再删缓存和空目录
  let freed = 0;
  for (const f of videos) { await rm(f.file, { force: true }); freed += f.size; }
  async function caches(p) {
    for (const n of await optionalRead(p)) {
      const q = path.join(p, n), st = await lstat(q).catch(() => null);
      if (!st?.isDirectory() || st.isSymbolicLink() || isChild(q) || (n.startsWith('.') && !CACHE.has(n))) continue;
      if (CACHE.has(n)) await rm(q, { recursive: true, force: true }); else await caches(q);
    }
  }
  await caches(dir);
  async function prune(p) {
    for (const n of await optionalRead(p)) { const q = path.join(p, n); if ((await lstat(q)).isDirectory() && !isChild(q) && !(n.startsWith('.') && !CACHE.has(n))) { await prune(q); await rmdir(q).catch(() => {}); } }
  }
  await prune(dir);
  await ingest([{ record_type: 'video_record', project: key || project, kind: 'cleanup', target: 'local', status: 'deleted', message: `归档后删本地视频：${videos.length} 个 ${mb(freed)}，其余留着`, data: { dir, removed: videos.map(f => ({ path: f.rel, size: f.size, photos: send.includes(f) })) } }]);
  console.log(`删好了：${videos.length} 个视频，腾出 ${mb(freed)}${send.length ? `；传过的在 Google Photos 相册「${ALBUM}」` : ''}`);

}

try { await run(); } catch (e) {
  console.error(e.exitCode === 2 ? `${e.message}；本地未清理` : e.message);
  process.exitCode = dry && !batch && e.exitCode === 2 ? 0 : e.exitCode || 1;
}
