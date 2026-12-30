// 两版工程差在哪：回新的一版上改过的几段 [{ from, to（帧，删掉一截的 from === to）, kinds, text }]，从前到后。版本树上点开一个点、Agent 说改了什么都用它。纯函数。
// 按画面比：每一帧叠了哪几层、各用素材的哪一帧，两版里一样的帧对上（前面多了两秒，后面整个往后挪的不算改）；对不上的就是改过的。
// 声音另比：放着旧的一版里从没有过的一截声音，或者少了一截，算改了声音。
import { end, mainTrack } from './model.mjs';
import { geometry, totalFrames, textClips, videoClips } from './render.mjs';

const SOUND = new Set(['volume', 'fadeIn', 'fadeOut', 'sound', 'audioOff', 'from', 'beats']);
const MERGE = 0.5;   // 隔不到这么多秒的几处并成一处
const nameOf = (p, c) => String(c.name || p.media[c.media]?.name || '').replace(/\.[A-Za-z0-9]{2,5}$/, '');
const looks = c => Object.fromEntries(Object.entries(c.props || {}).filter(([k]) => !SOUND.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)));

// 每一帧叠了什么：key 每帧一个字符串；at(f) 是那一帧的几层
function scan(p, ids) {
  const total = totalFrames(p), layers = Array.from({ length: total }, () => []), num = s => { let n = ids.get(s); if (n == null) ids.set(s, n = s); return n; };
  const put = (c, look, sourced) => { for (let f = Math.max(0, c.start); f < Math.min(total, end(c)); f++) layers[f].push({ c, look, src: sourced ? Math.round(c.in + (c.freeze ? 0 : (f - c.start) * c.speed)) : 0 }); };
  for (const c of videoClips(p)) {
    const m = p.media[c.media] || {}, g = geometry(p, c);
    put(c, num(JSON.stringify([m.url || c.media, m.hash || '', [g.cx, g.cy, g.width, g.height, g.rotation].map(Math.round), looks(c)])), !!m.graphic || m.duration > 0);
  }
  for (const c of textClips(p)) put(c, num(JSON.stringify(['text', looks(c)])), false);
  return { p, total, layers, key: layers.map(l => l.map(x => `${x.look}@${x.src}`).join('\n')) };
}

// 两串帧对齐：两边都只出现一次的帧当桩（取次序不乱的最长一串），桩之间从两头往中间对。回对不上的几块 [新从, 新到, 旧从, 旧到]
function align(a, b) {
  const once = list => { const m = new Map(); list.forEach((k, i) => m.set(k, m.has(k) ? -1 : i)); return m; };
  const oldAt = once(a), newAt = once(b), pins = [];
  for (const [k, j] of newAt) { const i = oldAt.get(k); if (j >= 0 && i >= 0) pins.push([j, i]); }
  pins.sort((x, y) => x[0] - y[0]);
  const tails = [], prev = [];
  pins.forEach(([, i], n) => {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pins[tails[mid]][1] < i) lo = mid + 1; else hi = mid; }
    prev[n] = lo ? tails[lo - 1] : -1; tails[lo] = n;
  });
  const chain = [];
  for (let n = tails.at(-1) ?? -1; n >= 0; n = prev[n]) chain.unshift(pins[n]);
  const out = [];
  let j = 0, i = 0;
  for (const [nj, ni] of [...chain, [b.length, a.length]]) {
    let j2 = nj, i2 = ni;
    while (j < j2 && i < i2 && a[i] === b[j]) { i++; j++; }
    while (j2 > j && i2 > i && a[i2 - 1] === b[j2 - 1]) { i2--; j2--; }
    if (j2 > j || i2 > i) out.push([j, j2, i, i2]);
    j = nj + 1; i = ni + 1;
  }
  return out;
}

