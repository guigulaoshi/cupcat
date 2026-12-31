// 动画包里的大图给手机预览用的小文件：像素大小不变（页面怎么排都一样），只是压成有损的 WebP，通常是原来的十分之一上下。导出、电脑预览照旧用原图。
// 存在工程旁边的 .cache/graphic-small/，能再做；一个月没用到的清掉。压不小的、太长的、动图、SVG 不管，照送原图。
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { claim, sweepOld } from './cached.mjs';
import { openPage } from './chrome.mjs';
import { dropWork, works } from './plugins.mjs';
import { renameRetry } from './portable.mjs';

// 这么大以上才压；页面闲下来多久收掉后台浏览器
export const BIG = 300 * 1024;
// WebP 一边最多这么长，再长的压出来会少一截
const SIDE = 16383, REST_MS = 4000, KEEP_MS = 30 * 864e5, VERSION = 2;
export const canShrink = f => /\.(png|jpe?g)$/i.test(f);
const making = new Map(), files = new Map();
let shop = null, tail = Promise.resolve(), rest = null, seq = 0;
async function shrink(file, out) {
  clearTimeout(rest);
  const at = `/small/${++seq}`, part = `${out}.${randomUUID().slice(0, 8)}`; files.set(at, file); works.add(part);
  try {
    const page = await (shop ||= openPage({ files }));
    const got = Buffer.from(await page.run(`(async () => { const i = new Image(); i.src = '${at}'; await i.decode(); if (Math.max(i.naturalWidth, i.naturalHeight) > ${SIDE}) return ''; const c = new OffscreenCanvas(i.naturalWidth, i.naturalHeight); c.getContext('2d').drawImage(i, 0, 0);
      const b = await c.convertToBlob({ type: 'image/webp', quality: 0.86 }); if (b.type !== 'image/webp') throw new Error('压不成 WebP'); const back = await createImageBitmap(b); if (back.width !== i.naturalWidth || back.height !== i.naturalHeight) return ''; return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(b); }); })()`), 'base64');
    const raw = !got.length || got.length > (await stat(file)).size * 0.8;
    await writeFile(part, raw ? 'raw' : got); await renameRetry(part, raw ? `${out}.raw` : out);
  } catch (e) { const bad = shop; shop = null; void bad?.then(p => p.close()).catch(() => {}); throw e; } finally {
    files.delete(at); await dropWork(part);
    rest = setTimeout(() => { const was = shop; shop = null; void was?.then(p => p.close()).catch(() => {}); }, REST_MS); rest.unref();
  }
}
// 动起来的 PNG：压了就不动了
async function moves(file) {
  if (!/\.png$/i.test(file)) return false;
  const f = await open(file); try { const { buffer, bytesRead } = await f.read(Buffer.alloc(4096), 0, 4096, 0); return buffer.subarray(0, bytesRead).includes('acTL'); } finally { await f.close(); }
}
// 这张图的小文件，存在工程目录 home（工程文件在的那个）的缓存里；没有、不用压的回 ''。同一张只做一次，一张一张做
export async function smallOf(file, home) {
  const dir = canShrink(file) && home && path.join(home, '.cache', 'graphic-small'), s = dir && await stat(file).catch(() => null);
  if (!s || s.size < BIG) return '';
  const out = path.join(dir, `${createHash('sha256').update(JSON.stringify([VERSION, path.resolve(file), s.size, s.mtimeMs])).digest('hex').slice(0, 32)}.webp`);
  if (await claim(out)) return out;
  if (await claim(`${out}.raw`) || await moves(file)) return '';
  if (!making.has(out)) {
    const job = tail.then(async () => { await mkdir(dir, { recursive: true }); await shrink(file, out); await sweepOld(dir, KEEP_MS); });
    tail = job.catch(() => {}); making.set(out, job); void tail.then(() => making.delete(out));
  }
  await making.get(out);
  return await claim(out) ? out : '';
}
