// 等数据的转圈：剪辑页和录像页读数据时先转圈，读失败不画成空的。
// 用 CatBox 平台的无头浏览器（platform/test/_browser.mjs）；脱离平台单独跑或没装 Playwright 时跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createRecorderServer } from '../src/voice-recorder.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';

import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';
const browser = openBrowser ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器';
// 圈离规定的那一点差多少：整页的比 center 30% / 26px，分栏的比那一栏 30% 高处，盖着的比正中
const off = (page, sel) => page.evaluate(q => { const e = document.querySelector(q), s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(), p = e.parentElement.getBoundingClientRect(), whole = e.classList.contains('cb-page'), y = r.top + parseFloat(s.top);
  if (e.classList.contains('cb-cover')) return [r.top - p.top, r.left - p.left, r.width - p.width, r.height - p.height].map(Math.abs);
  return whole ? [y - 0.3 * (innerHeight - 26) - 2, r.left + parseFloat(s.left) + 11 - innerWidth / 2].map(Math.abs) : [y - r.top - 0.3 * r.height + 5.8, r.left + parseFloat(s.left) + 11 - r.left - r.width / 2, r.height > 100 ? 0 : 99, r.top - p.top, r.width - p.width].map(Math.abs); }, sel);
const spot = async (page, sel) => { const got = await off(page, sel); assert.ok(got.every(x => x <= 1.5), `${sel} ${got}`); };
const shot = async (page, name) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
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
    assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(document.getElementById('boot-loading'), '::before'); return [s.width, s.animationName]; }), ['22px', 'cb-spin']);
    for (const size of [{ width: 390, height: 780 }, { width: 1280, height: 720 }]) { await page.setViewportSize(size); await spot(page, '#boot-loading'); }
    await shot(page, 'boot');
    docHold.release();
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    assert.equal(await page.locator('#boot-loading').count(), 0);

    await page.click('#side-tabs [data-tab="publish"]');
    await page.waitForSelector('#publish .cb-loading');
    assert.equal(await page.locator('#publish .pub-title').count(), 0);
    await spot(page, '#publish .cb-loading'); await shot(page, 'publish');
    await page.evaluate(() => { document.getElementById('picture-loading').hidden = false; }); await spot(page, '#picture-loading'); await shot(page, 'picture'); await page.evaluate(() => { document.getElementById('picture-loading').hidden = true; });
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
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(document.querySelector('#list .cb-loading'), '::before'); return [s.width, s.animationName]; }), ['22px', 'cb-spin']);
    for (const [name, size] of [['rec-phone', { width: 390, height: 780 }], ['rec-desk', { width: 1280, height: 720 }]]) { await page.setViewportSize(size); await shot(page, name); await spot(page, '#script-loading'); }
    lib.release(); script.release();
    await page.waitForFunction(() => document.getElementById('count').textContent === '0 条');
    assert.equal(await page.locator('#list .cb-loading').count(), 0);
    await page.waitForSelector('#prompt-text', { state: 'visible' });
    assert.ok(!(await page.locator('#script-loading').isVisible()));
    assert.equal((await fetch(`${base}/loading.css`, { headers: { Cookie: (await page.context().cookies()).map(c => `${c.name}=${c.value}`).join('; ') } })).headers.get('content-type'), 'text/css; charset=utf-8');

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
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('录像页中英文：带 ?lang=en 打开、外壳发消息切换，当场换过来；英文界面没有残留中文，词典两种一一对应，按钮不折行', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-lang-'));
  const server = await createRecorderServer({ projectDir: root, token: 'lang-token', port: 0 });
  const page = await browser.newPage({ viewport: { width: 620, height: 900 } });
  try {
    // 摄像头、麦克风打不开：报错正亮着，切换语言时它也得跟着换
    await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); }; });
    await page.goto(`http://127.0.0.1:${server.address().port}/?key=lang-token&lang=en`);
    // 页面上人看得到、读屏念得到的字
    const texts = () => page.evaluate(() => [document.title, document.body.innerText, ...[...document.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap(e => ['aria-label', 'title', 'placeholder'].map(k => e.getAttribute(k) || ''))].join('\n'));
    const chinese = /[\u4e00-\u9fff]/, to = async lang => { await page.evaluate(l => window.postMessage({ catbox: 'lang', lang: l }, '*'), lang); await page.waitForFunction(l => document.documentElement.lang === l, lang === 'en' ? 'en' : 'zh-CN'); };
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.getElementById('count').textContent && !document.getElementById('error').hidden);
    const wrong = () => page.evaluate(() => document.getElementById('error').textContent);
    assert.equal(await wrong(), 'Camera or microphone permission denied.');
    assert.doesNotMatch(await texts(), chinese);
    const en = await page.title();
    await to('zh'); assert.match(await page.title(), chinese); assert.match(await page.evaluate(() => document.getElementById('stop').textContent), chinese); assert.match(await wrong(), chinese);
    await to('en'); assert.equal(await page.title(), en); assert.doesNotMatch(await texts(), chinese);
    // 这会儿没显示的提示（出错、存储状态这些）也都有英文
    const src = await page.evaluate(() => fetch('/app.js').then(r => r.text())), dict = new Function(`return (${/const I18N = (\{[\s\S]*?\n\});/.exec(src)[1]})`)();
    assert.deepEqual(Object.keys(dict.en).sort(), Object.keys(dict.zh).sort());
    assert.deepEqual(Object.entries(dict.en).filter(([, v]) => chinese.test(String(typeof v === 'function' ? v('test', '1') : v))).map(([k]) => k), []);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => getComputedStyle(b).whiteSpace !== 'nowrap').map(b => b.id || b.className)), []);
  } finally {
    await page.close();
    await new Promise(r => server.close(r));
    server.closeAllConnections?.();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 假摄像头：一块会动的画布当 1920×1080 的画面，加一路声音
const fakeCamera = () => {
  if (!navigator.mediaDevices) return;
  window.__opens = 0;
  AudioContext.prototype.resume = async () => {};   // 假麦克风没有授权，浏览器会一直等用户手势
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Mic' }, { kind: 'videoinput', deviceId: 'c1', label: 'Cam' }];
  navigator.mediaDevices.getUserMedia = async want => {
    window.__opens++;
    const a = new AudioContext(), d = a.createMediaStreamDestination(), tracks = [...d.stream.getTracks()];
    if (want.video) {
      const c = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }), g = c.getContext('2d');
      let n = 0; setInterval(() => { g.fillStyle = n++ % 2 ? '#123' : '#321'; g.fillRect(0, 0, 1920, 1080); }, 50);
      tracks.push(...c.captureStream(20).getTracks());
    }
    return new MediaStream(tracks);
  };
};

