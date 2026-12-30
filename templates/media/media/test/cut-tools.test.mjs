// 手机「剪辑」页的「素材」「导出」（edit/cut-tools.mjs，经 edit-cut.mjs 的 /edit/cut/assets、/edit/cut/export）：
// 素材清单标出时间轴上用没用、在项目里的给地址；手机传进 sources/ 的文件加进每一版的素材表；
// 导出走剪辑命令行的交付（cli.mjs deliver，检查全过才换上 final/），成片里记的工程版本等于工程现在的版本才算导好，工程改了、拷进来的没标记的都算过期；
// 带 download=1 取成片时当附件发。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { edit, hold, readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';
import { addMedia } from '../../../vibecut/engine/tools/cli.mjs';
import { addOption, askChoice, pickOption, startChoice, turn } from '../../../vibecut/engine/tree.mjs';
import { writeNote } from '../../../vibecut/engine/tools/notes.mjs';
import { createCutTools } from '../edit/cut-tools.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';

const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
// 量整体响度（单声道按双声道量，跟导出的一样）
const lufsOf = file => new Promise((ok, no) => execFile('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=dualmono=true', '-f', 'null', '-'], (e, _o, err) => e ? no(e) : ok(Number(/I:\s+(-?[\d.]+) LUFS/.exec(String(err).slice(String(err).lastIndexOf('Summary')))[1]))));
const sh = (args) => new Promise((ok, no) => execFile('ffmpeg', ['-y', '-v', 'error', ...args], e => (e ? no(e) : ok())));

async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cut-tools-')));
  const dir = path.join(root, 'videos', '样片');
  for (const sub of ['sources', 'project', 'final']) await mkdir(path.join(dir, sub), { recursive: true });
  await sh(['-f', 'lavfi', '-i', 'testsrc=size=240x320:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'sources', '口播.mp4')]);
  await sh(['-f', 'lavfi', '-i', 'color=c=red:size=64x64', '-frames:v', '1', path.join(dir, 'sources', '配图.png')]);
  const doc = path.join(dir, 'project', '剪辑.otio'), en = path.join(dir, 'project', '剪辑.en.otio');
  for (const f of [doc, en]) await writeDoc(f, createProject({ name: '样片', width: 240, height: 320 }), { rev: null });
  const { media: [clip] } = await addMedia(doc, [path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'sources', '配图.png')]);
  const { project, rev } = await readDoc(doc);
  await writeDoc(doc, apply(project, { type: 'add', item: makeItem(project, { kind: 'video', media: clip, duration: 30 }), track: 't1', at: 0 }).project, { rev });
  const versions = async id => (id === 'p:样片' ? [{ id: '', label: '中文版', file: doc }, { id: 'en', label: '英文版', file: en }] : []);
  const dirFor = async id => (id === 'p:样片' ? { dir } : null);
  return { root, dir, doc, en, versions, dirFor };
}

