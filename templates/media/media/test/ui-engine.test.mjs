// 剪辑的界面（鼠标）：在无界面的 Chrome 里真点、真拖，做完以后页面里的工程必须和核心库直接做同样操作的结果一模一样。
// 示例工程见 engine-page.mjs：文字轨 [字 c7 20-80]；主轨 [A c4 0-90][B c5 90-150][C c6 150-270]；音频轨 [乐 c8 0-270]。每帧 4 像素。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHROME } from './browser.mjs';
import { until } from './until.mjs';
import { editor, sample, expected, loaded, ZOOM } from './engine-page.mjs';
import { makeItem } from '../../../vibecut/engine/core/model.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';
const A = 'c4', B = 'c5', C = 'c6', T = 'c7', MUSIC = 'c8';
let ed;
before(async () => { if (!skip) ed = await editor(); });
after(async () => { await ed?.close(); });
const same = async (ops, p = sample()) => assert.equal(await ed.project(), expected(p, ops));

test('剪辑：页面画出各轨片段，片段的位置和长度按帧和缩放算', { skip }, async () => {
  await ed.open();
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tl-row.main .tl-clip')].map(e => e.textContent)`), ['A', 'B', 'C']);
  const b = await ed.clip(B);
  assert.equal(Math.round(b.right - b.left), 60 * ZOOM);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tl-row')].map(r => r.dataset.track)`), ['t9', 't1', 't8']);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：点中片段选中，按 Delete 删掉（磁吸的主轨挨紧）', { skip }, async () => {
  await ed.open();
  await ed.click(await ed.clip(B));
  assert.deepEqual(await ed.selected(), [B]);
  await ed.key('Delete');
  await same([{ type: 'delete', ids: [B] }]);
});

test('剪辑：⌘ 点再加选一段；点空处取消选择、播放头到那里', { skip }, async () => {
  await ed.open();
  await ed.click(await ed.clip(A));
  await ed.click(await ed.clip(C), 4);
  assert.deepEqual(await ed.selected(), [A, C]);
  await ed.click(await ed.clip(C), 4);
  assert.deepEqual(await ed.selected(), [A]);
  await ed.click(await ed.lane('t9', 200));
  assert.deepEqual(await ed.selected(), []);
  assert.equal(await ed.playhead(), 200);
});

test('剪辑：在刻度上点和拖，播放头跟着走', { skip }, async () => {
  await ed.open();
  const r = await ed.rect('.tl-ruler'), x = f => ed.run(`vibecut.frameX(${f})`);
  await ed.click({ x: await x(120), y: r.y });
  assert.equal(await ed.playhead(), 120);
  await ed.drag({ x: await x(120), y: r.y }, { x: await x(40), y: r.y });
  assert.equal(await ed.playhead(), 40);
});

test('剪辑：框选碰到的片段都选中，再删', { skip }, async () => {
  await ed.open();
  await ed.drag(await ed.lane('t9', 85), await ed.clip(B, 100));
  assert.deepEqual((await ed.selected()).sort(), [A, B].sort());
  const ids = await ed.selected();
  await ed.key('Backspace');
  await same([{ type: 'delete', ids }]);
});

test('剪辑：磁吸开着，主轨的 C 拖到 A 的前半松手，插到最前面', { skip }, async () => {
  await ed.open();
  await ed.drag(await ed.clip(C), await ed.clip(A, 10));
  await same([{ type: 'move', ids: [C], track: 't1', at: 0 }]);
});

test('剪辑：磁吸开着，A 拖到 C 的后半松手，排到最后', { skip }, async () => {
  await ed.open();
  await ed.drag(await ed.clip(A), await ed.clip(C, 250));
  await same([{ type: 'move', ids: [A], track: 't1', at: 180 }]);
});

test('剪辑：副轨上的字往右拖 40 帧（离吸附点远，不吸）', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(T);
  await ed.drag(a, { x: a.x + 40 * ZOOM, y: a.y });
  await same([{ type: 'move', ids: [T], track: 't9', at: 60 }]);
});

test('剪辑：拖到离片段边 1 帧的地方吸上去；按着 ⌘ 拖不吸', { skip }, async () => {
  await ed.open();
  let a = await ed.clip(T);
  await ed.drag(a, { x: a.x + 69 * ZOOM, y: a.y });
  await same([{ type: 'move', ids: [T], track: 't9', at: 90 }]);
  await ed.open();
  a = await ed.clip(T);
  await ed.drag(a, { x: a.x + 69 * ZOOM, y: a.y }, { modifiers: 4 });
  await same([{ type: 'move', ids: [T], track: 't9', at: 89 }]);
});

test('剪辑：拖着有吸附线，松手就没了', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(T);
  await ed.b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
  for (const k of [20, 50, 69]) await ed.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + k * ZOOM, y: a.y, button: 'left', buttons: 1 });
  assert.equal(await ed.run(`document.querySelector('.tl-guide').hidden`), false);
  await ed.b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a.x + 69 * ZOOM, y: a.y, button: 'left', buttons: 0, clickCount: 1 });
  assert.equal(await ed.run(`document.querySelector('.tl-guide').hidden`), true);
});

test('剪辑：主轨片段拖到所有轨道上面，新建一条视频轨', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(A), top = await ed.rect('.tl-row');
  await ed.drag(a, { x: a.x, y: top.top - 12 });
  await same([{ type: 'move', ids: [A], newTrack: { type: 'video' }, at: 0 }]);
});

test('剪辑：主轨片段往上拖到文字轨上松手，也是新建一条视频轨（叠在主轨上面）；音频拖到文字轨上不动', { skip }, async () => {
  await ed.open();
  const b = await ed.clip(B), words = await ed.rect('.tl-row.text');
  await ed.drag(b, { x: b.x, y: words.y });
  const ops = [{ type: 'move', ids: [B], newTrack: { type: 'video' }, at: 90 }];
  await same(ops);
  assert.deepEqual(await ed.run(`vibecut.project.tracks.map(t => t.type + (t.role ? ':' + t.role : ''))`), ['text', 'video', 'video:main', 'audio']);
  const m = await ed.clip(MUSIC);
  await ed.drag(m, { x: m.x, y: (await ed.rect('.tl-row.text')).y });
  await same(ops);
});

