// HTML 动画进工程文件（engine/GRAPHICS.md）：格式、时间、参数、画幅、存放、检查、导出、更新、交给别的软件
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as G from '../engine/core/graphics.mjs';
import { createProject, makeItem } from '../engine/core/model.mjs';
import { apply } from '../engine/core/ops.mjs';
import { spread } from '../engine/core/decor.mjs';
import { check as invariants } from '../engine/core/invariants.mjs';
import { fromOtio, toOtio } from '../engine/core/otio.mjs';
import { exportProject } from '../engine/tools/export.mjs';
import { addGraphic, bake, fillIndex, flatten, readPackage, scaffold, setGraphic, storeFile, resolveUrl, store } from '../engine/tools/graphics.mjs';
import { works } from '../engine/tools/plugins.mjs';
import { findChrome } from '../engine/tools/chrome.mjs';
import { graphicPath, handle, handleDoc, handleGraphic, sendGraphic } from '../engine/serve.mjs';
import { readDoc, writeDoc } from '../engine/store.mjs';
import { GREEN, RED, badPage, native, page } from './_graphics.mjs';

const run = promisify(execFile), NO_CHROME = !findChrome() && '这台机器没有 Chrome';
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'graphics-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };
const media = (more = {}) => ({ name: '标题', url: 'graphics/t-000000000000/t.ograf.json', graphic: true, duration: 0, video: true, audio: false, ...more });
function withClip(item = {}, m = {}, size = {}) {
  let p = createProject({ width: 400, height: 300, fps: 30, ...size }), r = apply(p, { type: 'addMedia', media: media(m) });
  r = apply(r.project, { type: 'add', at: 0, item: { media: r.result, duration: 60, props: { data: { a: 1 }, schedule: G.defaultSchedule({ stepCount: 1, actionDurations: [{ type: 'stopAction', duration: 500 }] }, 60, 30) }, ...item } });
  return { p: r.project, id: r.result };
}
const clip = (p, id) => p.tracks.flatMap(t => t.items).find(c => c.id === id);
// 成片第 s 秒几处的颜色：r、g、b、k（黑）……
async function colors(file, s, spots, size = { width: 400, height: 300 }) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(s), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  return spots.map(([x, y]) => { const i = (y * size.width + x) * 3, [r, g, b] = stdout.subarray(i, i + 3); return r > 150 && g < 100 && b < 100 ? 'r' : g > 150 && r < 100 && b < 100 ? 'g' : b > 150 && r < 100 && g < 100 ? 'b' : r + g + b < 60 ? 'k' : r + g + b > 600 ? 'w' : `${r},${g},${b}`; }).join('');
}

test('OTIO：写成 GeneratorReference，读回来一字不差；版本号只在有动画时升到 2；认不出的键留着', () => {
  const { p } = withClip(), doc = JSON.parse(JSON.stringify(toOtio(p))), c = doc.tracks.children.flatMap(t => t.children)[0], ref = c.media_references.DEFAULT_MEDIA;
  assert.deepEqual([ref.OTIO_SCHEMA, ref.generator_kind, ref.available_range, ref.parameters.manifest_url, ref.parameters.data], ['GeneratorReference.1', 'OGraf', null, 'graphics/t-000000000000/t.ograf.json', { a: 1 }]);
  assert.deepEqual([doc.metadata.vibecut.version, toOtio(createProject()).metadata.vibecut.version], [2, 1]);
  assert.equal('data' in c.metadata.vibecut.props, false, '参数只写一处');
  assert.deepEqual(fromOtio(doc), p);
  ref.parameters.later = { x: 1 }; ref.parameters.data = { a: 2 };
  const back = fromOtio(doc);
  assert.deepEqual([clip(back, 'c3')?.props.data ?? back.tracks[0].items[0].props.data, toOtio(back).tracks.children[0].children[0].media_references.DEFAULT_MEDIA.parameters.later], [{ a: 2 }, { x: 1 }]);
});

test('引用是原本：别的软件换过地址的（动画、视频都算），照引用来，不用素材表里的旧地址', () => {
  const { p } = withClip(), doc = JSON.parse(JSON.stringify(toOtio(p))), ref = doc.tracks.children[0].children[0].media_references.DEFAULT_MEDIA;
  ref.parameters.manifest_url = 'graphics/n-111111111111/n.ograf.json';
  const q = fromOtio(doc), c = q.tracks[0].items[0];
  assert.deepEqual([q.media[c.media].url, invariants(q)], ['graphics/n-111111111111/n.ograf.json', []]);
  let v = apply(createProject(), { type: 'addMedia', media: { name: '甲', url: 'file:///a.mp4', duration: 90 } }); v = apply(v.project, { type: 'add', at: 0, item: { media: v.result, duration: 30 } });
  const d2 = JSON.parse(JSON.stringify(toOtio(v.project))); d2.tracks.children[0].children[0].media_references.DEFAULT_MEDIA.target_url = 'file:///b.mp4';
  const w = fromOtio(d2); assert.equal(w.media[w.tracks[0].items[0].media].url, 'file:///b.mp4');
});

