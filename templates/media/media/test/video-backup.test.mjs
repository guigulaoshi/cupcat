// 视频原片传 Photos（manage/video-backup.mjs）：带上相册里的文件名和带 SHA-256 的说明；备份记录进数据库。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toPhotos, photosRecord, toDrive, driveRecord } from '../manage/video-backup.mjs';
import { ingest, readVideoRecords } from '../common/db.mjs';

test('成片传 Photos：相册里的名字和说明照给的来，说明带本地 SHA-256；记录进数据库', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-bk-')), db = path.join(dir, 'db.sqlite3');
  const film = path.join(dir, 'a.mov'); await writeFile(film, Buffer.alloc(800, 3));
  const sha = createHash('sha256').update(Buffer.alloc(800, 3)).digest('hex');
  const got = [];
  const photos = { backup: async (file, opts) => { got.push(opts); return { status: 'verified', ready: true, already: false, album: opts.title, id: 'm1', name: opts.name, size: 800, url: 'https://photos/m1', albumUrl: 'https://photos/album' }; } };
  const r = await toPhotos({ photos, file: film, album: '网红', name: '新品开箱-final-a.mov', note: '新品开箱 final/a.mov' });
  assert.equal(r.sha256, sha);
  assert.deepEqual(got[0], { title: '网红', force: false, name: '新品开箱-final-a.mov', description: `新品开箱 final/a.mov sha256:${sha}` });
  await ingest([photosRecord('新品开箱', '归档', r)], { db });
  const rows = readVideoRecords({ db, project: '新品开箱', kind: 'backup' });
  assert.deepEqual(rows.map(x => [x.target, x.status, x.data.file.name, x.data.file.sha256]), [['photos', 'verified', '新品开箱-final-a.mov', sha]]);
  // 不给名字和说明：用本地文件名，不写说明
  await toPhotos({ photos, file: film, album: '网红' });
  assert.deepEqual(got[1], { title: '网红', force: false, name: 'a.mov' });
});

test('录屏素材传 Drive：按 MD5 和大小核验，同名一致跳过重传，记录进数据库', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-bk-drive-')), db = path.join(dir, 'db.sqlite3');
  const clip = path.join(dir, 'rec.mp4'); const buf = Buffer.alloc(600, 7); await writeFile(clip, buf);
  const md5 = createHash('md5').update(buf).digest('hex');
  let uploads = 0;
  const drive = {
    folder: async () => 'fld1',
    files: async () => [],
    upload: async () => { uploads++; return { id: 'f1', md5, size: 600 }; },
  };
  const r1 = await toDrive({ drive, file: clip, folder: ['网红', '视频素材', '新品开箱'], name: 'sources-rec.mp4' });
  assert.equal(r1.status, 'verified');
  assert.equal(r1.already, false);
  assert.equal(uploads, 1);
  await ingest([driveRecord('新品开箱', '归档素材', r1)], { db });
  const rows = readVideoRecords({ db, project: '新品开箱', kind: 'backup' });
  assert.deepEqual(rows.map(x => [x.target, x.status, x.data.file.name, x.data.file.md5]), [['drive', 'verified', 'sources-rec.mp4', md5]]);
  // 同名且 MD5 与大小一致：跳过重传
  const r2 = await toDrive({ drive, file: clip, folder: ['网红', '视频素材', '新品开箱'], name: 'sources-rec.mp4', parentId: 'fld1', existing: [{ id: 'f1', name: 'sources-rec.mp4', md5Checksum: md5, size: '600' }] });
  assert.equal(r2.status, 'verified');
  assert.equal(r2.already, true);
  assert.equal(uploads, 1);
});
