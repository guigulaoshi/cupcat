// 一条素材哪几秒适合用、哪几秒不适合：手机「素材」页画成绿和红。回 [{ from, to, ok }]（秒），从头接满到尾；什么都还不知道回 null。纯函数。
// AI 看过写下的（note.parts 的 good）说了算；没说到的几秒照镜头晃动：大幅晃动、甩镜的不适合，别的都算适合
const SHORT = 0.3;   // 比这还短的并进前一段，免得花
export function fitParts(seconds, { steady = null, note = null } = {}) {
  const parts = note?.old ? [] : (note?.parts || []).filter(p => typeof p.good === 'boolean');
  if (!(seconds > 0) || (!steady?.length && !parts.length)) return null;
  const cuts = [...new Set([0, seconds, ...[...(steady || []), ...parts].flatMap(p => [p.from, p.to])].map(t => Math.min(seconds, Math.max(0, t))))].sort((a, b) => a - b), out = [];
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1], to = cuts[i], t = (from + to) / 2, inside = p => t >= p.from && t < p.to, said = parts.find(inside);
    const ok = said ? said.good : steady?.find(inside)?.kind !== 'wild', last = out.at(-1);
    if (last && (last.ok === ok || to - from < SHORT - 1e-6)) last.to = to; else out.push({ from, to, ok });
  }
  return out;
}
