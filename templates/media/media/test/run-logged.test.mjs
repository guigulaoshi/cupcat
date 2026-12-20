// 服务的输出一个进程写进数据库（bin/run-logged.mjs）：标准输出记 info、标准错误记 error，照原样转出来，服务的退出码照传
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));

test('一个进程写日志：两路输出都进库、照原样转出、退出码照传', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'runlog-'));
  try {
    const entry = path.join(dir, 'svc.mjs'), db = path.join(dir, 'store.sqlite3');
    await writeFile(entry, "console.log('你好'); console.error('坏了'); process.stdout.write('没换行的最后一行'); setTimeout(() => process.exit(3), 50);");
    const r = await new Promise(resolve => execFile(process.execPath, [path.join(here, '..', 'bin', 'run-logged.mjs'), 'demo', entry], { env: { ...process.env, INTERACTION_STORE_DB: db } }, (e, stdout, stderr) => resolve({ code: e?.code ?? 0, stdout, stderr })));
    assert.equal(r.code, 3);
    assert.match(r.stdout, /你好/); assert.match(r.stderr, /坏了/);
    const conn = new DatabaseSync(db);
    try {
      const rows = conn.prepare("SELECT level, message FROM app_logs WHERE source = 'demo' ORDER BY level, message").all().map(x => [x.level, x.message]);
      assert.deepEqual(rows, [['error', '坏了'], ['info', '你好'], ['info', '没换行的最后一行']]);
    } finally { conn.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
