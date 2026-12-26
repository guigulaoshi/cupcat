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