test('时间不取整：半速切一刀前后画的是同一刻；入点按 OTIO 自己的 rate 换算；定格一直是一刻', () => {
  const { p, id } = withClip({ speed: 0.5 }), before = G.timestampAt(p, clip(p, id), 1);
  const q = apply(p, { type: 'split', ids: [id], at: 1 }).project, right = q.tracks[0].items[1];
  assert.equal(right.in, 0.5); assert.ok(Math.abs(G.timestampAt(q, right, 0) - before) < 1e-9); assert.deepEqual(invariants(q), []);
  assert.deepEqual(fromOtio(JSON.parse(JSON.stringify(toOtio(q)))), q);
  const doc = JSON.parse(JSON.stringify(toOtio(p))); doc.tracks.children[0].children[0].source_range.start_time = { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 48 };
  assert.equal(G.timestampAt(p, fromOtio(doc).tracks[0].items[0], 0), 2000);
  assert.equal(G.timestampAt(p, { ...clip(p, id), in: 15, freeze: true }, 40), 500);
});

test('拉尾巴是改停留多久：退场总在末尾，变速按倍数，不早于前一个动作；左裁、切开、定格不动它', () => {
  const at = (p, id) => clip(p, id).props.schedule.at(-1).timestamp;
  let { p, id } = withClip({ speed: 2 }); const was = at(p, id);
  p = apply(p, { type: 'trim', id, edge: 'end', delta: -30 }).project; assert.equal(at(p, id), was + 2000);
  p = apply(p, { type: 'trim', id, edge: 'start', delta: 10 }).project; assert.equal(at(p, id), was + 2000);
  const cut = apply(p, { type: 'split', ids: [id], at: 40 }).project; assert.equal(at(cut, id), was + 2000);
  p = apply(p, { type: 'trim', id, edge: 'end', delta: 79 }).project; assert.equal(at(p, id), 0);
  const s = withClip({ freeze: true }); assert.equal(at(apply(s.p, { type: 'trim', id: s.id, edge: 'end', delta: -30 }).project, s.id), 1500);
});

test('长度、动作安排的默认：0、-1、没写都不出负数；steps 里第 0 步的优先', () => {
  const m = (stepCount, ...d) => ({ stepCount, actionDurations: d }), play = (duration, steps) => ({ type: 'playAction', duration, ...(steps ? { steps } : {}) }), stop = duration => ({ type: 'stopAction', duration });
  assert.deepEqual([m(0, play(950)), m(0, play(-1)), m(0, play(0)), m(0), m(1, play(950)), m(0, play(100, [{ duration: 300 }, { step: 0, duration: 2000 }]))].map(x => G.defaultFrames(x, 30)), [29, 150, 150, 150, 150, 60]);
  const stops = (x, frames = 60) => G.defaultSchedule(x, frames, 30).slice(1).map(y => y.timestamp);
  assert.deepEqual([stops(m(1, stop(500))), stops(m(1, stop(0))), stops(m(1, stop(-1))), stops(m(0, stop(500))), stops(m(1, stop(9000)))], [[1500], [2000], [], [], [0]]);
});

test('画多大、几帧：满足的照工程；不满足的 exact、ideal、夹进 min max；要联网的不收；帧率不一样的落到它自己的帧', () => {
  const p = { width: 1080, height: 1920, fps: 30 }, spec = r => G.graphicSpec(r, p), res = (width, height) => ({ resolution: { width, height } });
  assert.deepEqual(spec(undefined), p); assert.deepEqual(spec([res({ exact: 1920 }, { exact: 1080 }), res({ min: 100 }, {})]), p);
  assert.deepEqual(spec([res({ exact: 1920 }, { exact: 1080 })]), { width: 1920, height: 1080, fps: 30 });
  assert.deepEqual(spec([res({ min: 1280, max: 1920 }, { min: 200, max: 800, ideal: 900 })]), { width: 1280, height: 800, fps: 30 });
  assert.equal(spec([{ accessToPublicInternet: { exact: true } }]), null); assert.deepEqual(spec([{ accessToPublicInternet: { ideal: true } }]), p);
  const { p: q, id } = withClip({}, { requirements: [{ frameRate: { exact: 25 } }] });
  assert.deepEqual([0, 1, 2, 6].map(k => Math.round(G.timestampAt(q, clip(q, id), k))), [0, 0, 40, 200]);
  assert.deepEqual([G.engineOk([{ engine: [{ type: 'CEF', version: { min: '139' } }] }], 120), G.engineOk([{ engine: [{ type: 'CEF', version: { min: '139' } }] }], 140), G.engineOk([{}], 0)], [false, true, true]);
});

test('地址：只认 graphics/ 里面的；绝对的、别的协议、..、反斜杠、百分号藏着的都不认', () => {
  assert.deepEqual(G.safeUrl('graphics/a-1/%E6%A0%87.ograf.json'), ['graphics', 'a-1', '标.ograf.json']);
  for (const u of ['/graphics/a/b', 'graphics/../x/y', 'graphics/%2e%2e/b/c', 'graphics/a%2fb/c', 'graphics/a\\b/c', 'http://x/graphics/a/b', 'file:///graphics/a/b', 'graphics/a', 'graphics//b/c', 'x/a/b', null]) assert.equal(G.safeUrl(u), null, String(u));
});