// 每一帧响着的声音：[{ key（哪份素材、第几帧、多大声）, name }]
function sounds(p, total) {
  const at = Array.from({ length: total }, () => []);
  for (const t of p.tracks) {
    if (t.muted || (t.type !== 'video' && t.type !== 'audio')) continue;
    for (const c of t.items) {
      const own = c.kind === 'video' && p.media[c.props.sound] ? c.props.sound : c.media, m = p.media[own];
      if (!c.enabled || !m?.audio || c.freeze || c.props.audioOff || !(c.kind === 'video' || c.kind === 'audio') || (c.props.volume ?? 1) === 0) continue;
      const how = `${m.url || own}|${c.props.volume ?? 1}|${c.speed}|`, name = nameOf(p, c);
      for (let f = Math.max(0, c.start); f < Math.min(total, end(c)); f++) at[f].push({ key: how + Math.round(c.in + (f - c.start) * c.speed), name });
    }
  }
  return at;
}

const EN = /^en/i;
export function changes(before, after, { lang = 'zh' } = {}) {
  const en = EN.test(lang), ids = new Map(), a = scan(before, ids), b = scan(after, ids), fps = after.fps || 30, gap = Math.round(fps * MERGE);
  const q = s => (en ? `“${s}”` : `「${s}」`), short = s => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return [...t].length > 16 ? `${[...t].slice(0, 15).join('')}…` : t; };
  const secs = n => { const s = Math.round(Math.abs(n) / fps * 10) / 10; return en ? `${s}s` : `${s} 秒`; };
  const found = align(a.key, b.key).map(([from, to, f0, t0]) => ({ from, to, f0, t0, said: [] }));
  // 差得很近的并成一处
  const spots = [];
  for (const s of found) { const l = spots.at(-1); if (l && s.from - l.to < gap && s.f0 - l.t0 < gap) { l.to = s.to; l.t0 = s.t0; } else spots.push(s); }
  // 整条里都没有过的才算加上，都没了的才算去掉：同一段只是长短变了（旁边还接着它）、挪了地方的，另外说
  const mark = l => `${l.look}@${l.src}`, inOld = new Set(a.layers.flat().map(mark)), inNew = new Set(b.layers.flat().map(mark));
  const beside = (side, x, y, l) => [...(side.layers[x - 1] || []), ...(side.layers[y] || [])].some(o => o.c.id === l.c.id && o.look === l.look);
  for (const s of spots) {
    const uniq = (side, x, y) => { const m = new Map(); for (let f = x; f < y; f++) for (const l of side.layers[f] || []) if (!m.has(`${l.c.id}|${l.look}`)) m.set(`${l.c.id}|${l.look}`, l); return [...m.values()]; };
    const now = uniq(b, s.from, s.to), was = uniq(a, s.f0, s.t0), 
      come = now.filter(l => !inOld.has(mark(l)) && !beside(b, s.from, s.to, l) && !was.some(o => o.look === l.look && o.c.id === l.c.id)), gone = was.filter(l => !inNew.has(mark(l)) && !beside(a, s.f0, s.t0, l) && !now.some(o => o.look === l.look && o.c.id === l.c.id)), text = l => l.c.kind === 'text';
    const say = t => { if (t && !s.said.includes(t)) s.said.push(t); };
    // 字
    const tNew = come.filter(text), tOld = gone.filter(text), words = l => short(l.c.props.text);
    if (tNew.length > 1 && tOld.length > 1) say(en ? `${Math.max(tNew.length, tOld.length)} text edits` : `改了 ${Math.max(tNew.length, tOld.length)} 条字`);
    else if (tNew.length && tOld.length) say(words(tNew[0]) === words(tOld[0]) ? (en ? `restyled ${q(words(tNew[0]))}` : `${q(words(tNew[0]))}换了样子`) : (en ? `text now ${q(words(tNew[0]))}` : `字改成${q(words(tNew[0]))}`));
    else if (tNew.length) say(tNew.length > 2 ? (en ? `${tNew.length} texts added` : `加了 ${tNew.length} 条字`) : tNew.map(l => (en ? `added text ${q(words(l))}` : `加了字${q(words(l))}`)).join(en ? ', ' : '，'));
    else if (tOld.length) say(tOld.length > 2 ? (en ? `${tOld.length} texts removed` : `去掉 ${tOld.length} 条字`) : tOld.map(l => (en ? `removed text ${q(words(l))}` : `去掉字${q(words(l))}`)).join(en ? ', ' : '，'));
    // 画面
    const pNew = come.filter(l => !text(l)), pOld = gone.filter(l => !text(l)), left = [...pOld];
    for (const l of pNew) {
      const n = q(short(nameOf(after, l.c))), same = left.findIndex(o => before.media[o.c.media]?.url === after.media[l.c.media]?.url);
      if (same >= 0) { left.splice(same, 1); say(en ? `${n} adjusted` : `${n}调了样子`); continue; }
      const slot = left.findIndex(o => o.c.id === l.c.id || (o.c.start < s.t0 && end(o.c) > s.f0 && !left.some(x => x !== o && x.c.id === l.c.id)));
      if (slot >= 0) { const o = left.splice(slot, 1)[0]; say(en ? `${q(short(nameOf(before, o.c)))} → ${n}` : `${q(short(nameOf(before, o.c)))}换成${n}`); } else say(en ? `added ${n}` : `加了${n}`);
    }
    for (const o of left) say(en ? `removed ${q(short(nameOf(before, o.c)))}` : `去掉${q(short(nameOf(before, o.c)))}`);
    // 长短
    const grew = (s.to - s.from) - (s.t0 - s.f0);
    if (!s.said.length) {
      const l = now.find(x => !text(x)) || was.find(x => !text(x)), n = l ? q(short(nameOf(l === now[0] || now.includes(l) ? after : before, l.c))) : '';
      const moved = now.filter(text).find(l => !was.some(o => o.look === l.look)) || was.filter(text).find(l => !now.some(o => o.look === l.look));
      const pic = (s.to === s.from ? was : now).find(x => !text(x)), away = pic && !beside(s.to === s.from ? a : b, s.to === s.from ? s.f0 : s.from, s.to === s.from ? s.t0 : s.to, pic) && (s.to === s.from ? inNew : inOld).has(mark(pic));
      if (away && (s.to === s.from || s.t0 === s.f0)) say(s.to === s.from ? (en ? `${n} moved away` : `${n}挪走了`) : (en ? `${n} moved here` : `${n}挪到了这里`));
      else if (s.to > s.from && !now.length) say(en ? `${secs(s.to - s.from)} with no picture` : `有 ${secs(s.to - s.from)}没有画面`);
      else if (s.to === s.from) say(en ? `cut ${secs(grew)}` : `删了 ${secs(grew)}`);
      else if (Math.abs(grew) < 2 && moved) say(en ? `${q(words(moved))} moved in time` : `${q(words(moved))}挪了时间`);
      else if (grew < 0) say(en ? `${n} ${secs(grew)} shorter` : `${n}短了 ${secs(grew)}`);
      else if (grew > 0) say(en ? `${n} ${secs(grew)} longer` : `${n}多留了 ${secs(grew)}`);
      else say(en ? `${n} uses another part` : `${n}换了一段`);
    } else if (Math.abs(grew) >= fps * 0.2) say(grew > 0 ? (en ? `${secs(grew)} longer` : `长了 ${secs(grew)}`) : (en ? `${secs(grew)} shorter` : `短了 ${secs(grew)}`));
    s.kinds = ['picture'];
  }
  // 声音：只在画面没标出来的地方另标
  const sa = sounds(before, a.total), sb = sounds(after, b.total), oldKeys = new Set(sa.flat().map(x => x.key)), newKeys = new Set(sb.flat().map(x => x.key));
  const heard = new Map();
  const note = (f, name, k) => { const l = heard.get(`${k}|${name}`) || []; if (l.length && f - l.at(-1).to < gap) l.at(-1).to = f + 1; else l.push({ from: f, to: f + 1 }); heard.set(`${k}|${name}`, l); };
  sb.forEach((l, f) => { for (const x of l) if (!oldKeys.has(x.key)) note(f, x.name, 'new'); });
  // 少了的声音：旧的那一帧对到新的一版哪一帧
  const place = f => { let d = 0; for (const s of spots) { if (f >= s.t0) d = s.to - s.t0; else if (f >= s.f0) return s.from; } return Math.max(0, Math.min(b.total - 1, f + d)); };
  sa.forEach((l, f) => { for (const x of l) if (!newKeys.has(x.key) && !spots.some(s => f >= s.f0 && f < s.t0)) note(place(f), x.name, 'gone'); });
  const oldNames = new Set(sa.flat().map(x => x.name)), newNames = new Set(sb.flat().map(x => x.name));
  for (const [k, list] of heard) {
    const [kind, name] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)], n = q(short(name));
    if (kind === 'gone' && newNames.has(name)) continue;   // 同一份声音还在，改的那截已经按 new 标了
    const t = kind === 'gone' ? (en ? `removed sound ${n}` : `去掉声音${n}`) : oldNames.has(name) ? (en ? `sound of ${n} changed` : `${n}的声音改了`) : (en ? `added sound ${n}` : `加了声音${n}`);
    for (const r of list) {
      if (r.to - r.from < fps * 0.2 || spots.some(s => s.kinds[0] === 'picture' && r.from < s.to + gap && r.to > s.from - gap && r.to - r.from <= s.to - s.from + 2 * gap)) continue;
      const near = spots.find(s => s.kinds[0] === 'sound' && Math.abs(s.from - r.from) < gap && Math.abs(s.to - r.to) < gap);
      if (near) near.said.push(t); else spots.push({ from: r.from, to: r.to, said: [t], kinds: ['sound'] });
    }
  }
  return spots.sort((x, y) => x.from - y.from || x.to - y.to).map(({ from, to, f0, t0, said, kinds }) => ({ from, to, kinds, ...(f0 != null ? { was: [f0, t0] } : {}), text: said.slice(0, 3).join(en ? ', ' : '，') }));
}