test('剪辑：松手会新建一条轨道时，在它要插进去的地方显示一条横线，松手就收起；新轨道头上写「视频」，能有好几条', { skip }, async () => {
  await ed.open();
  const line = () => ed.run(`(() => { const e = document.querySelector('.tl-insert'), r = e.getBoundingClientRect(); return e.hidden ? null : r.top + r.height / 2; })()`);
  const heads = () => ed.run(`[...document.querySelectorAll('.tl-row .tl-type')].map(e => e.textContent)`);
  assert.equal(await line(), null);
  // 在自己那条轨道上挪，不新建轨道，没有横线
  const t = await ed.clip(T);
  assert.equal(await ed.drag(t, { x: t.x + 40 * ZOOM, y: t.y }, { held: line }), null);
  // 主轨片段拖到文字轨上：新的视频轨开在文字轨和主轨中间，横线画在主轨的上沿
  const b = await ed.clip(B), main = await ed.rect('.tl-row.main');
  const seen = await ed.drag(b, { x: b.x, y: (await ed.rect('.tl-row.text')).y }, { held: line });
  assert.ok(Math.abs(seen - main.top) <= 1, `横线在 ${seen}，主轨上沿在 ${main.top}`);
  assert.equal(await line(), null);
  assert.deepEqual(await heads(), ['文字', '视频', '主轨', '音频']);
  // 再拖一段到所有轨道上面：第二条视频轨开在第一条上面，横线画在第一条视频轨的上沿
  const c = await ed.clip(C), rows = await ed.run(`[...document.querySelectorAll('.tl-row')].map(r => r.getBoundingClientRect().top)`);
  const again = await ed.drag(c, { x: c.x, y: rows[0] - 12 }, { held: line });
  assert.ok(Math.abs(again - rows[1]) <= 1, `横线在 ${again}，第一条视频轨上沿在 ${rows[1]}`);
  assert.deepEqual(await heads(), ['文字', '视频', '视频', '主轨', '音频']);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：音频素材拖到主轨上就进主轨；叠在它上面的视频跟着它——主轨两段音频换了先后，画面跟着换', { skip }, async () => {
  const p = sample();
  p.media.m3.duration = 120;
  p.tracks = p.tracks.filter(t => t.role === 'main');
  p.tracks[0].items = [];
  await ed.open(p);
  const song = { kind: 'audio', name: '音乐', duration: 120, media: 'm3' };
  await ed.drag(await ed.rect('[data-media="m3"]'), await ed.lane('t1', 0), { steps: 12 });
  await ed.drag(await ed.rect('[data-media="m3"]'), await ed.lane('t1', 200), { steps: 12 });
  const ops = [{ type: 'add', item: song, track: 't1', at: 0 }, { type: 'add', item: song, track: 't1', at: 120 }];
  await same(ops, p);
  const [first, second] = await ed.run(`vibecut.project.tracks[0].items.map(c => c.id)`);
  // 一段视频拖到所有轨道上面、第二段音频的头上：新开一条视频轨，叠在音频上面
  const top = (await ed.rect('.tl-row')).top;
  await ed.drag(await ed.rect('[data-media="m2"]'), { x: await ed.run(`vibecut.frameX(130)`), y: top - 12 }, { steps: 12 });
  ops.push({ type: 'add', item: { kind: 'video', name: '空镜', duration: 600, media: 'm2' }, newTrack: { type: 'video' }, at: 130 });
  await same(ops, p);
  assert.deepEqual(await ed.run(`vibecut.project.tracks.map(t => t.type + (t.role ? ':' + t.role : ''))`), ['video', 'video:main']);
  const picture = () => ed.run(`vibecut.project.tracks[0].items[0].start`);
  assert.equal(await picture(), 130);
  // 第二段音频拖到最前面：它上面的画面跟到前面
  await ed.drag(await ed.clip(second), await ed.clip(first, 10));
  ops.push({ type: 'move', ids: [second], track: 't1', at: 0 });
  await same(ops, p);
  assert.equal(await picture(), 10);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：磁吸关着，主轨的 C 拖到压着 B 的地方，挪到主轨上面新建的视频轨', { skip }, async () => {
  const p = sample(); p.settings.magnet = false;
  await ed.open(p);
  const c = await ed.clip(C);
  await ed.drag(c, { x: c.x - 30 * ZOOM, y: c.y }, { modifiers: 4 });
  await same([{ type: 'move', ids: [C], track: 't1', at: 120 }], p);
});

test('剪辑：拖 B 的右边往里 30 帧是裁尾；拖字的左边往右 10 帧是裁头', { skip }, async () => {
  await ed.open();
  const b = await ed.clip(B);
  await ed.click(b);
  await ed.drag({ x: b.right - 6, y: b.y }, { x: b.right - 6 - 30 * ZOOM, y: b.y });
  await same([{ type: 'trim', id: B, edge: 'end', delta: 30 }]);
  await ed.open();
  const t = await ed.clip(T);
  await ed.drag({ x: t.left + 2, y: t.y }, { x: t.left + 2 + 10 * ZOOM, y: t.y }, { modifiers: 4 });
  await same([{ type: 'trim', id: T, edge: 'start', delta: 10 }]);
});

test('剪辑：向左全选、向右全选工具点在第 100 帧，选中左边、右边的全部片段', { skip }, async () => {
  await ed.open();
  await ed.key('BracketLeft');
  await ed.click(await ed.lane('t9', 100));
  assert.deepEqual((await ed.selected()).sort(), (await ed.run('vibecut.leftOf(100)')).sort());
  await ed.key('BracketRight');
  await ed.click(await ed.lane('t9', 100));
  assert.deepEqual((await ed.selected()).sort(), (await ed.run('vibecut.rightOf(100)')).sort());
  await ed.key('KeyA');
  assert.equal(await ed.run('vibecut.tool'), 'select');
});

test('剪辑：工具菜单里只有选择、向左全选、向右全选（没有分割工具），点了换过去；B 不换工具', { skip }, async () => {
  await ed.open();
  await ed.clickOn('#toolbar [data-action="tool"]');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tb-menu [data-tool]')].map(e => e.dataset.tool)`), ['select', 'left', 'right']);
  await ed.clickOn('[data-tool="left"]');
  assert.equal(await ed.run('vibecut.tool'), 'left');
  assert.equal(await ed.run(`document.querySelector('.tb-menu').hidden`), true);
  await ed.key('KeyA');
  await ed.key('KeyB');
  assert.equal(await ed.run('vibecut.tool'), 'select');
});

