// 剪辑的快捷键（照剪映的 Final Cut Pro X 那一套，见 engine/web/keys.js）：每个键在无界面的 Chrome 里真按一下，
// 改工程的键，页面里的工程必须和核心库直接做同样操作的结果一模一样；不改工程的键（播放、跳转、选择、缩放）看播放头、选中的和缩放。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME } from './browser.mjs';
import { until } from './until.mjs';
import { editor, sample, expected } from './engine-page.mjs';
import { DEFAULT_KEYS, ACTION_NAMES } from '../../../vibecut/engine/web/keys.js';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';
const A = 'c4', B = 'c5', C = 'c6', T = 'c7';
let ed;
before(async () => { if (!skip) ed = await editor(); });
after(async () => { await ed?.close(); });
const same = async (ops, p = sample()) => assert.equal(await ed.project(), expected(p, ops));
const pick = async (...ids) => { for (const id of ids) await ed.click(await ed.clip(id), 4); };

// 改工程的键：[键, 播放头, 先选中的, 核心库的操作]
const EDITS = [
  ['Delete', 0, [B], [{ type: 'delete', ids: [B] }]],
  ['Backspace', 0, [A, C], [{ type: 'delete', ids: [A, C] }]],
  ['Mod+KeyB', 120, [B], [{ type: 'split', ids: [B], at: 120 }]],
  ['Mod+KeyB', 120, [], [{ type: 'split', ids: [], at: 120 }]],
  ['Mod+Shift+KeyB', 50, [], [{ type: 'splitAll', at: 50 }]],
  ['KeyQ', 120, [B], [{ type: 'cut', side: 'left', ids: [B], at: 120 }]],
  ['KeyQ', 50, [], [{ type: 'cut', side: 'left', at: 50 }]],
  ['KeyW', 120, [], [{ type: 'cut', side: 'right', at: 120 }]],
  ['KeyV', 0, [B, T], [{ type: 'toggleEnabled', ids: [B, T] }]],
  ['Shift+KeyH', 100, [B], [{ type: 'freeze', id: B, at: 100 }]],
  ['Shift+KeyH', 30, [], [{ type: 'freeze', id: A, at: 30 }]],
  ['Ctrl+Shift+KeyS', 0, [A], [{ type: 'detachAudio', id: A }]],
  ['Mod+KeyG', 0, [A, C], [{ type: 'group', ids: [A, C] }]],
  ['KeyP', 0, [], [{ type: 'setting', key: 'magnet', value: false }]],
  ['KeyN', 0, [], [{ type: 'setting', key: 'snap', value: false }]],
  ['Backquote', 0, [], [{ type: 'setting', key: 'link', value: false }]],
  ['Shift+Backquote', 0, [], [{ type: 'setting', key: 'link', value: false }]],
  ['KeyS', 0, [], [{ type: 'setting', key: 'preview', value: true }]],
];
for (const [key, at, sel, ops] of EDITS) {
  test(`剪辑快捷键 ${key}（播放头 ${at}${sel.length ? `，选中 ${sel.join(' ')}` : ''}）等于核心库的 ${ops.map(o => o.type).join('、')}`, { skip }, async () => {
    await ed.open();
    await ed.seek(at);
    await pick(...sel);
    await ed.key(key);
    await same(ops);
    assert.deepEqual(ed.b.errors, []);
  });
}

test('剪辑快捷键：⌘Z 撤销、⇧⌘Z 恢复', { skip }, async () => {
  await ed.open();
  await pick(B);
  await ed.key('Delete');
  await ed.key('Mod+KeyZ');
  await same([]);
  await ed.key('Mod+Shift+KeyZ');
  await same([{ type: 'delete', ids: [B] }]);
});

test('剪辑快捷键：⌃⇧S 分离以后再按一次，还原音频', { skip }, async () => {
  await ed.open();
  await pick(A);
  await ed.key('Ctrl+Shift+KeyS');
  const audio = (await ed.selected())[0];
  await ed.key('Ctrl+Shift+KeyS');
  await same([{ type: 'detachAudio', id: A }, { type: 'restoreAudio', id: audio }]);
});

