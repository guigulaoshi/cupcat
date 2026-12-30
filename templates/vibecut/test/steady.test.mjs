// 防抖脚本（scripts/steady_video.py）真跑一小段：晃的稳下来、慢慢摇的留着、不露边、长度和声音不变；量的那一头说得出哪几秒晃。要 torch 和模型，没装就跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { toolPath } from '../engine/tools/tool-dirs.mjs';

const run = promisify(execFile), py = toolPath('birefnet-portrait/venv/bin/python'), model = toolPath('raft-small/raft_small_C_T_V2-01064c6d.pth'), script = fileURLToPath(new URL('../scripts/steady_video.py', import.meta.url));
const skip = !(existsSync(py) && existsSync(model)) && '这台机器没装防抖的环境或模型';

test('防抖：晃的稳下来，慢慢摇的留着，不露边，长度、声音不变；只量的说得出哪几秒晃', { skip }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'steady-')), f = n => path.join(dir, n);
  t.after(() => rm(dir, { recursive: true, force: true }));
  // 一张有纹理的大图上开个小窗：前 1.5 秒只慢慢往右摇，后 1.5 秒边摇边抖。窗外是大红，露边就看得见红
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=s=1400x900:start_scale=0.4:rate=1', '-frames:v', '1', f('big.png')]);
  const shake = "if(gte(t,1.5),7*sin(t*31)+5*sin(t*47+1),0)";
  execFileSync('ffmpeg', ['-v', 'error', '-loop', '1', '-framerate', '30', '-t', '3', '-i', f('big.png'), '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-vf', `crop=480:360:x='300+60*t+${shake}':y='250+${shake.replace(/31/, '37')}',format=yuv420p`, '-shortest', '-c:a', 'aac', f('in.mp4')]);
  const go = async (...args) => JSON.parse((await run(py, [script, ...args], { maxBuffer: 1 << 26 })).stdout.trim().split('\n').at(-1));
  const seen = await go(f('in.mp4'), '--measure');
  assert.ok(seen.shake.length === 3 && seen.shake[2] > 6 && seen.shake[0] < seen.shake[2] / 4, `只有后面晃：${seen.shake}`);
  const glance = await go('--look', f('in.mp4')); assert.equal(glance.half.length, 6); assert.ok(glance.half[4] > 6 && glance.half[0] < 3, `一次量几条的那种也一样：${glance.half}`);
  const made = await go(f('in.mp4'), f('out.mp4'));
  assert.ok(made.before > 6 && made.after < made.before / 3 && made.zoom > 1 && made.zoom <= 1.12, JSON.stringify(made));
  const again = await go(f('out.mp4'), '--measure');
  assert.ok(again.shake[2] < seen.shake[2] / 2.5, `真量一遍也稳了：${seen.shake} → ${again.shake}`);
  const info = async n => JSON.parse((await run('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,width,height,nb_read_packets,duration', '-of', 'json', f(n)])).stdout).streams;
  const [a, b] = [await info('in.mp4'), await info('out.mp4')], v = s => s.find(x => x.codec_type === 'video'), pick = s => [v(s).width, v(s).height, v(s).nb_read_packets];
  assert.deepEqual(pick(b), pick(a)); assert.ok(b.some(s => s.codec_type === 'audio'));
  // 摇还在：头尾两帧该差出去的距离没被抹掉，两头对得上原片
  const cut = await go(f('in.mp4'), f('cut.mp4'), '--start', '1', '--seconds', '1.5');
  assert.equal(cut.seconds, 1.5); assert.equal(v(await info('cut.mp4')).nb_read_packets, '45', '只做要的那一截，一帧不差');
});