test('剪辑：工具条按钮——分割、向左裁剪、向右裁剪、删除、定格、撤销、恢复', { skip }, async () => {
  const cases = [
    ['split', 120, [B], [{ type: 'split', ids: [B], at: 120 }]],
    ['cutLeft', 120, [B], [{ type: 'cut', side: 'left', ids: [B], at: 120 }]],
    ['cutRight', 120, [], [{ type: 'cut', side: 'right', at: 120 }]],
    ['delete', 0, [C], [{ type: 'delete', ids: [C] }]],
    ['freeze', 100, [B], [{ type: 'freeze', id: B, at: 100 }]],
  ];
  for (const [action, at, sel, ops] of cases) {
    await ed.open();
    await ed.seek(at);
    for (const id of sel) await ed.click(await ed.clip(id), 4);
    await ed.clickOn(`#toolbar [data-action="${action}"]`);
    await same(ops);
  }
  await ed.clickOn('#toolbar [data-action="undo"]');
  await same([]);
  await ed.clickOn('#toolbar [data-action="redo"]');
  await same([{ type: 'freeze', id: B, at: 100 }]);
  // 没有添加标记的按钮，M 也不加标记（标记由 Agent 加）
  assert.equal(await ed.run(`document.querySelector('#toolbar [data-action="marker"]')`), null);
  await ed.key('KeyM');
  await same([{ type: 'freeze', id: B, at: 100 }]);
});

test('剪辑：工具条的四个开关和联动设置', { skip }, async () => {
  await ed.open();
  for (const key of ['magnet', 'snap', 'link', 'preview']) await ed.clickOn(`#toolbar [data-action="${key}"]`);
  assert.equal(await ed.run(`document.querySelector('#toolbar [data-action="magnet"]').getAttribute('aria-pressed')`), 'false');
  await ed.clickOn('#toolbar [data-action="linkTypes"]');
  await ed.clickOn('[data-link-type="audio"]');
  await same([...['magnet', 'snap', 'link', 'preview'].map(key => ({ type: 'setting', key, value: !sample().settings[key] })), { type: 'linkTypes', value: ['text', 'sticker', 'effect', 'audio'] }]);
});

test('剪辑：左侧轨道头默认完全隐藏给时间轴腾空间，工具栏按钮展开/收起并记住', { skip }, async () => {
  await ed.open();
  const headW = () => ed.run(`document.querySelector('.tl-head').getBoundingClientRect().width`);
  const shown = () => ed.run(`[...document.querySelectorAll('.tl-flag')].filter(b => b.offsetParent).map(b => b.closest('.tl-row').dataset.track + ':' + b.dataset.flag).join()`);
  assert.equal(await headW(), 0, '平时整列轨道头完全隐藏');
  assert.equal(await shown(), '', '平时轨道开关不露');
  await ed.clickOn('.tl-flags-toggle');
  assert.equal(await headW(), 132, '点开后整列轨道头展开');
  for (const f of ['t9:locked', 't1:hidden', 't8:muted']) assert.ok((await shown()).split(',').includes(f), `点了放出来：${f}`);
  await ed.clickOn('.tl-row[data-track="t9"] [data-flag="locked"]');
  await ed.clickOn('.tl-row[data-track="t1"] [data-flag="hidden"]');
  await ed.clickOn('.tl-row[data-track="t8"] [data-flag="muted"]');
  await same([{ type: 'trackFlag', id: 't9', key: 'locked' }, { type: 'trackFlag', id: 't1', key: 'hidden' }, { type: 'trackFlag', id: 't8', key: 'muted' }]);
  assert.equal(await ed.run(`document.querySelector('.tl-row[data-track="t9"]').classList.contains('locked')`), true);
  // 锁定的轨道上的片段拖不动
  const t = await ed.clip(T);
  await ed.drag(t, { x: t.x + 40 * ZOOM, y: t.y });
  await same([{ type: 'trackFlag', id: 't9', key: 'locked' }, { type: 'trackFlag', id: 't1', key: 'hidden' }, { type: 'trackFlag', id: 't8', key: 'muted' }]);
  await ed.open();
  assert.equal(await headW(), 132, '重新打开还是展开的');
  await ed.clickOn('.tl-flags-toggle');
  assert.equal(await headW(), 0, '收起后整列轨道头再次完全隐藏');
  await ed.open();
  assert.equal(await headW(), 0, '收起也记得');
});

test('剪辑：上面左边播放器、右边侧栏，侧栏分素材、字幕、属性、发布四页，一次只露一页', { skip }, async () => {
  await ed.open();
  assert.ok(await ed.run(`document.getElementById('player').getBoundingClientRect().right <= document.getElementById('side').getBoundingClientRect().left`), '播放器在左、侧栏在右');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#side-tabs button:not([hidden])')].map(b => b.textContent)`), ['素材', '字幕', '属性', '发布']);
  const open = () => ed.run(`[...document.querySelectorAll('#side > [data-pane]')].filter(e => !e.hidden).map(e => e.dataset.pane)`);
  assert.deepEqual(await open(), ['media']);
  await ed.clickOn('#side-tabs [data-tab="publish"]');
  assert.deepEqual(await open(), ['publish']);
  await ed.clickOn('#side-tabs [data-tab="media"]');
  assert.deepEqual(await open(), ['media']);
});

test('剪辑：右上角两个图标一键切换三栏（左素材/发布、中预览、右字幕/属性）与两栏布局并记住选择', { skip }, async () => {
  await ed.open();
  assert.equal(await ed.run(`document.body.dataset.layout`), 'two');
  assert.equal(await ed.run(`document.getElementById('left-pane').hidden`), true);
  await ed.clickOn('#layout-switch [data-layout="three"]');
  assert.equal(await ed.run(`document.body.dataset.layout`), 'three');
  assert.equal(await ed.run(`document.getElementById('left-pane').hidden`), false);
  const pos = await ed.run(`(() => {
    const L = document.getElementById('left-pane').getBoundingClientRect();
    const P = document.getElementById('player').getBoundingClientRect();
    const R = document.getElementById('side').getBoundingClientRect();
    return { lRight: L.right, pLeft: P.left, pRight: P.right, rLeft: R.left };
  })()`);
  assert.ok(pos.lRight <= pos.pLeft && pos.pRight <= pos.rLeft, '三栏顺序为左栏、中央预览、右栏');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#left-pane > [data-pane]')].filter(e => !e.hidden).map(e => e.dataset.pane)`), ['media']);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#side > [data-pane]')].filter(e => !e.hidden).map(e => e.dataset.pane)`), ['subs']);
  // 左栏切发布、右栏切属性互不干扰
  await ed.clickOn('#left-tabs [data-tab="publish"]');
  await ed.clickOn('#side-tabs [data-tab="props"]');
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#left-pane > [data-pane]')].filter(e => !e.hidden).map(e => e.dataset.pane)`), ['publish']);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#side > [data-pane]')].filter(e => !e.hidden).map(e => e.dataset.pane)`), ['props']);
  // 重开后记住三栏布局
  await ed.open();
  assert.equal(await ed.run(`document.body.dataset.layout`), 'three');
  // 点回两栏布局，素材与发布完整回到右侧栏
  await ed.clickOn('#layout-switch [data-layout="two"]');
  assert.equal(await ed.run(`document.body.dataset.layout`), 'two');
  assert.equal(await ed.run(`document.getElementById('left-pane').hidden`), true);
  assert.equal(await ed.run(`document.getElementById('media-list').parentElement.id`), 'side');
  // 模拟两栏曾拖出很宽的 --side（600px），反复切换三栏/两栏后右上角切换按钮仍完整留在视口内不被裁切
  await ed.run(`localStorage.setItem('vibecut.side', '600'); localStorage.setItem('vibecut.left3', '500'); localStorage.setItem('vibecut.side3', '500');`);
  await ed.open();
  for (const mode of ['three', 'two', 'three', 'two']) {
    await ed.clickOn(`#layout-switch [data-layout="${mode}"]`);
    const box = await ed.run(`(() => { const r = document.getElementById('layout-switch').getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, vw: window.innerWidth }; })()`);
    assert.ok(box.width > 40 && box.right <= box.vw + 1, `${mode} 模式下右上角布局切换图标应在视口内可见：${JSON.stringify(box)}`);
  }
  await ed.run(`localStorage.removeItem('vibecut.side'); localStorage.removeItem('vibecut.left3'); localStorage.removeItem('vibecut.side3');`);
});