test('读包：不合 OGraf 的、只支持实时的、要联网的、有符号链接的、要图片以外文件的都不收，说清原因', async t => {
  const dir = await temp(t), make = async (n, more) => native(path.join(dir, n), more), no = (d, re) => assert.rejects(readPackage(d), re);
  await no(await make('a', { supportsNonRealTime: false }), /只支持实时/);
  await no(await make('b', { extra: 1 }), /不合 OGraf：extra：不认识/);
  await no(await make('c', { $schema: 'https://ograf.ebu.io/v2/x' }), /不是 OGraf v1/);
  await no(await make('d', { renderRequirements: [{ accessToPublicInternet: { exact: true } }] }), /必须联网/);
  await no(await make('e', { schema: { type: 'object', properties: { v: { type: 'string', gddType: 'file-path', gddOptions: { extensions: ['mp4'] } } } } }), /图片以外的文件/);
  await no(await make('f', { main: 'nope.mjs' }), /main 指的脚本不在/);
  const two = await make('g'); await writeFile(path.join(two, 'x.ograf.json'), '{}'); await no(two, /只能有一份清单/);
  const s = await make('h'); if (await symlink('/etc/hosts', path.join(s, 'x.txt')).then(() => true, () => false)) await no(s, /不能有符号链接/);
  const ok = await make('i'), h = (await readPackage(ok)).hash; await writeFile(path.join(ok, '.DS_Store'), 'x'); assert.equal((await readPackage(ok)).hash, h, '系统文件不算');
  await writeFile(path.join(ok, 'main.mjs'), 'export default 1'); assert.notEqual((await readPackage(ok)).hash, h);
});

