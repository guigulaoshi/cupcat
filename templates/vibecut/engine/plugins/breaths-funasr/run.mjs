// 去气口插件：宿主给 48 kHz 的 wav 和每个字的起止（words），找出字和字之间的换气（tools/voice.mjs），只把那几处的音量压下来，交回 sound 和 data.breaths。
// 先整份拷过去再改那几处的采样：别的地方跟给的那份一个字节不差，长度不变。
import { copyFile, open } from 'node:fs/promises';
import { read, done, fail, path, samplesOf } from '../lib.mjs';
import { findBreaths, hush } from '../../tools/voice.mjs';

const DOWN = { soft: -14, strong: -32 };

// 宿主给的 wav（24 位整数）里采样从哪开始、几个声道、多少采样率
async function wavOf(h) {
  const b = Buffer.alloc(4096); await h.read(b, 0, b.length, 0);
  let at = 12, fmt = null;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === 'data' && fmt?.bits === 24) return { ...fmt, start: at + 8, frames: Math.floor(Math.min(size, (await h.stat()).size - at - 8) / (3 * fmt.channels)) };
    at += 8 + size + (size & 1);
  }
  throw new Error('认不出宿主给的 wav');
}

try {
  const { input, work, params, words } = await read(), out = path.join(work, 'sound.wav');
  if (!words?.length) throw new Error('没听出字，找不准哪里是换气，不动');
  const breaths = findBreaths(await samplesOf(input), words);
  await copyFile(input, out);
  const h = await open(out, 'r+');
  try {
    const { channels, rate, start, frames } = await wavOf(h);
    for (const x of breaths) {
      const from = Math.round(x.from * rate), n = Math.min(frames, Math.round(x.to * rate)) - from;
      if (n <= 0) continue;
      const gain = hush(n, rate, DOWN[params.level]), b = Buffer.alloc(n * channels * 3), at = start + from * channels * 3;
      await h.read(b, 0, b.length, at);
      for (let i = 0; i < n * channels; i++) b.writeIntLE(Math.round(b.readIntLE(i * 3, 3) * gain[Math.floor(i / channels)]), i * 3, 3);
      await h.write(b, 0, b.length, at);
    }
  } finally { await h.close(); }
  done({ files: { sound: 'sound.wav' }, data: { breaths } });
} catch (e) { fail(e); }
