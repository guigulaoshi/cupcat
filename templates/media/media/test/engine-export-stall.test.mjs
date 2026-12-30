// 导出时 ffmpeg 卡住不动：自己停掉重来；一直卡就报错，不一直挂着。出画面的那几次换成假的 ffmpeg 脚本，别的交给真的。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportProject } from '../../../vibecut/engine/tools/export.mjs';
import { cuts } from './engine-solid.mjs';

test('出画面的 ffmpeg 一直卡就报错，不一直挂着；出得慢但一直在出不算卡', { skip: process.platform === 'win32' && '假 ffmpeg 是带 #! 的脚本' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stall-')), fake = path.join(dir, 'ffmpeg.mjs'), count = path.join(dir, 'n');
  await writeFile(fake, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
if (!(args.includes('rawvideo') && args.at(-1) === 'pipe:1')) spawn('ffmpeg', args, { stdio: 'inherit' }).on('close', code => process.exit(code ?? 1));
else {
  appendFileSync(${JSON.stringify(count)}, 'x');
  if (process.env.SLOW) { let left = 270 * 360 * 1.5 * 90, n = 6; const t = setInterval(() => { const size = n === 1 ? left : Math.floor(left / n); process.stdout.write(Buffer.alloc(size)); left -= size; if (!--n) clearInterval(t); }, 1000); }
  else setInterval(() => {}, 1000);
}
`);
  await chmod(fake, 0o755);
  const p = await cuts(dir), out = path.join(dir, 'a.mp4');
  process.env.VIBECUT_FFMPEG = fake;
  try {
    await assert.rejects(exportProject(p, out, { stall: 3000 }), /卡住不动，试了 3 遍/);
    assert.ok((await readFile(count, 'utf8').catch(() => '')).length <= 3);   // 机器忙时有的还没来得及记就被停了
    await writeFile(count, ''); process.env.SLOW = '1';
    assert.equal(await exportProject(p, out, { stall: 3000 }), out);
    assert.equal(await readFile(count, 'utf8'), 'x');
  } finally { delete process.env.SLOW; delete process.env.VIBECUT_FFMPEG; await rm(dir, { recursive: true, force: true }); }
});
