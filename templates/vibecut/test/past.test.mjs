// 工程的历史和「改了哪几处」：每次改之前留一份、界面连着的几步只留一份、特意记的一处，列得出、退得回、退回也能再退；太多了清旧的。
// 比两版：剪短、插一段后面整个挪动的不算改；字、画面、声音各说各的；切一刀这种看不出来的不算。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { fromOtio, toOtio } from '../engine/core/otio.mjs';
import { changes } from '../engine/core/changes.mjs';
import { BURST_MS, KEEP, keepPast, listPast, pastDir, readPast } from '../engine/past.mjs';
import { edit, hold, lockState, readDoc, writeDoc } from '../engine/store.mjs';
import { addOption, askChoice, dropChoice, goTo, nodeText, pickOption, readTree, startChoice, turn, unturn } from '../engine/tree.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine', 'tools', 'cli.mjs');
const cli = (...a) => new Promise((ok, no) => execFile(process.execPath, [CLI, ...a], { env: { ...process.env, VIBECUT_GRACE_MS: '50' } }, (e, out, err) => (e ? no(new Error(err || e.message)) : ok(out))));
// 主轨 A 0-90、B 90-150、C 150-240（A、C 是同一个素材的不同段）；字「你好」20-80；音乐 0-240
function sample() {
  const p = createProject({ name: '样片' }); p.seq = 50;
  p.media = { m1: { name: '口播.mp4', url: 'file:///a.mp4', duration: 900, video: true, audio: true, width: 1080, height: 1440 }, m2: { name: '空镜.mp4', url: 'file:///b.mp4', duration: 900, video: true, audio: false, width: 1080, height: 1440 }, m3: { name: '音乐.mp3', url: 'file:///c.mp3', duration: 900, video: false, audio: true } };
  p.tracks[0].items = [['a', 'm1', 0, 90, 0], ['b', 'm2', 90, 60, 0], ['c', 'm1', 150, 90, 300]].map(([id, media, start, duration, at]) => ({ ...makeItem(p, { media, start, duration, in: at }), id }));
  p.tracks.unshift({ id: 't9', type: 'text', role: 'captions', name: '', locked: false, hidden: false, muted: false, items: [{ ...makeItem(p, { kind: 'text', start: 20, duration: 60, props: { text: '你好' } }), id: 'x' }], extra: {} });
  p.tracks.push({ id: 't8', type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [{ ...makeItem(p, { kind: 'audio', media: 'm3', start: 0, duration: 240 }), id: 'z' }], extra: {} });
  return fromOtio(JSON.parse(JSON.stringify(toOtio(p))));
}
const after = (...ops) => ops.reduce((p, op) => apply(p, op).project, sample()), said = (p, o) => changes(sample(), p, o).map(c => [c.from, c.to, c.text]);

test('改了哪几处：字、换素材、剪短、插一段、声音各说各的；后面跟着挪的、切一刀的不算', () => {
  assert.deepEqual(said(sample()), []);
  assert.deepEqual(said(after({ type: 'split', ids: ['c'], at: 200 })), [], '切一刀看不出来');
  assert.deepEqual(said(after({ type: 'text', id: 'x', value: '大家好' })), [[20, 80, '字改成「大家好」']]);
  assert.deepEqual(said(after({ type: 'text', id: 'x', value: '大家好' }), { lang: 'en' }), [[20, 80, 'text now “大家好”']]);
  const swap = said(after({ type: 'replace', id: 'b', media: 'm1', in: 600 }));
  assert.deepEqual(swap.map(c => [c[0], c[1]]), [[90, 150]]); assert.match(swap[0][2], /「空镜」换成「口播」/);
  const cut = said(after({ type: 'trackFlag', id: 't8', key: 'muted' }, { type: 'trim', id: 'b', edge: 'end', delta: 30 }));
  assert.match(cut.find(c => c[0] === 120)[2], /短了 1 秒|删了 1 秒/); assert.ok(cut.some(c => c[2] === '去掉声音「音乐」'), JSON.stringify(cut));
  const add = said(after({ type: 'add', track: 't1', at: 90, item: { kind: 'video', media: 'm1', duration: 45, in: 700, name: '新段' } }));
  assert.deepEqual([add[0][0], add[0][1]], [90, 135]); assert.match(add[0][2], /1.5 秒/); assert.ok(!add.some(c => c[0] > 135 && c[1] < 270), `后面整个挪的不算：${JSON.stringify(add)}`);
  assert.deepEqual(said(after({ type: 'move', ids: ['c'], track: 't1', at: 0 })).filter(c => /口播/.test(c[2])).map(c => c[2]).sort(), ['「口播」挪到了这里', '「口播」挪走了'], '换了次序');
  assert.deepEqual(said(after({ type: 'props', ids: ['a'], props: { volume: 0.4 } })), [[0, 90, '「口播」的声音改了']]);
});

