// 降噪插件（MossFormer2）：跟去风声用同一个脚本（audio.wind-breath-repair），只跑模型那一步，不高通、不压换气，交回 sound。VIBECUT_REPAIR 可以换成别的命令（测试用）。
import { read, done, run, command, script, pythonIn, fail, path } from '../lib.mjs';

try {
  const { input, work } = await read();
  const [cmd, ...pre] = command('VIBECUT_REPAIR', () => [...pythonIn('clearvoice/venv'), script('fix_wind_breath.py')]);
  await run(cmd, [...pre, '--input', input, '--output', path.join(work, 'sound.wav'), '--report', path.join(work, 'report.json'), '--work-dir', path.join(work, 'tmp'), '--highpass', '0', '--no-breath']);
  done({ files: { sound: 'sound.wav' } });
} catch (e) { fail(e); }