test('送动画：包里的文件只凭口令、只读这一个包；.. 、符号链接、别的包、改过的口令都拿不到', async t => {
  const dir = await temp(t), doc = path.join(dir, '剪辑.otio'), url = await store(doc, await readPackage(await native(path.join(dir, 'src')))), img = path.join(dir, '私.png');
  await writeFile(img, GREEN); await writeFile(doc, '{}');
  const pic = await storeFile(doc, img), file = await resolveUrl(doc, url), at = graphicPath(file);
  const linked = await symlink(path.join(dir, pic), path.join(path.dirname(file), 'l.png')).then(() => true, () => false);
  let embed = '';
  const server = http.createServer(async (req, res) => { const u = new URL(req.url, 'http://x'); if (embed) res.setHeader('Content-Security-Policy', embed); if (await handleGraphic(req, res, u, f => f === doc)) return; if (!(await handle(req, res, u))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`, get = async (u, o) => { const r = await fetch(base + u, { redirect: 'manual', ...o }); return [r.status, r]; };
  const [, host] = await get(at), csp = host.headers.get('content-security-policy');
  assert.match(csp, /^sandbox allow-scripts; default-src 'none'/); assert.ok(csp.includes(`${base}${at} `)); assert.doesNotMatch(csp, /allow-same-origin|'self'|\*/);
  assert.deepEqual([(await get(`${at}main.mjs`))[0], (await get(`${at}lib/box.mjs`))[1].headers.get('access-control-allow-origin')], [200, '*']);
  for (const x of ['..%2f..%2ffiles%2f' + path.basename(pic), '%2e%2e/%2e%2e/' + pic, '..%5c..%5c剪辑.otio', 'nope.js', ...(linked ? ['l.png'] : [])]) assert.equal((await get(at + x))[0], 404, x);
  assert.equal((await get(at.replace(/[0-9a-f]{4}\/$/, m => (m === '0000/' ? '1111/' : '0000/'))))[0], 404);
  // 在 CatBox 里跑时服务给的「谁能嵌」要留着，动画页、包里的文件、单张图都一样
  embed = "frame-ancestors 'self'";
  for (const u of [at, `${at}main.mjs`, `/vibecut/graphic?doc=${encodeURIComponent(doc)}&at=${encodeURIComponent(pic)}`]) assert.match((await get(u))[1].headers.get('content-security-policy'), /^sandbox.*; frame-ancestors 'self'$/, u);
  embed = '';
  const ask = (d, u) => `/vibecut/graphic?doc=${encodeURIComponent(d)}&at=${encodeURIComponent(u)}`;
  assert.deepEqual([(await get(ask(doc, url)))[1].headers.get('location'), (await get(ask(doc, pic)))[0], (await get(ask(`${doc}x`, url)))[0], (await get(ask(doc, 'graphics/../剪辑.otio')))[0], (await get(ask(doc, `${url.split('/').slice(0, 2).join('/')}/main.mjs`)))[0]], [at, 200, 404, 404, 404]);
});

test('检查：自己计时、累加、读外面的都不收，说清怎么改；往回跳不准的收下并记着', { skip: NO_CHROME }, async t => {
  const dir = await temp(t), doc = path.join(dir, '剪辑.otio'); await writeDoc(doc, createProject({ width: 400, height: 300 }), { rev: null });
  const no = async (n, script, re) => assert.rejects(addGraphic(doc, await badPage(path.join(dir, n), script), { seconds: 2 }), re);
  await Promise.all([
    no('a', "(function f(){g.clearRect(0,0,400,200);g.fillRect(performance.now()/5%300,0,40,40);requestAnimationFrame(f)})()", /自己在走/),
    no('b', 'let x=0;function seek(){x+=7;g.clearRect(0,0,400,200);g.fillRect(x,0,40,40)}', /跳不准/),
    no('c', 'function seek(){return fetch("https://example.com/x.json")}', /不联网/),
    no('d', 'function seek(){throw new Error("画坏了")}', /画坏了/),
  ]);
  assert.deepEqual((await readDoc(doc)).project.media, {}, '没过的不进工程');
  const r = await addGraphic(doc, await badPage(path.join(dir, 'e'), 'let far=0;function seek(t){far=Math.max(far,t);g.clearRect(0,0,400,200);g.fillRect(far*50,0,40,40)}'), { seconds: 2 });
  assert.equal((await readDoc(doc)).project.media[r.media].forward, true);
});

test('加进工程、导出：透明叠在下面的画面上，CSS 动画、seek、退场、换参数、分步换图、半速都对；没改过的不重渲；改了原来的动画旧工程不变，再加一次才换', { skip: NO_CHROME }, async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', '剪辑.otio'), src = await page(path.join(dir, '网页')), white = path.join(dir, 'w.png'), out = path.join(dir, 'o.mp4');
  await mkdir(path.dirname(doc)); await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=400x300', '-frames:v', '1', white]);
  let p = createProject({ width: 400, height: 300, fps: 30 }), r = apply(p, { type: 'addMedia', media: { name: '白', url: `file://${white}`, duration: 0, video: true, audio: false, width: 400, height: 300 } });
  p = apply(r.project, { type: 'add', at: 0, item: { kind: 'image', media: r.result, duration: 90 } }).project; await writeDoc(doc, p, { rev: null });
  const a = await addGraphic(doc, src, { seconds: 3, exit: 0.5 }), b = await addGraphic(doc, await native(path.join(dir, '卡片')), { data: { title: '一' }, seconds: 3 });
  const { project: q } = await readDoc(doc); assert.match(q.media[a.media].url, /^graphics\/.+-[0-9a-f]{12}\/.+\.ograf\.json$/); assert.match(q.media[b.media].fresh.data.photo, G.FILE_URL, '包里的默认图也存进工程');
  let last; await (async () => { let x = q; for (const m of [a.media, b.media]) { const s = apply(x, { type: 'add', at: 0, newTrack: { type: 'video' }, item: { media: m, duration: 90 } }); x = s.project; last = s.result; } await writeDoc(doc, x, { rev: (await readDoc(doc)).rev }); })();
  const first = clip((await readDoc(doc)).project, last).id, page1 = (await readDoc(doc)).project.tracks.flatMap(x => x.items).find(c => c.media === a.media).id;
  const go = async () => exportProject((await readDoc(doc)).project, out, { doc });
  await go();
  // 红块 (0..50,0)、蓝块 (100t,100)、卡片的图 (300,0) 和绿格 (0,200)
  const spots = [[20, 20], [120, 20], [120, 120], [320, 20], [20, 220], [80, 220]];
  assert.deepEqual([await colors(out, 1, spots), await colors(out, 2.1, spots), await colors(out, 2.8, spots)], ['rwbrgw', 'wrwrgw', 'wwwwww']);
  const cache = path.join(dir, 'project', '.cache', 'graphics'), made = await readdir(cache); await go(); assert.deepEqual(await readdir(cache), made);
  // 参数里换图、分步
  await writeFile(path.join(dir, 'g.png'), GREEN); await assert.rejects(setGraphic(doc, first, { side: 'top' }), /side：只能是/);
  const s = await setGraphic(doc, first, { photo: path.join(dir, 'g.png') }); assert.match(s.data.photo, G.FILE_URL);
  { const { project, rev } = await readDoc(doc), c = clip(project, first), red = await storeFile(doc, path.join(dir, '卡片', 'img', 'red.png')); c.props.schedule.splice(1, 0, { timestamp: 1000, action: { type: 'playAction', params: {} } }, { timestamp: 1500, action: { type: 'updateAction', params: { data: { photo: red } } } }); clip(project, page1).speed = 0.5; await writeDoc(doc, project, { rev }); }
  await go(); assert.deepEqual([await colors(out, 0.5, spots), await colors(out, 1.2, spots), await colors(out, 2, spots)], ['rwwggw', 'rwwggg', 'rwbrgg']);
  // 改了原来的动画：工程里还是原来的；再加一次换过去，别的版本的工程不变
  const en = path.join(dir, 'project', '剪辑.en.otio'); await cp(doc, en); await page(src, '#0f0');
  const n = await addGraphic(doc, src); assert.deepEqual(n.clips, [page1]); assert.equal((await readDoc(en)).project.media[a.media].url, q.media[a.media].url);
  await go(); assert.equal(await colors(out, 2, spots), 'rwgrgg');
  // 新的一份参数对不上：整步不换
  await native(path.join(dir, '卡片'), { schema: { type: 'object', properties: { title: { type: 'string', default: '标题' }, side: { type: 'string', enum: ['start', 'end'], default: 'start' }, photo: { type: 'string', gddType: 'file-path/image-path' } } } });
  const was = (await readDoc(doc)).rev; await assert.rejects(addGraphic(doc, path.join(dir, '卡片')), /没换：有 1 段/); assert.equal((await readDoc(doc)).rev, was);
  // 交给别的软件：没有生成器了，画面一样
  const flat = path.join(dir, 'flat', 'x.otio'); await mkdir(path.dirname(flat)); await flatten(doc, flat); assert.doesNotMatch(await readFile(flat, 'utf8'), /OGraf/); assert.equal(JSON.parse(await readFile(flat, 'utf8')).metadata.vibecut.version, 1);
  await exportProject((await readDoc(flat)).project, out); assert.equal(await colors(out, 2, spots), 'rwgrgg');
});

test('另存给别的软件：贴在原片上的动画、图片都成了普通片段，再打开不会叠两遍', { skip: NO_CHROME }, async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'); await mkdir(path.dirname(doc));
  const pkg = await readPackage(await native(path.join(dir, 'card'))), url = await store(doc, pkg), step = (p, op) => { const r = apply(p, op); return { p: r.project, r: r.result }; };
  let { p, r: film } = step(createProject({ width: 400, height: 300, fps: 30 }), { type: 'addMedia', media: { name: '片', url: 'file:///a.mp4', duration: 90, video: true, audio: false, width: 400, height: 300 } }), card, dot;
  ({ p } = step(p, { type: 'add', at: 0, item: { media: film, duration: 30 } })); ({ p, r: card } = step(p, { type: 'addMedia', media: media({ url, graphicId: pkg.manifest.id }) })); ({ p, r: dot } = step(p, { type: 'addMedia', media: { name: '点', url: 'file:///s.png', duration: 0, video: true, audio: false, width: 20, height: 20 } }));
  for (const [m, item] of [[card, { props: { data: { title: '甲' }, schedule: G.defaultSchedule(pkg.manifest, 3, 30) } }], [dot, { opacity: 0.5 }]]) ({ p } = step(p, { type: 'attach', media: film, item: { media: m, from: 0, to: 3, x: 0.5, y: 0.5, width: 0.5, ...item } }));
  await writeDoc(doc, p, { rev: null }); const out = path.join(dir, 'flat', 'x.otio'), { dir: made } = await flatten(doc, out), { project: q } = await readDoc(out), items = x => x.tracks.flatMap(y => y.items).length;
  assert.deepEqual([items(q), items(spread(q)), Object.values(q.media).some(m => m.graphic || m.attach), (await readdir(made)).length, invariants(q)], [3, 3, false, 1, []]);
});

test('导出：动画文件不在了、别的软件的生成器都报错，不出缺画面的成片', async t => {
  const dir = await temp(t), { p, id } = withClip(), out = path.join(dir, 'o.mp4');
  await assert.rejects(exportProject(p, out, { doc: path.join(dir, '剪辑.otio') }), /文件不在了/);
  const q = createProject({ width: 400, height: 300 }); q.tracks[0].items.push(makeItem(q, { duration: 30, name: '粒子', extra: { ref: { OTIO_SCHEMA: 'GeneratorReference.1', generator_kind: 'Particles' } } }));
  await assert.rejects(exportProject(q, out), /别的软件的生成器（Particles）/); assert.ok(id);
});

test('手机现画：上面没压别的画面才行；压着的回 null，整条出成视频流', () => {
  const { p } = withClip(); assert.ok(G.liveOf(p)); assert.equal(G.liveOf(createProject()), null);
  const r = apply(p, { type: 'addMedia', media: { name: '甲', url: 'file:///a.mp4', duration: 900 } }), on = at => apply(r.project, { type: 'add', at, newTrack: { type: 'video' }, item: { media: r.result, duration: 30 } }).project;
  assert.equal(G.liveOf(on(10)), null); assert.ok(G.liveOf(on(60))); assert.deepEqual(Object.keys(G.liveOf(on(60)).media).length, 1);
});

test('普通网页配外壳：已经有清单的不动；没有网页也没有清单的说清楚', async t => {
  const dir = await temp(t), f = await scaffold(await page(path.join(dir, 'a')), { seconds: 3 }), was = await readFile(f, 'utf8');
  assert.equal(await scaffold(path.join(dir, 'a'), { seconds: 9 }), f); assert.equal(await readFile(f, 'utf8'), was); assert.ok((await readPackage(path.join(dir, 'a'))).manifest.id);
  await mkdir(path.join(dir, 'b')); await assert.rejects(scaffold(path.join(dir, 'b')), /没有 index\.html/); assert.ok(RED.length);
});

test('素材表丢了那一条：照引用建回来，画幅帧率要求、编号都在，画的是同一刻；引用换过地址的不沿用旧的；引用上不认识的键留着', () => {
  const requirements = [{ frameRate: { exact: 25 } }], { p, id } = withClip({}, { graphicId: 'x', requirements, forward: true, fresh: { frames: 60, data: {}, schedule: [] } }), doc = JSON.parse(JSON.stringify(toOtio(p)));
  const ref = doc.tracks.children[0].children[0].media_references.DEFAULT_MEDIA;
  ref.vendor = { a: 1 }; ref.blank = null; ref.metadata.vibecut.later = 2; ref.metadata.vibecut.index.hint = 'h'; doc.metadata.vibecut.media = {};
  const q = fromOtio(doc), c = clip(q, id), m = q.media[c.media];
  assert.deepEqual([m.graphicId, m.requirements, m.forward, m.fresh.frames], ['x', requirements, true, 60]);
  assert.equal(G.timestampAt(q, c, 1), G.timestampAt(p, clip(p, id), 1));
  const again = toOtio(q).tracks.children[0].children[0].media_references.DEFAULT_MEDIA;
  assert.deepEqual([again.vendor, again.blank, again.metadata.vibecut.later, again.metadata.vibecut.index.hint], [{ a: 1 }, null, 2, 'h']);
  ref.parameters.manifest_url = 'graphics/n-111111111111/n.ograf.json';
  const w = fromOtio(doc); assert.equal(w.media[clip(w, id).media].requirements, undefined);
});

test('清单的 schema：没做的写法、找不到的 $ref 不当成通过；$ref、allOf、数组、任意键里的图片都认得；默认值也照 $ref 找；更新可以只给里面的一部分', async () => {
  const bad = (schema, v) => G.validate(schema, v).length > 0;
  assert.ok(bad({ multipleOf: 2 }, 3)); assert.ok(!bad({ multipleOf: 0.1 }, 0.3)); assert.ok(bad({ $ref: '#/$defs/no' }, 1)); assert.ok(bad({ unevaluatedProperties: false }, {})); assert.ok(bad({ $ref: '#name' }, 1)); assert.ok(!bad({ $ref: '#' }, 1)); assert.ok(bad({ allOf: [{ $ref: '#' }], type: 'string' }, 1)); assert.ok(bad({ pattern: '(' }, 'a'));
  assert.ok(bad({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }])); assert.ok(bad({ prefixItems: [{ type: 'string' }], items: false }, ['a', 1])); assert.ok(bad({ contains: { const: 1 } }, [2]));
  assert.ok(bad({ minProperties: 1 }, {})); assert.ok(bad({ propertyNames: { maxLength: 1 } }, { ab: 1 })); assert.ok(bad({ dependentRequired: { a: ['b'] } }, { a: 1 }));
  const schema = { type: 'object', $defs: { pic: { type: 'string', gddType: 'file-path/image-path', default: 'd.png' }, node: { type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/node' } }, pic: { $ref: '#/$defs/pic' } } } },
    properties: { one: { allOf: [{ $ref: '#/$defs/pic' }] }, tree: { $ref: '#/$defs/node' }, text: { type: 'string' } }, additionalProperties: { anyOf: [{ type: 'number' }, { $ref: '#/$defs/pic' }] } };
  assert.deepEqual(await G.mapFiles(schema, { one: 'a', tree: { pic: 'b', kids: [{ pic: 'c' }] }, text: 'x', more: 'e' }, v => `<${v}>`), { one: '<a>', tree: { pic: '<b>', kids: [{ pic: '<c>' }] }, text: 'x', more: '<e>' });
  assert.deepEqual(await G.mapFiles({ prefixItems: [{ type: 'string' }], items: { gddType: 'file-path' } }, ['字', '图'], v => `<${v}>`), ['字', '<图>']);
  assert.deepEqual(G.defaultsOf(schema), { one: 'd.png', tree: { pic: 'd.png' } });
  const m = { schema: { type: 'object', required: ['score'], properties: { score: { type: 'object', required: ['home', 'away'], properties: { home: { type: 'number' }, away: { type: 'number' } } } } } }, up = score => [{ timestamp: 0, action: { type: 'updateAction', params: { data: { score } } } }];
  assert.deepEqual(G.checkInputs(m, { data: { score: { home: 0, away: 0 } }, schedule: up({ home: 1 }) }), []);
  assert.equal(G.checkInputs(m, { data: { score: { home: 0, away: 0 } }, schedule: up({ home: 'x' }) }).length, 1);
  const need = version => [{ engine: [{ type: 'Chromium', ...(version ? { version } : {}) }] }];
  assert.deepEqual([G.engineOk(need(), 120), G.engineOk(need({ min: '130' }), 120), G.engineOk(need({ max: '110' }), 120), G.engineOk(need({ min: '100.0.1' }), 120), G.engineOk(need(), 0), G.engineOk([{ accessToPublicInternet: { exact: true } }, ...need({ min: '130' })], 120)], [true, false, false, true, false, false]);
});

test('替换、重选时段、粘贴：动画没有固定长度，参数跟着素材走；换过包以后贴旧的也贴得上', () => {
  const fresh = { frames: 60, data: { b: 1 }, schedule: G.defaultSchedule({ stepCount: 1, actionDurations: [{ type: 'stopAction', duration: 500 }] }, 60, 30) };
  let { p, id } = withClip(); let r = apply(p, { type: 'addMedia', media: media({ url: 'graphics/o-111111111111/o.ograf.json', fresh }) }); const other = r.result;
  r = apply(r.project, { type: 'addMedia', media: { name: '片', url: 'file:///a.mp4', duration: 900, video: true, audio: true, width: 400, height: 300 } }); const film = r.result;
  p = apply(r.project, { type: 'trim', id, edge: 'end', delta: -30 }).project;
  p = apply(p, { type: 'replace', id, media: other }).project; assert.deepEqual([clip(p, id).props.data, clip(p, id).props.schedule.at(-1).timestamp], [{ b: 1 }, 2500]);
  p = apply(p, { type: 'slip', id, in: 1.5 }).project; assert.equal(clip(p, id).in, 1.5); assert.deepEqual(invariants(p), []);
  const gone = apply(p, { type: 'replace', id, media: film }).project; assert.deepEqual(['data' in clip(gone, id).props, 'schedule' in clip(gone, id).props], [false, false]);
  const copied = { items: [{ item: structuredClone(clip(p, id)), track: 't1' }], media: { [other]: p.media[other] } };
  let q = apply(apply(p, { type: 'delete', ids: [id] }).project, { type: 'removeMedia', ids: [other] }).project;
  r = apply(q, { type: 'paste', at: 0, ...copied }); assert.equal(r.project.media[clip(r.project, r.result[0]).media].url, p.media[other].url); assert.deepEqual(invariants(r.project), []);
});

test('存放：graphics/ 往下哪一级是符号链接都不认；清单、工程里写着的本机路径读不到，用户当面给的才行', async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'), out = path.join(dir, 'secret'); await mkdir(path.dirname(doc), { recursive: true }); await mkdir(out);
  await writeFile(path.join(out, 'x.ograf.json'), '{}'); await writeFile(path.join(out, 's.png'), RED);
  if (process.platform !== 'win32') {
    await mkdir(path.join(dir, 'project', 'graphics')); await symlink(out, path.join(dir, 'project', 'graphics', 'x-000000000000'));
    assert.equal(await resolveUrl(doc, 'graphics/x-000000000000/x.ograf.json'), null);
    await rm(path.join(dir, 'project', 'graphics'), { recursive: true }); await symlink(out, path.join(dir, 'project', 'graphics')); await mkdir(path.join(out, 'files')); await writeFile(path.join(out, 'files', '000000000000.png'), RED);
    assert.equal(await resolveUrl(doc, 'graphics/files/000000000000.png'), null); await rm(path.join(dir, 'project', 'graphics'));
  }
  const src = await native(path.join(dir, 'card')), file = path.join(src, 'card.ograf.json'), m = JSON.parse(await readFile(file, 'utf8')); m.schema.properties.photo.default = path.join(out, 's.png'); await writeFile(file, JSON.stringify(m));
  await writeDoc(doc, createProject({ width: 400, height: 300, fps: 30 }), { rev: null });
  await assert.rejects(addGraphic(doc, src), /动画包外面的图片/);
  m.schema.properties.photo.default = await storeFile(doc, path.join(out, 's.png')); await writeFile(file, JSON.stringify(m));
  await assert.rejects(addGraphic(doc, src), /工程里别的图片/);
});

test('改参数：两处同时改不同的，都留得住；界面上刚拖过的退场也在', async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'); await mkdir(path.dirname(doc));
  const pkg = await readPackage(await native(path.join(dir, 'card'))), url = await store(doc, pkg), { p, id } = withClip({ props: { data: { title: '甲', side: 'left' }, schedule: G.defaultSchedule(pkg.manifest, 60, 30) } }, { url, graphicId: 'test-card' });
  await writeDoc(doc, p, { rev: null });
  await Promise.all([setGraphic(doc, id, { title: '乙' }), setGraphic(doc, id, { side: 'right' })]);
  const { data } = clip((await readDoc(doc)).project, id).props; assert.deepEqual([data.title, data.side], ['乙', 'right']);
});

test('画不了的不出错的画面：叠了几个变速的、别的大版本的、画幅要求对不上的，导出都报错；缺的信息照清单补', { skip: NO_CHROME }, async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'); await mkdir(path.dirname(doc));
  const src = await native(path.join(dir, 'card'), { renderRequirements: [{ frameRate: { exact: 25 } }] }), pkg = await readPackage(src), url = await store(doc, pkg), { p, id } = withClip({ duration: 2, props: { data: { title: '甲' }, schedule: [] } }, { url });
  const cache = path.join(dir, 'cache'), fails = (q, why) => assert.rejects(bake(q, doc, cache), why), edit = (q, fn) => { const x = structuredClone(q); fn(clip(x, id), x); return x; };
  const full = await fillIndex(doc, p); assert.deepEqual([full.media[clip(p, id).media].graphicId, full.media[clip(p, id).media].requirements], ['test-card', pkg.manifest.renderRequirements]);
  await fails(edit(p, c => { c.extra.effects = [{ OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: 2, enabled: true }]; }), /叠了好几个变速/);
  await fails(edit(full, (c, q) => { delete q.media[c.media].requirements; }), /对不上/);
  const at = path.join(dir, 'project', ...url.split('/').map(decodeURIComponent)); await writeFile(at, (await readFile(at, 'utf8')).replace('/v1/', '/v2/'));
  await fails(p, /不是 OGraf v1/);
});

