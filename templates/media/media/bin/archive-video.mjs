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

// clean() 会整个删掉的缓存目录里的视频：不备份，只在预览里列出来（走法跟 clean() 的 caches 一样）
async function cachedVideos(dir) {
  const out = [];
  async function walk(p, rel, inCache) {
    for (const n of (await optionalRead(p)).sort()) {
      const q = path.join(p, n), at = rel ? `${rel}/${n}` : n, st = await lstat(q).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (inCache || (!isChat(q) && (CACHE.has(n) || !n.startsWith('.')))) await walk(q, at, inCache || CACHE.has(n));
      } else if (inCache && st.isFile() && VIDEO.test(n)) out.push({ rel: at, size: st.size });
    }
  }
  await walk(dir, '', false);
  return out;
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
  if (drafts.length) blocked(`「${project}」还有 ${drafts.length} 段没保存的录音草稿（${drafts.join('、')}），先在「稿子」页处理`);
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
const { collectWorkTexts } = await import('../common/work-texts.mjs');
const { createDrive } = await import('../common/google-drive.mjs');
const { findMainRoot, projectKeyFromDir, secretsFor } = await import('../common/paths.mjs');
const { ALBUM, createPhotos } = await import('../manage/google-photos.mjs');
const { DRIVE_VIDEOS, driveRecord, photosRecord, toDrive, toPhotos } = await import('../manage/video-backup.mjs');

async function plan(dir) {
  let chat = {};
  try { chat = JSON.parse(readFileSync(path.join(dir, '.catbox', 'chat.json'), 'utf8')); } catch { /* 单项目命令也支持普通文件夹 */ }
  // 环境里的对话名只在归档自己这段的目录时算数，别的视频目录不冠上当前对话的名字
  const mine = !chat.id || !process.env.CATBOX_EDIT_ID || chat.id === process.env.CATBOX_EDIT_ID;
  const project = (!batch && mine && process.env.CATBOX_CHAT_NAME) || chat.name || path.basename(dir);
  await checkDrafts(dir, project);
  const videos = await inventory(dir);
  const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  const videosRoot = path.join(real(findMainRoot()), 'videos'), key = projectKeyFromDir(videosRoot, real(dir));
  // 备份分工：final/ 里的成片传 Google Photos 相册「网红」；草稿和插件产物直接删；其余录屏、原片和剪辑素材一律传 Google Drive。
  // drafts/ 下面别的版本自带的 sources/、final/ 跟最外层的一样是原片和成片，不当草稿（两种都套着的看最外面那层）。
  const kindOf = ({ rel }) => {
    const [top, ...rest] = rel.split('/').slice(0, -1);
    if (top === 'final') return 'photos';
    if (top === 'drafts') return { sources: 'drive', final: 'photos' }[rest.find(d => d === 'sources' || d === 'final')] || '';
    return /^project\/(?:.*\/)?[^/]+\.made\//.test(rel) ? '' : 'drive';
  };
  const sendPhotos = videos.filter(f => kindOf(f) === 'photos');
  const sendDrive = videos.filter(f => kindOf(f) === 'drive');

  return { dir, project, key, videos, sendPhotos, sendDrive };
}

async function describe({ dir, project, videos, sendPhotos, sendDrive }) {
  console.log(`「${project}」：${videos.length} 个视频 ${mb(videos.reduce((n, f) => n + f.size, 0))}；成片传 Photos ${sendPhotos.length} 个，素材传 Drive ${sendDrive.length} 个，核验完全部删掉`);
  for (const f of videos) {
    const how = sendPhotos.includes(f) ? '传 Photos 再删' : sendDrive.includes(f) ? '传 Drive 再删' : '直接删（草稿或插件产物）';
    console.log(`  ${how} ${f.rel}（${mb(f.size)}）`);
  }
  // 单项目没有视频时什么都不做，缓存也不动
  if (batch || videos.length) for (const f of await cachedVideos(dir)) console.log(`  直接删（缓存目录） ${f.rel}（${mb(f.size)}）`);
}

