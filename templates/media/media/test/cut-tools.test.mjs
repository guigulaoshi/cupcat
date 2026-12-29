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
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { readDoc, writeDoc } from '../../../vibecut/engine/store.mjs';
import { addMedia } from '../../../vibecut/engine/tools/cli.mjs';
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

    // 验证 /edit/cut/audio-check 提前发现不达标
    const tools = createCutTools({
      dirFor, versions, maxAutoFix: 2, fixPollMs: 120,
      sendToChat: async payload => { sent.push(payload); return true; },
    });
    const cut = createEditCut({ vibecutFor: async () => null, dirFor, versions, tools, sendFile: async () => {} });
    let pre;
    await cut.handle({ req: { method: 'GET', headers: {} }, res: {}, url: new URL(`http://x/edit/cut/audio-check?id=${encodeURIComponent('p:样片')}`), send: (c, b) => { pre = [c, b]; }, body: async () => ({}) });
    assert.equal(pre[0], 200);
    assert.equal(pre[1].ok, false);
    assert.equal(pre[1].why, 'loud');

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
