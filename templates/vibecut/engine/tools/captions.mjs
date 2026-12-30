// 字幕和声音对时间：realign 照现在的声音把字幕重新对一遍（字不动），checkCaptions 在交付前看字幕有没有跟上。
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { alignCaptions, snapAll, toFrames } from '../core/caption-align.mjs';
import { captionDrift, captionItems } from '../core/caption-voice.mjs';
import { apply } from '../core/ops.mjs';
import { audioClips, totalFrames } from '../core/render.mjs';
import { groupWords } from '../core/srt.mjs';
import { edit, readDoc } from '../store.mjs';
import { exportSound } from './export.mjs';
import { findPlugin, sweep, works } from './plugins.mjs';
import { processFile, sidecarDir } from './process.mjs';

const PLUGIN = 'captions-whisper';
// 识别出来的字词拼成字幕，开口、收声往声音的起落上靠
export function captionsFrom({ words, sounds = [] }, fps, maxLen) {
  const items = groupWords(words, fps, maxLen), ms = f => f / fps * 1000;
  return toFrames(snapAll(items.map(x => ({ text: x.text, from: ms(x.start), to: ms(x.end) })), sounds), fps);
}
// 成片的声音混成一个 wav 交给 fn，用完就删（命令被打断也收掉）
export async function withMix(project, fn) {
  await sweep(tmpdir(), 'vibecut-mix-');
  const tmp = await mkdtemp(path.join(tmpdir(), 'vibecut-mix-'));
  works.add(tmp);
  try { const wav = path.join(tmp, 'mix.wav'); await exportSound(project, wav); return await fn(wav); } finally { await rm(tmp, { recursive: true, force: true }); works.delete(tmp); }
}
// 听一遍成片的声音
const hear = (file, project, { lang = 'zh', log = () => {} } = {}) => withMix(project, async wav => (await processFile(await findPlugin(PLUGIN), { src: wav, dir: sidecarDir(file), params: { lang }, fps: project.fps, keep: false, log })).data);
// 听得见的声音现在什么样：听的工夫里它变了，听出来的时间就不能用
export const soundSign = p => JSON.stringify([p.fps, audioClips(p).map(a => [p.media[a.media].url, a.start, a.seconds, a.from, a.speed, a.volume])]);
const said = c => c.props.text ?? c.name;
const itemsIn = (p, tracks) => tracks.length ? p.tracks.filter(t => tracks.includes(t.id)).flatMap(t => t.items.filter(c => c.kind === 'text' && c.enabled)).sort((a, b) => a.start - b.start) : captionItems(p);

