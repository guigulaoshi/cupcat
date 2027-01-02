// 响度插件：整条声音先按实测响度加增益，再在 4 倍过采样下限幅压住真峰值，量一遍差多少再补一次；交回 48 kHz 无损 wav。
import { read, done, run, ffmpeg, fail, loudnessOf, path } from '../lib.mjs';

// 人声先挪到约 −21 LUFS，再经一级柔和压缩（补偿增益决定最后多响），最后在 4 倍过采样下限幅压住真峰值（留 0.8 dB 给导出的 AAC 编码）。
// 口播峰值尖，只加增益加限幅拉不高；补偿增益按实测差值逐次逼近目标，最多试六次。
const chain = (pre, makeup, limit) => `volume=${pre.toFixed(2)}dB,acompressor=threshold=-32dB:ratio=5:attack=8:release=200:knee=8:makeup=${makeup.toFixed(2)}dB,aresample=192000,alimiter=limit=${limit}:level=false:attack=1:release=40,aresample=48000`;

try {
  const { input, work, params } = await read();
  const target = params.lufs, ceil = params.tp, out = path.join(work, 'sound.wav');
  const before = await loudnessOf(input);
  if (!(before.lufs > -70)) throw new Error('声音太小量不出响度（几乎全是静音）');
  const pre = -21 - before.lufs, limit = Math.pow(10, (ceil - 0.8) / 20).toFixed(5);
  let makeup = Math.min(36, Math.max(0, target + 21)), got = null, best = null;
  for (let i = 0; i < 6; i++) {
    await run(ffmpeg(), ['-y', '-v', 'error', '-i', input, '-af', chain(pre, makeup, limit), '-c:a', 'pcm_s24le', out]);
    got = { ...(await loudnessOf(out)), makeup };
    if (Math.abs(got.lufs - target) <= 0.5) break;
    const next = Math.min(36, Math.max(0, makeup + (target - got.lufs)));
    if (next === makeup) break;
    makeup = next;
  }
  if (Math.abs(got.lufs - target) > 1) throw new Error(`拉到 ${got.lufs} LUFS 就到头了，离目标 ${target} 太远（压缩已经到上限）`);
  done({ files: { sound: 'sound.wav' }, data: { before, after: got } });
} catch (e) { fail(e); }
