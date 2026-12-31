// 剪辑的界面和 Agent 的命令行共用一个工程文件：界面每步存进文件，命令改了界面跟着变（不用刷新）、还能撤销；
// Agent 占着锁时界面改不了、能放，解开后能改；界面正拖着时工程被改了，拖动作废。在无界面 Chrome 里真点真按。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { editor, sample } from './engine-page.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { readDoc, writeDoc, edit, hold } from '../../../vibecut/engine/store.mjs';
import { existsSync } from 'node:fs';
import { CHROME, settle } from './browser.mjs';
import { until as waitFor } from './until.mjs';

const skip = !existsSync(CHROME) && '这台机器上没有 Chrome，跳过';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs');
const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, stdout, stderr) => e ? reject(new Error(stderr || e.message)) : resolve(stdout.trim())));
const A = 'c4';
let ed, dir, n = 0;
test.before(async () => { if (!skip) ed = await editor(); dir = await mkdtemp(path.join(tmpdir(), 'vibecut-ui-agent-')); });
test.after(async () => { await ed?.close(); await rm(dir, { recursive: true, force: true }); });

// 示例工程存成文件，按文件打开
async function open() {
  const file = path.join(dir, `工程${++n}.otio`), p = sample();
  // 示例里手写的编号比流水号大，存之前补上
  p.seq = 20;
  await writeDoc(file, p, { rev: null });
  await ed.openFile(file, p);
  return file;
}
const main = p => p.tracks.find(t => t.role === 'main').items.map(c => [c.start, c.duration]);
const onDisk = async file => main((await readDoc(file)).project);
const onPage = async () => main(JSON.parse(await ed.project()));
const until = cond => ed.run(`new Promise((r, no) => { const end = Date.now() + 20000; const t = setInterval(() => { if (${cond}) { clearInterval(t); r(true); } else if (Date.now() > end) { clearInterval(t); no(new Error(${JSON.stringify(`等不到：${cond}`)})); } }, 20); })`);

test('切走睡下：停播、关掉推送和读素材的连接；睡着时命令改了工程，切回来醒了看得到，画面照旧', { skip }, async () => {
  const file = await open();
  const conns = () => ed.inflight();
  await waitFor(async () => (await conns()).watch >= 1);
  assert.equal((await conns()).watch, 1, '开着时连着推送');
  await ed.run('vibecut.seek(10)'); await ed.run('vibecut.painted(10)');
  assert.deepEqual(ed.hosts(), ['file:localhost', 'watch:localhost'], '页面在 127.0.0.1，读素材和推送走 localhost（另算六条连接）');
  await ed.run('window.cupcatSleep()');
  await waitFor(async () => !(((await conns()).watch || (await conns()).file)));
  assert.deepEqual(await conns(), { file: 0, watch: 0 }, '睡下以后一条连接都不占');
  await cli('do', file, '{"type":"split","ids":[],"at":100}');
  // 界面只从推送连接里听到工程变了；命令做完时推送一条都没连着，变化就送不到界面（不用等一会儿再看）
  assert.deepEqual(await conns(), { file: 0, watch: 0 }, '命令改工程时界面没连着推送');
  assert.notDeepEqual(await onPage(), await onDisk(file), '睡着时不跟');
  await ed.run('window.cupcatWake()');
  await until(`JSON.stringify(${JSON.stringify(await onDisk(file))}) === JSON.stringify(vibecut.project.tracks.find(t => t.role === 'main').items.map(c => [c.start, c.duration]))`);
  assert.equal((await conns()).watch, 1, '醒了接上推送');
  await ed.run('vibecut.seek(12)'); await ed.run('vibecut.painted(12)');
});

