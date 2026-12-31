// 剪辑的播放器：在无界面 Chrome 里打开三个纯色工程，播放器画出来的每一帧跟导出的成片同一时刻的颜色一样；放起来画面跟着走；
// 右键片段 → 重选时段弹窗真点真拖，结果跟核心库直接做一样；白色、深色两版跟着自媒体选的颜色；时间轴片段和素材格上的缩略图是素材那一处的画面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { editor, expected } from './engine-page.mjs';
import { pathToFileURL } from 'node:url';
import { colorAt, colorIn, nearest, whiteIn, solid } from '../../../vibecut/engine/tools/media.mjs';
import { exportProject } from '../../../vibecut/engine/tools/export.mjs';

// 在页面里等 n 个画面帧（按帧数，不按毫秒）
const FRAMES = n => `new Promise(r => { let k = ${n}; const f = () => (--k > 0 ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); })`;
import { cuts, pip, speedFreeze, oddCuts, still, between, captions, CAPTION, PIP_CENTER, PIP_CORNER } from './engine-solid.mjs';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { existsSync } from 'node:fs';
import { CHROME } from './browser.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';

const WHOLE = { x: 0, y: 0, w: 270, h: 360 };
let page, dir;
test.before(async () => { if (!skip) page = await editor(); dir = await mkdtemp(path.join(tmpdir(), 'vibecut-preview-')); });
test.after(async () => { await page?.close(); await rm(dir, { recursive: true, force: true }); });

// 播放器画好第 f 帧以后，画布上一块地方的颜色
async function shown(f, box = WHOLE) {
  await page.run(`vibecut.seek(${f})`);
  await page.run(`vibecut.painted(${f})`);
  return nearest(await page.run(`(() => { const c = document.getElementById('picture'), d = c.getContext('2d').getImageData(${box.x}, ${box.y}, ${box.w}, ${box.h}).data, s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
    return s.map(v => Math.round(v / (d.length / 4))); })()`));
}

for (const [name, make, checks] of [
  ['单轨剪接', cuts, [[15, WHOLE], [45, WHOLE], [75, WHOLE], [31, WHOLE]]],
  ['视频轨', pip, [[6, PIP_CENTER], [30, PIP_CENTER], [30, PIP_CORNER], [54, PIP_CENTER]]],
  ['变速、定格', speedFreeze, [[9, WHOLE], [22, WHOLE], [36, WHOLE], [54, WHOLE]]],
  ['零碎剪切点', oddCuts, [[6, WHOLE], [7, WHOLE], [9, WHOLE], [10, WHOLE], [22, WHOLE], [23, WHOLE]]],
  ['图片', still, [[3, WHOLE], [7, WHOLE], [15, WHOLE], [22, WHOLE], [23, WHOLE]]],
  ['变速落在两帧之间', between, [[18, WHOLE], [19, WHOLE], [20 - 1, WHOLE]]],
]) {
  test(`${name}：播放器每一帧跟导出成片同一时刻一样`, { skip }, async () => {
    const p = await make(path.join(dir)), out = path.join(dir, `${name}.mp4`);
    await exportProject(p, out);
    await page.open(p);
    for (const [f, box] of checks) {
      const t = Math.max(0, (f - .2) / p.fps), want = nearest(box === WHOLE ? await colorAt(out, t) : await colorIn(out, t, box));
      assert.equal(await shown(f, box), want, `第 ${f} 帧`);
    }
  });
}

test('那一帧的素材还没读出来：画面正中转圈；读出来了收起、画出这一帧', { skip }, async () => {
  const go = page.stall();
  try {
    await page.open(await cuts(dir));
    await page.run('vibecut.seek(15)');
    // 读了一会儿（preview.js LOADING_MS）还没读出来才转圈：素材卡着不放，等转圈出来
    await until(`!document.getElementById('picture-loading').hidden`);
    assert.equal(await page.run(`!document.getElementById('picture-loading').hidden`), true, '卡着时转圈');
  } finally { go(); }
  await page.run('vibecut.painted(15)');
  assert.equal(await page.run(`document.getElementById('picture-loading').hidden`), true, '画出来就收起');
  assert.equal(await shown(15), 'red');
});

