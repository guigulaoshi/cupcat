// 手机「剪辑」页的「素材」「导出」（edit/cut-tools.mjs，经 edit-cut.mjs 的 /edit/cut/assets、/edit/cut/export）：
// 素材清单标出时间轴上用没用、在项目里的给地址；手机传进 sources/ 的文件加进每一版的素材表；
// 导出走剪辑命令行的交付（cli.mjs deliver，检查全过才换上 final/），成片里记的工程版本等于工程现在的版本才算导好，工程改了、拷进来的没标记的都算过期；
// 带 download=1 取成片时当附件发。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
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
    assert.equal(list[1].url, `/edit/cut/file/${encodeURIComponent('p:样片')}/sources/${encodeURIComponent('配图.png')}`);
    assert.equal(await tools.media('p:没有'), null);
    // 手机传了一个新文件
    await sh(['-f', 'lavfi', '-i', 'color=c=blue:size=64x64', '-frames:v', '1', path.join(dir, 'sources', '外拍.png')]);
    assert.deepEqual(await tools.add('p:样片', ['外拍.png', '../别处.png', '不存在.png']), { added: 1 });
    assert.ok((await tools.media('p:样片')).some(m => m.name === '外拍' && !m.used), '默认那版加上了');
    assert.ok((await readDoc(en)).project.media && Object.values((await readDoc(en)).project.media).some(m => m.name === '外拍'), '英文版也加上了');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('导出：跟 Agent 一样交付（没有响度目标不导，检查全过才换上 final/）；按成片里的版本标记算导好或过期；接口带 download=1 当附件发', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const { root, dir, doc, versions, dirFor } = await setup();
  try {
    const tools = createCutTools({ dirFor, versions });
    assert.equal((await tools.exportStatus('p:样片')).status, 'idle');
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
    assert.equal((await tools.exportStatus('p:样片', 'en')).status, 'idle', '英文版另算，文件名带版本名');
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
