// 算一个目录或文件在磁盘上占多少（顺着软链算真文件，同一个真文件只算一次）；后台「文件」页和剪辑清单都用。
import { realpath, stat, readdir } from 'node:fs/promises';
import path from 'node:path';

// 一个目录（或文件）占多少：顺着软链算真文件，同一个真文件只算一次
export async function sizeOf(p, seen = new Set()) {
  let real; try { real = await realpath(p); } catch { return 0; }
  if (seen.has(real)) return 0;
  seen.add(real);
  let info; try { info = await stat(real); } catch { return 0; }
  if (!info.isDirectory()) return info.size;
  let total = 0;
  let names = []; try { names = await readdir(real); } catch { return 0; }
  for (const n of names) total += await sizeOf(path.join(real, n), seen);
  return total;
}
