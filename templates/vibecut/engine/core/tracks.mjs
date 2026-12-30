// 一帧帧找到的脸连成轨迹、按人归拢（纯函数）。
// 宁可多挡：断一小会儿的中间补上（放大些），头尾各多留几帧；只闪一下、又拿不准的才不要。
// 占画面一成高以上的真脸总有几帧很有把握，一直没把握的多半是手、食物：不挡，标 maybe 交给人看。

export const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
export const SAME = 0.363;   // SFace 给的界线：像到这个份上算同一个人
const round = v => Math.round(v * 1e4) / 1e4;

// frames：[{ f, faces: [{ box: [左, 上, 宽, 高]（占几成）, score, sig? }] }]（按帧排好，step 是隔几帧找一次小脸）；range 是这一截 [起, 止)
// 回 [{ runs, sigs, seen, weak: [[起, 止), …]（中间靠补的，要人看一眼） }]
export function link(frames, { fps, range, bridge = Math.round(fps), pad = Math.round(fps / 6) }) {
  const open = [], closed = [];
  for (const { f, faces } of frames) {
    for (let i = open.length - 1; i >= 0; i--) if (f - open[i].at(-1).f > bridge) closed.push(open.splice(i, 1)[0]);
    const pairs = [];
    open.forEach((t, i) => {
      const a = t.at(-1), b = t.at(-2), gap = f - a.f, v = b && a.f - b.f <= fps / 5 ? [(a.x - b.x) / (a.f - b.f), (a.y - b.y) / (a.f - b.f)] : [0, 0], k = Math.min(gap, fps / 6), px = a.x + v[0] * k, py = a.y + v[1] * k;
      faces.forEach((d, j) => {
        const x = d.box[0] + d.box[2] / 2, y = d.box[1] + d.box[3] / 2, size = Math.max(d.box[3], a.h) / Math.min(d.box[3], a.h), far = Math.hypot((x - px) / Math.max(a.w, d.box[2]), (y - py) / Math.max(a.h, d.box[3]));
        if (size < 1.8 && far < 0.7 + Math.min(0.8, gap * 0.05)) pairs.push([far + (size - 1) * 0.3, i, j]);
      });
    });
    const took = new Set(), given = new Set();
    for (const [, i, j] of pairs.sort((a, b) => a[0] - b[0])) { if (took.has(i) || given.has(j)) continue; took.add(i); given.add(j); open[i].push(point(f, faces[j])); }
    faces.forEach((d, j) => { if (!given.has(j)) open.push([point(f, d)]); });
  }
  const out = [];
  for (const t of [...closed, ...open]) {
    // 只闪一两帧又拿不准的：大一点的列出来给人看，小的不要。照片、只有一两帧的本来就只看得到这么多，有就算
    const flash = range[1] - range[0] >= 3 && t.length < 3 && Math.max(...t.map(q => q.score)) < 0.8;
    if (flash && Math.max(...t.map(q => q.h)) < 0.03) continue;
    out.push({ runs: [finish(t, { fps, range, pad })], sigs: t.filter(q => q.sig).sort((a, b) => b.w * b.score - a.w * a.score).slice(0, 12).map(q => q.sig), seen: t.length, first: t[0].f, ...(flash || (Math.max(...t.map(q => q.h)) > 0.1 && Math.max(...t.map(q => q.score)) < 0.75) ? { maybe: true } : {}),
      weak: t.slice(1).map((q, i) => [t[i].f, q.f]).filter(([a, b]) => b - a > fps / 4) });
  }
  return out;
}
const point = (f, d) => ({ f, x: d.box[0] + d.box[2] / 2, y: d.box[1] + d.box[3] / 2, w: d.box[2], h: d.box[3], score: d.score, sig: d.sig });

