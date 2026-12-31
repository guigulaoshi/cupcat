// 手机「剪辑」页的「素材」「导出」（edit/cut-tools.mjs，经 edit-cut.mjs 的 /edit/cut/assets、/edit/cut/export）：
// 素材清单标出时间轴上用没用、在项目里的给地址；手机传进 sources/ 的文件加进每一版的素材表；
// 导出走剪辑命令行的交付（cli.mjs deliver，检查全过才换上 final/），成片里记的工程版本等于工程现在的版本才算导好，工程改了、拷进来的没标记的都算过期；
// 带 download=1 取成片时当附件发。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { edit, hold, readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';
import { addMedia } from '../../../vibecut/engine/tools/cli.mjs';
import { addOption, askChoice, pickOption, startChoice, turn } from '../../../vibecut/engine/tree.mjs';
import { probe } from '../../../vibecut/engine/tools/media.mjs';
import { createSmalls, shrink } from '../edit/small.mjs';
import { signOf, wholeOf } from '../edit/same.mjs';
import { createCutTools } from '../edit/cut-tools.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';
import { until as waitFor } from './until.mjs';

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

test('素材清单：新传进来的在最上面、标出用没用；在项目里的给地址；传进 sources/ 的文件加进每一版的素材表，不在 sources/ 的不认', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, en, versions, dirFor } = await setup();
  try {
    const tools = createCutTools({ dirFor, versions });
    const list = await tools.media('p:样片');
    assert.deepEqual(list.map(m => [m.name, m.kind, m.used]), [['配图', 'image', false], ['口播', 'video', true]]);
    assert.ok(Math.abs(list[1].duration - 1) < 0.2, `时长按秒给，不是帧数：${list[1].duration}`);
    assert.match(list[0].url, new RegExp(`^/edit/cut/file/${encodeURIComponent('p:样片')}/sources/${encodeURIComponent('配图.png')}\\?v=\\d+-\\d+$`));
    assert.equal(await tools.media('p:没有'), null);
    // 手机传了一个新文件
    await sh(['-f', 'lavfi', '-i', 'color=c=blue:size=64x64', '-frames:v', '1', path.join(dir, 'sources', '外拍.png')]);
    assert.deepEqual(await tools.add('p:样片', ['外拍.png', '../别处.png', '不存在.png']), { added: 1 });
    assert.deepEqual((await tools.media('p:样片')).map(m => [m.name, m.used]), [['外拍', false], ['配图', false], ['口播', true]], '默认那版加上了，刚传的在最上面');
    assert.ok((await readDoc(en)).project.media && Object.values((await readDoc(en)).project.media).some(m => m.name === '外拍'), '英文版也加上了');
    // 还没登记进工程表的 sources/ 新录音也会自动出现在素材列表里（且不与已有工程素材重复）
    await writeFile(path.join(dir, 'sources', '配音-新.m4a'), 'audio');
    const merged = await tools.media('p:样片');
    assert.ok(merged.some(m => m.name === '配音-新' && m.kind === 'audio' && !m.used), 'sources/ 里的未登记录音自动合并进素材表');
    assert.equal(merged.filter(m => m.name === '口播').length, 1, '已在工程素材表里的不重复列出');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('素材传上来只登记，用到才看：不派给对话、不排定时、不在后台量；旧版排着没发的也不再发；清单和详情里没有抖不抖、能不能用', { skip: ffmpeg ? false : '没有 ffmpeg' }, async t => {
  const { root, dir, versions, dirFor } = await setup(), sent = [], late = [], was = process.env.VIBECUT_STEADY, mark = path.join(root, '量过了');
  // 量晃动的脚本换成会留记号的；定时一排就记下来：过一阵才派的也看得出
  await writeFile(path.join(root, 'steady.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(mark)}, '');`); process.env.VIBECUT_STEADY = `"${process.execPath}" "${path.join(root, 'steady.mjs')}"`;
  const tools = createCutTools({ dirFor, versions, sendToChat: async x => { sent.push(x); return true; } });
  try {
    const old = path.join(dir, 'project', '.cache', '待看素材.json'); await mkdir(path.dirname(old), { recursive: true }); await writeFile(old, JSON.stringify({ 'sources/口播.mp4': { s: 'wait', at: 1, n: 0 }, 'sources/配图.png': { s: 'sent', at: Date.now(), n: 0 } }));
    await sh(['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1', '-pix_fmt', 'yuv420p', path.join(dir, 'sources', '新一.mp4')]);
    const real = globalThis.setTimeout; t.mock.method(globalThis, 'setTimeout', (fn, ms, ...a) => { late.push(ms); return real(fn, ms, ...a); });
    await tools.add('p:样片', ['新一.mp4']); const list = await tools.media('p:样片'), all = await tools.details('p:样片', '');
    t.mock.restoreAll();
    assert.deepEqual(list.map(m => m.name).sort(), ['口播', '新一', '配图'].sort(), '传上来就在清单里'); assert.ok(list.find(m => m.name === '新一').url, '能看');
    assert.deepEqual([sent, late, existsSync(mark)], [[], [], false]);
    for (const m of [...list, ...all.media]) for (const k of ['fit', 'looking', 'reviewing', 'unsent', 'parts']) assert.ok(!(k in m), `${m.name} 不该有 ${k}`);
  } finally { if (was == null) delete process.env.VIBECUT_STEADY; else process.env.VIBECUT_STEADY = was; tools.close(); await rm(root, { recursive: true, force: true }); }
});
test('素材清单：只有声音的 webm 算音频、头上没写时长的也量得出；软链到项目外面的列出来标明放不了、不给地址也不读；项目目录本身经过软链照样给地址', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup(), made = [], smalls = { of: async (_h, f) => { made.push(path.basename(f)); return ''; }, close() {} };
  try {
    const src = path.join(dir, 'sources'), out = path.join(root, '外面.mp4'), link = path.join(root, '入口');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=d=2', '-c:a', 'libopus', '-live', '1', '-f', 'webm', path.join(src, '旁白.webm')]);
    await sh(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=30:d=1', '-pix_fmt', 'yuv420p', out]); await symlink(out, path.join(src, '没进表.mp4'));
    await symlink(out, path.join(src, '进了表.mp4')); await addMedia(doc, [path.join(src, '进了表.mp4')]);
    const tools = createCutTools({ dirFor, versions, smalls }), list = await tools.media('p:样片'), of = n => list.find(m => m.name === n);
    assert.equal(of('旁白').kind, 'audio'); assert.ok(Math.abs(of('旁白').duration - 2) < 0.2, `${of('旁白').duration}`);
    // 同一个外面的文件进了素材表，另一个指着它的链接不重复列
    assert.deepEqual([of('进了表').outside, of('进了表').url, of('进了表').missing, of('没进表')], [true, undefined, false, undefined]);
    assert.equal(of('口播').outside, undefined); assert.ok(of('口播').url); assert.equal(made.some(n => n.includes('进了表')), false, '外面的不做小版本');
    await rm(path.join(src, '没进表.mp4')); await copyFile(out, path.join(root, '外面二.mp4')); await symlink(path.join(root, '外面二.mp4'), path.join(src, '没进表.mp4'));
    const lone = (await tools.media('p:样片')).find(m => m.name === '没进表'); assert.deepEqual([lone.outside, lone.url, lone.kind, lone.id], [true, undefined, 'video', 'source:没进表.mp4']);
    const no = await tools.remove('p:样片', 'source:没进表.mp4'); assert.equal(no.status, 409); assert.match(no.error, /项目外面/); assert.ok(await stat(path.join(root, '外面二.mp4')));
    await symlink(dir, link); const via = await createCutTools({ dirFor: async () => ({ dir: link }), versions }).media('p:样片');
    assert.deepEqual(via.filter(m => ['口播', '配图', '旁白'].includes(m.name)).map(m => [m.name, m.url?.includes('/sources/')]).sort(), [['口播', true], ['旁白', true], ['配图', true]].sort());
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('素材的小版本：看清单时后台做，做好了清单和详情给地址，短边 720、半秒一个关键帧；原片换了重做、旧的不留；原片本来就小的不做；没做成的不反复试；删素材跟着删', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, versions, dirFor } = await setup(), was = process.env.VIBECUT_TRASH, clip = path.join(dir, 'sources', '大片.mp4'), small = path.join(dir, 'project', '.cache', 'small');
  const shoot = seconds => sh(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1440:rate=60', '-f', 'lavfi', '-i', 'sine', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
  let made = 0, fail = false; const logs = [], smalls = createSmalls({ log: t => logs.push(t), make: (...a) => { made++; if (fail) throw new Error('坏了'); return shrink(...a); } }), tools = createCutTools({ dirFor, versions, smalls });
  const big = async () => (await tools.media('p:样片')).find(m => m.name === '大片'), names = async () => (await readdir(small)).sort();
  process.env.VIBECUT_TRASH = path.join(root, 'trash');
  try {
    await shoot(1);
    assert.equal((await big()).small, undefined, '没做好先放原片'); await big(); await smalls.idle();
    const one = (await big()).small; assert.match(one, /^\/edit\/cut\/small\/p%3A%E6%A0%B7%E7%89%87\/[a-f0-9]{16}-[a-f0-9]{16}\.mp4$/);
    assert.equal((await tools.detail('p:样片', '', 'source:大片.mp4')).small, one);
    const file = path.join(small, path.basename(one)), v = await probe(file), keys = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' }).split('\n').map(parseFloat).filter(Number.isFinite);
    assert.deepEqual([v.streams[0].width, v.streams[0].height, v.streams[0].codec, v.streams[1]?.type, keys.filter(t => t < 1)], [720, 960, 'h264', 'audio', [0, 0.5]]); assert.ok((await stat(file)).size < (await stat(clip)).size * 0.7);
    // 「口播」原片本来就小：试一次就记住，不留小版本
    assert.equal((await tools.media('p:样片')).find(m => m.name === '口播').small, undefined); assert.equal((await names()).filter(n => n.endsWith('.raw')).length, 1); assert.equal(made, 2);
    await shoot(1.5); await big(); await smalls.idle(); const two = (await big()).small; assert.notEqual(two, one); assert.deepEqual((await names()).filter(n => n.endsWith('.mp4')), [path.basename(two)], '以前那版不留'); assert.equal(made, 3);
    fail = true; await shoot(0.5); await big(); await smalls.idle(); await big(); await smalls.idle(); assert.equal(made, 4, '没做成的不反复试'); assert.equal((await big()).small, undefined); assert.match(logs.join(), /大片\.mp4 的小版本没做成/);
    assert.equal((await names()).some(n => n.startsWith('.')), false, '做到一半的不留');
    assert.equal((await tools.remove('p:样片', 'source:大片.mp4')).trashed, true); assert.deepEqual((await names()).filter(n => n.endsWith('.mp4')), []);
  } finally { if (was == null) delete process.env.VIBECUT_TRASH; else process.env.VIBECUT_TRASH = was; tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('项目目录经过软链：删素材时做好的小版本跟着删，正在做的当场停；别的项目里同名的不受影响', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, versions } = await setup(), was = process.env.VIBECUT_TRASH, link = path.join(root, '入口'), via = path.join(link, '样片'), small = path.join(dir, 'project', '.cache', 'small'), stopped = [];
  await symlink(path.join(root, 'videos'), link, 'junction');
  let hang = false; const began = [], smalls = createSmalls({ make: (src, out, { signal }) => (hang ? new Promise((_, no) => { began.push(src); signal.addEventListener('abort', () => { stopped.push(src); no(new Error('停了')); }, { once: true }); }) : writeFile(out, 'x')) });
  const linked = async (...a) => (await versions(...a)).map(v => ({ ...v, file: path.join(link, path.relative(path.join(root, 'videos'), v.file)) })), tools = createCutTools({ dirFor: async () => ({ dir: via }), versions: linked, smalls });
  const until = async ok => { await waitFor(async () => ok()); assert.ok(ok()); };
  process.env.VIBECUT_TRASH = path.join(root, 'trash');
  try {
    for (const n of ['一', '二']) await copyFile(path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'sources', `${n}.mp4`));
    await tools.media('p:样片'); await smalls.idle(); const mine = async n => (await tools.media('p:样片')).find(m => m.name === n)?.small, one = path.basename(await mine('一')), two = path.basename(await mine('二'));
    assert.equal((await tools.remove('p:样片', 'source:一.mp4')).trashed, true);
    const left = await readdir(small); assert.equal(left.includes(one), false, '删掉的那条'); assert.ok(left.includes(two), '别的留着');
    // 正在做的：停下，不等它做完
    await writeFile(path.join(dir, 'sources', '三.mp4'), Buffer.concat([await readFile(path.join(dir, 'sources', '二.mp4')), Buffer.alloc(9)])); hang = true; await tools.media('p:样片'); await until(() => began.length === 1);
    assert.equal((await tools.remove('p:样片', 'source:三.mp4')).trashed, true); await smalls.idle(); assert.equal(stopped.length, 1);
    // 两个项目里都有 sources/四.mp4：删这边的，那边正在做的照做
    const other = path.join(root, 'videos', '另一条'), f = path.join(other, 'sources', '四.mp4'); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, 'x'.repeat(99)); await smalls.of(other, f, await stat(f)); await until(() => began.length === 2);
    await smalls.drop(via, path.join(via, 'sources', '四.mp4')); assert.equal(stopped.length, 1); await smalls.drop(other, f); await smalls.idle(); assert.equal(stopped.length, 2);
  } finally { if (was == null) delete process.env.VIBECUT_TRASH; else process.env.VIBECUT_TRASH = was; tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('导入去重：大小和摘要一样的认出来，不管叫什么名字；内容差一点的、软链、项目外的不算；素材表里放在别处的也认，没登记的那几版补上', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, en, versions, dirFor } = await setup(), tools = createCutTools({ dirFor, versions }), src = path.join(dir, 'sources');
  const ask = async f => tools.same('p:样片', { size: (await stat(f)).size, sign: await signOf(f) }), mine = path.join(root, '手机上的.mp4');
  try {
    await copyFile(path.join(src, '口播.mp4'), mine); assert.deepEqual(await ask(mine), { name: '口播.mp4', at: 'sources/口播.mp4' });
    const bytes = await readFile(mine); bytes[bytes.length >> 1] ^= 1; await writeFile(mine, bytes); assert.equal(await ask(mine), null);
    const far = path.join(root, '外面.png'); await sh(['-f', 'lavfi', '-i', 'color=c=green:size=64x64', '-frames:v', '1', far]); await symlink(far, path.join(src, '链接.png')); assert.equal(await ask(far), null);
    // 放在子目录、只有一版登记过
    const deep = path.join(src, '手机', '外拍.png'); await mkdir(path.dirname(deep)); await copyFile(far, deep); assert.equal(await ask(far), null, '没登记的子目录不翻'); await addMedia(doc, [deep]);
    const has = async f => Object.values((await readDoc(f)).project.media).some(m => m.url === pathToFileURL(deep).href); assert.equal(await has(en), false);
    assert.deepEqual(await ask(far), { name: '外拍.png', at: 'sources/手机/外拍.png' }); assert.equal(await has(en), true);
    assert.equal(await tools.same('p:没有', { size: 1, sign: 'a'.repeat(64) }), null); assert.equal(await tools.same('p:样片', { size: 0, sign: '../x' }), null);
    // 已经登记过的再加一次：不多一条
    await tools.add('p:样片', ['口播.mp4']); const n = async () => Object.keys((await readDoc(doc)).project.media).length, was = await n();
    await tools.add('p:样片', ['口播.mp4']); assert.equal(await n(), was);
    // 大文件：头中尾一样、中间不同的不是同一个；真一样的要报了整个文件的才算
    const long = Buffer.alloc((9 << 20) + 5, 3), kept = path.join(src, '长.mp4'), phone = path.join(root, '长的.mp4'); await writeFile(kept, long); await writeFile(phone, long); const q = async f => ({ size: long.length, sign: await signOf(f) });
    assert.deepEqual(await tools.same('p:样片', await q(phone)), { check: true }); assert.deepEqual(await tools.same('p:样片', { ...await q(phone), whole: await wholeOf(phone) }), { name: '长.mp4', at: 'sources/长.mp4' });
    long[2 << 20] = 4; await writeFile(phone, long); assert.equal(await signOf(phone), await signOf(kept), '摘要看不出'); assert.equal(await tools.same('p:样片', { ...await q(phone), whole: await wholeOf(phone) }), null); await rm(kept);
    // 大文件只看三处，两边算得一样
    const big = path.join(root, '大.bin'); await writeFile(big, Buffer.alloc((4 << 20) + 7, 5)); const b = await readFile(big), P = 1 << 20, at = [0, Math.floor((b.length - P) / 2), b.length - P], h = createHash('sha256'); for (const x of at) h.update(b.subarray(x, x + P)); assert.equal(await signOf(big), h.digest('hex'));
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('素材详情：录音列出放在片子哪几秒，静音的轨不算', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup(), tools = createCutTools({ dirFor, versions });
  try {
    await copyFile(path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'sources', '旁白.m4a'));
    const { project, rev } = await readDoc(doc), r = apply(project, { type: 'addMedia', media: { name: '旁白', url: pathToFileURL(path.join(dir, 'sources', '旁白.m4a')).href, duration: 60, video: false, audio: true } });
    const p = structuredClone(r.project), track = { id: 'voice', type: 'audio', name: '', locked: false, hidden: false, muted: false, extra: {}, items: [{ ...structuredClone(p.tracks.find(t => t.role === 'main').items[0]), id: 'v1', kind: 'audio', media: r.result, start: 15, in: 30, duration: 15 }] };
    p.tracks.push(track); await writeDoc(doc, p, { rev });
    const used = async () => (await tools.detail('p:样片', '', r.result)).used.map(u => [u.at, u.long, u.from, u.to]);
    assert.deepEqual(await used(), [[0.5, 0.5, 1, 1.5]]);
    const now = await readDoc(doc); now.project.tracks.find(t => t.id === 'voice').muted = true; await writeDoc(doc, now.project, { rev: now.rev }); assert.deepEqual(await used(), []);
  } finally { tools.close(); await rm(root, { recursive: true, force: true }); }
});

test('素材详情：片子里用了哪几秒、拍了什么一句话，Agent 自己用的都不给；防抖过的归在原片名下、跟着算用上、用着时原片删不掉', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup(), tools = createCutTools({ dirFor, versions });
  try {
    const [pic, clip] = await tools.media('p:样片');
    let d = await tools.detail('p:样片', '', clip.id);
    const all = await tools.details('p:样片', ''); assert.deepEqual(all.media.find(x => x.id === clip.id), d, '一次给齐的跟单条要的一样'); assert.deepEqual(await tools.details('p:样片', '', all.rev), { rev: all.rev, same: true });
    assert.deepEqual([d.seconds, d.note, d.used], [1, null, [{ at: 0, long: 1, from: 0, to: 1 }]]);
    assert.equal(await tools.detail('p:样片', '', 'm99'), null);
    // 旧版写下的带着 use、good：页面上也只剩那一句拍了什么
    await mkdir(path.join(dir, 'project'), { recursive: true }); const film = path.join(dir, 'sources', '口播.mp4');
    await writeFile(path.join(dir, 'project', '素材分析.json'), JSON.stringify({ version: 1, items: { 'sources/口播.mp4': { summary: '一片红', use: '转场', warn: '别剪进片子', sound: '不用原声', who: '没人', work: '逐帧：全红', parts: [{ from: 0, to: 1, text: '糊', good: false }], size: (await stat(film)).size, at: 1 } } }));
    d = await tools.detail('p:样片', '', clip.id); assert.deepEqual(d.note, { summary: '一片红' });
    // 换成防抖过的一份：从原片第 6 帧起
    await copyFile(path.join(dir, 'sources', '口播.mp4'), path.join(dir, 'project', 'steady.mp4'));
    const { project, rev } = await readDoc(doc), url = project.media[clip.id].url;
    let r = apply(project, { type: 'addMedia', media: { name: '口播（防抖）', label: '防抖', made: 'steady-raft', was: { url, in: 6 }, url: pathToFileURL(path.join(dir, 'project', 'steady.mp4')).href, duration: 30, video: true, audio: true, width: 240, height: 320 } });
    r = apply(r.project, { type: 'replace', id: project.tracks.find(t => t.role === 'main').items[0].id, media: r.result, in: 0 }); await writeDoc(doc, r.project, { rev });
    const list = await tools.media('p:样片'); assert.deepEqual(list.map(m => [m.name, m.used]), [['配图', false], ['口播', true]]);
    d = await tools.detail('p:样片', '', clip.id); assert.equal(d.used.length, 1); assert.deepEqual([d.used[0].steady, Math.round(d.used[0].from * 30)], [true, 6]);
    assert.equal((await tools.remove('p:样片', clip.id)).status, 409, '防抖过的还在用，原片不让删');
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
    assert.deepEqual(list.map(m => [m.name, m.kind, m.used, !!m.outside, !!m.url]), [['越界', 'image', false, true, false], ['外拍', 'video', false, false, true], ['配音-01', 'audio', false, false, true]], '指到项目外面的列出来，但不给地址');
    assert.match(list[2].url, new RegExp(`^/edit/cut/file/${encodeURIComponent('p:新片')}/sources/${encodeURIComponent('配音-01.m4a')}\\?v=\\d+-\\d+$`));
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
