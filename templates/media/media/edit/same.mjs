// 导入素材去重：手机先报文件的大小和摘要（开头、正中、末尾各 1 MB，小文件是整个），电脑上有一样的就不传。
// 大文件摘要一样只算「像」（中间可能不同）：再让手机把整个文件算一遍（wholeOf），对上了才算一样。两个算法跟 cut/send-file.js 的 signOf、wholeOf 一样。
import { createHash } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';

const PART = 1 << 20, SLICE = 8 << 20;
export const sampled = size => size > PART * 3;   // 摘要没盖住整个文件
export async function signOf(file) {
  const h = createHash('sha256'), f = await open(file);
  try {
    const { size } = await f.stat();
    for (const [at, long] of size <= PART * 3 ? [[0, size]] : [[0, PART], [Math.floor((size - PART) / 2), PART], [size - PART, PART]]) {
      const buf = Buffer.alloc(long);
      for (let n = 0; n < long;) { const { bytesRead } = await f.read(buf, n, long - n, at + n); if (!bytesRead) throw new Error('读的时候文件变短了'); n += bytesRead; }
      h.update(buf);
    }
  } finally { await f.close(); }
  return h.digest('hex');
}
// 整个文件：每 8 MB 一段各算一个，再把这些连起来算一个（手机上一次只读一段，不占内存）
export async function wholeOf(file) {
  const all = createHash('sha256'), f = await open(file), buf = Buffer.alloc(SLICE);
  try {
    for (let at = 0; ;) {
      let n = 0;
      while (n < SLICE) { const { bytesRead } = await f.read(buf, n, SLICE - n, at + n); if (!bytesRead) break; n += bytesRead; }
      if (n) all.update(createHash('sha256').update(buf.subarray(0, n)).digest());
      at += n;
      if (n < SLICE) return all.digest('hex');
    }
  } finally { await f.close(); }
}
// dir 里这么大的文件（软链、藏起来的、没传完的不算），旧的在前
export async function sized(dir, size) {
  const out = [];
  for (const n of await readdir(dir).catch(() => [])) {
    if (n.startsWith('.')) continue;
    const s = await lstat(path.join(dir, n)).catch(() => null);
    if (s?.isFile() && s.size === size) out.push({ f: path.join(dir, n), at: s.mtimeMs });
  }
  return out.sort((a, b) => a.at - b.at).map(x => x.f);
}