test('按空格放起来，画面跟着播放头换；停下来画的就是停住的那一帧', { skip }, async () => {
  await page.open(await cuts(dir));
  await page.key('Space');
  await page.run(`new Promise(r => { const t = setInterval(() => { if (vibecut.playhead >= 40) { clearInterval(t); r(); } }, 20); })`);
  await page.key('Space');
  const f = await page.playhead();
  assert.ok(f >= 40 && f < 90, String(f));
  assert.equal(await shown(f), f < 60 ? 'green' : 'blue');
});

test('放着的时候点播放器的暂停键（按下到松开隔了几帧）：停得下来；再点接着放', { skip }, async () => {
  await page.open(await cuts(dir));
  const btn = await page.rect('#play');
  const press = async () => {
    await page.b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', buttons: 1, clickCount: 1 });
    await page.run(FRAMES(6));   // 按住过几个画面帧再松
    await page.b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', buttons: 0, clickCount: 1 });
  };
  await press();
  await page.run(`new Promise(r => { const t = setInterval(() => { if (vibecut.playhead >= 10) { clearInterval(t); r(); } }, 20); })`);
  assert.ok(await page.run('vibecut.rate') > 0);
  await press();
  assert.equal(await page.run('vibecut.rate'), 0);
  const f = await page.playhead();
  await page.run(FRAMES(2));   // 播放头每个画面帧走一步：过两帧还在原地就是真停了
  assert.equal(await page.playhead(), f);
  await press();
  assert.ok(await page.run('vibecut.rate') > 0);
  await press();
});

test('白色、深色跟着自媒体：应用设的 __cupcatTone 和 cupcatTone() 都认，别的页面改了 localStorage 也跟着变', { skip }, async () => {
  await page.open(await cuts(dir));
  const bg = () => page.run('getComputedStyle(document.body).backgroundColor');
  await page.run(`window.cupcatTone('light')`);
  assert.equal(await bg(), 'rgb(255, 255, 255)');
  await page.run(`window.cupcatTone('dark')`);
  assert.equal(await bg(), 'rgb(22, 23, 28)');
  await page.run(`window.cupcatTone('light'); window.dispatchEvent(new StorageEvent('storage', { key: 'cupcat-studio-mode', newValue: 'dark' }))`);
  assert.equal(await bg(), 'rgb(22, 23, 28)');
});

const until = cond => page.run(`new Promise((r, no) => { const end = Date.now() + 20000; const t = setInterval(() => { if (${cond}) { clearInterval(t); r(true); } else if (Date.now() > end) { clearInterval(t); no(new Error('等不到：${cond.replace(/'/g, '')}')); } }, 20); })`);
const color = async (box = WHOLE) => nearest(await page.run(`(() => { const c = document.getElementById('picture'), d = c.getContext('2d').getImageData(${box.x}, ${box.y}, ${box.w}, ${box.h}).data, s = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
  return s.map(v => Math.round(v / (d.length / 4))); })()`));

test('变速 20 倍（浏览器放不了）的片段：照样放得过去、放完接着放后面的，按空格还能停和再放', { skip }, async () => {
  const p = await cuts(dir);
  p.tracks[0].items[0].speed = 20; p.tracks[0].items[0].duration = 2;
  p.tracks[0].items[1].start = 2; p.tracks[0].items[2].start = 32;
  await page.open(p);
  await page.key('Space');
  await until('vibecut.playhead >= 20');
  await page.key('Space');
  assert.equal(await page.run('vibecut.rate'), 0, '停住了');
  await page.key('Space');
  assert.ok(await page.run('vibecut.rate') > 0, '又放起来了');
  await until('vibecut.playhead >= 40');
  await page.key('Space');
});

