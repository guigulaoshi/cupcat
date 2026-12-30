// 手机预览的小段：每一段画面、每一段声音各封成一个能单独放的小文件（fMP4），文件名就是内容的哈希。手机按片单（pieces.json）拼着放，下过的存在手机里，改了哪儿只下那几段。
// 画面和声音切在同样的地方。声音两头各多编 PAD 个采样点，放的时候只取中间（media 的 cut/pieces.js），接缝处听不出来。
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { renameRetry } from './portable.mjs';
import { RATE } from './mix.mjs';

// 段的封法、编法变了就换一个，存着的作废
const VERSION = 1, BYTES = 8;
export const PAD = 2048;
// AAC 编码器自己在最前面多出的一截：放的时候也要让开
const PRIMING = 1024;
export const LEAD_S = (PAD + PRIMING) / RATE;
const FMP4 = ['-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-f', 'mp4'];
const name = (kind, data) => createHash('sha256').update(`${kind}${VERSION}\n`).update(data).digest('hex').slice(0, 32);
const size = f => stat(f).then(s => s.size, () => 0);

// plan 是 core/chunks.mjs 的分段；chunkOf(i) 回第 i 段编好的裸画面文件；sound 是整条的裸声音（没有就是静音）；list 是片单写到哪；run(参数) 跑 ffmpeg
export async function piecesFor({ dir, plan, fps, chunkOf, sound, list, run }) {
  await mkdir(dir, { recursive: true });
  const items = plan.map(w => ({ from: w.from / fps, to: w.to / fps })), at = f => Math.round(f / fps * RATE), making = new Map();
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => { const tmp = `${list}.tmp`; await writeFile(tmp, JSON.stringify({ lead: LEAD_S, seconds: plan.at(-1).to / fps, list: items })); await renameRetry(tmp, list); }));
  // 有就用存着的（记一下刚用过），没有就做；同样的两段只做一次
  const once = (file, make) => {
    if (!making.has(file)) making.set(file, (async () => {
      if (await size(file)) { const t = new Date(); await utimes(file, t, t).catch(() => {}); return size(file); }
      const tmp = path.join(dir, `.${randomUUID().slice(0, 8)}`);
      try { await make(tmp); await renameRetry(tmp, file); } finally { await rm(tmp, { force: true }).catch(() => {}); }
      return size(file);
    })());
    return making.get(file);
  };
  const heard = async ({ from, to }) => {
    const a = at(from) - PAD, b = at(to) + PAD, data = Buffer.alloc((b - a) * BYTES);
    if (!sound) return data;
    const h = await open(sound);
    try { const skip = Math.max(0, -a) * BYTES; await h.read(data, skip, data.length - skip, Math.max(0, a) * BYTES); } finally { await h.close(); }
    return data;
  };
  await save();
  return {
    // 第 i 段的裸画面编好了：封成小段，记进片单
    async add(i) {
      const chunk = chunkOf(i), v = name('v', path.basename(chunk)), pcm = await heard(plan[i]), a = name('a', pcm);
      const [vb, ab] = await Promise.all([
        once(path.join(dir, `${v}.mp4`), tmp => run(['-v', 'error', '-framerate', String(fps), '-f', 'h264', '-i', chunk, '-c', 'copy', '-bsf:v', `setts=ts=N/(${fps}*TB)`, ...FMP4, '-y', tmp])),
        once(path.join(dir, `${a}.m4a`), async tmp => {
          const raw = `${tmp}.f32`;
          try { await writeFile(raw, pcm); await run(['-v', 'error', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', raw, '-c:a', 'aac', '-b:a', '128k', ...FMP4, '-frag_duration', '1000000', '-y', tmp]); } finally { await rm(raw, { force: true }).catch(() => {}); }
        }),
      ]);
      Object.assign(items[i], { v, a, vb, ab });
      await save();
    },
  };
}

// 片单齐不齐：每一段都写上了、文件也都在
export async function piecesWhole(list, dir) {
  try {
    const { list: items } = JSON.parse(await readFile(list, 'utf8'));
    return items.length > 0 && (await Promise.all(items.flatMap(x => (x.v && x.a ? [size(path.join(dir, `${x.v}.mp4`)), size(path.join(dir, `${x.a}.m4a`))] : [0])))).every(Boolean);
  } catch { return false; }
}

// 还留着的片单都不用、又放了三天的小段删掉
export async function sweepPieces(dir, lists) {
  const keep = new Set((await Promise.all(lists.map(f => readFile(f, 'utf8').then(s => JSON.parse(s).list.flatMap(x => [`${x.v}.mp4`, `${x.a}.m4a`]), () => [])))).flat());
  for (const n of await readdir(dir).catch(() => [])) {
    if (keep.has(n)) continue;
    const f = path.join(dir, n), s = await stat(f).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 3 * 864e5) await rm(f, { force: true }).catch(() => {});
  }
}