test('界面切一刀，文件里就有；命令再切一刀，界面不用刷新跟着有；界面撤销掉命令那一步，文件也回去', { skip }, async () => {
  const file = await open();
  await ed.seek(30);
  await ed.key('Mod+KeyB');
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onDisk(file), [[0, 30], [30, 60], [90, 60], [150, 120]]);
  await cli('do', file, '{"type":"split","ids":[],"at":200}');
  await until('vibecut.project.tracks.find(t => t.role === "main").items.length === 5 && !vibecut.locked');
  assert.deepEqual(await onPage(), [[0, 30], [30, 60], [90, 60], [150, 50], [200, 70]]);
  await ed.key('Mod+KeyZ');
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onDisk(file), [[0, 30], [30, 60], [90, 60], [150, 120]]);
  // 命令接着在界面撤销以后的工程上改
  await cli('do', file, '{"type":"split","ids":[],"at":100}');
  assert.deepEqual(await onDisk(file), [[0, 30], [30, 60], [90, 10], [100, 50], [150, 120]]);
});

test('Agent 占着锁：整页压一层、正中牌子写着 Agent 正在做什么，按键、拖动都改不了，照样能放；解开以后那条收起、能改、存得进', { skip }, async () => {
  const file = await open(), before = await onDisk(file);
  const lease = await hold(file, 'agent', { grace: 100, what: '去停顿「口播」' });
  await until('vibecut.locked');
  await until(`document.querySelector('#agent-doing b')?.textContent === 'Agent 正在去停顿「口播」'`);
  assert.equal(await ed.run(`getComputedStyle(document.getElementById('agent-doing')).display !== 'none'`), true);
  // 整页压着一层：时间线、素材栏上点到的都是这层，不是底下的东西
  assert.equal(await ed.run(`[[20, innerHeight - 20], [innerWidth - 20, 60]].every(([x, y]) => document.elementFromPoint(x, y)?.id === 'agent-doing')`), true);
  await ed.seek(30);
  await ed.key('Mod+KeyB');
  const a = await ed.clip(A);
  await ed.drag(a, { x: a.x + 200, y: a.y });
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onPage(), before);
  assert.deepEqual(await onDisk(file), before);
  await ed.key('Space');
  await until('vibecut.rate > 0 && vibecut.playhead > 32');
  await ed.key('Space');
  await lease.release();
  await until('!vibecut.locked');
  assert.equal(await ed.run(`getComputedStyle(document.getElementById('agent-doing')).display`), 'none');
  await ed.seek(30);
  await ed.key('Mod+KeyB');
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onDisk(file), [[0, 30], [30, 60], [90, 60], [150, 120]]);
});

