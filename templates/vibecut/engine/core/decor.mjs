// 贴在原片上的修饰（纯函数，浏览器和 Node 都能用）。规范见 engine/DECOR.md。
// 记在素材（原片）上，不是时间轴上的片段：用原片的帧和画面里的位置（占宽高的几成），片段怎么切、挪、换入点、变速、缩放，修饰都跟着，不用改。两种：
//   media.faces：人脸轨迹 { fps, size（找的时候的工程帧率、文件多大，变了就作废）, scanned: [[起, 止), …]（找过脸的）, tracks: [{ id, who, runs: [[[帧, x, y, 宽, 高], …], …] }] }，x、y 是中心；一个 run 是连着露脸的一截，中间直线补
//     谁怎么挡在 project.people：{ p1: { name, cover: { kind: 'blur' | 'mosaic' | 'sticker' | 'none', media?, scale? } } }；没写的一律模糊
//   media.noFaces：true 是看过了、没有要挡的脸，不用找；已经记着的轨迹照样挡
//   media.attach：[{ id, media, from, to, x, y, width, rotation?, opacity?, props? }]，图片、动画盖在原片的 [from, to) 帧上，width 是占原片画面宽的几成
import { allItems, end, offsetOf, rootOf } from './model.mjs';
import { isGraphic, graphicSpec } from './graphics.mjs';
import { geometry } from './render.mjs';

export const COVERS = { blur: '模糊', mosaic: '马赛克', sticker: '贴纸', none: '不挡' };
// 挡的那块比找到的脸大多少（找到的框只到眉毛和下巴）
export const COVER_SCALE = 1.5;
export const CELLS = 6;   // 模糊、马赛克把这块缩成几格见方

const VISUAL = new Set(['video', 'image']);
const still = (p, c) => c.kind === 'image' || !(p.media[c.media]?.duration > 0);
export const decorOf = (p, id) => { const m = p.media[id] && p.media[rootOf(p, id)]; return m && (m.faces || m.attach?.length || m.decorLost) ? m : null; };
export const hasDecor = p => Object.values(p.media).some(m => m.faces || m.attach?.length || m.decorLost);
// 片段的第 k 帧是原片的第几帧（不取整）
export const sourceFrame = (p, c, k) => still(p, c) ? 0 : offsetOf(p, c.media) + c.in + (c.freeze ? 0 : k * c.speed);
// 取帧时正好卡在两帧正中间的算前一帧：往后推这么多（tools/export.mjs 的 windowArgs 用的就是它）
export const TIE = 0.07;
// 片段的第 k 帧放出来的画面，在找脸时是原片的哪几帧：找脸按 1 倍速取帧，第 i 帧拿到的是不晚于 i + 0.5 - TIE 的最后一帧，变速时是不晚于 s + (0.5 - TIE) × 速度 的。
// 换算过来落在两帧之间的，两帧和中间都挡。快放时差好多帧，慢放时会往前差一帧，照 sourceFrame 挡会漏
export function coverFrames(p, c, k) {
  const s = sourceFrame(p, c, k);
  if (still(p, c) || c.freeze) return [s];
  const x = Math.max(0, Math.round((s + (0.5 - TIE) * (c.speed - 1)) * 1e6) / 1e6);
  return [...new Set([Math.floor(x), x, Math.ceil(x)])];
}
// 片段用到原片的 [起, 止)（整数帧）
export function usedRange(p, c) {
  if (still(p, c)) return [0, 1];
  const s = Math.floor(sourceFrame(p, c, 0));
  return c.freeze ? [s, s + 1] : [Math.min(s, coverFrames(p, c, 0)[0]), Math.max(Math.ceil(sourceFrame(p, c, c.duration - 1) + c.speed / 2 - 1e-6), coverFrames(p, c, c.duration - 1).at(-1) + 1)];
}

