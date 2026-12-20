// 剪辑的随机操作：拿一个种子连做很多步随机操作，每一步都查不变量（invariants.mjs），出了问题回是第几步、什么操作、哪里不对，能照种子重放。
// 每一种操作在 MOVES 里登记一个“随机出一步”的函数；出不了（比如没有片段可删）回 null，换一种。做不成的（抛 EditError）跳过，抛别的错算失败。
import { apply } from './ops.mjs';
import { check, roundTrip } from './invariants.mjs';
import { allItems, mainTrack, findItem, EditError } from './model.mjs';

// 可重放的伪随机数（mulberry32）
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: list => list[Math.floor(next() * list.length)] };
}

const KINDS = { video: 'video', audio: 'audio', text: 'text', sticker: 'sticker', effect: 'effect' };
const TYPES = ['text', 'sticker', 'effect', 'video', 'audio'];
// 随机挑一段（可以只挑某条轨道上的）
const anyItem = (p, r, pred = () => true) => { const list = allItems(p).filter(pred); return list.length ? r.pick(list) : null; };
// 工程别越做越大：片段到 40 段就不再加、不再切（真实的工程差不多这么大，随机测的是规则不是体量）
const full = p => allItems(p).length >= 40;
const span = p => Math.max(60, ...allItems(p).map(c => c.start + c.duration));
const ids = (p, r, max = 3) => {
  const items = allItems(p);
  if (!items.length) return null;
  const n = r.int(1, Math.min(max, items.length)), out = new Set();
  while (out.size < n) out.add(r.pick(items).id);
  return [...out];
};
export const MOVES = {
  add(p, r) {
    if (full(p)) return null;
    const media = Object.keys(p.media)[0], fresh = r.next() < .15;
    const track = fresh ? null : r.next() < .5 ? mainTrack(p) : r.pick(p.tracks);
    const type = fresh ? r.pick(TYPES) : track.type, kind = KINDS[type];
    const duration = r.int(1, 90), av = ['video', 'audio'].includes(kind) && media;
    const extra = av && r.next() < .4 ? { in: r.int(0, 300), speed: r.pick([0.5, 1, 2]) } : {};
    const markers = r.next() < .2 ? [{ at: r.int(0, duration) }] : undefined;
    return { type: 'add', ...(fresh ? { newTrack: { type } } : { track: track.id }), at: r.int(0, span(p)), item: { kind, duration, ...(av ? { media } : {}), ...extra, ...(markers ? { markers } : {}) } };
  },
  delete(p, r) { const list = ids(p, r); return list && { type: 'delete', ids: list }; },
  move(p, r) {
    const list = ids(p, r, 2);
    if (!list) return null;
    const c = findItem(p, list[0]), same = p.tracks.filter(t => t.type === c.track.type);
    return { type: 'move', ids: list, track: r.pick(same).id, at: r.int(0, span(p)), ...(r.next() < .5 ? { side: r.pick(['up', 'down']) } : {}) };
  },
  replace(p, r) {
    const c = anyItem(p, r, x => ['video', 'audio'].includes(x.kind)), media = Object.keys(p.media);
    return c && media.length && { type: 'replace', id: c.id, media: r.pick(media), in: r.int(0, 300) };
  },
  slip(p, r) {
    const c = anyItem(p, r, x => ['video', 'audio'].includes(x.kind));
    return c && { type: 'slip', id: c.id, in: r.int(0, 300) };
  },
  text(p, r) { const c = anyItem(p, r, x => x.kind === 'text'); return c && { type: 'text', id: c.id, value: r.pick(['', '字', '两个字', '大家好\n我是']) }; },
  props(p, r) { const c = anyItem(p, r, () => true); return c && { type: 'props', ids: [c.id], props: r.int(0, 1) ? { opacity: .5, volume: null } : { volume: 2, fadeIn: 5, fadeOut: 3, transform: { x: 10, y: 0, scale: .5, rotation: 0 } } }; },
  splitText(p, r) { const c = anyItem(p, r, x => x.kind === 'text'); return c && { type: 'splitText', id: c.id, at: r.int(0, 4) }; },
  captions(p, r) { const a = r.int(0, 200); return { type: 'captions', items: [{ start: a, end: a + r.int(1, 60), text: '一' }, { start: a + r.int(0, 80), end: a + r.int(30, 160), text: '二' }] }; },
  moveOut(p, r) {
    const c = anyItem(p, r);
    if (!c) return null;
    const type = findItem(p, c.id).track.type;
    return { type: 'move', ids: [c.id], newTrack: { type }, at: r.int(0, span(p)) };
  },
  paste(p, r) {
    if (full(p)) return null;
    const list = ids(p, r, 3);
    return list && { type: 'paste', at: r.int(0, span(p)), items: list.map(id => { const f = findItem(p, id); return { item: f.item, track: f.track.id }; }) };
  },
  split(p, r) { if (full(p)) return null; const c = anyItem(p, r); return c && { type: 'split', ids: r.next() < .5 ? ids(p, r, 3) : [c.id], at: r.int(c.start, c.start + c.duration) }; },
  splitAll(p, r) { if (full(p)) return null; return { type: 'splitAll', at: r.int(0, span(p)) }; },
  cut(p, r) { const c = anyItem(p, r); return c && { type: 'cut', side: r.pick(['left', 'right']), ...(r.next() < .5 ? { ids: [c.id] } : {}), at: r.int(c.start, c.start + c.duration) }; },
  roll(p, r) { const c = anyItem(p, r); return c && { type: 'roll', id: c.id, delta: r.int(-60, 60) }; },
  trim(p, r) { const c = anyItem(p, r); return c && { type: 'trim', id: c.id, edge: r.pick(['start', 'end']), delta: r.int(-60, 60) }; },
  freeze(p, r) { if (full(p)) return null; const c = anyItem(p, r, x => x.kind === 'video' && !x.freeze); return c && { type: 'freeze', id: c.id, at: r.int(c.start, c.start + c.duration - 1) }; },
  speed(p, r) { const c = anyItem(p, r, x => ['video', 'audio'].includes(x.kind) && !x.freeze); return c && { type: 'speed', id: c.id, value: r.pick([0.25, 0.5, 1, 1.5, 2, 3]) }; },
  toggleEnabled(p, r) { const list = ids(p, r); return list && { type: 'toggleEnabled', ids: list }; },
  trackFlag(p, r) { return { type: 'trackFlag', id: r.pick(p.tracks).id, key: r.pick(['locked', 'hidden', 'muted', 'locked']) }; },
  pluginData(p, r) { return { type: 'pluginData', id: `x${r.int(0, 2)}`, data: r.int(0, 2) ? { n: r.int(0, 9) } : null }; },
  beats(p, r) { const c = anyItem(p, r, x => x.kind === 'audio' || x.kind === 'video'); return c && { type: 'beats', id: c.id, frames: Array.from({ length: r.int(0, 4) }, () => r.int(0, c.in + c.duration * 2)) }; },
  marker(p, r) { if (p.markers.length > 20) return null; const c = r.next() < .5 ? anyItem(p, r) : null; return { type: 'marker', at: c ? r.int(c.start, c.start + c.duration) : r.int(0, span(p)), ...(c ? { id: c.id } : {}) }; },
  group(p, r) { const list = ids(p, r, 3); return list && list.length > 1 && { type: 'group', ids: list }; },
  ungroup(p, r) { const c = anyItem(p, r); return c && { type: 'ungroup', id: c.id }; },
  detachAudio(p, r) { if (full(p)) return null; const c = anyItem(p, r, x => x.kind === 'video' && !x.props.audioOff); return c && { type: 'detachAudio', id: c.id }; },
  restoreAudio(p, r) { const c = anyItem(p, r, x => x.props.audioOff || x.props.from); return c && { type: 'restoreAudio', id: c.id }; },
  // 界面上可能来的乱输入：小数帧、没选片段、不存在的编号。只许回“做不成”，不许是程序的错
  junk(p, r) {
    const c = anyItem(p, r), id = c?.id ?? 'nope';
    return r.pick([
      { type: 'split', ids: [id], at: 10.5 }, { type: 'split', at: 10 }, { type: 'splitAll' }, { type: 'cut', side: 'left', ids: 'x', at: 3 },
      { type: 'move', track: p.tracks[0].id, at: 5 }, { type: 'move', ids: [], track: p.tracks[0].id, at: 5 }, { type: 'toggleEnabled' }, { type: 'delete', ids: ['nope'] },
      { type: 'freeze', id, at: 1.5 }, { type: 'trim', id, edge: 'middle', delta: 1 }, { type: 'roll', id, delta: .5 }, { type: 'marker', at: -1 }, { type: 'beats', id, frames: [1.5] }, { type: 'beats', id, frames: [-1] }, { type: 'pluginData', id: '' }, { type: 'group' }, { type: 'restoreAudio', id },
      { type: 'addMedia', id: 'x99', media: {} }, { type: 'addMedia', media: { duration: 12.5 } }, { type: 'add', at: 0, item: { duration: 5, speed: 0 } }, { type: 'nope' },
    ]);
  },
  linkTypes(p, r) { return { type: 'linkTypes', value: ['text', 'sticker', 'effect', 'audio', 'video'].filter(() => r.next() < .5) }; },
  setting(p, r) { return { type: 'setting', key: r.pick(['magnet', 'snap', 'link', 'preview']), value: r.next() < .6 }; },
};

