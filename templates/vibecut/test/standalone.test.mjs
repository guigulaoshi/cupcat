// VibeCut 独立运行测试：验证零 CatBox/cupcat 依赖，可直接通过 --dir 与 --port 启动时间轴、预览页与录音室。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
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

    // /vibecut/doc 可读可写
    const docUrl = `${base}/vibecut/doc?path=${encodeURIComponent(h.doc)}`;
    const getDoc = await fetch(docUrl);
    assert.equal(getDoc.status, 200);
    const etag = getDoc.headers.get('etag');
    const raw = await getDoc.text();
    const putDoc = await fetch(docUrl, { method: 'PUT', headers: { 'If-Match': etag }, body: raw });
    assert.equal(putDoc.status, 200);

    // /film 可读
    const film = await fetch(`${base}/film`);
    assert.equal(film.status, 200);
    assert.match(await film.text(), /暂无可预览成片/);

    // /recorder?phone=1 自动拉起独立录音室并重定向；两个请求同时进来只起一份，转去同一个地址、同一个口令
    const [rec, rec2] = await Promise.all([1, 2].map(() => fetch(`${base}/recorder?phone=1`, { redirect: 'manual' })));
    assert.equal(rec.status, 302);
    const recLoc = rec.headers.get('location') || '';
    assert.match(recLoc, /phone=1/);
    assert.equal(rec2.headers.get('location'), recLoc, '同时进来的两个请求拿到同一个录音室和口令');
    const recPage = await fetch(recLoc);
    assert.equal(recPage.status, 200);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('templates/vibecut 零 bases/ 或 platform/ 强依赖检查', async () => {
  const files = [
    new URL('../server.mjs', import.meta.url),
    new URL('../engine/core/root.mjs', import.meta.url),
    new URL('../engine/tools/cli.mjs', import.meta.url),
    new URL('../engine/plugins/lib.mjs', import.meta.url),
  ];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    assert.doesNotMatch(text, /from\s+['"][^'"]*(?:bases\/|platform\/|media\/)/);
  }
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
    const idle = await fetch(`${base}/`);
    assert.equal(idle.status, 200);
    assert.match(await idle.text(), /剪辑项目/);
    // 不是 CatBox 项目的目录、没有 .catbox/chat.json 的顶层目录、相对路径都不认
    assert.equal((await fetch(`${base}/open?dir=${encodeURIComponent(plain)}`, { redirect: 'manual' })).status, 400);
    assert.equal((await fetch(`${base}/open?dir=${encodeURIComponent(rootOnly)}`, { redirect: 'manual' })).status, 400);
    assert.equal((await fetch(`${base}/open?dir=a`, { redirect: 'manual' })).status, 400);
    // 开 a，再开 b：各自建好工程，跳到各自的剪辑页；两份工程都能读
    for (const d of [a, b]) {
      const r = await fetch(`${base}/open?dir=${encodeURIComponent(d)}`, { redirect: 'manual' });
      assert.equal(r.status, 302);
      const doc = path.join(d, 'project', '剪辑.otio');
      assert.equal(r.headers.get('location'), `/vibecut/?file=${encodeURIComponent(doc)}`);
      assert.ok(await readFile(doc, 'utf8'));
    }
    for (const d of [a, b]) assert.equal((await fetch(`${base}/vibecut/doc?path=${encodeURIComponent(path.join(d, 'project', '剪辑.otio'))}`)).status, 200, d);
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
    await rm(top, { recursive: true, force: true });
  }
});