test('剪辑：素材拖到主轨 A 的后半靠边处，插到 A 后面', { skip }, async () => {
  await ed.open();
  const tile = await ed.rect('[data-media="m2"]');
  await ed.drag(tile, await ed.clip(A, 85), { steps: 12 });
  await same([{ type: 'add', item: { kind: 'video', name: '空镜', duration: 600, media: 'm2' }, track: 't1', at: 90 }]);
  assert.deepEqual(await ed.run(`document.querySelectorAll('.tile.ghost').length`), 0);
});

test('剪辑：素材拖到 C 中间松手，换成这个素材', { skip }, async () => {
  await ed.open();
  await ed.drag(await ed.rect('[data-media="m2"]'), await ed.clip(C, 210), { steps: 12 });
  await same([{ type: 'replace', id: C, media: 'm2' }]);
});

test('剪辑：素材分视频、图像、音频三页；点素材上的＋加到播放头处，图片先给 3 秒放主轨，音频进音频轨', { skip }, async () => {
  const p = sample();
  p.media.m4 = { name: '图', url: 'file:///test/d.png', duration: 0, video: true, audio: false, width: 1080, height: 1440 };
  await ed.open(p);
  // 素材页分视频、图像、音频三段
  const shown = () => ed.run(`[...document.querySelectorAll('#media-list .media-group')].map(g => g.querySelector('h3').textContent + ':' + [...g.querySelectorAll('.tile')].map(t => t.dataset.media).join(','))`);
  assert.deepEqual(await shown(), ['视频:m1,m2', '图像:m4', '音频:m3']);
  await ed.seek(150);
  await ed.clickOn('[data-media="m2"] .tile-add');
  const ops = [{ type: 'add', item: { kind: 'video', name: '空镜', duration: 600, media: 'm2' }, track: 't1', at: 150 }];
  await same(ops, p);
  await ed.seek(0);
  await ed.clickOn('[data-media="m4"] .tile-add');
  ops.push({ type: 'add', item: { kind: 'image', name: '图', duration: 90, media: 'm4' }, track: 't1', at: 0 });
  await same(ops, p);
  await ed.seek(400);
  await ed.clickOn('[data-media="m3"] .tile-add');
  ops.push({ type: 'add', item: { kind: 'audio', name: '音乐', duration: 3000, media: 'm3' }, track: 't8', at: 400 });
  await same(ops, p);
});

test('剪辑：点素材弹出来看（视频、音频带播放条不自己放，图片原样），点 ×、点外面关；点＋、拖到时间轴都不弹', { skip }, async () => {
  const p = sample();
  p.media.m4 = { name: '图', url: 'file:///test/d.png', duration: 0, video: true, audio: false, width: 1080, height: 1440 };
  await ed.open(p);
  // 假路径 /test/a.mp4 会在打开后异步 404 触发 video error 换成 <p> 提示：在 showModal 同步瞬间记下初始媒体元素，消除与 404 的竞态
  await ed.run(`(() => {
    window.__viewerSnap = null;
    const orig = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      if (this.id === 'viewer') {
        const el = this.querySelector('.viewer-body > *');
        window.__viewerSnap = el ? [el.tagName.toLowerCase(), decodeURIComponent(el.getAttribute('src') || '').replace(/^.*path=/, ''), this.querySelector('h2')?.textContent || '', !!el.autoplay] : null;
      }
      return orig.apply(this, arguments);
    };
  })()`);
  const shown = () => ed.run(`(() => { const d = document.querySelector('dialog#viewer[open]'); return d ? window.__viewerSnap : null; })()`);
  await ed.clickOn('[data-media="m1"]');
  assert.deepEqual(await shown(), ['video', '/test/a.mp4', '口播', false]);
  await ed.clickOn('#viewer .viewer-close');
  assert.equal(await shown(), null);
  await ed.clickOn('[data-media="m4"]');
  assert.deepEqual(await shown(), ['img', '/test/d.png', '图', false]);
  await ed.click({ x: 3, y: 3 });
  assert.equal(await shown(), null);
  await ed.clickOn('[data-media="m3"]');
  assert.equal((await shown())[0], 'audio');
  await ed.clickOn('#viewer .viewer-close');
  await ed.clickOn('[data-media="m2"] .tile-add');
  assert.equal(await shown(), null);
  await ed.drag(await ed.rect('[data-media="m2"]'), await ed.lane('t1', 200), { steps: 12 });
  assert.equal(await shown(), null);
  assert.equal(await ed.run(`document.querySelectorAll('dialog').length`), 0);
});

test('剪辑：⌘+滚轮缩放，⌥+滚轮横着滚', { skip }, async () => {
  await ed.open();
  const at = await ed.lane('t1', 100), before = await ed.run('vibecut.ppf');
  await ed.wheel(at, -100, 4);
  assert.ok(await ed.run('vibecut.ppf') > before);
  const left = await ed.run(`document.querySelector('.tl-scroll').scrollLeft`);
  await ed.wheel(at, 200, 1);
  assert.ok(await ed.run(`document.querySelector('.tl-scroll').scrollLeft`) > left);
});

