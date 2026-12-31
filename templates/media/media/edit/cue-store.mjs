// 待改批注存在哪、怎么改：project/cues.json = { version, cues, log }。页面不交整份列表，交一条条改动 { op, id, cue, shot? }（cue 是 null 就是删）：
// op 是这次改动的编号「哪个页面-第几次」。log.ops 记着收过的，回话断了、页面重开再交来的同一次改动不做第二遍；同一个页面对同一条后来又改过的，晚到的旧改动不算。
// log.gone 记着交给 Agent 了的、删掉了的批注和它当时的内容：原样再交来的不收，内容改过的才算新提的。
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry } from '../lib/portable.mjs';

export const CUE_MAX = 200, CUE_NOTE_MAX = 2000, SCRIPT_MAX = 200000;
const OPS_KEPT = 1000, GONE_KEPT = 400;
// 批注上圈的几笔：每笔一串点，[横, 竖] 是画面宽、高的几分之几（0–1）。提批注那一刻的画面（圈过的连圈一起）存在 CUE_SHOTS，文件名是批注编号
export const CUE_SHOTS = 'project/批注画面', SHOT_MAX = 4 << 20;
const cleanMarks = list => (Array.isArray(list) ? list : []).slice(0, 20)
  .map(s => (Array.isArray(s) ? s : []).slice(0, 200).filter(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && n >= 0 && n <= 1)).map(p => p.map(n => Math.round(n * 1000) / 1000)))
  .filter(s => s.length);