test('放到结尾停在最后一帧，不是黑的；播放时鼠标划过时间轴（开着预览轴）画面不跟鼠标', { skip }, async () => {
  await page.open(await cuts(dir));
  await page.key('KeyS');
  assert.equal(await page.run('vibecut.history.past.length'), 0);
  const blue = await page.lane('t1', 80);
  await page.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: blue.x, y: blue.y });
  await page.run('vibecut.seek(0)');
  await page.key('Space');
  await until('vibecut.playhead >= 6');
  assert.equal(await color(), 'red');
  await page.run('vibecut.seek(80)');
  await until('vibecut.playhead >= 89');
  await until('vibecut.rate === 0');   // 放到结尾自己停
  await page.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await page.run('vibecut.painted(89)');
  assert.equal(await color(), 'blue');
});

test('按住 K 点 L、J：往前、往后走一帧，不放', { skip }, async () => {
  await page.open(await cuts(dir));
  await page.run('vibecut.seek(40)');
  // 按键发给页面，不经过系统（经过系统的没接住会响提示音）
  const press = (code, key, type) => page.run(`document.dispatchEvent(new KeyboardEvent('${type === 'keyUp' ? 'keyup' : 'keydown'}', { key: '${key}', code: '${code}', bubbles: true, cancelable: true }))`);
  await press('KeyK', 'k', 'rawKeyDown');
  await press('KeyL', 'l', 'rawKeyDown'); await press('KeyL', 'l', 'keyUp');
  await press('KeyL', 'l', 'rawKeyDown'); await press('KeyL', 'l', 'keyUp');
  await press('KeyJ', 'j', 'rawKeyDown'); await press('KeyJ', 'j', 'keyUp');
  await press('KeyK', 'k', 'keyUp');
  await page.run(FRAMES(2));   // 真在放的话过两个画面帧播放头就动了
  assert.equal(await page.playhead(), 41);
  assert.equal(await page.run('vibecut.rate'), 0);
});

test('白色皮肤下选中的片段有深色框，深色皮肤下是浅色框', { skip }, async () => {
  const p = await cuts(dir);
  await page.open(p);
  await page.click(await page.clip(p.tracks[0].items[1].id));
  const edge = () => page.run(`getComputedStyle(document.querySelector('.tl-clip.selected')).borderTopColor`);
  await page.run(`window.cupcatTone('light')`);
  assert.equal(await edge(), 'rgb(20, 21, 26)');
  await page.run(`window.cupcatTone('dark')`);
  assert.equal(await edge(), 'rgb(236, 238, 242)');
  await page.run(`window.cupcatTone('light')`);
});

const rightClick = async at => {
  for (const type of ['mousePressed', 'mouseReleased']) await page.b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
};
// 重选时段窗口里原素材画面的颜色
const sourceColor = () => page.run(`(() => { const v = document.querySelector('.rs-video'), c = document.createElement('canvas'); c.width = 8; c.height = 8; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 8, 8); return [...g.getImageData(4, 4, 1, 1).data].slice(0, 3); })()`).then(nearest);
const settled = () => page.run(`new Promise(r => { const v = document.querySelector('.rs-video'); const ok = () => v.readyState >= 2 && !v.seeking; if (ok()) r(); else { const t = setInterval(() => { if (ok()) { clearInterval(t); r(); } }, 20); } })`);

test('右键片段 → 重选时段：弹出窗口，原素材跟着框走；拖到最右、确认，位置长度不变、改用素材最后那一段，跟核心库直接做一样；取消不改', { skip }, async () => {
  const p = await between(dir), id = p.tracks[0].items[0].id;
  await page.open(p);
  await rightClick(await page.clip(id));
  assert.deepEqual(await page.selected(), [id]);
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  assert.equal(await page.run('document.getElementById("reselect-dialog")?.open'), true);
  await settled();
  assert.equal(await sourceColor(), 'green');
  const strip = await page.rect('.rs-strip');
  await page.drag(await page.rect('.rs-window'), { x: strip.right + 40, y: strip.y });
  await settled();
  assert.equal(await sourceColor(), 'cyan');
  await page.clickOn('.rs-cancel');
  assert.equal(await page.run('document.getElementById("reselect-dialog")'), null);
  assert.equal(await page.project(), expected(p, []));
  await rightClick(await page.clip(id));
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  await page.drag(await page.rect('.rs-window'), { x: strip.right + 40, y: strip.y });
  await page.clickOn('.rs-done');
  assert.equal(await page.project(), expected(p, [{ type: 'slip', id, in: 30 }]));
});