// 照现在的声音重新对时间。tracks 不给就是全部字幕轨；keep 是不听、就当现在的时间是对的，只重新记下各对着哪段声音。
// 回 { rev, moved（挪了几条）, most（最多挪几秒）, lost（声音里找不着、或那里放不下的 [{ id, text }]，时间没动） }
// 听的时候工程改过（声音动了、字幕增减或挪过、改了字）的不写，重听一遍；老在改就报错
const AGAIN = 3;
export async function realign(file, { tracks = [], keep = false, lang, log } = {}) {
  for (let n = 1; ; n++) {
    const { project: p } = await readDoc(file), sign = q => JSON.stringify([soundSign(q), itemsIn(q, tracks).map(c => [c.id, c.start, c.duration, said(c)])]), before = sign(p);
    const { items, lost } = await place(file, p, { tracks, keep, lang, log }), was = new Map(itemsIn(p, tracks).map(c => [c.id, c.start])), off = items.map(x => Math.abs(x.start - was.get(x.id)) / p.fps);
    try {
      const done = await edit(file, now => { if (sign(now) !== before) throw Object.assign(new Error('对字幕的时候工程一直在改，等改完再对一次'), { moved: true }); return apply(now, { type: 'retime', items }); }, { what: '字幕对时间' });
      return { rev: done.rev, moved: off.filter(s => s > 0.5 / p.fps).length, most: Math.round(Math.max(0, ...off) * 100) / 100, lost };
    } catch (e) { if (!e.moved || n >= AGAIN) throw e; }
  }
}
// 每条该放在哪：{ items: [{ id, start, end }]（帧）, lost }
const LEAST_S = 0.15;   // 挤得比这还短的看不清：算没放下，留在原处
async function place(file, p, { tracks, keep, lang, log }) {
  for (const id of tracks) if (p.tracks.find(t => t.id === id)?.type !== 'text') throw new Error(`没有这条文字轨：${id}`);
  const list = itemsIn(p, tracks);
  if (!list.length) throw new Error('没有字幕');
  if (!audioClips(p).length) throw new Error('时间轴上没有声音，没法对');
  if (keep) return { items: list.map(c => ({ id: c.id, start: c.start, end: c.start + c.duration })), lost: [] };
  const got = await hear(file, p, { lang, log }), at = alignCaptions(list.map(c => ({ id: c.id, text: said(c) })), got.words, got.sounds), items = [], stay = new Set(at.filter(x => x.from == null).map(x => x.id)), least = Math.max(2, Math.round(LEAST_S * p.fps));
  // 每条轨道各排各的：找不着的留在原处，别的让开它；让开以后放不下的也留在原处，剩下的重排，直到都放得下
  for (const t of p.tracks) {
    for (;;) {
      const mine = at.filter(x => !stay.has(x.id) && t.items.some(c => c.id === x.id)).sort((a, b) => a.from - b.from), fixed = t.items.filter(c => !mine.some(x => x.id === c.id)), put = new Map();
      for (const x of toFrames(mine, p.fps, totalFrames(p))) {
        for (const c of fixed.filter(c => c.start < x.end && c.start + c.duration > x.start).sort((a, b) => a.start - b.start)) { if (c.start > x.start) x.end = Math.min(x.end, c.start); else x.start = Math.max(x.start, c.start + c.duration); }
        put.set(x.id, x);
      }
      const bad = mine.filter(x => { const y = put.get(x.id), was = t.items.find(c => c.id === x.id).duration; return !y || y.end - y.start < Math.min(least, was); });
      if (!bad.length) { for (const x of put.values()) items.push({ id: x.id, start: x.start, end: x.end }); break; }
      stay.add(bad[0].id);   // 一条一条地退：前一条退回去，后面的也许就放得下了
    }
  }
  if (!items.length) throw new Error('字幕的字跟声音一条都对不上：先看是不是换了稿子');
  return { items, lost: list.filter(c => stay.has(c.id)).map(c => ({ id: c.id, text: said(c) })) };
}

// —— 交付前 ——
export const CAPTIONS_OFF = '字幕没跟上声音';
const list3 = drift => drift.slice(0, 3).map(d => `${d.id}「${d.text}」${d.late == null ? '这句声音已经剪掉了' : `${d.late > 0 ? '晚' : '早'} ${Math.abs(d.late).toFixed(1)} 秒`}`).join('；') + (drift.length > 3 ? `；还有 ${drift.length - 3} 条` : '');
// 记过对着哪段声音的直接查；没记过的（以前做的工程）听一遍声音来比，听过的结果存在 .cache，一样的不重听。回 { ok, detail }；没有字幕、没有声音回 null
const EAR_S = 0.5, SURE = 0.8;
export async function checkCaptions(file, p, { log = () => {} } = {}) {
  if (!captionItems(p).length || !audioClips(p).length) return null;
  const { drift, unknown } = captionDrift(p);
  let note = '';
  if (unknown.length) {
    const cache = path.join(path.dirname(path.resolve(file)), '.cache', 'captions-ear.json'), key = createHash('sha256').update(JSON.stringify([1, p.fps, audioClips(p).map(a => [p.media[a.media].url, a.start, a.seconds, a.from, a.speed, a.volume]), unknown.map(c => [c.id, c.start, said(c)])])).digest('hex');
    let late = await readFile(cache, 'utf8').then(JSON.parse).then(x => (x.key === key ? x.late : null), () => null);
    if (!late) try {
      log('字幕没记过对着哪段声音，听一遍核对');
      const got = await hear(file, p, { log }), at = alignCaptions(unknown.map(c => ({ id: c.id, text: said(c) })), got.words, got.sounds);
      late = at.flatMap((x, i) => { const s = x.from == null || x.sure < SURE ? 0 : unknown[i].start / p.fps - x.from / 1000; return Math.abs(s) > EAR_S ? [{ id: x.id, text: said(unknown[i]), late: s }] : []; });
      await mkdir(path.dirname(cache), { recursive: true }); await writeFile(cache, JSON.stringify({ key, late }));
    } catch (e) { late = []; note = `，有 ${unknown.length} 条没核对成（${e.message.split('\n')[0].slice(0, 80)}）`; }
    drift.push(...late);
  }
  return { ok: !drift.length, detail: drift.length ? `${drift.length} 条对不上：${list3(drift)}。跑 realign <工程> 照现在的声音重新对时间（字不变）` : `${captionItems(p).length} 条都跟着声音${note}` };
}
