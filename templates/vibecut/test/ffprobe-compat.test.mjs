// 旧版 ffprobe 兼容守卫（如 4.4.1 不支持 -show_entries stream_side_data）：
// 源码与脚本一律用 -show_streams / -show_format 读取流信息与旋转元数据，并在真实视频上验证 probe()
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addMedia, probe } from '../engine/tools/cli.mjs';
import { findCover } from '../engine/tools/deliver.mjs';
import { exifOrientation } from '../engine/tools/orient.mjs';
import { createProject } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';
import { readDoc } from '../engine/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__pycache__' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (/\.(mjs|js|py)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('剪辑引擎与脚本不使用旧版 ffprobe 不支持的 stream_side_data 参数', async () => {
  const hits = [];
  for (const sub of ['engine', 'scripts', 'src']) {
    for (const f of await walk(path.join(root, sub))) {
      const text = await readFile(f, 'utf8');
      if (/stream_side_data\s*=/.test(text)) hits.push(path.relative(root, f));
    }
  }
  assert.deepEqual(hits, [], `仍在使用 stream_side_data（ffprobe 4.x 不支持）：${hits.join(', ')}`);
});

let hasFfmpeg = false;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); hasFfmpeg = true; } catch { /* 没装 ffmpeg */ }

test('probe() 使用全版本兼容参数正确读取带旋转标签的视频尺寸与时长', { skip: !hasFfmpeg && '未安装 ffmpeg' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-ffprobe-compat-'));
  const raw = path.join(dir, 'raw.mp4'), mp4 = path.join(dir, 'rot90.mp4');
  try {
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=0.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      raw,
    ], { stdio: 'ignore' });
    // 写入旋转元数据：新版 ffmpeg 用输入参数 -display_rotation，旧版回退 -metadata:s:v:0 rotate=90
    try {
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-display_rotation', '90', '-i', raw, '-c', 'copy', mp4], { stdio: 'ignore' });
    } catch {
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', mp4], { stdio: 'ignore' });
    }
    const info = await probe(mp4, 30);
    assert.equal(info.video, true);
    assert.equal(info.audio, true);
    assert.equal(info.width, 180, '旋转 90° 后宽应取原高度');
    assert.equal(info.height, 320, '旋转 90° 后高应取原宽度');
    assert.ok(info.duration >= 10 && info.duration <= 20, `帧数应接近 15 帧，实际 ${info.duration}`);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function withExifOrientation(jpg, orientation, { littleEndian = false } = {}) {
  const exif = littleEndian
    ? Buffer.from([
        0xFF, 0xE1, 0x00, 0x22,
        0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
        0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
        0x01, 0x00,
        0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
      ])
    : Buffer.from([
        0xFF, 0xE1, 0x00, 0x22,
        0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
        0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
        0x00, 0x01,
        0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
      ]);
  return Buffer.concat([jpg.subarray(0, 2), exif, jpg.subarray(2)]);
}

test('probe()、addMedia() 与 findCover() 正确读取 EXIF Orientation 1–8 的 JPEG 转正后宽高', { skip: !hasFfmpeg && '未安装 ffmpeg' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-exif-orient-'));
  try {
    const base = path.join(dir, 'base.jpg');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:d=0.1', '-frames:v', '1', base], { stdio: 'ignore' });
    const raw = await readFile(base);
    assert.equal(await exifOrientation(base), 0, '无 EXIF 时返回 0');

    for (const ori of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const f = path.join(dir, `o${ori}.jpg`);
      await writeFile(f, withExifOrientation(raw, ori, { littleEndian: ori % 2 === 1 }));
      assert.equal(await exifOrientation(f), ori, `EXIF Orientation ${ori}`);
      const info = await probe(f, 30);
      const swapped = ori >= 5;
      assert.equal(info.width, swapped ? 120 : 160, `Orientation=${ori} 宽应为 ${swapped ? 120 : 160}`);
      assert.equal(info.height, swapped ? 160 : 120, `Orientation=${ori} 高应为 ${swapped ? 160 : 120}`);
    }

    // 复现：EXIF Orientation=6 的 JPEG 经 addMedia 加进空工程，素材表登记转正后宽高
    const projDir = path.join(dir, 'project');
    await mkdir(projDir, { recursive: true });
    const doc = path.join(projDir, '剪辑.otio');
    const p = createProject({ name: '竖拍测试', width: 1080, height: 1440, fps: 30 });
    await writeFile(doc, JSON.stringify(toOtio(p)));
    const added = await addMedia(doc, [path.join(dir, 'o6.jpg')]);
    const loaded = (await readDoc(doc)).project;
    const m = loaded.media[added.media[0]];
    assert.equal(m.width, 120);
    assert.equal(m.height, 160);

    // 封面校验：横存 160x120 + EXIF Orientation=6 的竖版封面应匹配 3:4 竖屏工程
    await writeFile(path.join(projDir, 'deliverables.json'), JSON.stringify({ coverFrame0: true, covers: [{ name: '竖版', path: 'o6.jpg' }] }));
    const cover = await findCover(doc, loaded);
    assert.ok(cover, '带 EXIF Orientation=6 的竖版封面应被 findCover 识别');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
