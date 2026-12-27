// 本机语音转写：一个常驻的本机小服务，模型只加载一次。声音片段只在本机处理，转完即弃，不落盘。
// 默认用 FunASR（funasr_server.py；主播几乎只讲中文，FunASR 中文同音字认得准、不编句子、快），
// 本机没装好 FunASR（工具目录 funasr 里没有 venv 或模型；CatBox 里是总目录 tools/funasr）就退回 whisper-server。CUPCAT_ASR=whisper 强制用 whisper。
import { spawn, execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findMainRoot, runtime } from '../common/paths.mjs';
import { venvPython } from '../lib/portable.mjs';
import { toolPath } from '../../../vibecut/engine/tools/tool-dirs.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// 仓库主目录：数据目录、FunASR 都只认这里（在 worktree 里跑也用主目录那份，worktree 会被清掉）
const mainRepo = findMainRoot();
export { runtime };
export const whisperModel = process.env.CUPCAT_WHISPER_MODEL || path.join(runtime, 'models/ggml-large-v3-turbo-q5_0.bin');
// CatBox 里在总目录 tools/funasr/，不在 CatBox 时在主目录 .local/audio-tools/funasr（规则见 vibecut 的 tool-dirs.mjs）
export const funasrDir = process.env.CUPCAT_FUNASR_DIR || toolPath('funasr', { workspaces: [mainRepo] });
const funasrPython = venvPython(path.join(funasrDir, 'venv'));
const funasrReady = async () => { try { await access(funasrPython); await access(path.join(funasrDir, 'models')); return true; } catch { return false; } };
// 用哪个：没指定就 FunASR，FunASR 没装好就 whisper
export async function pickEngine(want = process.env.CUPCAT_ASR) {
  if (want === 'whisper') return 'whisper';
  return await funasrReady() ? 'funasr' : 'whisper';
}

export async function speechStatus() {
  if (await pickEngine() === 'funasr') return { speech: true, engine: 'funasr' };
  try { await access(whisperModel); } catch { return { speech: false, reason: '没有找到本地语音模型' }; }
  return new Promise(resolve => execFile('whisper-server', ['--help'], { timeout: 8000 }, error => resolve(error?.code === 'ENOENT' ? { speech: false, reason: '没有安装 whisper-server' } : { speech: true })));
}

// whisper 在音乐和静音上常编出的套话，不能当成主播说的话。
const HALLUCINATIONS = /^(请不吝点赞.*|(谢谢|感谢)(大家)?(观看|收看|收听).*|字幕\s*(by|[:：]).*|.*字幕组.*|.*字幕(志愿者|制作|提供|校对).*|.*索兰娅.*|优优独播剧场.*|明镜与点点栏目.*|(作词|作曲|编曲)\s*[:：]?.*)$/i;
export function cleanTranscript(text) {
  const value = String(text || '').replace(/[\[（(][^\]）)]{0,12}[\]）)]/g, '').replace(/\s+/g, ' ').trim();
  if (value.replace(/[\p{P}\p{S}\s]/gu, '').length < 2 || HALLUCINATIONS.test(value)) return '';
  // 同一个短语整段重复，是模型卡住了。
  if (/(.{2,12})\1{3,}/.test(value)) return '';
  return value;
}

// FunASR 照实记口头禅和结巴：呃、嗯去掉；我我、就就这种叠了的虚字只留一个；两到四个字的词连说三遍以上只留一遍（谢谢谢谢谢谢 → 谢谢）
export function tidySpoken(text) {
  return String(text || '')
    .replace(/(?<=[\u4e00-\u9fff，。！？、])\s+(?=[\u4e00-\u9fff])/g, '')
    .replace(/[呃嗯]+[，,、]?/g, '')
    .replace(/([我你他她它就这那是在的有要会])\1+/g, '$1')
    .replace(/(.{2,4})\1{2,}/g, '$1')
    .replace(/^[，,、。\s]+/, '')
    .trim();
}

const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

export function createTranscriber({ model = whisperModel, engine: want, spawnImpl = spawn, fetchImpl = fetch } = {}) {
  let child = null, port = 0, ready = null, gen = 0, engine = want === 'funasr' || want === 'whisper' ? want : '';
  async function start() {
    if (ready) return ready;
    const my = gen;
    ready = (async () => {
      engine ||= await pickEngine(want);
      if (engine === 'whisper') await access(model).catch(() => { throw new Error('尚未准备本地语音模型'); });
      port = await freePort();
      if (my !== gen) throw new Error('本地语音服务已停');   // 准备的工夫里叫停了：不再起进程
      // FunASR 起来要加载模型，二三十秒；whisper 几秒
      const c = child = engine === 'funasr'
        ? spawnImpl(funasrPython, [path.join(root, 'funasr_server.py'), String(port)], { stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, CUPCAT_FUNASR_DIR: funasrDir } })
        : spawnImpl('whisper-server', ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-l', 'zh', '-t', '4', '-nt', '-sns', '-nf', '-bs', '1', '--prompt', '以下是普通话直播的口语内容。'], { stdio: ['ignore', 'ignore', 'ignore'] });
      c.on('exit', () => { if (child === c) { child = null; ready = null; } });
      c.on('error', () => { if (child === c) { child = null; ready = null; } });
      for (let i = 0; i < (engine === 'funasr' ? 360 : 80); i++) {
        if (!child) throw new Error('本地语音服务没有启动成功');
        try { await fetchImpl(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }); return; } catch { await new Promise(r => setTimeout(r, 250)); }
      }
      throw new Error('本地语音服务启动超时');
    })().catch(error => { if (my === gen) { ready = null; child?.kill(); child = null; } throw error; });
    return ready;
  }
  return {
    async transcribe(audio) {
      if (typeof audio !== 'string' || audio.length > 2000000 || !/^[a-zA-Z0-9+/=]+$/.test(audio)) throw new Error('语音片段格式不正确');
      const bytes = Buffer.from(audio, 'base64');
      if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('需要 PCM WAV 语音片段');
      await start();
      if (engine === 'funasr') {
        const res = await fetchImpl(`http://127.0.0.1:${port}/inference`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: bytes, signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error('本地转写失败');
        return cleanTranscript(tidySpoken((await res.json()).text));
      }
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'voice.wav');
      form.append('response_format', 'json'); form.append('temperature', '0');
      const res = await fetchImpl(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error('本地转写失败');
      return cleanTranscript((await res.json()).text);
    },
    engine: () => engine,
    warm: () => start().catch(() => {}),
    close() { gen++; const c = child; child = null; ready = null; c?.kill(); }
  };
}
