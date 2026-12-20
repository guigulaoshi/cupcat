// 剪辑的快捷键：照剪映「Final Cut Pro X」那一套。动作名对一串按键，按键按键盘上的位置认（e.code），输入法、中英文都不影响。
// 写法：Mod 是 ⌘，Shift、Alt（⌥）、Ctrl 照写，最后是 e.code（KeyB、Space、ArrowLeft、BracketLeft……）。
// 想改就在 localStorage 的 vibecut-keys 里放 { 动作: ['Mod+KeyB'] }，盖掉这里同名的那一项。
export const DEFAULT_KEYS = {
  play: ['Space'],
  playForward: ['KeyL'],
  playBackward: ['KeyJ'],
  stop: ['KeyK'],
  frameBack: ['ArrowLeft'],
  frameForward: ['ArrowRight'],
  secondBack: ['Shift+ArrowLeft'],
  secondForward: ['Shift+ArrowRight'],
  prevCut: ['ArrowUp'],
  nextCut: ['ArrowDown'],
  home: ['Home'],
  end: ['End'],
  delete: ['Delete', 'Backspace'],
  undo: ['Mod+KeyZ'],
  redo: ['Mod+Shift+KeyZ'],
  split: ['Mod+KeyB'],
  splitAll: ['Mod+Shift+KeyB'],
  cutLeft: ['KeyQ'],
  cutRight: ['KeyW'],
  toolSelect: ['KeyA'],
  toolLeft: ['BracketLeft'],
  toolRight: ['BracketRight'],
  magnet: ['KeyP'],
  snap: ['KeyN'],
  link: ['Backquote', 'Shift+Backquote'],
  preview: ['KeyS'],
  zoomIn: ['Mod+Equal'],
  zoomOut: ['Mod+Minus'],
  zoomFit: ['Shift+KeyZ'],
  toggleEnabled: ['KeyV'],
  nextMarker: ['Shift+KeyM'],
  prevMarker: ['Alt+Shift+KeyM'],
  group: ['Mod+KeyG'],
  ungroup: ['Mod+Shift+KeyG'],
  copy: ['Mod+KeyC'],
  cut: ['Mod+KeyX'],
  paste: ['Mod+KeyV'],
  selectAll: ['Mod+KeyA'],
  deselect: ['Escape'],
  freeze: ['Shift+KeyH'],
  detachAudio: ['Ctrl+Shift+KeyS'],
  // 剪映的方案里没有键，要用自己在快捷键设置里配
  reselect: []
};

// 合上用户改过的
export function keymap() {
  let mine = {};
  try { mine = JSON.parse(localStorage.getItem('vibecut-keys') || '{}') || {}; } catch { mine = {}; }
  return { ...DEFAULT_KEYS, ...Object.fromEntries(Object.entries(mine).filter(([k, v]) => Object.hasOwn(DEFAULT_KEYS, k) && Array.isArray(v))) };
}

// 这一下按键写成上面的写法
export function comboOf(e) {
  return [e.metaKey && 'Mod', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code].filter(Boolean).join('+');
}

// 按键对上哪个动作（对不上回 null）
export function actionOf(map, e) {
  const combo = comboOf(e);
  for (const [name, list] of Object.entries(map)) if (list.includes(combo)) return name;
  return null;
}

// 快捷键设置里每个动作叫什么（顺序就是列表的顺序）
export const ACTION_NAMES = {
  play: '播放、暂停', playForward: '往前播放', playBackward: '往回播放', stop: '停止',
  frameBack: '上一帧', frameForward: '下一帧', secondBack: '后退一秒', secondForward: '前进一秒',
  prevCut: '上一个剪切点', nextCut: '下一个剪切点', home: '到开头', end: '到结尾',
  toolSelect: '选择工具', toolLeft: '向左全选', toolRight: '向右全选',
  split: '分割', splitAll: '全部分割', cutLeft: '向左裁剪', cutRight: '向右裁剪', delete: '删除',
  undo: '撤销', redo: '恢复', copy: '复制', cut: '剪切', paste: '粘贴', selectAll: '全选', deselect: '取消选择',
  toggleEnabled: '启用、停用片段', freeze: '定格', detachAudio: '分离、还原音频', group: '新建组合', ungroup: '解除组合',
  nextMarker: '下一个标记', prevMarker: '上一个标记',
  magnet: '主轨磁吸', snap: '自动吸附', link: '联动', preview: '预览轴', zoomIn: '放大', zoomOut: '缩小', zoomFit: '适应屏幕',
  reselect: '重选时段'
};

// 存用户改过的：只存跟默认不一样的那几项
export function saveKeys(map) {
  const mine = Object.fromEntries(Object.entries(map).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(DEFAULT_KEYS[k])));
  try { if (Object.keys(mine).length) localStorage.setItem('vibecut-keys', JSON.stringify(mine)); else localStorage.removeItem('vibecut-keys'); } catch { /* 存不下就只这一次有效 */ }
}

// 一串按键写成给人看的样子：⌘⇧B
export function label(combo) {
  const parts = combo.split('+'), code = parts.pop();
  // 苹果的写法次序：⌃⌥⇧⌘
  const mods = ['Ctrl', 'Alt', 'Shift', 'Mod'].filter(m => parts.includes(m)).map(m => ({ Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' })[m]).join('');
  const SHOW = { Space: '空格', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', BracketLeft: '[', BracketRight: ']', Backquote: '`', Equal: '=', Minus: '-', Delete: '⌦', Backspace: '⌫', Escape: 'Esc', Home: 'Home', End: 'End' };
  return mods + (SHOW[code] || code.replace(/^Key|^Digit/, ''));
}
