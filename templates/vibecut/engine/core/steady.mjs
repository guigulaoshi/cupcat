// 一条素材哪几秒稳、哪几秒抖、哪几秒大幅晃动：half 是每半秒镜头晃多少（scripts/steady_video.py 量的，按画宽 1080 的像素）。
// 回 [{ from, to, kind }]（秒），从头接满到尾。kind：steady 稳，直接用；shaky 手抖，换不到更稳的才防抖；wild 大幅晃动，剪掉。纯函数。
export const LIMITS = { shaky: 3, wild: 15 };
const STEP = 0.5, LEAST = 1;   // 稳的不到一秒的不单算：夹在晃的中间，剪不出能用的一段

const kindOf = x => (x > LIMITS.wild ? 'wild' : x >= LIMITS.shaky ? 'shaky' : 'steady');
const worse = (a, b) => (['steady', 'shaky', 'wild'].indexOf(a) >= ['steady', 'shaky', 'wild'].indexOf(b) ? a : b);
export function steadyParts(half, seconds = half.length * STEP) {
  let runs = [];
  const push = (list, r) => { const last = list.at(-1); if (last?.kind === r.kind) last.to = r.to; else list.push({ ...r }); };
  half.forEach((x, i) => { const from = i * STEP, to = Math.min(seconds, from + STEP); if (to > from) push(runs, { from, to, kind: kindOf(x) }); });
  if (!runs.length) return [];
  // 只有半秒、刚过线一点点的抖当没有
  const calm = []; for (const r of runs) push(calm, r.kind === 'shaky' && r.to - r.from <= STEP && half[Math.round(r.from / STEP)] < LIMITS.shaky * 1.5 ? { ...r, kind: 'steady' } : r);
  const out = []; calm.forEach((r, i) => push(out, r.kind === 'steady' && r.to - r.from < LEAST && calm.length > 1 ? { ...r, kind: [calm[i - 1], calm[i + 1]].filter(Boolean).map(x => x.kind).reduce(worse) } : r));
  out.at(-1).to = Math.round(seconds * 100) / 100;
  return out;
}
export const NAMES = { steady: '稳', shaky: '抖', wild: '晃' };
