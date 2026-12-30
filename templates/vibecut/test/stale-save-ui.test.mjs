// 界面手里的版本旧了（页面睡着时、或推送没到之前文件被 Agent 改过）再存：在最新文件上重做这一步再存，不弹回原位；
// 重做不成（改的那段已经没了）才以文件为准退回。用平台的无头浏览器，没有就跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtioString, fromOtio } from '../engine/core/otio.mjs';
import { apply } from '../engine/core/ops.mjs';

import { openBrowser } from './_browser.mjs';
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
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 一条字幕轨两段字的工程，开好剪辑页
async function open(t, lines = ['甲', '乙']) {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-keep-')), app = await createStandaloneServer({ dir, port: 0 }), base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  t.after(async () => { await page.close(); await app.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc, p = createProject({ name: '示例' });
  const items = lines.map((text, i) => makeItem(p, { kind: 'text', start: i * 60, duration: 30, props: { text } }));
  p.tracks.unshift({ id: 't9', type: 'text', name: '', role: 'captions', locked: false, hidden: false, muted: false, items, extra: {} });
  await writeFile(doc, toOtioString(p));
  const url = `${base}/vibecut/doc?path=${encodeURIComponent(doc)}`;
  const outside = async op => {
    const res = await fetch(url, { cache: 'no-store' }), next = apply(fromOtio(JSON.parse(await res.text())), op).project;
    assert.equal((await fetch(url, { method: 'PUT', headers: { 'If-Match': res.headers.get('ETag') }, body: toOtioString(next) })).status, 200);
  };
  const texts = async () => fromOtio(JSON.parse(await readFile(doc, 'utf8'))).tracks.find(x => x.id === 't9').items.map(x => x.props.text);
  await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  return { dir, app, base, page, doc, ids: items.map(x => x.id), outside, texts };
}
const edit = (page, id, value) => page.evaluate(([i, v]) => { vibecut.act({ type: 'text', id: i, value: v }); }, [id, value]);

test('剪辑页：存的路上又做了一步，撞上别人改过，两步都在新版本上重做，一步不丢', { skip }, async t => {
  const { page, ids, outside, texts } = await open(t, ['甲', '乙', '丙']);
  await page.evaluate(() => window.cupcatSleep());
  await outside({ type: 'text', id: ids[2], value: '外改' });
  let release, reached;
  const held = new Promise(r => { release = r; }), sent = new Promise(r => { reached = r; });
  await page.route('**/vibecut/doc**', async route => { if (route.request().method() !== 'PUT') return route.continue(); reached(); await held; await route.continue(); });
  await edit(page, ids[0], '第一步');
  await sent;
  await edit(page, ids[1], '第二步');
  release();
  await page.evaluate(() => vibecut.saved());
  await page.evaluate(() => vibecut.saved());
  assert.deepEqual(await texts(), ['第一步', '第二步', '外改']);
});

