// 剪辑验收用的三个纯色工程（素材是 ffmpeg 生成的纯色加正弦音，不用真素材）：导出测试和预览对导出的测试共用。
// 画幅 270×360、30 帧每秒；每样东西用不同的颜色和音高，抽一帧看颜色、量一段看音高就知道放的是哪个素材的哪一段。
import { pathToFileURL } from 'node:url';
import { solid, picture } from '../../../vibecut/engine/tools/media.mjs';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';

const W = 270, H = 360;
const track = (id, type, extra = {}) => ({ id, type, name: '', locked: false, hidden: false, muted: false, items: [], extra: {}, ...extra });

// 素材：颜色、音高（0 不带声音）、秒数；video: false 的当音频素材用
async function media(p, dir, id, color, hz, seconds, video = true, then) {
  const file = await solid({ dir, color, then, hz, seconds, width: W, height: H, name: `${id}-${color}-${hz}.mp4` });
  p.media[id] = { name: color, url: pathToFileURL(file).href, duration: seconds * p.fps, video, audio: !!hz, width: video ? W : 0, height: video ? H : 0, ...(hz ? { channels: 1 } : {}) };
}

// 一、单轨剪接：主轨 [红 0-1 秒][绿 1-2，从素材第 0.5 秒用起][蓝 2-3]，音高 440、660、880
export async function cuts(dir) {
  const p = createProject({ name: '剪接', width: W, height: H });
  await media(p, dir, 'm1', 'red', 440, 2); await media(p, dir, 'm2', 'green', 660, 2); await media(p, dir, 'm3', 'blue', 880, 2);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 30, media: 'm1' }), makeItem(p, { start: 30, duration: 30, media: 'm2', in: 15 }), makeItem(p, { start: 60, duration: 30, media: 'm3' }));
  return p;
}

// 二、视频轨：主轨蓝 2 秒（880 Hz）；上面视频轨红 0.5-1.5 秒，缩到一半、往右挪 60（Agent 写的 props），轨道静音；再上面一条隐藏的视频轨黄整段盖着
export async function pip(dir) {
  const p = createProject({ name: '视频轨', width: W, height: H });
  await media(p, dir, 'm1', 'blue', 880, 2); await media(p, dir, 'm2', 'red', 440, 2); await media(p, dir, 'm3', 'yellow', 0, 2);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 60, media: 'm1' }));
  const red = track('t2', 'video', { muted: true }), hidden = track('t3', 'video', { hidden: true });
  red.items.push(makeItem(p, { start: 15, duration: 30, media: 'm2', props: { transform: { x: 60, y: 0, scale: .5, rotation: 0 } } }));
  hidden.items.push(makeItem(p, { start: 0, duration: 60, media: 'm3' }));
  p.tracks.unshift(hidden, red);
  return p;
}
// 视频轨红块的中心、主轨露出来的左上角（取色的方块）
export const PIP_CENTER = { x: W / 2 + 60 - 10, y: H / 2 - 10, w: 20, h: 20 };
export const PIP_CORNER = { x: 10, y: 10, w: 20, h: 20 };

// 三、变速、定格、多轨声音：主轨 [0-1 秒，2 倍速，素材前 1 秒绿、后 1 秒青，440 Hz][1-2 定格在素材第 1.5 秒，素材前红后品红]；音频轨 [880 Hz 1-2]
// 不变速的话 0.75 秒还是绿的；定格取错帧的话是红的
export async function speedFreeze(dir) {
  const p = createProject({ name: '变速定格', width: W, height: H });
  await media(p, dir, 'm1', 'green', 440, 2, true, 'cyan'); await media(p, dir, 'm2', 'red', 440, 2, true, 'magenta'); await media(p, dir, 'm3', 'black', 880, 2, false);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 30, media: 'm1', speed: 2 }), makeItem(p, { start: 30, duration: 30, media: 'm2', in: 45, freeze: true }));
  const music = track('t2', 'audio');
  music.items.push(makeItem(p, { kind: 'audio', start: 30, duration: 30, media: 'm3' }));
  p.tracks.push(music);
  return p;
}

// 四、剪切点不在整秒上：主轨 [红 0-7][绿 7-10][蓝 10-23][黄 23-30]（帧）
export async function oddCuts(dir) {
  const p = createProject({ name: '零碎剪切点', width: W, height: H });
  for (const [id, color] of [['m1', 'red'], ['m2', 'green'], ['m3', 'blue'], ['m4', 'yellow']]) await media(p, dir, id, color, 0, 1);
  p.seq = 10;
  for (const [media, a, b] of [['m1', 0, 7], ['m2', 7, 10], ['m3', 10, 23], ['m4', 23, 30]]) p.tracks[0].items.push(makeItem(p, { start: a, duration: b - a, media }));
  return p;
}