test('剪辑快捷键：⌘⇧G 解组', { skip }, async () => {
  await ed.open();
  await pick(A, C);
  await ed.key('Mod+KeyG');
  await ed.click(await ed.clip(A));
  await ed.key('Mod+Shift+KeyG');
  await same([{ type: 'group', ids: [A, C] }, { type: 'ungroup', id: A }]);
});

test('剪辑快捷键：⌘C ⌘V 复制粘贴到播放头；⌘X 剪切', { skip }, async () => {
  await ed.open();
  const p = JSON.parse(await ed.project());
  const t = p.tracks.find(x => x.id === 't9').items[0];
  await pick(T);
  await ed.key('Mod+KeyC');
  await ed.seek(150);
  await ed.key('Mod+KeyV');
  const paste = { type: 'paste', items: [{ item: t, track: 't9' }], at: 150 };
  await same([paste]);
  await ed.click(await ed.clip(B));
  await ed.key('Mod+KeyX');
  await ed.seek(0);
  await ed.key('Mod+KeyV');
  const b = p.tracks.find(x => x.id === 't1').items[1];
  await same([paste, { type: 'delete', ids: [B] }, { type: 'paste', items: [{ item: b, track: 't1' }], at: 0 }]);
});

test('剪辑快捷键：⌘A 全选（锁定的轨道不选），Esc 取消选择', { skip }, async () => {
  const p = sample(); p.tracks[0].locked = true;
  await ed.open(p);
  await ed.key('Mod+KeyA');
  assert.deepEqual((await ed.selected()).sort(), ['c4', 'c5', 'c6', 'c8']);
  await ed.key('Escape');
  assert.deepEqual(await ed.selected(), []);
});

test('剪辑快捷键：A、[、] 换工具', { skip }, async () => {
  await ed.open();
  for (const [key, tool] of [['BracketLeft', 'left'], ['BracketRight', 'right'], ['KeyA', 'select']]) {
    await ed.key(key);
    assert.equal(await ed.run('vibecut.tool'), tool);
  }
});

test('剪辑快捷键：← → 走一帧，⇧← ⇧→ 走一秒，↑ ↓ 上一个下一个剪切点，Home End 到头到尾', { skip }, async () => {
  await ed.open();
  const steps = [['ArrowRight', 1], ['Shift+ArrowRight', 31], ['ArrowLeft', 30], ['Shift+ArrowLeft', 0], ['ArrowDown', 90], ['ArrowDown', 150], ['ArrowUp', 90], ['End', 270], ['Home', 0]];
  for (const [key, at] of steps) { await ed.key(key); assert.equal(await ed.playhead(), at, key); }
});

test('剪辑快捷键：⇧M 到下一个标记，⌥⇧M 到上一个', { skip }, async () => {
  const p = sample();
  p.markers.push({ id: 'k90', at: 40, name: '', color: 'RED' }, { id: 'k91', at: 200, name: '', color: 'RED' });
  await ed.open(p);
  await ed.key('Shift+KeyM');
  assert.equal(await ed.playhead(), 40);
  await ed.key('Shift+KeyM');
  assert.equal(await ed.playhead(), 200);
  await ed.key('Alt+Shift+KeyM');
  assert.equal(await ed.playhead(), 40);
});

test('剪辑快捷键：空格播放再按停，L 往前放、J 往回放、K 停', { skip }, async () => {
  await ed.open();
  await ed.key('Space');
  await until(async () => await ed.playhead() > 0, '按空格放起来，播放头往前走');
  await ed.key('Space');
  const a = await ed.playhead();
  assert.ok(a > 0, `播放头 ${a}`);
  assert.equal(await ed.run('vibecut.rate'), 0);
  // 播放头每一画面帧走一步：再过两个画面帧还在原地，就是真停了
  await ed.run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(await ed.playhead(), a);
  await ed.key('KeyL');
  await until(async () => await ed.playhead() > a, 'L 往前放');
  await ed.key('KeyK');
  const b = await ed.playhead();
  assert.ok(b > a);
  await ed.key('KeyJ');
  await until(async () => await ed.playhead() < b, 'J 往回放');
  await ed.key('KeyK');
  assert.ok(await ed.playhead() < b);
});