// —— 帧的范围 ——
export function mergeRanges(list) {
  const out = [];
  for (const [a, b] of list.filter(r => r[1] > r[0]).map(r => [...r]).sort((x, y) => x[0] - y[0])) { const last = out.at(-1); if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out;
}
export function minusRanges(want, have) {
  let out = mergeRanges(want);
  for (const [a, b] of have) out = out.flatMap(([x, y]) => [[x, Math.min(y, a)], [Math.max(x, b), y]].filter(r => r[1] > r[0]));
  return out;
}

// —— 脸 ——
// 轨迹在原片第 s 帧的框 [x, y, 宽, 高]，不在就回 null
export function boxAt(track, s) {
  for (const run of track.runs) {
    if (s < run[0][0] || s >= run.at(-1)[0] + 1) continue;
    let lo = 0, hi = run.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (run[mid][0] <= s) lo = mid; else hi = mid - 1; }
    const a = run[lo], b = run[lo + 1];
    if (!b) return a.slice(1);
    const k = (s - a[0]) / (b[0] - a[0]);
    return a.slice(1).map((v, i) => v + (b[i + 1] - v) * k);
  }
  return null;
}
// 挡的那块照平滑过的轨迹走：逐帧找的框位置会颤、大小一帧能跳一成多，照着画就抖、忽大忽小。只在读的时候算，工程里记的还是原来的；手画的照画的来。
// 位置前后对称地平均（MOVE_S 秒宽），不会慢半拍；大小先取前后 SIZE_S 秒里最大的、再平均，而且把位置挪开的那点也算进去：平滑以后的框总包得住原来那帧的框，不会为了稳漏出脸
export const MOVE_S = 0.12, SIZE_S = 0.4;
const smoothed = new WeakMap();
function steadyRun(run, fps) {
  const had = smoothed.get(run);
  if (had?.fps === fps) return had.list;
  const a = run[0][0], n = Math.floor(run.at(-1)[0] - a) + 1, raw = Array.from({ length: n }, (_, i) => boxAt({ runs: [run] }, a + i)), sigma = MOVE_S * fps, reach = Math.ceil(3 * sigma), R = Math.max(1, Math.round(SIZE_S * fps));
  // 两头按原来的走势往外接，头尾不往里缩
  const move = k => { const v = raw.map(b => b[k]), at = i => (i < 0 ? 2 * v[0] - v[Math.min(n - 1, -i)] : i >= n ? 2 * v[n - 1] - v[Math.max(0, 2 * (n - 1) - i)] : v[i]); return v.map((_, i) => { let sum = 0, all = 0; for (let j = -reach; j <= reach; j++) { const w = Math.exp(-j * j / (2 * sigma * sigma)); sum += w * at(i + j); all += w; } return sum / all; }); };
  const size = (k, c) => { const need = raw.map((b, i) => b[k + 2] + 2 * Math.abs(c[i] - b[k])), top = need.map((_, i) => Math.max(...need.slice(Math.max(0, i - R), i + R + 1))); return top.map((_, i) => { let sum = 0, all = 0; for (let j = -R; j <= R; j++) { const w = 1 + Math.cos(Math.PI * j / (R + 1)); sum += w * top[Math.max(0, Math.min(n - 1, i + j))]; all += w; } return sum / all; }); };
  const x = move(0), y = move(1), w = size(0, x), h = size(1, y), list = x.map((_, i) => [x[i], y[i], w[i], h[i]]);
  smoothed.set(run, { fps, list });
  return list;
}
// 原片第 s 帧挡在哪：平滑过的 [x, y, 宽, 高]，不在就回 null
export function steadyBox(track, s, fps = 30) {
  if (track.hand) return boxAt(track, s);
  const run = track.runs.find(r => s >= r[0][0] && s < r.at(-1)[0] + 1);
  if (!run) return null;
  const list = steadyRun(run, fps), t = Math.min(list.length - 1, s - run[0][0]), i = Math.floor(t), a = list[i], b = list[i + 1];
  return b && t > i ? a.map((v, k) => v + (b[k] - v) * (t - i)) : [...a];
}
export const coverOf = (p, track) => p.people?.[track.who]?.cover || { kind: 'blur' };
// 原片第 s 帧要挡的：[{ track, kind, media?, x, y, w, h }]，占原片画面的几成。贴纸底下先垫一层模糊，贴纸没盖严也不露
export function coversAt(p, m, s) {
  const out = [];
  for (const t of m?.faces?.tracks || []) {
    const cover = coverOf(p, t), box = cover.kind === 'none' ? null : steadyBox(t, s, m.faces.fps || p.fps || 30);
    if (!box) continue;
    const [x, y, w, h] = box, k = cover.scale || COVER_SCALE;
    if (cover.kind !== 'sticker' || !p.media[cover.media]) { out.push({ track: t.id, kind: cover.kind === 'mosaic' ? 'mosaic' : 'blur', x, y, w: w * k, h: h * k }); continue; }
    out.push({ track: t.id, kind: 'blur', x, y, w: w * 1.25, h: h * 1.25 });
    // 贴纸按自己的比例，整个盖住放大以后的框
    const src = p.media[cover.media], ratio = (src.width || 1) / (src.height || 1), W = m.width || 1, H = m.height || 1, high = Math.max(h * k * H, w * k * W / ratio);
    out.push({ track: t.id, kind: 'sticker', media: cover.media, x, y, w: high * ratio / W, h: high / H });
  }
  return out;
}
// 时间轴第 f 帧、片段 c 上要挡的几块，换成片段画面里的位置（占几成）
export const clipCovers = (p, c, f) => { const m = decorOf(p, c.media); return m?.faces ? coversAt(p, m, sourceFrame(p, c, f - c.start)) : []; };
// 素材 id 现在显示着第 s 帧（预览照 <video> 真放到的那一刻算，不照播放头）
export const coversShown = (p, id, s) => { const m = decorOf(p, id); return m?.faces ? coversAt(p, m, offsetOf(p, id) + s) : []; };
// 片段有没有哪一帧真要挡
export function needsCover(p, c) {
  const m = decorOf(p, c.media);
  if (!m?.faces) return false;
  const [a, b] = usedRange(p, c);
  return m.faces.tracks.some(t => coverOf(p, t).kind !== 'none' && t.runs.some(r => r[0][0] < b && r.at(-1)[0] + 1 > a));
}

