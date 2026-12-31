// 一条素材哪几秒抖、哪几秒不抖：half 是每半秒镜头晃多少（scripts/steady_video.py 量的，按画宽 1080 的像素）。
// 回 [{ from, to, kind }]（秒），从头接满到尾。kind：steady 不抖，shaky 抖。只说抖不抖，用不用由剪的人看画面定。纯函数。
export const SHAKY = 3;
const STEP = 0.5, LEAST = 1;   // 夹在抖的中间、不到一秒的不抖不单算，免得切得太碎

export function steadyParts(half, seconds = half.length * STEP) {
  let runs = [];
  const push = (list, r) => { const last = list.at(-1); if (last?.kind === r.kind) last.to = r.to; else list.push({ ...r }); };
  half.forEach((x, i) => { const from = i * STEP, to = Math.min(seconds, from + STEP); if (to > from) push(runs, { from, to, kind: x >= SHAKY ? 'shaky' : 'steady' }); });
  if (!runs.length) return [];
  // 只有半秒、刚过线一点点的抖当没有
  const calm = []; for (const r of runs) push(calm, r.kind === 'shaky' && r.to - r.from <= STEP && half[Math.round(r.from / STEP)] < SHAKY * 1.5 ? { ...r, kind: 'steady' } : r);
  const out = []; for (const r of calm) push(out, r.kind === 'steady' && r.to - r.from < LEAST && calm.length > 1 ? { ...r, kind: 'shaky' } : r);
  out.at(-1).to = Math.round(seconds * 100) / 100;
  return out;
}
export const NAMES = { steady: '不抖', shaky: '抖' };