test('录像页的稿子：没读到之前不能写、能重试；在别处改过就不盖，让人选用哪份', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-script-')), file = path.join(root, 'project', '文案.txt');
  const server = await createRecorderServer({ projectDir: root, token: 'script-token', port: 0 });
  const page = await browser.newPage();
  try {
    await writeFile(file, '原稿');
    await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
    await page.route('**/api/script', route => route.fulfill({ status: 502, body: 'x' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/?key=script-token&lang=zh`);
    await page.waitForSelector('#script-bar:not([hidden])');
    assert.match(await page.textContent('#script-bar'), /没连上/);
    assert.equal(await page.evaluate(() => document.getElementById('prompt-text').readOnly), true);
    await page.unroute('**/api/script');
    await page.click('#script-bar button');
    await page.waitForFunction(() => document.getElementById('prompt-text').value === '原稿' && !document.getElementById('prompt-text').readOnly);
    assert.equal(await page.isHidden('#script-bar'), true);
    // Agent 改了文件，这边接着写
    await writeFile(file, 'Agent 的新稿');
    await page.fill('#prompt-text', '原稿加几个字');
    await page.waitForSelector('#script-bar:not([hidden])');
    assert.equal(await readFile(file, 'utf8'), 'Agent 的新稿', '没盖掉');
    assert.equal(await page.inputValue('#prompt-text'), '原稿加几个字', '自己写的还在');
    await page.click('#script-bar button:first-of-type');
    assert.equal(await page.inputValue('#prompt-text'), 'Agent 的新稿');
    // 再撞一次，这回留自己写的
    await writeFile(file, '又改了');
    const saved = page.waitForResponse(r => r.url().endsWith('/api/script') && r.request().method() === 'POST' && r.status() === 200);
    await page.fill('#prompt-text', '我的');
    await page.waitForSelector('#script-bar:not([hidden])');
    await page.click('#script-bar button:last-of-type');
    await saved;
    assert.equal(await readFile(file, 'utf8'), '我的');
  } finally {
    await page.close(); await new Promise(r => { server.close(r); server.closeAllConnections?.(); }); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('录像页：怎么转、转完重置，画面都整个在框里；存不了的一条放回「没存完的」，能接着录', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-rot-'));
  const server = await createRecorderServer({ projectDir: root, token: 'rot-token', port: 0 });
  const page = await browser.newPage();
  try {
    await page.addInitScript(fakeCamera);
    await page.goto(`http://127.0.0.1:${server.address().port}/?key=rot-token&lang=zh`);
    await page.waitForFunction(() => document.getElementById('preview').videoWidth === 1920 && !document.getElementById('start').disabled);
    // 画面露出来的比例：框的面积比画面铺开的面积
    const shown = () => page.evaluate(() => { const v = document.getElementById('preview'), b = v.parentElement.getBoundingClientRect(); return b.width * b.height / (v.offsetWidth * v.offsetHeight); });
    const whole = what => page.waitForFunction(() => { const v = document.getElementById('preview'), b = v.parentElement.getBoundingClientRect(); return b.width * b.height / (v.offsetWidth * v.offsetHeight) > 0.97; }, null, { timeout: 8000 }).catch(async () => assert.fail(`${what}：只露出 ${await shown()}`));
    await page.click('#rotate'); await whole('横版起转 90°');
    await page.click('#frame-reset'); await whole('重置');
    await page.click('#shape-tall'); await page.click('#rotate'); await whole('先选竖版再转');
    // 存的时候说没录到声音：不卡在「重试」，放回没存完的
    await page.route('**/finish', route => route.fulfill({ status: 422, json: { error: '没有录到能放的声音，录音草稿已保留' } }));
    await page.click('#cam');
    await page.waitForFunction(() => !document.getElementById('start').disabled && window.__opens > 1);
    await page.click('#start');
    await page.waitForFunction(() => document.body.classList.contains('recording'));
    await page.click('#stop');
    await page.waitForSelector('#drafts:not([hidden]) .draft-row');
    assert.equal(await page.isHidden('#retry'), true);
    await page.waitForFunction(() => !document.getElementById('start').disabled);
  } finally {
    await page.close(); await new Promise(r => { server.close(r); server.closeAllConnections?.(); }); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('录音：中途有一块写不进浏览器缓存，等一会儿补上，整条照样存得下来', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-chunk-'));
  const app = await createRecorderServer({ projectDir: dir, port: 0, token: 'chunk-token' });
  const base = `http://127.0.0.1:${app.address().port}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  try {
    await page.addInitScript(() => {
      if (!navigator.mediaDevices) return;
      AudioContext.prototype.resume = async () => {};
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Mic' }];
      navigator.mediaDevices.getUserMedia = async () => { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; };
      // 确定性分块吐出：测 keepChunk 的 IndexedDB 写入失败重试与顺序上传，不依赖无头 Chrome 音频硬件时钟
      window.MediaRecorder = class FakeRecorder {
        static isTypeSupported() { return true; }
        constructor() { this.state = 'inactive'; this._t = 0; }
        start() {
          this.state = 'recording';
          let n = 0;
          this._t = setInterval(() => {
            if (this.state !== 'recording') return;
            this.ondataavailable?.({ data: new Blob([new Uint8Array(64).fill(++n)]) });
          }, 120);
        }
        stop() { clearInterval(this._t); this.state = 'inactive'; this.onstop?.(); }
      };
      const put = IDBObjectStore.prototype.put; window.__puts = 0;
      IDBObjectStore.prototype.put = function (...a) { if (++window.__puts === 2) throw new DOMException('满了', 'QuotaExceededError'); return put.apply(this, a); };
    });
    const sent = [];
    page.on('request', r => { const m = /chunks\/(\d+)$/.exec(r.url()); if (m && r.method() === 'PUT') sent.push(Number(m[1])); });
    await page.goto(`${base}/?key=chunk-token&lang=zh`);
    await page.waitForFunction(() => !document.getElementById('start').disabled);
    await page.click('#start');
    await page.waitForFunction(() => window.__puts >= 4);
    await until(() => new Set(sent).size >= 3, '三块都传出去');
    assert.deepEqual([...new Set(sent)].slice(0, 3), [0, 1, 2], '一块不缺、按顺序');
  } finally { await page.close(); app.closeAllConnections?.(); await new Promise(r => app.close(r)); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('录音室选麦克风：不列「默认」，写它指的那个真设备；上次选的拔掉了换到还接着的，插回来换回它，框里跟着变', { skip }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-mic-')), app = await createRecorderServer({ projectDir: dir, port: 0, token: 'mic-token' }), page = await browser.newPage();
  page.setDefaultTimeout(20000);
  try {
    await page.addInitScript(() => {
      localStorage.setItem('recorder-cam', 'off'); localStorage.setItem('recorder-mic', 'usb');
      AudioContext.prototype.resume = async () => {};
      const real = { inner: 'Inner Mic', usb: 'USB Mic' }; window.plugged = ['inner']; window.tracks = [];
      const m = navigator.mediaDevices;
      m.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'default', label: `Default - ${real[plugged[0]]}`, groupId: 'g' }, ...plugged.map(k => ({ kind: 'audioinput', deviceId: k, label: real[k], groupId: k }))];
      m.getUserMedia = async ({ audio }) => { const s = new AudioContext().createMediaStreamDestination().stream, k = audio.deviceId?.ideal, at = plugged.includes(k) ? k : 'default'; for (const x of s.getTracks()) { x.getSettings = () => ({ deviceId: at }); x.at = at === 'default' ? plugged[0] : at; tracks.push(x); } return s; };
      window.plug = list => { plugged = list; for (const x of tracks) if (!list.includes(x.at)) x.stop(); m.dispatchEvent(new Event('devicechange')); };
    });
    await page.goto(`http://127.0.0.1:${app.address().port}/?key=mic-token&lang=zh`);
    const at = v => page.waitForFunction(x => document.getElementById('mic').value === x, v), names = () => page.evaluate(() => [...document.getElementById('mic').options].map(o => o.textContent));
    await at('inner'); assert.deepEqual(await names(), ['Inner Mic']);
    await page.evaluate(() => plug(['inner', 'usb'])); await at('usb'); assert.deepEqual(await names(), ['Inner Mic', 'USB Mic']);
    await page.evaluate(() => plug(['inner'])); await at('inner'); assert.deepEqual(await names(), ['Inner Mic']);
  } finally { await page.close(); app.closeAllConnections?.(); await new Promise(r => app.close(r)); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('录像页：设备打开了才写「准备好了」；打不开写「还不能录」，不跟下面的红字打架，重开好了再变回来', { skip }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-rec-status-'));
  const server = await createRecorderServer({ projectDir: root, token: 'k', port: 0 });
  const page = await browser.newPage();
  const says = t => page.waitForFunction(t => document.getElementById('status').textContent === t, t);
  try {
    await page.addInitScript(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Fake Mic' }];
      let broken; const gate = new Promise((_, no) => { broken = no; });
      window.__break = () => broken(new Error('boom'));
      navigator.mediaDevices.getUserMedia = async () => { if (!window.__ok) await gate; const a = new AudioContext(); return a.createMediaStreamDestination().stream; };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/?key=k&lang=zh`);
    await says('正在打开…');
    await page.evaluate(() => window.__break());
    await says('还不能录');
    assert.match(await page.textContent('#error'), /打不开摄像头和麦克风/);
    await page.evaluate(() => { window.__ok = true; document.getElementById('cam').click(); });
    await says('准备好了');
    assert.equal(await page.isVisible('#error'), false);
  } finally {
    await page.close(); server.closeAllConnections?.(); await new Promise(r => server.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
