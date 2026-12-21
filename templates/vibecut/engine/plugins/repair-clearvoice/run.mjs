// 去风声和换气插件：用功能清单里的脚本（audio.wind-breath-repair）处理宿主给的 wav，交回 sound。VIBECUT_REPAIR 可以换成别的命令（测试用）。
import { read, done, run, command, script, fail, path } from '../lib.mjs';
import { python } from '../../tools/portable.mjs';

try {
  const { input, work } = await read();
  const [cmd, ...pre] = command('VIBECUT_REPAIR', [...python({ override: process.env.VIBECUT_PYTHON }), script('fix_wind_breath.py')]);
  await run(cmd, [...pre, '--input', input, '--output', path.join(work, 'sound.wav'), '--report', path.join(work, 'report.json'), '--work-dir', path.join(work, 'tmp')]);
  done({ files: { sound: 'sound.wav' } });
} catch (e) { fail(e); }