test('界面正拖着一段，工程被 Agent 改了：拖动作废，界面是文件里的样子，松手也不改', { skip }, async () => {
  const file = await open();
  const a = await ed.clip(A), m = (type, x) => ed.b.send('Input.dispatchMouseEvent', { type, x, y: a.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await m('mousePressed', a.x);
  await m('mouseMoved', a.x + 60);
  await m('mouseMoved', a.x + 400);
  await edit(file, p => apply(p, { type: 'split', ids: [], at: 200 }), { held: true });
  await until('vibecut.project.tracks.find(t => t.role === "main").items.length === 4');
  await m('mouseReleased', a.x + 400);
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onPage(), [[0, 90], [90, 60], [150, 50], [200, 70]]);
  assert.deepEqual(await onDisk(file), [[0, 90], [90, 60], [150, 50], [200, 70]]);
});

test('界面存的时候 Agent 刚好占上了锁：锁着时不写，这一步留在界面上，解锁后存上，界面和文件一致', { skip }, async () => {
  const file = await open(), before = await onDisk(file);
  // 占上锁马上按键：页面多半还没收到通知，存的时候被服务挡回来、留着等解锁；收到了就是按键直接不让做
  const lease = await hold(file, 'agent', { grace: 50 });
  await ed.seek(30);
  await ed.key('Mod+KeyB');
  await ed.run('vibecut.saved()');
  await until('vibecut.locked');
  assert.deepEqual(await onDisk(file), before);
  const kept = await onPage();
  await lease.release();
  await until('!vibecut.locked');
  await ed.run('vibecut.saved()');
  assert.deepEqual(await onDisk(file), kept);
  assert.deepEqual(await onPage(), kept);
});

test('Agent 占着锁时点片段：选中的不变、播放头不动；改东西的按钮看得出点不了', { skip }, async () => {
  const file = await open();
  await ed.click(await ed.clip(A));
  const lease = await hold(file, 'agent', { grace: 100 });
  try {
    await until('vibecut.locked');
    await ed.click(await ed.clip('c5'));
    assert.deepEqual(await ed.run('vibecut.selected'), [A]);
    assert.equal(await ed.run('vibecut.playhead'), 0);
    assert.ok(Number(await ed.run(`getComputedStyle(document.querySelector('[data-action="delete"]')).opacity`)) < .5);
  } finally { await lease.release(); }
  await until('!vibecut.locked');
});

test('侧栏「发布」：一行标题框、一行标签（× 删、+ 加）、排期（时刻、平台），改了写回交付清单、别的照留；三版封面竖的在左、两张横的在右边叠着；点封面弹出来看；清单指出项目目录的图不送', { skip }, async () => {
  const proj = path.join(dir, '某支视频');
  await mkdir(path.join(proj, 'project'), { recursive: true });
  await mkdir(path.join(proj, 'final'), { recursive: true });
  const png = (file, size) => new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=orange:s=${size}`, '-frames:v', '1', file], e => (e ? no(e) : ok())));
  await png(path.join(proj, 'final', '封面-3x4.png'), '60x80');
  await png(path.join(proj, 'final', '封面-4x3.png'), '80x60');
  await png(path.join(proj, 'final', '封面-16x9.png'), '160x90');
  await png(path.join(dir, '外面.png'), '10x10');
  const list = path.join(proj, 'project', 'deliverables.json');
  await writeFile(list, JSON.stringify({
    revision: 3,
    covers: [{ name: '竖版 3:4', path: 'final/封面-3x4.png' }, { name: '横版 4:3', path: 'final/封面-4x3.png' }, { name: '横版 16:9', path: 'final/封面-16x9.png' }, { name: '外面', path: '../外面.png' }],
    copy: [{ name: '配文', text: '第一行' }, { name: '标题', text: '这是标题' }],
    tags: ['甲', '乙'],
  }));
  const file = path.join(proj, 'project', '工程.otio'), p = sample();
  p.seq = 20;
  await writeDoc(file, p, { rev: null });
  await ed.openFile(file, p);
  await ed.clickOn('#side-tabs [data-tab="publish"]');
  await until(`document.querySelectorAll('#publish .pub-covers img').length === 3 && [...document.querySelectorAll('#publish .pub-covers img')].every(i => i.naturalWidth)`);
  assert.equal(await ed.run(`document.querySelector('#publish .pub-title').value`), '这是标题');
  assert.equal(await ed.run(`document.querySelectorAll('#publish textarea, #publish .side-block').length`), 0);
  const tagTexts = () => ed.run(`JSON.stringify([...document.querySelectorAll('#publish .tag-text')].map(t => t.textContent))`).then(JSON.parse);
  assert.deepEqual(await tagTexts(), ['甲', '乙']);

  const [left, top, bottom] = JSON.parse(await ed.run(`JSON.stringify([...document.querySelectorAll('#publish .pub-covers img')].map(i => { const r = i.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }))`));
  assert.ok(left[2] <= top[0] && left[2] <= bottom[0], `竖的在左：${JSON.stringify([left, top, bottom])}`);
  assert.ok(top[3] <= bottom[1], '两张横的上下叠着');
  assert.ok(Math.abs(left[3] - bottom[3]) <= 2 && Math.abs(left[1] - top[1]) <= 2, `竖的跟右边两张一样高：${JSON.stringify([left, top, bottom])}`);

  const saved = () => readFile(list, 'utf8').then(JSON.parse);
  await ed.run(`(() => { const t = document.querySelector('#publish .pub-title'); t.value = '  新的  标题 '; t.dispatchEvent(new Event('change')); })()`);
  await waitFor(async () => (await saved()).copy[0].text === '新的 标题');
  let now = await saved();
  assert.deepEqual(now.copy, [{ name: '标题', text: '新的 标题' }, { name: '配文', text: '第一行' }]);
  assert.equal(now.revision, 3);
  assert.equal(now.covers.length, 4);

  await ed.clickOn('#publish .tag:first-child .tag-x');
  await until(`document.querySelectorAll('#publish .tag').length === 1`);
  await ed.clickOn('#publish .tag-add');
  await until(`document.activeElement?.classList.contains('tag-input')`);
  await ed.type('丙');
  await ed.run(`document.querySelector('#publish .tag-input').blur()`);
  await until(`document.querySelectorAll('#publish .tag').length === 2 && document.querySelector('#publish .tag-add')`);
  assert.deepEqual(await tagTexts(), ['乙', '丙']);
  await waitFor(async () => (await saved()).tags.join() === '乙,丙');
  now = await saved();
  assert.deepEqual(now.tags, ['乙', '丙']);
  assert.equal(now.copy[0].text, '新的 标题');

  // 排期：没排过时刻是空的、平台除 X 都选上；去掉 TikTok 英文标题框藏起来，勾回来又露出来，填了写进清单「英文标题」；定个时刻、去掉两个平台，写回清单（UTC），标题标签照留
  assert.equal(await ed.run(`document.querySelector('#publish .pub-at').value`), '');
  const picked = () => ed.run(`JSON.stringify([...document.querySelectorAll('#publish .pub-platform')].map(b => [b.textContent, b.getAttribute('aria-pressed')]))`).then(JSON.parse);
  assert.deepEqual((await picked()).map(([n]) => n), ['抖音', '视频号', '小红书', 'B站', 'YouTube', 'X', 'TikTok']);
  assert.deepEqual((await picked()).map(([, on]) => on), ['true', 'true', 'true', 'true', 'true', 'false', 'true']);
  const enShown = () => ed.run(`!document.querySelector('#publish .pub-title-en').hidden`);
  assert.equal(await enShown(), true);
  await ed.clickOn('#publish .pub-platform[data-p="tiktok"]'); assert.equal(await enShown(), false);
  await ed.clickOn('#publish .pub-platform[data-p="tiktok"]'); assert.equal(await enShown(), true);
  await ed.run(`(() => { const t = document.querySelector('#publish .pub-title-en'); t.value = ' Do  stocks always go up? '; t.dispatchEvent(new Event('change')); })()`);
  await waitFor(async () => (await saved()).copy.some(c => c.name === '英文标题'));
  assert.deepEqual((await saved()).copy.slice(0, 2), [{ name: '标题', text: '新的 标题' }, { name: '英文标题', text: 'Do stocks always go up?' }]);
  await ed.run(`(() => { const t = document.querySelector('#publish .pub-at'); t.value = '2030-03-04T05:06'; t.dispatchEvent(new Event('change')); })()`);
  await waitFor(async () => (await saved()).plan?.at);
  assert.equal((await saved()).plan.at, new Date(2030, 2, 4, 5, 6).toISOString());
  await ed.clickOn('#publish .pub-platform[data-p="bilibili"]');
  await ed.clickOn('#publish .pub-platform[data-p="youtube"]');
  await waitFor(async () => (await saved()).plan.platforms.length === 4);
  now = await saved();
  assert.deepEqual(now.plan, { at: new Date(2030, 2, 4, 5, 6).toISOString(), platforms: ['douyin', 'wechat', 'xiaohongshu', 'tiktok'] });
  assert.deepEqual([now.copy[0].text, now.tags], ['新的 标题', ['乙', '丙']]);
  assert.equal(await ed.run(`document.querySelector('#publish .pub-platform[data-p="x"]').getAttribute('aria-pressed')`), 'false');

  // 分平台定时：展开后只列要发的平台，跟着上面的时刻；改一个只写那个平台，改上面的时刻别的跟着走、单独定的不动；点「跟随」去掉
  const row = p => `#publish .pub-each-row[data-p="${p}"]`, setAt = (q, v) => ed.run(`(() => { const t = document.querySelector('${q}'); t.value = '${v}'; t.dispatchEvent(new Event('change')); })()`);
  const eachNow = () => ed.run(`JSON.stringify([...document.querySelectorAll('#publish .pub-each-row')].filter(r => r.offsetParent).map(r => [r.dataset.p, r.querySelector('input').value, r.classList.contains('own')]))`).then(JSON.parse);
  const planIs = async (want, what) => { const got = await settle(async () => (await saved()).plan, x => JSON.stringify(x) === JSON.stringify(want)); assert.deepEqual(got, want, what); };
  assert.deepEqual(await eachNow(), [], '没单独定过就收着');
  await ed.clickOn('#publish .pub-each-open');
  assert.deepEqual(await eachNow(), ['douyin', 'wechat', 'xiaohongshu', 'tiktok'].map(p => [p, '2030-03-04T05:06', false]));
  await setAt(`${row('tiktok')} input`, '2030-03-05T07:00');
  const own = { tiktok: new Date(2030, 2, 5, 7).toISOString() };
  await planIs({ ...now.plan, times: own }, '只多了 TikTok 自己的时刻');
  await setAt('#publish .pub-at', '2030-03-04T09:00');
  assert.deepEqual(await eachNow(), [['douyin', '2030-03-04T09:00', false], ['wechat', '2030-03-04T09:00', false], ['xiaohongshu', '2030-03-04T09:00', false], ['tiktok', '2030-03-05T07:00', true]]);
  const moved = { at: new Date(2030, 2, 4, 9).toISOString(), platforms: now.plan.platforms };
  await planIs({ ...moved, times: own }, '改统一时刻，单独定的不动');
  assert.equal(await ed.run(`(() => { const p = document.querySelector('#publish'); return p.scrollWidth <= p.clientWidth; })()`), true, '侧栏里放得下');
  await ed.clickOn(`${row('tiktok')} .pub-each-back`);
  await planIs(moved, '跟回上面的时刻');
  assert.deepEqual((await eachNow()).at(-1), ['tiktok', '2030-03-04T09:00', false]);

  await ed.clickOn('#publish .pub-covers img:nth-child(2)');
  await until(`document.querySelector('dialog#viewer[open] img')?.naturalWidth === 80`);
  await ed.click({ x: 5, y: 5 });
  await until(`!document.querySelector('#viewer')`);
});
test('素材栏只露原片（有版本的那格叠着画），降噪、抠像这些版本不另占一格；选中一段在「属性」里点着换画面、声音，换了写进文件', { skip }, async () => {
  const file = path.join(dir, `工程${++n}.otio`), p = sample();
  p.media.m6 = { name: '口播（降噪）', url: 'file:///test/a.wav', duration: 1800, video: false, audio: true, from: 'm1', made: 'denoise-df3', label: '降噪' };
  p.media.m7 = { name: '口播（抠像）', url: 'file:///test/a.webm', duration: 200, video: true, audio: true, width: 1080, height: 1440, from: 'm1', offset: 0, made: 'matte-birefnet', label: '抠像' };
  p.seq = 20;
  await writeDoc(file, p, { rev: null });
  await ed.openFile(file, p);
  assert.deepEqual(await ed.run(`[...document.querySelectorAll('#media-list .tile')].map(t => t.dataset.media + (t.classList.contains('stack') ? '+' : ''))`), ['m2', 'm1+', 'm3']);
  await ed.click(await ed.clip(A));
  await ed.clickOn('#side-tabs [data-tab="props"]');
  const rows = () => ed.run(`[...document.querySelectorAll('#props .prop-choices[role="group"]')].map(group => [
    group.getAttribute('aria-label'),
    [...group.querySelectorAll('.prop-choice')].map(button => button.textContent + (button.getAttribute('aria-pressed') === 'true' ? '*' : '')),
  ])`);
  assert.deepEqual(await rows(), [['画面', ['原片*', '抠像']], ['声音', ['原声*', '降噪']]]);
  await ed.run(`[...document.querySelectorAll('#props .prop-choice')].find(b => b.textContent === '降噪').click()`);
  await ed.run('vibecut.saved()');
  assert.equal((await readDoc(file)).project.tracks.find(t => t.role === 'main').items.find(c => c.id === A).props.sound, 'm6');
  assert.deepEqual(await rows(), [['画面', ['原片*', '抠像']], ['声音', ['原声', '降噪*']]]);
  await ed.run(`[...document.querySelectorAll('#props .prop-choice')].find(b => b.textContent === '抠像').click()`);
  await ed.run('vibecut.saved()');
  const c = (await readDoc(file)).project.tracks.find(t => t.role === 'main').items.find(x => x.id === A);
  assert.deepEqual([c.media, c.in, c.props.sound], ['m7', 0, 'm6']);
  await ed.run(`[...document.querySelectorAll('#props .prop-choice')].find(b => b.textContent === '原声').click()`);
  await ed.run('vibecut.saved()');
  assert.equal((await readDoc(file)).project.tracks.find(t => t.role === 'main').items.find(x => x.id === A).props.sound, undefined);
  await ed.clickOn('#side-tabs [data-tab="media"]');
  assert.deepEqual(ed.b.errors, []);
});

test('推送中途断连并回 503：自动退避重连后对齐版本，外部改完工程首次拖拽直接停住不弹回', { skip }, async () => {
  const file = await open();
  await waitFor(async () => (await ed.inflight()).watch >= 1);
  assert.equal((await ed.inflight()).watch, 1);
  // 模拟服务重启：断掉当前 SSE，且下一次重连收到 503 让 EventSource 进入 CLOSED
  ed.breakWatch(1);
  await waitFor(async () => (await ed.inflight()).watch <= 0);
  // 期间后台改工程改变磁盘 rev
  await cli('do', file, '{"type":"split","ids":[],"at":200}');
  // 页面应自动重连并同步最新 rev 与工程内容，且等 cli 的宽限锁解开再拖
  await until('vibecut.project.tracks.find(t => t.role === "main").items.length === 4 && !vibecut.locked');
  await waitFor(async () => (await ed.inflight()).watch >= 1);
  assert.equal((await ed.inflight()).watch, 1);
  // 未选中文字片段 c7 首次拖拽，必须一次停住、不撞 409 弹回
  const t = await ed.clip('c7');
  await ed.drag(t, { x: t.x + 40 * 4, y: t.y });
  await ed.run('vibecut.saved()');
  assert.equal(JSON.parse(await ed.project()).tracks.find(tr => tr.id === 't9').items[0].start, 60);
  assert.equal((await readDoc(file)).project.tracks.find(tr => tr.id === 't9').items[0].start, 60);
  assert.deepEqual(ed.b.errors, []);
});

test('Agent 已经持锁时才新打开剪辑页：首屏立刻进入锁定态（无需等 SSE），拖动与快捷键均拦截', { skip }, async () => {
  const file = path.join(dir, `首屏锁${++n}.otio`), p = sample();
  p.seq = 20;
  await writeDoc(file, p, { rev: null });
  const before = await onDisk(file);
  const lease = await hold(file, 'agent', { lease: 4000, renew: 1000, grace: 100, what: '剪辑中' });
  try {
    await ed.openFile(file, p);
    assert.equal(await ed.run('vibecut.locked'), true, '首屏加载完毕即锁定');
    assert.equal(await ed.run('document.body.hasAttribute("data-locked")'), true);
    assert.equal(await ed.run(`document.querySelector('#agent-doing b')?.textContent`), 'Agent 正在剪辑中');
    const a = await ed.clip(A);
    await ed.drag(a, { x: a.x + 160, y: a.y });
    await ed.key('Mod+KeyB');
    await ed.run('vibecut.saved()');
    assert.deepEqual(await onDisk(file), before);
    assert.deepEqual(ed.b.errors, []);
  } finally {
    await lease.release();
  }
});
