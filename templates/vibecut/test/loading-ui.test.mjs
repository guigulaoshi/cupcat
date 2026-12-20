// 等数据的转圈：剪辑页和录像页读数据时先转圈，读失败不画成空的。
// 用 CatBox 平台的无头浏览器（platform/test/_browser.mjs）；脱离平台单独跑或没装 Playwright 时跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createRecorderServer } from '../src/voice-recorder.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';

const { openBrowser } = await import(new URL('../../../platform/test/_browser.mjs', import.meta.url)).catch(() => ({}));
const browser = openBrowser ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器';
const hold = () => { let release; const held = new Promise(r => { release = r; }); return { held, release }; };
test.after(() => browser?.close());

test('剪辑页：工程读到之前整页转圈，发布栏读清单时转圈，读失败不画成空清单', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-loading-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage();
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    // 只有一段字的工程（不引用素材）
    const p = createProject({ name: '示例' });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 60, props: { text: '字' } })], extra: {} });
    const docHold = hold();
    await page.route('**/vibecut/doc?**', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      await docHold.held; await route.fulfill({ contentType: 'application/json', headers: { ETag: '"1"' }, body: JSON.stringify(toOtio(p)) });
    });
    const deliverHold = hold();
    let deliverFails = false;
    await page.route('**/vibecut/deliver?**', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      await deliverHold.held;
      if (deliverFails) return route.fulfill({ status: 500, body: 'boom' });
      await route.fulfill({ json: { covers: [], copy: [{ name: '标题', text: '一个标题' }], tags: ['甲'], plan: {} } });
    });
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForSelector('#boot-loading.cb-loading');
    assert.ok(await page.locator('#boot-loading').isVisible());
    assert.ok((await page.evaluate(() => getComputedStyle(document.getElementById('boot-loading'), '::before').backgroundImage)).includes('loading.svg'));
    docHold.release();
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    assert.equal(await page.locator('#boot-loading').count(), 0);

    await page.click('#side-tabs [data-tab="publish"]');
    await page.waitForSelector('#publish .cb-loading');
    assert.equal(await page.locator('#publish .pub-title').count(), 0);
    deliverHold.release();
    await page.waitForSelector('#publish .pub-title');
    assert.equal(await page.inputValue('#publish .pub-title'), '一个标题');
    assert.equal(await page.locator('#publish .cb-loading').count(), 0);

    // 再翻回发布栏，这次读失败：一句「没连接」，不摆空的标题框和「还没有封面」
    deliverFails = true;
    await page.click('#side-tabs [data-tab="media"]');
    await page.click('#side-tabs [data-tab="publish"]');
    await page.waitForFunction(() => document.querySelector('#publish')?.textContent === '没连接');
    assert.equal(await page.locator('#publish .pub-title').count(), 0);
  } finally {
    await page.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('录像页：录好的和稿子读到之前转圈、条数先空着，读失败不写「0 条」', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-loading-'));
  const server = await createRecorderServer({ projectDir: root, token: 'loading-token', port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage();
  try {
    // 摄像头一直在开（不报「没找到摄像头」盖掉要看的提示）
    await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
    const lib = hold(), script = hold();
    await page.route('**/api/recordings', async route => { await lib.held; await route.continue(); });
    await page.route('**/api/script', async route => { if (route.request().method() !== 'GET') return route.continue(); await script.held; await route.continue(); });
    await page.goto(`${base}/?key=loading-token&lang=zh`);
    await page.waitForSelector('#list .cb-loading');
    assert.equal(await page.textContent('#count'), '');
    assert.ok(await page.locator('#script-loading').isVisible());
    assert.ok(!(await page.locator('#prompt-text').isVisible()), '稿子没读到时不露空框');
    assert.ok((await page.evaluate(() => getComputedStyle(document.querySelector('#list .cb-loading'), '::before').backgroundImage)).includes('loading.svg'));
    lib.release(); script.release();
    await page.waitForFunction(() => document.getElementById('count').textContent === '0 条');
    assert.equal(await page.locator('#list .cb-loading').count(), 0);
    await page.waitForSelector('#prompt-text', { state: 'visible' });
    assert.ok(!(await page.locator('#script-loading').isVisible()));
    assert.equal((await fetch(`${base}/loading.svg`, { headers: { Cookie: (await page.context().cookies()).map(c => `${c.name}=${c.value}`).join('; ') } })).headers.get('content-type'), 'image/svg+xml; charset=utf-8');

    // 读失败：收掉转圈，说没连上，条数不写 0
    await page.unroute('**/api/recordings');
    await page.route('**/api/recordings', route => route.fulfill({ status: 500, json: { error: 'boom stack' } }));
    await page.reload();
    await page.waitForSelector('#error:not([hidden])');
    assert.match(await page.textContent('#error'), /没连上/);
    assert.equal(await page.textContent('#count'), '');
    assert.equal(await page.locator('#list .cb-loading').count(), 0);
  } finally {
    await page.close();
    await new Promise(r => server.close(r));
    server.closeAllConnections?.();
    await rm(root, { recursive: true, force: true });
  }
});
