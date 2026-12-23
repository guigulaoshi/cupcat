import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPhotos } from '../manage/google-photos.mjs';
import { photosRecord, toPhotos } from '../manage/video-backup.mjs';
import { createDrive } from '../common/google-drive.mjs';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

// 假的 Photos：记下收到的每一块，相册和条目放在内存里
function fakePhotos({ processing = 0 } = {}) {
  const albums = [], items = [], chunks = [];
  let left = processing, upload = null;
  const fetch = async (url, init = {}) => {
    const u = new URL(url), h = init.headers || {};
    if (u.pathname === '/v1/albums' && init.method === 'POST') { const a = { id: `a${albums.length + 1}`, title: JSON.parse(init.body).album.title, productUrl: 'https://photos/album' }; albums.push(a); return json(a); }
    if (u.pathname === '/v1/albums') { assert.equal(u.searchParams.get('excludeNonAppCreatedData'), 'true'); return json({ albums }); }
    if (u.pathname === '/v1/uploads') { assert.equal(h['X-Goog-Upload-Protocol'], 'resumable'); upload = { size: Number(h['X-Goog-Upload-Raw-Size']), got: [] }; return new Response('', { headers: { 'x-goog-upload-url': 'https://up/session', 'x-goog-upload-chunk-granularity': '4' } }); }
    if (url === 'https://up/session') { chunks.push({ cmd: h['X-Goog-Upload-Command'], offset: Number(h['X-Goog-Upload-Offset']), len: init.body.length }); upload.got.push(Buffer.from(init.body)); return new Response(h['X-Goog-Upload-Command'].includes('finalize') ? 'TOKEN' : ''); }
    if (u.pathname === '/v1/mediaItems:batchCreate') {
      const b = JSON.parse(init.body), n = b.newMediaItems[0];
      assert.equal(n.simpleMediaItem.uploadToken, 'TOKEN');
      const it = { id: `m${items.length + 1}`, filename: n.simpleMediaItem.fileName, description: n.description, productUrl: 'https://photos/item', albumId: b.albumId, mediaMetadata: { video: { status: 'PROCESSING' } } };
      items.push(it); return json({ newMediaItemResults: [{ status: { message: 'Success' }, mediaItem: it }] });
    }
    if (u.pathname === '/v1/mediaItems:search') {
      const b = JSON.parse(init.body);
      for (const it of items) if (left-- <= 0) it.mediaMetadata.video.status = 'READY';
      return json({ mediaItems: items.filter(i => i.albumId === b.albumId) });
    }
    throw new Error(`没想到的请求 ${url}`);
  };
  return { fetch, albums, items, chunks, body: () => Buffer.concat(upload.got) };
}

test('Photos：分块传进应用自己建的相册，相册里看到了就算核验完（不等转码）；再传同名的不重传', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-'));
  const file = path.join(dir, '成片.mp4'), data = Buffer.from('0123456789abcdefghij');
  await writeFile(file, data);
  const fake = fakePhotos({ processing: 2 });
  const p = createPhotos({ access: async () => 'x', fetch: fake.fetch, chunk: 8, wait: async () => {} });
  const r = await p.backup(file, { title: '网红成片' });
  assert.equal(r.status, 'verified');
  assert.equal(r.ready, true);
  assert.equal(fake.albums.length, 1);
  assert.deepEqual(fake.chunks.map(c => [c.cmd, c.offset, c.len]), [['upload', 0, 8], ['upload', 8, 8], ['upload, finalize', 16, 4]]);
  assert.deepEqual(fake.body(), data);
  const again = await p.backup(file, { title: '网红成片' });
  assert.equal(again.already, true);
  assert.equal(fake.items.length, 1);
  assert.equal(fake.albums.length, 1);
});

test('Photos：能指定相册里的文件名；给了说明的，同名还得说明一样才算传过（不同视频的原片可能同名）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-'));
  const file = path.join(dir, 'a.mov'); await writeFile(file, Buffer.from('x'));
  const fake = fakePhotos();
  const p = createPhotos({ access: async () => 'x', fetch: fake.fetch, chunk: 8, wait: async () => {} });
  const one = await p.backup(file, { name: '新品开箱-sources-a.mov', description: '新品开箱 sources/a.mov sha256:1' });
  assert.equal(one.name, '新品开箱-sources-a.mov');
  assert.equal(fake.items[0].filename, '新品开箱-sources-a.mov');
  assert.equal((await p.backup(file, { name: '新品开箱-sources-a.mov', description: '新品开箱 sources/a.mov sha256:1' })).already, true);
  const other = await p.backup(file, { name: '新品开箱-sources-a.mov', description: '新品开箱 sources/a.mov sha256:2' });
  assert.equal(other.already, false, '同名不同内容：再传一个');
  assert.equal(fake.items.length, 2);
});

