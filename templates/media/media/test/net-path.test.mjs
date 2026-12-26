// Windows 的网络路径（\\主机\共享）：对话图片、按目录找视频，都不许去连那台主机
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { IS_WIN } from '../lib/portable.mjs';
import { imageIn } from '../platform/agent/host.mjs';

test('网络路径当场拒绝，不去连那台主机', { skip: IS_WIN ? false : '只有 Windows 有这种路径' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cupcat-net-'));
  await mkdir(path.join(root, 'videos'), { recursive: true });
  const edit = createEditProjects({ mainRoot: root, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), termFile: path.join(root, 'none.json'), desktopDir: 'off', catboxUrl: '', transcriptRoot: path.join(root, 'none'), trashDir: path.join(root, 'Trash') });
  try {
    // 192.0.2.0/24 是保留地址：去连它要等好几秒才超时
    const at = performance.now();
    assert.equal(await imageIn('//192.0.2.41/s/a.png', [root]), '');
    assert.equal(edit.idForDir('//192.0.2.42/s/videos/a'), '');
    assert.ok(performance.now() - at < 2000, '去连那台主机了');
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
