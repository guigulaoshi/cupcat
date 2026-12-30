// 防抖插件：用功能清单里的脚本（visual.steady-raft）把片段用到的那一截稳一稳，交回 picture（原分辨率、位深、颜色，带原声）。VIBECUT_STEADY 可以换成别的命令（测试用）。
import { read, done, run, command, script, pythonIn, fail, path } from '../lib.mjs';

try {
  const { input, work, params, range } = await read();
  // 环境跟抠像同一个
  const [cmd, ...pre] = command('VIBECUT_STEADY', () => [...pythonIn('birefnet-portrait/venv', { must: '防抖要的 Python 环境没装：照功能清单（features/registry.json）里 visual.steady-raft 的 setup 装' }), script('steady_video.py')]);
  const out = await run(cmd, [...pre, input, path.join(work, 'picture.mp4'), '--strength', String(params.strength), '--max-zoom', String(params.zoom), ...(range ? ['--start', String(range.from), '--seconds', String(range.seconds)] : [])]);
  done({ files: { picture: 'picture.mp4' }, data: JSON.parse(out.trim().split('\n').at(-1)) });
} catch (e) { fail(e); }
