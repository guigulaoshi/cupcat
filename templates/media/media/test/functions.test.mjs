// 剪辑的设置接到真的服务上：列得出功能；「更改」以用户自己的话发给这条视频的对话，正忙也收下；不是视频工程的文件不认、没有对话的说没有
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createProject } from '../../../vibecut/engine/core/model.mjs';
import { toOtioString } from '../../../vibecut/engine/core/otio.mjs';

test('剪辑的设置：列功能，「更改」发给这条视频的对话', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cupcat-fns-'))), one = path.join(root, 'videos', '项目甲'), two = path.join(root, 'videos', '项目乙'), sent = [];
  for (const d of [one, two]) { await mkdir(path.join(d, 'project'), { recursive: true }); await mkdir(path.join(d, '.catbox')); await writeFile(path.join(d, '.catbox', 'chat.json'), JSON.stringify({ id: path.basename(d), name: path.basename(d), template: 'vibecut' })); await writeFile(path.join(d, 'project', '剪辑.otio'), toOtioString(createProject({ name: '空' }))); }
  let phase = 'idle', refuse = false;
  const platform = http.createServer(async (req, res) => {
    let t = ''; for await (const c of req) t += c;
    if (req.url === '/api/chat/send') { if (refuse) { res.writeHead(409); return res.end('{}'); } sent.push(JSON.parse(t)); }
    res.end(JSON.stringify(req.url === '/api/chat/list' ? [{ id: 'media', dir: root, phase: 'idle' }, { id: 'v1', dir: one, phase }] : {}));
  });
  await new Promise(r => platform.listen(0, '127.0.0.1', r));
  const was = process.env.CATBOX_API; process.env.CATBOX_API = `http://127.0.0.1:${platform.address().port}`;
  const { serve } = await import('./browser.mjs'), site = await serve({ mainRoot: root }), base = site.url.replace(/\/studio$/, '');
  const ask = (body, head = { 'X-Cupcat': '1' }) => fetch(`${base}/edit/cut/functions/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...head }, body: JSON.stringify(body) }).then(async r => [r.status, await r.json()]);
  try {
    const list = await (await fetch(`${base}/edit/cut/functions`)).json();
    assert.ok(list.functions.find(f => f.id === 'denoise').impls.length > 1);
    assert.equal((await fetch(`${base}/edit/cut/web/functions.js`)).status, 200);
    assert.deepEqual(await ask({ function: 'denoise', file: path.join(one, 'project', '剪辑.otio') }), [200, { ok: true, busy: false }]);
    const [m] = sent;
    assert.deepEqual([m.to, m.page, m.force, m.callback], ['v1', '剪辑', true, false]);
    assert.match(m.text, /^更改「降噪」的实现[^\n]*\n\n【给 Agent 的说明】\n[\s\S]*functions use denoise/);
    phase = 'run';
    assert.deepEqual(await ask({ function: 'matte', id: 'p:项目甲' }), [200, { ok: true, busy: true }]);
    assert.deepEqual(await ask({ function: 'matte' }), [200, { ok: true, busy: false }]); assert.equal(sent.at(-1).to, 'media');
    assert.equal((await ask({ function: 'matte', file: path.join(two, 'project', '剪辑.otio') }))[0], 409, '这条视频没有对话');
    assert.equal((await ask({ function: 'matte', file: path.join(root, '别处.otio') }))[0], 409);
    refuse = true; assert.deepEqual(await ask({ function: 'matte', id: 'p:项目甲' }), [502, { why: 'failed' }]);
    assert.equal(sent.length, 3);
    assert.equal((await ask({ function: 'matte' }, {}))[0], 403, '没带本机请求标记的不收');
  } finally { if (was == null) delete process.env.CATBOX_API; else process.env.CATBOX_API = was; await site.done(); platform.closeAllConnections(); platform.close(); await rm(root, { recursive: true, force: true }); }
});
