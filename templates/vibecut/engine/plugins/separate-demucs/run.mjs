// 人声分离插件：用功能清单里的 Demucs（audio.stem-separation-demucs）把宿主给的 wav 分成人声和伴奏，交回 vocals、music。VIBECUT_DEMUCS 可以换成别的命令（测试用）。
import { rename } from 'node:fs/promises';
import { read, done, run, command, pythonIn, fail, path } from '../lib.mjs';
import { toolPath } from '../../tools/tool-dirs.mjs';

try {
  const { input, work, models } = await read();
  // 用环境里的 python -m 跑：venv/bin/demucs 第一行写死了装的时候的目录，搬过就起不来
  const [cmd, ...pre] = command('VIBECUT_DEMUCS', () => [...pythonIn('demucs/venv', { must: '人声分离要的 Demucs 没装：照功能清单（features/registry.json）里 audio.stem-separation-demucs 的 setup 装' }), '-m', 'demucs']);
  // 权重在 TORCH_HOME/hub/checkpoints/ 下，Demucs 自己去那里找
  const torch = models?.htdemucs ? path.resolve(path.dirname(models.htdemucs), '..', '..') : toolPath('demucs');
  await run(cmd, [...pre, '-n', 'htdemucs', '--two-stems=vocals', '-o', work, input], { TORCH_HOME: torch });
  const made = path.join(work, 'htdemucs', path.basename(input, path.extname(input)));
  await rename(path.join(made, 'vocals.wav'), path.join(work, 'vocals.wav'));
  await rename(path.join(made, 'no_vocals.wav'), path.join(work, 'music.wav'));
  done({ files: { vocals: 'vocals.wav', music: 'music.wav' } });
} catch (e) { fail(e); }
