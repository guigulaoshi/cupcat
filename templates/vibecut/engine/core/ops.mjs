// 剪辑的时间轴操作：apply(工程, 操作) 回一个新工程，原来的不动。界面拖拽、快捷键、命令行、插件都走这一个口。
// 操作是普通对象 { type, ... }，能存、能比、能重放。每一种在 OPS 里登记一项；做不成的抛 EditError。
//
// 每一步做完都过一遍 tidy：磁吸开着就把主轨挨紧，联动开着就让副轨片段跟着它的主轨片段，
// 撞上同轨别的片段的挪到旁边新建的轨道，去掉悬空的联动和组合，这一步弄空的副轨去掉。
// 锁定的轨道上的东西一律不动：不删、不挪、不切、不跟着走。
import { rootOf, offsetOf, clone, end, findItem, mainTrack, sortItems, makeItem, newId, allItems, FITS, fits, RANK, rankOf, EditError } from './model.mjs';

// 定格插进去的静帧多长（秒）
export const FREEZE_SECONDS = 3;
// 哪几类副轨片段自动联动到起点所在的那段主轨，看工程设置 linkTypes（剪映的「联动设置」）
// 这段副轨片段跟不跟主轨：联动设置里勾了它这一类的跟；主轨那一处是音频的话，上面的画面（视频、图片）也跟——音频当主轨时画面都是叠在它上面的
const linkable = (p, c) => p.settings.linkTypes.includes(FITS[c.kind]) || (FITS[c.kind] === 'video' && mainAt(p, c.start)?.kind === 'audio');
const SWITCH_KEYS = ['magnet', 'snap', 'link', 'preview'];
const TRACK_FLAGS = ['locked', 'hidden', 'muted'];

const fail = message => { throw new EditError(message); };
// 声音的属性：音量是倍数（0 到 10，1 是原样），淡入淡出是帧数
// sound 是视频换上的另一份声音（降噪、分离出来的，素材编号），beats 是节拍（素材第几帧）
const SOUND = { volume: v => Number.isFinite(v) && v >= 0 && v <= 10, fadeIn: v => Number.isInteger(v) && v >= 0, fadeOut: v => Number.isInteger(v) && v >= 0, beats: v => Array.isArray(v) && v.every(k => Number.isInteger(k) && k >= 0), sound: v => typeof v === 'string' };
const SOUND_SAYS = { volume: '音量在 0 到 10 倍之间', fadeIn: '淡入是不小于 0 的帧数', fadeOut: '淡出是不小于 0 的帧数', beats: '节拍是素材第几帧的数组', sound: '声音要给素材编号' };
const needAt = at => { if (!Number.isInteger(at) || at < 0) fail('位置不对'); };
const needIds = ids => { if (!Array.isArray(ids)) fail('没选片段'); return ids; };
const get = (p, id) => findItem(p, id) || fail(`没有这一段：${id}`);
const trackById = (p, id) => p.tracks.find(t => t.id === id) || fail(`没有这条轨道：${id}`);
const isMain = t => t.role === 'main';
const magnetic = (p, t) => isMain(t) && p.settings.magnet;
const overlaps = (track, s, e, skip) => track.items.some(x => !skip?.has(x.id) && s < end(x) && x.start < e);
const mainAt = (p, at) => mainTrack(p).items.find(c => c.start <= at && at < end(c));
// 跟着素材时间走的片段：视频、音频（定格的不算）。只有它们的入点有意义、长度受素材限制；字幕、文字、图片想拉多长拉多长
const timed = c => !c.freeze && (c.kind === 'video' || c.kind === 'audio');
const mediaLength = (p, c) => {
  const m = c.media && p.media[c.media];
  return timed(c) && m?.duration > 0 ? m.duration : Infinity;
};

// 主轨从 0 起段段挨紧，按现在的先后
function pack(track) { let at = 0; for (const c of track.items) { c.start = at; at = end(c); } }
function closeMain(p) {
  const main = mainTrack(p);
  if (!p.settings.magnet || main.locked) return;
  sortItems(main); pack(main);
}