test('剪辑：做不成的操作提示原因，工程不变', { skip }, async () => {
  await ed.open();
  await ed.seek(0);
  await ed.clickOn('#toolbar [data-action="cutLeft"]');
  assert.equal(await ed.run(`document.getElementById('toast').hidden`), false);
  assert.match(await ed.run(`document.getElementById('toast').textContent`), /无法向左裁剪/);
  await same([]);
  assert.deepEqual(ed.b.errors, []);
});

// 下面几条是审查和剪映老用户试用找出的毛病
const press = (x, y) => ed.b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
const moveTo = (x, y) => ed.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
const release = (x, y) => ed.b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });

test('剪辑：拖边的时候片段跟着伸缩，后面的主轨片段跟着挪', { skip }, async () => {
  await ed.open();
  const b = await ed.clip(B);
  await ed.click(b);
  await press(b.right - 6, b.y);
  for (const k of [10, 20, 30]) await moveTo(b.right - 6 - k * ZOOM, b.y);
  assert.equal(Math.round((await ed.clip(B)).right - (await ed.clip(B)).left), 30 * ZOOM);
  assert.equal(Math.round((await ed.clip(C)).left), Math.round(await ed.run('vibecut.frameX(120)')));
  await release(b.right - 6 - 30 * ZOOM, b.y);
  await same([{ type: 'trim', id: B, edge: 'end', delta: 30 }]);
});

test('剪辑：拖过缩放条再点时间轴，快捷键照常能用', { skip }, async () => {
  await ed.open();
  await ed.clickOn('.tb-zoom');
  await ed.click(await ed.lane('t9', 100));
  await ed.key('ArrowRight');
  assert.equal(await ed.playhead(), 101);
});

test('剪辑：放着的时候点刻度、点时间轴空处，播放停下，播放头停在点的地方', { skip }, async () => {
  await ed.open();
  await ed.key('Space');
  await until(async () => await ed.run('vibecut.rate') !== 0, '按空格放起来');
  const r = await ed.rect('.tl-ruler');
  await ed.click({ x: await ed.run('vibecut.frameX(200)'), y: r.y });
  await until(async () => await ed.run('vibecut.rate') === 0, '点刻度后播放停下');
  assert.equal(await ed.playhead(), 200);
  await ed.key('Space');
  await until(async () => await ed.run('vibecut.rate') !== 0, '再按空格放起来');
  await ed.click(await ed.lane('t9', 100));
  await until(async () => await ed.run('vibecut.rate') === 0, '点时间轴空处后播放停下');
  assert.equal(await ed.playhead(), 100);
});

test('剪辑：主轨片段轻轻一碰不换位置', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(A);
  await ed.drag({ x: a.x + 4, y: a.y }, { x: a.x + 12, y: a.y }, { modifiers: 4 });
  await same([]);
});

test('剪辑：多选跨轨拖进主轨，插入线在哪，松手就落在哪', { skip }, async () => {
  await ed.open();
  await ed.click(await ed.clip(C));
  await ed.click(await ed.clip(T), 4);
  const c = await ed.clip(C), to = await ed.clip(A, 10);
  await press(c.x, c.y);
  for (let i = 1; i <= 8; i++) await moveTo(c.x + (to.x - c.x) * i / 8, c.y);
  const slot = await ed.run(`Math.round((parseFloat(document.querySelector('.tl-slot').style.left) - document.querySelector('.tl-head').getBoundingClientRect().width) / vibecut.ppf)`);
  await release(to.x, c.y);
  const p = JSON.parse(await ed.project());
  assert.equal(p.tracks.find(t => t.role === 'main').items.find(x => x.id === C).start, slot);
});

test('剪辑：点组合里的一段整组选中；锁定轨道上的片段点不中', { skip }, async () => {
  const p = sample();
  p.groups.push({ id: 'g90', items: [A, C] });
  p.tracks[0].locked = true;
  await ed.open(p);
  await ed.click(await ed.clip(C));
  assert.deepEqual((await ed.selected()).sort(), [A, C]);
  await ed.click(await ed.clip(T));
  assert.deepEqual(await ed.selected(), []);
});

test('剪辑：视频拖到音频轨下面、音频拖到最上面，放不进去，松手不动', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(A), m = await ed.clip(MUSIC), rows = await ed.run(`(() => { const r = [...document.querySelectorAll('.tl-row')]; return { top: r[0].getBoundingClientRect().top, bottom: r.at(-1).getBoundingClientRect().bottom }; })()`);
  await ed.drag(a, { x: a.x, y: rows.bottom + 12 });
  await ed.drag(m, { x: m.x, y: rows.top - 12 });
  await same([]);
});

test('剪辑：播放头不在片段上按分割，提示切不了', { skip }, async () => {
  await ed.open();
  await ed.seek(400);
  await ed.key('Mod+KeyB');
  assert.match(await ed.run(`document.getElementById('toast').textContent`), /无法分割/);
});

// —— 试用找出的手感问题 ——
const scrollLeft = () => ed.run('vibecut.scrollLeft');
const edgeX = async () => (await ed.rect('.tl-scroll')).right;

test('剪辑：点时间轴靠右边的地方，时间轴不翻页；按住播放头拖到右边上，时间轴慢慢滚，播放头一直在鼠标下面', { skip }, async () => {
  await ed.open();
  await ed.run('vibecut.zoom(20)');
  const right = await edgeX(), y = (await ed.rect('.tl-ruler')).y;
  await ed.click({ x: right - 10, y });
  assert.equal(await scrollLeft(), 0);
  const seen = await ed.drag({ x: right - 300, y }, { x: right - 8, y }, { steps: 6, held: async () => { await until(async () => await scrollLeft() > 0, '时间轴该滚了'); return { x: await ed.run('vibecut.frameX(vibecut.playhead)') }; } });
  assert.ok(Math.abs(seen.x - (right - 8)) <= 20, `播放头在 ${seen.x}，鼠标在 ${right - 8}`);
});

test('剪辑：片段拖到时间轴右边上停住，时间轴跟着滚，能放到原来看不见的地方', { skip }, async () => {
  await ed.open();
  await ed.run('vibecut.zoom(20)');
  const t = await ed.clip(T), right = await edgeX();
  // 滚到片段的头也过了原来的右边（多滚两帧，免得正好落在边上）再松手
  const far = t.x - t.left + 6 + 2 * 20;
  await ed.drag(t, { x: right - 6, y: t.y }, { steps: 10, held: () => until(async () => await scrollLeft() > far, '时间轴跟着滚过原来的右边') });
  const at = await ed.run(`vibecut.project.tracks[0].items[0].start`);
  assert.ok(at * 20 + 132 > right, `落在第 ${at} 帧，还在原来看得见的地方`);
  await same([{ type: 'move', ids: [T], track: 't9', at }]);
});

