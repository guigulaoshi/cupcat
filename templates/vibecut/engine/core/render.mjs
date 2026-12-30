// 剪辑的“每一帧画什么、每一段声音放什么”：预览（浏览器里画布合成）和导出（拼 ffmpeg）都照这里算，所以预览帧和导出帧一样。纯函数。
// 画面：视频轨从下往上叠（主轨最底，上面的视频轨盖住下面的），文字轨再叠在最上面（也是从下往上）；隐藏的轨道、停用的片段不画。贴纸、特效以后加。字怎么画见 web/text.js。
// 位置、缩放、旋转、不透明度、音量界面上不做（由 Agent 写进片段的 props），这里照着画、照着放：props.transform { x, y, scale, rotation }、props.opacity、props.volume、props.fadeIn、props.fadeOut（帧）。
// 声音：主轨和视频轨的原声（分离出去的不算）加音频轨；静音的轨道、停用的片段不放。变速不变调（剪映默认）。
import { end, mainTrack } from './model.mjs';
import { graphicSpec } from './graphics.mjs';
import { clipCovers } from './decor.mjs';

export const DEFAULT_TRANSFORM = { x: 0, y: 0, scale: 1, rotation: 0 };
const VISUAL = new Set(['video', 'image']);

// 视频轨从下往上：主轨，然后主轨上面的视频轨由近到远
export function videoTracksBottomUp(p) {
  const i = p.tracks.indexOf(mainTrack(p));
  return [p.tracks[i], ...p.tracks.slice(0, i).reverse().filter(t => t.type === 'video')];
}

// 片段第 f 帧（时间轴上的帧）用素材的哪一秒
export function sourceSeconds(p, c, f) {
  return (c.in + (c.freeze ? 0 : (f - c.start) * c.speed)) / p.fps;
}

// HTML 动画按多大画由工程和清单定（core/graphics.mjs 的 graphicSpec）
// 片段在画布上的位置：素材按比例整个放进画布（不裁），再按 transform 缩放、挪、转。回中心点、画出来的宽高、转角（度）
export function geometry(p, c) {
  const own = p.media[c.media] || {}, m = own.graphic ? graphicSpec(own.requirements, p) || {} : own, t = { ...DEFAULT_TRANSFORM, ...c.props.transform };
  const mw = m.width || p.width, mh = m.height || p.height, fit = Math.min(p.width / mw, p.height / mh);
  return { cx: p.width / 2 + t.x, cy: p.height / 2 + t.y, width: mw * fit * t.scale, height: mh * fit * t.scale, rotation: t.rotation };
}

// 片段 c 在第 f 帧那一层
const layerOf = (p, c, f) => ({ id: c.id, media: c.media, seconds: sourceSeconds(p, c, f), freeze: !!c.freeze, opacity: c.props.opacity ?? 1, ...geometry(p, c), covers: clipCovers(p, c, f) });

// 第 f 帧要画的几层，从下往上：[{ id, media, seconds, freeze, opacity, ...geometry, covers }]，covers 是这一层上要挡的脸（core/decor.mjs，占画面几成）
export function frameLayers(p, f) {
  const out = [];
  for (const t of videoTracksBottomUp(p)) {
    if (t.hidden) continue;
    for (const c of t.items) {
      if (!c.enabled || !VISUAL.has(c.kind) || !c.media || f < c.start || f >= end(c)) continue;
      out.push(layerOf(p, c, f));
    }
  }
  return out;
}

// 整条要画的片段（导出用），从下往上，同一条轨道按先后
export function videoClips(p) {
  return videoTracksBottomUp(p).filter(t => !t.hidden).flatMap(t => t.items.filter(c => c.enabled && VISUAL.has(c.kind) && c.media));
}

// 淡入淡出（秒）：两样加起来超过片段长时按比例缩，不叠在一起
export function fades(p, c) {
  let a = c.props.fadeIn || 0, b = c.props.fadeOut || 0;
  if (a + b > c.duration) { const k = c.duration / (a + b); a *= k; b *= k; }
  return { fadeIn: a / p.fps, fadeOut: b / p.fps };
}
// 一段声音放到第 t 秒（从片段开头算）时的音量
export function gainAt(a, t) {
  let g = a.volume;
  if (a.fadeIn > 0 && t < a.fadeIn) g *= Math.max(0, t / a.fadeIn);
  if (a.fadeOut > 0 && t > a.seconds - a.fadeOut) g *= Math.max(0, (a.seconds - t) / a.fadeOut);
  return g;
}

// 要放的声音：[{ id, clip（片段编号）, media, start（时间轴上第几秒）, seconds（放多长）, from（素材第几秒起）, speed, volume, fadeIn, fadeOut（秒） }]
export function audioClips(p) {
  const out = [];
  for (const t of p.tracks) {
    if (t.muted || (t.type !== 'video' && t.type !== 'audio')) continue;
    for (const c of t.items) {
      // 视频换过声音（降噪、分离的）就放那一份，编号加 ~sound（预览另开一个元素放它）
      const own = c.kind === 'video' && c.props.sound && p.media[c.props.sound] ? c.props.sound : c.media, m = p.media[own];
      if (!c.enabled || !m?.audio || c.freeze || c.props.audioOff || (c.kind !== 'video' && c.kind !== 'audio')) continue;
      const volume = c.props.volume ?? 1;
      if (!volume) continue;
      out.push({ id: own === c.media ? c.id : `${c.id}~sound`, clip: c.id, media: own, start: c.start / p.fps, seconds: c.duration / p.fps, from: c.in / p.fps, speed: c.speed, volume, ...fades(p, c) });
    }
  }
  return out;
}

// 文字片段从下往上（导出时每段画成一张透明图叠上去）
export function textClips(p) {
  return [...p.tracks].reverse().filter(t => t.type === 'text' && !t.hidden).flatMap(t => t.items.filter(c => c.enabled && c.kind === 'text'));
}
// 第 f 帧要画的文字片段，从下往上
export const frameTexts = (p, f) => textClips(p).filter(c => f >= c.start && f < end(c));

// 整条多长（帧）
export const totalFrames = p => Math.max(0, ...p.tracks.flatMap(t => t.items.map(end)));
