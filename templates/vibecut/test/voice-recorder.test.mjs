import test from 'node:test';
import { scriptRev } from '../src/script-file.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createRecorderServer, recorderEmbedOrigins } from '../src/voice-recorder.mjs';

test('the background recorder never writes its access key to server.log', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-recorder-log-'));
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const dir = path.join(root, '.local', 'voice-recorder'), token = 'generic-access-value';
  let child;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'runtime.json'), JSON.stringify({ port: 0, token, projectDir: path.join(root, 'videos', 'draft') }));
    await writeFile(path.join(dir, 'server.log'), `http://127.0.0.1:1/?key=${token}\n`);
    child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/voice-recorder.mjs', import.meta.url)), 'serve'],
      { env: { ...process.env, CUPCAT_MAIN_ROOT: root, CATBOX_SVC_OFFSET: String(port - 64979) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    await new Promise((resolve, reject) => {
      child.stdout.on('data', data => { output += data; if (output.includes('\n')) resolve(); });
      child.stderr.on('data', data => { output += data; });
      child.on('exit', () => reject(new Error(output)));
    });
    assert.match(output, new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.ok(!output.includes(token));
    assert.ok(!(await readFile(path.join(dir, 'server.log'), 'utf8')).includes(token));
  } finally {
    if (child && child.exitCode === null) { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill(); await gone; }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('opening another localhost recorder does not replace the production authentication cookie', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-recorder-cookies-'));
  const servers = [];
  try {
    const production = await createRecorderServer({ projectDir: path.join(root, 'production'), token: 'production-token', port: 0 }); servers.push(production);
    const fixture = await createRecorderServer({ projectDir: path.join(root, 'fixture'), token: 'fixture-token', port: 0 }); servers.push(fixture);
    const cookies = new Map();
    const base = server => 'http://127.0.0.1:' + server.address().port;
    for (const [server, token] of [[production, 'production-token'], [fixture, 'fixture-token']]) {
      const response = await fetch(base(server) + '/?key=' + token);
      const pair = response.headers.get('set-cookie').split(';')[0], split = pair.indexOf('=');
      cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    assert.equal(cookies.size, 2);
    const cookieHeader = [...cookies].map(([key, value]) => key + '=' + value).join('; ');
    const response = await fetch(base(production) + '/api/sessions', { method: 'POST', headers: { Cookie: cookieHeader }, body: JSON.stringify({ mime: 'audio/webm' }) });
    assert.equal(response.status, 201); const draft = await response.json();
    assert.equal((await fetch(base(production) + '/api/sessions/' + draft.id, { method: 'DELETE', headers: { Cookie: cookieHeader } })).status, 200);
    assert.equal((await fetch(base(production) + '/api/context', { headers: { Cookie: 'vibecut_recorder_' + fixture.address().port + '=fixture-token' } })).status, 403);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('recording preserves >30 seconds, retries safely, restores drafts and files, and serves seek ranges', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-recording-'));
  let server;
  const token = 'test-recorder-access';
  try {
    const inputFile = path.join(root, 'input.webm');
    const render = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=61.25', '-c:a', 'libopus', inputFile]);
    assert.equal(render.status, 0, render.stderr?.toString() || render.error?.message || '');
    const input = await readFile(inputFile);
    server = await createRecorderServer({ projectDir: root, token, port: 0 });
    let base = 'http://127.0.0.1:' + server.address().port;
    const request = (route, options = {}) => fetch(base + route, { ...options, headers: { Cookie: 'vibecut_recorder_' + new URL(base).port + '=' + token, ...options.headers } });
    assert.equal((await fetch(base + '/api/recordings')).status, 403);
    assert.equal((await request('/api/sessions', { headers: { Origin: 'https://example.com' } })).status, 403);
    assert.equal((await request('/api/sessions', { method: 'POST', headers: { 'X-Recorder-Project': encodeURIComponent(root + '/different') }, body: JSON.stringify({ mime: 'audio/webm' }) })).status, 409);
    const created = await request('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mime: 'audio/webm;codecs=opus' }) });
    assert.equal(created.status, 201); const session = await created.json();
    const cut = Math.floor(input.length / 2), first = input.subarray(0, cut), second = input.subarray(cut);
    const chunk = (index, data) => request('/api/sessions/' + session.id + '/chunks/' + index, { method: 'PUT', body: data });
    assert.equal((await chunk(1, second)).status, 409);
    assert.equal((await chunk(0, first)).status, 200);
    assert.equal((await chunk(0, first)).status, 200);
    assert.equal((await chunk(0, Buffer.from('different'))).status, 409);
    await new Promise(resolve => server.close(resolve));
    server = await createRecorderServer({ projectDir: root, token, port: 0 }); base = 'http://127.0.0.1:' + server.address().port;
    const drafts = await (await request('/api/sessions')).json(); assert.equal(drafts.sessions[0].nextIndex, 1);
    assert.equal((await request('/api/context', { method: 'POST', body: JSON.stringify({ projectDir: path.join(root, 'other') }) })).status, 409);
    assert.equal((await chunk(1, second)).status, 200);
    const finish = await request('/api/sessions/' + session.id + '/finish', { method: 'POST' });
    assert.equal(finish.status, 200); const info = await finish.json();
    assert.ok(info.duration > 61 && info.duration < 62); assert.ok(info.peaks.length > 1200); assert.ok(info.peaks.some(x => x > .05));
    assert.equal((await request('/api/sessions/' + session.id + '/finish', { method: 'POST' })).status, 200);
    const saved = await readFile(path.join(root, 'sources', info.name));
    const range = await request('/audio/' + info.id, { headers: { Range: 'bytes=10-99' } });
    assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), saved.subarray(10, 100));
    assert.equal(range.headers.get('content-range'), 'bytes 10-99/' + saved.length);
    const suffix = await request('/audio/' + info.id, { headers: { Range: 'bytes=-10' } }); assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), saved.subarray(-10));
    assert.equal((await request('/audio/' + info.id, { headers: { Range: 'bytes=' + saved.length + '-' } })).status, 416);
    assert.equal((await request('/audio/' + info.id, { method: 'HEAD' })).headers.get('accept-ranges'), 'bytes');
    const probe = spawnSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path.join(root, 'sources', info.name)]);
    assert.ok(Number(JSON.parse(probe.stdout).format.duration) > 61);
    assert.equal((await request('/api/recordings/' + info.id, { method: 'DELETE' })).status, 200);
    assert.equal((await readdir(path.join(root, 'sources'))).length, 0);
    assert.equal((await request('/audio/' + info.id)).status, 404);
    assert.equal((await (await request('/api/trash')).json()).recordings.length, 1);
    assert.equal((await request('/api/trash/' + info.id + '/restore', { method: 'POST' })).status, 200);
    assert.deepEqual(await readFile(path.join(root, 'sources', info.name)), saved);
    assert.equal((await (await request('/api/trash')).json()).recordings.length, 0);
    const empty = await (await request('/api/sessions', { method: 'POST', body: JSON.stringify({ mime: 'audio/webm' }) })).json();
    assert.equal((await request('/api/sessions/' + empty.id + '/finish', { method: 'POST' })).status, 422);
    assert.equal((await request('/api/sessions/' + empty.id, { method: 'DELETE' })).status, 200);
    assert.equal((await request('/api/trash/draft-' + empty.id + '/restore', { method: 'POST' })).status, 200);
    assert.ok((await (await request('/api/sessions')).json()).sessions.some(s => s.id === empty.id));
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('studio embedding is restricted to the configured local workbench without relaxing API origins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-recorder-studio-'));
  let server;
  try {
    await assert.rejects(createRecorderServer({projectDir:root,token:'test',port:0,embedOrigins:['https://example.com']}),/本机/);
    server=await createRecorderServer({projectDir:root,token:'test',port:0,embedOrigins:['http://127.0.0.1:58046']});
    const base='http://127.0.0.1:'+server.address().port;
    const page=await fetch(base+'/?key=test');
    assert.match(page.headers.get('content-security-policy'),/frame-ancestors http:\/\/127\.0\.0\.1:58046$/);
    assert.equal(page.headers.get('permissions-policy'),'microphone=(self), camera=(self)');
    const cookie=page.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base+'/api/sessions',{method:'POST',headers:{Cookie:cookie,Origin:'http://127.0.0.1:58046'},body:JSON.stringify({mime:'audio/webm'})})).status,403);
    assert.equal((await fetch(base+'/api/context',{headers:{Cookie:cookie}})).status,200);
  } finally {
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
});