export const normalizeCues = list => {
  if (!Array.isArray(list)) return [];
  const clean = [];
  for (const item of list.slice(0, CUE_MAX)) {
    if (!item || typeof item !== 'object') continue;
    const note = String(item.note ?? '').trim().slice(0, CUE_NOTE_MAX);
    // 指定的素材可以好几个；早先存的是单个对象
    const media = [item.media].flat().filter(m => m && typeof m === 'object' && String(m.name ?? '').trim()).slice(0, 10).map(m => ({
      name: String(m.name).trim().slice(0, 200), ...(typeof m.title === 'string' && m.title.trim() ? { title: m.title.trim().slice(0, 80) } : {}), kind: ['image', 'video', 'audio', 'other'].includes(m.kind) ? m.kind : 'image',
      ...(typeof m.url === 'string' && m.url.startsWith('/edit/cut/file/') ? { url: m.url } : {}) }));
    if (!media.length && !note) continue;
    const marks = cleanMarks(item.marks), shot = `${CUE_SHOTS}/${item.id}.jpg`;
    const rawTime = Number(item.time);
    const hasTime = item.time != null && item.time !== '' && Number.isFinite(rawTime) && rawTime >= 0;
    const src = item.source === 'timeline' || item.source === 'transcript' || item.source === 'script' ? item.source : '';
    clean.push({
      id: String(item.id || `cue-${clean.length + 1}`).slice(0, 48),
      ...(/^[A-Za-z0-9-]{1,32}$/.test(item.variant || '') ? { variant: item.variant } : {}),   // 在哪一版上打的；没写是默认那版
      ...(/^[a-f0-9]{16}$/.test(item.rev || '') ? { rev: item.rev } : {}),   // 提的时候看的是工程的哪个版本：时间按它算
      offset: Math.max(0, Math.min(SCRIPT_MAX, Math.round(Number(item.offset) || 0))),
      ...(hasTime ? { time: Math.round(rawTime * 100) / 100 } : {}),
      ...(src ? { source: src } : {}),
      before: String(item.before ?? '').slice(-24),
      after: String(item.after ?? '').slice(0, 24),
      ...(media.length ? { media } : {}),
      ...(note ? { note } : {}),
      ...(marks.length ? { marks } : {}),
      ...(item.shot === shot && /^[\w-]{1,48}$/.test(item.id) ? { shot } : {}),
    });
  }
  return clean;
};
const hash = (x, n) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, n);
export const cuesRev = list => (list.length ? hash(list, 16) : '');
// 说的是不是同一件事：在哪一版哪一秒、写的、指定的素材、圈的地方；画面存没存上不算
export const sumOf = c => hash([c.variant || '', c.time ?? null, c.note || '', (c.media || []).map(m => m.name), c.marks || []], 12);
const pairs = (x, n) => (Array.isArray(x) ? x : []).filter(p => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'string')).slice(-n);
export async function readCuesFile(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { cues: [], rev: '', log: { ops: [], gone: [] } }; throw e; }
  const j = JSON.parse(raw);
  if (!j || typeof j !== 'object' || !Array.isArray(j.cues)) throw new Error('invalid cues file');
  const cues = normalizeCues(j.cues);
  return { cues, rev: cuesRev(cues), log: { ops: pairs(j.log?.ops, OPS_KEPT), gone: pairs(j.log?.gone, GONE_KEPT) } };
}
// 写批注文件（调用的人占着锁）；批注没了的，那一刻的画面跟着删
export async function writeCues(dir, cues, log) {
  const file = path.join(dir, 'project', 'cues.json'), shotDir = path.join(dir, CUE_SHOTS), tmp = `${file}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(tmp, JSON.stringify({ version: 1, cues, log: { ops: log.ops.slice(-OPS_KEPT), gone: log.gone.slice(-GONE_KEPT) } }, null, 1) + '\n');
    await renameRetry(tmp, file);
  } finally { await rm(tmp, { force: true }).catch(() => {}); }
  const keep = new Set(cues.filter(c => c.shot).map(c => path.basename(c.shot)));
  for (const n of await readdir(shotDir).catch(() => [])) if (/^[\w-]+\.jpg$/.test(n) && !keep.has(n)) await rm(path.join(shotDir, n), { force: true }).catch(() => {});
  return { cues, rev: cuesRev(cues) };
}
const gave = (log, id, sum) => log.gone.some(([i, s]) => i === id && s === sum);
// 从列表里撤掉的（交出去了、删了）记下来
export const goneWith = (log, list) => ({ ...log, gone: [...log.gone, ...list.map(c => [c.id, sumOf(c)])] });
// 老页面还交整份列表：里面原样带回来的、已经撤掉的那几条不收；这次少了的算删掉
export function takeWhole(cur, list) {
  const had = new Set(cur.cues.map(c => c.id)), cues = list.filter(c => had.has(c.id) || !gave(cur.log, c.id, sumOf(c))), left = new Set(cues.map(c => c.id));
  return { cues, log: goneWith(cur.log, cur.cues.filter(c => !left.has(c.id))) };
}
const turnOf = op => { const at = op.lastIndexOf('-'); return [op.slice(0, at), Number(op.slice(at + 1))]; };
// 一条条做：done 是处理完了的改动编号（页面可以放下了），bad 是收不了的 { op, error }，shots 是要存的画面 [批注, JPEG]。一条收不了不连累别的
export function takeOps(cur, list) {
  let cues = [...cur.cues], log = { ops: [...cur.log.ops], gone: [...cur.log.gone] };
  const done = [], bad = [], shots = new Map();
  for (const o of (Array.isArray(list) ? list : []).slice(0, 500)) {
    const op = String(o?.op || ''), id = String(o?.id || '').slice(0, 48);
    if (!/^[\w.-]{1,64}$/.test(op) || !id) { bad.push({ op, error: '锚点格式无效' }); continue; }
    const [page, n] = turnOf(op);
    if (log.ops.some(([was, whose]) => was === op || (whose === id && turnOf(was)[0] === page && turnOf(was)[1] > n))) { done.push(op); continue; }
    const at = cues.findIndex(c => c.id === id);
    if (!o.cue) { if (at >= 0) { log = goneWith(log, [cues[at]]); cues.splice(at, 1); } shots.delete(id); }
    else {
      const [cue] = normalizeCues([{ ...o.cue, id }]);
      if (!cue) { bad.push({ op, error: '这条没写要怎么改' }); continue; }
      if (at >= 0 || !gave(log, id, sumOf(cue))) {
        if (at < 0 && cues.length >= CUE_MAX) { bad.push({ op, error: `最多只能打 ${CUE_MAX} 个点` }); continue; }
        const bytes = shotOf(id, o.shot);
        if (bytes) { cue.shot = `${CUE_SHOTS}/${id}.jpg`; shots.set(id, bytes); } else shots.delete(id);
        if (at >= 0) cues[at] = cue; else cues.push(cue);
      }
    }
    log.ops.push([op, id]); done.push(op);
  }
  return { cues, log, done, bad, shots: [...shots] };
}
// 那一刻的画面（JPEG，data 地址）→ 字节；不是图、太大、编号当不了文件名的不要
export function shotOf(id, url) {
  const hit = /^[\w-]{1,48}$/.test(id) && /^data:image\/jpeg;base64,([\w+/=]+)$/.exec(String(url || '')), bytes = hit ? Buffer.from(hit[1], 'base64') : null;
  return bytes?.length && bytes.length <= SHOT_MAX && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : null;
}