test('几处同时要同一段：先来的取消了，后来的照样拿到；都取消了才停', { skip: NO_CHROME }, async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'); await mkdir(path.dirname(doc));
  const pkg = await readPackage(await native(path.join(dir, 'card'))), url = await store(doc, pkg), { p } = withClip({ duration: 20, props: { data: { title: '甲' }, schedule: G.defaultSchedule(pkg.manifest, 20, 30) } }, { url }), cache = path.join(dir, 'cache');
  const stop = new AbortController(), first = bake(p, doc, cache, { signal: stop.signal, progress: f => { if (f > 0) stop.abort(); } }), second = bake(p, doc, cache);
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal((await readdir(cache)).filter(n => n.endsWith('.mov')).length <= 1, true); const q = await second; assert.ok(Object.values(q.media).some(m => m.baked));
  let held = 0; const both = new AbortController(); await rm(cache, { recursive: true }); await assert.rejects(bake(p, doc, cache, { signal: both.signal, progress: f => { if (f > 0) { held = [...works].filter(w => w.startsWith(cache)).length; both.abort(); } } }), { name: 'AbortError' });
  assert.equal(held, 2, '截图目录、半截的视频都登记着，命令被打断时一起收');
  for (let i = 0; i < 400 && [...works].some(w => w.startsWith(cache)); i++) await new Promise(r => setTimeout(r, 25)); assert.deepEqual((await readdir(cache)), []);
});

