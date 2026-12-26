// 时间轴底下自己画的横向滚动条：平板上系统滚动条不显示，时间轴长了要看得出能滚、能拖。
// 拖滑块时间轴跟着滚；点滑块右边的空处往右翻一屏；时间轴滚了滑块跟着走。用平台的无头浏览器，没有就跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtioString } from '../engine/core/otio.mjs';

const { openBrowser } = await import(new URL('../../../platform/test/_browser.mjs', import.meta.url)).catch(() => ({}));
const browser = openBrowser ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器';
test.after(() => browser?.close());

test('平板尺寸：时间轴超出一屏时底下有横向滚动条，拖滑块、点空处都能滚，滚了滑块跟着走', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-hbar-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    // 十分钟长的一段字：默认缩放下远超一屏
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 30 * 600, props: { text: '长' } })], extra: {} });
    await writeFile(doc, toOtioString(p));
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh&zoom=2`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    await page.waitForFunction(() => { const b = document.querySelector('.tl-hbar'); return b && !b.hidden && b.getBoundingClientRect().width > 100; });
    const scrollLeft = () => page.evaluate(() => document.querySelector('.tl-scroll').scrollLeft);
    const thumbX = () => page.evaluate(() => document.querySelector('.tl-hbar-thumb').getBoundingClientRect().left);
    assert.equal(await scrollLeft(), 0);
    // 拖滑块往右
    const t = await page.locator('.tl-hbar-thumb').boundingBox();
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 5; k++) await page.mouse.move(t.x + t.width / 2 + k * 40, t.y + t.height / 2);
    await page.mouse.up();
    const afterDrag = await scrollLeft();
    assert.ok(afterDrag > 200, `拖滑块时间轴跟着滚（${afterDrag}）`);
    assert.ok(await thumbX() > t.x + 150, '滑块跟着手走');
    // 点滑块右边的空处：往右翻一屏
    const bar = await page.locator('.tl-hbar').boundingBox();
    await page.mouse.click(bar.x + bar.width - 5, bar.y + bar.height / 2);
    await page.waitForFunction(was => document.querySelector('.tl-scroll').scrollLeft > was + 300, afterDrag);
    // 时间轴自己滚回开头：滑块回到最左
    await page.evaluate(() => { document.querySelector('.tl-scroll').scrollLeft = 0; });
    await page.waitForFunction(x => document.querySelector('.tl-hbar-thumb').getBoundingClientRect().left <= x + 1, bar.x);
    // 手指在时间轴空处拖一下：浏览器接过去滚动，框选的框不留在上面
    const cdp = await page.context().newCDPSession(page), sheet = await page.locator('.tl-scroll').boundingBox();
    const at = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const x = sheet.x + sheet.width / 2, y = sheet.y + sheet.height - 30;
    await at('touchStart', x, y);
    for (let k = 1; k <= 6; k++) await at('touchMove', x - k * 15, y);
    await at('touchEnd');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.tl-marquee')].every(m => m.hidden)), true);
  } finally {
    await page.close();
    await app.close?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
