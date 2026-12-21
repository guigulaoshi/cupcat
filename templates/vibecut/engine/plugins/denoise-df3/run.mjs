// 降噪插件：用功能清单里的 DeepFilterNet3 脚本（audio.speech-denoise-df3）把宿主给的 wav 降噪，交回 sound。VIBECUT_DENOISE 可以换成别的命令（测试用）。
import { read, done, run, command, script, fail, path } from '../lib.mjs';
import { python } from '../../tools/portable.mjs';

try {
  const { input, work } = await read();
  const [cmd, ...pre] = command('VIBECUT_DENOISE', [...python({ override: process.env.VIBECUT_PYTHON }), script('denoise_speech.py')]);
  await run(cmd, [...pre, '--input', input, '--output', path.join(work, 'sound.wav'), '--report', path.join(work, 'report.json'), '--work-dir', path.join(work, 'tmp')]);
  done({ files: { sound: 'sound.wav' } });
} catch (e) { fail(e); }
