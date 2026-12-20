// 视频原片备份到 Google Photos 的做法（命令行入口是 bin/backup.mjs photos、归档用 bin/archive-video.mjs）：交给 google-photos.mjs 传进应用建的相册，
// 相册里看得到、谷歌没报失败就算核验完。视频以外的工程、文稿、图片随 CatBox 每小时快照走，这里不管。
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';

export const hash = (file, algo) => new Promise((resolve, reject) => { const h = createHash(algo); createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex'))); });

// 一个视频传进 Photos 相册。name 是相册里的文件名（默认本地文件名）；note 给了就和 SHA-256 一起写进相册条目的说明，同名不同内容的不会被当成已经传过。
// 返回 google-photos.mjs 的结果加上本地路径和 SHA-256
export async function toPhotos({ photos, file, album, name = '', note = '', force = false, log = () => {} }) {
  const abs = path.resolve(file), sha256 = await hash(abs, 'sha256');
  const as = name || path.basename(abs), description = note ? `${note} sha256:${sha256}` : '';
  log(`传 ${as} → Photos 相册「${album}」`);
  const r = await photos.backup(abs, { title: album, force, name: as, ...(description ? { description } : {}) });
  log(`${r.already ? '相册里已经有这一个，没再传。' : '传好了。'}${r.ready ? (r.processing ? '相册里看得到了（谷歌还在转码，不用等）。' : '相册里看得到了。') : `还没核验完：${r.error}`}`);
  return { ...r, source: abs, sha256 };
}

// 备份记录（自媒体数据库 work_log，kind=backup，target=photos）
export const photosRecord = (project, note, r) => ({ record_type: 'video_record', project, kind: 'backup', target: 'photos', status: r.status, url: r.albumUrl, message: note,
  data: { album: r.album, media_item_id: r.id, file: { name: r.name, source: r.source, size: r.size, sha256: r.sha256 }, already: r.already, error: r.error || undefined } });