test('剪辑：选了 B、播放头在 A 上按定格，提示播放头不在选中的片段上，工程不变', { skip }, async () => {
  await ed.open();
  await ed.seek(50);
  await ed.click(await ed.clip(B));
  await ed.clickOn('[data-action="freeze"]');
  assert.match(await ed.run(`document.getElementById('toast').textContent`), /播放头不在选中的视频片段上/);
  await same([]);
});

test('剪辑：素材拖到片段中间看得出要替换（整段盖一层）；图片拖到视频片段中间是插入，不是替换', { skip }, async () => {
  const p = sample();
  p.media.m4 = { name: '图', url: 'file:///test/d.png', duration: 0, video: true, audio: false, width: 1080, height: 1440 };
  await ed.open(p);
  const cover = await ed.drag(await ed.rect('[data-media="m2"]'), await ed.clip(C, 210), { steps: 12, held: () => ed.run(`(() => { const e = document.querySelector('.tl-clip.replacing'); return e && [parseFloat(getComputedStyle(e, '::after').width), e.getBoundingClientRect().width]; })()`) });
  // 量的是盖层的内容宽（去掉了片段和盖层的边框）
  assert.ok(cover && Math.abs(cover[0] - cover[1]) <= 8, `要替换的那段该整段盖一层：${cover}`);
  const ops = [{ type: 'replace', id: C, media: 'm2' }];
  await same(ops, p);
  await ed.drag(await ed.rect('[data-media="m4"]'), await ed.clip(C, 200), { steps: 12 });
  ops.push({ type: 'add', item: { kind: 'image', name: '图', duration: 90, media: 'm4' }, track: 't1', at: 150 });
  await same(ops, p);
});

test('剪辑：拖到同一条视频轨上别的片段那里、磁吸关着把主轨片段拖到别的片段上，松手会新开一条轨道，拖着的时候横线就画在新轨道那里', { skip }, async () => {
  // 拖着的时候：横线在哪、各条轨道的上下沿
  const look = () => ed.run(`(() => { const e = document.querySelector('.tl-insert'); return { line: e.hidden ? null : e.getBoundingClientRect().top + 1, rows: Object.fromEntries([...document.querySelectorAll('.tl-row')].map(r => [r.dataset.track, [r.getBoundingClientRect().top, r.getBoundingClientRect().bottom]])) }; })()`);
  // 松手以后多出来的那条轨道：横线该贴着它下面那条（拖着那会儿）的上沿，下面没有就贴着上面那条的下沿
  const check = async seen => {
    assert.ok(seen.line != null, '拖着的时候该有横线');
    assert.equal((await look()).line, null);
    const order = JSON.parse(await ed.project()).tracks.map(t => t.id), k = order.findIndex(id => !seen.rows[id]);
    assert.ok(k >= 0, '该新开一条轨道');
    const want = seen.rows[order[k + 1]] ? seen.rows[order[k + 1]][0] : seen.rows[order[k - 1]][1];
    assert.ok(Math.abs(seen.line - want) <= 2, `横线在 ${seen.line}，新轨道该在 ${want}`);
  };
  const p = sample();
  p.tracks.splice(1, 0, { id: 't5', type: 'video', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { name: 'X', start: 0, duration: 60, media: 'm2' }), makeItem(p, { name: 'Y', start: 100, duration: 60, media: 'm2' })], extra: {} });
  p.seq = 20;
  await ed.open(p);
  const [x, y] = await ed.run(`vibecut.project.tracks[1].items.map(c => c.id)`);
  const a = await ed.clip(y), b = await ed.clip(x);
  await check(await ed.drag(a, { x: b.x, y: b.y }, { held: look }));
  // 磁吸关着：主轨 A 拖到 B 上，挪到主轨上面新开的视频轨
  const q = sample(); q.settings.magnet = false;
  await ed.open(q);
  const from = await ed.clip(A), to = await ed.clip(B);
  await check(await ed.drag(from, { x: to.x, y: to.y }, { held: look }));
});

test('剪辑：磁吸开着把主轨中间一段往上拖出去，还没松手主轨就合上', { skip }, async () => {
  await ed.open();
  const b = await ed.clip(B), top = (await ed.rect('.tl-row')).top;
  const left = await ed.drag(b, { x: b.x, y: top - 12 }, { held: () => ed.run(`document.querySelector('.tl-clip[data-id="${C}"]').getBoundingClientRect().left`) });
  assert.ok(Math.abs(left - b.left) <= 2, `C 在 ${left}，B 原来在 ${b.left}`);
});

test('剪辑：按着 ⌥ 拖，是复制一份过去，原来的不动', { skip }, async () => {
  const p = sample();
  await ed.open(p);
  const t = await ed.clip(T);
  await ed.drag(t, { x: t.x + 40 * ZOOM, y: t.y }, { modifiers: 1 });
  const item = loaded(p).tracks[0].items[0];
  await same([{ type: 'paste', at: 60, items: [{ item, track: 't9' }] }], p);
});

test('剪辑：拖边裁剪时，播放器显示裁到的那一帧；松手回到播放头', { skip }, async () => {
  await ed.open();
  const b = await ed.clip(B);
  const clock = () => ed.run(`document.getElementById('clock').textContent`);
  await ed.click(b);
  const seen = await ed.drag({ x: b.right - 6, y: b.y }, { x: b.right - 6 - 20 * ZOOM, y: b.y }, { held: clock });
  assert.equal(seen, '00:00:04:09');
  assert.equal(await clock(), '00:00:00:00');
});

test('剪辑：素材格的时长写分秒；轨道隐藏、静音开着时图标带斜杠', { skip }, async () => {
  await ed.open();
  assert.equal(await ed.run(`document.querySelector('[data-media="m2"] .tile-time').textContent`), '00:20');
  const slash = sel => ed.run(`document.querySelector('${sel}').innerHTML.includes('M3 15L15 3') || document.querySelector('${sel}').innerHTML.includes('M12.5 7l4 4')`);
  assert.equal(await slash('.tl-row[data-track="t1"] [data-flag="hidden"]'), false);
  await ed.clickOn('.tl-flags-toggle');
  await ed.clickOn('.tl-row[data-track="t1"] [data-flag="hidden"]');
  await ed.clickOn('.tl-row[data-track="t1"] [data-flag="muted"]');
  await ed.clickOn('.tl-flags-toggle');
  assert.equal(await slash('.tl-row[data-track="t1"] [data-flag="hidden"]'), true);
  assert.equal(await slash('.tl-row[data-track="t1"] [data-flag="muted"]'), true);
});

