// 旧版 ffprobe 兼容守卫（如 4.4.1 不支持 -show_entries stream_side_data）：
// 源码与脚本一律用 -show_streams / -show_format 读取流信息与旋转元数据，并在真实视频上验证 probe()
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe } from '../engine/tools/cli.mjs';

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