test('剪辑快捷键：⌘= 放大、⌘- 缩小、⇧Z 整条放进窗口', { skip }, async () => {
  await ed.open();
  const z = await ed.run('vibecut.ppf');
  await ed.key('Mod+Equal');
  assert.ok(await ed.run('vibecut.ppf') > z);
  await ed.key('Mod+Minus');
  await ed.key('Mod+Minus');
  assert.ok(await ed.run('vibecut.ppf') < z);
  await ed.key('Mod+Equal');
  await ed.key('Mod+Equal');
  await ed.key('Mod+Equal');
  await ed.key('Shift+KeyZ');
  const end = await ed.run(`document.querySelector('.tl-row.main .tl-clip:last-child').getBoundingClientRect().right`);
  const width = await ed.run(`document.querySelector('.tl-scroll').getBoundingClientRect().right`);
  assert.equal(await ed.run(`document.querySelector('.tl-scroll').scrollLeft`), 0);
  assert.ok(end <= width && end > width / 2, `${end} ${width}`);
});

test('剪辑快捷键：每个动作都有名字，除了剪映方案里没键的（重选时段）都有键，键不重复', () => {
  assert.deepEqual(Object.keys(ACTION_NAMES).sort(), Object.keys(DEFAULT_KEYS).sort());
  const seen = new Map();
  for (const [name, list] of Object.entries(DEFAULT_KEYS)) {
    assert.ok(list.length || name === 'reselect', name);
    for (const k of list) { assert.ok(!seen.has(k), `${k} 同时是 ${seen.get(k)} 和 ${name}`); seen.set(k, name); }
  }
});

test('剪辑快捷键：localStorage 的 vibecut-keys 改键生效', { skip }, async () => {
  await ed.open();
  await ed.run(`localStorage.setItem('vibecut-keys', JSON.stringify({ cutLeft: ['KeyE'] }))`);
  await ed.open();
  await ed.seek(120);
  await ed.key('KeyQ');
  await same([]);
  await ed.key('KeyE');
  await same([{ type: 'cut', side: 'left', at: 120 }]);
  await ed.run(`localStorage.removeItem('vibecut-keys')`);
});

test('剪辑快捷键：在快捷键设置里把向左裁剪改成 E，Q 让出来；别的动作占着的组合换过来，那个动作就没了这个键；恢复默认', { skip }, async () => {
  await ed.open();
  await ed.clickOn('#toolbar [data-action="keys"]');
  assert.equal(await ed.run(`document.getElementById('keys-dialog').open`), true);
  await ed.clickOn('[data-keys="cutLeft"]');
  await ed.key('KeyE');
  assert.equal(await ed.run(`document.querySelector('[data-keys="cutLeft"]').textContent`), 'E');
  await ed.clickOn('[data-keys="cutRight"]');
  await ed.key('KeyQ');
  assert.equal(await ed.run(`localStorage.getItem('vibecut-keys')`), JSON.stringify({ cutLeft: ['KeyE'], cutRight: ['KeyQ'] }));
  await ed.clickOn('.keys-close');
  assert.equal(await ed.run(`document.getElementById('keys-dialog')`), null);
  await ed.seek(120);
  await ed.key('KeyW');
  await same([]);
  await ed.key('KeyQ');
  await same([{ type: 'cut', side: 'right', at: 120 }]);
  assert.match(await ed.run(`document.querySelector('#toolbar [data-action="cutRight"]').title`), /Q/);
  await ed.clickOn('#toolbar [data-action="keys"]');
  await ed.clickOn('.keys-reset');
  assert.equal(await ed.run(`localStorage.getItem('vibecut-keys')`), null);
  await ed.key('Escape');
  assert.equal(await ed.run(`document.getElementById('keys-dialog')`), null);
});
