// 发出去的批注怎么存到电脑（cue-kit.js 的 outbox）和电脑怎么收（edit/cue-store.mjs），接在一起测：回话丢了、页面关了、别处执行或删掉、断网攒多、开着两页，都不多一条不少一条。
import './isolate.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { goneWith, takeOps } from '../edit/cue-store.mjs';
import { until } from './until.mjs';

const KIT = await readFile(new URL('../../../vibecut/engine/web/cue-kit.js', import.meta.url), 'utf8');
// 一台设备：几个页面共用的 localStorage，别的页面改了会收到 storage 事件
function device({ room = Infinity } = {}) {
  const kept = new Map(), pages = new Set();
  const page = (post, key = 'cues.x') => {
    const heard = [], self = { gone: false }, tell = k => { for (const p of pages) if (p !== self && !p.gone) for (const [t, f] of p.heard) if (t === 'storage') f({ key: k }); };
    self.heard = heard;
    const localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { if (v.length > room) throw new Error('满了'); kept.set(k, v); tell(k); }, removeItem: k => { kept.delete(k); tell(k); } };
    const window = { addEventListener: (t, f) => heard.push([t, f]) }, document = { hidden: false, addEventListener() {}, documentElement: { lang: 'zh' } };
    // 关掉的页面：定时器、回话都不再有动静
    const ctx = vm.createContext({ window, document, localStorage, console, setTimeout: (f, ms) => { const t = setTimeout(() => { if (!self.gone) f(); }, Math.min(ms, 5)); t.unref?.(); return t; }, clearTimeout });
    vm.runInContext(KIT, ctx);
    const box = window.cueKit.outbox({ post: async b => { const r = await post(JSON.parse(JSON.stringify(b))); return self.gone ? new Promise(() => {}) : r; }, changed() {} });
    box.open(key); pages.add(self);
    return Object.assign(box, { shut: () => { self.gone = true; } });
  };
  return { kept, page };
}
function computer() {
  const at = { cues: [], rev: '', log: { ops: [], gone: [] }, sent: [], posts: [] };
  at.save = body => { at.posts.push(body.ops.length); const got = takeOps(at, body.ops); Object.assign(at, { cues: got.cues, log: got.log, rev: `${at.rev}x` }); return { ok: true, status: 200, j: { cues: at.cues, rev: at.rev, done: got.done, bad: got.bad } }; };
  at.run = () => { at.sent.push(...at.cues.map(c => c.note)); at.log = goneWith(at.log, at.cues); at.cues = []; at.rev += 'z'; };
  at.erase = id => { at.log = goneWith(at.log, at.cues.filter(c => c.id === id)); at.cues = at.cues.filter(c => c.id !== id); };
  return at;
}
const cue = (id, note, more = {}) => ({ id, time: 3, note, ...more }), clear = box => until(async () => await box.settle() && !box.list.some(c => box.of(c.id)), '都存好');

test('电脑存上了、回话没到页面就关了：别处执行掉、删掉以后重开，不会又冒出来再交一次', async () => {
  for (const how of ['run', 'erase']) {
    const pc = computer(), dev = device(); let lose = true;
    const a = dev.page(async b => { const r = pc.save(b); return lose ? new Promise(() => {}) : r; });
    a.take([], ''); a.put(cue('c1', '放大')); await until(() => pc.cues.length === 1, '电脑存上了'); a.shut(); lose = false;
    assert.ok(dev.kept.size, '本机还留着'); if (how === 'run') pc.run(); else pc.erase('c1');
    const b = dev.page(pc.save); b.take(pc.cues, pc.rev); await clear(b);
    assert.deepEqual([pc.cues, b.list.length, dev.kept.size], [[], 0, 0], how); pc.run(); assert.deepEqual(pc.sent, how === 'run' ? ['放大'] : []);
  }
});

test('回话断了、页面没关：别处已经执行掉，重试也不加回去；执行以后真改过的照收', async () => {
  const pc = computer(), dev = device(); let lose = 1;
  const a = dev.page(async b => { const r = pc.save(b); if (lose-- > 0) { pc.run(); return null; } return r; });
  a.take([], ''); a.put(cue('c1', '放大')); await clear(a); assert.deepEqual([pc.cues, pc.sent], [[], ['放大']]);
  a.put(cue('c1', '放大')); await clear(a); assert.deepEqual(pc.cues, [], '没改什么又发一次，不重复交');
  a.put(cue('c1', '再放大')); await clear(a); assert.deepEqual(pc.cues.map(c => c.note), ['再放大']);
});

test('只改了圈的位置、笔数没变：回话断了再存，圈是新的；别处改过别的条也不影响', async () => {
  const pc = computer(), dev = device(), one = [[[0.1, 0.1], [0.2, 0.2]]], two = [[[0.7, 0.7], [0.8, 0.8]]]; let fail = 0;
  const a = dev.page(async b => { if (fail-- > 0) { pc.save({ ops: [{ op: 'other-1', id: 'c2', cue: cue('c2', '别处加的') }] }); return null; } return pc.save(b); });
  a.take([], ''); a.put(cue('c1', '圈这里', { marks: one })); await clear(a);
  fail = 1; a.put(cue('c1', '圈这里', { marks: two })); await clear(a);
  assert.deepEqual([pc.cues.find(c => c.id === 'c1').marks, [...a.list].map(c => c.id).join()], [two, 'c1,c2']);
});