test('素材清单：用上的在前、标出用没用；在项目里的给地址；传进 sources/ 的文件加进每一版的素材表，不在 sources/ 的不认', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, en, versions, dirFor } = await setup();
  try {
    const tools = createCutTools({ dirFor, versions });
    const list = await tools.media('p:样片');
    assert.deepEqual(list.map(m => [m.name, m.kind, m.used]), [['口播', 'video', true], ['配图', 'image', false]]);
    assert.ok(Math.abs(list[0].duration - 1) < 0.2, `时长按秒给，不是帧数：${list[0].duration}`);
    assert.match(list[1].url, new RegExp(`^/edit/cut/file/${encodeURIComponent('p:样片')}/sources/${encodeURIComponent('配图.png')}\\?v=\\d+-\\d+$`));
    assert.equal(await tools.media('p:没有'), null);
    // 手机传了一个新文件
    await sh(['-f', 'lavfi', '-i', 'color=c=blue:size=64x64', '-frames:v', '1', path.join(dir, 'sources', '外拍.png')]);
    assert.deepEqual(await tools.add('p:样片', ['外拍.png', '../别处.png', '不存在.png']), { added: 1 });
    assert.ok((await tools.media('p:样片')).some(m => m.name === '外拍' && !m.used), '默认那版加上了');
    assert.ok((await readDoc(en)).project.media && Object.values((await readDoc(en)).project.media).some(m => m.name === '外拍'), '英文版也加上了');
    // 还没登记进工程表的 sources/ 新录音也会自动出现在素材列表里（且不与已有工程素材重复）
    await writeFile(path.join(dir, 'sources', '配音-新.m4a'), 'audio');
    const merged = await tools.media('p:样片');
    assert.ok(merged.some(m => m.name === '配音-新' && m.kind === 'audio' && !m.used), 'sources/ 里的未登记录音自动合并进素材表');
    assert.equal(merged.filter(m => m.name === '口播').length, 1, '已在工程素材表里的不重复列出');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('素材晃不晃在后台量：第一次看清单时排上、先标着在量，量好了带上结果；问多少次只排一遍；没量成的不反复试；量不了的电脑什么都不写', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, versions, dirFor } = await setup(), asked = [], done = new Map(), parts = [{ from: 0, to: 1, kind: 'steady' }];
  let able = true, go = null;
  const look = { canLook: () => able, lookDir: d => d, looked: async f => done.get(f) || null, lookAll: async files => { asked.push(files.map(f => path.basename(f))); await new Promise((ok, no) => { go = { ok: () => { for (const f of files) done.set(f, parts); ok(); }, no: () => no(new Error('坏了')) }; }); } };
  const clip = async tools => { const m = (await tools.media('p:样片')).find(x => x.name === '口播'); return [m.fit, m.looking]; };
  const tools = createCutTools({ dirFor, versions, look });
  try {
    assert.deepEqual(await clip(tools), [undefined, true]); assert.deepEqual(await clip(tools), [undefined, true]);
    assert.equal((await tools.media('p:样片')).find(x => x.name === '配图').looking, undefined, '图片不量');
    assert.deepEqual(asked, [['口播.mp4']]);
    go.ok(); assert.deepEqual(await clip(tools), [[{ from: 0, to: 1, ok: true }], undefined]);
    done.clear(); const again = createCutTools({ dirFor, versions, look }); await clip(again); await new Promise(r => setImmediate(r)); go.no(); await new Promise(r => setImmediate(r));
    assert.deepEqual([await clip(again), asked.length], [[undefined, undefined], 2], '没量成：不写、不再排');
    able = false; assert.deepEqual([await clip(createCutTools({ dirFor, versions, look })), asked.length], [[undefined, undefined], 2]);
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('素材详情：哪几秒适合用、片子里用了哪几秒、AI 写下的话；防抖过的归在原片名下、跟着算用上、用着时原片删不掉；让 AI 看一遍发给对话', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup(), sent = [];
  const look = { canLook: () => true, lookDir: d => d, looked: async () => [{ from: 0, to: 1.5, kind: 'steady' }, { from: 1.5, to: 2, kind: 'wild' }], lookAll: async () => {} };
  let up = true; const tools = createCutTools({ dirFor, versions, look, sendToChat: async x => { sent.push(x); return up; } });
  try {
    const [clip, pic] = await tools.media('p:样片');
    let d = await tools.detail('p:样片', '', clip.id);
    const all = await tools.details('p:样片', ''); assert.deepEqual(all.media.find(x => x.id === clip.id), d, '一次给齐的跟单条要的一样'); assert.deepEqual(await tools.details('p:样片', '', all.rev), { rev: all.rev, same: true });
    assert.deepEqual([d.fit, d.seconds, d.note, d.used], [[{ from: 0, to: 1.5, ok: true }, { from: 1.5, to: 2, ok: false }], 2, null, [{ at: 0, long: 1, from: 0, to: 1 }]]);
    assert.equal(await tools.detail('p:样片', '', 'm99'), null); assert.equal((await tools.detail('p:样片', '', pic.id)).fit, undefined);
    assert.deepEqual(await tools.askNote('p:样片', '', clip.id), { ok: true });
    assert.equal((await tools.detail('p:样片', '', clip.id)).reviewing, 'look', '写着 AI 正在看'); assert.deepEqual([await tools.askNote('p:样片', '', clip.id), sent.length], [{ ok: true }, 1], '正在看的不再派一遍'); assert.ok(sent[0].force && sent[0].dir === dir && sent[0].text.includes('describe project/剪辑.otio') && sent[0].text.includes(clip.id) && sent[0].text.includes('sources/口播.mp4'), sent[0].text);
    up = false; assert.equal((await tools.askNote('p:样片', '', pic.id)).status, 502); assert.equal((await tools.detail('p:样片', '', pic.id)).reviewing, undefined, '没派出去的不写在看');
    await writeNote(dir, path.join(dir, 'sources', '口播.mp4'), { summary: '一片红', use: '转场', work: '逐帧：全红', parts: [{ from: 0, to: 1, text: '糊', good: false }] }, 1); d = await tools.detail('p:样片', '', clip.id); assert.equal(d.note.work, undefined, 'Agent 自己用的不送给手机'); assert.deepEqual([d.note.summary, d.note.use, d.fit, d.reviewing], ['一片红', '转场', [{ from: 0, to: 1, ok: false }, { from: 1, to: 1.5, ok: true }, { from: 1.5, to: 2, ok: false }], undefined], 'AI 说了算，看完了');
    // 换成防抖过的一份：从原片第 6 帧起
    await copyFile(path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'project', 'steady.mp4'));
    const { project, rev } = await readDoc(doc), url = project.media[clip.id].url;
    let r = apply(project, { type: 'addMedia', media: { name: '口播（防抖）', label: '防抖', made: 'steady-raft', was: { url, in: 6 }, url: pathToFileURL(path.join(dir, 'project', 'steady.mp4')).href, duration: 30, video: true, audio: true, width: 240, height: 320 } });
    r = apply(r.project, { type: 'replace', id: project.tracks.find(t => t.role === 'main').items[0].id, media: r.result, in: 0 }); await writeDoc(doc, r.project, { rev });
    const list = await tools.media('p:样片'); assert.deepEqual(list.map(m => [m.name, m.used]), [['口播', true], ['配图', false]]);
    d = await tools.detail('p:样片', '', clip.id); assert.equal(d.used.length, 1); assert.deepEqual([d.used[0].steady, Math.round(d.used[0].from * 30)], [true, 6]);
    assert.equal((await tools.remove('p:样片', clip.id)).status, 409, '防抖过的还在用，原片不让删');
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('手机传上来的素材自己让 AI 看：连着传的攒成一次发，音频不看；发不出去过一会儿再发；服务重启过接着发；写下来了才算看完', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, versions, dirFor } = await setup(), sent = []; let up = false;
  const make = more => createCutTools({ dirFor, versions, reviewMs: 60, sendToChat: async x => { sent.push(x.text); return up; }, ...more }), find = async (tools, name) => (await tools.media('p:样片')).find(x => x.name === name), until = async (ok, what) => { for (const end = Date.now() + 15000; Date.now() < end;) { if (await ok()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail(what); };
  let tools = make({ reviewMs: 300 });
  try {
    await sh(['-f', 'lavfi', '-i', 'sine=d=1', path.join(dir, 'sources', '录音.m4a')]); await sh(['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1', '-pix_fmt', 'yuv420p', path.join(dir, 'sources', '新一.mp4')]); await sh(['-f', 'lavfi', '-i', 'color=green:s=64x64', '-frames:v', '1', path.join(dir, 'sources', '新二.png')]);
    await tools.add('p:样片', ['新一.mp4']); await tools.add('p:样片', ['新二.png', '录音.m4a']); assert.deepEqual([sent.length, (await find(tools, '新一')).reviewing, (await find(tools, '新二')).reviewing, (await find(tools, '录音')).reviewing, (await find(tools, '口播')).reviewing], [0, 'wait', 'wait', undefined, undefined]);
    await until(() => sent.length === 1, '攒成一次发'); assert.ok(sent[0].includes('新一.mp4') && sent[0].includes('新二.png') && !sent[0].includes('录音') && !sent[0].includes('口播.mp4'), sent[0]);
    // 没发出去、服务又重启了：打开素材页就接着发
    tools.close(); up = true; tools = make(); await find(tools, '新一'); await until(() => sent.length === 2, '重启后接着发'); assert.ok(sent[1].includes('新一.mp4') && sent[1].includes('新二.png')); await until(async () => (await find(tools, '新一')).reviewing === 'look', '记着发过了'); await writeNote(dir, path.join(dir, 'sources', '新一.mp4'), { summary: '看过了' }, 1); assert.deepEqual([(await find(tools, '新一')).reviewing, (await find(tools, '新二')).reviewing], [undefined, 'look']);
    // 发出去很久都没写下来的：不再说正在看，能再叫一次
    tools.close(); tools = make({ reviewLostMs: 0 }); assert.equal((await find(tools, '新二')).reviewing, undefined); assert.equal(sent.length, 2);
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('让 AI 看素材不重复派：派的时候很久没回音也只派一次，连点只派一次；几次都没派出去就停下写明、还能再点；删掉的不再惦记', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, versions, dirFor } = await setup(), sent = []; let answer = async () => true; const wait = path.join(dir, 'project', '.cache', '待看素材.json'), until = async (ok, what) => { for (const end = Date.now() + 15000; Date.now() < end;) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(what); };
  const tools = createCutTools({ dirFor, versions, reviewMs: 5, sendToChat: async x => { sent.push(x); return answer(); } }), find = async name => (await tools.media('p:样片')).find(x => x.name === name), add = async (n, color) => { await sh(['-f', 'lavfi', '-i', `color=${color}:s=64x64`, '-frames:v', '1', path.join(dir, 'sources', `${n}.png`)]); await tools.add('p:样片', [`${n}.png`]); };
  try {
    // 对话半天没回：这期间别处再问、再点，都不多派；最后没等到回音也算派了
    const slow = Promise.withResolvers(); answer = () => slow.promise; await add('甲', 'blue'); await until(() => sent.length === 1, '派了'); const id = (await find('甲')).id;
    assert.equal((await find('甲')).reviewing, 'look', '还没回就算在看'); const more = [tools.askNote('p:样片', '', id), tools.askNote('p:样片', '', id)]; slow.resolve('unsure'); assert.deepEqual(await Promise.all(more), [{ ok: true }, { ok: true }]); assert.equal(sent.length, 1); assert.equal(sent[0].unsure, true); assert.equal((await find('甲')).reviewing, 'look');
    // 一直派不出去：试几次就停，写明没交出去；用户再点又能派
    sent.length = 0; answer = async () => false; await add('乙', 'green'); await until(async () => (await find('乙')).unsent, '停下写明'); assert.equal(sent.length, 4); assert.equal((await find('乙')).reviewing, undefined); for (let i = 0; i < 20; i++) await tools.media('p:样片'); assert.equal(sent.length, 4, '再怎么问清单也不再自己试');
    answer = async () => true; assert.deepEqual(await tools.askNote('p:样片', '', (await find('乙')).id), { ok: true }); assert.deepEqual([(await find('乙')).reviewing, (await find('乙')).unsent], ['look', undefined]);
    // 素材没了：不留着空转
    await rm(path.join(dir, 'sources', '乙.png')); await writeFile(wait, JSON.stringify({ ...JSON.parse(await readFile(wait, 'utf8')), 'sources/早没了.mp4': 0 })); await tools.media('p:样片'); assert.ok(!('sources/早没了.mp4' in JSON.parse(await readFile(wait, 'utf8'))), '对不上素材的清掉'); assert.equal(sent.length, 5);
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('删素材：文件移到废纸篓、不从磁盘抹掉（原片没有备份）；登记过的、没登记的都一样；时间轴在用的不删', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, versions, dirFor } = await setup(), was = process.env.VIBECUT_TRASH, bin = path.join(root, 'trash');
  process.env.VIBECUT_TRASH = bin;
  try {
    const tools = createCutTools({ dirFor, versions });
    await writeFile(path.join(dir, 'sources', '配音-新.m4a'), 'audio');
    const by = async name => (await tools.media('p:样片')).find(m => m.name === name);
    assert.equal((await tools.remove('p:样片', (await by('口播')).id)).status, 409);
    for (const name of ['配图', '配音-新']) assert.equal((await tools.remove('p:样片', (await by(name)).id)).ok, true);
    assert.deepEqual((await readdir(path.join(dir, 'sources'))).filter(n => !n.startsWith('.')), ['口播.mp4']);
    assert.deepEqual((await readdir(bin)).sort(), ['配图.png', '配音-新.m4a'].sort());
  } finally { if (was == null) delete process.env.VIBECUT_TRASH; else process.env.VIBECUT_TRASH = was; await rm(root, { recursive: true, force: true }); }
});

// 假工程：vers 是 [[版本, { 编号: 文件名 }, [时间轴上用着的编号]], …]，不用 ffmpeg
async function fakeCut(vers) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cut-tools-del-'))), dir = path.join(root, '样片'), bin = path.join(root, 'trash'), vs = [];
  for (const sub of ['sources', 'project']) await mkdir(path.join(dir, sub), { recursive: true });
  for (const [id, media, used] of vers) {
    const p = createProject({ name: '样片', width: 240, height: 320 }), file = path.join(dir, 'project', `剪辑${id ? `.${id}` : ''}.otio`);
    for (const [k, name] of Object.entries(media)) {
      const f = path.join(dir, 'sources', name);
      await writeFile(f, name);
      p.media[k] = { name: path.parse(name).name, url: pathToFileURL(f).href, duration: 90, video: true, audio: false, width: 240, height: 320 };
    }
    p.seq = 50;
    used.forEach((k, i) => p.tracks[0].items.push(makeItem(p, { kind: 'video', media: k, start: i * 30, duration: 30 })));
    await writeDoc(file, p, { rev: null });
    vs.push({ id, label: id || '默认', file });
  }
  const was = process.env.VIBECUT_TRASH; process.env.VIBECUT_TRASH = bin;
  const ls = async d => (await readdir(d).catch(e => { if (e.code === 'ENOENT') return []; throw e; })).sort();
  return {
    dir, vs, tools: createCutTools({ dirFor: async () => ({ dir }), versions: async () => vs }), sources: () => ls(path.join(dir, 'sources')), trash: () => ls(bin),
    media: async i => Object.keys((await readDoc(vs[i].file)).project.media).sort(),
    async done() { if (was == null) delete process.env.VIBECUT_TRASH; else process.env.VIBECUT_TRASH = was; await rm(root, { recursive: true, force: true }); },
  };
}
const IN_USE = '时间轴上正在用这个素材，不能直接删', UNREAD = /^有一版剪辑工程读不出来，说不准这个素材用没用，没删/;

test('删素材：列表是旧的、文件已经登记并上了时间轴，拿 source: 编号删也拦下；登记了没用的连素材表一起去掉', async () => {
  const x = await fakeCut([['', { m1: '在用.mp4', m2: '没用.mp4' }, ['m1']]]);
  try {
    assert.deepEqual(await x.tools.remove('p', 'source:在用.mp4'), { status: 409, error: IN_USE });
    assert.deepEqual(await x.sources(), ['在用.mp4', '没用.mp4'].sort());
    assert.deepEqual(await x.tools.remove('p', 'source:没用.mp4'), { ok: true, removed: '没用.mp4', trashed: true });
    assert.deepEqual([await x.sources(), await x.trash(), await x.media(0)], [['在用.mp4'], ['没用.mp4'], ['m1']]);
  } finally { await x.done(); }
});

test('删素材：各版的编号各起各的，只删看着的那一版里那个文件，不碰别的版本同编号的另一个文件', async () => {
  const x = await fakeCut([['', { m1: '中.mp4' }, []], ['en', { m1: 'en.mp4', m7: '中.mp4' }, ['m1']]]);
  try {
    assert.equal((await x.tools.remove('p', 'm1', '')).ok, true, '英文版的 m1 在用，跟这个文件无关');
    assert.deepEqual([await x.sources(), await x.trash()], [['en.mp4'], ['中.mp4']]);
    assert.deepEqual([await x.media(0), await x.media(1)], [[], ['m1']], '英文版里用别的编号登记的同一个文件也去掉');
    assert.deepEqual(await x.tools.remove('p', 'm1', 'en'), { status: 409, error: IN_USE });
  } finally { await x.done(); }
});

test('删素材：同一个文件在别的版本用别的编号上了时间轴，不删也不假装删了', async () => {
  const x = await fakeCut([['', { m1: '共用.mp4' }, []], ['en', { m5: '共用.mp4' }, ['m5']]]);
  try {
    for (const id of ['m1', 'source:共用.mp4']) assert.deepEqual(await x.tools.remove('p', id, ''), { status: 409, error: IN_USE });
    assert.deepEqual([await x.sources(), await x.trash(), await x.media(0)], [['共用.mp4'], [], ['m1']]);
  } finally { await x.done(); }
});

test('删素材：有一版工程读不出来就不删、说清原因；工程正被别人占着也不删', async () => {
  const x = await fakeCut([['', { m1: '拿不准.mp4' }, []], ['en', { m1: '拿不准.mp4' }, ['m1']]]);
  try {
    const good = await readFile(x.vs[1].file, 'utf8');
    await writeFile(x.vs[1].file, good.slice(0, -20));
    for (const id of ['m1', 'source:拿不准.mp4']) { const r = await x.tools.remove('p', id, ''); assert.equal(r.status, 409); assert.match(r.error, UNREAD); }
    const none = createCutTools({ dirFor: async () => ({ dir: x.dir }), versions: async () => [] });
    assert.match((await none.remove('p', 'source:拿不准.mp4')).error, UNREAD, '一版都没列出来、目录里却有工程');
    assert.deepEqual([await x.sources(), await x.trash(), await x.media(0)], [['拿不准.mp4'], [], ['m1']]);
    await writeFile(x.vs[1].file, good); for (const v of x.vs) await rm(`${v.file}.lock`, { force: true });
    const lease = await hold(x.vs[1].file, 'someone');
    try { assert.deepEqual(await x.tools.remove('p', 'm1', ''), { status: 409, error: '剪辑工程正在被改，这个素材没删，稍后再试' }); } finally { await lease.release(); }
    assert.deepEqual([await x.sources(), await x.media(0)], [['拿不准.mp4'], ['m1']]);
  } finally { await x.done(); }
});

test('删素材：等着选的几版、版本树上以前的点还用着的不删，说清是哪一版；树上也没人用了才删', async () => {
  const x = await fakeCut([['', { m1: '主.mp4', m2: '选.mp4', m3: '旧.mp4', m4: '闲.mp4' }, ['m1']], ['en', { m1: '主.mp4' }, ['m1']]]);
  try {
    const doc = x.vs[0].file, put = media => edit(doc, p => apply(p, { type: 'add', item: makeItem(p, { kind: 'video', media, duration: 30 }), track: 't1', at: 30 }));
    // 以前用过「旧」，后来换掉了：那个点还能换回去
    await put('m3'); await turn(doc, { label: '执行 1 条批注' });
    await edit(doc, p => apply(p, { type: 'delete', ids: [p.tracks[0].items[1].id] }));
    // 两版等着选，工程先放在 A
    await startChoice(doc, { text: '选哪个', from: 0, to: 30 });
    await put('m1'); await addOption(doc, { name: '接着主画面', rec: true });
    await put('m2'); const b = await addOption(doc, { name: '换个画面' });
    await askChoice(doc);
    assert.deepEqual(await x.tools.remove('p', 'm2'), { status: 409, error: '「默认」的版本「B 换个画面」还用着这个素材，没删' });
    assert.deepEqual(await x.tools.remove('p', 'source:旧.mp4'), { status: 409, error: '「默认」的版本「最早留下的」还用着这个素材，没删' });
    assert.deepEqual([(await x.sources()).length, await x.trash()], [4, []]);
    await pickOption(doc, b.node.id);
    assert.equal((await x.tools.remove('p', 'm2')).error, IN_USE, '选了 B：在时间轴上了');
    assert.equal((await x.tools.remove('p', 'm4')).ok, true); assert.deepEqual(await x.trash(), ['闲.mp4']);
  } finally { await x.done(); }
});

test('删素材：贴在画面上、挡脸用着的不删，清单里算用上；有一版不让删就哪一版都不动；做过降噪、找过脸的没用上照样删得干净', async () => {
  const files = { m1: '主.mp4', m2: '贴纸.png', m3: '挡脸.png', m5: '废.mp4' }, x = await fakeCut([['', files, ['m1']], ['en', files, ['m1']]]);
  try {
    await edit(x.vs[1].file, p => { const q = structuredClone(p); q.media.m1.attach = [{ id: 'd1', media: 'm2', from: 0, to: 30, x: 0.5, y: 0.5, width: 0.2 }]; q.people = { p1: { name: '路人', cover: { kind: 'sticker', media: 'm3' } } }; return { project: q }; });
    for (const id of ['m2', 'm3']) assert.deepEqual(await x.tools.remove('p', id), { status: 409, error: '这个素材贴在画面上用着，不能直接删' });
    assert.deepEqual([await x.media(0), await x.media(1), await x.trash()], [Object.keys(files), Object.keys(files), []]);
    assert.deepEqual((await x.tools.media('p', 'en')).filter(m => m.used).map(m => m.id).sort(), ['m1', 'm2', 'm3']);
    await edit(x.vs[0].file, p => { const q = structuredClone(p); q.media.m5.faces = { fps: 30, size: 1, scanned: [[0, 30]], tracks: [] }; q.media.m6 = { ...q.media.m5, faces: undefined, name: '废（降噪）', url: `${q.media.m5.url}.clean.mp4`, from: 'm5', offset: 0, made: 'denoise' }; delete q.media.m6.faces; return { project: q }; });
    assert.equal((await x.tools.remove('p', 'm5')).ok, true);
    assert.deepEqual([await x.media(0), await x.media(1), await x.trash()], [['m1', 'm2', 'm3'], ['m1', 'm2', 'm3'], ['废.mp4']]);
  } finally { await x.done(); }
});

test('尚无剪辑工程的新项目：素材列表直接列出 sources/ 里的文件与录音，add() 不再返回 null', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cut-tools-new-')));
  const dir = path.join(root, 'videos', '新片');
  await mkdir(path.join(dir, 'sources'), { recursive: true });
  await writeFile(path.join(dir, 'sources', '配音-01.m4a'), 'a');
  await writeFile(path.join(dir, 'sources', '外拍.mp4'), 'v');
  await writeFile(path.join(dir, 'sources', '.part-tmp.mp4'), 'ignore');
  await writeFile(path.join(dir, 'sources', 'notes.txt'), 'ignore');
  const outside = path.join(root, 'secret.png');
  await writeFile(outside, 'secret');
  await symlink(outside, path.join(dir, 'sources', '越界.png')).catch(() => {});
  try {
    const tools = createCutTools({ dirFor: async id => (id === 'p:新片' ? { dir } : null), versions: async () => [] });
    const list = await tools.media('p:新片');
    assert.deepEqual(list.map(m => [m.name, m.kind, m.used]), [['配音-01', 'audio', false], ['外拍', 'video', false]]);
    assert.match(list[0].url, new RegExp(`^/edit/cut/file/${encodeURIComponent('p:新片')}/sources/${encodeURIComponent('配音-01.m4a')}\\?v=\\d+-\\d+$`));
    assert.deepEqual(await tools.add('p:新片', ['配音-01.m4a', '不存在.m4a']), { added: 1 });
    assert.equal(await tools.media('p:不存在'), null);
    assert.equal(await tools.add('p:不存在', ['配音-01.m4a']), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('导出：跟 Agent 一样交付（没有响度目标不导，检查全过才换上 final/）；按成片里的版本标记算导好或过期；接口带 download=1 当附件发', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup();
  try {
    const tools = createCutTools({ dirFor, versions });
    assert.equal((await tools.exportStatus('p:样片')).status, 'idle');
    // 时间轴清空了：没东西可导
    const full = await readFile(doc, 'utf8'), bare = JSON.parse(full);
    for (const t of bare.tracks.children) t.children = [];
    await writeFile(doc, JSON.stringify(bare));
    assert.equal((await tools.exportStatus('p:样片')).status, 'none');
    await writeFile(doc, full);
    // 拷一份没有版本标记的旧成片进 final/，比工程新也算过期
    await copyFile(path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'final', '样片.mp4'));
    const later = new Date(Date.now() + 5000); await utimes(path.join(dir, 'final', '样片.mp4'), later, later);
    assert.equal((await tools.exportStatus('p:样片')).status, 'stale');
    // 没有响度目标：交付不导，说清原因
    await tools.startExport('p:样片');
    let f;
    for (const end = Date.now() + 60000; Date.now() < end && (f = await tools.exportStatus('p:样片')).status === 'running';) await new Promise(r => setTimeout(r, 200));
    assert.equal(f.status, 'failed');
    assert.equal(f.why, 'loudness');
    assert.equal(tools.exporting(), false);
    await rm(path.join(dir, 'final', '样片.mp4'));
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, loudness: { lufs: await lufsOf(path.join(dir, 'sources', '口播.mp4')), tp: 0 } }));
    assert.equal((await tools.startExport('p:样片')).status, 'running');
    assert.equal(tools.exporting(), true, '导着的时候算在忙');
    assert.deepEqual(await createCutTools({ dirFor, versions }).exportStatus('p:样片'), { status: 'failed', why: 'interrupted' }, '服务重启后说得出上次断了');
    let s;
    for (const end = Date.now() + 90000; Date.now() < end && (s = await tools.exportStatus('p:样片')).status === 'running';) await new Promise(r => setTimeout(r, 200));
    assert.equal(s.status, 'done', JSON.stringify(s));
    assert.equal(s.name, '样片.mp4');
    assert.deepEqual((await readdir(path.join(dir, 'final'))).sort(), ['样片.mp4'], '临时文件收掉了');
    assert.ok((await stat(path.join(dir, 'final', '样片.mp4'))).size > 1000);
    // 只动修改时间不算改了；工程真改了：要重导
    await utimes(doc, new Date(Date.now() + 9000), new Date(Date.now() + 9000));
    assert.equal((await tools.exportStatus('p:样片')).status, 'done');
    // 手机导到一半服务停过（留着记号）、之后 Agent 导好了：看过一次导好的，再改工程只说过期，不说上次断了
    await writeFile(path.join(path.dirname(doc), '.cache', `导出-${path.basename(doc, '.otio')}.json`), '{"at":1}');
    const again = createCutTools({ dirFor, versions });
    assert.equal((await again.exportStatus('p:样片')).status, 'done');
    const { project, rev } = await readDoc(doc);
    await writeDoc(doc, apply(project, { type: 'setting', key: 'snap', value: false }).project, { rev });
    assert.equal((await tools.exportStatus('p:样片')).status, 'stale');
    assert.equal((await again.exportStatus('p:样片')).status, 'stale');
    assert.equal((await tools.exportStatus('p:样片', 'en')).status, 'none', '英文版另算：它的时间轴是空的，不沾默认版的成片');
    // 经 edit-cut 的接口：看状态、取成片当附件
    const headers = {};
    const cut = createEditCut({ vibecutFor: async () => null, dirFor, versions, tools, sendFile: async (req, res) => { res.writeHead(200); res.end(); } });
    const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, writeHead() {}, end() {} };
    let got;
    await cut.handle({ req: { method: 'GET', headers: {} }, res, url: new URL(`http://x/edit/cut/export?id=${encodeURIComponent('p:样片')}`), send: (c, b) => { got = [c, b]; }, body: async () => ({}) });
    assert.equal(got[1].status, 'stale');
    await cut.handle({ req: { method: 'GET', headers: {} }, res, url: new URL(`http://x${got[1].url}?download=1`), send: () => {}, body: async () => ({}) });
    assert.match(headers['content-disposition'] || '', /^attachment; filename\*=UTF-8''/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('导出没成：给原因编号，不把命令行原话带出去，临时文件不留', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cut-tools-bad-')));
  const dir = path.join(root, '坏片'), doc = path.join(dir, 'project', '剪辑.otio');
  await mkdir(path.dirname(doc), { recursive: true });
  await writeFile(doc, '{写坏了');
  try {
    const tools = createCutTools({ dirFor: async () => ({ dir }), versions: async () => [{ id: '', label: '', file: doc }] });
    await tools.startExport('p:坏片');
    let s;
    for (const end = Date.now() + 30000; Date.now() < end && (s = await tools.exportStatus('p:坏片')).status === 'running';) await new Promise(r => setTimeout(r, 100));
    assert.equal(s.status, 'failed');
    assert.deepEqual(s, { status: 'failed', why: 'failed' });
    assert.deepEqual(await readdir(path.join(dir, 'final')).catch(() => []), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('响度不达标自动派给 Agent 调整并重导，且防死循环（最多自动重试 2 次）', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup();
  try {
    const sent = [];
    const realLufs = await lufsOf(path.join(dir, 'sources', '口播.mp4'));
    // 先设一个不达标的响度目标，触发自动派给 Agent
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ revision: 1, loudness: { lufs: -30, tp: -1 } }));

    const tools = createCutTools({
      dirFor, versions, maxAutoFix: 2, fixPollMs: 120,
      sendToChat: async payload => { sent.push(payload); return true; },
    });
    // 点导出：自动派给 Agent，进入 fixing 状态
    await tools.startExport('p:样片');
    let st;
    for (const end = Date.now() + 30000; Date.now() < end && (st = await tools.exportStatus('p:样片')).status === 'running';) await new Promise(r => setTimeout(r, 120));
    assert.equal(st.status, 'fixing', JSON.stringify(st));
    assert.equal(st.attempt, 1);
    assert.equal(st.maxAttempts, 2);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /剪辑\.otio/);
    assert.match(sent[0].text, /LUFS/);

    // 模拟 Agent 调好响度并更新工程 rev：服务自动检测到变化并重新导出成片
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ revision: 2, loudness: { lufs: realLufs, tp: 0 } }));
    const { project, rev } = await readDoc(doc);
    await writeDoc(doc, apply(project, { type: 'setting', key: 'snap', value: false }).project, { rev });
    for (const end = Date.now() + 60000; Date.now() < end && !['done', 'failed'].includes((st = await tools.exportStatus('p:样片')).status);) await new Promise(r => setTimeout(r, 150));
    assert.equal(st.status, 'done', JSON.stringify(st));
    tools.close();

    // 防死循环：连续 2 次改工程后响度仍不达标，第 3 次不再派发，进入 failed + exhausted
    await rm(path.join(dir, 'final', '样片.mp4'), { force: true });
    const sentLoop = [];
    const loopTools = createCutTools({
      dirFor, versions, maxAutoFix: 2, fixPollMs: 100, fixSettleMs: 200,
      sendToChat: async payload => { sentLoop.push(payload); return true; },
    });
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({ revision: 3, loudness: { lufs: -35, tp: -1 } }));
    await loopTools.startExport('p:样片');
    for (let step = 1; step <= 2; step++) {
      for (const end = Date.now() + 30000; Date.now() < end && !((st = await loopTools.exportStatus('p:样片')).status === 'fixing' && st.attempt === step);) await new Promise(r => setTimeout(r, 80));
      assert.equal(st.attempt, step, `第 ${step} 次应进入 fixing：${JSON.stringify(st)}`);
      const cur = await readDoc(doc);
      await writeDoc(doc, { ...cur.project, name: `样片-${step}` }, { rev: cur.rev });
    }
    for (const end = Date.now() + 30000; Date.now() < end && (st = await loopTools.exportStatus('p:样片')).status === 'fixing';) await new Promise(r => setTimeout(r, 100));
    assert.equal(st.status, 'failed', JSON.stringify(st));
    assert.equal(st.exhausted, true);
    assert.equal(sentLoop.length, 2, '达到上限后必须停止自动派发');
    loopTools.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

// 假的预检和命令行：响度过不过看交付清单里的 good，每导一次记一行
async function fakeLoud(opts) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cut-tools-fix-')));
  const dir = path.join(root, '样片'), doc = path.join(dir, 'project', '剪辑.otio'), list = path.join(dir, 'project', 'deliverables.json'), runs = path.join(root, 'runs.txt'), cli = path.join(root, 'cli.mjs');
  await mkdir(path.dirname(doc), { recursive: true });
  await writeDoc(doc, createProject({ name: '样片', width: 240, height: 320 }), { rev: null });
  await writeFile(runs, '');
  await writeFile(cli, `import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(runs)}, 'x');
let good = false; try { good = JSON.parse(readFileSync(${JSON.stringify(list)}, 'utf8')).good; } catch {}
if (!good) { process.stderr.write('交付检查没过，final 没换：响度（-20 LUFS）'); process.exit(1); }`);
  const sent = [], preflight = async () => {
    const good = JSON.parse(await readFile(list, 'utf8').catch(() => '{}')).good;
    return good ? { ok: true } : { ok: false, why: 'loud', lufs: -20, tp: -3, target: { lufs: -14, tolerance: 1, tp: -1, from: '清单' }, detail: '实测 -20.0 LUFS / -3.0 dBTP，目标 -14±1 LUFS / ≤ -1 dBTP' };
  };
  const tools = createCutTools({ dirFor: async () => ({ dir }), versions: async () => [{ id: '', label: '', file: doc }], cli, preflight, fixPollMs: 30, fixSettleMs: 60, sendToChat: async p => { sent.push(p); return true; }, ...opts?.(sent) });
  const touch = async () => { const { project, rev } = await readDoc(doc); await writeDoc(doc, { ...project, name: `${project.name}·` }, { rev }); };
  return { root, list, sent, tools, touch, cli, exports: async () => (await readFile(runs, 'utf8')).length, status: () => tools.exportStatus('p:样片') };
}
const waitFor = async (cond, what) => { for (const end = Date.now() + 20000; Date.now() < end;) { if (await cond()) return; await new Promise(r => setTimeout(r, 25)); } assert.fail(`等不到：${what}`); };

test('导出时字幕没跟上声音：先照声音对一遍再接着导，只对一次；还有对不上的说清原因', async () => {
  const x = await fakeLoud(), calls = path.join(x.root, 'calls.txt'), read = () => readFile(calls, 'utf8').then(s => s.trim().split('\n'), () => []);
  const cli = fixes => writeFile(x.cli, `import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.argv[2] + '\\n'); const said = readFileSync(${JSON.stringify(calls)}, 'utf8');
if (process.argv[2] === 'deliver' && !(${fixes} && said.includes('realign'))) { process.stderr.write('交付检查没过，final 没换：字幕没跟上声音（1 条对不上：c1「好」晚 1.0 秒）'); process.exitCode = 1; }`);
  const doc = path.join(x.root, '样片', 'project', '剪辑.otio'), now = await readDoc(doc); await writeDoc(doc, apply(now.project, { type: 'captions', items: [{ start: 0, end: 30, text: '好' }] }).project, { rev: now.rev });
  try {
    await cli(true); await x.tools.startExport('p:样片'); await waitFor(async () => (await read()).length === 3 && !x.tools.exporting(), '对好了接着导'); assert.deepEqual(await read(), ['deliver', 'realign', 'deliver']); assert.notEqual((await x.status()).status, 'failed');
    await rm(calls); await cli(false); await x.tools.startExport('p:样片'); await waitFor(async () => (await x.status()).status === 'failed', '还是对不上'); assert.deepEqual([await read(), (await x.status()).why], [['deliver', 'realign', 'deliver'], 'captions']);
  } finally { x.tools.close(); await rm(x.root, { recursive: true, force: true }); }
});

test('取消导出：正在导的停下来、连它开的程序一起收，原来的成片不动，还能重新导；在等 Agent 调响度的也能取消，调好了不自己重导', async () => {
  const x = await fakeLoud(), pidFile = path.join(x.root, 'pid.txt'), out = path.join(x.root, '样片', 'final', '样片.mp4');
  try {
    await x.tools.startExport('p:样片'); await waitFor(async () => (await x.status()).status === 'fixing', '派给 Agent');
    assert.ok(!['fixing', 'running', 'failed'].includes((await x.tools.cancelExport('p:样片')).status));
    await writeFile(x.list, JSON.stringify({ good: true })); await x.touch();
    // 另一条没取消的在同样的间隔里已经自己重导了，取消的这条还是没动
    const other = await fakeLoud(); try { await other.tools.startExport('p:样片'); await waitFor(async () => (await other.status()).status === 'fixing', '另一条派给 Agent'); await writeFile(other.list, JSON.stringify({ good: true })); await other.touch(); await waitFor(async () => await other.exports() === 2, '另一条自己重导了'); await waitFor(() => !other.tools.exporting(), '另一条导完'); } finally { other.tools.close(); await rm(other.root, { recursive: true, force: true }); }
    assert.deepEqual([await x.exports(), x.tools.exporting()], [1, false], '取消了就不自动重导');
    // 换一个导不完的命令行：开着一个子进程，收到停止就把它收掉
    await mkdir(path.dirname(out), { recursive: true }); await writeFile(out, '旧成片');
    // 跟真的命令行一样，先装好停止的处理再开子进程、报进度（vibecut/engine/tools/process.mjs）
    await writeFile(x.cli, `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
let c; process.on('SIGTERM', () => { c.once('exit', () => process.exit(130)); c.kill('SIGKILL'); });
c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.stderr.write('35%'); setInterval(() => {}, 1000);`);
    await x.tools.startExport('p:样片'); await waitFor(async () => (await x.status()).progress === 35, '在导'); const pid = Number(await readFile(pidFile, 'utf8'));
    assert.notEqual((await x.tools.cancelExport('p:样片')).status, 'running'); assert.notEqual((await x.status()).status, 'failed', '自己取消的不算没成');
    await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, '子进程也收了');
    assert.equal(await readFile(out, 'utf8'), '旧成片'); assert.equal(x.tools.exporting(), false);
    assert.equal((await x.tools.startExport('p:样片')).status, 'running', '能重新导'); await x.tools.cancelExport('p:样片');
    assert.equal((await x.tools.cancelExport('p:样片')).status, (await x.status()).status, '没在导的时候取消没事');
  } finally { await x.tools.cancelExport('p:样片'); x.tools.close(); await rm(x.root, { recursive: true, force: true }); }
});