// 五、图片：主轨红 1 秒；视频轨一张绿色 png，第 7-23 帧
export async function still(dir) {
  const p = createProject({ name: '图片', width: W, height: H });
  await media(p, dir, 'm1', 'red', 0, 1);
  const file = await picture({ dir, color: 'green', width: W, height: H, name: 'm2-green.png' });
  p.media.m2 = { name: 'green', url: pathToFileURL(file).href, duration: 0, video: true, audio: false, width: W, height: H };
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 30, media: 'm1' }));
  const top = track('t2', 'video');
  top.items.push(makeItem(p, { kind: 'image', start: 7, duration: 16, media: 'm2' }));
  p.tracks.unshift(top);
  return p;
}

// 六、变速落在两帧之间：素材前 1 秒绿、后 1 秒青，1.5 倍速，从第 1 秒前一帧用起
export async function between(dir) {
  const p = createProject({ name: '两帧之间', width: W, height: H });
  await media(p, dir, 'm1', 'green', 0, 2, true, 'cyan');
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 20, media: 'm1', in: 1, speed: 1.5 }));
  return p;
}

// 七、字幕：主轨蓝 2 秒；文字轨 [大家好 10-40][王小明 40-50]（帧）。字幕默认在画面下方，CAPTION 是那一条的取样框
export async function captions(dir) {
  const p = createProject({ name: '字幕', width: W, height: H });
  await media(p, dir, 'm1', 'blue', 0, 2);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 60, media: 'm1' }));
  const words = track('t2', 'text');
  words.items.push(makeItem(p, { kind: 'text', start: 10, duration: 30, props: { text: '大家好' } }), makeItem(p, { kind: 'text', start: 40, duration: 10, props: { text: '王小明' } }));
  p.tracks.unshift(words);
  return p;
}
export const CAPTION = { x: 60, y: 280, w: 150, h: 30 };

// 八、音频当主轨：主轨 [660 Hz 音频 0-1 秒][440 Hz 音频 1-2 秒]（没有画面）；上面一条视频轨，红 0.5-1.5 秒叠在上面
export async function audioMain(dir) {
  const p = createProject({ name: '音频主轨', width: W, height: H });
  await media(p, dir, 'm1', 'black', 660, 2, false); await media(p, dir, 'm2', 'black', 440, 2, false); await media(p, dir, 'm3', 'red', 0, 2);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { kind: 'audio', start: 0, duration: 30, media: 'm1' }), makeItem(p, { kind: 'audio', start: 30, duration: 30, media: 'm2' }));
  const top = track('t2', 'video');
  top.items.push(makeItem(p, { start: 15, duration: 30, media: 'm3' }));
  p.tracks.unshift(top);
  return p;
}

// 九、很多条字幕：主轨蓝 4 秒；文字轨上 30 条「字」，每条 2 帧、中间空 2 帧（第 0、4、8……帧开头）；上面第二条文字轨整段一条「顶」，往上挪 120 像素
export async function manyCaptions(dir) {
  const p = createProject({ name: '很多字幕', width: W, height: H });
  await media(p, dir, 'm1', 'blue', 0, 4);
  p.seq = 100;
  p.tracks[0].items.push(makeItem(p, { start: 0, duration: 120, media: 'm1' }));
  const words = track('t2', 'text'), top = track('t3', 'text');
  for (let i = 0; i < 30; i++) words.items.push(makeItem(p, { kind: 'text', start: i * 4, duration: 2, props: { text: '字字字' } }));
  top.items.push(makeItem(p, { kind: 'text', start: 0, duration: 120, props: { text: '顶顶顶', transform: { y: -120 } } }));
  p.tracks.unshift(top, words);
  return p;
}
export const TOP_CAPTION = { x: 60, y: 160, w: 150, h: 30 };

// 十、音量和淡入淡出：主轨一段 440 Hz 音频 3 秒，音量 0.5，淡入 1 秒、淡出 1 秒（中间一秒是平的）
export async function fades(dir) {
  const p = createProject({ name: '淡入淡出', width: W, height: H });
  await media(p, dir, 'm1', 'black', 440, 3, false);
  p.seq = 10;
  p.tracks[0].items.push(makeItem(p, { kind: 'audio', start: 0, duration: 90, media: 'm1', props: { volume: .5, fadeIn: 30, fadeOut: 30 } }));
  return p;
}