test('Photos：原片曾用短文件名传过，按长文件名再传时 Google Photos 去重返回旧短文件名也能核验通过；同 64 位 sha256 提前跳过', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-dedup-'));
  const file = path.join(dir, 'clip.mov');
  await writeFile(file, Buffer.from('same-video-bytes'));
  const sha = 'a'.repeat(64);
  const albums = [{ id: 'a1', title: '网红', productUrl: 'https://photos/album' }];
  // 模拟相册里已有一条之前用短文件名 clip.mov 传过的记录
  const items = [{ id: 'm_old', filename: 'clip.mov', description: '旧说明', productUrl: 'https://photos/old', albumId: 'a1', mediaMetadata: { video: { status: 'READY' } } }];
  let uploads = 0;
  const fetch = async (url, init = {}) => {
    const u = new URL(url), h = init.headers || {};
    if (u.pathname === '/v1/albums') return json({ albums });
    if (u.pathname === '/v1/uploads') { uploads++; return new Response('', { headers: { 'x-goog-upload-url': 'https://up/s', 'x-goog-upload-chunk-granularity': '4' } }); }
    if (url === 'https://up/s') return new Response(h['X-Goog-Upload-Command'].includes('finalize') ? 'TOK' : '');
    if (u.pathname === '/v1/mediaItems:batchCreate') {
      // Google Photos 按内容去重返回旧条目的 id 与短文件名 clip.mov
      return json({ newMediaItemResults: [{ status: { message: 'Success' }, mediaItem: items[0] }] });
    }
    if (u.pathname === '/v1/mediaItems:search') return json({ mediaItems: items });
    throw new Error(`没想到的请求 ${url}`);
  };
  const p = createPhotos({ access: async () => 'x', fetch, chunk: 8, wait: async () => {} });
  const r = await p.backup(file, { name: '示例视频-sources-clip.mov', description: `示例视频 sources/clip.mov sha256:${sha}` });
  assert.equal(r.status, 'verified');
  assert.equal(r.ready, true);
  assert.equal(r.deduped, true);
  assert.equal(r.name, 'clip.mov');
  assert.equal(r.id, 'm_old');
  assert.equal(uploads, 1);

  // 若旧条目说明里已带同一 64 位 sha256，再次用新名字传会直接命中 already，不再上传
  items[0].description = `示例视频 sources/clip.mov sha256:${sha}`;
  const again = await p.backup(file, { name: '另一个名字.mov', description: `另一个项目 sources/clip.mov sha256:${sha}` });
  assert.equal(again.status, 'verified');
  assert.equal(again.already, true);
  assert.equal(uploads, 1);
});

test('Photos：谷歌还在转码也算传好了；相册里看不到、或者谷歌报处理失败，才算没核验完', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-'));
  const file = path.join(dir, 'a.mp4');
  await writeFile(file, 'abc');
  const fake = fakePhotos({ processing: 1e9 });
  const r = await createPhotos({ access: async () => 'x', fetch: fake.fetch, wait: async () => {} }).backup(file, { limit: -1 });
  assert.equal(r.status, 'verified');
  fake.items[0].mediaMetadata.video.status = 'FAILED';
  const bad = await createPhotos({ access: async () => 'x', fetch: fake.fetch, wait: async () => {} }).backup(file, { limit: -1 });
  assert.equal(bad.status, 'uploaded');
  assert.match(bad.error, /失败/);
});

