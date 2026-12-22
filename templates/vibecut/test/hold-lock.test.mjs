// 同一个 who 的几条命令同时占着工程：最后续期的那条先放手，别的还在跑，锁不能缩成倒数提前过期
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hold, lockState } from '../engine/store.mjs';

test('同 who 两条同时占着：最后续期的先放手，另一条还在跑时锁不提前过期', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vibecut-hold-'));
  try {
    const file = path.join(dir, 'p.otio');
    await writeFile(file, '{}');
    const a = await hold(file, 'agent', { lease: 2000, renew: 60000, grace: 20, what: '甲' });
    const b = await hold(file, 'agent', { lease: 2000, renew: 60000, grace: 20, what: '乙' });
    await b.release();
    await new Promise(r => setTimeout(r, 200));
    const lock = await lockState(file);
    assert.ok(lock && lock.who === 'agent', '另一条还在跑，锁还在');
    await a.release();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await lockState(file), null, '都放手后倒数过完就没锁了');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