test('录像：收视频分块，存成作品 sources/ 里的「口播-…」（画面和声音都在），提词读作品的文案', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-video-take-'));
  let server;
  const token = 'test-video-take';
  try {
    const inputFile = path.join(root, 'input.webm');
    const render = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus', '-shortest', inputFile]);
    assert.equal(render.status, 0, render.stderr?.toString() || render.error?.message || '');
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(path.join(root, 'project'), { recursive: true });
    await writeFile(path.join(root, 'project', '文案.txt'), '大家好\n今天聊录像。\n');
    server = await createRecorderServer({ projectDir: root, token, port: 0 });
    const base = 'http://127.0.0.1:' + server.address().port;
    const request = (route, options = {}) => fetch(base + route, { ...options, headers: { Cookie: 'vibecut_recorder_' + server.address().port + '=' + token, ...options.headers } });
    assert.deepEqual(await (await request('/api/script')).json(), { text: '大家好\n今天聊录像。\n', from: 'project/文案.txt', rev: scriptRev('大家好\n今天聊录像。\n') });
    // 提词器里改稿：存回同一个文件；旧的晚到不盖新的；不认的文件名写到 project/文案.txt
    const save = b => request('/api/script', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
    const first = scriptRev('大家好\n今天聊录像。\n'), mine = { from: 'project/文案.txt', base: first, by: '这一页' };
    assert.deepEqual(await save({ ...mine, text: '改过的稿', seq: 2 }), { ok: true, from: 'project/文案.txt', rev: scriptRev('改过的稿') });
    assert.equal((await save({ ...mine, text: '旧的', seq: 1 })).stale, true);
    assert.equal(await readFile(path.join(root, 'project', '文案.txt'), 'utf8'), '改过的稿');
    // 没读到过就存、照旧版本存：都不收，交回现在的内容
    for (const old of ['', first]) assert.deepEqual(await save({ text: '盖掉', from: 'project/文案.txt', base: old, by: '另一页', seq: 1 }), { conflict: true, text: '改过的稿', rev: scriptRev('改过的稿'), from: 'project/文案.txt' });
    await writeFile(path.join(root, 'project', '文案.txt'), 'Agent 改的');
    assert.equal((await save({ ...mine, base: scriptRev('改过的稿'), text: '接着写', seq: 3 })).conflict, true, '外面改过文件');
    assert.deepEqual(await save({ text: '别处', from: '../外面.txt', base: scriptRev('Agent 改的'), seq: 30 }), { ok: true, from: 'project/文案.txt', rev: scriptRev('别处') });
    assert.equal(await readFile(path.join(root, 'project', '文案.txt'), 'utf8'), '别处');
    assert.equal((await request('/api/script', { method: 'POST', body: JSON.stringify({ text: 1, seq: 40 }) })).status >= 400, true);
    const page = await fetch(base + '/?key=' + token);
    assert.match(page.headers.get('permissions-policy'), /camera=\(self\)/);
    const html = await page.text();
    for (const id of ['id="rotate"', 'id="cam-zoom"', 'id="frame-reset"']) assert.ok(html.includes(id), id);
    const session = await (await request('/api/sessions', { method: 'POST', body: JSON.stringify({ mime: 'video/webm;codecs=vp8,opus' }) })).json();
    assert.match(session.name, /^口播-.*\.webm$/);
    const input = await readFile(inputFile), cut = Math.floor(input.length / 2);
    assert.equal((await request('/api/sessions/' + session.id + '/chunks/0', { method: 'PUT', body: input.subarray(0, cut) })).status, 200);
    assert.equal((await request('/api/sessions/' + session.id + '/chunks/1', { method: 'PUT', body: input.subarray(cut) })).status, 200);
    const saved = await (await request('/api/sessions/' + session.id + '/finish', { method: 'POST' })).json();
    assert.equal(saved.video, true); assert.ok(saved.duration > 2.5 && saved.peaks.length > 10);
    assert.ok((await readdir(path.join(root, 'sources'))).includes(session.name));
    const probe = spawnSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path.join(root, 'sources', session.name)]);
    assert.deepEqual(probe.stdout.toString().trim().split(/\r?\n/).sort(), ['audio', 'video']);
    const list = await (await request('/api/recordings')).json();
    assert.equal(list.recordings[0].name, session.name); assert.equal(list.recordings[0].video, true);
    const media = await request('/audio/' + saved.id, { headers: { Range: 'bytes=0-9' } });
    assert.equal(media.status, 206); assert.equal(media.headers.get('content-type'), 'video/webm');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('录音室让本机剪辑工作台和 CatBox 嵌：普通浏览器里打开 CatBox，右栏「稿子」页也不是一片白', () => {
  assert.deepEqual(recorderEmbedOrigins({ workbench: 'http://127.0.0.1:58046/x', catboxPort: 4500 }), ['http://127.0.0.1:58046', 'http://127.0.0.1:4500']);
  assert.deepEqual(recorderEmbedOrigins({ workbench: '', catboxPort: 4530 }), ['http://127.0.0.1:4530'], '剪辑工作台没在跑也让 CatBox 嵌');
  assert.deepEqual(recorderEmbedOrigins({ workbench: 'https://example.com/', catboxPort: 4500 }), ['http://127.0.0.1:4500'], '外面的地址不算');
});

test('替服务开的录音室：那个服务没了自己退；服务重启后新的接手，不退', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vibecut-recorder-owner-')), script = fileURLToPath(new URL('../scripts/voice-recorder.mjs', import.meta.url));
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const env = { ...process.env, CUPCAT_MAIN_ROOT: root, CATBOX_SVC_OFFSET: String(port - 64979) }, idle = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const start = owner => new Promise((ok, no) => { const c = spawn(process.execPath, [script, 'start', '--project-dir', path.join(root, 'videos', 'a'), '--owner', String(owner)], { env, stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; c.stderr.on('data', d => { err += d; }); c.on('exit', code => (code ? no(new Error(err)) : ok())); });
  const up = () => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
  const end = c => new Promise(r => { if (c.exitCode !== null || c.signalCode) return r(); c.once('exit', r); c.kill('SIGKILL'); });
  const one = idle(), two = idle();
  try {
    await start(one.pid); assert.equal(await up(), true);
    await start(two.pid); await end(one);
    const log = path.join(root, '.local', 'voice-recorder', 'server.log'), took = async () => (await readFile(log, 'utf8').catch(() => '')).includes(`换由 ${two.pid} 接手`);
    for (const stop = Date.now() + 15000; !await took();) { assert.ok(Date.now() < stop, '没换人接手'); await new Promise(r => setTimeout(r, 100)); }
    assert.equal(await up(), true, '新的服务接手了');
    await end(two);
    for (const stop = Date.now() + 15000; await up();) { assert.ok(Date.now() < stop, '录音室没跟着退'); await new Promise(r => setTimeout(r, 200)); }
  } finally { await end(one); await end(two); for (let i = 0; i < 100 && await up(); i++) await new Promise(r => setTimeout(r, 100)); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