test('Photos：相册写入成功但读不到手机去重条目时，用写入确认完成核验；再次备份复用确认', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-hidden-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, '原片.mp4');
  await writeFile(file, '视频');
  const fake = fakePhotos(), waits = [], queries = [];
  let itemStatus = 404;
  const fetch = async (url, init = {}) => {
    if (url.endsWith('/mediaItems:batchCreate')) {
      const { albumId, newMediaItems } = JSON.parse(init.body);
      assert.equal(albumId, 'a1');
      assert.equal(newMediaItems[0].simpleMediaItem.uploadToken, 'TOKEN');
      return json({ newMediaItemResults: [{ uploadToken: 'TOKEN', status: { message: 'Success' }, mediaItem: { id: 'old', filename: '原片.mp4', productUrl: 'https://photos/old' } }] });
    }
    if (url.endsWith('/mediaItems/old')) {
      queries.push(url);
      return json({ error: { status: itemStatus === 404 ? 'NOT_FOUND' : 'PERMISSION_DENIED' } }, itemStatus);
    }
    return fake.fetch(url, init);
  };
  const photos = createPhotos({ access: async () => 'x', fetch, wait: async ms => { waits.push(ms); assert.fail('去重条目不应反复轮询'); } });
  const options = { photos, file, album: '备份', name: '项目-sources-原片.mp4' };
  const first = await toPhotos(options);
  assert.equal(first.status, 'verified');
  assert.equal(first.deduped, true);
  assert.equal(first.verification, 'batch_create');
  assert.equal(first.name, '原片.mp4');
  const rec = photosRecord('项目', '归档', first);
  assert.equal(rec.data.album_id, 'a1');
  assert.equal(rec.data.verification, 'batch_create');
  assert.match(rec.message, /去重/);
  const again = await toPhotos({ ...options, records: [rec] });
  assert.equal(again.status, 'verified');
  assert.equal(again.already, true);
  assert.equal(fake.chunks.length, 1);
  assert.equal(queries.length, 2);
  assert.deepEqual(waits, []);
  itemStatus = 403;
  await writeFile(file, '改过的视频');
  const changed = await toPhotos({ ...options, records: [rec] });
  assert.equal(changed.already, false);
  assert.equal(changed.verification, 'batch_create');
  assert.equal(fake.chunks.length, 2);
});

test('Photos：缺少有效写入确认、明确失败或查询限流都不能放行待清理文件', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'photos-unverified-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, '原片.mov');
  await writeFile(file, '视频');
  const item = { id: 'old', filename: '原片.mov' };
  const permission = { error: { status: 'PERMISSION_DENIED' } };
  const verify = async ({ response = { mediaItem: item }, lookup = permission, httpStatus = 403 }) => {
    const fake = fakePhotos();
    const fetch = async (url, init) => {
      if (url.endsWith('/mediaItems:batchCreate')) return json({ newMediaItemResults: [response] });
      if (url.endsWith('/mediaItems/old')) return json(lookup, httpStatus);
      return fake.fetch(url, init);
    };
    return createPhotos({ access: async () => 'x', fetch }).backup(file, { name: '项目-原片.mov', limit: -1 });
  };
  await assert.rejects(verify({ response: { status: { code: 7 }, mediaItem: item } }), /没确认写入/);
  await assert.rejects(verify({ response: { mediaItem: { ...item, id: '' } } }), /没确认写入/);
  await assert.rejects(verify({ response: { uploadToken: 'different', mediaItem: item } }), /没确认写入/);
  await assert.rejects(verify({ lookup: { error: { status: 'PERMISSION_DENIED', errors: [{ reason: 'rateLimitExceeded' }] } } }), /接口出错/);
  assert.equal((await verify({ lookup: {}, httpStatus: 404 })).status, 'uploaded');
  assert.equal((await verify({ lookup: item, httpStatus: 200 })).status, 'uploaded', '全图库能读取也不能证明它在相册里');
  const bad = { ...item, mediaMetadata: { video: { status: 'FAILED' } } };
  assert.equal((await verify({ response: { mediaItem: bad } })).status, 'uploaded');
  assert.equal((await verify({ lookup: bad, httpStatus: 200 })).status, 'uploaded');
  assert.equal((await verify({ response: { mediaItem: { ...item, filename: '项目-原片.mov' } } })).status, 'uploaded', '普通上传仍要在相册查到');
});

