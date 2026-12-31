// 素材的小版本：手机点开素材放的是它，不拉原片。短边最多 720、每半秒一个关键帧（拖到哪都马上出画面），大小约是手机原片的十几分之一；颜色跟导出成片同一套换算。
// 放在项目的 project/.cache/small/<哪个文件>-<哪一版>.mp4，能再做，不备份。看素材清单时没有的排上，一次做一个、让着别的事；
// 原片本来就小的不做，留一个同名的 .raw 记着，直接放原片。做不成的这次不反复试，手机照旧放原片。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import path from 'node:path';
import { killTree, renameRetry } from '../lib/portable.mjs';
import { realFile } from '../../../vibecut/engine/in-use.mjs';
import { HDR_VERSION, hdrOf, sdrFilters } from '../../../vibecut/engine/tools/hdr.mjs';

export const SMALL_NAME = /^[a-f0-9]{16}-[a-f0-9]{16}\.mp4$/;
export const smallDir = home => path.join(home, 'project', '.cache', 'small');
const sha = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
const IS_709 = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
export const smallArgs = (src, out, hdr = '') => ['-y', '-v', 'error', '-i', src, '-map', '0:v:0', '-map', '0:a:0?',
  '-vf', ["scale=w='if(gt(iw,ih),-2,min(720,iw))':h='if(gt(iw,ih),min(720,ih),-2)'", ...sdrFilters(hdr), 'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv', 'format=yuv420p'].join(','),
  '-fpsmax', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-maxrate', '3M', '-bufsize', '6M', '-force_key_frames', 'expr:gte(t,n_forced*0.5)', '-threads', '4', ...IS_709,
  '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', out];

export async function shrink(src, out, { signal } = {}) {
  signal?.throwIfAborted();
  const hdr = await hdrOf(src);
  signal?.throwIfAborted();
  const child = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', smallArgs(src, out, hdr), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const stop = () => killTree(child.pid, 'SIGKILL');
  let said = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { said = (said + d).slice(-400); });
  child.once('spawn', () => { try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 调不了就照常跑 */ } });
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await new Promise((ok, no) => { child.once('error', no); child.once('close', code => (code === 0 ? ok() : no(new Error(said.trim() || `ffmpeg 退出码 ${code}`)))); });
  } finally { signal?.removeEventListener('abort', stop); }
}

export function createSmalls({ make = shrink, log = () => {} } = {}) {
  const abort = new AbortController(), state = new Map(), running = new Map(), gen = new Map();   // 目标文件 → wait/bad；running、gen 按项目加前缀记进行中的和删改代数（别的项目里同名的素材不相干）
  let tail = Promise.resolve();
  const has = f => stat(f).then(s => s.isFile(), () => false);
  // 哪个文件：prefix 是文件名的前半截，who 是在这几张表里的键
  const which = async (home, file) => {
    const h = await realFile(home), prefix = sha(path.relative(h, await realFile(file)).split(path.sep).join('/'));
    return { prefix, who: `${h}\n${prefix}` };
  };
  const nameOf = async (prefix, file, info) => `${prefix}-${sha(`${info.size}:${Math.round(info.mtimeMs)}${await hdrOf(file) ? `:hdr${HDR_VERSION}` : ''}`)}`;
  async function build(home, file, info, base, who, myGen) {
    const dir = smallDir(home), out = path.join(dir, `${base}.mp4`), tmp = path.join(dir, `.${base}.tmp`);
    const job = new AbortController();
    const onAll = () => job.abort();
    abort.signal.addEventListener('abort', onAll, { once: true });
    if (abort.signal.aborted || (gen.get(who) || 0) !== myGen) { abort.signal.removeEventListener('abort', onAll); return; }
    running.set(who, job);
    await mkdir(dir, { recursive: true });
    try {
      await make(file, tmp, { signal: job.signal });
      if (job.signal.aborted || (gen.get(who) || 0) !== myGen) return;
      const got = await stat(tmp), now = await stat(file).catch(() => null);
      if (!now || now.size !== info.size || now.mtimeMs !== info.mtimeMs || (gen.get(who) || 0) !== myGen) return;   // 做的时候原片换了或删了
      if (got.size > info.size * 0.7) await writeFile(path.join(dir, `${base}.raw`), ''); else await renameRetry(tmp, out);
      if ((gen.get(who) || 0) !== myGen) { await rm(out, { force: true }).catch(() => {}); await rm(path.join(dir, `${base}.raw`), { force: true }).catch(() => {}); return; }
      // 同一个文件以前的那几版不要了
      for (const n of await readdir(dir)) if (n.startsWith(`${base.slice(0, 16)}-`) && !n.startsWith(base)) await rm(path.join(dir, n), { force: true });
    } finally {
      if (running.get(who) === job) running.delete(who);
      abort.signal.removeEventListener('abort', onAll);
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
  return {
    // 这条素材做好的小版本叫什么；还没有就排上，回空的
    async of(home, file, info) {
      const { prefix, who } = await which(home, file), base = await nameOf(prefix, file, info), key = path.join(smallDir(home), base);
      if (await has(`${key}.mp4`)) return `${base}.mp4`;
      if (state.has(key) || abort.signal.aborted || await has(`${key}.raw`) || state.has(key)) return '';
      const myGen = gen.get(who) || 0;
      state.set(key, 'wait');
      tail = tail.then(async () => {
        if (abort.signal.aborted || (gen.get(who) || 0) !== myGen) { state.delete(key); return; }
        try { await build(home, file, info, base, who, myGen); state.delete(key); } catch (e) {
          if (abort.signal.aborted || (gen.get(who) || 0) !== myGen) { state.delete(key); return; }
          state.set(key, 'bad');
          log(`剪辑：${path.basename(file)} 的小版本没做成，手机先放原片：${e.message}`);
        }
      });
      return '';
    },
    // 素材删了：中止正在做的小版本并跟着删
    async drop(home, file) {
      const dir = smallDir(home), { prefix, who } = await which(home, file), mine = `${prefix}-`;
      gen.set(who, (gen.get(who) || 0) + 1);
      running.get(who)?.abort();
      for (const n of await readdir(dir).catch(() => [])) if (n.startsWith(mine)) await rm(path.join(dir, n), { force: true }).catch(() => {});
    },
    idle: () => tail,
    close() { abort.abort(); },
  };
}