// 一条轨迹：大小抹平（找到的框一跳一跳的）、头尾多留几帧，再去掉直线上多余的点
function finish(t, { fps, range, pad }) {
  const win = Math.round(fps / 5), n = t.length;
  const smooth = t.map((q, i) => { let w = q.w, h = q.h; for (let j = i - 1; j >= 0 && q.f - t[j].f <= win; j--) { w = Math.max(w, t[j].w * 0.97); h = Math.max(h, t[j].h * 0.97); } for (let j = i + 1; j < n && t[j].f - q.f <= win; j++) { w = Math.max(w, t[j].w * 0.97); h = Math.max(h, t[j].h * 0.97); } return [q.f, q.x, q.y, w, h]; });
  // 中间断了的：两头和中间放大三成
  const pts = [];
  smooth.forEach((q, i) => { const p = smooth[i - 1]; if (p && q[0] - p[0] > fps / 4) { const m = Math.round((p[0] + q[0]) / 2); pts.push([m, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2, Math.max(p[3], q[3]) * 1.3, Math.max(p[4], q[4]) * 1.3]); } pts.push(q); });
  const a = pts[0], b = pts.at(-1), from = Math.max(range[0], a[0] - pad), to = Math.min(range[1] - 1, b[0] + pad);
  if (from < a[0]) pts.unshift([from, a[1], a[2], a[3] * 1.15, a[4] * 1.15]);
  if (to > b[0]) pts.push([to, b[1], b[2], b[3] * 1.15, b[4] * 1.15]);
  return thin(pts).map(q => [q[0], ...q.slice(1).map(round)]);
}
// 去掉中间点：补出来的位置差不到脸的 4%
export function thin(pts, tol = 0.04) {
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1;) {
    let j = i + 1;
    for (let k = i + 2; k < pts.length; k++) {
      const a = pts[i], b = pts[k];
      let ok = true;
      for (let m = i + 1; m < k && ok; m++) { const q = pts[m], r = (q[0] - a[0]) / (b[0] - a[0]); ok = Math.abs(a[1] + (b[1] - a[1]) * r - q[1]) < tol * q[3] && Math.abs(a[2] + (b[2] - a[2]) * r - q[2]) < tol * q[4] && Math.abs(a[3] + (b[3] - a[3]) * r - q[3]) < tol * q[3] && Math.abs(a[4] + (b[4] - a[4]) * r - q[4]) < tol * q[4]; }
      if (!ok) break;
      j = k;
    }
    out.push(pts[j]); i = j;
  }
  return out;
}

// 按人归拢：tracks 是 [{ media, runs, sigs, … }]；known 是以前认过的人 [{ who, sigs }]。
// 同时出现在一个画面里的不是同一个人；回每条是第几个人（known 里的回它的 who，新的回 { fresh: 第几个 }）。没有特征的（太小、太侧）各算各的
export function group(tracks, known = []) {
  const people = known.map(k => ({ who: k.who, sigs: k.sigs, tracks: [] })), meet = (a, b) => a.media === b.media && a.runs.some(r => b.runs.some(s => r[0][0] <= s.at(-1)[0] && s[0][0] <= r.at(-1)[0]));
  const like = (a, b) => { if (!a.length || !b.length) return -1; const all = a.flatMap(x => b.map(y => cosine(x, y))).sort((x, y) => y - x); return all.slice(0, Math.max(1, Math.ceil(all.length / 4))).reduce((x, y) => x + y, 0) / Math.max(1, Math.ceil(all.length / 4)); };
  const order = tracks.map((t, i) => [t, i]).sort((a, b) => b[0].sigs.length - a[0].sigs.length || b[0].seen - a[0].seen), out = Array(tracks.length);
  let fresh = 0;
  for (const [t, i] of order) {
    let hit = null, most = SAME;
    for (const p of people) { if (p.tracks.some(x => meet(x, t))) continue; const s = like(p.sigs, t.sigs); if (s > most) { most = s; hit = p; } }
    if (!hit) people.push(hit = { who: { fresh: fresh++ }, sigs: [], tracks: [] });
    hit.tracks.push(t); hit.sigs = [...hit.sigs, ...t.sigs].slice(0, 40);
    out[i] = hit.who;
  }
  return out;
}