test('Drive：大文件分块传，每块带 Content-Range，中间回 308', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'drive-'));
  await writeFile(path.join(dir, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'c' } }));
  await writeFile(path.join(dir, 'drive-token.json'), JSON.stringify({ refresh_token: 'r', access_token: 'a', expires_at: Date.now() + 3600e3, scope: 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/photoslibrary.appendonly https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata' }));
  const big = path.join(dir, 'big.bin'), size = 32 * 1024 * 1024 + 10;
  await writeFile(big, Buffer.alloc(size, 7));
  const ranges = [];
  const fetch = async (url, init = {}) => {
    if (url.includes('uploadType=resumable')) return new Response('', { headers: { location: 'https://up/drive' } });
    if (url.includes('/files?')) return json({ files: [] });
    if (url === 'https://up/drive') {
      const r = init.headers['Content-Range']; ranges.push(r);
      const end = Number(/-(\d+)\//.exec(r)[1]);
      return end + 1 < size ? new Response('', { status: 308, headers: { range: `bytes=0-${end}` } }) : json({ id: 'f', md5Checksum: 'm', size: String(size) });
    }
    throw new Error(`没想到的请求 ${url}`);
  };
  const d = createDrive({ dir, fetch });
  assert.equal((await d.status()).photos, true);
  const r = await d.upload(big, 'p');
  assert.equal(r.size, size);
  assert.deepEqual(ranges, [`bytes 0-${32 * 1024 * 1024 - 1}/${size}`, `bytes ${32 * 1024 * 1024}-${size - 1}/${size}`]);
});

test('Drive：CatBox 里从平台取令牌和连接状态', async t => {
  const before = process.env.CATBOX_CONNECTIONS;
  process.env.CATBOX_CONNECTIONS = '1';
  t.after(() => { if (before == null) delete process.env.CATBOX_CONNECTIONS; else process.env.CATBOX_CONNECTIONS = before; });
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    if (String(url).includes('/api/connections/token?')) return json({ access_token: 'platform-token', expires_at: Date.now() + 3600000 });
    if (String(url).includes('/api/connections')) return json({ list: [{ id: 'google', connected: true, client: true, scopes: ['drive', 'photos'] }] });
    throw new Error(`没想到的请求 ${url}`);
  };
  const d = createDrive({ dir: '/missing/local/google-keys', fetch });
  assert.deepEqual(await d.status(), { client: true, authorized: true, photos: true, error: '' });
  assert.equal(await d.access(['photos']), 'platform-token');
  assert.ok(calls.every(x => x.headers['X-Catbox'] === '1'));
  assert.match(calls.at(-1).url, /scopes=photos/);
});

test('Drive：平台连接按范围分行（google:drive / google:photos）也认得', async t => {
  const before = process.env.CATBOX_CONNECTIONS;
  process.env.CATBOX_CONNECTIONS = '1';
  t.after(() => { if (before == null) delete process.env.CATBOX_CONNECTIONS; else process.env.CATBOX_CONNECTIONS = before; });
  const list = [
    { id: 'google:drive', kind: 'google', scope: 'drive', connected: true, client: true, error: '' },
    { id: 'google:photos', kind: 'google', scope: 'photos', connected: false, client: true, error: '' },
    { id: 'google:youtube', kind: 'google', scope: 'youtube', connected: true, client: true, error: '' },
  ];
  const fetch = async url => (String(url).includes('/api/connections') ? json({ list }) : (() => { throw new Error(String(url)); })());
  const d = createDrive({ dir: '/missing/local/google-keys', fetch });
  assert.deepEqual(await d.status(), { client: true, authorized: true, photos: false, error: '' });
  const { googleScope } = await import('../common/catbox-connections.mjs');
  assert.deepEqual(googleScope(list, 'youtube'), { client: true, connected: true, error: '' });
  assert.deepEqual(googleScope([{ id: 'google', connected: true, client: true, scopes: ['drive'] }], 'photos'), { client: true, connected: false, error: '' });
  assert.equal(googleScope([], 'drive'), null);
});

test('manage/part：脱离 CatBox 独立运行时 /api/connections 返回空列表而非 404', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../manage/part.mjs', import.meta.url), 'utf8');
  assert.match(src, /url\.pathname === '\/api\/connections'\)\s*\{\s*if \(!usesCatboxConnections\(\)\) \{ send\(200, \{ list: \[\], standalone: true \}\); return true; \}/);
});

test('Photos：传到一半断线、问进度也断着，等一会儿接着传；连断太多次才放弃', async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'photos-')), 'a.mov'), data = Buffer.from('0123456789abcdefghij');
  await writeFile(file, data);
  // cuts：按顺序让哪几次请求断（up 传、query 问）
  const go = async cuts => {
    const fake = fakePhotos(), waits = []; let sent = 0;
    const fetch = async (url, init = {}) => {
      if (url !== 'https://up/session') return fake.fetch(url, init);
      const query = init.headers['X-Goog-Upload-Command'] === 'query';
      if (cuts[0] === (query ? 'query' : 'up')) { cuts.shift(); throw new TypeError('fetch failed'); }
      if (query) return new Response('', { headers: { 'x-goog-upload-size-received': String(sent) } });
      sent += init.body.length;
      return fake.fetch(url, init);
    };
    const r = await createPhotos({ access: async () => 'x', fetch, chunk: 8, wait: async ms => { waits.push(ms); } }).backup(file, {});
    return { r, body: fake.body(), waits };
  };
  for (const cuts of [['up', 'query'], ['up', 'up'], ['up', 'query', 'up', 'query', 'up']]) {
    const { r, body, waits } = await go([...cuts]);
    assert.equal(r.status, 'verified', cuts.join()); assert.deepEqual(body, data); assert.ok(waits.length);
  }
  await assert.rejects(go(['up', 'up', 'up', 'up']), /fetch failed/);
});
