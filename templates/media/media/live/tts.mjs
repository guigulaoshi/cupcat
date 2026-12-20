// 朗读上屏的观众问题：每次上屏念出来，念的时候文字上显示进度。
// 用 Mac 自带的语音（say，默认「婷婷」，本机开关 CUPCAT_TTS_VOICE 可换）念成音频文件，转成 m4a，记下有多长；
// 语速是 say 默认的两倍：-r 380；本机开关 CUPCAT_TTS_RATE 可改。
// 同一句话念过就不再念（按语音、语速和文字取名，存在运行目录 tts/）。页面按“几点开始、多长”放声音、画进度（wall.js）。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

const run = (bin, args) => new Promise((done, fail) => execFile(bin, args, { timeout: 60000 }, (error, out) => (error ? fail(error) : done(String(out || '')))));

export function createTts({ dir, voice = process.env.CUPCAT_TTS_VOICE || 'Tingting', rate = Number(process.env.CUPCAT_TTS_RATE) || 380, say = '/usr/bin/say', afconvert = '/usr/bin/afconvert', afinfo = '/usr/bin/afinfo' } = {}) {
  const busy = new Map();
  // 念一句：回 { name: 文件名, dur: 秒 }；念不了回 null
  async function make(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!text || !dir) return null;
    const name = `${createHash('sha1').update(`${voice}\n${rate}\n${text}`).digest('hex').slice(0, 20)}.m4a`, out = path.join(dir, name);
    if (busy.has(name)) return busy.get(name);
    const job = (async () => {
      await mkdir(dir, { recursive: true });
      try { await stat(out); } catch {
        const raw = `${out}.aiff`;
        // 文字从参数传给 say（不经过 shell），开头是“-”的也不会被当成选项
        await run(say, ['-v', voice, '-r', String(rate), '-o', raw, '--', text]);
        try { await run(afconvert, [raw, out, '-f', 'm4af', '-d', 'aac']); } finally { await unlink(raw).catch(() => {}); }
      }
      const dur = Number(/estimated duration: ([\d.]+)/.exec(await run(afinfo, [out]))?.[1]);
      return Number.isFinite(dur) && dur > 0 ? { name, dur } : null;
    })().catch(() => null).finally(() => busy.delete(name));
    busy.set(name, job);
    return job;
  }
  const file = name => (/^[0-9a-f]{20}\.m4a$/.test(name) && dir ? path.join(dir, name) : null);
  return { make, file, voice };
}
