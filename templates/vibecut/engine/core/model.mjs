// 剪辑的工程在内存里的样子，和造工程、取片段的几个小帮手。纯函数、不碰文件，浏览器和 Node 都能用。
//
// 时间一律是整数帧，按工程的帧率（fps）算；片段在时间轴上占 [start, start + duration)。
// 存盘时转成 OTIO（见 otio.mjs），这里的样子只是方便剪：每个片段直接记它在时间轴上从哪开始，不靠空隙（Gap）排出来。
//
// 工程：{ version, name, fps, width, height, seq, settings, media, markers, groups, tracks, plugins, extra }
//   settings：magnet 主轨磁吸、snap 自动吸附、link 联动、preview 预览轴（剪映的 P、N、~、S 四个开关）；
//     linkTypes 联动开着时哪几类副轨片段跟着主轨（text、sticker、effect、audio、video 视频轨），剪映的「联动设置」
//   media：素材，{ 编号: { name, url, duration（帧）, start?（素材自带的起始时间码，帧）, video, audio, width, height } }
//     插件做出来的素材另记 made（哪个插件）、from（从哪个素材做的）、offset（从那个素材第几帧做起，整条做的是 0）、label（「降噪」这样的叫法）；
//     hash 是文件内容的 sha256（加素材时算，同样内容的不加第二个）
//     graphic: true 是 HTML 动画（engine/GRAPHICS.md）：url 是工程目录里的清单地址，没有固定长度，requirements 抄自清单的 renderRequirements；片段的 props.data、props.schedule 是给它的参数和动作安排，in 可以不是整数
//     faces、attach：贴在原片上的修饰，人脸轨迹、图片和动画（core/decor.mjs、engine/DECOR.md）；noFaces 是说过不用找脸；decorLost 是读进来时发现挡脸的记录丢了
//     was：挪过画面位置的（防抖）从哪条原片的第几帧做的 { url, in }
//   people：画面里的人 { p1: { name, cover } }，怎么挡（core/decor.mjs）
//   markers：时间轴上的标记 [{ id, at, name, color, extra? }]（extra 是别的软件写的备注和区间长度）
//   groups：组合 [{ id, items: [片段编号] }]
//   tracks：从上到下（跟界面一样），每条 { id, type, role?, name, locked, hidden, muted, items, extra }
//     type：video（主轨和视频轨）、audio、text、sticker、effect；role: 'main' 是主轨，有且只有一条；文字轨带 role: 'captions' 的是字幕轨（成片的字幕，钉在画面下方），
//     不带的是文字轨（画面上摆的字，能在播放器里拖着挪位置）
//   plugins：插件自己的数据，{ 插件编号: 任意 JSON }，只有那个插件能写（core/plugins.mjs 的 applyPatch 把关）；插件没了数据留着
//   extra：读进来时不认识的东西，存盘时原样写回
// 片段：{ id, kind, name, start, duration, media?, in, speed, freeze?, enabled, props, link?, markers, extra }
//   kind：video、audio、image、text、sticker、effect；in 是从素材第几帧开始用（从素材开头算，不含时间码）；speed 常速变速的倍数
//   freeze：定格（这一段一直是素材第 in 帧）；props：位置、缩放、不透明度、音量、文字和样式这些，键名不限；
//   link：联动，{ to: 主轨片段编号, offset: 起点比那段晚多少帧 }，只有副轨上的片段有；markers：片段上的标记 [{ id, at（相对片段起点）, name, color }]

// 第 2 版多了 HTML 动画，第 3 版多了贴在原片上的修饰（挡脸）；没用到的工程照旧写低的版本，旧程序还能开。
// 用了挡脸的旧程序必须打不开：它不认识，会把脸放出来
export const SCHEMA_VERSION = 3;
export const TRACK_TYPES = ['text', 'sticker', 'effect', 'video', 'audio'];
export const ITEM_KINDS = ['video', 'audio', 'image', 'text', 'sticker', 'effect'];
// 片段能放进哪种轨道
export const FITS = { video: 'video', image: 'video', audio: 'audio', text: 'text', sticker: 'sticker', effect: 'effect' };
// 这种片段放不放得进这条轨道。主轨除了视频、图片也收音频：音频当主轨时就是一段没有画面的视频，上面各轨的画面叠在它上面、跟着它走
export const fits = (kind, track) => FITS[kind] === track.type || (track.role === 'main' && kind === 'audio');

