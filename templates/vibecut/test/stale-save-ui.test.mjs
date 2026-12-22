// 界面手里的版本旧了（页面睡着时、或推送没到之前文件被 Agent 改过）再存：在最新文件上重做这一步再存，不弹回原位；
// 重做不成（改的那段已经没了）才以文件为准退回。用平台的无头浏览器，没有就跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtioString, fromOtio } from '../engine/core/otio.mjs';
import { apply } from '../engine/core/ops.mjs';

const { openBrowser } = await import(new URL('../../../platform/test/_browser.mjs', import.meta.url)).catch(() => ({}));
const browser = openBrowser ? await openBrowser() : null;
const skip = !browser && '没有无头浏览器';
test.after(() => browser?.close());

test('剪辑页：文件在界面不知道时被改过，拖动这一步在新版本上重做后存进去，不弹回', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-stale-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage();
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    const a = makeItem(p, { kind: 'text', start: 0, duration: 30, props: { text: '甲' } });
    const b = makeItem(p, { kind: 'text', start: 60, duration: 30, props: { text: '乙' } });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [a, b], extra: {} });
    await writeFile(doc, toOtioString(p));
    const url = `${base}/vibecut/doc?path=${encodeURIComponent(doc)}`;
    // 外面改一步（像 Agent 用命令行改）：走带版本的写入
    const outside = async op => {
      const res = await fetch(url, { cache: 'no-store' });
      const next = apply(fromOtio(JSON.parse(await res.text())), op).project;
      const put = await fetch(url, { method: 'PUT', headers: { 'If-Match': res.headers.get('ETag') }, body: toOtioString(next) });
      assert.equal(put.status, 200);
    };
    const onDisk = async () => fromOtio(JSON.parse(await readFile(doc, 'utf8'))).tracks.find(t => t.id === 't9').items;

    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');

    // 页面睡着（切走），这时外面改了甲；醒来后马上拖乙——不等推送
    await page.evaluate(() => window.cupcatSleep());
    await outside({ type: 'text', id: a.id, value: '外改' });
    await page.evaluate(async id => {
      window.cupcatWake();
      vibecut.act({ type: 'move', ids: [id], track: 't9', at: 120 });
      await vibecut.saved();
    }, b.id);
    let items = await onDisk();
    assert.equal(items.find(x => x.id === a.id).props.text, '外改');
    assert.equal(items.find(x => x.id === b.id).start, 120);

    // 推送停着（睡着）时外面又改了一次，界面不醒直接改：靠存的时候撞上冲突再重做
    await page.evaluate(() => window.cupcatSleep());
    await outside({ type: 'text', id: a.id, value: '再改' });
    await page.evaluate(async id => { vibecut.act({ type: 'text', id, value: '界面改' }); await vibecut.saved(); }, b.id);
    items = await onDisk();
    assert.equal(items.find(x => x.id === a.id).props.text, '再改');
    assert.equal(items.find(x => x.id === b.id).props.text, '界面改');
    assert.equal(await page.evaluate(id => vibecut.project.tracks.find(t => t.id === 't9').items.find(x => x.id === id).props.text, a.id), '再改');

    // 外面把乙删了，界面还在改乙：做不成，以文件为准退回，提示说清楚
    await outside({ type: 'delete', ids: [b.id] });
    await page.evaluate(async id => { vibecut.act({ type: 'text', id, value: '改不成' }); await vibecut.saved(); }, b.id);
    items = await onDisk();
    assert.equal(items.some(x => x.id === b.id), false);
    assert.equal(await page.evaluate(id => vibecut.project.tracks.find(t => t.id === 't9').items.some(x => x.id === id), b.id), false);
    await page.waitForFunction(() => document.body.textContent.includes('工程刚被改过'));
  } finally {
    await page.close();
    await app.close?.();
  }
});

test('剪辑页：拖到一半 Agent 占了工程，这一下照样拖完不缩回；先留着，等 Agent 改完解锁后在新版本上存上', { skip }, async () => {
  const { hold, writeDoc, readDoc } = await import('../engine/store.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-lockdrag-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    const a = makeItem(p, { kind: 'text', start: 0, duration: 90, props: { text: '甲' } });
    const b = makeItem(p, { kind: 'text', start: 120, duration: 90, props: { text: '乙' } });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [a, b], extra: {} });
    await writeFile(doc, toOtioString(p));
    const onDisk = async () => fromOtio(JSON.parse(await readFile(doc, 'utf8'))).tracks.find(t => t.id === 't9').items;
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');

    // 按住乙的尾巴往左拖，拖到一半 Agent 占住工程
    const box = await page.locator(`[data-id="${b.id}"]`).first().boundingBox();
    const x = box.x + box.width - 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let k = 1; k <= 5; k++) await page.mouse.move(x - k * 8, y);
    const lease = await hold(doc, 'agent', { lease: 600, renew: 150, grace: 50, what: '换配图' });
    await page.waitForFunction(() => vibecut.lockPending || vibecut.locked);
    for (let k = 6; k <= 10; k++) await page.mouse.move(x - k * 8, y);
    await page.mouse.up();
    const shorter = await page.evaluate(id => vibecut.project.tracks.flatMap(t => t.items).find(x => x.id === id).duration, b.id);
    assert.ok(shorter < 90, '松手后界面上是拖过的长度，没缩回去');
    await page.waitForFunction(() => vibecut.locked);
    await page.waitForFunction(() => document.querySelector('#agent-doing small')?.textContent.includes('留着'));
    await page.evaluate(() => vibecut.saved());
    assert.equal((await onDisk()).find(x => x.id === b.id).duration, 90, '锁着时不写');

    // Agent 这时改了甲；改完放手
    const { project: cur, rev } = await readDoc(doc);
    await writeDoc(doc, apply(cur, { type: 'text', id: a.id, value: 'Agent 改' }).project, { rev });
    await lease.release();
    await page.waitForFunction(() => !vibecut.locked, null, { timeout: 5000 });
    // 解锁后界面把留着的那一步存上：等到文件里出现拖过的长度
    for (let i = 0; i < 50 && (await onDisk()).find(x => x.id === b.id).duration !== shorter; i++) await new Promise(r => setTimeout(r, 100));
    await page.evaluate(() => vibecut.saved());
    const items = await onDisk();
    assert.equal(items.find(x => x.id === a.id).props.text, 'Agent 改');
    assert.equal(items.find(x => x.id === b.id).duration, shorter);
  } finally {
    await page.close();
    await app.close?.();
  }
});