// 做过的工程冻住：哪个操作敢改原来的工程（撤销会回不去），当场抛 TypeError，算失败
function freeze(v) { if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); } return v; }

// 锁定的轨道上的片段一律不许动（联动的记号可以去掉，位置、长度、内容不行）；这一步本身是解锁那条轨道的除外
function lockedMoved(before, after, op) {
  const out = [], plain = c => JSON.stringify({ ...c, link: undefined });
  for (const t of before.tracks) {
    if (!t.locked || (op.type === 'trackFlag' && op.id === t.id)) continue;
    const now = after.tracks.find(x => x.id === t.id);
    if (!now) { out.push(`锁定的轨道 ${t.id} 没了`); continue; }
    if (t.items.map(plain).join() !== now.items.map(plain).join()) out.push(`锁定的轨道 ${t.id} 上的片段被动了`);
  }
  return out;
}

// 连做 steps 步；回 { ok, steps, failure? }。every 步查一次存 OTIO 读回来一不一样（这一项慢一点）
export function fuzz(start, { seed = 1, steps = 1000, every = 50, moves = MOVES } = {}) {
  const r = rng(seed), names = Object.keys(moves);
  let p = freeze(structuredClone(start));
  for (let i = 0; i < steps; i++) {
    let op = null;
    for (let tries = 0; tries < 10 && !op; tries++) op = moves[r.pick(names)](p, r);
    if (!op) continue;
    let next;
    // 做不成的（放不进、锁定了）换下一步；别的错是程序的毛病，算失败
    try { next = apply(p, op).project; } catch (error) {
      if (error instanceof EditError) continue;
      return { ok: false, steps: i + 1, failure: { seed, step: i + 1, op, problems: [error.stack] } };
    }
    const problems = [...check(next), ...lockedMoved(p, next, op)];
    if (i % every === 0) problems.push(...roundTrip(next));
    if (problems.length) return { ok: false, steps: i + 1, failure: { seed, step: i + 1, op, problems } };
    p = freeze(next);
  }
  return { ok: true, steps, project: p };
}