// 工程里用没用挡脸：用了的，时间轴上每段画面都得找过脸（或者说了不用找），不然新加的、换过的素材里的脸会悄悄露出来
export const guarded = p => Object.keys(p.people || {}).length > 0 || Object.values(p.media).some(m => m.faces || m.decorLost);
// 挪过画面位置的（防抖）从哪条原片做的：那是另一份素材，原片上脸的位置用不上
const movedFrom = (p, m) => (m.was ? Object.values(p.media).find(x => x !== m && x.url === m.was.url) : null);
// 这份原片说过不用找；防抖出来的跟原片一样，原片上另外画着要挡的就不算（位置对不上了）
export function skipsFaces(p, id) { const m = p.media[rootOf(p, id)], from = m && movedFrom(p, m); return !!(m?.noFaces || (from?.noFaces && !from.faces?.tracks.length)); }
// 这一段出不了成片的原因（宁可不出，也不露）；没有回 ''
export function decorProblem(p, c) {
  if (!VISUAL.has(c.kind) || !p.media[c.media] || isGraphic(p.media[c.media])) return '';
  const root = p.media[rootOf(p, c.media)], own = p.media[c.media];
  if (root.decorLost || own.decorLost) return '挡脸的记录丢了，重新跑一次 faces';
  const skip = skipsFaces(p, c.media);
  if (!root.faces) return skip || !guarded(p) ? '' : `还没找过脸，先跑 faces；看过确实没有要挡的，用 no-faces 标上`;
  if (root.faces.fps && root.faces.fps !== p.fps) return '工程帧率换过，脸的位置对不上了，重新跑一次 faces';
  const gap = minusRanges([usedRange(p, c)], root.faces.scanned || []);
  if (gap.length && !skip) return `有一截还没找过脸（原片第 ${gap[0][0]}～${gap[0][1]} 帧），先跑 faces`;
  if (own !== root && needsCover(p, c) && Math.abs(own.width * root.height - own.height * root.width) > 0.02 * own.width * root.height) return '这个版本的画面跟原片比例不一样，脸的位置对不上';
  return '';
}

