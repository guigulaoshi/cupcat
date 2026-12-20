// 剪辑的快捷键设置：列出每个动作和它的键，点一个键位再按新的组合就换上（别的动作占着这个组合的让出来），可以恢复默认。存在 localStorage 的 vibecut-keys。
import { DEFAULT_KEYS, ACTION_NAMES, keymap, saveKeys, label, comboOf } from './keys.js';

const h = (tag, cls, attrs = {}) => { const el = document.createElement(tag); if (cls) el.className = cls; for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v); return el; };
const MODIFIERS = ['MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'CapsLock', 'Fn'];

// changed(新的键表) 在每次改完以后调
export function openShortcuts(changed) {
  let map = keymap(), recording = null;
  const dialog = h('dialog', '', { id: 'keys-dialog', 'aria-label': '快捷键' }), list = h('div', 'keys-list');
  const title = h('h2'); title.textContent = '快捷键';
  const reset = h('button', 'keys-reset', { type: 'button' }); reset.textContent = '恢复默认';
  const close = h('button', 'keys-close', { type: 'button' }); close.textContent = '完成';
  const draw = () => list.replaceChildren(...Object.entries(ACTION_NAMES).map(([action, name]) => {
    const row = h('div', 'keys-row'), cap = h('button', `keys-cap${recording === action ? ' recording' : ''}`, { type: 'button', 'data-keys': action });
    row.append(Object.assign(h('span'), { textContent: name }), cap);
    cap.textContent = recording === action ? '…' : (map[action] || []).map(label).join('  ');
    cap.addEventListener('click', () => { recording = recording === action ? null : action; draw(); });
    return row;
  }));
  const commit = () => { saveKeys(map); changed(keymap()); draw(); };
  // 重画列表时按钮换掉了，焦点会掉到 body 上，所以在整页上接按键
  const onKey = e => {
    if (!recording) { if (e.code === 'Escape') { e.preventDefault(); finish(); } return; }
    e.preventDefault(); e.stopPropagation();
    if (MODIFIERS.includes(e.code)) return;
    if (e.code === 'Escape' && !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey) { recording = null; draw(); return; }
    const combo = comboOf(e);
    for (const [k, v] of Object.entries(map)) if (k !== recording && v.includes(combo)) map[k] = v.filter(x => x !== combo);
    map[recording] = [combo];
    recording = null;
    commit();
  };
  document.addEventListener('keydown', onKey, true);
  // 关掉就拿走（close 事件是过一会儿才来的，这里当场收拾）
  const finish = () => { document.removeEventListener('keydown', onKey, true); dialog.close(); dialog.remove(); };
  dialog.addEventListener('cancel', e => { e.preventDefault(); if (!recording) finish(); });
  reset.addEventListener('click', () => { map = structuredClone(DEFAULT_KEYS); recording = null; commit(); });
  close.addEventListener('click', finish);
  const foot = h('div', 'keys-foot');
  foot.append(reset, close);
  dialog.append(title, list, foot);
  document.body.append(dialog);
  draw();
  dialog.showModal();
  return dialog;
}