test('剪辑：插件做出来的素材（抠像）在片段上带角标', { skip }, async () => {
  const p = sample();
  p.media.m2.badge = '抠像';
  p.tracks[1].items[2].media = 'm2';
  await ed.open(p);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tl-badge')].map(e => e.closest('.tl-clip').dataset.id + e.textContent)`), [`${C}抠像`]);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：两段中间——剪切点上拖是挪剪切点（左段变长、右段变短），偏左一点是裁左段、偏右一点是裁右段；光标是系统的左右箭头，裁一段只剩那段那边的箭头；松手后播放器回到播放头', { skip }, async () => {
  await ed.open();
  const a = await ed.clip(A), y = a.y, cut = a.right;
  const grip = async x => { await ed.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 }); return [await ed.run(`document.querySelector('.tl-sheet').dataset.grip`), await ed.run(`getComputedStyle(document.elementFromPoint(${x}, ${y})).cursor`)]; };
  assert.deepEqual(await grip(cut - 1), ['roll', 'col-resize']);
  assert.deepEqual(await grip(cut + 1), ['roll', 'col-resize']);
  assert.deepEqual(await grip(cut - 6), ['trim-end', 'w-resize']);
  assert.deepEqual(await grip(cut + 6), ['trim-start', 'e-resize']);
  await ed.drag({ x: cut - 1, y }, { x: cut - 1 + 20 * ZOOM, y });
  await same([{ type: 'roll', id: B, delta: 20 }]);
  // 挪完放一下：画面跟着播放头走，不停在剪切点那一帧
  await ed.seek(10);
  assert.equal(await ed.run(`Promise.race([vibecut.painted(10).then(() => true), new Promise(r => setTimeout(() => r(false), 2000))])`), true);
  await ed.open();
  await ed.drag({ x: cut - 6, y }, { x: cut - 6 + 20 * ZOOM, y });
  await same([{ type: 'trim', id: A, edge: 'end', delta: -20 }]);
  await ed.open();
  await ed.drag({ x: cut + 6, y }, { x: cut + 6 + 20 * ZOOM, y });
  await same([{ type: 'trim', id: B, edge: 'start', delta: 20 }]);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：侧栏「属性」——选中一条字幕能改它的字，回车算改完、记进撤销；选中的不是字幕就没有字可改', { skip }, async () => {
  const p = sample(), T = p.tracks[0].items[0].id;
  await ed.open(p);
  await ed.clickOn('#side-tabs [data-tab="props"]');
  assert.equal(await ed.run(`document.querySelector('#props textarea')`), null);
  await ed.click(await ed.clip(T));
  assert.equal(await ed.run(`document.querySelector('#props textarea').value`), '字');
  await ed.click(await ed.clip(A));
  assert.equal(await ed.run(`document.querySelector('#props textarea')`), null);
  await ed.click(await ed.clip(T));
  await ed.run(`(() => { const t = document.querySelector('#props textarea'); t.focus(); t.select(); })()`);
  await ed.type('大家好呀');
  await ed.key('Enter');
  await same([{ type: 'text', id: T, value: '大家好呀' }], p);
  assert.equal(await ed.run(`document.activeElement.tagName`), 'BODY');
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：播放器和侧栏中间那条线拖得动，往左拖侧栏变宽；播放器留得下最小宽度', { skip }, async () => {
  await ed.open();
  const width = () => ed.run(`document.getElementById('side').getBoundingClientRect().width`);
  const w0 = await width(), bar = await ed.rect('#split');
  await ed.drag(bar, { x: bar.x - 120, y: bar.y });
  assert.ok(Math.abs(await width() - w0 - 120) <= 2, `侧栏 ${w0} → ${await width()}`);
  await ed.drag(await ed.rect('#split'), { x: 10, y: bar.y });
  assert.ok(await ed.run(`document.getElementById('player').getBoundingClientRect().width`) >= 319);
  await ed.run(`localStorage.removeItem('vibecut.side')`);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：上下两栏中间那条线拖得动，往上拖时间轴变高、往下拖变矮；上面留得下最小高度', { skip }, async () => {
  await ed.open();
  const tall = () => ed.run(`document.getElementById('timeline').getBoundingClientRect().height`);
  const h0 = await tall(), bar = await ed.rect('#hsplit');
  await ed.drag(bar, { x: bar.x, y: bar.y - 100 });
  assert.ok(Math.abs(await tall() - h0 - 100) <= 2, `时间轴 ${h0} → ${await tall()}`);
  await ed.drag(await ed.rect('#hsplit'), { x: bar.x, y: bar.y + 60 });
  assert.ok(Math.abs(await tall() - h0 + 60) <= 2, `时间轴 ${h0} → ${await tall()}`);
  // 画面框的宽高比一直是工程的（3:4），拖上拖下、拖左右都不变形
  const ratio = () => ed.run(`(() => { const r = document.getElementById('screen').getBoundingClientRect(); return r.width / r.height; })()`);
  assert.ok(Math.abs(await ratio() - .75) < .01, `比例 ${await ratio()}`);
  await ed.drag(await ed.rect('#hsplit'), { x: bar.x, y: 2 });
  assert.ok(await ed.run(`document.getElementById('workspace').getBoundingClientRect().height`) >= 219);
  assert.ok(Math.abs(await ratio() - .75) < .01, `比例 ${await ratio()}`);
  const side = await ed.rect('#split');
  await ed.drag(side, { x: 1430, y: side.y });
  assert.ok(Math.abs(await ratio() - .75) < .01, `比例 ${await ratio()}`);
  await ed.run(`localStorage.removeItem('vibecut.side')`);
  await ed.run(`localStorage.removeItem('vibecut.bottom')`);
  assert.deepEqual(ed.b.errors, []);
});

// 字幕轨（role: captions）三句，盖在文字轨下面
function withSubs() {
  const p = sample();
  p.tracks.splice(1, 0, { id: 't5', type: 'text', role: 'captions', name: '', locked: false, hidden: false, muted: false, items: [['一', 0, 60], ['二', 60, 150], ['三', 150, 270]].map(([text, a, b]) => makeItem(p, { kind: 'text', start: a, duration: b - a, props: { text } })), extra: {} });
  return p;
}