test('自动调响度：Agent 还在忙、分几步存、没达标时不重导也不再派；只改交付清单也认；命令路径是真的', async () => {
  let asked = 0;
  const x = await fakeLoud(() => ({ chatBusy: async () => { asked++; return true; } }));
  try {
    await x.tools.startExport('p:样片');
    await waitFor(async () => (await x.status()).status === 'fixing', '派给 Agent');
    assert.ok(x.sent[0].text.includes(`node "${x.cli}" check-audio`), '给的是绝对路径，在哪个目录跑都行');
    await x.touch();
    await waitFor(() => asked >= 3, '没达标，看过几次那段对话还在忙');
    assert.equal((await x.status()).status, 'fixing');
    assert.equal(await x.exports(), 1, '没达标不重导');
    assert.equal(x.sent.length, 1, 'Agent 还在忙，不再派');
    await writeFile(x.list, JSON.stringify({ good: true }));
    await waitFor(async () => await x.exports() === 2, '只改了交付清单也自动重导');
    await waitFor(async () => !['fixing', 'running'].includes((await x.status()).status), '导完');
    assert.notEqual((await x.status()).status, 'failed');
  } finally { x.tools.close(); await rm(x.root, { recursive: true, force: true }); }
});

test('自动调响度：再派时一时派不出去接着等，不当成没成', async () => {
  let calls = 0;
  const x = await fakeLoud(sent => ({ sendToChat: async p => { calls++; if (calls === 2 || calls === 3) return false; sent.push(p); return true; } }));
  try {
    await x.tools.startExport('p:样片');
    await waitFor(async () => (await x.status()).status === 'fixing', '派给 Agent');
    await x.touch();
    await waitFor(() => x.sent.length === 2, '派不出去的两次以后又派出去了');
    const st = await x.status();
    assert.deepEqual([st.status, st.attempt], ['fixing', 2]);
  } finally { x.tools.close(); await rm(x.root, { recursive: true, force: true }); }
});
