// 「工具」里「文件」的接口：列项目目录、出文件小图，只看项目目录里面
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, utimes, realpath } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditFiles } from '../edit/edit-files.mjs';

test('文件：列出子目录和文件（隐藏的不列、按名字排），出图片视频的小图且原文件没变就不重做；项目目录外面的一概不给', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-files-')), dir = path.join(top, '樱花'), cache = path.join(top, 'cache');
  try {
    await mkdir(path.join(dir, 'sources', '第2天'), { recursive: true }); await mkdir(path.join(dir, 'project'));
    await writeFile(path.join(dir, 'sources', 'b10.mov'), 'v'); await writeFile(path.join(dir, 'sources', 'b9.jpg'), 'i'); await writeFile(path.join(dir, 'sources', '.DS_Store'), '');
    await writeFile(path.join(dir, 'sources', '旁白.m4a'), 'a'); await writeFile(path.join(top, '外面.jpg'), 'x');
    await symlink(path.join(top, '外面.jpg'), path.join(dir, 'sources', '链出去.jpg'));
    const made = [];
    const files = createEditFiles({ dirFor: async id => (id === 'p1' ? { dir } : null), cacheDir: cache, make: async (src, out) => { made.push(path.basename(src)); await writeFile(out, 'jpg'); } });
    assert.deepEqual(await files.list('p1', ''), { path: '', dirs: ['project', 'sources'], files: [] });
    const got = await files.list('p1', 'sources');
    assert.deepEqual([got.path, got.dirs, got.files.map(f => [f.name, f.kind])], ['sources', ['第2天'], [['旁白.m4a', 'audio'], ['b9.jpg', 'image'], ['b10.mov', 'video']]], '链出项目的不列，排序认数字');
    assert.ok(await files.thumb('p1', 'sources/b9.jpg')); assert.ok(await files.thumb('p1', 'sources/b10.mov'));
    await files.thumb('p1', 'sources/b9.jpg');
    assert.deepEqual(made, ['b9.jpg', 'b10.mov'], '没变的不重做');
    await utimes(path.join(dir, 'sources', 'b9.jpg'), new Date(), new Date(Date.now() + 5000));
    await files.thumb('p1', 'sources/b9.jpg');
    assert.equal(made.length, 3, '改过的重做');
    for (const [id, rel] of [['p1', '..'], ['p1', 'sources/../..'], ['p1', 'sources/链出去.jpg'], ['p2', ''], ['p1', '不存在']]) {
      assert.equal(await files.list(id, rel), null, `${id} ${rel}`);
      assert.equal(await files.thumb(id, rel), null, `${id} ${rel}`);
    }
    assert.equal(await files.thumb('p1', 'sources/旁白.m4a'), null, '音频没有小图');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('文件详情和原文件：详情带绝对路径、大小和画面参数；原文件只送图片视频音频（按扩展名给类型）；size=big 另做一张大图', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-files-')), dir = path.join(top, '樱花');
  try {
    await mkdir(dir); await writeFile(path.join(dir, 'a.mov'), 'v'); await writeFile(path.join(dir, 'b.heic'), 'i'); await writeFile(path.join(dir, 'c.html'), '<script>');
    const made = [], sent = [];
    const files = createEditFiles({ dirFor: async () => ({ dir }), cacheDir: path.join(top, 'cache'),
      make: async (src, out, px) => { made.push([path.basename(src), px]); await writeFile(out, 'jpg'); },
      probe: async (file, kind) => (kind === 'video' ? { width: 1080, height: 1920, duration: 61.5, fps: 29.97, vcodec: 'hevc', bits: 10 } : { width: 4032, height: 3024 }),
      sendFile: async (_req, _res, file, type) => { sent.push([path.basename(file), type]); } });
    const got = await files.info('p1', 'a.mov');
    assert.deepEqual({ ...got, at: 0 }, { name: 'a.mov', path: await realpath(path.join(dir, 'a.mov')), size: 1, at: 0, kind: 'video', width: 1080, height: 1920, duration: 61.5, fps: 29.97, vcodec: 'hevc', bits: 10 });
    assert.equal((await files.info('p1', 'c.html')).kind, 'text');
    assert.equal(await files.info('p1', '..'), null);
    const call = async q => { let code = 200; await files.handle({ req: { method: 'GET' }, res: {}, url: new URL(`http://x${q}`), send: c => { code = c; } }); return code; };
    assert.equal(await call('/edit/files/raw?id=p1&path=a.mov'), 200);
    assert.equal(await call('/edit/files/raw?id=p1&path=c.html'), 404, '网页不当原文件送');
    assert.deepEqual(sent, [['a.mov', 'video/quicktime']]);
    await call('/edit/files/thumb?id=p1&path=b.heic&size=big'); await call('/edit/files/thumb?id=p1&path=b.heic');
    assert.deepEqual(made, [['b.heic', 2048], ['b.heic', 320]], '大图和小图分开存');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('只有声音的 webm（录像机的配音）算音频：清单、详情都写音频，不做小图；有画面的 webm 还是视频', { skip: !HAS_FFMPEG && '没有 ffmpeg' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-files-')), dir = path.join(top, '樱花');
  try {
    await mkdir(dir);
    const ff = args => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
    ff(['-f', 'lavfi', '-i', 'sine=d=0.5', '-c:a', 'libopus', path.join(dir, '配音-1.webm')]);
    ff(['-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=0.5', '-c:v', 'libvpx-vp9', path.join(dir, '口播-1.webm')]);
    const files = createEditFiles({ dirFor: async () => ({ dir }), cacheDir: path.join(top, 'cache'), make: async (src, out) => writeFile(out, 'jpg') });
    assert.deepEqual((await files.list('p1', '')).files.map(f => [f.name, f.kind]), [['口播-1.webm', 'video'], ['配音-1.webm', 'audio']]);
    assert.equal((await files.info('p1', '配音-1.webm')).kind, 'audio');
    assert.equal(await files.thumb('p1', '配音-1.webm'), null);
    assert.ok(await files.thumb('p1', '口播-1.webm'));
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('视频小图的颜色跟画面一样：bt709 的存成 JPEG 要换算，不然红的发粉、绿的发亮', { skip: !HAS_FFMPEG && '没有 ffmpeg' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-files-')), dir = path.join(top, '樱花');
  try {
    await mkdir(dir);
    const files = createEditFiles({ dirFor: async () => ({ dir }), cacheDir: path.join(top, 'cache') });
    const rgb = f => [...execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
    for (const [name, want] of [['红', [204, 33, 34]], ['绿', [33, 153, 66]]]) {
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${want.map(v => v.toString(16).padStart(2, '0')).join('')}:s=320x240:d=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv`, '-c:v', 'libx264', path.join(dir, `${name}.mp4`)]);
      const got = rgb(await files.thumb('p1', `${name}.mp4`)); got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 6, `${name}：${got}`));
    }
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('普通图片跨平台统一走 ffmpeg 出缩略图、ffprobe 探测宽高', { skip: !HAS_FFMPEG && '没有 ffmpeg' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cupcat-files-img-')), dir = path.join(top, '图集');
  try {
    await mkdir(dir);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:d=0.1', '-frames:v', '1', path.join(dir, 'cover.png')]);
    const files = createEditFiles({ dirFor: async () => ({ dir }), cacheDir: path.join(top, 'cache') });
    const info = await files.info('p1', 'cover.png');
    assert.equal(info.kind, 'image');
    assert.equal(info.width, 640);
    assert.equal(info.height, 360);
    const thumbPath = await files.thumb('p1', 'cover.png', 320);
    assert.ok(thumbPath, '应通过 ffmpeg 生成缩略图');
    const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', thumbPath], { encoding: 'utf8' });
    const s = JSON.parse(out).streams[0];
    assert.equal(s.width, 320);
    assert.equal(s.height, 180);

    // 带 EXIF Orientation=6 的竖拍 JPEG：详情宽高与缩略图都应为转正后的竖屏尺寸
    const baseJpg = path.join(dir, 'base.jpg');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=0.1', '-frames:v', '1', baseJpg]);
    const raw = (await import('node:fs')).readFileSync(baseJpg);
    const exif6 = Buffer.from([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    await writeFile(path.join(dir, 'portrait.jpg'), Buffer.concat([raw.subarray(0, 2), exif6, raw.subarray(2)]));
    const pInfo = await files.info('p1', 'portrait.jpg');
    assert.equal(pInfo.width, 240);
    assert.equal(pInfo.height, 320);
    const pThumb = await files.thumb('p1', 'portrait.jpg', 160);
    const ps = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', pThumb], { encoding: 'utf8' })).streams[0];
    assert.equal(ps.width, 120);
    assert.equal(ps.height, 160);
  } finally { await rm(top, { recursive: true, force: true }); }
});