test('剪辑：字幕轨的轨道头写「字幕」，文字轨写「文字」；「字幕」页按时间列出所有字幕，点一条播放头到那条，回车改完跳到下一条接着改', { skip }, async () => {
  const p = withSubs(), ids = p.tracks[1].items.map(c => c.id);
  await ed.open(p);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('.tl-type')].map(e => e.textContent)`), ['文字', '字幕', '主轨', '音频']);
  await ed.clickOn('#side-tabs [data-tab="subs"]');
  assert.deepEqual(JSON.parse(await ed.run(`JSON.stringify([...document.querySelectorAll('#subs .sub-row')].map(r => [r.querySelector('.sub-time').textContent, r.querySelector('textarea').value]))`)), [['00:00.0', '一'], ['00:02.0', '二'], ['00:05.0', '三']]);
  await ed.clickOn(`#subs .sub-row[data-id="${ids[1]}"] textarea`);
  assert.equal(await ed.playhead(), 60);
  assert.deepEqual(await ed.run('vibecut.selected'), [ids[1]]);
  await ed.run(`document.activeElement.select()`);
  await ed.type('第二句');
  await ed.key('Enter');
  assert.equal(await ed.run(`document.activeElement.dataset.id`), ids[2]);
  assert.equal(await ed.playhead(), 150);
  await ed.run(`document.activeElement.select()`);
  await ed.type('第三句');
  await ed.key('Enter');
  await same([{ type: 'text', id: ids[1], value: '第二句' }, { type: 'text', id: ids[2], value: '第三句' }], p);
  // 时间轴上点中一条字幕：字幕页里同一句描边亮起来
  await ed.run(`document.activeElement.blur()`);
  await ed.click(await ed.clip(ids[0]));
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#subs .sub-row.picked')].map(r => r.dataset.id)`), [ids[0]]);
  assert.deepEqual(JSON.parse(await ed.run(`JSON.stringify([...document.querySelectorAll('#subs textarea')].map(t => t.value))`)), ['一', '第二句', '第三句']);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：画面上的文字按住拖着走（松手算一步，改 transform）；字幕拖不动', { skip }, async () => {
  const p = withSubs(), T0 = p.tracks[0].items[0].id;
  await ed.open(p);
  await ed.seek(40);
  await ed.run('vibecut.painted(40)');
  // 文字和字幕默认都在画面下方同一处：先把文字挪到上面一点，免得叠在一起
  await ed.run(`vibecut.act({ type: 'props', ids: ['${T0}'], props: { transform: { x: 0, y: -400, scale: 1 } } })`);
  const box = await ed.run(`(() => { const r = document.getElementById('screen').getBoundingClientRect(), p = vibecut.project; return { left: r.left, top: r.top, k: r.width / p.width, w: p.width, h: p.height }; })()`);
  const at = (x, y) => ({ x: box.left + x * box.k, y: box.top + y * box.k });
  const text = at(box.w / 2, box.h * .85 - 400 - 10);
  await ed.drag(text, { x: text.x + 30 * box.k, y: text.y + 50 * box.k }, { steps: 6 });
  await same([{ type: 'props', ids: [T0], props: { transform: { x: 0, y: -400, scale: 1 } } }, { type: 'props', ids: [T0], props: { transform: { x: 30, y: -350, scale: 1 } } }], p);
  assert.deepEqual(await ed.run('vibecut.selected'), [T0]);
  assert.equal(await ed.run(`document.getElementById('text-box').hidden`), false);
  // 字幕那里按住拖：什么都不改
  const sub = at(box.w / 2, box.h * .85 - 10);
  await ed.drag(sub, { x: sub.x + 40, y: sub.y - 40 }, { steps: 6 });
  await same([{ type: 'props', ids: [T0], props: { transform: { x: 0, y: -400, scale: 1 } } }, { type: 'props', ids: [T0], props: { transform: { x: 30, y: -350, scale: 1 } } }], p);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：首次按住未选中片段拖动不中途重建片段 DOM，且一次拖动到位', { skip }, async () => {
  await ed.open();
  await ed.run(`window.__clipRef = document.querySelector('.tl-clip[data-id="${T}"]')`);
  const t = await ed.clip(T);
  const kept = await ed.drag(t, { x: t.x + 40 * ZOOM, y: t.y }, { held: () => ed.run('window.__clipRef.isConnected && window.__clipRef.classList.contains("selected")') });
  assert.equal(kept, true, '拖动过程中不该整棵销毁重建正在拖的片段节点');
  await same([{ type: 'move', ids: [T], track: 't9', at: 60 }]);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：裁片段边拉过越界位置再松手，停在最后合法长度而不是弹回', { skip }, async () => {
  await ed.open();
  // T 在 20-80，把左边往右拖过 80（长度 < 1 帧会触发 EditError），松手应保留最后合法的裁剪结果
  const t = await ed.clip(T);
  await ed.drag({ x: t.left + 2, y: t.y }, { x: t.right + 40, y: t.y }, { steps: 12 });
  const item = JSON.parse(await ed.project()).tracks.find(tr => tr.id === 't9').items[0];
  assert.ok(item.start > 20 && item.duration >= 1 && item.start + item.duration === 80, `裁剪后应停在合法边界而不是弹回原位，实际 ${JSON.stringify(item)}`);
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：开着预览轴拖播放头，预览轴收起、播放器时间码跟着播放头走而不卡在旧悬停帧', { skip }, async () => {
  await ed.open();
  await ed.clickOn('[data-action="preview"]');
  const r = await ed.rect('.tl-ruler'), x = f => ed.run(`vibecut.frameX(${f})`);
  await ed.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: await x(30), y: r.y + 40 });
  assert.equal(await ed.run(`document.querySelector('.tl-hover').hidden`), false);
  const clockDuring = await ed.drag({ x: await x(60), y: r.y }, { x: await x(150), y: r.y }, { held: () => ed.run(`({ hoverHidden: document.querySelector('.tl-hover').hidden, clock: document.getElementById('clock').textContent, f: vibecut.playhead })`) });
  assert.equal(clockDuring.hoverHidden, true);
  assert.equal(clockDuring.f, 150);
  assert.equal(clockDuring.clock, '00:00:05:00');
  assert.deepEqual(ed.b.errors, []);
});

test('剪辑：很矮的窗口里（横着的小屏），预览和右侧栏不被时间轴挤没', { skip }, async () => {
  await ed.open();
  await ed.b.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 290, deviceScaleFactor: 1, mobile: false });
  try {
    await until(() => ed.run('innerHeight === 290'));
    assert.ok(await ed.run(`document.getElementById('workspace').getBoundingClientRect().height`) >= 110);
  } finally { await ed.b.send('Emulation.clearDeviceMetricsOverride', {}); }
});