test('同一个页面后改的先到，先发的那次晚到了不盖回去；删了以后晚到的也不加回来', () => {
  let at = { cues: [], log: { ops: [], gone: [] } }; const go = (...ops) => { at = takeOps(at, ops); return at; };
  go({ op: 'p-2', id: 'a', cue: cue('a', '新的') }); assert.deepEqual([go({ op: 'p-1', id: 'a', cue: cue('a', '旧的') }).done, at.cues[0].note], [['p-1'], '新的']);
  go({ op: 'p-3', id: 'a', cue: null }); go({ op: 'p-2', id: 'a', cue: cue('a', '新的') }, { op: 'p-1', id: 'a', cue: cue('a', '旧的') }); assert.deepEqual(at.cues, []);
  assert.equal(go({ op: 'q-1', id: 'b', cue: { id: 'b', time: 1 } }, { op: 'q-2', id: 'c', cue: cue('c', '好的') }).bad.length, 1); assert.deepEqual(at.cues.map(c => c.id), ['c'], '一条收不了不连累别的');
});

test('正在转字、传素材时关了页面：写好的字和圈还在，写明哪样没成；接着写完再发就存上，取消不发就不交', async () => {
  const pc = computer(), dev = device(), a = dev.page(pc.save), marks = [[[0.1, 0.1], [0.2, 0.2]]]; a.take([], '');
  a.put(cue('c1', '这里', { marks }), { shot: 'data:a', later: new Promise(() => {}), say: { doing: '识别中', text: '这里' } });
  a.put(cue('c2', '换成这张'), { later: new Promise(() => {}), say: { doing: '素材在传', text: '换成这张' } });
  a.shut(); const b = dev.page(pc.save); b.take([], '');
  assert.deepEqual(JSON.parse(JSON.stringify([b.list.map(c => [c.note, c.marks]), ['c1', 'c2'].map(id => [b.of(id).state, b.of(id).why]), b.back('c1')])), [[['这里', marks], ['换成这张', null]], [['undone', '没转成字'], ['undone', '素材没传上']], null]);
  assert.equal(await b.settle(), false, '没弄完的不交'); assert.deepEqual(pc.posts, []);
  b.put(cue('c1', '这里放大', { marks })); await until(() => pc.cues.length === 1, '存上'); b.drop('c2'); await clear(b); assert.deepEqual([pc.cues.map(c => c.note), dev.kept.size], [['这里放大'], 0]);
});

test('断网攒了几十条带画面的：分批交，每批不超过上限；有一条老是存不上，别的照样存上', async () => {
  const pc = computer(), dev = device(), shot = `data:image/jpeg;base64,${'A'.repeat(450e3)}`; let down = true, most = 0;
  const a = dev.page(async b => { if (down) return null; const n = JSON.stringify(b).length; most = Math.max(most, n); if (n > 12e6) return null; if (b.ops.some(o => o.id === 'c7')) return { ok: false, status: 500, j: {} }; return pc.save(b); });
  a.take([], ''); for (let i = 0; i < 40; i++) a.put(cue(`c${i}`, `第 ${i} 条`), { shot });
  await until(() => a.of('c39')?.state === 'stuck' || a.of('c0')?.state === 'stuck', '断着'); down = false; a.retry();
  await until(() => pc.cues.length === 39, () => `别的都存上，现在 ${pc.cues.length} 条`); assert.ok(most < 4e6, `一次 ${most}`); assert.equal(a.of('c7').state, 'stuck');
});

test('本机放不下画面：先舍画面，字和圈都留着', () => {
  const dev = device({ room: 3000 }), a = dev.page(async () => null);
  for (let i = 0; i < 4; i++) a.put(cue(`c${i}`, `第 ${i} 条`), { shot: 'x'.repeat(1200) });
  assert.deepEqual(JSON.parse(dev.kept.get('cues.x')).map(e => [e.cue.note, !!e.shot]), [['第 0 条', false], ['第 1 条', false], ['第 2 条', true], ['第 3 条', true]]);
});

test('同一条视频开着两页：一页存完不删另一页没存上的；认来的跟着原来那页走，删了、弄完了都不会再冒出来', async () => {
  const pc = computer(), dev = device(); let down = true;
  const a = dev.page(async b => (down ? null : pc.save(b))), b = dev.page(pc.save); a.take([], ''); b.take([], '');
  a.put(cue('a1', '断着写的')); await until(() => a.of('a1').state === 'stuck', '没存上');
  b.put(cue('b1', '另一页写的')); await clear(b); assert.deepEqual(JSON.parse(dev.kept.get('cues.x')).map(e => e.id), ['a1'], '那条的备份还在');
  // 第三页打开：认来 a 的两条（一条没弄完）；a 删掉、弄完，这页跟着变
  let done; a.put(cue('a2', '半句'), { later: new Promise(r => { done = r; }), say: { doing: '识别中', text: '半句' } });
  const c = dev.page(async () => null); c.take(pc.cues, pc.rev); assert.deepEqual(['a1', 'a2'].map(id => c.of(id)?.id), ['a1', 'a2']);
  down = false; a.drop('a1'); done({ ok: true, text: '半句说完了' }); await clear(a);
  assert.deepEqual([pc.cues.map(x => x.note).sort(), c.of('a1'), c.of('a2'), dev.kept.size], [['半句说完了', '另一页写的'].sort(), null, null, 0]);
});

test('更新前存在本机的（没有编号）照样认回来存上，两页都认了也只有一条', async () => {
  const pc = computer(), dev = device(); dev.kept.set('cues.x', JSON.stringify([{ id: 'c1', cue: cue('c1', '以前写的'), shot: '' }]));
  const a = dev.page(pc.save), b = dev.page(pc.save); a.take([], ''); b.take([], ''); await clear(a); await clear(b); assert.deepEqual([pc.cues.map(c => c.note), dev.kept.size], [['以前写的'], 0]);
});
