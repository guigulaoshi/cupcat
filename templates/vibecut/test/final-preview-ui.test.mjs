// 剪辑页「发布」的「预览成片」：没导出写没导出；导出了点开弹窗真放、能跳、关掉就停；工程改过标出来；几个版本各放各的；英文不漏中文、窄栏不挤出去。
// 用 CatBox 平台的无头浏览器；脱离平台单独跑、没装 Playwright 或没有 ffmpeg 时跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';
import { handleDeliver } from '../engine/serve.mjs';
import { revOf } from '../engine/store.mjs';
import { finalPath } from '../engine/tools/deliver.mjs';
import { STAMP_KEY } from '../engine/tools/export.mjs';

const { openBrowser } = await import(new URL('../../../platform/test/_browser.mjs', import.meta.url)).catch(() => ({}));
const ff = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
const browser = ff && openBrowser ? await openBrowser() : null;
test.after(() => browser?.close());

const project = seconds => {
  const p = createProject({ name: '示例' });
  p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: seconds * p.fps, props: { text: '字' } })], extra: {} });
  return p;
};
// 一个带版本标记的小成片：无头浏览器不带 H.264，画面用 VP9
const video = (out, rev, seconds, fps) => new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=180x240:rate=${fps}:duration=${seconds}`, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '100k', '-g', '15',
  ...(rev ? ['-metadata', `${STAMP_KEY}=${rev}`] : []), '-movflags', '+faststart+use_metadata_tags', out], e => (e ? no(e) : ok())));

test('成片接口：没导出、一致、改过、不完整、认不出；能取一段；软链出去的不给', { skip: !ff && '没有 ffmpeg' }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'final-api-')), doc = path.join(home, 'project', '剪辑.otio');
  await mkdir(path.dirname(doc)); await mkdir(path.join(home, 'final'));
  const p = project(1), text = JSON.stringify(toOtio(p));
  await writeFile(doc, text);
  const server = http.createServer((q, r) => void handleDeliver(q, r, new URL(q.url, 'http://x'), async f => f === doc));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, ask = `${base}/vibecut/final?path=${encodeURIComponent(doc)}`;
  const state = async () => (await (await fetch(ask)).json()).state, out = await finalPath(doc), file = `${base}/vibecut/final/file?path=${encodeURIComponent(doc)}`;
  try {
    assert.equal(await state(), 'none');
    assert.equal((await fetch(file)).status, 404);
    await video(out, revOf(text), 1, p.fps);
    assert.equal(await state(), 'current');
    const part = await fetch(file, { headers: { Range: 'bytes=0-9' } });
    assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 10);
    assert.equal(part.headers.get('content-range'), `bytes 0-9/${(await stat(out)).size}`);
    await writeFile(doc, `${text}\n`);
    assert.equal(await state(), 'stale');
    await video(out, revOf(`${text}\n`), 0.5, p.fps);
    assert.equal(await state(), 'partial');
    await video(out, '', 1, p.fps);
    assert.equal(await state(), 'unknown');
    await writeFile(out, '坏的');
    assert.equal(await state(), 'unknown');
    const away = path.join(await mkdtemp(path.join(tmpdir(), 'away-')), 'x.mp4');
    await copyFile(doc, away); await rm(out); await symlink(away, out);
    assert.equal(await state(), 'none');
    assert.equal((await fetch(`${base}/vibecut/final?path=${encodeURIComponent(away)}`)).status, 404, '不是放行的工程');
  } finally { server.closeAllConnections(); server.close(); await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('「预览成片」：没导出写一句；导好了自己出现，弹窗里放、能跳、关掉就停；改过、坏文件都说清楚；版本各放各的', { skip: !browser && '没有无头浏览器或 ffmpeg' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'final-ui-')), app = await createStandaloneServer({ dir, port: 0 }), base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc, en = path.join(path.dirname(doc), '剪辑.en.otio');
    const p = project(6), text = JSON.stringify(toOtio(p));
    await writeFile(doc, text); await writeFile(en, text);
    // 自媒体才有的英文对照表和翻译脚本，单独跑没有：从旁边拿来
    const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'media', 'media', 'web');
    for (const f of ['lang.js', 'lang-en.js']) { const body = await readFile(path.join(web, f), 'utf8').catch(() => null); if (body) await page.route(`**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body })); }
    const open = async (file, lang = 'zh') => {
      await page.goto(`${base}/vibecut/?file=${encodeURIComponent(file)}&lang=${lang}`);
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      await page.click('#side-tabs [data-tab="publish"]');
      await page.waitForSelector('.pub-final-says');
    };
    await open(doc);
    assert.equal(await page.textContent('.pub-final'), '这一版还没有导出成片');
    const out = await finalPath(doc);
    await mkdir(path.dirname(out), { recursive: true });
    await video(out, revOf(await readFile(doc, 'utf8')), 6, p.fps);
    // 页面开着时导好的：自己出现
    await page.waitForSelector('.pub-final-open');
    assert.equal(await page.textContent('.pub-final-says'), '跟当前工程一致');
    await page.click('.pub-final-open');
    await page.waitForFunction(() => { const v = document.querySelector('#viewer video'); return v && !v.paused && v.currentTime > 0; });
    assert.equal(await page.textContent('#viewer h2'), path.basename(out));
    assert.equal(await page.locator('#viewer .cb-loading').count(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('#viewer video').controls), true);
    await page.evaluate(() => { const v = document.querySelector('#viewer video'); window.seen = v; v.currentTime = 4; });
    await page.waitForFunction(() => !window.seen.seeking && window.seen.currentTime >= 4);
    await page.click('.viewer-close');
    await page.waitForFunction(() => !document.getElementById('viewer') && window.seen.paused && !window.seen.getAttribute('src'));
    // 别的版本没导出：不拿默认那版的来顶
    await open(en);
    assert.equal(await page.locator('.pub-final-open').count(), 0);
    // 工程又改过；英文界面、窄栏
    await writeFile(doc, `${text}\n `);
    await page.setViewportSize({ width: 620, height: 700 });
    await open(doc, 'en');
    await page.waitForFunction(() => document.querySelector('.pub-final').innerText.includes('Edited since export'));
    assert.equal(await page.evaluate(() => { const r = document.querySelector('.pub-final'); return /[一-鿿]/.test(r.innerText) || r.scrollWidth > r.clientWidth; }), false);
    // 成片坏了：一句话，不留黑框
    await writeFile(out, '坏的');
    await page.waitForFunction(() => document.querySelector('.pub-final').innerText.includes('Version unknown'));
    await page.click('.pub-final-open');
    await page.waitForFunction(() => document.querySelector('#viewer .viewer-bad')?.innerText.includes('can’t be played'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('viewer'));
  } finally { await page.close(); await app.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
