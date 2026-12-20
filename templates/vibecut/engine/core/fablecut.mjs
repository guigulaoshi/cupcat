// FableCut 工程（剪辑后台 revisions 里存的那份 JSON，秒为单位、轨道叫 V1…Vn、A1…An）单向导入成剪辑的工程。纯函数，不碰文件。
// 素材的本机路径由调用的人给（fileOf(素材编号) → 绝对路径）。
// 怎么对：
//   - V1 是主轨（主轨有空隙就把磁吸关上）；V2 起往上叠，号大的在上面；一条 V 轨上全是文字的变成文字轨，
//     一条文字轨三条以上、字号和高低都一样的算字幕轨（role: captions）。A1…An 照次序是音频轨。
//   - 秒换成帧（四舍五入）；props.speed 是片段的速度；volume 原样；x、y、scale、rotation、opacity 进 transform 和 opacity；
//     fit 的 cover、none 折成 scale（剪辑只有「整个放进画布」再缩放），stretch 当 cover。
//   - 文字：fontSize（像素）换成占画面高的比例，strokeWidth 换成占字高的比例，bold 是 700、不是 400；
//     FableCut 的字以框的中心摆在画布中心挪 x、y 处，换成剪辑从默认位置（底边在画面 85% 高）挪多少。
//   - 关键帧、效果、转场、滤镜这些剪辑没有的，原样放进片段的 props.fablecut，不丢。
import { createProject, makeItem, sortItems } from './model.mjs';

const VIDEO_KINDS = new Set(['video', 'image', 'svg']);
const KEEP = ['keyframes', 'fx', 'transitionIn', 'transitionOut', 'linkGroup', 'aiCutOrigin', 'locked', 'unlinked'];
const MAPPED_PROPS = new Set(['volume', 'speed', 'x', 'y', 'scale', 'rotation', 'opacity', 'fit', 'text', 'font', 'fontSize', 'bold', 'color', 'strokeWidth', 'strokeColor']);

export function fromFableCut(doc, { fileOf, name } = {}) {
  const fps = Number(doc.fps) || 30, W = Number(doc.width) || 1080, H = Number(doc.height) || 1440;
  const p = createProject({ name: name || doc.name || '未命名', fps, width: W, height: H });
  const f = s => Math.round((Number(s) || 0) * fps);
  // 素材
  for (const m of doc.media || []) {
    const file = fileOf ? fileOf(m.id, m) : null;
    if (!file) continue;
    const kind = m.kind === 'svg' ? 'image' : m.kind;
    p.media[m.id] = {
      name: m.name || '', url: new URL(`file://${file.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/').split('/').map(s => /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s)).join('/')}`).href,
      duration: kind === 'image' ? 0 : f(m.duration), video: kind !== 'audio', audio: kind === 'audio' || Number(m.audioChannels) > 0,
      width: Number(m.width) || 0, height: Number(m.height) || 0,
    };
  }
  // 轨道：照 FableCut 的车道名分组
  const lanes = new Map();
  for (const c of doc.clips || []) {
    if (c.kind === 'adjust') continue;
    if (c.kind !== 'text' && !p.media[c.mediaId]) continue;
    if (!lanes.has(c.track)) lanes.set(c.track, []);
    lanes.get(c.track).push(c);
  }
  const num = id => Number(String(id).slice(1)) || 0;
  const vLanes = [...lanes.keys()].filter(k => k.startsWith('V')).sort((a, b) => num(b) - num(a));
  const aLanes = [...lanes.keys()].filter(k => k.startsWith('A')).sort((a, b) => num(a) - num(b));
  const disabled = new Set([...(doc.disabledTracks || [])]), locked = new Set([...(doc.lockedTracks || [])]);
  const text = [], video = [], audio = [];
  let n = 1;
  const track = (lane, type, role) => ({ id: lane === 'V1' ? 't1' : `t${++n}`, type, ...(role ? { role } : {}), name: '', locked: locked.has(lane), hidden: type !== 'audio' && disabled.has(lane), muted: type === 'audio' && disabled.has(lane), items: [], extra: {} });
  const main = track('V1', 'video', 'main');
  main.items = [];
  for (const lane of vLanes) {
    const clips = lanes.get(lane);
    if (lane === 'V1') { main.items.push(...clips.map(c => clipOf(p, c, f, W, H))); continue; }
    const texts = clips.filter(c => c.kind === 'text'), pics = clips.filter(c => c.kind !== 'text');
    if (texts.length) {
      const first = texts[0].props || {};
      const captions = texts.length >= 3 && texts.every(c => (c.props?.fontSize ?? 72) === (first.fontSize ?? 72) && (c.props?.y ?? 0) === (first.y ?? 0));
      const t = track(lane, 'text', captions ? 'captions' : null);
      t.items = texts.map(c => clipOf(p, c, f, W, H));
      text.push(t);
    }
    if (pics.length) { const t = track(lane, 'video'); t.items = pics.map(c => clipOf(p, c, f, W, H)); video.push(t); }
  }
  // V1 上的文字挪到一条文字轨（主轨只收画面和声音）
  const mainText = main.items.filter(c => c.kind === 'text');
  if (mainText.length) { main.items = main.items.filter(c => c.kind !== 'text'); const t = track('V1', 'text'); t.id = `t${++n}`; t.items = mainText; text.push(t); }
  for (const lane of aLanes) { const t = track(lane, 'audio'); t.items = lanes.get(lane).map(c => clipOf(p, c, f, W, H)); audio.push(t); }
  p.tracks = [...text, ...video, main, ...audio];
  for (const t of p.tracks) { sortItems(t); dropOverlaps(t); }
  // 主轨有空隙（开头空着也算）就关掉磁吸，不然一开就把东西挤到一起
  let at = 0;
  for (const c of main.items) { if (c.start !== at) { p.settings.magnet = false; break; } at = c.start + c.duration; }
  p.markers = (doc.markers || []).map(m => ({ id: `k${++p.seq}`, at: f(m.t), name: m.label || '', color: m.color || '', extra: {} }));
  p.seq = Math.max(p.seq, n + 1);
  return p;
}