test('做不了的时间效果原样留着：叠了几个的、倒放的读写一趟一字不差；停用的不算；只有一个的照用，名字和备注也留着', () => {
  const { p, id } = withClip(), doc = JSON.parse(JSON.stringify(toOtio(p))), c = doc.tracks.children[0].children[0];
  const fx = (time_scalar, more = {}) => ({ OTIO_SCHEMA: 'LinearTimeWarp.1', metadata: { a: 1 }, name: '快', effect_name: 'LinearTimeWarp', enabled: true, time_scalar, ...more });
  const trip = effects => { c.effects = effects; const q = fromOtio(doc); return [toOtio(q).tracks.children[0].children[0].effects, G.graphicProblem(q, clip(q, id)), clip(q, id).speed]; };
  for (const list of [[fx(2, { enabled: false }), fx(3), fx(0.5)], [fx(-1)]]) { const [out, why] = trip(list); assert.deepEqual(out, list); assert.ok(why); }
  let [out, why, speed] = trip([fx(2, { enabled: false })]); assert.deepEqual([out, why, speed], [[fx(2, { enabled: false })], '', 1]);
  [out, why, speed] = trip([fx(2)]); assert.deepEqual([out, why, speed], [[fx(2)], '', 2]);
});

test('打开工程：素材表和引用都没记画幅帧率要求的，照清单补上再给页面，跟导出画同一刻；文件不动', async t => {
  const dir = await temp(t), doc = path.join(dir, 'project', 'a.otio'); await mkdir(path.dirname(doc));
  const pkg = await readPackage(await native(path.join(dir, 'card'), { renderRequirements: [{ frameRate: { exact: 25 } }] })), url = await store(doc, pkg), { p, id } = withClip({}, { url });
  const { rev } = await writeDoc(doc, p, { rev: null }), was = await readFile(doc, 'utf8');
  const server = http.createServer(async (q, r) => { if (!(await handleDoc(q, r, new URL(q.url, 'http://x'), async () => true))) r.end(); }); await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const got = await fetch(`http://127.0.0.1:${server.address().port}/vibecut/doc?path=${encodeURIComponent(doc)}`), q = fromOtio(await got.json());
  assert.deepEqual([q.media[clip(q, id).media].requirements, got.headers.get('etag'), await readFile(doc, 'utf8')], [pkg.manifest.renderRequirements, rev, was]);
});

