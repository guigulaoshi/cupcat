// HDR 素材换成普通画面的颜色：导出、手机预览、小图都不发灰；普通素材一点不变
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { exportProject, windowArgs } from '../engine/tools/export.mjs';
import { hdrOf, sdrFilters, sdrOf, still, TO_JPEG, toSdr } from '../engine/tools/hdr.mjs';
import { colorAt } from '../engine/tools/media.mjs';

const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e))), skip = ffmpeg ? false : '没有 ffmpeg';
const near = (got, want, by, what) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= by, `${what}：${got} 该是 ${want}`));
// 一整片一个颜色的 HLG：直接给 10 位的 YUV（bt2020、有限范围），标记照手机拍的写
const HLG = ['-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-color_range', 'tv'];
const yuv = ([r, g, b]) => { const y = 0.2627 * r + 0.678 * g + 0.0593 * b; return [64 + 876 * y, 512 + 896 * (b - y) / 1.8814, 512 + 896 * (r - y) / 1.4746].map(Math.round); };
const hlg = (file, rgb) => { const [y, u, v] = yuv(rgb); execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=320x240:r=30:d=1,format=yuv420p10le,lutyuv=y=${y}:u=${u}:v=${v},setparams=range=tv:color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc`, ...HLG, '-c:v', 'libx264', '-qp', '4', file]); };

test('颜色对照：灰的还是灰，越亮越亮、不过界；宽色域的颜色换过来更鲜，不再发灰', () => {
  for (const kind of ['hlg', 'pq']) {
    let was = -1;
    for (let e = 0; e <= 1.0001; e += 0.05) {
      const [r, g, b] = toSdr([e, e, e], kind);
      assert.ok(Math.abs(r - g) < 0.003 && Math.abs(b - g) < 0.003);
      assert.ok(g >= was, `${kind} 单调递增`); was = g;
      assert.ok(g >= 0 && g <= 1);
    }
    assert.ok(was > 0.93, `${kind} 峰值`);
  }
  const src = [0.4, 0.5, 0.7], got = toSdr(src); assert.ok((Math.max(...got) - Math.min(...got)) / Math.max(...got) > (0.7 - 0.4) / 0.7 + 0.08, `${got}`);
});

test('普通素材存成 JPEG 的小图：颜色照 JPEG 的算法换过，跟画面一样；没标颜色的也不变', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jpeg-'));
  try {
    for (const [name, tag] of [['bt709', 'bt709'], ['没标', '']]) {
      const file = path.join(dir, `${name}.mp4`), jpg = path.join(dir, `${name}.jpg`), want = [204, 33, 34];
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0xcc2122:s=320x240:r=30:d=1,${tag ? 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709' : 'format=yuv420p'}`, '-c:v', 'libx264', file]);
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=160:-2,${TO_JPEG}`, jpg]); near(await colorAt(jpg, 0), want, 6, name);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('HDR 素材导出、预览、小图都换成普通颜色；普通素材不加滤镜', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hdr it's-"));
  try {
    const file = path.join(dir, 'a.mp4'), plain = path.join(dir, 'b.mp4'), rgb = [0.45, 0.55, 0.75], want = toSdr(rgb).map(v => v * 255);
    hlg(file, rgb); execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x4060a0:s=320x240:r=30:d=1', '-pix_fmt', 'yuv420p', plain]);
    assert.deepEqual([await hdrOf(file), await hdrOf(plain), await hdrOf(path.join(dir, '没有.mp4'))], ['hlg', '', '']); assert.deepEqual(await sdrOf(plain), []);
    let p = createProject({ name: 'x', width: 320, height: 240 }), r = apply(p, { type: 'addMedia', media: { name: 'a', url: pathToFileURL(file).href, duration: 30, video: true, audio: false, width: 320, height: 240 } });
    p = apply(r.project, { type: 'add', item: makeItem(r.project, { kind: 'video', media: r.result, duration: 30 }), track: 't1', at: 0 }).project;
    assert.equal(windowArgs(p, { from: 0, to: 30 }).join(' ').includes('lut3d'), false, '没说是 HDR 就跟以前一样');
    const out = path.join(dir, 'out.mp4'); await exportProject(p, out); near(await colorAt(out, 0.5), want, 5, '成片');
    const tags = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer,color_primaries', '-of', 'csv=p=0', out], { encoding: 'utf8' }).trim(); assert.equal(tags.replace(/,$/, ''), 'bt709,bt709');
    const live = path.join(dir, 'live', 'index.m3u8'); execFileSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(path.dirname(live))})`]);
    await exportProject(p, live, { preview: true, chunks: path.join(dir, 'chunks') }); near(await colorAt(live, 0.5), want, 6, '手机预览');
    // 对照表放的地方路径里有空格、单引号（Windows 还有盘符的冒号）也认得
    const filters = sdrFilters('hlg', dir);
    assert.ok(filters[1].includes('hdr it')); const shot = path.join(dir, 's.png'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', ['scale=64:-2', ...filters].join(','), shot]); near(await colorAt(shot, 0), want, 5, '小图');
    const uOut = path.join(dir, 'u.png');
    near(await colorAt(await still(file, 0.5, path.join(dir, 't.png')), 0), want, 5, '取一张图'); near(await colorAt(await still(plain, 0.5, uOut), 0), [64, 96, 160], 4, '普通素材的图');
    await assert.rejects(still(plain, 99, path.join(dir, 'v.png')), /没有画面/);
    await assert.rejects(still(plain, 99, uOut), /没有画面/, '目标文件已存在时越界也不得静默返回旧图');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
