// 提词稿存回文件（录像页 voice-recorder.mjs、手机录音页 media/edit/edit-cut.mjs 共用）：读的时候带上版本，存的时候核对。
// 稿子在别处改过（Agent、另一台设备）就不盖，把现在的内容和版本交回去让人选；同一页接连发的几次按序号只认最新的。
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fromOtio } from '../engine/core/otio.mjs';
import { renameRetry, withFileLock } from '../engine/tools/portable.mjs';

// 稿子可能放的几处，按先后；都没有时存成第一个
export const SCRIPT_FILES = ['project/文案.txt', '文案.txt', '口播稿.txt', 'project/口播稿.txt'];
// 找作品的稿子：第一个存在的就是，空的也算（清空过的稿子不翻出旧的那份）；都没有回 null，读不了就报错
export async function findScript(dir) {
  for (const from of SCRIPT_FILES) {
    try { return { from, text: await readFile(path.join(dir, from), 'utf8') }; }
    catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
  }
  return null;
}

// 字幕轨（role: captions）上的字，按时间排，带起止秒数
export function captionSegments(p) {
  const fps = Number(p?.fps) > 0 ? Number(p.fps) : 30, sec = f => Math.max(0, Math.round(((Number(f) || 0) / fps) * 100) / 100);
  return (p?.tracks || []).filter(t => t.role === 'captions' && !t.hidden)
    .flatMap(t => t.items.filter(c => c.enabled !== false && c.kind === 'text'))
    .sort((a, b) => a.start - b.start)
    .map(c => ({ start: sec(c.start), end: sec(Number(c.start) + Number(c.duration || 0)), text: String(c.props?.text || '').trim() })).filter(s => s.text);
}
// 一份工程的口播字幕连成稿子，一句一行；没有工程、读不懂都是 ''
export const captionScript = async file => { try { return captionSegments(fromOtio(JSON.parse(await readFile(file, 'utf8')))).map(s => s.text).join('\n'); } catch { return ''; } };

// 稿子的版本；没有文件、只有空白都是 ''
export const scriptRev = text => (String(text || '').trim() ? createHash('sha1').update(text).digest('hex').slice(0, 16) : '');

export function createScriptFiles() {
  const line = new Map(), last = new Map();   // 每个文件：排队写；上一次是谁写的、写成哪一版、第几次
  // base 是这一页读到（或上次存完）的版本，by 是这一页的编号，seq 越来越大。
  // 回 { ok, rev } / { ok, stale, rev }（这一页更新的已经存过）/ { conflict, text, rev }（没写）
  function save(file, { text, base = '', by = '', seq = 0 }) {
    // 平台的离线补交、另一个服务也会写这份稿子：读一遍到写完之间拿着锁
    const run = (line.get(file) || Promise.resolve()).then(() => withFileLock(file, async () => {
      const now = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
      const rev = scriptRev(now), had = last.get(file), mine = !!by && had?.by === by && had.rev === rev;
      if (mine && seq < had.seq) return { ok: true, stale: true, rev };
      if (!mine && base !== rev && now !== text) return { conflict: true, text: now, rev };
      if (now !== text) {
        await mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.${randomUUID()}.tmp`;
        try { await writeFile(temp, text); await renameRetry(temp, file); } finally { await rm(temp, { force: true }); }
      }
      last.set(file, { by, rev: scriptRev(text), seq });
      return { ok: true, rev: scriptRev(text) };
    }));
    const tail = run.catch(() => {});
    line.set(file, tail);
    void tail.then(() => { if (line.get(file) === tail) line.delete(file); });
    return run;
  }
  return { save };
}
