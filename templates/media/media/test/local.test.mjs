import { IS_WIN } from '../lib/portable.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTranscript } from '../live/local.mjs';

test('转写结果：正常的话保留，音乐和静音上编出来的套话丢掉', () => {
  assert.equal(cleanTranscript('大家好,我今天想聊一聊,为什么我从大厂辞职。\n'), '大家好,我今天想聊一聊,为什么我从大厂辞职。');
  assert.equal(cleanTranscript('记得订阅我的频道，字幕我后面会加'), '记得订阅我的频道，字幕我后面会加');
  for (const junk of ['', '。', '(音乐)', '[掌声] ', '谢谢观看', '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目', '字幕by索兰娅', '字幕志愿者 杨栋梁', '好的好的好的好的好的好的']) assert.equal(cleanTranscript(junk), '', junk);
});

test('直播转写默认用 FunASR（主播几乎只讲中文）：口头禅、结巴去掉；没装好就退回 whisper；起的是 funasr_server.py，送的是整段 WAV', async () => {
  const { tidySpoken, pickEngine, createTranscriber } = await import('../live/local.mjs');
  assert.equal(tidySpoken('呃，我我觉得就就就是这样'), '我觉得就是这样');
  assert.equal(tidySpoken('谢谢谢谢谢谢大家'), '谢谢大家');
  assert.equal(tidySpoken('嗯嗯好的'), '好的');
  assert.equal(tidySpoken('我们 那 个 manager'), '我们那个 manager');
  assert.equal(tidySpoken('妈妈说哈哈哈'), '妈妈说哈哈哈', '叠字词不动');
  assert.equal(await pickEngine('whisper'), 'whisper');
  const spawned = [], posted = [];
  const fake = { on() {}, kill() {} };
  const t = createTranscriber({ engine: 'funasr', spawnImpl: (cmd, args) => { spawned.push([cmd, args]); return fake; }, fetchImpl: async (url, opts = {}) => { if (opts.method === 'POST') { posted.push([url, opts.headers, opts.body.length]); return new Response(JSON.stringify({ text: '嗯，我我今天聊聊' })); } return new Response('{}'); } });
  const wav = Buffer.alloc(64); wav.write('RIFF', 0, 'ascii'); wav.write('WAVE', 8, 'ascii');
  assert.equal(await t.transcribe(wav.toString('base64')), '我今天聊聊');
  assert.match(spawned[0][0].replace(/\\/g, '/'), IS_WIN ? /funasr\/venv\/Scripts\/python\.exe$/ : /funasr\/venv\/bin\/python$/);
  assert.match(spawned[0][1][0], /funasr_server\.py$/);
  assert.deepEqual([posted[0][0].endsWith('/inference'), posted[0][1]['Content-Type'], posted[0][2]], [true, 'audio/wav', 64]);
  assert.equal(t.engine(), 'funasr');
});