test('剪辑页：断网时做的一步留着，连上后跟后面的一起在新版本上存上', { skip }, async t => {
  const { page, ids, outside, texts } = await open(t, ['甲', '乙', '丙']);
  await page.evaluate(() => window.cupcatSleep());
  let down = true;
  await page.route('**/vibecut/doc**', route => (down && route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await edit(page, ids[0], '断网时');
  await page.evaluate(() => vibecut.saved());
  await outside({ type: 'text', id: ids[2], value: '外改' });
  down = false;
  await edit(page, ids[1], '连上后');
  await page.evaluate(() => vibecut.saved());
  await page.evaluate(() => vibecut.saved());
  assert.deepEqual(await texts(), ['断网时', '连上后', '外改']);
});

test('剪辑页：正在字幕框里打字时 Agent 占了工程，写的字留着，解锁后存上', { skip }, async t => {
  const { hold } = await import('../engine/store.mjs');
  const { page, doc, ids, texts } = await open(t);
  await page.click('#side-tabs [data-tab="subs"]');
  const box = page.locator(`.sub-text[data-id="${ids[0]}"]`);
  await box.click();
  await box.fill('写到一半');
  const lease = await hold(doc, 'agent', { lease: 600, renew: 150, grace: 50, what: '换配图' });
  await page.waitForFunction(() => vibecut.locked);
  assert.equal(await page.evaluate(() => document.activeElement?.matches('textarea') || false), false, '锁着时不能接着打');
  assert.equal(await box.inputValue(), '写到一半');
  assert.deepEqual(await texts(), ['甲', '乙'], '锁着时不写');
  const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.status() === 200);
  await lease.release();
  await saved;
  assert.deepEqual(await texts(), ['写到一半', '乙']);
});

test('剪辑页：发布页改完标题马上切走再切回，标题不退回旧的；再动标签也不带旧标题', { skip }, async t => {
  const { page, dir } = await open(t);
  await mkdir(path.join(dir, 'project'), { recursive: true });
  const list = path.join(dir, 'project', 'deliverables.json');
  await writeFile(list, JSON.stringify({ copy: [{ name: '标题', text: '旧标题' }], tags: ['一', '二'] }));
  await page.click('#side-tabs [data-tab="publish"]');
  await page.waitForSelector('.pub-title');
  let release;
  const held = new Promise(r => { release = r; });
  const bodies = [];
  await page.route('**/vibecut/deliver**', async route => { if (route.request().method() === 'PUT') { bodies.push(JSON.parse(route.request().postData())); await held; } await route.continue(); });
  await page.fill('.pub-title', '新标题');
  await page.press('.pub-title', 'Enter');
  await page.click('#side-tabs [data-tab="media"]');
  await page.click('#side-tabs [data-tab="publish"]');
  release();
  await page.waitForFunction(() => document.querySelector('#publish .pub-title')?.value === '新标题');
  assert.deepEqual(bodies, [{ title: '新标题' }]);
});

test('剪辑页：拖素材时工程被改，松手后拖影收掉；工程文件读不懂时说一声、给重试，不一直转圈', { skip }, async t => {
  const { page, base, doc, ids, outside, dir } = await open(t);
  const p = fromOtio(JSON.parse(await readFile(doc, 'utf8')));
  p.media.m1 = { name: '图', url: `file://${path.join(dir, 'a.png')}`, duration: 0, video: true, width: 100, height: 100 };
  await writeFile(doc, toOtioString(p));
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  await page.click('#side-tabs [data-tab="media"]');
  const tile = await page.locator('#media-list .tile, #media-list [class*="tile"]').first().boundingBox();
  await page.mouse.move(tile.x + 20, tile.y + 20);
  await page.mouse.down();
  await page.mouse.move(tile.x + 60, tile.y + 60);
  await page.waitForSelector('.ghost');
  await outside({ type: 'text', id: ids[0], value: '外改' });
  await page.waitForFunction(id => vibecut.project.tracks.flatMap(t => t.items).find(x => x.id === id).props.text === '外改', ids[0]);
  await page.mouse.up();
  assert.equal(await page.locator('.ghost').count(), 0);
  await writeFile(doc, '{写坏了');
  await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
  await page.waitForFunction(() => /工程文件读不懂/.test(document.body.textContent));
  assert.equal(await page.locator('.cb-loading:visible').count(), 0);
  assert.equal(await page.locator('.boot-retry').count(), 1);
});

test('剪辑页：写进去了但回话断在半路，不重做一遍；服务一时写不进（500），这一步留着过会儿再存', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-lost-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    const p = createProject({ name: '示例' });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 90, props: { text: '甲' } })], extra: {} });
    await writeFile(doc, toOtioString(p));
    const items = async () => fromOtio(JSON.parse(await readFile(doc, 'utf8'))).tracks.find(t => t.id === 't9').items;
    let mode = '', puts = 0;
    await page.route('**/vibecut/doc?**', async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      puts++;
      if (mode === 'lost') { mode = ''; await route.fetch(); return route.abort(); }
      if (mode === '500') { mode = ''; return route.fulfill({ status: 500, body: '写不进' }); }
      return route.continue();
    });
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    const id = p.tracks[0].items[0].id;
    // 分割：写进去了、回话断了，紧接着又改了一步字。最后只分割一次，后做的那步也存上
    mode = 'lost';
    await page.evaluate(id => { vibecut.act({ type: 'split', at: 30, ids: [id] }); }, id);
    await page.waitForFunction(() => document.body.textContent.includes('没存进去'));
    assert.equal((await items()).length, 2, '其实写进去了');
    await page.evaluate(id => { vibecut.act({ type: 'text', id, value: '后做的' }); }, id);
    for (const end = Date.now() + 10000; Date.now() < end && !(await items()).some(x => x.props.text === '后做的');) await new Promise(r => setTimeout(r, 50));
    await page.evaluate(() => vibecut.saved());
    assert.deepEqual((await items()).map(x => [x.start, x.duration]), [[0, 30], [30, 60]], '没多切一刀');
    assert.equal(await page.evaluate(() => vibecut.project.tracks.find(t => t.id === 't9').items.length), 2);
    // 500：改动还在界面上，过一会儿自己存上
    mode = '500'; puts = 0;
    await page.evaluate(id => { vibecut.act({ type: 'text', id, value: '不能丢' }); }, id);
    for (const end = Date.now() + 10000; Date.now() < end && !(await items()).some(x => x.props.text === '不能丢');) await new Promise(r => setTimeout(r, 50));
    assert.ok((await items()).some(x => x.props.text === '不能丢')); assert.equal(puts, 2);
  } finally { await page.close(); await app.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('剪辑页：上一步还没存上就点开以前的一版看，补存的是手上这一版，不是正在看的那版；关掉以后还在', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-view-')), app = await createStandaloneServer({ dir, port: 0 }), base = `http://127.0.0.1:${app.port}`, page = await browser.newPage();
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc, word = p => p.tracks.find(t => t.id === 't9').items[0].props.text;
    const film = text => { const p = createProject({ name: '示例' }); p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { id: 'a1', kind: 'text', start: 0, duration: 30, props: { text } })], extra: {} }); return p; };
    await writeFile(doc, toOtioString(film('现在的')));
    const json = (r, x) => r.fulfill({ status: 200, contentType: 'application/json', body: typeof x === 'string' ? x : JSON.stringify(x) });
    const answers = { cues: { id: 'v', variant: '', cues: [], rev: 'r' }, tree: { head: 'n2', ask: null, nodes: [{ id: 'n1', parent: null, at: 1, label: '最早留下的', kind: 'start' }, { id: 'n2', parent: 'n1', at: 2, label: '现在', kind: 'notes' }] }, doc: toOtioString(film('以前的')), changes: { changes: [] } };
    await page.route('**/edit/cut/**', r => { const x = answers[new URL(r.request().url()).pathname.split('/').at(-1)]; return x ? json(r, x) : r.fulfill({ status: 404, body: '{}' }); });
    // 第一次存回 500；补存的那次等到放行
    let puts = 0, again, letGo; const retried = new Promise(r => { again = r; }), open = new Promise(r => { letGo = r; });
    await page.route('**/vibecut/doc?**', async r => { if (r.request().method() !== 'PUT') return r.continue(); if (!puts++) return r.fulfill({ status: 500, body: '没存上' }); await open; await r.continue(); again(); });
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`);
    await page.waitForFunction(() => document.body.dataset.ready === '1' && window.vibecut.notes?.state.ready);
    await page.evaluate(async () => { vibecut.act({ type: 'text', id: 'a1', value: '刚改的' }); await vibecut.saved(); });
    await page.evaluate(async () => { await vibecut.notes.tree.open(); document.querySelector('.vt-row[data-node="n1"]').click(); });
    await page.waitForFunction(() => document.body.hasAttribute('data-viewing'));
    assert.equal(word(await page.evaluate(() => vibecut.project)), '以前的', '画面上是以前的那版');
    letGo(); await retried; await page.evaluate(() => vibecut.saved());
    assert.equal(word(fromOtio(JSON.parse(await readFile(doc, 'utf8')))), '刚改的', '文件里是手上这一版');
    await page.evaluate(() => vibecut.notes.tree.shut());
    await page.waitForFunction(() => !document.body.hasAttribute('data-viewing'));
    assert.equal(word(await page.evaluate(() => vibecut.project)), '刚改的');
  } finally {
    await page.close(); await app.close?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
