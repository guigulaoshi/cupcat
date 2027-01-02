// VibeCut 独立运行测试：验证零 CatBox/cupcat 依赖，可直接通过 --dir 与 --port 启动时间轴、预览页与录音室。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStandaloneServer } from '../server.mjs';

test('standalone server: health, desktop vibecut, doc GET/PUT, mobile film & recorder', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vibecut-standalone-'));
  const app = await createStandaloneServer({ dir, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const h = await fetch(`${base}/api/health`).then(r => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.mode, 'standalone');
    assert.equal(h.dir, dir);

    // 桌面根路径跳转 /vibecut/?file=（可编辑：经 /vibecut/doc 读写；?doc= 只是当作网址读一次，时间线会是空的）
    const rootDesktop = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(rootDesktop.status, 302);
    assert.match(rootDesktop.headers.get('location') || '', /^\/vibecut\/\?file=/);

    // 剪辑页要的界面语言文件不 404（有底座用底座的，没有给空脚本）
    for (const f of ['/lang.js', '/lang-en.js']) assert.equal((await fetch(`${base}${f}`)).status, 200, f);
    // 跟自媒体模板放在一起时（CatBox 和导出的 cupcat 仓库都是 templates/vibecut 挨着 templates/media）拿到的是真词典，切英文才有字
    assert.match(await fetch(`${base}/lang-en.js`).then(r => r.text()), /CUPCAT_EN/, '拿到自媒体的英文词典');

    // 手机 UA 根路径跳转 /film
    const rootPhone = await fetch(`${base}/`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile' },
    });
    assert.equal(rootPhone.status, 302);
    assert.equal(rootPhone.headers.get('location'), '/film');

    // /vibecut/ 页面可读，独立模式下排期接口返回空列表不报 404
    const ui = await fetch(`${base}/vibecut/`);
    assert.equal(ui.status, 200);
    assert.match(await ui.text(), /<!doctype html>/i);
    assert.deepEqual(await fetch(`${base}/api/edit/sessions?offset=0&limit=200`).then(r => (assert.equal(r.status, 200), r.json())), { sessions: [] });
    assert.deepEqual(await fetch(`${base}/api/calendar`).then(r => (assert.equal(r.status, 200), r.json())), { videos: [] });

    // 设置页列得出功能；这里没有对话，「更改」把话交回页面
    assert.ok((await fetch(`${base}/edit/cut/functions`).then(r => r.json())).functions.length > 5);
    const ask = await fetch(`${base}/edit/cut/functions/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ function: 'denoise', lang: 'en' }) });
    assert.equal(ask.status, 409); assert.match((await ask.json()).words, /^Change how “Denoise” is done/);

    // /vibecut/doc 可读可写
    const docUrl = `${base}/vibecut/doc?path=${encodeURIComponent(h.doc)}`;
    const getDoc = await fetch(docUrl);
    assert.equal(getDoc.status, 200);
    const etag = getDoc.headers.get('etag');
    const raw = await getDoc.text();
    const putDoc = await fetch(docUrl, { method: 'PUT', headers: { 'If-Match': etag }, body: raw });
    assert.equal(putDoc.status, 200);

    // /film 可读
    const film = await fetch(`${base}/film?lang=zh`);
    assert.equal(film.status, 200);
    assert.match(await film.text(), /暂无可预览成片/);
    // 看片页按 ?lang= 出字，没写的看浏览器语言（zh 开头走中文，其余英文）
    const filmIn = async (q, accept) => (await fetch(`${base}/film${q}`, { headers: { 'Accept-Language': accept } })).text();
    for (const text of [await filmIn('?lang=en', 'zh-CN'), await filmIn('', 'fr-FR')]) { assert.match(text, /<html lang="en">/); assert.match(text, /No finished video yet/); assert.doesNotMatch(text, /[\u4e00-\u9fff]/); }
    assert.match(await filmIn('', 'zh-CN,zh;q=0.9'), /暂无可预览成片/);

    // /recorder?phone=1&lang=zh&tone=dark 在同端口下挂载 /recorder/<id>/ 并重定向，保留 lang/tone；两个请求同时进来只起一份，转去同一个地址、同一个口令，且子资源和 API 都能同端口访问
    const [rec, rec2] = await Promise.all([1, 2].map(() => fetch(`${base}/recorder?phone=1&lang=zh&tone=dark`, { redirect: 'manual' })));
    assert.equal(rec.status, 302);
    const recLoc = rec.headers.get('location') || '';
    assert.match(recLoc, /^\/recorder\/[0-9a-f]{12}\/\?/);
    assert.match(recLoc, /phone=1/);
    assert.match(recLoc, /lang=zh/);
    assert.match(recLoc, /tone=dark/);
    assert.equal(rec2.headers.get('location'), recLoc, '同时进来的两个请求拿到同一个录音室和口令');
    const recPage = await fetch(new URL(recLoc, base));
    assert.equal(recPage.status, 200);
    const recCookie = (recPage.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(recCookie, '同端口反代应透传 Set-Cookie');
    const recBase = new URL(recLoc, base).pathname;
    const recCss = await fetch(`${base}${recBase}style.css`, { headers: { Cookie: recCookie } });
    assert.equal(recCss.status, 200, '同端口反代子资源应可读');
    const recCtx = await fetch(`${base}${recBase}api/context`, { headers: { Cookie: recCookie } });
    assert.equal(recCtx.status, 200, '同端口反代 API 应可读');
    assert.equal((await recCtx.json()).projectDir, dir);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('剪辑模板单独拿出去也能跑：程序里静态、动态引用的都在模板自己目录里，不伸到平台和别的模板', async () => {
  const root = path.resolve(import.meta.dirname, '..'), bad = [];
  let files = 0;
  for (const e of await readdir(root, { withFileTypes: true, recursive: true })) {
    const f = path.join(e.parentPath, e.name), rel = path.relative(root, f);
    if (!e.isFile() || !/\.m?js$/.test(e.name) || /(^|[\\/])(node_modules|test|vendor|\.[^\\/]+)[\\/]/.test(rel)) continue;
    files++;
    for (const [, , spec] of (await readFile(f, 'utf8')).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew URL\(\s*)(['"`])(\.[^'"`\n]*)\1/g)) {
      if (/\/$/.test(spec)) continue;   // 目录：找工作区用的，不是引用程序
      const to = path.resolve(path.dirname(f), spec.split('${')[0]);
      if (to !== root && !to.startsWith(root + path.sep)) bad.push(`${rel} → ${spec}`);
    }
  }
  assert.ok(files > 40, `只扫到 ${files} 个文件`);
  assert.deepEqual(bad, []);
});