test('动画包里的图太大：加的时候提醒；给手机送压小的，像素大小和透明都不变，电脑和导出照旧用原图；压好的留着，不重做', { skip: NO_CHROME }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'big-pics-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const src = path.join(dir, '大图'), doc = path.join(dir, 'project', '剪辑.otio'), ff = args => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]); await mkdir(path.join(src, 'img'), { recursive: true }); await mkdir(path.dirname(doc));
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=1600x1200,noise=alls=40:allf=u,format=rgba,geq=r=\'r(X,Y)\':g=\'g(X,Y)\':b=\'b(X,Y)\':a=\'if(lt(X,800),255,0)\'', '-frames:v', '1', path.join(src, 'img', 'a.png')]); ff(['-f', 'lavfi', '-i', 'color=red:s=20x20', '-frames:v', '1', path.join(src, 'img', 'b.png')]);
  // 太长的 WebP 装不下；包里自己也有叫 graphics 的目录
  await mkdir(path.join(src, 'img', 'graphics')); ff(['-f', 'lavfi', '-i', 'color=gray:s=60x17000,noise=alls=40:allf=u', '-frames:v', '1', path.join(src, 'img', 'tall.png')]); ff(['-f', 'lavfi', '-i', 'color=gray:s=700x700,noise=alls=40:allf=u', '-frames:v', '1', path.join(src, 'img', 'graphics', 'c.png')]);
  await writeFile(path.join(src, 'index.html'), '<!doctype html><body style="margin:0"><img id="i" src="img/a.png" width="400"><script>function seek(){}</script></body>');
  await writeDoc(doc, createProject({ width: 400, height: 300, fps: 30 }), { rev: null });
  const { notes, media } = await addGraphic(doc, src, { seconds: 1 }); assert.match(notes.join(), /包里的图一共 [\d.]+ MB（最大的 img\/a\.png/);
  const url = (await readDoc(doc)).project.media[media].url, server = http.createServer(async (req, res) => { const u = new URL(req.url, 'http://x'); if (u.pathname === '/at') return sendGraphic(res, doc, url, { small: u.searchParams.has('small') }); if (!(await handle(req, res, u))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`, get = async (q, f) => { const home = (await fetch(`${base}/at${q}`, { redirect: 'manual' })).headers.get('location'), r = await fetch(`${base}${home}${f}`); return { type: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) }; };
  const big = await readFile(path.join(src, 'img', 'a.png')), full = await get('', 'img/a.png'), light = await get('?small=1', 'img/a.png'); assert.ok(big.length > 4 * 1048576, `${big.length}`);
  assert.deepEqual([full.type, full.body.equals(big), light.type], ['image/png', true, 'image/webp']); assert.ok(light.body.length < big.length / 3, `${light.body.length} / ${big.length}`);
  const out = path.join(dir, 'x.webp'), raw = path.join(dir, 'x.png'); await writeFile(out, light.body); ff(['-i', out, raw]); const px = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out], { encoding: 'utf8' }).trim(); assert.equal(px, '1600,1200');
  assert.equal(light.body.subarray(12, 16).toString(), 'VP8X', '带透明'); assert.equal((await get('?small=1', 'img/b.png')).type, 'image/png', '小图照送');
  const kept = path.join(path.dirname(doc), '.cache', 'graphic-small'), had = await readdir(kept); assert.deepEqual(had.map(x => path.extname(x)).sort(), ['.raw', '.webp', '.webp']);
  const tall = await get('?small=1', 'img/tall.png'); assert.ok(tall.body.length > 300 * 1024); assert.deepEqual([tall.type, tall.body.equals(await readFile(path.join(src, 'img', 'tall.png')))], ['image/png', true], '太长的送原图，不少一截');
  assert.equal((await get('?small=1', 'img/graphics/c.png')).type, 'image/webp'); assert.deepEqual((await readdir(path.dirname(doc), { recursive: true })).filter(x => path.basename(x) === 'graphic-small'), [path.join('.cache', 'graphic-small')], '小文件不写进动画包'); await get('?small=1', 'img/a.png'); assert.deepEqual(await readdir(kept), had);
});
