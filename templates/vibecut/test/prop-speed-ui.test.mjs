// 剪辑页「属性」里的速度：选中视频片段，拖滑杆（松手生效）、在框里填倍数，片段速度和长度跟着变、存进文件；超出 0.1 到 100 倍的不收。
// 时间轴上直接滚滚轮就缩放，鼠标底下那一帧留在原处；⇧+滚轮上下滚、不缩放。
// 用平台的无头浏览器，没有就跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { fromOtio, toOtioString } from '../engine/core/otio.mjs';

import { openBrowser } from './_browser.mjs';
const browser = openBrowser ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器';
test.after(() => browser?.close());

test('属性页速度：拖滑杆松手生效、挨近 1x 吸上，框里填 1.6 回车生效，填 0 不收；文件里跟着变', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-speed-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    p.media.m1 = { id: 'm1', kind: 'video', name: '画面', url: path.join(dir, '没有这个文件.mp4'), duration: 3000, width: 1080, height: 1440, video: true, audio: true };
    const clip = makeItem(p, { kind: 'video', media: 'm1', start: 0, duration: 120 });
    p.tracks[0].items.push(clip);
    await writeFile(doc, toOtioString(p));
    const onDisk = async () => fromOtio(JSON.parse(await readFile(doc, 'utf8'))).tracks[0].items[0];
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    await page.click(`.tl-clip[data-id="${clip.id}"]`);
    await page.click('#side-tabs button[data-tab="props"]');
    await page.waitForSelector('#props .prop-speed-slide');
    assert.equal(await page.$eval('#prop-speed', i => i.value), '1', '现在是 1x');
    // 拖滑杆：拖着只变数字，松手才改片段
    await page.$eval('#props .prop-speed-slide', el => { el.dispatchEvent(new Event('pointerdown')); el.value = '651'; el.dispatchEvent(new Event('input')); });
    assert.equal(await page.$eval('#prop-speed', i => i.value), '2', '拖着时框里跟着显示');
    assert.equal(await page.evaluate(id => vibecut.project.tracks[0].items.find(x => x.id === id).speed, clip.id), 1, '还没松手不改');
    await page.$eval('#props .prop-speed-slide', el => { el.dispatchEvent(new Event('change')); el.dispatchEvent(new Event('pointerup')); });
    await page.waitForFunction(id => { const c = vibecut.project.tracks[0].items.find(x => x.id === id); return c.speed === 2 && c.duration === 60; }, clip.id);
    await page.evaluate(() => vibecut.saved());
    assert.deepEqual([(await onDisk()).speed, (await onDisk()).duration], [2, 60]);
    // 挨近 1x 吸上去
    await page.$eval('#props .prop-speed-slide', el => { el.value = '505'; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
    await page.waitForFunction(id => vibecut.project.tracks[0].items.find(x => x.id === id).speed === 1, clip.id);
    // 框里填 1.6 回车
    await page.fill('#prop-speed', '1.6');
    await page.press('#prop-speed', 'Enter');
    await page.waitForFunction(id => vibecut.project.tracks[0].items.find(x => x.id === id).speed === 1.6, clip.id);
    assert.equal(await page.evaluate(id => vibecut.project.tracks[0].items.find(x => x.id === id).duration, clip.id), 75);
    assert.equal(await page.$eval('#prop-speed', i => i.value), '1.6');
    assert.equal(await page.$eval('#props .prop-speed-slide', el => el.value), String(Math.round(Math.log(16) / Math.log(100) * 1000)), '滑杆跟着摆到 1.6x');
    // 填 0：不收，框里回到现在的倍数
    await page.fill('#prop-speed', '0');
    await page.press('#prop-speed', 'Enter');
    await page.waitForFunction(() => document.getElementById('prop-speed').value === '1.6');
    assert.equal(await page.evaluate(id => vibecut.project.tracks[0].items.find(x => x.id === id).speed, clip.id), 1.6);
  } finally {
    await page.close();
    await app.close?.();
  }
});

test('时间轴：直接滚滚轮缩放，鼠标底下那一帧留在原处；⇧+滚轮不缩放', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-wheel-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 30 * 120, props: { text: '长' } })], extra: {} });
    await writeFile(doc, toOtioString(p));
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh&zoom=1`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    const box = await page.locator('.tl-scroll').boundingBox();
    const x = box.x + box.width * 0.6, y = box.y + box.height * 0.5;
    // 鼠标底下是第几帧
    const frameUnder = () => page.evaluate(x => { let lo = 0, hi = 1e6; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (vibecut.frameX(m) < x) lo = m; else hi = m; } return lo; }, x);
    const zoom = () => page.$eval('.tb-zoom', z => Number(z.value));
    const f0 = await frameUnder(), z0 = await zoom();
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -300);
    await page.waitForFunction(z0 => Number(document.querySelector('.tb-zoom').value) > z0, z0);
    assert.ok(Math.abs(await frameUnder() - f0) < 1.5, '放大后鼠标底下还是那一帧');
    const z1 = await zoom();
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(z1 => Number(document.querySelector('.tb-zoom').value) < z1, z1);
    // ⇧+滚轮：不缩放
    const z2 = await zoom();
    await page.evaluate(() => { window.__wheels = 0; addEventListener('wheel', () => { window.__wheels++; }, { capture: true, passive: true }); });
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Shift');
    // 页面真收到这一下、又画过两帧，还没变才算不缩放
    await page.waitForFunction(() => window.__wheels > 0);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await zoom(), z2, '按着 ⇧ 不缩放');
  } finally {
    await page.close();
    await app.close?.();
  }
});
