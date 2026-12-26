// 视频备份（命令行入口是 bin/backup.mjs photos、归档用 bin/archive-video.mjs）：
// - 成片（final/）传 Google Photos 相册；
// - 录屏与其他剪辑视频素材传 Google Drive（按 MD5 与大小核验）；
// - 视频以外的工程、文稿、图片随 CatBox 每小时快照走。
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

export const DRIVE_VIDEOS = ['网红', '视频素材'];

export const hash = (file, algo) => new Promise((resolve, reject) => { const h = createHash(algo); createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex'))); });

// 一个视频传进 Photos 相册。name 是相册里的文件名（默认本地文件名）；note 给了就和 SHA-256 一起写进相册条目的说明，同名不同内容的不会被当成已经传过。
// 返回 google-photos.mjs 的结果加上本地路径和 SHA-256
export async function toPhotos({ photos, file, album, name = '', note = '', force = false, records = [], log = () => {} }) {
  const abs = path.resolve(file), sha256 = await hash(abs, 'sha256');
  const as = name || path.basename(abs), description = note ? `${note} sha256:${sha256}` : '';
  const receipts = records.filter(r => r.kind === 'backup' && r.target === 'photos' && r.status === 'verified' &&
    r.data?.verification === 'batch_create' && r.data.file?.sha256 === sha256).map(({ data }) => ({
    albumId: data.album_id, item: { id: data.media_item_id, filename: data.file.name, productUrl: data.media_item_url },
  })).reverse();
  log(`备份 ${as} → Photos 相册「${album}」`);
  const r = await photos.backup(abs, { title: album, force, name: as, ...(description ? { description } : {}), ...(receipts.length ? { receipts } : {}) });
  if (r.verification === 'batch_create') log(`${r.already ? '复用已记录的相册写入确认。' : 'Google Photos 去重并确认已写入相册。'}当前授权无法读取该条目。`);
  else log(`${r.already ? '相册里已经有这一个，没再传。' : '传好了。'}${r.ready ? (r.processing ? '相册里看得到了（谷歌还在转码，不用等）。' : '相册里看得到了。') : `还没核验完：${r.error}`}`);
  return { ...r, source: abs, sha256 };
}

// 备份记录（自媒体数据库 work_log，kind=backup，target=photos）
export const photosRecord = (project, note, r) => ({ record_type: 'video_record', project, kind: 'backup', target: 'photos', status: r.status, url: r.albumUrl,
  message: [note, r.verification === 'batch_create' ? '去重后由 Google Photos 确认写入相册，当前授权无法读取条目' : r.deduped ? 'Google Photos 去重复用原条目，已在相册核验' : ''].filter(Boolean).join('；'),
  data: { album: r.album, album_id: r.albumId, media_item_id: r.id, media_item_url: r.url, file: { name: r.name, source: r.source, size: r.size, sha256: r.sha256 },
    already: r.already, deduped: r.deduped || undefined, verification: r.verification, error: r.error || undefined } });

// 一个视频素材传进 Google Drive 文件夹（按 MD5 与大小核验）。同名里 MD5 和大小都一致的直接复用；
// 名字被别的内容占着就新建一份、名字带短哈希，不覆盖旧文件。传完的补进 existing，同一批后面的看得到。
export async function toDrive({ drive, file, folder, name = '', parentId = '', existing = null, log = () => {} }) {
  const abs = path.resolve(file), size = (await stat(abs)).size, md5 = await hash(abs, 'md5');
  const as = name || path.basename(abs), folderPath = folder.join('/');
  const pid = parentId || await drive.folder(folder, { deep: true });
  const folderUrl = `https://drive.google.com/drive/folders/${pid}`;
  const list = existing || await drive.files(pid);
  const ext = path.extname(as), base = as.slice(0, as.length - ext.length);
  let to = as, same;
  for (let i = 0; ; i++) {
    if (i) to = `${base}-${md5.slice(0, 8)}${i > 1 ? `-${i}` : ''}${ext}`;
    const named = list.filter(f => f.name === to);
    same = named.find(f => f.md5Checksum === md5 && Number(f.size) === size);
    if (same || !named.length) break;
  }
  log(`备份 ${to} → Google Drive「${folderPath}」`);
  if (same) {
    log('Drive 里已经有这一个且校验一致，没再传。');
    return { status: 'verified', already: true, id: same.id, name: to, size, md5, folder: folderPath, folderId: pid, folderUrl, source: abs };
  }
  const up = await drive.upload(abs, pid, to);
  list.push({ id: up.id, name: to, md5Checksum: up.md5, size: String(up.size) });
  const ok = up.md5 === md5 && Number(up.size) === size;
  const error = ok ? '' : `MD5 或大小校验不一致（本地 ${size}/${md5}，远端 ${up.size}/${up.md5}）`;
  log(ok ? '传好了，MD5 和大小校验通过。' : `还没核验完：${error}`);
  return { status: ok ? 'verified' : 'uploaded', already: false, id: up.id, name: to, size, md5, folder: folderPath, folderId: pid, folderUrl, source: abs, ...(error ? { error } : {}) };
}

// 备份记录（自媒体数据库 work_log，kind=backup，target=drive）
export const driveRecord = (project, note, r) => ({ record_type: 'video_record', project, kind: 'backup', target: 'drive', status: r.status, url: r.folderUrl,
  message: note,
  data: { folder: r.folder, folder_id: r.folderId, file_id: r.id, file: { name: r.name, source: r.source, size: r.size, md5: r.md5 },
    already: r.already, error: r.error || undefined } });
