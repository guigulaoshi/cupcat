// 降噪插件：用功能清单里的 DeepFilterNet3 脚本（audio.speech-denoise-df3）把宿主给的 wav 降噪，交回 sound。VIBECUT_DENOISE 可以换成别的命令（测试用）。
import { read, done, run, command, script, pythonIn, fail, path } from '../lib.mjs';

try {
  const { input, work, params } = await read(), limit = params?.limit ?? 100;
  // 降噪程序不靠 Python 的包，核对有没有错位要 numpy、scipy：借 ClearerVoice 的环境，没装就用系统的
  const [cmd, ...pre] = command('VIBECUT_DENOISE', () => [...pythonIn('clearvoice/venv'), script('denoise_speech.py')]);
  await run(cmd, [...pre, '--input', input, '--output', path.join(work, 'sound.wav'), '--report', path.join(work, 'report.json'), '--work-dir', path.join(work, 'tmp'), ...(limit < 100 ? ['--atten-lim-db', String(limit)] : [])]);
  done({ files: { sound: 'sound.wav' } });
} catch (e) { fail(e); }
