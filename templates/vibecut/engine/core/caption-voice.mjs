// 字幕对着哪段声音（纯函数）。每条字幕记着自己开口那一刻是哪份原声的第几秒：voice: { media, at, lead? }（原片、秒；lead 是字幕比开口早几秒）。
// 声音后来剪过、挪过，拿它一查就知道这句话现在在哪，字幕有没有跟上（交付前查，realign 对回去）。降噪、换响度、防抖做出来的版本照原片算。
import { offsetOf, rootOf } from './model.mjs';
import { audioClips, totalFrames } from './render.mjs';

// 差这么多秒以内算跟得上；剪口往里收了一点（EDGE_S 秒内）的，算那一段的头尾
export const SLACK_S = 0.2;
const EDGE_S = 0.3;
// 素材 id 的第 at 秒是最早那份原片的第几秒：降噪这类顺着 from 找；防抖的另登记成一份新素材，顺着 was 找
function origin(p, id, at) {
  for (const seen = new Set(); !seen.has(id);) {
    seen.add(id);
    const root = rootOf(p, id), was = p.media[root]?.was;
    at += offsetOf(p, id) / p.fps; id = root;
    const from = was && Object.keys(p.media).find(k => k !== root && !p.media[k].from && p.media[k].url === was.url);
    if (from) { at += (was.in || 0) / p.fps; id = from; }
  }
  return { media: id, at };
}
const sounding = p => audioClips(p).map(a => { const o = origin(p, a.media, a.from); return { ...a, root: o.media, src: o.at }; });
const ms = s => Math.round(s * 1000) / 1000;

// 第 f 帧开口的字幕对着哪段声音：几层都响着的挑最响的，一样响挑短的（垫底的音乐多半又轻又长）。没有声音回 null
export function voiceAt(p, f, list = sounding(p)) {
  const t = f / p.fps, on = list.filter(a => t < a.start + a.seconds && t >= a.start - EDGE_S).sort((a, b) => (t < a.start) - (t < b.start) || b.volume - a.volume || a.seconds - b.seconds)[0];
  if (!on) return null;
  const lead = ms(Math.max(0, on.start - t));
  return { media: on.root, at: ms(on.src + Math.max(0, t - on.start) * on.speed), ...(lead ? { lead } : {}) };
}
// 记着的那句话现在在时间轴第几秒：用了几次的取离 near 最近的；剪没了回 null
function nowAt(voice, near, list) {
  const found = list.filter(a => a.root === voice.media && voice.at >= a.src - EDGE_S && voice.at < a.src + a.seconds * a.speed + 0.05).map(a => a.start + (Math.max(voice.at, a.src) - a.src) / a.speed);
  return found.length ? found.reduce((x, y) => (Math.abs(y - near) < Math.abs(x - near) ? y : x)) : null;
}
// 哪几条是字幕轨：标了 captions 的；没标、但一句接一句占了片子四成以上的文字轨也算（挪来并去会丢了标记）
export function captionTracks(p) {
  const total = totalFrames(p);
  return p.tracks.filter(t => t.type === 'text' && !t.hidden && (t.role === 'captions' || (t.items.length >= 8 && t.items.reduce((n, c) => n + c.duration, 0) >= total * 0.4)));
}
export const captionItems = p => captionTracks(p).flatMap(t => t.items.filter(c => c.kind === 'text' && c.enabled)).sort((a, b) => a.start - b.start);

// 哪些字幕没跟上声音：drift 是 [{ id, text, late（字幕比声音晚几秒，早是负的；声音剪没了是 null） }]，unknown 是没记过的那几条
export function captionDrift(p) {
  const list = sounding(p), drift = [], unknown = [];
  if (list.length) for (const c of captionItems(p)) {
    if (!c.voice) { unknown.push(c); continue; }
    const at = c.start / p.fps, lead = c.voice.lead || 0, t = nowAt(origin(p, c.voice.media, c.voice.at), at + lead, list), late = t == null ? null : at + lead - t;
    if (late == null || Math.abs(late) > SLACK_S) drift.push({ id: c.id, text: c.props.text ?? c.name, late });
  }
  return { drift, unknown };
}
// 改过工程以后：新出现的、这一步点名改了起点的字幕，照现在的声音重新记；跟着别的一起动的、只动了声音的不记，才看得出没跟上。直接改 p
const CREATES = new Set(['add', 'paste', 'captions', 'splitText', 'split', 'splitAll']), PLACES = new Set(['move', 'trim', 'cut', 'retime']);
export function rememberVoices(p, op, before) {
  if (!CREATES.has(op.type) && !PLACES.has(op.type)) return;
  const named = new Set([...(op.ids || []), ...(op.id ? [op.id] : []), ...(op.type === 'retime' ? op.items.map(x => x.id) : [])]);
  let was = null, list = null;
  for (const t of p.tracks.some(t => t.type === 'text') ? captionTracks(p) : []) for (const c of t.items) {
    was ||= new Map(before.tracks.flatMap(x => x.items).map(x => [x.id, x.start]));
    if (was.has(c.id) && !(named.has(c.id) && (was.get(c.id) !== c.start || op.type === 'retime'))) continue;
    list ||= sounding(p);
    const v = voiceAt(p, c.start, list);
    if (v) c.voice = v; else delete c.voice;
  }
}