test('重选时段窗口开着时：时间轴的键不起作用；空格只放框里那一段、放完停下；回车确认、Esc 取消', { skip }, async () => {
  const p = await cuts(dir), b = p.tracks[0].items[1];
  await page.open(p);
  await page.click(await page.clip(b.id));
  await rightClick(await page.clip(b.id));
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  await page.key('Delete');
  await page.key('KeyB');
  assert.equal(await page.project(), expected(p, []));
  await page.key('Space');
  await until(`!document.querySelector('.rs-video').paused`);
  await until(`document.querySelector('.rs-video').paused`);
  // 放完回到框头（素材第 0.5 秒）
  const t = await page.run(`document.querySelector('.rs-video').currentTime`);
  assert.ok(Math.abs(t - (15.5 / 30)) < .05, String(t));
  await page.key('Escape');
  assert.equal(await page.run('document.getElementById("reselect-dialog")'), null);
  await rightClick(await page.clip(b.id));
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  const strip = await page.rect('.rs-strip');
  await page.drag(await page.rect('.rs-window'), { x: strip.right + 40, y: strip.y });
  await page.key('Enter');
  assert.equal(await page.project(), expected(p, [{ type: 'slip', id: b.id, in: 30 }]));
});

test('右键菜单：菜单里的删除跟快捷键一样；锁定轨道上的片段没有菜单；Esc、点别处收起', { skip }, async () => {
  const p = await cuts(dir), [a, b] = p.tracks[0].items;
  await page.open(p);
  await rightClick(await page.clip(a.id));
  await page.clickOn('.clip-menu [data-menu="delete"]');
  assert.equal(await page.project(), expected(p, [{ type: 'delete', ids: [a.id] }]));
  await rightClick(await page.clip(b.id));
  await page.key('Escape');
  assert.equal(await page.run('document.querySelector(".clip-menu")'), null);
  await rightClick(await page.clip(b.id));
  await page.click({ x: 5, y: 5 });
  assert.equal(await page.run('document.querySelector(".clip-menu")'), null);
  const locked = await cuts(dir);
  locked.tracks[0].locked = true;
  await page.open(locked);
  await rightClick(await page.clip(locked.tracks[0].items[0].id));
  assert.equal(await page.run('document.querySelector(".clip-menu")'), null);
});

test('字幕：播放器画的字跟成片同一帧一样多，没字的帧两边都没有；两条字幕的字形不一样', { skip }, async () => {
  const p = await captions(dir), out = path.join(dir, '字幕.mp4');
  await exportProject(p, out);
  await page.open(p);
  const { x, y, w, h } = CAPTION;
  const mask = async f => {
    await page.run(`vibecut.seek(${f})`); await page.run(`vibecut.painted(${f})`);
    return page.run(`(() => { const d = document.getElementById('picture').getContext('2d').getImageData(${x}, ${y}, ${w}, ${h}).data, m = [];
      for (let i = 0; i < d.length; i += 4) m.push(d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200 ? 1 : 0); return m; })()`);
  };
  const share = m => m.reduce((a, b) => a + b, 0) / m.length;
  for (const f of [5, 25, 45, 55]) {
    const shown = share(await mask(f)), made = await whiteIn(out, Math.max(0, (f - .2) / p.fps), CAPTION);
    assert.ok(Math.abs(shown - made) < .03, `第 ${f} 帧：播放器 ${shown.toFixed(3)}，成片 ${made.toFixed(3)}`);
  }
  const [a, b] = [await mask(25), await mask(45)];
  assert.ok(a.filter((v, i) => v !== b[i]).length > a.length * .02, '两条字幕画出来一样');
});