// 新轨道：拖到所有轨道外面新建的，放在同类那一组离主轨最远的地方（主轨上面的放最上，音频放最下）；near 是紧挨主轨（分离音频用）
// 新建的 type 轨道排在第几条（界面拖的时候在那里画一条横线）
export function newTrackAt(p, type, near = false) {
  const r = RANK[type];
  return (type === 'audio') !== near ? p.tracks.filter(t => rankOf(t) <= r).length : p.tracks.filter(t => rankOf(t) < r).length;
}
function newTrack(p, type, near = false) {
  const at = newTrackAt(p, type, near);
  const t = { id: newId(p, 't'), type, name: '', locked: false, hidden: false, muted: false, items: [], extra: {} };
  p.tracks.splice(at, 0, t);
  return t;
}
// 紧挨着 track 新建一条 type 轨道（不给就跟它同类型）：side 是 'up' 放它上面、'down' 放它下面，不给就放离主轨远的那一边（主轨上面的往上，音频往下）。
// 挨着主轨新建的视频轨只能在主轨上面，音频轨只能在主轨下面
function beside(p, track, side, type = track.type) {
  const i = p.tracks.indexOf(track);
  const t = { id: newId(p, 't'), type, name: '', locked: false, hidden: false, muted: false, items: [], extra: {} };
  const up = isMain(track) ? type !== 'audio' : side ? side === 'up' : rankOf(track) < RANK.main;
  p.tracks.splice(up ? i : i + 1, 0, t);
  return t;
}
// 一组片段放上副轨：放得下就放，放不下整组放到旁边新建的一条（side 见 beside：剪映按松手时鼠标在那条轨道的上半还是下半）
function placeBlock(p, track, items, side) {
  if (items.some(c => overlaps(track, c.start, end(c)))) track = beside(p, track, side, FITS[items[0].kind]);
  track.items.push(...items); sortItems(track);
  return track;
}
// 挪起点；有联动的，偏移跟着变，挪到哪就留在哪
function setStart(c, s) { if (c.link) c.link.offset += s - c.start; c.start = s; }
// 从 from 往后的片段，撞上 cursor 的往后让，让到不撞为止（中间有空隙就吸收掉）
function push(track, from, cursor, skip) {
  for (const x of [...track.items].sort((a, b) => a.start - b.start)) {
    if (skip?.has(x.id) || x.start < from) continue;
    if (x.start >= cursor) break;
    setStart(x, cursor); cursor = end(x);
  }
}
// 一组片段放进主轨：磁吸开着时按松手的位置落在哪段的前半还是后半，插到它前后，后面的挨着往后；
// 磁吸关着时落在哪段上就插到它前后，后面的往后让；落在空处就放那儿（挪动撞上别的片段不走这里，见 move）
function insertMain(p, items, pos) {
  const main = mainTrack(p);
  items.sort((a, b) => a.start - b.start);
  for (const c of items) delete c.link;
  sortItems(main);
  if (p.settings.magnet) {
    const k = main.items.filter(x => x.start + x.duration / 2 <= pos).length;
    main.items.splice(k, 0, ...items);
    pack(main);
    return;
  }
  const hit = main.items.find(x => x.start < pos && pos < end(x));
  if (hit) pos = hit.start + hit.duration / 2 <= pos ? end(hit) : hit.start;
  // 原来的相对位置照留，几段撞在一起（从不同轨道拖来的）就往后挨着排
  const base = items[0].start;
  let prev = pos;
  for (const c of items) { c.start = Math.max(pos + c.start - base, prev); prev = end(c); }
  push(main, pos, Math.max(...items.map(end)));
  main.items.push(...items); sortItems(main);
}
// 重新跟起点所在的那段主轨（不在任何一段上就不联动了）
function relink(p, c) {
  const to = mainAt(p, c.start);
  if (to) c.link = { to: to.id, offset: c.start - to.start }; else delete c.link;
}
const followersOf = (p, id) => p.tracks.filter(t => !t.locked).flatMap(t => t.items.filter(c => c.link?.to === id));
const withGroups = (p, ids) => {
  const out = new Set(ids);
  for (const g of p.groups) if (g.items.some(id => out.has(id))) g.items.forEach(id => out.add(id));
  return out;
};
function removeItems(p, gone) { for (const t of p.tracks) t.items = t.items.filter(c => !gone.has(c.id)); }

// 主轨片段 c 上 [a, b) 那一截（相对 c 的开头）去掉了：联动着 c 的副轨片段，整段落在里面的删掉，
// 跟那一截有重叠的只剪掉重叠的部分（重叠在头上就从头剪），在那一截后面的往前挪。回要删的
function cutFollowers(p, c, a, b) {
  const gone = new Set();
  for (const x of followersOf(p, c.id)) {
    const s = x.link.offset, e = s + x.duration;
    const ov = Math.max(0, Math.min(e, b) - Math.max(s, a));
    if (!ov) { if (s >= b) x.link.offset -= b - a; continue; }
    if (ov === x.duration) { gone.add(x.id); continue; }
    if (s >= a) {
      const k = b - s;
      if (!x.freeze) x.in += Math.round(k * x.speed);
      x.markers = x.markers.filter(m => m.at >= k).map(m => ({ ...m, at: m.at - k }));
      x.link.offset = a;
    } else x.markers = x.markers.filter(m => m.at < a - s || m.at >= b - s).map(m => m.at >= b - s ? { ...m, at: m.at - ov } : m);
    x.duration -= ov;
  }
  return gone;
}

// 在 at 处把 c 切成两段：左边留原编号，右边新编号；标记分到两半，跟着右半的联动片段改跟右半；回右半（切不了回 null）
function splitItem(p, track, c, at) {
  const k = at - c.start;
  if (k <= 0 || k >= c.duration) return null;
  const r = clone(c);
  Object.assign(r, { id: newId(p, 'c'), start: at, duration: c.duration - k, markers: c.markers.filter(m => m.at >= k).map(m => ({ ...m, at: m.at - k })) });
  if (!c.freeze) r.in = c.in + Math.round(k * c.speed);
  if (c.link) r.link = { ...c.link, offset: c.link.offset + k };
  c.markers = c.markers.filter(m => m.at < k);
  c.duration = k;
  // 淡入留在左半，淡出留在右半
  delete c.props.fadeOut; delete r.props.fadeIn;
  for (const x of allItems(p)) if (x.link?.to === c.id && x.link.offset >= k) x.link = { to: r.id, offset: x.link.offset - k };
  for (const g of p.groups) if (g.items.includes(c.id)) g.items.push(r.id);
  track.items.push(r); sortItems(track);
  return r;
}

