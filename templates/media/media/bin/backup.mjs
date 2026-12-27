#!/usr/bin/env node
// 视频成片传 Google Photos、原片/录屏传 Google Drive，走官方接口（授权在 CatBox「设置 › 连接」，独立运行时用钥匙目录里的谷歌凭据）。做法见 templates/media/skills/backup/SKILL.md。
// 工程、文稿、图片和自媒体数据库随 CatBox 每小时快照走，不在这里传。
//   node bin/backup.mjs status
//       授权了没有（Drive、Photos 各一项）
//   node bin/backup.mjs photos <视频> [--album 相册] [--force] [--project 项目] [--note 一句话]
//       传进 Photos 里这个应用建的相册（默认「网红」），按相册查询或去重写入确认核验。
// 给了 --project 就把结果写进自媒体数据库的备份记录（verified 核验完、uploaded 传了没核验完）；文件名、大小、本地 SHA-256 放在记录的 data 里。
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ingest, readVideoRecords } from '../common/db.mjs';
import { createDrive } from '../common/google-drive.mjs';
import { catboxSettingsUrl, usesCatboxConnections } from '../common/catbox-connections.mjs';
import { ALBUM, createPhotos } from '../manage/google-photos.mjs';
import { findMainRoot, secretsFor } from '../common/paths.mjs';
import { svcPort } from '../lib/portable.mjs';
import { photosRecord, toPhotos } from '../manage/video-backup.mjs';

const projectRoot = findMainRoot();
if (!process.env.CATBOX_CONNECTIONS && existsSync(path.join(projectRoot, '.catbox', 'chat.json'))) process.env.CATBOX_CONNECTIONS = '1';
const keyDir = process.env.CUPCAT_YOUTUBE_DIR || secretsFor('youtube-client.json', 'youtube-token.json', 'drive-token.json');
const authGuide = usesCatboxConnections() ? `到 CatBox「设置 › 连接」授权 Google：${catboxSettingsUrl()}` : `在主 Chrome 里打开 http://127.0.0.1:${svcPort(4319)}/api/drive/auth，点「允许」`;

const [cmd, ...rest] = process.argv.slice(2);
const opts = {}, pos = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a === '--force') opts.force = true;
  else if (a.startsWith('--')) opts[a.slice(2)] = rest[++i] ?? '';
  else pos.push(a);
}
const die = m => { console.error(m); process.exit(1); };
const drive = createDrive({ dir: keyDir });
async function record(rec) {
  if (!opts.project) return;
  await ingest([rec]);
  console.log(`已记进数据库：${opts.project} backup ${rec.target} ${rec.status}`);
}

if (cmd === 'status') {
  const s = await drive.status();
  console.log(JSON.stringify({ drive: s.authorized && !s.error, photos: s.photos && !s.error, error: s.error || '' }));
  if (!s.photos) console.log(`Photos 还没授权：${authGuide}`);
} else if (cmd === 'photos') {
  const [file] = pos;
  if (!file) die('用法：photos <视频> [--album 相册] [--force] [--project 项目] [--note 一句话]');
  const s = await drive.status();
  if (!s.photos) die(`Photos 还没授权：${authGuide}`);
  const records = opts.project ? readVideoRecords({ project: opts.project, kind: 'backup' }) : [];
  const r = await toPhotos({ photos: createPhotos({ access: drive.access }), file, album: opts.album || ALBUM, force: !!opts.force, records, log: m => console.log(m) });
  await record(photosRecord(opts.project, opts.note, r));
  console.log(r.url);
  if (r.status !== 'verified') process.exit(2);
} else die('用法：status | photos <视频>');