// 屏幕上一小块（中心在 at，10×10）截下来是什么颜色
let shots = 0;
async function onScreen(at) {
  const box = { x: Math.round(at.x) - 5, y: Math.round(at.y) - 5, width: 10, height: 10, scale: 1 };
  const data = (await page.b.send('Page.captureScreenshot', { format: 'png', clip: box })).result.data;
  const file = path.join(dir, `shot-${++shots}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  return nearest(await colorIn(file, 0, { x: 0, y: 0, w: 10, h: 10 }));
}
// 等缩略图的拼图都载入
const thumbsReady = () => page.run(`Promise.all([...new Set([...document.querySelectorAll('.tl-film i, .tile-thumb')].map(el => el.style.backgroundImage.slice(5, -2)))].map(src => { const img = new Image(); img.src = src; return img.decode(); })).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);

test('缩略图：时间轴上红、绿、蓝三段各是自己的画面，素材格也是；图片片段是那张图', { skip }, async () => {
  const p = await cuts(dir);
  await page.open(p);
  await thumbsReady();
  const [a, b, c] = p.tracks[0].items;
  for (const [item, color] of [[a, 'red'], [b, 'green'], [c, 'blue']]) assert.equal(await onScreen(await page.clip(item.id, null, .7)), color);
  for (const [id, color] of [['m1', 'red'], ['m2', 'green'], ['m3', 'blue']]) assert.equal(await onScreen(await page.rect(`.tile[data-media="${id}"] .tile-thumb`)), color);
  const q = await still(dir);
  await page.open(q);
  await thumbsReady();
  assert.equal(await onScreen(await page.clip(q.tracks[0].items[0].id, null, .7)), 'green');
});

test('缩略图跟着用的是素材哪一段：入点在后半的是后半的画面，2 倍速的一段里前后都有，定格的整段是定住的那一帧；拖左边裁掉前半，剩下的是后半的画面', { skip }, async () => {
  // 素材前 1 秒绿、后 1 秒青
  const p = createProject({ name: '缩略图', width: 270, height: 360 }), file = await solid({ dir, color: 'green', then: 'cyan', hz: 0, seconds: 2, width: 270, height: 360, name: 'thumb-two.mp4' });
  p.media.m1 = { name: '绿青', url: pathToFileURL(file).href, duration: 60, video: true, audio: false, width: 270, height: 360 };
  p.seq = 10;
  const items = [{ start: 0, duration: 20 }, { start: 20, duration: 20, in: 40 }, { start: 40, duration: 30, speed: 2 }, { start: 70, duration: 30, in: 45, freeze: true }, { start: 100, duration: 60 }].map(x => makeItem(p, { media: 'm1', ...x }));
  p.tracks[0].items.push(...items);
  await page.open(p);
  await thumbsReady();
  const [head, tail, fast, frozen, whole] = items;
  const at = (c, f) => page.clip(c.id, f, .7);
  assert.equal(await onScreen(await at(head, 5)), 'green');
  assert.equal(await onScreen(await at(tail, 25)), 'cyan');
  assert.equal(await onScreen(await at(fast, 43)), 'green');
  assert.equal(await onScreen(await at(fast, 66)), 'cyan');
  assert.equal(await onScreen(await at(frozen, 75)), 'cyan');
  assert.equal(await onScreen(await at(frozen, 95)), 'cyan');
  assert.equal(await onScreen(await at(whole, 105)), 'green');
  // 拖着左边往右 36 帧（还没松手；主轨磁吸开着，片段左边不动、变短）：片段开头已经是后半的画面
  const edge = await page.clip(whole.id, 100, .7), to = { x: edge.x + 36 * 4, y: edge.y };
  // 挨着前一段：按在剪切点偏右一点是裁它（正在剪切点上是挪剪切点）
  await page.b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: edge.x + 6, y: edge.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) await page.b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x + 6 + (to.x - edge.x) * i / 6, y: edge.y, button: 'left', buttons: 1 });
  await thumbsReady();
  assert.equal(await onScreen({ x: edge.x + 12, y: edge.y }), 'cyan');
  await page.b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x + 6, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  await thumbsReady();
  assert.equal(await onScreen({ x: edge.x + 12, y: edge.y }), 'cyan');
  assert.equal(await page.project(), expected(p, [{ type: 'trim', id: whole.id, edge: 'start', delta: 36 }]));
});