// 同一条轨上叠着的（FableCut 偶尔有一两帧的），后一段往后让出前一段的尾巴，让完没长度了就不要
function dropOverlaps(t) {
  let end = -Infinity;
  t.items = t.items.filter(c => {
    if (c.start < end) { const cut = end - c.start; if (c.duration - cut <= 0) return false; c.start = end; c.duration -= cut; if (c.kind === 'video' || c.kind === 'audio') c.in += Math.round(cut * c.speed); }
    end = c.start + c.duration;
    return true;
  });
}

function clipOf(p, c, f, W, H) {
  const pr = c.props || {}, kind = c.kind === 'svg' ? 'image' : c.kind;
  const props = {}, extra = {};
  const rest = Object.fromEntries(Object.entries(pr).filter(([k]) => !MAPPED_PROPS.has(k)));
  for (const k of KEEP) if (c[k] !== undefined) extra[k] = c[k];
  if (Object.keys(rest).length) extra.props = rest;
  if (pr.volume !== undefined && kind !== 'text' && kind !== 'image') props.volume = Number(pr.volume);
  if (pr.opacity !== undefined) props.opacity = Number(pr.opacity);
  const speed = kind === 'video' || kind === 'audio' ? Number(pr.speed) || 1 : 1;
  if (kind === 'text') {
    const size = Number(pr.fontSize) || 72, style = { size: +(size / H).toFixed(5) };
    if (pr.color) style.color = pr.color;
    if (pr.strokeColor) style.stroke = pr.strokeColor;
    if (pr.strokeWidth !== undefined) style.strokeWidth = +(Number(pr.strokeWidth) / size).toFixed(4);
    style.weight = pr.bold ? 700 : 400;
    if (pr.font) style.font = `"${pr.font}", "PingFang SC", sans-serif`;
    props.text = String(pr.text ?? c.name ?? '');
    props.style = style;
    const lines = props.text.split('\n').length, box = size * 1.25 * lines;
    props.transform = { x: Math.round(Number(pr.x) || 0), y: Math.round(H / 2 + (Number(pr.y) || 0) - (H * .85 - box / 2)), scale: Number(pr.scale) || 1 };
  } else if (kind !== 'audio') {
    const m = p.media[c.mediaId] || {}, mw = m.width || W, mh = m.height || H, fit = Math.min(W / mw, H / mh);
    let scale = Number(pr.scale) || 1;
    if (pr.fit === 'cover' || pr.fit === 'stretch') scale *= Math.max(W / mw, H / mh) / fit;
    else if (pr.fit === 'none') scale *= 1 / fit;
    const t = { x: Math.round(Number(pr.x) || 0), y: Math.round(Number(pr.y) || 0), scale: +scale.toFixed(5) };
    if (pr.rotation) t.rotation = Number(pr.rotation);
    if (t.x || t.y || t.scale !== 1 || t.rotation) props.transform = t;
  }
  if (Object.keys(extra).length) props.fablecut = extra;
  // 起点、终点各自换成帧再相减：首尾相接的两段换完还是相接，不会差出一帧的缝
  const start = Math.max(0, f(c.start)), duration = Math.max(1, f(Number(c.start) + Number(c.duration)) - start);
  return makeItem(p, {
    id: `c${++p.seq}`, kind, name: c.name || '', start, duration,
    media: kind === 'text' ? null : c.mediaId, in: kind === 'video' || kind === 'audio' ? Math.max(0, f(c.in)) : 0, speed,
    enabled: !c.disabled, props,
  });
}
