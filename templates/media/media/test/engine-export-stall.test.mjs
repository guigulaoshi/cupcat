// 导出时 ffmpeg 卡住不动：自己停掉重来；一直卡就报错，不一直挂着。出画面的那几次换成假的 ffmpeg 脚本，别的交给真的。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportProject } from '../../../vibecut/engine/tools/export.mjs';
import { stallClock } from '../../../vibecut/test/_stall-clock.mjs';
import { cuts } from './engine-solid.mjs';
import { until } from './until.mjs';

test('出画面的 ffmpeg 一直卡就报错，不一直挂着；出得慢但一直在出不算卡', { skip: process.platform === 'win32' && '假 ffmpeg 是带 #! 的脚本' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stall-')), fake = path.join(dir, 'ffmpeg'), count = path.join(dir, 'n'), slow = path.join(dir, 'slow');
  // 出画面的那几次：平时一直不动；有 slow 这个文件时分六份出，每份等测试放行（go1～go6）
  const total = 270 * 360 * 1.5 * 90, STALL = 54321, clock = stallClock(t, STALL), began = () => readFile(count, 'utf8').then(x => x.length, () => 0);
  await writeFile(fake, `#!/bin/sh
for last; do :; done
case " $* " in *" rawvideo "*) ;; *) exec ffmpeg "$@" ;; esac
[ "$last" = pipe:1 ] || exec ffmpeg "$@"
printf x >> '${count}'
[ -e '${slow}' ] || exec sleep 600
for i in 1 2 3 4 5 6; do while [ ! -e '${dir}'/go$i ]; do sleep .02; done; head -c ${total / 6} /dev/zero; done
`);
  await chmod(fake, 0o755);
  const p = await cuts(dir), out = path.join(dir, 'a.mp4');
  process.env.VIBECUT_FFMPEG = fake;
  try {
    // 声音取完、画面那个起来了才开始过时间：每过满一次时限停掉重来一次，三次就报错
    let over = false, rounds = 0;
    const stuck = assert.rejects(exportProject(p, out, { stall: STALL }), /卡住不动，试了 3 遍/).finally(() => { over = true; });
    await Promise.race([stuck, until(began, '出画面的起来了')]);
    while (!over) { await Promise.race([stuck, until(() => over || clock.waiting(), '在等画面')]); if (!over) { rounds++; clock.pass(STALL); } }
    await stuck; assert.equal(rounds, 3);
    assert.ok(await began() <= 3);   // 有的还没来得及记就被停了
    // 每隔六成时限才出一份，前后加起来是时限的三倍多：一直在出，不算卡
    await writeFile(count, ''); await writeFile(slow, '');
    let done = 0; const made = exportProject(p, out, { stall: STALL, progress: x => { done = x; } });
    for (let i = 1; i <= 6; i++) {
      await Promise.race([made, until(() => done >= Math.min(0.99, (i - 1) / 6) - 1e-6 && began().then(n => n && clock.waiting()), `等第 ${i} 份`)]);
      clock.pass(STALL * 0.6); await writeFile(path.join(dir, `go${i}`), '');
    }
    assert.equal(await made, out);
    assert.equal(await readFile(count, 'utf8'), 'x');
  } finally { delete process.env.VIBECUT_FFMPEG; await rm(dir, { recursive: true, force: true }); }
});
