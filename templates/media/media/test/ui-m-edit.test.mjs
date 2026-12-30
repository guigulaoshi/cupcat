// 手机剪辑网页（/m/edit）：用无界面 Chrome 按手机的屏幕大小，带手机钥匙从局域网入口进，点开假项目，预览里两个版本的成片都出得来、「发布」有标题，素材列得出来。帮手在 browser.mjs、phone-project.mjs。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CHROME, sleep, browser } from './browser.mjs';
import { phoneProject, NAME, TITLE } from './phone-project.mjs';

test('手机剪辑网页：钥匙进得来，项目在清单里；预览两个版本的成片都出完、真能放，「发布」有标题，素材有原片', { skip: !existsSync(CHROME) && '这台机器上没有 Chrome，跳过界面测试', timeout: 300000 }, async () => {
  const { port, key, close } = await phoneProject();
  // 测试证书是自签名的
  let b;
  try {
    b = await browser({ args: ['--ignore-certificate-errors'] });
    await b.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });
    await b.send('Page.navigate', { url: `https://127.0.0.1:${port}/e/${key}` });
    // 等到页面里这个表达式成立；等不到报出页面上的字
    const until = async (cond, what, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await b.run(cond).catch(() => false)) return; await sleep(250); }
      throw new Error(`等不到${what}；页面上是：${(await b.run('document.body?.innerText || ""').catch(() => '')).slice(0, 400)}`);
    };
    const has = (text, scope = 'document') => `[...${scope}.querySelectorAll('*')].some(n => n.childElementCount === 0 && n.textContent.trim() === ${JSON.stringify(text)})`;
    // 点写着这段字的那一个（点到字上，事件冒泡给它所在的按钮或条目）
    const click = text => b.run(`(() => { [...document.querySelectorAll('*')].find(n => n.childElementCount === 0 && n.textContent.trim() === ${JSON.stringify(text)}).click(); return true; })()`);
    await until(has(NAME), '项目清单里的假项目');
    await click(NAME);
    await until(`!!document.querySelector('[data-tab=view]')`, '项目页的页签');
    await b.run(`document.querySelector('[data-tab=view]').click()`);
    // 开着的那一块预览（没有 data-off 的 iframe）
    const frame = `document.querySelector('#vstage iframe:not([data-off])')?.contentDocument`;
    const film = async label => {
      await until(has(label), `版本「${label}」`);
      await click(label);
      await until(`(d => d?.getElementById('note')?.matches(':empty') && d.getElementById('tl-dur').textContent === '00:03')(${frame})`, `${label}出完（片长 3 秒）`, 120000);
      // 出完的片子真能放：像人一样点播放（播放器 preload="none"，不点不下载），读出片长、画面有尺寸（手机浏览器都会放 HLS；这台 Chrome 不会的只查出完）
      const plays = await b.run(`document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''`);
      if (plays) await b.run(`(() => { const v = (${frame}).getElementById('v'); v.muted = true; v.play().catch(() => {}); return true; })()`);
      if (plays) await until(`(() => { const v = (${frame}).getElementById('v'); return v.readyState >= 1 && Math.round(v.duration) === 3 && v.videoWidth > 0; })()`, `${label}的播放器读出片子`);
    };
    await film('中文版');
    await film('中英双语版');
    await b.run(`(${frame}).querySelector('[data-card=assets]').click()`);
    await until(`(() => {
      const imgs = [...(${frame}).querySelectorAll('#a-list img')];
      return imgs.length === 3 && imgs.every(img => img.complete && img.naturalWidth > 0);
    })()`, '剪辑素材里的三张视频缩略图', 5000);
    assert.deepEqual(await b.run(`Promise.all([...(${frame}).querySelectorAll('#a-list img')].map(async img => (await fetch(img.src)).headers.get('content-type')))`), ['image/jpeg', 'image/jpeg', 'image/jpeg']);
    await click('发布');
    await until(`(${frame})?.body?.innerText.includes(${JSON.stringify(TITLE)})`, '「发布」页的标题');
    await b.run(`document.querySelector('[data-tab=files]').click()`);
    await until(`document.getElementById('files')?.innerText.includes('原片')`, '素材页');
    await until(`(() => {
      const imgs = [...document.querySelectorAll('#filelist img')];
      return imgs.length === 3 && imgs.every(img => img.complete && img.naturalWidth > 0);
    })()`, '手机素材列表里的三张视频缩略图', 5000);
    await b.run(`document.querySelector('#filelist img').closest('button').click()`);
    assert.equal(await b.run(`new URL(document.querySelector('#viewer video').poster).searchParams.get('thumb')`), '1');
    assert.equal(await b.run(`document.querySelector('#viewer video').paused`), true);
    // 从手机传一个文件：真服务收下，这一行收起，清单里多一条
    const dir = await mkdtemp(path.join(tmpdir(), 'm-edit-up-')), file = path.join(dir, '手机传的.png');
    try {
      await writeFile(file, 'png');
      await b.run(`document.querySelector('#viewer .close').click()`);
      const { root } = (await b.send('DOM.getDocument')).result;
      const { nodeId } = (await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#pick' })).result;
      await b.send('DOM.setFileInputFiles', { nodeId, files: [file] });
      await until(`document.getElementById('jobs').childElementCount === 0 && document.getElementById('filelist').innerText.includes('手机传的')`, '传上去的文件进了清单', 10000);
    } finally { await rm(dir, { recursive: true, force: true }); }
    assert.deepEqual(b.errors, [], '页面里有脚本出错');
  } finally { await b?.close(); await close(); }
});