// autoSize：没人定过画幅（页面自己建的空工程）；第一段画面进来时画幅跟它走，只跟这一次
export function createProject({ name = '未命名', fps = 30, width = 1080, height = 1440, autoSize = false } = {}) {
  return {
    version: SCHEMA_VERSION, name, fps, width, height, seq: 1,
    settings: { magnet: true, snap: true, link: true, preview: false, linkTypes: ['text', 'sticker', 'effect'], ...(autoSize ? { autoSize: true } : {}) },
    media: {}, markers: [], groups: [], plugins: {},
    tracks: [{ id: 't1', type: 'video', role: 'main', name: '', locked: false, hidden: false, muted: false, items: [], extra: {} }],
    extra: {},
  };
}

// 剪的人做了不成立的操作（放不进、锁定了、没有这一段）：界面上提示一下就行，不是程序的毛病
export class EditError extends Error {}
// 轨道从上到下的分组次序：文字、贴纸、特效、视频轨、主轨、音频
export const RANK = { text: 0, sticker: 1, effect: 2, video: 3, main: 4, audio: 5 };
export const rankOf = t => t.role === 'main' ? RANK.main : RANK[t.type];

// 工程里只有纯 JSON 的东西，走 JSON 复制比 structuredClone 快好几倍
export const clone = value => value === undefined ? value : JSON.parse(JSON.stringify(value));
// 新编号：前缀加工程里的流水号，同一个工程做同样的操作得到同样的编号（界面和核心库的结果才比得上）
export function newId(p, prefix) { return `${prefix}${++p.seq}`; }
export const end = item => item.start + item.duration;
// 片段上的节拍（props.beats 记的是素材第几帧，跟着素材走）换成片段里第几帧：只回落在片段里的，定格的没有
export function beatsIn(c) {
  if (c.freeze || !Array.isArray(c.props?.beats)) return [];
  const out = new Set();
  for (const b of c.props.beats) { const k = Math.round((b - c.in) / c.speed); if (k >= 0 && k < c.duration) out.add(k); }
  return [...out].sort((a, b) => a - b);
}
export const mainTrack = p => p.tracks.find(t => t.role === 'main');
export function findItem(p, id) {
  for (const track of p.tracks) { const item = track.items.find(x => x.id === id); if (item) return { track, item }; }
  return null;
}
export const allItems = p => p.tracks.flatMap(t => t.items);
export const sortItems = track => track.items.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id, 'en'));
// 秒和帧互换（按工程帧率，四舍五入到整帧）
export const frames = (p, seconds) => Math.round(seconds * p.fps);
export const seconds = (p, f) => f / p.fps;

// 素材的版本：一个原片和从它做出来的（降噪、抠像……）都算它的版本。素材栏只露原片，片段在「属性」里换用哪个版本。
// 原片：顺着 from 往上找到头（from 指的素材不在表里了就到这儿为止）
export function rootOf(p, id) {
  const seen = new Set();
  while (p.media[id]?.from && p.media[p.media[id].from] && !seen.has(id)) { seen.add(id); id = p.media[id].from; }
  return id;
}
// 这个素材的第 0 帧是原片的第几帧
export function offsetOf(p, id) {
  const seen = new Set();
  let k = 0;
  while (p.media[id]?.from && p.media[p.media[id].from] && !seen.has(id)) { seen.add(id); k += p.media[id].offset || 0; id = p.media[id].from; }
  return k;
}
// 同一个原片的所有版本，原片在最前
export function versionsOf(p, id) {
  const root = rootOf(p, id);
  return [root, ...Object.keys(p.media).filter(k => k !== root && rootOf(p, k) === root)];
}

export function makeItem(p, { kind = 'video', name = '', start = 0, duration, media = null, in: from = 0, speed = 1, freeze = false, enabled = true, props = {}, link = null, markers = [], extra = {}, id } = {}) {
  if (!Number.isInteger(duration) || duration <= 0) throw new EditError('片段要有长度');
  return { id: id || newId(p, 'c'), kind, name, start, duration, ...(media ? { media } : {}), in: from, speed, ...(freeze ? { freeze: true } : {}), enabled, props, ...(link ? { link } : {}), markers, extra };
}
