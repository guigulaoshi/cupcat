// 剪辑页播放器：放着的时候，下一段换过的声音（降噪、响度那一份）提前载入、快到点时静音着先放起来，到点只取消静音，片段衔接处不吞字。
// 用 CatBox 平台的无头浏览器（platform/test/_browser.mjs）；脱离平台单独跑、没装 Playwright 或没有 ffmpeg 时跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStandaloneServer } from '../server.mjs';

import { openBrowser } from './_browser.mjs';
const ffmpeg = process.env.VIBECUT_FFMPEG || process.env.FFMPEG || 'ffmpeg';
const hasFfmpeg = (() => { try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const browser = openBrowser && hasFfmpeg ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器或 ffmpeg';
test.after(() => browser?.close());

test('播放器：下一段换过的声音到点前已静音起播，到点取消静音、位置对得上', { skip }, async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'vibecut-preroll-')));
  const video = path.join(dir, '画面.mp4'), sound = path.join(dir, '声音.wav');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=4', sound]);
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage();
  try {
    await page.route('**/vibecut/blank.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' }));
    // 播放器从本机另一个名字（localhost）读素材，无头浏览器里 localhost 连不上这台测试服务：改回 127.0.0.1
    await page.route(/^http:\/\/localhost:\d+\/vibecut\/file/, route => route.continue({ url: route.request().url().replace('//localhost:', '//127.0.0.1:') }));
    await page.goto(`${base}/vibecut/blank.html`);
    const result = await page.evaluate(async ({ videoUrl, soundUrl }) => {
      const made = [];
      const create = document.createElement.bind(document);
      document.createElement = (tag, ...rest) => { const el = create(tag, ...rest); if (String(tag).toLowerCase() === 'video') made.push(el); return el; };
      const { createPreview } = await import('/vibecut/web/preview.js');
      const { createProject, makeItem } = await import('/vibecut/core/model.mjs');
      const p = createProject({ name: '示例', width: 320, height: 240 });
      p.media.m1 = { id: 'm1', kind: 'video', name: '画面', url: videoUrl, duration: 120, width: 320, height: 240, audio: true };
      p.media.m2 = { id: 'm2', kind: 'audio', name: '声音', url: soundUrl, duration: 120, audio: true };
      p.tracks[0].items.push(
        makeItem(p, { kind: 'video', media: 'm1', start: 0, duration: 45, in: 0, props: { sound: 'm2' } }),
        makeItem(p, { kind: 'video', media: 'm1', start: 45, duration: 45, in: 60, props: { sound: 'm2' } }),
      );
      const canvas = create('canvas');
      const preview = createPreview(canvas, () => p);
      const sounds = () => made.filter(el => el.getAttribute('src')?.includes(encodeURIComponent('声音.wav')));
      // 等到条件成立；等不到当场报是哪一步，不接着往下走
      const until = async (cond, what) => { for (const end = Date.now() + 20000; !cond(); await new Promise(r => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`等不到：${what}；${JSON.stringify(sounds().map(el => ({ muted: el.muted, paused: el.paused, ready: el.readyState, time: el.currentTime })))}`); };
      // 停在第 30 帧，再从这里放：第二段的声音这时还没到提前起播的时候
      await preview.show(30);
      preview.show(30, 1);
      await until(() => sounds().some(el => el.muted && el.readyState >= 1), '第二段的声音先载入');
      const early = sounds().filter(el => el.muted).map(el => ({ paused: el.paused, time: el.currentTime }));
      // 离第二段还有 6 帧（0.2 秒）：第二段的声音该静音着放起来了，位置在它入点前 0.2 秒左右
      preview.show(39, 1);
      await until(() => sounds().some(el => el.muted && !el.paused), '快到点时静音着放起来');
      const before = sounds().filter(el => el.muted).map(el => ({ paused: el.paused, time: el.currentTime }));
      preview.show(45, 1);
      await until(() => sounds().some(el => !el.paused && !el.muted), '到点取消静音');
      const after = sounds().filter(el => !el.paused && !el.muted).map(el => ({ time: el.currentTime }));
      preview.release();
      return { early, before, after };
    }, { videoUrl: pathToFileURL(video).href, soundUrl: pathToFileURL(sound).href });
    assert.equal(result.early.length, 1, '往后一秒要开始的声音先载入');
    assert.ok(result.early[0].paused, '离得远时先不放');
    assert.equal(result.before.length, 1);
    assert.equal(result.before[0].paused, false, '快到点时静音着先放起来');
    assert.ok(result.after.some(s => Math.abs(s.time - 2) < 0.2), `到点取消静音、放到第二段的入点附近：${JSON.stringify(result.after)}`);
  } finally {
    await page.close();
    await app.close?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
