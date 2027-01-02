// 逐字听写：把一份素材的声音听成一个个字，带起止毫秒。去气口、自动处理声音靠它（字幕用的是「识别字幕」那个功能，不走这里）。
// 用 FunASR（scripts/listen_words.py，功能清单 speech.transcribe-funasr）；没装就说清怎么装，不拿别的凑合。VIBECUT_LISTEN 可以换成别的命令（测试用）：命令后面接一对或几对 输入.wav 输出.json。
// 听过的存在工程的旁路文件夹（listen-<指纹>.json），同一个文件不听第二遍。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { command, ffmpeg, pythonIn, script } from '../plugins/lib.mjs';
import { PluginError } from '../core/plugins.mjs';
import { extract, fingerprint, run } from './process.mjs';
import { dropWork, workDir } from './plugins.mjs';
import { renameRetry } from './portable.mjs';

const VERSION = 1, LATE = 37;
// 内容没变、只是音量和音色差一点的几份：同一个地方几份听出来不一样，说明识别本来就拿不准那里
const TWISTS = ['volume=-4dB,highshelf=f=3000:g=-3', `adelay=${LATE}:all=1,highpass=f=90`];
const setup = () => `语音识别 FunASR 没装（每个字的起止时间、处理完核对字都靠它）：跑 python3 "${script('listen_words.py')}" --setup（Windows 把 python3 换成 python），约 1 GB 模型`;

// 回 [{ from, to, text }]
export const listen = async (src, dir, opts) => (await hear(src, dir, opts)).words;
// 连听三遍，后两遍稍微变一点：回 { words, again: [words, words] }。处理前的原声这样听，当核对的底
export const listenThrice = (src, dir, opts) => hear(src, dir, { ...opts, twists: TWISTS });

async function hear(src, dir, { twists = [], log = () => {} } = {}) {
  const key = await fingerprint(src, ['listen', VERSION, twists, process.env.VIBECUT_LISTEN || '']), file = path.join(dir, `listen-${key}.json`);
  const have = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (Array.isArray(have?.data?.words)) return have.data;
  const [cmd, ...pre] = command('VIBECUT_LISTEN', () => [...pythonIn('funasr/venv', { must: setup() }), script('listen_words.py')]);
  await mkdir(dir, { recursive: true });
  const work = workDir(path.join(dir, '.work-')), at = n => path.join(work, n);
  try {
    await extract(src, at('0.wav'), { rate: 16000 });
    await Promise.all(twists.map((af, i) => run(ffmpeg(), ['-y', '-v', 'error', '-i', at('0.wav'), '-af', af, '-ar', '16000', at(`${i + 1}.wav`)])));
    log('逐字听写');
    const all = [0, ...twists.map((_, i) => i + 1)];
    await run(cmd, [...pre, ...all.flatMap(i => [at(`${i}.wav`), at(`${i}.json`)])]).catch(e => { throw new PluginError(`逐字听写没成：${e.message}`); });
    const [words, ...again] = await Promise.all(all.map(async i => {
      const got = JSON.parse(await readFile(at(`${i}.json`), 'utf8')).words, late = twists[i - 1]?.startsWith('adelay') ? LATE : 0;
      if (!Array.isArray(got) || got.some(w => !(w?.to >= w?.from))) throw new PluginError('逐字听写没交回每个字的时间');
      return late ? got.map(w => ({ ...w, from: w.from - late, to: w.to - late })) : got;
    }));
    const data = { words, again };
    await writeFile(at('done.json'), JSON.stringify({ data }));
    await renameRetry(at('done.json'), file);
    return data;
  } finally { await dropWork(work); }
}