// 片段 id 第 f 帧那一列波形画了多高（0 到 1）；没画回 -1
const waveAt = async (id, f) => {
  const pt = await page.clip(id, f, .5);
  return page.run(`(() => { const c = document.querySelector('.tl-clip[data-id="${id}"] .tl-wave'); if (!c || !c.width) return -1;
    const r = c.getBoundingClientRect(), x = Math.min(c.width - 1, Math.round((${pt.x} - r.left) * c.width / r.width)), d = c.getContext('2d').getImageData(x, 0, 1, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n / c.height; })()`);
};
const wavesReady = () => page.run(`new Promise((r, no) => { const end = Date.now() + 20000; const t = setInterval(() => { const all = [...document.querySelectorAll('.tl-wave')]; if (all.length && all.every(c => c.dataset.range)) { clearInterval(t); r(true); } else if (Date.now() > end) { clearInterval(t); no(new Error('波形没画出来')); } }, 20); })`);

test('波形：音频片段上画素材的声音，没声的地方是平的；音量调小波形变矮，淡入那头从零长起来；重选时段窗口里是整条素材的波形', { skip }, async () => {
  // 素材前 1 秒没声、后 1 秒 440 Hz
  const file = path.join(dir, 'wave.wav');
  await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=if(gte(t\\,1)\\,0.8*sin(2*PI*440*t)\\,0):s=48000:d=2', file], e => e ? reject(e) : resolve()));
  const p = createProject({ name: '波形', width: 270, height: 360 });
  p.media.m1 = { name: '声音', url: pathToFileURL(file).href, duration: 60, video: false, audio: true, width: 0, height: 0 };
  p.seq = 10;
  const loud = makeItem(p, { kind: 'audio', start: 0, duration: 60, media: 'm1' });
  const soft = makeItem(p, { kind: 'audio', start: 60, duration: 60, media: 'm1', props: { volume: .25 } });
  const faded = makeItem(p, { kind: 'audio', start: 120, duration: 60, media: 'm1', props: { fadeIn: 60 } });
  p.tracks.push({ id: 't2', type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [loud, soft, faded], extra: {} });
  await page.open(p);
  await wavesReady();
  assert.ok(await waveAt(loud.id, 15) < .05, '没声的地方');
  const full = await waveAt(loud.id, 45);
  assert.ok(full > .6, `有声的地方 ${full}`);
  const quiet = await waveAt(soft.id, 105);
  assert.ok(quiet < full * .7 && quiet > .2, `音量 0.25：${quiet}`);
  const [early, late] = [await waveAt(faded.id, 155), await waveAt(faded.id, 178)];
  assert.ok(early < late * .85 && late > full * .9, `淡入：${early} ${late}`);
  await rightClick(await page.clip(loud.id, 30));
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  const halves = await page.run(`new Promise((r, no) => { const end = Date.now() + 20000; const t = setInterval(() => { const c = document.querySelector('.rs-thumbs.wave'); if (c) { clearInterval(t); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, w = c.width, count = (a, b) => { let n = 0; for (let y = 0; y < c.height; y++) for (let x = a; x < b; x++) if (d[(y * w + x) * 4 + 3]) n++; return n; }; r([count(0, w / 2 - 4), count(w / 2 + 4, w)]); } else if (Date.now() > end) { clearInterval(t); no(new Error('窗口里没有波形')); } }, 20); })`);
  assert.ok(halves[1] > halves[0] * 10, `重选时段的波形：${halves}`);
  await page.clickOn('.rs-cancel');
});

