// 视频归档前清理（bin/archive-video.mjs）：只把 final/ 成片传 Photos，录屏与其他非草稿视频素材传 Drive；没核验完就一个都不删；只删视频文件，工程、文稿、图片留着；--dry 只列不动。
// 用临时主目录、临时钥匙目录（没有 Google 授权）和临时库，不碰真数据、不连网。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'archive-video.mjs');
const run = (args, env) => new Promise(resolve => execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env } }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'archive-video-')), main = path.join(top, 'main'), video = path.join(top, '新品开箱');
  t.after(() => rm(top, { recursive: true, force: true }));
  await mkdir(path.join(main, '.local', 'media'), { recursive: true });
  for (const d of ['sources', 'final', 'drafts', 'project', '.catbox']) await mkdir(path.join(video, d), { recursive: true });
  await writeFile(path.join(video, 'sources', '口播.mov'), 'x'.repeat(1000));
  await writeFile(path.join(video, 'sources', '截图.png'), 'p');
  await writeFile(path.join(video, 'final', '新品开箱.mp4'), 'y'.repeat(500));
  await writeFile(path.join(video, 'drafts', '试渲染.mp4'), 'z');
  await writeFile(path.join(video, 'project', '剪辑.otio'), '{}');
  await writeFile(path.join(video, '.catbox', 'chat.json'), '{"name":"新品开箱"}');
  const db = path.join(top, 'db.sqlite3');
  const env = { CUPCAT_MAIN_ROOT: main, CUPCAT_SECRETS: path.join(top, 'secrets'), INTERACTION_STORE_DB: db, CATBOX_CONNECTIONS: '0', CATBOX_CHAT_NAME: '新品开箱' };
  return { video, db, env };
}