// 联动的片段放回它跟着的主轨片段的相对位置（放到 0 前面的，停在 0、偏移跟着改）
function followLinks(p) {
  for (const t of p.tracks) {
    if (t.locked || isMain(t)) continue;
    for (const c of t.items) {
      const to = c.link && findItem(p, c.link.to);
      if (!to) continue;
      let at = to.item.start + c.link.offset;
      if (at < 0) { c.link.offset -= at; at = 0; }
      c.start = at;
    }
  }
}
// 副轨上撞在一起的，挪到旁边新建的轨道（先挪有联动的那段，它是被带过来的）
function settle(p) {
  for (const t of [...p.tracks]) {
    if (t.locked || isMain(t)) continue;
    sortItems(t);
    const keep = [], bump = [];
    for (const x of t.items) {
      for (;;) {
        const prev = keep.at(-1);
        if (!prev || x.start >= end(prev)) { keep.push(x); break; }
        if (!x.link && prev.link) { keep.pop(); bump.push(prev); continue; }
        bump.push(x); break;
      }
    }
    if (!bump.length) continue;
    t.items = keep;
    const made = [];
    for (const b of bump.sort((a, c) => a.start - c.start)) {
      let dest = made.find(d => !overlaps(d, b.start, end(b)));
      if (!dest) { dest = beside(p, made.at(-1) || t); made.push(dest); }
      dest.items.push(b); sortItems(dest);
    }
  }
}
// 联动设置里没勾视频时，视频轨上的画面只跟主轨上的音频，跟哪段看它起点落在哪段上：
// 落在主轨音频上的跟着那段（之前没跟着谁的从现在起跟），落在主轨视频上或空处的不跟
const overAudio = (p, c) => p.settings.link && !p.settings.linkTypes.includes('video') && FITS[c.kind] === 'video';
function watchAudio(p) {
  for (const t of p.tracks) if (!t.locked && !isMain(t)) for (const c of t.items) {
    if (!overAudio(p, c)) continue;
    const under = mainAt(p, c.start);
    if (under?.kind === 'audio') { if (c.link?.to !== under.id) relink(p, c); } else delete c.link;
  }
}
// 每一步做完的收拾，见文件开头
function tidy(p, filled) {
  const where = new Map(p.tracks.flatMap(t => t.items.map(c => [c.id, t])));
  for (const t of p.tracks) for (const c of t.items) if (c.link && (isMain(t) || !isMain(where.get(c.link.to) || {}) || (overAudio(p, c) && findItem(p, c.link.to)?.item.kind !== 'audio'))) delete c.link;
  closeMain(p);
  if (p.settings.link) { followLinks(p); watchAudio(p); }
  settle(p);
  const alive = new Set(allItems(p).map(c => c.id));
  p.groups = p.groups.map(g => ({ ...g, items: g.items.filter(id => alive.has(id)) })).filter(g => g.items.length >= 2);
  for (const t of p.tracks) if (t.extra.transitions) t.extra.transitions = t.extra.transitions.filter(x => x.after == null || alive.has(x.after));
  p.tracks = p.tracks.filter(t => isMain(t) || t.items.length || !filled.has(t.id));
  for (const t of p.tracks) sortItems(t);
}

// 视频编码只收偶数的宽高
const even = n => Math.max(2, 2 * Math.round(n / 2));
// 没人定过画幅的工程，第一段画面（视频、图片）放进空时间轴时画幅改成素材的大小，之后不再跟
function fitCanvas(p, c) {
  if (!p.settings.autoSize || !['video', 'image'].includes(c.kind)) return;
  const m = p.media[c.media];
  if (!m?.width || !m?.height) return;
  if (!p.tracks.some(t => t.items.some(x => ['video', 'image'].includes(x.kind)))) { p.width = even(m.width); p.height = even(m.height); }
  delete p.settings.autoSize;
}

