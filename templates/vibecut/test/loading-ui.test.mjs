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

test('录像页：收到外壳 shown=false 时立即释放麦克风，shown=true 时重新打开', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-shown-'));
  const server = await createRecorderServer({ projectDir: root, token: 'shown-token', port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      window.__mic = { opens: 0, active: 0 };
      if (!navigator.mediaDevices) return;
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Fake Mic' }];
      navigator.mediaDevices.getUserMedia = async () => {
        window.__mic.opens++;
        const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination();
        o.connect(d); o.start();
        for (const tr of d.stream.getTracks()) {
          window.__mic.active++;
          const orig = tr.stop.bind(tr);
          tr.stop = () => { if (tr.readyState !== 'ended') window.__mic.active--; orig(); void a.close().catch(() => {}); };
        }
        return d.stream;
      };
    });
    await page.goto(`${base}/?key=shown-token&lang=zh`);
    await page.waitForFunction(() => window.__mic.opens === 1 && window.__mic.active > 0);
    await page.evaluate(() => window.postMessage({ catbox: 'shown', on: false }, '*'));
    await page.waitForFunction(() => window.__mic.active === 0);
    await page.evaluate(() => window.postMessage({ catbox: 'shown', on: true }, '*'));
    await page.waitForFunction(() => window.__mic.opens === 2 && window.__mic.active > 0);
  } finally {
    await page.close();
    await new Promise(r => server.close(r));
    server.closeAllConnections?.();
    await rm(root, { recursive: true, force: true });
  }
});

test('录像页：摄像头转 90° 时取景框横竖跟着对调，再转回来复原', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-rotate-'));
  const server = await createRecorderServer({ projectDir: root, token: 'rotate-token', port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      localStorage.setItem('recorder-shape', 'wide'); localStorage.removeItem('recorder-cam-frames');
      if (!navigator.mediaDevices) return;
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Fake Mic' }, { kind: 'videoinput', deviceId: 'v1', label: 'Fake Cam' }];
      navigator.mediaDevices.getUserMedia = async () => {
        const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }), g = c.getContext('2d');
        setInterval(() => { g.fillStyle = '#4a8'; g.fillRect(0, 0, 320, 180); }, 50);
        const v = c.captureStream(20), a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination();
        o.connect(d); o.start();
        return new MediaStream([...v.getVideoTracks(), ...d.stream.getAudioTracks()]);
      };
    });
    await page.setViewportSize({ width: 620, height: 900 });   // 右栏那么窄
    await page.goto(`${base}/?key=rotate-token&lang=zh`);
    await page.waitForFunction(() => document.getElementById('preview').videoWidth > 0 && !document.getElementById('rotate').hidden);
    const box = () => page.evaluate(() => { const r = document.querySelector('#stage .finder').getBoundingClientRect(); return { w: r.width, h: r.height, cls: document.getElementById('stage').className }; });
    const a = await box();
    assert.match(a.cls, /\bwide\b/); assert.ok(Math.abs(a.w / a.h - 16 / 9) < 0.03, `窄的时候横版取景框也是 16:9：${a.w}×${a.h}`);
    assert.doesNotMatch(await page.evaluate(() => getComputedStyle(document.getElementById('preview')).transform + document.getElementById('preview').style.transform), /scaleX\(-1\)|matrix\(-1/, '预览不左右镜像，拍屏幕字是正的');
    await page.click('#rotate');
    const b = await box();
    assert.match(b.cls, /\btall\b/); assert.ok(Math.abs(b.w / b.h - 9 / 16) < 0.03, `转 90° 后取景框竖过来、9:16：${b.w}×${b.h}`);
    assert.equal(await page.evaluate(() => localStorage.getItem('recorder-shape')), 'tall');
    await page.click('#rotate');
    const c = await box();
    assert.match(c.cls, /\bwide\b/); assert.ok(c.w > c.h, '转到 180° 取景框横回来');
  } finally {
    await page.close();
    await new Promise(r => server.close(r));
    server.closeAllConnections?.();
    await rm(root, { recursive: true, force: true });
  }
});
