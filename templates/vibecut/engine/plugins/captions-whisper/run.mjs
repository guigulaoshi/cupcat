// 识别字幕插件：用 whisper.cpp（功能清单的 speech.transcribe-whisper）把宿主给的成片声音识别成一个个字词，交回 data.words（[{ from, to, text }]，毫秒）。
// VIBECUT_WHISPER 可以换成别的命令、CUPCAT_WHISPER_MODEL 换模型（测试用）。
import { readFile } from 'node:fs/promises';
import { read, done, run, fail, path } from '../lib.mjs';

try {
  const { input, work, params, models } = await read();
  const model = process.env.CUPCAT_WHISPER_MODEL || models['whisper-large-v3-turbo-q5_0'], base = path.join(work, 'out'), lang = params.lang || 'zh';
  // -ml 1：一个字词一段，各带起止时间。中文给一句简体的提示，免得出繁体
  await run(process.env.VIBECUT_WHISPER || 'whisper-cli', ['-m', model, '-l', lang, '-f', input, '-oj', '-of', base, '-ml', '1', '-np', ...(lang === 'zh' ? ['--prompt', '以下是普通话的句子。'] : [])]);
  const words = JSON.parse(await readFile(`${base}.json`, 'utf8')).transcription.map(s => ({ from: s.offsets.from, to: s.offsets.to, text: s.text }));
  done({ data: { words } });
} catch (e) { fail(e); }