// 旧的一版第 f 帧，在新的一版里是第几帧（list 是 changes 比出来的）；那一刻本身改了的，是改的那一处的开头
export function placeIn(list, f, after) {
  let d = 0;
  for (const c of list) { if (!c.was) continue; if (f >= c.was[1]) d = c.to - c.was[1]; else if (f >= c.was[0]) return c.from; }
  return Math.max(0, Math.min(totalFrames(after) - 1, f + d));
}
// 用户说了几条就标几处：notes 是 [{ at（旧的一版第几帧）, text }]，每条找到它改的那一处（盖着那一刻的，没有就找前后三秒里最近的），回 [{ from, to, text, notes: [说的话] }]。
// 顺带改到的别处不标；几条落在同一处的并成一处；找不到改动的（调了整体声音这类）标在说的那一刻
const NEAR = 3;
export function changesAt(list, notes, after) {
  const fps = after.fps || 30, out = new Map();
  const place = f => placeIn(list, f, after);
  const far = (f, a, b) => (f < a ? a - f : f >= b ? f - Math.max(a, b - 1) : 0);
  for (const { at, text } of notes) {
    const now = place(at); let best = null, gap = NEAR * fps + 1;
    for (const c of list) { const d = c.was ? far(at, ...c.was) : far(now, c.from, c.to); if (d < gap) { best = c; gap = d; } }
    const key = best || `at${now}`, had = out.get(key);
    if (had) had.notes.push(text); else out.set(key, { from: best ? best.from : now, to: best ? best.to : now, kinds: best?.kinds || ['picture'], text: best?.text || '', notes: [text] });
  }
  return [...out.values()].sort((a, b) => a.from - b.from);
}
// 分头找的几处并起来：落在同一处的算一处，说的话都留着
export function mergeAt(list) {
  const out = [];
  for (const c of list) { const had = out.find(x => x.from < c.to && c.from < x.to || (x.from === c.from && x.to === c.to)); if (had) { had.from = Math.min(had.from, c.from); had.to = Math.max(had.to, c.to); had.notes.push(...c.notes); had.text ||= c.text; } else out.push({ ...c, notes: [...c.notes] }); }
  return out.sort((a, b) => a.from - b.from);
}