async function run() {
  const plans = [];
  for (const dir of dirs) plans.push(await plan(dir));
  if (assertClean) {
    for (const { project, videos } of plans) if (videos.length) blocked(`「${project}」还有本地视频，收摊核验后项目有变化`);
    return;
  }
  for (const p of plans) await describe(p);
  if (dry) return;
  if (!batch && !plans[0].videos.length) { console.log('本地没有视频文件，什么都不做'); return; }
  const needPhotos = plans.some(p => p.sendPhotos.length), needDrive = plans.some(p => p.sendDrive.length);
  if (needPhotos || needDrive) {
    const drive = createDrive({ dir: secretsFor('youtube-client.json', 'drive-token.json') });
    const status = await drive.status().catch(() => ({}));
    if (needPhotos && !status.photos) blocked('Photos 没授权：到 CatBox「设置 › 连接」授权 Google');
    if (needDrive && !status.authorized) blocked('Drive 没授权：到 CatBox「设置 › 连接」授权 Google');
    const photos = needPhotos ? createPhotos({ access: drive.access }) : null;
    for (const { project, key, sendPhotos, sendDrive } of plans) {
      if (sendPhotos.length) {
        const records = readVideoRecords({ project: key || project, kind: 'backup' });
        for (const f of sendPhotos) {
          let saved;
          try {
            saved = await toPhotos({ photos, file: f.file, album: ALBUM, name: `${project}-${f.rel.replaceAll('/', '-')}`, note: `${key || project} ${f.rel}`, records, log: console.log });
          } catch (e) { blocked(`「${project}」${f.rel} 备份到 Photos 失败：${e.message}`); }
          await ingest([photosRecord(key || project, '归档时自动备份成片', saved)]);
          if (saved.status !== 'verified') blocked(`「${project}」${f.rel} 还没核验完，稍后可重试，传过的不会重传`);
        }
      }
      if (sendDrive.length) {
        const folderParts = [...DRIVE_VIDEOS, ...(key ? key.split('/') : [project])];
        let parentId, existing;
        try {
          parentId = await drive.folder(folderParts, { deep: true });
          existing = await drive.files(parentId);
        } catch (e) { blocked(`「${project}」打开 Google Drive 目录失败：${e.message}`); }
        for (const f of sendDrive) {
          let saved;
          try {
            saved = await toDrive({ drive, file: f.file, folder: folderParts, name: f.rel.replaceAll('/', '-'), parentId, existing, log: console.log });
          } catch (e) { blocked(`「${project}」${f.rel} 备份到 Drive 失败：${e.message}`); }
          await ingest([driveRecord(key || project, '归档时自动备份素材', saved)]);
          if (saved.status !== 'verified') blocked(`「${project}」${f.rel} Drive 核验未通过，稍后可重试`);
        }
      }
    }
  }
  // 上传期间有目录、文件或草稿变化时，整批留在本地。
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

async function clean({ dir, project, key, videos, sendPhotos, sendDrive }) {
  const isChild = p => p !== dir && isChat(p);
  // 清理本地前先把定稿文案、字幕与切镜时间点留底进数据库 work_texts
  const texts = await collectWorkTexts(key || project, dir).catch(() => []);
  if (texts.length) await ingest(texts).catch(() => {});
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
  await ingest([{ record_type: 'video_record', project: key || project, kind: 'cleanup', target: 'local', status: 'deleted', message: `归档后删本地视频：${videos.length} 个 ${mb(freed)}，其余留着`, data: { dir, removed: videos.map(f => ({ path: f.rel, size: f.size, photos: sendPhotos.includes(f), drive: sendDrive.includes(f) })) } }]);
  const where = [sendPhotos.length ? `成片在 Google Photos 相册「${ALBUM}」` : '', sendDrive.length ? `素材在 Google Drive「${DRIVE_VIDEOS.join('/')}」` : ''].filter(Boolean).join('，');
  console.log(`删好了：${videos.length} 个视频，腾出 ${mb(freed)}${where ? `；${where}` : ''}`);
}

try { await run(); } catch (e) {
  console.error(e.exitCode === 2 ? `${e.message}；本地未清理` : e.message);
  process.exitCode = dry && !batch && e.exitCode === 2 ? 0 : e.exitCode || 1;
}