// —— 贴在原片上的图片、动画 ——
const cache = new WeakMap();
// 把贴在原片上的图片、动画摊成普通片段（各放一条临时的视频轨，紧挨着底下那条上面），后面预览、导出、手机现画都当普通片段处理。没有的原样回
export function spread(p) {
  if (!p || typeof p !== 'object') return p;
  if (!cache.has(p)) cache.set(p, spreadNow(p));
  return cache.get(p);
}
function spreadNow(p) {
  if (!allItems(p).some(c => decorOf(p, c.media)?.attach?.length)) return p;
  const tracks = [];
  for (const t of p.tracks) {
    const above = new Map();
    if (t.type === 'video') for (const c of t.items) {
      const m = VISUAL.has(c.kind) && c.media ? decorOf(p, c.media) : null;
      for (const d of m?.attach || []) { const x = attached(p, c, d); if (x) { if (!above.has(d.id)) above.set(d.id, []); above.get(d.id).push(x); } }
    }
    // 写在后面的盖在上面
    for (const [id, items] of [...above].reverse()) tracks.push({ id: `${t.id}~${id}`, type: 'video', name: '', locked: true, hidden: t.hidden, muted: true, items, extra: {} });
    tracks.push(t);
  }
  return { ...p, tracks };
}
function attached(p, c, d) {
  const src = p.media[d.media];
  if (!src) return null;
  let a = 0, b = c.duration;
  const s0 = sourceFrame(p, c, 0);
  if (still(p, c) || c.freeze) { if (s0 < d.from || s0 >= d.to) return null; } else {
    a = Math.max(0, Math.ceil((d.from - s0) / c.speed - 1e-6)); b = Math.min(c.duration, Math.ceil((d.to - s0) / c.speed - 1e-6));
    if (b <= a) return null;
  }
  const g = geometry(p, c), rad = g.rotation * Math.PI / 180, dx = (d.x - 0.5) * g.width, dy = (d.y - 0.5) * g.height, own = isGraphic(src) ? graphicSpec(src.requirements, p) || {} : src;
  const mw = own.width || p.width, mh = own.height || p.height, fit = Math.min(p.width / mw, p.height / mh);
  const at = sourceFrame(p, c, a) - d.from, moving = isGraphic(src) || src.duration > 0;
  return { id: `${c.id}~${d.id}`, kind: moving ? 'video' : 'image', name: src.name || '', start: c.start + a, duration: b - a, media: d.media, in: !moving ? 0 : isGraphic(src) ? Math.max(0, at) : Math.max(0, Math.round(at)), speed: c.speed, ...(c.freeze ? { freeze: true } : {}), enabled: c.enabled,
    props: { ...(d.props || {}), opacity: (d.opacity ?? 1) * (c.props.opacity ?? 1), audioOff: 'attach', transform: { x: g.cx + dx * Math.cos(rad) - dy * Math.sin(rad) - p.width / 2, y: g.cy + dx * Math.sin(rad) + dy * Math.cos(rad) - p.height / 2, scale: d.width * g.width / (mw * fit), rotation: g.rotation + (d.rotation || 0) } }, markers: [], extra: {} };
}
// 时间轴第 f 帧画布上的一点（像素）在片段 c 的画面里是哪儿（占几成）
export function toSource(p, c, x, y) {
  const g = geometry(p, c), rad = -g.rotation * Math.PI / 180, dx = x - g.cx, dy = y - g.cy;
  return [(dx * Math.cos(rad) - dy * Math.sin(rad)) / g.width + 0.5, (dx * Math.sin(rad) + dy * Math.cos(rad)) / g.height + 0.5];
}

// 格式对不对：回一串问题
export function checkDecor(p) {
  const out = [], num = v => Number.isFinite(v), int = v => Number.isInteger(v) && v >= 0;
  if (p.people != null && (typeof p.people !== 'object' || Array.isArray(p.people))) return ['people 不对'];
  for (const [id, x] of Object.entries(p.people || {})) if (!x || (x.cover && (!COVERS[x.cover.kind] || (x.cover.kind === 'sticker' && !p.media?.[x.cover.media]) || (x.cover.scale != null && !(x.cover.scale >= 1 && x.cover.scale <= 5))))) out.push(`${id} 的挡法不对`);
  for (const [id, m] of Object.entries(p.media || {})) {
    if (m?.faces) {
      const { scanned, tracks } = m.faces;
      if (!Array.isArray(scanned) || scanned.some(r => !Array.isArray(r) || !int(r[0]) || !(r[1] > r[0]))) out.push(`素材 ${id} 找过脸的范围不对`);
      if (!Array.isArray(tracks) || tracks.some(t => !t?.id || !Array.isArray(t.runs) || t.runs.some(r => !Array.isArray(r) || !r.length || r.some((k, i) => !Array.isArray(k) || k.length !== 5 || !k.every(num) || !(k[3] > 0 && k[4] > 0) || (i && k[0] <= r[i - 1][0]))))) out.push(`素材 ${id} 的人脸轨迹不对`);
    }
    if (m?.attach != null && (!Array.isArray(m.attach) || m.attach.some(d => !d?.id || !p.media[d.media] || !int(d.from) || !(d.to > d.from) || ![d.x, d.y].every(num) || !(d.width > 0)))) out.push(`素材 ${id} 上贴的东西不对`);
  }
  return out;
}
export { end };