test('历史：改之前留一份，说得出紧接着做了什么；退回去也留一份，能再退回来', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'past-')), file = path.join(dir, '剪辑.otio');
  try {
    const { rev } = await writeDoc(file, sample(), { rev: null });
    assert.deepEqual(await listPast(file), [], '新建的没有以前');
    await writeDoc(file, sample(), { rev });
    assert.deepEqual(await listPast(file), [], '一模一样的不留');
    await cli('do', file, '{"type":"text","id":"x","value":"大家好"}');
    const [one] = await listPast(file);
    assert.deepEqual([one.rev, one.to, one.who, one.what], [rev, (await readDoc(file)).rev, 'agent', '改字幕']);
    await turn(file, { label: '执行 2 条批注' });
    await edit(file, p => apply(p, { type: 'delete', ids: ['b'] }), { what: '删一段' });
    assert.match(await cli('history', file), /删一段[\s\S]*★ 离开「最早留下的」[\s\S]*改字幕/);
    assert.match(await cli('diff', file, one.id), /字改成「大家好」/);
    const now = (await readDoc(file)).rev;
    assert.equal(JSON.parse(await cli('restore', file, one.id)).rev, rev, '回到最开始');
    const back = (await listPast(file)).at(-1);
    assert.match(back.what, /^退回到/); assert.deepEqual([back.rev, back.to, back.back], [now, rev, one.id], '树上看得出退到了哪条');
    assert.equal(JSON.parse(await cli('restore', file, back.id)).rev, now, '又退回来');
    await assert.rejects(cli('restore', file, '没有这条'), /编号不对/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('历史：界面连着的几步只留第一步之前的，隔久了另留；太多了清最旧的，特意记的留着', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'past-')), file = path.join(dir, '剪辑.otio');
  try {
    const ui = (rev, now) => keepPast(file, rev, { rev, who: 'ui', now });
    await ui('a1', 1e12); await ui('b2', 1e12 + 5000); await ui('c3', 1e12 + 5000 + BURST_MS - 1);
    assert.deepEqual((await listPast(file)).map(e => e.rev), ['a1'], '一直在改的算一串');
    await ui('d4', 1e12 + 3 * BURST_MS);
    assert.deepEqual((await listPast(file)).map(e => e.rev), ['a1', 'd4']);
    await keepPast(file, 'm', { rev: 'mark1', who: 'mark', mark: true, now: 1e12 + 4 * BURST_MS });
    for (let i = 0; i < KEEP + 5; i++) await keepPast(file, `t${i}`, { rev: `r${i}xx`, what: '改', now: 2e12 + i * 1000 });
    const left = await listPast(file);
    assert.deepEqual([left.length, left[0].rev, left.at(-1).rev], [KEEP + 1, 'mark1', `r${KEEP + 4}xx`]);
    assert.equal((await readdir(pastDir(file))).filter(n => n.endsWith('.gz')).length, KEEP + 1);
    assert.equal(await readPast(file, left.at(-1).id), `t${KEEP + 4}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('版本树：执行批注起一个点，选版一版一个分支，选了接着走，退回以前的从那里另起一支，谁都没丢', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tree-')), file = path.join(dir, '剪辑.otio');
  const word = async () => (await readDoc(file)).project.tracks[0].items[0].props.text, say = t => edit(file, p => apply(p, { type: 'text', id: 'x', value: t }), { what: '改字' });
  const shape = async () => { const t = await readTree(file); return t.nodes.map(n => `${n.parent || '-'}>${n.id}${n.id === t.head ? '*' : ''} ${n.label}`); };
  try {
    await writeDoc(file, sample(), { rev: null });
    const a = (await turn(file, { label: '执行 2 条批注' })).node;
    await unturn(file, a.id); assert.deepEqual(await shape(), ['->n1* 最早留下的'], '没发出去的收回');
    const b = (await turn(file, { label: '执行 3 条批注' })).node; await say('改过');
    // 选版：做一版留一版，工程自己回到分出去之前；一样的、剩着没留的不让过
    await startChoice(file, { text: '开头用哪句？', from: 20, to: 80 });
    await assert.rejects(addOption(file, { name: '空的' }), /一模一样/);
    await say('甲'); await addOption(file, { name: '甲', note: '短' }); assert.equal(await word(), '改过');
    await assert.rejects(askChoice(file), /至少要有两版/);
    await say('乙'); await addOption(file, { name: '乙', rec: true });
    await say('忘了留'); await assert.rejects(askChoice(file), /没 add/); await say('改过');
    const { tree } = await askChoice(file), [x, y] = tree.ask.options;
    assert.deepEqual([tree.ask.text, tree.ask.rec, tree.head, await word()], ['开头用哪句？', y, y, '乙'], '先放上推荐的');
    assert.deepEqual(await shape(), ['->n1 最早留下的', `n1>${b.id} 执行 3 条批注`, `${b.id}>${x} A 甲`, `${b.id}>${y}* B 乙`]);
    const lock = await hold(file, 'agent', { grace: 50 });
    try { await assert.rejects(pickOption(file, x, { byUser: true }), /正在改/, 'Agent 占着的时候不让换'); } finally { await lock.release(); }
    while (await lockState(file)) await new Promise(r => setTimeout(r, 50));
    assert.equal((await pickOption(file, x, { byUser: true })).node.ask, '开头用哪句？'); assert.equal(await word(), '甲');
    await assert.rejects(pickOption(file, y), /选过了/);
    await say('甲改');
    // 退回最早的：它后面已经接着剪过，另起一支；一个字没改就走的不留空点
    const back = (await goTo(file, 'n1')).node; assert.deepEqual([back.parent, await word()], ['n1', '你好']);
    await goTo(file, y); assert.equal(await word(), '乙'); assert.ok(!(await readTree(file)).nodes.some(n => n.id === back.id), '空的不留');
    const old = await readTree(file); assert.match(await nodeText(file, old, x), /甲改/, '离开时的样子');
    assert.match(await cli('versions', file), /○ n1 {2}最早留下的[\s\S]*A 甲（短）[\s\S]*● n\d+ {2}B 乙/);
    await cli('goto', file, x); assert.equal(await word(), '甲改');
    await cli('choice', file, 'start', '再选'); await cli('choice', file, 'drop'); assert.equal((await readTree(file)).making, undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('选版做到一半用户插进来：分出去之前的样子不被半成品顶掉；交批注的接着做，换版本的算收掉、半成品留在树上；不选了回到分出去之前', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'choice-'));
  const make = async name => {
    const file = path.join(dir, `${name}.otio`), textOf = p => p.tracks[0].items[0].props.text; await writeDoc(file, sample(), { rev: null });
    return { file, word: async () => textOf((await readDoc(file)).project), say: t => edit(file, p => apply(p, { type: 'text', id: 'x', value: t })), at: async id => textOf(fromOtio(JSON.parse(await nodeText(file, await readTree(file), id)))), label: async s => (await readTree(file)).nodes.find(n => n.label === s)?.id };
  };
  try {
    const a = await make('批注'); await startChoice(a.file, { text: '选' }); await a.say('甲');
    const { node } = await turn(a.file, { label: '执行 1 条批注', notes: [{ time: 1, text: '大点' }] }); assert.match(await readPast(a.file, node.base), /甲/, '批注说的是半成品那一版');
    await addOption(a.file, { name: '甲' }); assert.equal(await a.word(), '你好'); await a.say('乙'); await addOption(a.file, { name: '乙' }); assert.equal(await a.word(), '你好');
    const { tree } = await askChoice(a.file); assert.deepEqual([tree.ask.options.length, 'past' in tree.ask, await a.word(), await a.at('n1')], [2, false, '甲', '你好']);
    const b = await make('换版'); await b.say('第一步'); await turn(b.file, { label: '批注' }); await b.say('第二步'); const mid = (await readTree(b.file)).head;
    await startChoice(b.file, { text: '选' }); await b.say('甲'); await addOption(b.file, { name: '甲' }); await b.say('乙半截');
    await goTo(b.file, mid); assert.equal(await b.word(), '第二步', '点回分出去的那个点，看到的是原来的样子');
    await startChoice(b.file, { text: '再选' }); await b.say('丙半截'); await goTo(b.file, 'n1'); await b.say('用户改的');
    await assert.rejects(addOption(b.file, { name: '丙' }), /先 choice start/); assert.equal(await b.word(), '用户改的', '用户换过去的那版不动');
    assert.deepEqual([await b.at(mid), await b.at(await b.label('A 甲')), await b.at(await b.label('选版没做完的'))], ['第二步', '甲', '乙半截']);
    const c = await make('不选'); await startChoice(c.file, { text: '选' }); await c.say('甲'); await addOption(c.file, { name: '甲' }); await c.say('半截'); await dropChoice(c.file);
    assert.deepEqual([await c.word(), await c.at(await c.label('选版没做完的')), (await readTree(c.file)).making], ['你好', '半截', undefined]);
    await c.say('接着剪'); await goTo(c.file, await c.label('A 甲')); assert.equal(await c.at('n1'), '你好', '分出去的那个点还是原样');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