test('声音的样子：视频片段底下一条波形（换过声音的画换上的那份）；节拍点跟着素材，重选时段以后还在咔哒上；淡入淡出两头有斜线；轨道静音波形变淡；纯音频的重选时段窗口没有黑画面', { skip }, async () => {
  const click = path.join(dir, 'beat-click.wav'), quiet = path.join(dir, 'beat-quiet.wav');
  const ff = args => new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-v', 'error', ...args], e => e ? reject(e) : resolve()));
  await ff(['-f', 'lavfi', '-i', 'aevalsrc=0.9*sin(2*PI*1000*t)*exp(-mod(t\\,0.5)*40):s=48000:d=6', click]);
  await ff(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '6', quiet]);
  const vid = await solid({ dir, color: 'blue', hz: 440, seconds: 6, width: 270, height: 360, name: 'beat-video.mp4' });
  const p = createProject({ name: '声音样子', width: 270, height: 360 });
  p.media.m1 = { name: '咔哒', url: pathToFileURL(click).href, duration: 180, video: false, audio: true, width: 0, height: 0 };
  p.media.m2 = { name: '蓝', url: pathToFileURL(vid).href, duration: 180, video: true, audio: true, width: 270, height: 360 };
  p.media.m3 = { name: '静', url: pathToFileURL(quiet).href, duration: 180, video: false, audio: true, width: 0, height: 0 };
  p.seq = 10;
  const loud = makeItem(p, { media: 'm2', start: 0, duration: 60 }), hushed = makeItem(p, { media: 'm2', start: 60, duration: 60, props: { sound: 'm3' } });
  const beat = makeItem(p, { kind: 'audio', media: 'm1', start: 0, duration: 120, in: 20, props: { beats: [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165], fadeIn: 30, fadeOut: 15 } });
  p.tracks[0].items.push(loud, hushed);
  p.tracks.push({ id: 't2', type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [beat], extra: {} });
  await page.open(p);
  await wavesReady();
  // 视频片段：底下有波形；换成静音那份的没有
  assert.ok(await waveAt(loud.id, 30) > .3, '视频片段的波形');
  const hush = await waveAt(hushed.id, 90);
  assert.ok(hush >= 0 && hush < .05, `换上的静音 ${hush}`);
  // 节拍点：素材第 15 帧起每 15 帧一个，片段从素材第 20 帧用起 → 片段里第 10、25、40……帧
  const dots = () => page.run(`[...document.querySelectorAll('.tl-clip[data-id="${beat.id}"] .tl-beat')].map(k => Math.round(parseFloat(k.style.left) / vibecut.ppf))`);
  assert.deepEqual((await dots()).slice(0, 3), [10, 25, 40]);
  await page.run(`vibecut.act({ type: 'slip', id: '${beat.id}', in: 26 })`);
  assert.deepEqual((await dots()).slice(0, 3), [4, 19, 34], '重选时段以后');
  // 淡入淡出：两头各一条，宽度是淡多长
  const fadeW = side => page.run(`Math.round(parseFloat(document.querySelector('.tl-clip[data-id="${beat.id}"] .tl-fade.${side}').style.width) / vibecut.ppf)`);
  assert.deepEqual([await fadeW('in'), await fadeW('out')], [30, 15]);
  // 静音轨道：波形变淡
  const opacity = () => page.run(`getComputedStyle(document.querySelector('.tl-clip[data-id="${beat.id}"] .tl-wave')).opacity`);
  assert.equal(await opacity(), '1');
  await page.run(`vibecut.act({ type: 'trackFlag', id: 't2', key: 'muted' })`);
  await wavesReady();
  assert.ok(Number(await opacity()) < .5);
  // 重选时段窗口：纯音频没有画面框，框外面压暗
  await rightClick(await page.clip(beat.id, 60));
  await page.clickOn('.clip-menu [data-menu="reselect"]');
  assert.equal(await page.run(`document.querySelector('#reselect-dialog .rs-screen').getBoundingClientRect().height`), 0);
  assert.ok(await page.run(`document.querySelectorAll('#reselect-dialog .rs-shade').length`) === 2);
  await page.clickOn('.rs-cancel');
});

test('睡下后直接按空格播放：自动唤醒并正常播起来、画面不黑', { skip }, async () => {
  await page.open(await cuts(dir));
  assert.equal(await shown(15), 'red');
  await page.run('window.cupcatSleep()');
  await page.key('Space');
  await until('vibecut.playhead >= 35');
  await page.key('Space');
  const f = await page.playhead();
  assert.equal(await shown(f), f < 60 ? 'green' : 'blue');
});
