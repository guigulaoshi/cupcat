// 找稿子文件：录像页和手机录音页同一套规则，第一个存在的就是，空的也算
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findScript } from '../src/script-file.mjs';
import { createRecorderServer } from '../src/voice-recorder.mjs';

test('找稿子：第一个存在的就是，空的也算；录像页照它读', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'script-find-'));
  let server;
  try {
    assert.equal(await findScript(dir), null);
    await mkdir(path.join(dir, 'project'));
    await writeFile(path.join(dir, '口播稿.txt'), '旧稿');
    assert.deepEqual(await findScript(dir), { from: '口播稿.txt', text: '旧稿' });
    await writeFile(path.join(dir, 'project', '文案.txt'), '');
    assert.deepEqual(await findScript(dir), { from: 'project/文案.txt', text: '' });
    server = await createRecorderServer({ projectDir: dir, token: 'k', port: 0 });
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}/api/script`, { headers: { Cookie: `vibecut_recorder_${port}=k` } });
    assert.deepEqual(await r.json(), { text: '', from: 'project/文案.txt', rev: '' });
  } finally { server?.closeAllConnections(); server?.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('还没有稿子、时间轴上有口播字幕：录像页先给字幕的字，不算存过的稿子', async () => {
  const { createProject, makeItem } = await import('../engine/core/model.mjs'), { toOtio } = await import('../engine/core/otio.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'script-cap-'));
  const p = createProject({ name: '示例' });
  p.tracks.unshift({ id: 't9', type: 'text', role: 'captions', name: '', locked: false, hidden: false, muted: false, items: ['第一句', '第二句'].map((text, i) => makeItem(p, { kind: 'text', start: i * 60, duration: 50, props: { text } })), extra: {} });
  await mkdir(path.join(dir, 'project'), { recursive: true });
  await writeFile(path.join(dir, 'project', '剪辑.otio'), JSON.stringify(toOtio(p)));
  const server = await createRecorderServer({ projectDir: dir, token: 'k', port: 0 });
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/script`, { headers: { Cookie: `vibecut_recorder_${server.address().port}=k` } });
    assert.deepEqual(await r.json(), { text: '第一句\n第二句', from: '', rev: '' });
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(dir, { recursive: true, force: true }); }
});
