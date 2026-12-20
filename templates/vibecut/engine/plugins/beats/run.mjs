// 踩点插件：用 tools/beats.mjs 的算法听出节拍，交回 data { bpm, beats（秒）, strength（每拍多响） }。
import { read, done, fail } from '../lib.mjs';
import { beatsOf } from '../../tools/beats.mjs';

try {
  const { input } = await read();
  done({ data: await beatsOf(input) });
} catch (e) { fail(e); }