export const OPS = {
  // 加一段：track 是轨道编号（不给就是主轨），newTrack: { type } 是新建一条放进去；at 是松手的位置（帧）
  add(p, { item, track: trackId, newTrack: fresh, at }) {
    needAt(at);
    const { id, link, start, ...rest } = item || {};
    const kind = rest.kind || 'video';
    if (rest.media != null && !p.media[rest.media]) fail(`素材 ${rest.media} 不在素材表里`);
    if (fresh && !Object.hasOwn(RANK, fresh.type)) fail('没有这种轨道');
    // 音频进主轨要明说（给主轨的编号），不给轨道的只有视频、图片默认进主轨
    if (!fresh && !trackId && kind === 'audio') fail('音频要说放进哪条轨道');
    const target = fresh ? null : trackId ? trackById(p, trackId) : mainTrack(p);
    if (fresh ? FITS[kind] !== fresh.type : !fits(kind, target)) fail('这种片段放不进这条轨道');
    if (target?.locked) fail('轨道锁定了');
    if (rest.in != null && !(Number.isInteger(rest.in) && rest.in >= 0)) fail('入点不对');
    if (rest.speed != null && !(Number.isFinite(rest.speed) && rest.speed >= 0.1 && rest.speed <= 100)) fail('变速在 0.1 到 100 倍之间');
    if (rest.markers != null && !Array.isArray(rest.markers)) fail('标记不对');
    // 标记的编号一律重新给，免得跟工程里的撞上
    const marks = (rest.markers || []).map(m => ({ name: '', color: 'RED', ...m }));
    // 没给名字就用素材的名字
    if (rest.name == null && rest.media != null) rest.name = p.media[rest.media].name || '';
    const c = makeItem(p, { ...rest, kind, start: at, markers: [] });
    if (rest.in != null && c.in + c.duration * c.speed > mediaLength(p, c)) fail('素材不够长');
    for (const m of marks) { if (!Number.isInteger(m.at) || m.at < 0 || m.at > c.duration) fail('标记不在片段里'); c.markers.push({ ...m, id: newId(p, 'k') }); }
    fitCanvas(p, c);
    if (target && isMain(target)) { insertMain(p, [c], at); return c.id; }
    placeBlock(p, target || newTrack(p, fresh.type), [c]);
    if (p.settings.link && linkable(p, c)) relink(p, c);
    return c.id;
  },

  // 删掉选中的（组合的整组一起删）；联动开着时跟着它们的副轨片段一起删
  delete(p, { ids }) {
    needIds(ids);
    const gone = new Set([...withGroups(p, ids)].filter(id => { const f = findItem(p, id); return f && !f.track.locked; }));
    if (p.settings.link) for (const id of [...gone]) for (const x of followersOf(p, id)) gone.add(x.id);
    removeItems(p, gone);
  },

  // 挪：ids 里第一段是拖着的那段，它到 track 的 at（newTrack: { type } 是拖到轨道外、新建一条）；
  // 别的选中的（和组合的）挪一样多的时间，原来跟它同轨的一起去目标轨道，别的留在各自的轨道。
  // 撞上目标轨道上别的片段：副轨挪到紧挨着新建的一条，side 是松手时鼠标在那条轨道的上半（'up'）还是下半（'down'）；
  // 磁吸关着的主轨也一样，挪到主轨上面新建的视频轨，时间不变
  move(p, { ids, track: trackId, newTrack: fresh, at, side }) {
    if (side != null && side !== 'up' && side !== 'down') fail('新轨道开在上面还是下面');
    if (!Number.isInteger(at)) fail('位置不对');
    if (!needIds(ids).length) fail('没选片段');
    if (fresh && !Object.hasOwn(RANK, fresh.type)) fail('没有这种轨道');
    const first = get(p, ids[0]);
    if (fresh && FITS[first.item.kind] !== fresh.type) fail('这种片段放不进这条轨道');
    const target = fresh ? newTrack(p, fresh.type) : trackById(p, trackId);
    if (target.locked) fail('轨道锁定了');
    const anchor = get(p, ids[0]);
    if (anchor.track.locked) fail('锁定的轨道上的片段挪不动');
    // 组合里在锁定轨道上的那几段留在原地（跟删除一样：锁定的不动）
    const sel = [...withGroups(p, ids)].map(id => get(p, id)).filter(s => !s.track.locked);
    const delta = Math.max(at - anchor.item.start, -Math.min(...sel.map(s => s.item.start)));
    const moving = new Set(sel.map(s => s.item.id));
    const dest = new Map();
    for (const s of sel) {
      const d = s.track === anchor.track ? target : s.track;
      if (!fits(s.item.kind, d)) fail('这种片段放不进这条轨道');
      if (!dest.has(d)) dest.set(d, []);
      dest.get(d).push(s.item);
      s.item.start += delta;
    }
    removeItems(p, moving);
    closeMain(p);
    const order = [...dest].sort((a, b) => isMain(b[0]) - isMain(a[0]));
    let followed = false;
    for (const [d, items] of order) {
      if (isMain(d)) {
        // 磁吸关着撞上了：画面去主轨上面新建的视频轨，音频去主轨下面新建的音频轨
        if (!p.settings.magnet && items.some(c => overlaps(d, c.start, end(c)))) {
          for (const type of ['video', 'audio']) { const some = items.filter(c => FITS[c.kind] === type).sort((a, b) => a.start - b.start); if (some.length) placeBlock(p, d, some); }
          continue;
        }
        insertMain(p, items, Math.min(...items.map(c => c.start)));
        continue;
      }
      // 主轨落定以后，没被选中的联动片段先跟到位，再判断挪过来的撞没撞
      if (p.settings.link && !followed) { followLinks(p); followed = true; }
      // 跟着一起挪的主轨片段已经落定了：联动开着的，先放到它跟着的那段的新位置再判断撞没撞
      if (p.settings.link) for (const c of items) if (c.link && moving.has(c.link.to)) { const to = findItem(p, c.link.to); if (to && isMain(to.track)) c.start = Math.max(0, to.item.start + c.link.offset); }
      placeBlock(p, d, items.sort((a, b) => a.start - b.start), d === target ? side : undefined);
    }
    if (!p.settings.link) return;
    for (const s of sel) {
      const c = s.item;
      if (findItem(p, c.id).track.role === 'main') continue;
      if (c.link && moving.has(c.link.to)) continue;
      if (linkable(p, c)) relink(p, c);
      else if (c.link) { const to = findItem(p, c.link.to); if (to) c.link.offset = c.start - to.item.start; }
    }
  },

  // 粘贴：items 是复制下来的 [{ item, track }]（item 带着原来的 start，用来排相对位置），整体贴到 at。
  // 原来的轨道还在、放得进、没锁就贴回那条，不然新建一条；主轨照拖入的规则插。回新片段的编号
  paste(p, { items, at }) {
    needAt(at);
    if (!Array.isArray(items) || !items.length) fail('没有复制的片段');
    const base = Math.min(...items.map(x => x.item?.start ?? 0)), made = [], byTrack = new Map();
    for (const { item, track } of items) {
      const { id, link, start, markers, ...rest } = item || {};
      const kind = rest.kind || 'video';
      if (!FITS[kind]) fail('片段种类不认识');
      if (rest.media != null && !p.media[rest.media]) fail(`素材 ${rest.media} 不在素材表里`);
      const c = makeItem(p, { ...clone(rest), kind, start: at + (Number.isInteger(start) ? start - base : 0) });
      c.markers = (markers || []).filter(m => Number.isInteger(m.at) && m.at <= c.duration).map(m => ({ ...m, id: newId(p, 'k') }));
      let t = p.tracks.find(x => x.id === track);
      if (!t || t.locked || !fits(kind, t)) t = null;
      const key = t || `new:${FITS[kind]}`;
      if (!byTrack.has(key)) byTrack.set(key, []);
      byTrack.get(key).push(c); made.push(c);
    }
    for (const [t, list] of [...byTrack].sort((a, b) => (b[0] !== null && typeof b[0] === 'object' && isMain(b[0])) - (a[0] !== null && typeof a[0] === 'object' && isMain(a[0])))) {
      if (typeof t === 'object' && isMain(t)) insertMain(p, list, Math.min(...list.map(c => c.start)));
      else placeBlock(p, typeof t === 'object' ? t : newTrack(p, t.slice(4)), list.sort((a, b) => a.start - b.start));
    }
    if (p.settings.link) for (const c of made) if (linkable(p, c) && !isMain(findItem(p, c.id).track)) relink(p, c);
    return made.map(c => c.id);
  },

  // 分割选中的几段（只切选中的）
  // 先切副轨、最后切主轨：主轨切开时，跟着它右半截的副轨片段（包括刚切出来的右半）才都改跟右半。没选就切播放头下那段主轨
  split(p, { ids, at }) {
    needAt(at);
    const list = needIds(ids).length ? ids.map(id => get(p, id)) : [mainAt(p, at)].filter(Boolean).map(c => findItem(p, c.id));
    for (const { track, item } of list.sort((a, b) => isMain(a.track) - isMain(b.track))) if (!track.locked) splitItem(p, track, item, at);
  },
  // 全部分割：播放头处所有没锁的轨道都切开（同样主轨最后切）
  splitAll(p, { at }) {
    needAt(at);
    for (const t of [...p.tracks].sort((a, b) => isMain(a) - isMain(b))) if (!t.locked) for (const c of [...t.items]) splitItem(p, t, c, at);
  },

  // 删左、删右（Q、W）：删掉选中片段播放头左边或右边那一截；没选就是播放头下那段主轨。联动开着时跟着它的副轨片段也去掉那一截上的部分（见 cutFollowers）
  cut(p, { side, ids, at }) {
    if (side !== 'left' && side !== 'right') fail('删左还是删右');
    needAt(at);
    if (ids != null) needIds(ids);
    const list = ids?.length ? ids.map(id => get(p, id)) : [mainAt(p, at)].filter(Boolean).map(c => findItem(p, c.id));
    if (!list.length) fail(`当前位置无法向${side === 'left' ? '左' : '右'}裁剪`);
    const gone = new Set();
    let done = 0;
    for (const { track, item: c } of list.sort((a, b) => isMain(a.track) - isMain(b.track))) {
      const k = at - c.start;
      if (track.locked || k <= 0 || k >= c.duration) continue;
      done++;
      if (p.settings.link) for (const id of side === 'left' ? cutFollowers(p, c, 0, k) : cutFollowers(p, c, k, c.duration)) gone.add(id);
      if (side === 'left') {
        if (!c.freeze) c.in += Math.round(k * c.speed);
        c.markers = c.markers.filter(m => m.at >= k).map(m => ({ ...m, at: m.at - k }));
        c.start = at; c.duration -= k;
        if (c.link) c.link.offset += k;
      } else {
        c.duration = k;
        c.markers = c.markers.filter(m => m.at <= k);
      }
    }
    if (!done) fail(`当前位置无法向${side === 'left' ? '左' : '右'}裁剪`);
    removeItems(p, gone);
  },

  // 裁头、裁尾：delta 帧，正的往里裁，负的往外拉。拉不过素材两头；副轨和磁吸关着的主轨碰到邻居就停；最短留 1 帧。
  // 裁头时画面内容不动：联动的副轨片段和片段上的标记跟着内容走
  trim(p, { id, edge, delta }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (!Number.isInteger(delta)) fail('裁多少不对');
    if (edge !== 'start' && edge !== 'end') fail('裁头还是裁尾');
    const free = !magnetic(p, track), others = track.items.filter(x => x !== c);
    let lo = -Infinity, hi = c.duration - 1;
    if (edge === 'start') {
      if (timed(c)) lo = Math.max(lo, Math.ceil(-c.in / c.speed));
      if (free) lo = Math.max(lo, -c.start, ...others.filter(x => end(x) <= c.start).map(x => end(x) - c.start));
    } else if (edge === 'end') {
      const len = mediaLength(p, c);
      if (len < Infinity) lo = Math.max(lo, Math.min(0, c.duration - Math.floor((len - c.in) / c.speed)));
      if (free) lo = Math.max(lo, ...others.filter(x => x.start >= end(c)).map(x => end(c) - x.start));
    } else fail('裁头还是裁尾');
    const d = Math.min(hi, Math.max(lo, delta));
    if (!d) return;
    if (edge === 'start') {
      if (timed(c)) c.in += Math.round(d * c.speed);
      c.markers = c.markers.filter(m => m.at >= d && m.at - d <= c.duration - d).map(m => ({ ...m, at: m.at - d }));
      if (c.link) c.link.offset += d;
      // 跟 Q 一样：联动开着时，跟着的副轨片段去掉裁掉那一截上的部分
      if (p.settings.link && d > 0) removeItems(p, cutFollowers(p, c, 0, d));
      else for (const x of followersOf(p, c.id)) x.link.offset -= d;
      c.start += d; c.duration -= d;
    } else {
      const oldEnd = end(c);
      c.duration -= d;
      c.markers = c.markers.filter(m => m.at <= c.duration);
      if (free && d < 0) push(track, oldEnd, end(c), new Set([c.id]));
    }
  },

  // 挪两段之间的剪切点（剪映里拖两段中间那条线）：id 是右边那段，左边紧挨着它的那段跟着变；delta 帧，正的往右（左段变长、右段变短）。
  // 两段的画面内容都不挪：左段往后接着放素材，右段从素材更后（或更前）的地方开始；左段拉不过素材尾、右段拉不过素材头，两段都最短留 1 帧。
  // 别的片段都不动；右段上联动的副轨片段、片段上的标记跟着画面内容不动
  roll(p, { id, delta }) {
    const { track, item: b } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (!Number.isInteger(delta)) fail('挪多少不对');
    const a = track.items.find(x => x !== b && end(x) === b.start);
    if (!a) fail('这一段前面没有紧挨着的一段');
    let lo = -(a.duration - 1), hi = b.duration - 1;
    const len = mediaLength(p, a);
    if (len < Infinity) hi = Math.min(hi, Math.floor((len - a.in) / a.speed) - a.duration);
    if (timed(b)) lo = Math.max(lo, Math.ceil(-b.in / b.speed));
    const d = Math.min(hi, Math.max(lo, delta));
    if (!d) return;
    a.duration += d;
    a.markers = a.markers.filter(m => m.at <= a.duration);
    if (timed(b)) b.in += Math.round(d * b.speed);
    b.markers = b.markers.filter(m => m.at >= d && m.at - d <= b.duration - d).map(m => ({ ...m, at: m.at - d }));
    if (b.link) b.link.offset += d;
    for (const x of followersOf(p, b.id)) x.link.offset -= d;
    b.start += d; b.duration -= d;
  },

  // 定格：在播放头处切开，插进一段 3 秒的静帧（就是播放头那一帧），后面的往后让
  freeze(p, { id, at }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'video') fail('只有视频能定格');
    if (c.freeze) fail('已经是定格了');
    needAt(at);
    if (at < c.start || at >= end(c)) fail('播放头不在这段上');
    const right = splitItem(p, track, c, at) || c;
    const n = Math.round(FREEZE_SECONDS * p.fps);
    const still = makeItem(p, { kind: right.kind, name: right.name, start: right.start, duration: n, media: right.media, in: right.in, freeze: true, enabled: right.enabled, props: clone(right.props), link: right.link && { ...right.link }, extra: clone(right.extra) });
    push(track, right.start, right.start + n);
    track.items.push(still); sortItems(track);
    for (const g of p.groups) if (g.items.includes(c.id)) g.items.push(still.id);
    return still.id;
  },

  // 常速变速：长度按倍数变，拉不过素材尾巴；片段上的标记和联动的副轨片段跟着内容；变长了后面的往后让
  speed(p, { id, value }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (!(Number.isFinite(value) && value >= 0.1 && value <= 100)) fail('变速在 0.1 到 100 倍之间');
    if (c.kind !== 'video' && c.kind !== 'audio') fail('只有视频和音频能变速');
    if (c.freeze) fail('定格的片段不能变速');
    let n = Math.max(1, Math.round(c.duration * c.speed / value));
    const len = mediaLength(p, c);
    if (len < Infinity) n = Math.min(n, Math.floor((len - c.in) / value));
    if (n < 1) fail('素材不够长');
    const ratio = n / c.duration, oldEnd = end(c);
    c.markers = c.markers.map(m => ({ ...m, at: Math.min(n, Math.round(m.at * ratio)) }));
    for (const x of followersOf(p, c.id)) x.link.offset = Math.round(x.link.offset * ratio);
    c.duration = n; c.speed = value;
    if (!magnetic(p, track) && end(c) > oldEnd) push(track, oldEnd, end(c), new Set([c.id]));
  },

  // 停用、启用（V）：选中的里有停用着的就全启用，全启用着就全停用
  toggleEnabled(p, { ids }) {
    const list = needIds(ids).map(id => get(p, id)).filter(s => !s.track.locked).map(s => s.item);
    const on = list.some(c => !c.enabled);
    for (const c of list) c.enabled = on;
  },

  // 轨道的锁定、隐藏、静音，再按一次取消。解锁时联动的片段从现在的位置重新跟
  trackFlag(p, { id, key }) {
    if (!TRACK_FLAGS.includes(key)) fail('没有这个开关');
    const t = trackById(p, id);
    t[key] = !t[key];
    if (key === 'locked' && !t.locked) for (const c of t.items) { const to = c.link && findItem(p, c.link.to); if (to) c.link.offset = c.start - to.item.start; }
  },

  // 标记（M）：给了片段就标在片段上（跟着片段走），没给就标在时间轴上；同一处已经有了就是取消那个标记
  marker(p, { id, at }) {
    if (!Number.isInteger(at) || at < 0) fail('位置不对');
    if (id == null) {
      if (p.markers.some(m => m.at === at)) p.markers = p.markers.filter(m => m.at !== at);
      else p.markers.push({ id: newId(p, 'k'), at, name: '', color: 'RED' });
      return;
    }
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    const k = at - c.start;
    if (k < 0 || k > c.duration) fail('播放头不在这段上');
    if (c.markers.some(m => m.at === k)) c.markers = c.markers.filter(m => m.at !== k);
    else c.markers.push({ id: newId(p, 'k'), at: k, name: '', color: 'RED' });
  },

  // 踩点：片段的节拍换成 frames 这些（素材第几帧，跟着素材走：裁剪、重选时段、变速以后还在拍上）；给空的就是去掉。重做一次结果一样
  beats(p, { id, frames }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'audio' && c.kind !== 'video') fail('只有视频和音频能踩点');
    if (!SOUND.beats(frames)) fail(SOUND_SAYS.beats);
    if (frames.length) c.props.beats = [...new Set(frames)].sort((a, b) => a - b); else delete c.props.beats;
  },

  // 组合、解组：组合起来的挪和删都整组一起
  group(p, { ids }) {
    const list = [...new Set(needIds(ids))].filter(id => findItem(p, id));
    if (list.length < 2) fail('至少选两段才能组合');
    for (const g of p.groups) g.items = g.items.filter(id => !list.includes(id));
    const id = newId(p, 'g');
    p.groups.push({ id, items: list });
    return id;
  },
  ungroup(p, { id }) { p.groups = p.groups.filter(g => !g.items.includes(id)); },

  // 分离音频：声音单独成一段放到主轨下面紧挨着的音频轨（被占着就新建一条），原片段静音；联动开着时音频跟着视频。
  // 视频的 props.audioOff 和音频的 props.from 记同一个来源编号（分离时那段视频的编号），切开以后各半都带着，还原时按来源一起还原
  detachAudio(p, { id }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'video' || c.freeze || !p.media[c.media]?.audio) fail('这段没有声音可分离');
    if (c.props.audioOff) fail('声音已经分离了');
    const a = makeItem(p, { kind: 'audio', name: c.props.sound ? p.media[c.props.sound].name || c.name : c.name, start: c.start, duration: c.duration, media: c.props.sound || c.media, in: c.in, speed: c.speed, enabled: c.enabled, props: { from: c.id } });
    // 音量、淡入淡出、节拍跟着声音走；换过的声音（降噪、分离的）分出来的就是那一份
    for (const k of ['volume', 'fadeIn', 'fadeOut', 'beats']) if (c.props[k] != null) a.props[k] = c.props[k];
    if (p.settings.link && isMain(track)) a.link = { to: c.id, offset: 0 };
    const near = p.tracks[p.tracks.indexOf(mainTrack(p)) + 1];
    const dest = near?.type === 'audio' && !near.locked && !overlaps(near, a.start, end(a)) ? near : newTrack(p, 'audio', true);
    dest.items.push(a); sortItems(dest);
    c.props.audioOff = c.id;
    return a.id;
  },
  // 还原音频：只把视频自己的声音放回来（同一来源、切开过的各半都放），分离出来的音频留着不动，跟剪映一样
  restoreAudio(p, { id }) {
    const { item: c } = get(p, id);
    const from = c.props.audioOff || c.props.from;
    if (!from) fail('这段没有分离过声音');
    const hits = p.tracks.flatMap(t => t.items.filter(x => x.props.audioOff === from).map(x => ({ t, x })));
    if (!hits.length) fail('声音已经还原了');
    if (hits.some(h => h.t.locked)) fail('轨道锁定了');
    for (const { x } of hits) delete x.props.audioOff;
  },

  // 替换（素材库里的素材拖到片段中间松手）：换成另一个素材，长度、位置、变速、标记都不变，从素材的 in 帧用起；素材不够长就做不成
  replace(p, { id, media, in: from = 0 }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'video' && c.kind !== 'audio') fail('只有视频和音频能替换');
    const m = p.media[media] || fail(`素材 ${media} 不在素材表里`);
    if (c.kind === 'video' ? !m.video : !m.audio) fail('素材类型不对，无法替换');
    if (!Number.isInteger(from) || from < 0) fail('入点不对');
    if (from + (c.freeze ? 1 : Math.round(c.duration * c.speed)) > m.duration) fail('素材过短，无法替换');
    c.media = media; c.in = from; c.name = m.name || c.name;
    // 换了素材：原来的声音、节拍不算了
    delete c.props.audioOff; delete c.props.sound; delete c.props.beats;
  },

  // 重选时段：位置、长度、变速都不变，换用同一个素材里的另一段，从素材第 in 帧用起；超出素材就做不成
  slip(p, { id, in: from }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'video' && c.kind !== 'audio') fail('只有视频和音频能重选时段');
    const m = p.media[c.media];
    if (!(m?.duration > 0)) fail('素材没有长度，无法重选时段');
    if (!Number.isInteger(from) || from < 0) fail('入点不对');
    if (from + (c.freeze ? 1 : Math.round(c.duration * c.speed)) > m.duration) fail('超出素材长度');
    c.in = from;
  },

  // 改字幕、文字的字
  text(p, { id, value }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'text') fail('只有文字能改字');
    if (typeof value !== 'string') fail('字不对');
    c.props.text = value;
  },

  // 改片段的属性（界面上不做、Agent 用的：位置缩放旋转 transform、不透明度 opacity、音量 volume、淡入 fadeIn、淡出 fadeOut、换上的声音 sound、节拍 beats、字幕样式 style……）：
  // props 里给了的键换成新的值，给 null 的键去掉，没给的不动；ids 里每一段都改
  props(p, { ids, props }) {
    if (!props || typeof props !== 'object' || Array.isArray(props)) fail('属性不对');
    for (const [k, v] of Object.entries(props)) if (SOUND[k] && v !== null && !SOUND[k](v)) fail(SOUND_SAYS[k]);
    if (props.sound != null && !p.media[props.sound]?.audio) fail(`素材 ${props.sound} 不在素材表里或者没有声音`);
    for (const id of needIds(ids)) {
      const { track, item: c } = get(p, id);
      if (track.locked) fail('轨道锁定了');
      if (props.sound != null && c.kind !== 'video') fail('只有视频能换声音');
      for (const [k, v] of Object.entries(props)) { if (v === null) delete c.props[k]; else c.props[k] = v; }
    }
  },

  // 插件自己的数据：p.plugins[id] 换成 data（给 null 去掉）。插件交的补丁里只能写自己编号的（core/plugins.mjs 把关）
  pluginData(p, { id, data }) {
    if (typeof id !== 'string' || !id) fail('插件编号不对');
    p.plugins ||= {};
    if (data == null) delete p.plugins[id]; else p.plugins[id] = data;
  },

  // 字幕里按回车拆成两条：在第 at 个字前面拆，时间按字数分（两边至少一帧），前后的空白去掉
  splitText(p, { id, at }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (c.kind !== 'text') fail('只有文字能拆');
    const words = [...(c.props.text ?? '')];
    if (!Number.isInteger(at) || at <= 0 || at >= words.length) fail('拆不开：光标要在字中间');
    if (c.duration < 2) fail('太短了，拆不开');
    const k = Math.min(c.duration - 1, Math.max(1, Math.round(c.duration * at / words.length)));
    const r = splitItem(p, track, c, c.start + k);
    c.props.text = words.slice(0, at).join('').trim();
    r.props.text = words.slice(at).join('').trim();
    return r.id;
  },

  // 一批字幕放进新建的一条字幕轨（文字轨，role: 'captions'；识别字幕、导入 SRT）：items 是 [{ start, end, text }]（帧），重叠的前一条截到后一条开头
  captions(p, { items }) {
    if (!Array.isArray(items) || !items.length) fail('没有字幕');
    const list = items.map(x => ({ start: Math.round(x.start), end: Math.round(x.end), text: String(x.text ?? '').trim() })).filter(x => x.text && x.start >= 0 && x.end > x.start).sort((a, b) => a.start - b.start);
    if (!list.length) fail('没有字幕');
    const t = newTrack(p, 'text');
    t.role = 'captions';
    list.forEach((x, i) => {
      const stop = i + 1 < list.length ? Math.min(x.end, list[i + 1].start) : x.end;
      if (stop > x.start) t.items.push(makeItem(p, { kind: 'text', start: x.start, duration: stop - x.start, props: { text: x.text } }));
    });
    if (!t.items.length) fail('没有字幕');
    if (p.settings.link && p.settings.linkTypes.includes('text')) for (const c of t.items) relink(p, c);
    return t.id;
  },

  // 四个开关：magnet 主轨磁吸、snap 自动吸附、link 联动、preview 预览轴。
  // 打开联动时，联动着的字幕、贴纸、特效照现在的位置重新跟起点所在的那段主轨
  setting(p, { key, value }) {
    if (!SWITCH_KEYS.includes(key)) fail('没有这个开关');
    if (key === 'magnet' && mainTrack(p).locked && p.settings.magnet !== !!value) fail(`主轨已锁定，无法${value ? '开启' : '关闭'}主轨磁吸`);
    p.settings[key] = !!value;
    if (key === 'link' && value) for (const t of p.tracks) {
      if (t.locked) continue;
      for (const c of t.items) {
        if (!c.link) continue;
        if (linkable(p, c)) relink(p, c);
        else { const to = findItem(p, c.link.to); if (to) c.link.offset = c.start - to.item.start; }
      }
    }
  },

  // 联动设置：哪几类副轨片段跟着主轨。改了以后，新加入的类型照现在的位置跟起点所在的那段，去掉的类型不再联动（分离出来的音频照旧跟着原视频）
  linkTypes(p, { value }) {
    if (!Array.isArray(value) || value.some(t => !['text', 'sticker', 'effect', 'audio', 'video'].includes(t))) fail('联动的片段类型不对');
    const was = p.settings.linkTypes;
    p.settings.linkTypes = [...new Set(value)];
    for (const t of p.tracks) {
      if (t.locked || isMain(t)) continue;
      for (const c of t.items) {
        if (c.props.from) continue;
        const now = linkable(p, c), before = was.includes(FITS[c.kind]);
        if (now && !before && p.settings.link) relink(p, c);
        if (!now && before) delete c.link;
      }
    }
  },

  // 换版本：片段换用同一个原片的另一个版本（降噪、抠像……），内容的时间对得上（按各版本从原片第几帧做起换算入点），位置长度不变。
  // 视频片段选只有声音的版本是换声音（props.sound，要跟画面版本从原片同一帧做起；回原声用 props 把 sound 去掉）；选有画面的是换画面，节拍留着，换上的声音对得上才留着
  version(p, { id, media }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (!timed(c)) fail('只有视频、音频有版本');
    const m = p.media[media] || fail(`素材 ${media} 不在素材表里`);
    if (rootOf(p, media) !== rootOf(p, c.media)) fail('不是这个素材的版本');
    if (c.kind === 'video' && !m.video) {
      if (!m.audio) fail('这个版本没有声音');
      // 换上的声音跟画面用同一个入点，从原片第几帧做起得一样
      if (offsetOf(p, media) !== offsetOf(p, c.media)) fail('这个声音版本跟画面对不上');
      c.props.sound = media; delete c.props.audioOff;
      return;
    }
    if (c.kind === 'video' ? !m.video : !m.audio) fail('素材类型不对，无法替换');
    const shift = offsetOf(p, c.media) - offsetOf(p, media), from = c.in + shift;
    if (from < 0 || from + (c.freeze ? 1 : Math.round(c.duration * c.speed)) > m.duration) fail('这个版本不够长');
    c.media = media; c.in = from;
    if (c.props.sound && offsetOf(p, c.props.sound) !== offsetOf(p, media)) delete c.props.sound;
    if (Array.isArray(c.props.beats)) c.props.beats = c.props.beats.map(b => b + shift).filter(b => b >= 0);
  },

  // 从素材表去掉（文件不动）：还有片段在用的不去；从它做出来的版本改记成从它的来处做的
  removeMedia(p, { ids }) {
    needIds(ids);
    for (const id of ids) {
      const m = p.media[id] || fail(`素材 ${id} 不在素材表里`);
      if (allItems(p).some(c => c.media === id || c.props.sound === id)) fail(`素材 ${m.name || id} 还在用`);
      // 去掉的是原素材（没有来处）：从它做出来的第一个顶上，别的改记成从那一个做的，还算同一个素材的几个版本
      let heir = null;
      for (const [k, x] of Object.entries(p.media)) {
        if (x.from !== id) continue;
        if (m.from) { x.from = m.from; x.offset = (x.offset || 0) + (m.offset || 0); }
        else if (!heir) { heir = { id: k, offset: x.offset || 0 }; delete x.from; delete x.offset; }
        else { x.from = heir.id; x.offset = (x.offset || 0) - heir.offset; }
      }
      delete p.media[id];
    }
  },

  // 去掉片段里的几截（ranges：[[起, 止], …]，片段里第几帧，从前往后、不重叠），后面的往前合上：去停顿用。
  // 主轨磁吸开着时整条主轨跟着合；别的轨道只合这一段切出来的几截，轨道上别的片段不动。
  // 联动开着时跟着去掉那一截的副轨片段（字幕这些）：整个落在里面的删掉，跨过去的剪掉重叠的部分、跟到下一截；联动关着时副轨不动
  drop(p, { id, ranges }) {
    const { track, item: c } = get(p, id);
    if (track.locked) fail('轨道锁定了');
    if (!timed(c)) fail('只有视频、音频去得掉');
    if (!Array.isArray(ranges) || !ranges.length) fail('没给要去掉的地方');
    let last = 0, total = 0;
    for (const r of ranges) {
      const [a, b] = Array.isArray(r) ? r : [];
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < last || b <= a || b > c.duration) fail('要去掉的地方不对');
      last = b; total += b - a;
    }
    if (total >= c.duration) fail('整段都去掉了');
    const start = c.start, after = [];
    for (const [a, b] of [...ranges].reverse()) {
      // 先在整段上剪跟着的副轨片段（从 a 前面跨进来的也剪到），这时的偏移已经是合上以后的；落在 a 以后的改跟右半（后面没有右半就还跟左半）
      const gone = p.settings.link ? cutFollowers(p, c, a, b) : new Set();
      const moved = !p.settings.link ? [] : followersOf(p, c.id).filter(x => !gone.has(x.id) && (a === 0 || x.link.offset >= a)).map(x => [x, x.link.offset - a]);
      const right = splitItem(p, track, c, start + b), mid = a > 0 ? splitItem(p, track, c, start + a) : c;
      for (const [x, offset] of moved) x.link = right ? { to: right.id, offset } : { to: c.id, offset: offset + a };
      gone.add(mid.id);
      removeItems(p, gone);
      if (right) after.push(right);
      if (!magnetic(p, track)) for (const x of after) setStart(x, x.start - (b - a));
    }
  },

  // 加一段素材进素材表，回素材编号（id 可以自己给，比如重放别处记下的操作）
  addMedia(p, { id, media }) {
    if (id != null) {
      const n = /^m(\d+)$/.exec(id);
      if (!n) fail(`素材编号要是 m 加数字：${id}`);
      if (p.media[id]) fail(`素材编号重了：${id}`);
      p.seq = Math.max(p.seq, Number(n[1]));
    }
    const m = { name: '', url: '', duration: 0, video: true, audio: true, width: 0, height: 0, ...media };
    if (!Number.isInteger(m.duration) || m.duration < 0) fail('素材长度不对');
    id ??= newId(p, 'm');
    p.media[id] = m;
    return id;
  },
};

// 做一步：回 { project: 新工程, result: 这一步回的东西（比如新片段的编号） }
export function apply(p, op) {
  const fn = Object.hasOwn(OPS, op?.type) ? OPS[op.type] : null;
  if (!fn) throw new EditError(`没有这个操作：${op?.type}`);
  const next = clone(p);
  const filled = new Set(p.tracks.filter(t => t.items.length).map(t => t.id));
  const result = fn(next, clone(op));
  tidy(next, filled);
  return { project: next, result };
}
