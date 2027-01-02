// 剪辑页在窄屏（如 390×844，无 Mobile UA）下不把右侧栏硬裁切出视口，桌面端仍保持左右并排。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';

import { openBrowser } from './_browser.mjs';
const browser = openBrowser ? await openBrowser() : null;
test.after(() => browser?.close());

test('窄屏（390×844）上下堆叠不裁切右侧栏，桌面端（1280×800）保持左右并排', { skip: !browser && '没有无头浏览器' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vc-narrow-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc;
    await mkdir(path.dirname(doc), { recursive: true });
    const p = createProject({ name: '示例' });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 3 * p.fps, props: { text: '字' } })], extra: {} });
    await writeFile(doc, JSON.stringify(toOtio(p)));
    await page.goto(`${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=en`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');

    const narrow = await page.evaluate(() => {
      const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      const tabs = [...document.querySelectorAll('#side-tabs button[data-tab]:not([hidden])')].map(b => {
        const rect = b.getBoundingClientRect();
        return { tab: b.dataset.tab, left: rect.left, right: rect.right, width: rect.width };
      });
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        player: r('player'),
        side: r('side'),
        tabs,
      };
    });
    assert.ok(narrow.scrollWidth <= narrow.innerWidth + 1, `页面不横向溢出：${narrow.scrollWidth} vs ${narrow.innerWidth}`);
    assert.ok(narrow.side.left >= 0 && narrow.side.right <= narrow.innerWidth + 1, `侧栏在视口内：${JSON.stringify(narrow.side)}`);
    assert.ok(narrow.side.width >= 350 && narrow.side.height >= 120, `侧栏有足够尺寸：${JSON.stringify(narrow.side)}`);
    assert.ok(narrow.side.top >= narrow.player.bottom - 2, `窄屏侧栏堆叠在播放器下方：player=${JSON.stringify(narrow.player)}, side=${JSON.stringify(narrow.side)}`);
    for (const t of narrow.tabs) {
      assert.ok(t.left >= 0 && t.right <= narrow.innerWidth + 1 && t.width > 0, `页签 ${t.tab} 完整可见：${JSON.stringify(t)}`);
    }

    // 切到桌面端宽度：恢复左右并排
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(() => document.getElementById('side').getBoundingClientRect().left >= document.getElementById('player').getBoundingClientRect().right - 2, null, { timeout: 5000 });
    const wide = await page.evaluate(() => {
      const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, width: b.width }; };
      return { player: r('player'), side: r('side') };
    });
    assert.ok(wide.side.left >= wide.player.right - 2, `桌面端左右并排：player=${JSON.stringify(wide.player)}, side=${JSON.stringify(wide.side)}`);
    assert.ok(wide.side.right <= 1281, `桌面端侧栏不溢出：${JSON.stringify(wide.side)}`);

    // 宽屏全屏 safe.exit = 48 时，#side-head 避让 --safe-exit，#layout-switch 不被右上角退出钮遮挡（两栏与三栏均如此）
    await page.evaluate(() => window.postMessage({ catbox: 'safe', top: 0, right: 0, bottom: 0, left: 0, exit: 48 }, '*'));
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--safe-exit').trim() === '48px');
    for (const mode of ['two', 'three']) {
      await page.click(`#layout-switch button[data-layout="${mode}"]`);
      const m = await page.evaluate(() => ({
        vw: window.innerWidth,
        padRight: parseFloat(getComputedStyle(document.getElementById('side-head')).paddingRight),
        swRight: document.getElementById('layout-switch').getBoundingClientRect().right,
      }));
      assert.equal(m.padRight, 56, `${mode} 栏 #side-head padding-right 应为 8 + 48`);
      assert.ok(m.swRight <= m.vw - 48 + 0.5, `${mode} 栏 #layout-switch 右缘应 <= viewportWidth - 48：${JSON.stringify(m)}`);
    }

    // 切回窄屏：侧栏堆叠在下方，#side-head padding-right 恢复 8px
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.getElementById('side-head')).paddingRight) === 8);
  } finally {
    await page.close();
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('右栏各种宽度：工具条放不下就横滑、不把右边撑出去，菜单不被裁；没选片段时「属性」说怎么用；还没有视频时写下一步', { skip: !browser && '没有无头浏览器' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vc-bar-')), app = await createStandaloneServer({ dir, port: 0 }), base = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  try {
    const doc = (await fetch(`${base}/api/health`).then(r => r.json())).doc, at = `${base}/vibecut/?file=${encodeURIComponent(doc)}&lang=zh`;
    await page.goto(at);
    await page.waitForFunction(() => /先导入素材/.test(document.querySelector('#no-video')?.textContent || ''));
    await mkdir(path.dirname(doc), { recursive: true });
    const p = createProject({ name: '示例' });
    p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 3 * p.fps, props: { text: '字' } })], extra: {} });
    await writeFile(doc, JSON.stringify(toOtio(p)));
    await page.goto(at);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    for (const width of [390, 560, 644, 680, 700, 720, 800, 1200]) {
      await page.setViewportSize({ width, height: 900 });
      const got = await page.evaluate(() => {
        const bar = document.getElementById('toolbar'); bar.scrollLeft = 1e4;
        const last = bar.querySelector('.tb-group:last-child > :last-child').getBoundingClientRect(), out = ['side-head', 'side', 'toolbar', 'workspace'].filter(id => document.getElementById(id).getBoundingClientRect().right > innerWidth + 1);
        bar.scrollLeft = 0;
        return { out, last: last.right <= innerWidth + 1 };
      });
      assert.deepEqual(got, { out: [], last: true }, `${width}`);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));   // 滑动会收菜单，等它的 scroll 事件过去
      const menu = await page.evaluate(() => { const b = document.querySelector('[data-action="tool"]'); b.click(); const m = b.parentElement.querySelector('.tb-menu'), r = m.getBoundingClientRect(), on = m.contains(document.elementFromPoint(r.left + 20, r.top + 12)); b.click(); return [on, r.left >= 0 && r.right <= innerWidth]; });
      assert.deepEqual(menu, [true, true], `${width} 的工具菜单`);
    }
    await page.click('#side-tabs [data-tab="props"]');
    assert.match(await page.textContent('#props'), /在时间轴上点一段/);
  } finally { await page.close(); await app.close?.(); await rm(dir, { recursive: true, force: true }); }
});