test('多项目模式（CatBox）：/open?dir= 打开哪个项目就编辑哪个，只认 CatBox 项目目录，开过的都能读', async () => {
  const { mkdir: mk, symlink, writeFile: wf } = await import('node:fs/promises');
  const top = await mkdtemp(path.join(os.tmpdir(), 'vibecut-multi-'));
  const a = path.join(top, 'a'), b = path.join(top, 'b'), plain = path.join(top, 'plain'), rootOnly = path.join(top, 'chats-root');
  for (const d of [a, b]) {
    await mk(path.join(d, '.catbox'), { recursive: true });
    await wf(path.join(d, '.catbox', 'chat.json'), JSON.stringify({ id: path.basename(d) }));
  }
  await mk(path.join(rootOnly, '.catbox'), { recursive: true });
  await mk(plain, { recursive: true });
  const app = await createStandaloneServer({ dir: top, port: 0, multi: true });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    // 还没开项目：根路径给说明页，不报错
    const idle = await fetch(`${base}/?lang=zh`);
    assert.equal(idle.status, 200);
    assert.match(await idle.text(), /剪辑项目/);
    assert.doesNotMatch(await (await fetch(`${base}/?lang=en`)).text(), /[\u4e00-\u9fff]/);
    // 不是 CatBox 项目的目录、没有 .catbox/chat.json 的顶层目录、相对路径都不认
    assert.equal((await fetch(`${base}/open?dir=${encodeURIComponent(plain)}`, { redirect: 'manual' })).status, 400);
    assert.equal((await fetch(`${base}/open?dir=${encodeURIComponent(rootOnly)}`, { redirect: 'manual' })).status, 400);
    assert.equal((await fetch(`${base}/open?dir=a`, { redirect: 'manual' })).status, 400);
    // 只许本机的页面嵌；网络路径当场拒绝、不去连那台主机（192.0.2.0/24 是保留地址，在 Windows 上去连它要等好几秒才超时）
    assert.match(idle.headers.get('content-security-policy') || '', /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\*/);
    const at = performance.now(), far = encodeURIComponent('//192.0.2.34/s');
    assert.equal((await fetch(`${base}/open?dir=${far}`, { redirect: 'manual' })).status, 400);
    assert.ok(performance.now() - at < 2000, '去连那台主机了');
    // 开 a，再开 b：各自建好工程，跳到各自的剪辑页；两份工程都能读
    for (const d of [a, b]) {
      const r = await fetch(`${base}/open?dir=${encodeURIComponent(d)}`, { redirect: 'manual' });
      assert.equal(r.status, 302);
      const doc = path.join(d, 'project', '剪辑.otio');
      assert.equal(r.headers.get('location'), `/vibecut/?file=${encodeURIComponent(doc)}`);
      assert.ok(await readFile(doc, 'utf8'));
    }
    for (const d of [a, b]) assert.equal((await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(path.join(d, 'project', '剪辑.otio'))}`)).status, 200, d);
    const at2 = performance.now();
    for (const p of ['doc', 'file']) assert.equal((await fetch(`${base}/vibecut/${p}?path=${far}%2Fx.otio`)).status, 404, p);
    assert.ok(performance.now() - at2 < 2000, '去连那台主机了');
    // 用户的图片也不许别的网站嵌；SVG 直接打开时里面的脚本不许跑
    await wf(path.join(a, '图.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    const svg = await fetch(`${base}/vibecut/file?path=${encodeURIComponent(path.join(a, '图.svg'))}`), csp = svg.headers.get('content-security-policy') || '';
    assert.deepEqual([svg.status, svg.headers.get('content-type'), svg.headers.get('x-content-type-options')], [200, 'image/svg+xml', 'nosniff']);
    assert.match(csp, /^sandbox; default-src 'none'/); assert.match(csp, /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\*/);
    // 软链越界到项目外的文件以及 .local 下的敏感文件都不给读
    const outside = path.join(top, 'outside.mp4');
    await wf(outside, 'secret');
    await symlink(outside, path.join(a, 'leak.mp4'));
    assert.equal((await fetch(`${base}/vibecut/file?path=${encodeURIComponent(path.join(a, 'leak.mp4'))}`)).status, 404);
    await mk(path.join(a, '.local'), { recursive: true });
    await wf(path.join(a, '.local', 'token.txt'), 'secret');
    assert.equal((await fetch(`${base}/vibecut/file?path=${encodeURIComponent(path.join(a, '.local', 'token.txt'))}`)).status, 404);
    // 没开过的目录里的工程读不到
    await mk(path.join(plain, 'project'), { recursive: true });
    await wf(path.join(plain, 'project', 'x.otio'), '{}');
    assert.notEqual((await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(path.join(plain, 'project', 'x.otio'))}`)).status, 200);
  } finally {
    await app.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('多项目模式：看片、录音各认各的项目；开别的项目不断掉正在录的；一个请求出错服务照常', async t => {
  const { mkdir: mk, writeFile: wf } = await import('node:fs/promises');
  const say = console.error; console.error = () => {}; t.after(() => { console.error = say; });
  const top = await mkdtemp(path.join(os.tmpdir(), 'vibecut-two-')), dirs = ['a', 'b'].map(n => path.join(top, n));
  const phone = { redirect: 'manual', headers: { 'User-Agent': 'iPhone Mobile' } };
  for (const d of dirs) {
    await mk(path.join(d, '.catbox'), { recursive: true }); await mk(path.join(d, 'final'), { recursive: true });
    await wf(path.join(d, '.catbox', 'chat.json'), '{}'); await wf(path.join(d, 'final', '成片.mp4'), `片 ${path.basename(d)}`);
  }
  const app = await createStandaloneServer({ dir: top, port: 0, multi: true }), base = `http://127.0.0.1:${app.port}`;
  try {
    const films = [];
    for (const d of dirs) films.push((await fetch(`${base}/open?dir=${encodeURIComponent(d)}`, phone)).headers.get('location'));
    for (const [i, f] of films.entries()) {
      const src = /<video[^>]* src="([^"]+)"/.exec(await (await fetch(base + f)).text())[1];
      assert.equal(await (await fetch(base + src)).text(), `片 ${'ab'[i]}`);
    }
    const rec = async d => (await fetch(`${base}/recorder?dir=${encodeURIComponent(d)}`, { redirect: 'manual' })).headers.get('location');
    const first = await rec(dirs[0]);
    const other = await rec(dirs[1]);
    await fetch(`${base}/open?dir=${encodeURIComponent(dirs[1])}`, phone);
    assert.match(first, /^\/recorder\/[0-9a-f]{12}\/\?/);
    assert.match(other, /^\/recorder\/[0-9a-f]{12}\/\?/);
    assert.notEqual(new URL(first, base).pathname, new URL(other, base).pathname);
    assert.equal((await fetch(new URL(first, base))).status, 200, '开了别的项目，a 的录音页还在');
    assert.equal(await rec(dirs[0]), first);
    // 交付清单里有空的一条照样读得出别的；同名封面覆盖后 URL 指纹变化、返回新内容且禁缓存
    const doc = path.join(dirs[0], 'project', '剪辑.otio');
    await wf(path.join(dirs[0], 'final', 'a.png'), 'old-cover');
    await wf(path.join(dirs[0], 'project', 'deliverables.json'), JSON.stringify({ covers: [null, { name: '封面', path: 'final/a.png' }], copy: [null, { name: '标题', text: '甲' }] }));
    const got = await (await fetch(`${base}/vibecut/deliver?path=${encodeURIComponent(doc)}`)).json();
    assert.deepEqual([got.covers.length, got.copy.map(c => c.text)], [1, ['甲']]);
    assert.match(got.covers[0].url, /&v=\d+-\d+$/);
    const rOld = await fetch(`${base}${got.covers[0].url}`);
    assert.equal(rOld.headers.get('cache-control'), 'no-store');
    assert.equal(await rOld.text(), 'old-cover');
    await wf(path.join(dirs[0], 'final', 'a.png'), 'new-cover-v2');
    const got2 = await (await fetch(`${base}/vibecut/deliver?path=${encodeURIComponent(doc)}`)).json();
    assert.notEqual(got2.covers[0].url, got.covers[0].url, '同名封面覆盖后 URL 应变化');
    assert.equal(await (await fetch(`${base}${got2.covers[0].url}`)).text(), 'new-cover-v2');
    // 打开时建不了工程（project 是个文件）：这个请求报错，服务还在
    const bad = path.join(top, 'c');
    await mk(path.join(bad, '.catbox'), { recursive: true }); await wf(path.join(bad, '.catbox', 'chat.json'), '{}'); await wf(path.join(bad, 'project'), '');
    const r = await fetch(`${base}/open?dir=${encodeURIComponent(bad)}`, phone);
    assert.equal(r.status, 500);
    assert.match(await r.text(), /没做成/);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  } finally { await app.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('素材地址写坏的一条跳过，别的照认', async () => {
  const { mediaPaths } = await import('../engine/serve.mjs');
  const good = path.resolve('/tmp/a.mp4');
  assert.deepEqual([...mediaPaths({ media: { m1: { url: 'file://%zz/%' }, m2: null, m3: { url: good } } })], [good]);
});

test('/stream 拒绝指向项目目录外的软链 mp4，并携带 X-Catbox-Set 标记', async t => {
  const { mkdir: mk, symlink, writeFile: wf } = await import('node:fs/promises');
  const top = await mkdtemp(path.join(os.tmpdir(), 'vibecut-stream-sym-'));
  const proj = path.join(top, 'proj');
  await mk(path.join(proj, 'final'), { recursive: true });
  const outside = path.join(top, 'secret.mp4');
  await wf(outside, 'secret-outside-video');
  await symlink(outside, path.join(proj, 'final', 'leak.mp4'));
  const prevSet = process.env.CATBOX_SET;
  process.env.CATBOX_SET = 'test-set-tag';
  t.after(() => { if (prevSet === undefined) delete process.env.CATBOX_SET; else process.env.CATBOX_SET = prevSet; });
  const app = await createStandaloneServer({ dir: proj, port: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const h = await fetch(`${base}/api/health`);
    assert.equal(h.headers.get('x-catbox-set'), 'test-set-tag');
    const st = await fetch(`${base}/stream`);
    assert.equal(st.status, 404, '越界软链 mp4 不应被 /stream 读取');
    // 同目录存在合法 mp4 时应跳过越界软链并正常播放合法 mp4
    await wf(path.join(proj, 'final', 'z-real.mp4'), 'real-video');
    const ok = await fetch(`${base}/stream`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'real-video');
  } finally {
    await app.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
