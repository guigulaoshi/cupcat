// 识别字幕插件：用 whisper.cpp（功能清单的 speech.transcribe-whisper）把宿主给的成片声音识别成一个个字词，交回 data.words（[{ from, to, text }]，毫秒）
// 和 data.sounds（有声音的几截 [[起, 止], …]，毫秒）。
// 时间用 DTW 对出来的（whisper 自己给的是把一句话平均摊给每个字，能差大半秒）；模型认不出是哪一种的才退回那个。
// VIBECUT_WHISPER 可以换成别的命令、CUPCAT_WHISPER_MODEL 换模型（测试用）。
import { readFile } from 'node:fs/promises';
import { read, done, run, fail, path } from '../lib.mjs';
import { levelsOf, voiced } from '../../core/caption-align.mjs';

// DTW 给的是一个字说到一半的时候：往前挪这么多毫秒是开口（拿逐字转写和停顿后的起音量出来的）
const DTW_LATE = 140;
// whisper.cpp 的 --dtw 要说是哪种模型：照模型文件名认（ggml-large-v3-turbo-q5_0.bin → large.v3.turbo）
const kindOf = file => { const m = /ggml-(tiny|base|small|medium|large-v[123](?:-turbo)?)(\.en)?(?:-q\d\w*)?\.bin$/.exec(path.basename(file)); return m ? `${m[1].replaceAll('-', '.')}${m[2] || ''}` : ''; };

// 一个汉字的字节可能拆在几个记号里：拼齐了再解码。at 是 DTW 的时间，没有的用它自己那段的起点
function wordsOf(json) {
  const list = [], text = b => Buffer.concat(b).toString('utf8');
  for (const s of json.transcription) {
    if (!s.tokens?.length) { list.push({ text: Buffer.from(s.text, 'latin1').toString('utf8'), from: s.offsets.from, to: s.offsets.to }); continue; }
    let buf = [], from = 0;
    for (const k of s.tokens) {
      if (k.text.startsWith('[_')) continue;
      if (!buf.length) from = k.t_dtw > 0 ? Math.max(0, k.t_dtw * 10 - DTW_LATE) : k.offsets.from;
      buf.push(Buffer.from(k.text, 'latin1'));
      if (text(buf).includes('\ufffd')) continue;
      list.push({ text: text(buf), from, to: k.t_dtw > 0 ? null : k.offsets.to }); buf = [];
    }
  }
  // DTW 只有起点：说到下一个字开口为止，最多半秒
  return list.map((w, i) => ({ from: w.from, to: w.to ?? Math.max(w.from + 60, Math.min(list[i + 1]?.from ?? w.from + 300, w.from + 500)), text: w.text }));
}
// 宿主给的是 16k 单声道 16 位的 wav
async function soundsOf(file) {
  const b = await readFile(file), at = b.indexOf('data', 12, 'latin1');
  if (b.toString('latin1', 0, 4) !== 'RIFF' || at < 0 || b.readUInt16LE(34) !== 16 || b.readUInt16LE(22) !== 1) return [];
  const pcm = b.subarray(at + 8), n = pcm.length >> 1, samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = pcm.readInt16LE(i * 2);
  return voiced(levelsOf(samples, b.readUInt32LE(24)));
}

try {
  const { input, work, params, models } = await read();
  const model = process.env.CUPCAT_WHISPER_MODEL || models['whisper-large-v3-turbo-q5_0'], base = path.join(work, 'out'), lang = params.lang || 'zh', kind = kindOf(model);
  // 中文给一句简体的提示，免得出繁体。DTW 跟快速注意力不能一起开
  await run(process.env.VIBECUT_WHISPER || 'whisper-cli', ['-m', model, '-l', lang, '-f', input, '-of', base, '-np', ...(kind ? ['-ojf', '-nfa', '--dtw', kind] : ['-oj', '-ml', '1']), ...(lang === 'zh' ? ['--prompt', '以下是普通话的句子。'] : [])]);
  done({ data: { words: wordsOf(JSON.parse(await readFile(`${base}.json`, 'latin1'))), sounds: await soundsOf(input).catch(() => []) } });
} catch (e) { fail(e); }
