// 抠像插件：用功能清单里的 BiRefNet 脚本（visual.matting-birefnet）逐帧出遮罩，再跟原画面合成背景透明的一份，交回 picture。
// 视频出 WebM（VP9 带透明，带上这一截的原声）；图片出 PNG。VIBECUT_MATTE 可以换成别的命令（测试用）。
import { read, done, run, command, script, pythonIn, ffmpeg, fail, path } from '../lib.mjs';
import { sdrOf } from '../../tools/hdr.mjs';

const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
try {
  const { input, work, params, fps, range } = await read();
  const masks = path.join(work, 'masks'), image = IMAGES.includes(path.extname(input).toLowerCase()), from = range?.from || 0;
  const [cmd, ...pre] = command('VIBECUT_MATTE', () => [...pythonIn('birefnet-portrait/venv', { must: '抠像要的 Python 环境没装：照功能清单（features/registry.json）里 visual.matting-birefnet 的 setup 装' }), script('matte-video-birefnet.py')]);
  await run(cmd, [...pre, input, masks, '--start', String(from), ...(range ? ['--end', String(from + range.seconds)] : []), '--fps', String(fps), '--size', String(params.size)]);
  if (image) {
    await run(ffmpeg(), ['-y', '-v', 'error', '-i', input, '-i', path.join(masks, '000000.png'), '-filter_complex', '[0:v]format=rgba[v];[1:v]format=gray[m];[v][m]alphamerge', '-frames:v', '1', path.join(work, 'picture.png')]);
    done({ files: { picture: 'picture.png' } });
  } else {
    const cut = ['-ss', String(from), ...(range ? ['-t', String(range.seconds)] : []), '-i', input];
    await run(ffmpeg(), ['-y', '-v', 'error', ...cut, '-framerate', String(fps), '-i', path.join(masks, '%06d.png'),
      '-filter_complex', `[0:v]${[`fps=${fps}`, ...await sdrOf(input), 'format=rgba'].join(',')}[v];[1:v]format=gray[m];[v][m]alphamerge=shortest=1,scale=out_color_matrix=bt709:out_range=tv,format=yuva420p[o]`, '-map', '[o]', '-map', '0:a?',
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-crf', '24', '-b:v', '0', '-g', String(Math.round(fps)), '-row-mt', '1', '-cpu-used', '4', '-c:a', 'libopus', '-b:a', '160k', path.join(work, 'picture.webm')]);
    done({ files: { picture: 'picture.webm' } });
  }
} catch (e) { fail(e); }