test('归档前清理：成片传 Photos，录屏/素材传 Drive，草稿直接删；未授权时本地一个都不删', async t => {
  const { video, env } = await setup(t);
  const dry = await run([video, '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /成片传 Photos 1 个，素材传 Drive 1 个/);
  assert.match(dry.out, /传 Drive 再删 sources\/口播\.mov/);
  assert.match(dry.out, /传 Photos 再删 final\/新品开箱\.mp4/);
  assert.match(dry.out, /直接删（草稿或插件产物） drafts\/试渲染\.mp4/);
  assert.doesNotMatch(dry.out, /截图\.png|剪辑\.otio/);
  const real = await run([video], env);
  assert.equal(real.code, 2, real.out);
  for (const f of ['sources/口播.mov', 'final/新品开箱.mp4', 'drafts/试渲染.mp4', 'project/剪辑.otio']) assert.ok(existsSync(path.join(video, f)), `${f} 不该删`);
});

test('归档前清理：只有素材没有成片时，检查 Drive 授权且绝不传 Photos', async t => {
  const { video, env } = await setup(t);
  await rm(path.join(video, 'final', '新品开箱.mp4'));
  const dry = await run([video, '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /成片传 Photos 0 个，素材传 Drive 1 个/);
  assert.match(dry.out, /传 Drive 再删 sources\/口播\.mov/);
  const real = await run([video], env);
  assert.equal(real.code, 2, real.out);
  assert.match(real.out, /Drive 没授权/);
  assert.ok(existsSync(path.join(video, 'sources', '口播.mov')));
});

// 目录在自媒体主目录的 videos/ 下：按完整路径认记录
async function inMain(t, rels) {
  const top = await mkdtemp(path.join(tmpdir(), 'archive-nested-')), videos = path.join(top, 'videos'), db = path.join(top, 'db.sqlite3');
  t.after(() => rm(top, { recursive: true, force: true }));
  for (const rel of rels) {
    const dir = path.join(videos, rel);
    for (const d of ['sources', 'final', 'drafts', 'project', '.catbox']) await mkdir(path.join(dir, d), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ name: path.basename(rel) }));
    await writeFile(path.join(dir, 'final', '成片.mp4'), 'y');
  }
  const env = { CUPCAT_MAIN_ROOT: top, CUPCAT_SECRETS: path.join(top, 'secrets'), INTERACTION_STORE_DB: db, CATBOX_CONNECTIONS: '0', CATBOX_CHAT_NAME: '' };
  return { videos, env };
}

test('归档上级视频：下级视频各自归档，原片、成片、缓存、空目录都不碰，--dry 里也不出现', async t => {
  const { videos, env } = await inMain(t, ['合集', '合集/上篇', '合集/上篇/修订']);
  const child = path.join(videos, '合集/上篇'), grand = path.join(child, '修订');
  await rm(path.join(videos, '合集/final/成片.mp4'));
  await writeFile(path.join(videos, '合集/drafts/试.mp4'), 'z');
  await mkdir(path.join(child, 'cache'));
  await writeFile(path.join(child, 'cache/中间.bin'), 'c');
  for (const d of [child, grand]) await writeFile(path.join(d, 'sources/原片.mov'), 'x');
  const dry = await run([path.join(videos, '合集'), '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.doesNotMatch(dry.out, /上篇|修订/);
  const real = await run([path.join(videos, '合集')], env);
  assert.equal(real.code, 0, real.out);
  assert.ok(!existsSync(path.join(videos, '合集/drafts/试.mp4')));
  for (const d of [child, grand]) for (const f of ['sources/原片.mov', 'final/成片.mp4', 'drafts']) assert.ok(existsSync(path.join(d, f)), `${d}/${f} 不该删`);
  assert.ok(existsSync(path.join(child, 'cache/中间.bin')));
});

test('归档前清理：没有视频文件就什么都不做', async t => {
  const { video, env } = await setup(t);
  for (const f of ['sources/口播.mov', 'final/新品开箱.mp4', 'drafts/试渲染.mp4']) await rm(path.join(video, f));
  const r = await run([video], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /没有视频文件/);
  assert.ok(existsSync(path.join(video, 'sources', '截图.png')));
});

test('归档前清理：放在别处的视频素材传 Drive 不传 Photos；插件产物直接删', async t => {
  const { video, env } = await setup(t);
  for (const d of ['素材', 'project/剪辑.made']) await mkdir(path.join(video, d), { recursive: true });
  await writeFile(path.join(video, '素材', '唯一.mov'), 'q');
  await writeFile(path.join(video, 'project', '剪辑.made', '抠像.mov'), 'q');
  const dry = await run([video, '--dry'], env);
  assert.match(dry.out, /传 Drive 再删 素材\/唯一\.mov/);
  assert.match(dry.out, /直接删（草稿或插件产物） project\/剪辑\.made\/抠像\.mov/);
  await rm(path.join(video, 'sources', '口播.mov')); await rm(path.join(video, 'final', '新品开箱.mp4'));
  assert.equal((await run([video], env)).code, 2, '没传成就不删');
  assert.ok(existsSync(path.join(video, '素材', '唯一.mov')));
});

test('归档前清理：有没保存的录音草稿就停下，一个都不删；保存过的不拦', async t => {
  const { video, env } = await setup(t);
  await rm(path.join(video, 'sources', '口播.mov')); await rm(path.join(video, 'final', '新品开箱.mp4'));
  const s = path.join(video, 'project', '.cache', 'recording', 'sessions', 'abcdefgh-12345678');
  await mkdir(s, { recursive: true });
  await writeFile(path.join(s, 'session.json'), JSON.stringify({ id: 'x', name: '旁白' }));
  await writeFile(path.join(s, '0000000000.chunk'), 'x');
  const stop = await run([video], env);
  assert.equal(stop.code, 2, stop.out); assert.match(stop.out, /旁白/);
  assert.ok(existsSync(path.join(s, '0000000000.chunk'))); assert.ok(existsSync(path.join(video, 'drafts', '试渲染.mp4')));
  await writeFile(path.join(s, 'session.json'), JSON.stringify({ id: 'x', name: '旁白', finished: true }));
  assert.equal((await run([video], env)).code, 0);
  assert.ok(!existsSync(path.join(video, 'drafts', '试渲染.mp4')));
});

test('批量收摊：下级未核验或有未保存录音时，整批视频和缓存都保留', async t => {
  const { videos, env } = await inMain(t, ['合辑', '合辑/分集']);
  const parent = path.join(videos, '合辑'), child = path.join(parent, '分集');
  const render = path.join(parent, 'drafts', '预览.mp4');
  await rm(path.join(parent, 'final', '成片.mp4'));
  await writeFile(render, '可以重做');
  await mkdir(path.join(parent, '.cache'));
  const batch = ['--batch', parent, child];
  const result = await run(batch, env);
  assert.equal(result.code, 2, result.out);
  assert.match(result.out, /Photos 没授权/);
  assert.ok(existsSync(render));
  assert.ok(existsSync(path.join(parent, '.cache')));
  assert.ok(existsSync(path.join(child, 'final', '成片.mp4')));
  const draft = path.join(child, 'project/.cache/recording/sessions/pending');
  await mkdir(draft, { recursive: true });
  await writeFile(path.join(draft, 'session.json'), '{"name":"尚未结束的录音"}');
  const blocked = await run(batch, env);
  assert.equal(blocked.code, 2, blocked.out);
  assert.match(blocked.out, /分集.*尚未结束的录音/);
  assert.ok(existsSync(render));
  assert.ok(existsSync(draft));
});

// 假的 Google：换掉命令进程里的 fetch，Drive、Photos 收到的文件记在一个 JSON 里，跨进程接着用；不连网
const FAKE_GOOGLE = `
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const at = process.env.FAKE_GOOGLE, read = () => existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : { drive: [], photos: [], patched: 0, puts: 0 };
const save = s => writeFileSync(at, JSON.stringify(s)), json = (b, h = {}) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json', ...h } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input)), s = read(), method = init.method || 'GET';
  if (url.hostname === 'photoslibrary.googleapis.com') {
    if (url.pathname.endsWith('/albums')) return json(method === 'POST' ? { id: 'album', title: '网红' } : { albums: [{ id: 'album', title: '网红' }] });
    if (url.pathname.endsWith('/uploads')) return new Response('', { headers: { 'x-goog-upload-url': 'https://up.test/photos' } });
    if (url.pathname.endsWith('mediaItems:search')) return json({ mediaItems: s.photos });
    if (url.pathname.endsWith('mediaItems:batchCreate')) {
      const one = JSON.parse(init.body).newMediaItems[0], item = { id: 'm' + s.photos.length, filename: one.simpleMediaItem.fileName, description: one.description, productUrl: 'https://photos.test/m', mediaMetadata: { video: { status: 'READY' } } };
      s.photos.push(item); save(s);
      return json({ newMediaItemResults: [{ status: { message: 'Success' }, mediaItem: item }] });
    }
  }
  if (url.href === 'https://up.test/photos') return new Response('token');
  if (url.hostname === 'up.test') {
    if (++s.puts === Number(process.env.FAKE_FAIL_PUT)) { save(s); return new Response('', { status: 403 }); }
    const buf = Buffer.from(init.body), info = { md5Checksum: createHash('md5').update(buf).digest('hex'), size: String(buf.length) };
    const id = url.searchParams.get('id'), old = s.drive.find(f => f.id === id);
    if (old) { Object.assign(old, info); s.patched++; } else s.drive.push({ id: 'd' + s.drive.length, name: url.searchParams.get('name'), ...info });
    save(s);
    return json(old || s.drive.at(-1));
  }
  if (url.pathname.startsWith('/upload/')) {
    const q = method === 'PATCH' ? { id: url.pathname.split('/').at(-1) } : { name: JSON.parse(init.body).name };
    return new Response('', { headers: { location: 'https://up.test/drive?' + new URLSearchParams(q) } });
  }
  if (method === 'POST') return json({ id: 'folder' });
  return json({ files: url.searchParams.get('q').includes("mimeType != ") ? s.drive : [{ id: 'folder' }] });
};`;
async function withGoogle(top, env) {
  const hook = path.join(top, 'fake-google.mjs'), state = path.join(top, 'google.json');
  await writeFile(hook, FAKE_GOOGLE);
  await mkdir(env.CUPCAT_SECRETS, { recursive: true });
  await writeFile(path.join(env.CUPCAT_SECRETS, 'drive-token.json'), JSON.stringify({ refresh_token: 'r', access_token: 'a', expires_at: Date.now() + 3600e3,
    scope: 'https://www.googleapis.com/auth/photoslibrary.appendonly https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata' }));
  return { env: { ...env, FAKE_GOOGLE: state, NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` }, google: async () => JSON.parse(await readFile(state, 'utf8')) };
}

test('归档撞名：拼出来同名的两份原片都留在 Drive，传到一半断了重跑也不盖、不重传', async t => {
  const { video, env: base } = await setup(t), { env, google } = await withGoogle(path.dirname(video), base);
  await rm(path.join(video, 'sources', '口播.mov')); await rm(path.join(video, 'final', '新品开箱.mp4'));
  await mkdir(path.join(video, 'sources', '手机'));
  const files = [path.join(video, 'sources', '手机', 'a.mov'), path.join(video, 'sources', '手机-a.mov')];
  await writeFile(files[0], '第一份'); await writeFile(files[1], '另一份内容');
  const broken = await run([video], { ...env, FAKE_FAIL_PUT: '2' });
  assert.equal(broken.code, 2, broken.out);
  for (const f of files) assert.ok(existsSync(f), '没传完一个都不删');
  assert.equal((await google()).drive.length, 1);
  const again = await run([video], env);
  assert.equal(again.code, 0, again.out);
  const { drive, patched } = await google();
  assert.equal(patched, 0);
  assert.deepEqual(drive.map(f => Number(f.size)).sort((a, b) => a - b), [Buffer.byteLength('第一份'), Buffer.byteLength('另一份内容')]);
  assert.equal(new Set(drive.map(f => f.name)).size, 2);
  for (const f of files) assert.ok(!existsSync(f));
});

test('草稿里的原片和成片：drafts/**/sources 传 Drive、drafts/**/final 传 Photos，核验完才删；其余草稿直接删', async t => {
  const { video, env: base } = await setup(t), { env, google } = await withGoogle(path.dirname(video), base);
  const source = path.join(video, 'drafts', '英文版', 'sources', '原片.mov'), final = path.join(video, 'drafts', '英文版', 'final', '成片.mp4'), draft = path.join(video, 'drafts', '英文版', '试.mp4');
  for (const f of [source, final]) await mkdir(path.dirname(f), { recursive: true });
  for (const f of [source, final, draft]) await writeFile(f, path.basename(f));
  const dry = await run([video, '--dry'], env);
  assert.match(dry.out, /传 Drive 再删 drafts\/英文版\/sources\/原片\.mov/);
  assert.match(dry.out, /传 Photos 再删 drafts\/英文版\/final\/成片\.mp4/);
  assert.match(dry.out, /直接删（草稿或插件产物） drafts\/英文版\/试\.mp4/);
  const real = await run([video], env);
  assert.equal(real.code, 0, real.out);
  const got = await google();
  assert.ok(got.drive.some(f => f.name === 'drafts-英文版-sources-原片.mov'));
  assert.ok(got.photos.some(f => f.filename === '新品开箱-drafts-英文版-final-成片.mp4'));
  for (const f of [source, final, draft]) assert.ok(!existsSync(f));
});

test('预览列出缓存目录里会一起删掉的视频，不列不会删的隐藏目录和下级视频', async t => {
  const { video, env } = await setup(t);
  for (const d of ['project/.cache/预览', 'sources/缓存', '.隐藏', '下级/.catbox', '下级/.cache']) await mkdir(path.join(video, d), { recursive: true });
  await writeFile(path.join(video, '下级', '.catbox', 'chat.json'), '{}');
  for (const f of ['project/.cache/预览/低清.mp4', 'sources/缓存/中间.mov', '.隐藏/留着.mp4', '下级/.cache/下级.mp4']) await writeFile(path.join(video, f), 'v');
  const dry = await run([video, '--dry'], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /直接删（缓存目录） project\/\.cache\/预览\/低清\.mp4/);
  assert.match(dry.out, /直接删（缓存目录） sources\/缓存\/中间\.mov/);
  assert.doesNotMatch(dry.out, /留着\.mp4|下级\.mp4/);
  assert.ok(existsSync(path.join(video, 'project/.cache/预览/低清.mp4')));
});

test('在别的对话里归档另一个视频目录：不冠上当前对话的名字', async t => {
  const { video, env } = await setup(t);
  await writeFile(path.join(video, '.catbox', 'chat.json'), '{"id":"b"}');
  await mkdir(path.join(video, 'project', '.cache', 'recording', 'sessions', 's'), { recursive: true });
  await writeFile(path.join(video, 'project', '.cache', 'recording', 'sessions', 's', 'session.json'), '{}');
  const r = await run([video, '--dry'], { ...env, CATBOX_EDIT_ID: 'a', CATBOX_CHAT_NAME: '另一段对话' });
  assert.match(r.out, /「新品开箱」/);
  assert.doesNotMatch(r.out, /另一段对话/);
});
