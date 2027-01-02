// 剪辑页「发布」读哪里的封面（规范：templates/vibecut/docs/project.md）
import test from 'node:test';
import { scriptRev } from '../../../vibecut/src/script-file.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject, makeItem } from '../../../vibecut/engine/core/model.mjs';
import { writeDoc } from '../../../vibecut/engine/store.mjs';
import { createEditCut } from '../edit/edit-cut.mjs';

async function sheetOf(dir) {
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir, records: async () => [] }), sendFile: () => {} });
  let html = '';
  const res = { writeHead() {}, setHeader() {}, end(x) { html = String(x); } };
  const url = new URL('http://x/edit/cut/deliver?id=p1');
  let got = null;
  await cut.handle({ req: { method: 'GET', headers: {} }, res, url, send: (code, value) => { got = value; }, body: async () => ({}) });
  return (got?.covers || []).map(c => c.name);
}

test('素材小版本的地址：下级视频也认，名字不对、想出目录的不给；手机存下来一直用', async () => {
  const sent = [], cut = createEditCut({ vibecutFor: async () => null, dirFor: async id => (id === 'p:甲/乙' ? { dir: '/v/乙' } : null), sendFile: (...a) => { sent.push(a.slice(2)); } });
  const get = async tail => { let code = 200; await cut.handle({ req: { method: 'GET', headers: {} }, res: {}, url: new URL(`http://x/edit/cut/small/${tail}`), send: c => { code = c; }, body: async () => ({}) }); return code; };
  const name = `${'a'.repeat(16)}-${'b'.repeat(16)}.mp4`, id = encodeURIComponent('p:甲/乙');
  assert.equal(await get(`${id}/${name}`), 200); assert.deepEqual(sent, [[path.join('/v/乙', 'project', '.cache', 'small', name), 'video/mp4', { keep: true }]]);
  for (const bad of [`${id}/x.mp4`, `${id}/${encodeURIComponent('../')}${name}`, `${id}/${name}/more`, `${id}`, `p1/${name}`]) assert.equal(await get(bad), 404, bad);
  assert.equal(sent.length, 1);
});

test('录音室标签：桌面端跳录音室 64979，手机端只给纯录音页（不调摄像头、不跳 64979）；没有目录的、录音室不让切的，给一页说明', async () => {
  const asked = [];
  const go = async (dirFor, recorder, { headers = {}, query = 'id=p1' } = {}) => {
    const cut = createEditCut({ vibecutFor: async () => null, dirFor, sendFile: () => {}, recorder });
    const out = { headers: {} };
    const res = { writeHead(code, head) { out.code = code; out.to = head.Location; out.headers = head; }, setHeader() {}, end(x) { out.html = String(x || ''); } };
    await cut.handle({ req: { method: 'GET', headers }, res, url: new URL(`http://x/edit/cut/recorder?${query}`), send: () => {}, body: async () => ({}) });
    return out;
  };
  const ok = await go(async () => ({ dir: '/v/街角小吃' }), async dir => { asked.push(dir); return 'http://127.0.0.1:64979/?key=k'; }, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CatboxApp' } });
  assert.deepEqual([ok.code, ok.to, asked], [302, 'http://127.0.0.1:64979/?key=k&tone=light', ['/v/街角小吃']]);
  // 桌面端透传 lang=en / lang=zh，不合法值忽略
  const enDesk = await go(async () => ({ dir: '/v/街角小吃' }), async () => 'http://127.0.0.1:64979/?key=k', { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CatboxApp' }, query: 'id=p1&lang=en' });
  assert.deepEqual([enDesk.code, enDesk.to], [302, 'http://127.0.0.1:64979/?key=k&tone=light&lang=en']);
  const zhDesk = await go(async () => ({ dir: '/v/街角小吃' }), async () => 'http://127.0.0.1:64979/?key=k', { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CatboxApp' }, query: 'id=p1&lang=zh&tone=dark' });
  assert.deepEqual([zhDesk.code, zhDesk.to], [302, 'http://127.0.0.1:64979/?key=k&tone=dark&lang=zh']);
  const badLangDesk = await go(async () => ({ dir: '/v/街角小吃' }), async () => 'http://127.0.0.1:64979/?key=k', { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CatboxApp' }, query: 'id=p1&lang=fr' });
  assert.deepEqual([badLangDesk.code, badLangDesk.to], [302, 'http://127.0.0.1:64979/?key=k&tone=light']);
  // 手机端：不调用桌面录音室，直接返回纯录音页（仅 microphone 权限，无 camera）
  const mobile = await go(async () => ({ dir: '/v/街角小吃' }), async () => { throw new Error('手机端不应调桌面录音室'); }, { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' } });
  assert.equal(mobile.code, 200);
  assert.equal(mobile.headers['Permissions-Policy'], 'microphone=(self)');
  assert.match(mobile.html, /\/edit\/cut\/web\/mobile-audio\.js/);
  assert.doesNotMatch(mobile.html, /camera|摄像头|video/i);
  assert.doesNotMatch(mobile.html, /准备好了|选音频文件|type="file"/);
  assert.match(mobile.html, /<section id="deck"[\s\S]*?<span id="status"[^>]*><\/span>/);
  // 手机端英文：html lang="en"，无残留中文
  const mobileEn = await go(async () => ({ dir: '/v/街角小吃' }), async () => { throw new Error('手机端不应调桌面录音室'); }, { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' }, query: 'id=p1&lang=en' });
  assert.equal(mobileEn.code, 200);
  assert.match(mobileEn.html, /<html lang="en">/);
  assert.match(mobileEn.html, /<title>Script<\/title>/);
  assert.match(mobileEn.html, /Start recording/);
  assert.doesNotMatch(mobileEn.html, /Ready|Choose audio file|type="file"/i);
  assert.doesNotMatch(mobileEn.html, /[\u4e00-\u9fff]/);
  assert.equal((await go(async () => null, async () => 'x')).code, 404);
  const missEn = await go(async () => null, async () => 'x', { query: 'id=p1&lang=en' });
  assert.equal(missEn.code, 404);
  assert.match(missEn.html, /<html lang="en">/);
  assert.doesNotMatch(missEn.html, /[\u4e00-\u9fff]/);
  // 录音室没开成：英文界面给英文；中文界面原样给那句中文，程序的英文原文不给
  const stuck = async (said, query) => (await go(async () => ({ dir: '/v/街角小吃' }), async () => { throw new Error(said); }, { query })).html;
  const unsaved = '还有未保存的录音，请先保存或删除草稿再切换作品';
  assert.match(await stuck(unsaved, 'id=p1&lang=en'), /unsaved recording/);
  for (const said of [unsaved, '录音室没找到，请检查剪辑模板是否装好', 'Command failed: node x']) { const html = await stuck(said, 'id=p1&lang=en'); assert.doesNotMatch(html, /[\u4e00-\u9fff]|Command failed/); }
  assert.match(await stuck(unsaved, 'id=p1&lang=zh'), /还有未保存的录音/);
  assert.doesNotMatch(await stuck('Command failed: node x', 'id=p1&lang=zh'), /Command failed/);
  // 手机纯录音脚本 mobile-audio.js 中英文词典完整且英文无中文残留
  const mobileJs = await readFile(new URL('../cut/mobile-audio.js', import.meta.url), 'utf8');
  const dm = mobileJs.match(/const I18N = (\{[\s\S]*?\n\});/);
  assert.ok(dm, 'mobile-audio.js 应定义 I18N 词典');
  const dict = new Function(`return (${dm[1]})`)();
  assert.deepEqual(Object.keys(dict.en).sort(), Object.keys(dict.zh).sort());
  for (const [k, v] of Object.entries(dict.en)) {
    const sample = typeof v === 'function' ? v('test') : v;
    assert.doesNotMatch(String(sample), /[\u4e00-\u9fff]/, `mobile-audio.js en.${k} 不应含中文: ${sample}`);
  }
  const busy = await go(async () => ({ dir: '/v/a' }), async () => { throw new Error('<b>还有没存完的录音'); });
  assert.ok(busy.code === 409 && busy.html.includes('&lt;b&gt;还有没存完的录音'), busy.html);
});

test('封面：有交付清单照清单；没有清单只认 final/ 里三个固定名字，不去 drafts/ 里翻', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cupcat-cut-'));
  try {
    for (const sub of ['final', 'drafts/封面', 'project']) await mkdir(path.join(dir, sub), { recursive: true });
    // 只有 drafts 里的旧稿：一张也不显示
    await writeFile(path.join(dir, 'drafts/封面/旧稿-3x4.png'), 'x');
    await writeFile(path.join(dir, 'drafts/封面/封面-3x4.png'), 'x');
    assert.deepEqual(await sheetOf(dir), [], '没有清单、final 里也没有：不拿 drafts 里的图顶上');
    // final 里有固定名字的：有几张显示几张；别的名字不算
    await writeFile(path.join(dir, 'final/封面-3x4.png'), 'x');
    await writeFile(path.join(dir, 'final/封面-16x9.png'), 'x');
    await writeFile(path.join(dir, 'final/封面-旧.png'), 'x');
    assert.deepEqual(await sheetOf(dir), ['竖版 3:4', '横版 16:9']);
    // 有清单：照清单
    await writeFile(path.join(dir, 'project/deliverables.json'), JSON.stringify({ covers: [{ name: '现在这一稿', path: 'drafts/封面/封面-3x4.png' }] }));
    assert.deepEqual(await sheetOf(dir), ['现在这一稿']);
    // 清单是 Agent 写的，混进空项、写错类型也打得开
    await writeFile(path.join(dir, 'project/deliverables.json'), JSON.stringify({ covers: [null, { name: '还是这一稿', path: 'drafts/封面/封面-3x4.png' }, 3], copy: [null, { name: '标题', text: '字' }], views: [null], tags: '甲' }));
    assert.deepEqual(await sheetOf(dir), ['还是这一稿']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('加素材：文件带着原名交给剪辑后台导入（它自己拷进 sources/），临时那份用完就删；有几个版本的，指着最新版本的跟着指过去、指着旧版本的照实说；不认的文件不收', async () => {
  const { Readable } = await import('node:stream');
  const { readFile: read, stat: st } = await import('node:fs/promises');
  const state = { latest: 7, variants: null, asked: [], seen: '' };
  const fetchImpl = async (u, init = {}) => {
    const p = new URL(u).pathname, reply = v => ({ ok: true, status: 200, json: async () => v });
    if (p === '/api/projects') return reply([{ id: 'vp', latest: state.latest }]);
    if (p === '/api/projects/vp/import') { const b = JSON.parse(init.body); state.asked.push(b.path); state.seen = await read(b.path, 'utf8'); state.latest++; return reply({ revision: state.latest }); }
    if (p === '/api/projects/vp/settings') { if (init.method === 'POST') state.variants = JSON.parse(init.body).reviewVariants; return reply({ reviewVariants: state.variants }); }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const cut = createEditCut({ vibecutFor: async () => ({ origin: 'http://v', token: 't', project: 'vp' }), sendFile: () => {}, fetchImpl });
  const add = async (name, variant = '') => {
    const out = {}, req = Object.assign(Readable.from([Buffer.from('片子')]), { method: 'POST', headers: {} });
    await cut.handle({ req, res: {}, url: new URL(`http://x/edit/cut/api/import?id=p1&name=${encodeURIComponent(name)}${variant ? `&variant=${variant}` : ''}`), send: (code, value) => Object.assign(out, { code, ...value }), body: async () => ({}) });
    return out;
  };
  assert.deepEqual(await add('外景 一.mov'), { code: 200, latest: 8, name: '外景 一.mov' });
  assert.equal(path.basename(state.asked[0]), '外景 一.mov');
  assert.equal(state.seen, '片子');
  await assert.rejects(st(path.dirname(state.asked[0])), '临时那份删了');
  for (const bad of ['脚本.sh', '.藏.mov', '../x.txt', '']) assert.equal((await add(bad)).code, 400, bad);
  assert.equal(state.asked.length, 1);
  state.variants = { default: 'h', variants: [{ id: 'h', label: '横', revision: 8 }, { id: 'v', label: '竖', revision: 5 }] };
  assert.equal((await add('a.png', 'h')).code, 200);
  assert.deepEqual(state.variants.variants.map(x => x.revision), [9, 5], '横版跟着指到新版本，竖版不动');
  assert.equal((await add('b.png', 'v')).code, 409);
  assert.deepEqual(state.variants.variants.map(x => x.revision), [9, 5]);
  assert.equal((await add(`${'长'.repeat(300)}.mov`)).name, `${'长'.repeat(196)}.mov`, '名字太长：截短主名，扩展名留着');
});

test('「发布」标签：没有文案清单时，文案从库里这个项目的发布记录拿（标题、各平台的字），一样的只列一次', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cut-copy-'));
  const records = async () => [
    { target: '', title: '总标题', data: { platforms: { bilibili: { title: 'B站标题' } } } },
    { target: 'douyin', title: '总标题', data: { text: '抖音配文' } },
  ];
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir, records }), sendFile: () => {} });
  let html = '';
  const res = { writeHead() {}, setHeader() {}, end(x) { html = String(x); } };
  await cut.handle({ req: { method: 'GET', headers: {} }, res, url: new URL('http://x/edit/cut/sheet?id=p1'), send: () => {}, body: async () => ({}) });
  for (const t of ['B站标题', '抖音配文']) assert.equal(html.split(`<p>${t}</p>`).length - 1, 1, t);
  assert.match(html, /class="block title"><h3>标题<\/h3><p>总标题<\/p>/, '总标题当标题，放最上面');
  await rm(dir, { recursive: true });
});

test('「发布」：三版封面照清单次序并排，文案标题在最上、每条一块能复制，最后是标签', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cut-sheet-'));
  await mkdir(path.join(dir, 'project'), { recursive: true });
  await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({
    covers: [{ name: '竖版 3:4', path: 'final/封面-3x4.png' }, { name: '横版 4:3', path: 'final/封面-4x3.png' }, { name: '横版 16:9', path: 'final/封面-16x9.png' }],
    copy: [{ name: '配文', text: '一句话 <b>' }, { name: '标题', text: '这支的标题' }],
    tags: ['科技', ' 职场 ', ''],
  }));
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir, records: async () => [] }), sendFile: () => {} });
  let html = '';
  await cut.handle({ req: { method: 'GET', headers: {} }, res: { writeHead() {}, setHeader() {}, end(x) { html = String(x); } }, url: new URL('http://x/edit/cut/sheet?id=p1'), send: () => {}, body: async () => ({}) });
  assert.deepEqual([...html.matchAll(/<figcaption>([^<]*)<\/figcaption>/g)].map(m => m[1]), ['竖版 3:4', '横版 4:3', '横版 16:9']);
  assert.deepEqual([...html.matchAll(/<h3>([^<]*)<\/h3>/g)].map(m => m[1]), ['标题', '配文', '标签'], '标题挪到最上面，标签在最后');
  assert.deepEqual([...html.matchAll(/class="cp" data-text="([^"]*)"/g)].map(m => m[1]), ['这支的标题', '一句话 &lt;b&gt;', '科技 职场'], '每条一个复制，复制的是原文；标签一起复制');
  assert.deepEqual([...html.matchAll(/<div class="tags">(.*?)<\/div>/gs)].flatMap(m => [...m[1].matchAll(/<span>([^<]*)<\/span>/g)].map(x => x[1])), ['科技', '职场']);
  assert.ok(!/<table/.test(html), '不再是一张表');
  await rm(dir, { recursive: true });
});

test('手机录音页的提词稿能改：页面上是输入框，改了存回读出来的那个文件；旧的晚到不盖新的，太长的只读，坏请求和没有的视频不写', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mobile-script-'));
  try {
    const cut = createEditCut({ vibecutFor: async () => null, dirFor: async id => (id === 'p1' ? { dir } : null), sendFile: () => {} });
    const call = async (method, u, payload = {}, headers = {}) => {
      let got = null, html = '';
      const res = { writeHead(code, head) { got = { code, head }; }, setHeader() {}, end(x) { html = String(x ?? ''); } };
      await cut.handle({ req: { method, headers }, res, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => payload });
      return html ? { ...got, html } : got;
    };
    const page = await call('GET', '/edit/cut/recorder?id=p1', {}, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' });
    assert.match(page.html, /<textarea id="script-body"/);
    assert.doesNotMatch(page.html, /<section id="script-box"[^>]*hidden/);
    assert.match(page.html, /id="script-loading"/);
    // 提词稿占满中间，不再有「已录音频」页签，录音栏在最下面，带 toast 提示
    assert.doesNotMatch(page.html, /id="tab-takes"|id="takes-box"|id="tab-script"|id="tab-en"/);
    assert.match(page.html, /id="script-save"[^>]*>保存/);
    assert.match(page.html, /id="toast"[^>]*hidden/);
    assert.ok(page.html.indexOf('id="deck"') > page.html.indexOf('id="script-box"'), '录音栏在最下面');
    assert.ok(page.html.indexOf('id="float"') > page.html.indexOf('id="mic-ask"') && page.html.indexOf('id="float"') < page.html.indexOf('id="dictate"'), '浮窗归属底栏选麦胶囊旁');
    assert.match(page.html, /--mic-icon:/, '红色录音键内置麦克风图标');
    assert.match(page.html, /--cam-icon:/, '浮窗按钮带摄像机图标');
    // 没有稿子：存到 project/文案.txt
    assert.deepEqual(await call('GET', '/edit/cut/script?id=p1'), { code: 200, text: '', from: '', rev: '' });
    assert.deepEqual(await call('POST', '/edit/cut/script', { id: 'p1', text: '第一版', from: '', seq: 10 }), { code: 200, ok: true, rev: scriptRev('第一版'), from: 'project/文案.txt' });
    assert.equal(await readFile(path.join(dir, 'project', '文案.txt'), 'utf8'), '第一版');
    await call('POST', '/edit/cut/script', { id: 'p1', text: '', base: scriptRev('第一版'), seq: 11 });
    assert.deepEqual(await call('GET', '/edit/cut/script?id=p1'), { code: 200, text: '', from: 'project/文案.txt', rev: '' });
    // 前面的稿子清空了：不翻出后面旧的那份
    await writeFile(path.join(dir, '口播稿.txt'), '旧稿');
    assert.deepEqual(await call('GET', '/edit/cut/script?id=p1'), { code: 200, text: '', from: 'project/文案.txt', rev: '' });
    // 读到的是口播稿.txt：存回口播稿.txt
    await rm(path.join(dir, 'project'), { recursive: true });
    await writeFile(path.join(dir, '口播稿.txt'), '原稿\n第二行\n');
    const got = await call('GET', '/edit/cut/script?id=p1');
    assert.deepEqual([got.text, got.from], ['原稿\n第二行\n', '口播稿.txt']);
    await call('POST', '/edit/cut/script', { id: 'p1', text: '改过的稿', from: got.from, base: got.rev, by: '甲', seq: 2 });
    // 旧的晚到：不盖
    assert.equal((await call('POST', '/edit/cut/script', { id: 'p1', text: '旧的', from: got.from, base: got.rev, by: '甲', seq: 1 })).stale, true);
    // 另一台设备手里是旧版本：不盖，交回现在的内容
    assert.deepEqual(await call('POST', '/edit/cut/script', { id: 'p1', text: '盖掉', from: got.from, base: got.rev, by: '乙', seq: 9e15 }), { code: 409, conflict: true, text: '改过的稿', rev: scriptRev('改过的稿'), from: '口播稿.txt' });
    // 脚本画面打点与剪辑指令（project/cues.json）：无素材且无指令的空点自动过滤，带 rev/base 冲突校验，损坏文件返回 500 不冒充空数组
    assert.deepEqual(await call('GET', '/edit/cut/cues?id=p1'), { code: 200, version: 1, cues: [], rev: '' });
    const savedCues = await call('POST', '/edit/cut/cues', {
      id: 'p1',
      base: '',
      cues: [
        { id: 'empty', offset: 1, before: 'a', after: 'b' },
        { id: 'c1', offset: 3, time: 12.345, source: 'transcript', before: '改过的', after: '稿', media: { name: '封面.png', kind: 'image', url: '/edit/cut/file/p1/sources/a.png' } },
        { id: 'c2', offset: 4, source: 'script', before: '改过的稿', after: '', note: '这里去网上找一张对比图' },
      ],
    });
    assert.equal(savedCues.code, 200);
    assert.equal(savedCues.cues.length, 2);
    assert.ok(savedCues.rev);
    assert.equal(savedCues.cues[0].time, 12.35);
    assert.equal(savedCues.cues[0].source, 'transcript');
    assert.deepEqual(savedCues.cues[0].media.map(m => m.name), ['封面.png'], '早先存的单个素材也认');
    assert.equal(savedCues.cues[1].note, '这里去网上找一张对比图');
    assert.deepEqual((await call('GET', '/edit/cut/cues?id=p1')).cues, savedCues.cues);
    // 过期 base 返回 409 并不覆盖磁盘
    const clashCues = await call('POST', '/edit/cut/cues', { id: 'p1', base: 'stale-rev', cues: [{ id: 'c3', offset: 0, note: '覆盖' }] });
    assert.equal(clashCues.code, 409);
    assert.equal(clashCues.conflict, true);
    assert.equal(clashCues.cues.length, 2);
    // 超限返回 400
    assert.equal((await call('POST', '/edit/cut/cues', { id: 'p1', base: savedCues.rev, cues: Array.from({ length: 201 }, (_, i) => ({ id: `x${i}`, offset: 0, note: 'n' })) })).code, 400);
    // 损坏文件返回 500，绝不冒充空数组
    await writeFile(path.join(dir, 'project', 'cues.json'), '{broken');
    assert.equal((await call('GET', '/edit/cut/cues?id=p1')).code, 500);
    // GET /edit/cut/transcript：无剪辑工程时返回空 segments
    const tr0 = await call('GET', '/edit/cut/transcript?id=p1');
    assert.equal(tr0.code, 200);
    assert.deepEqual(tr0.segments, []);
    assert.equal(await readFile(path.join(dir, '口播稿.txt'), 'utf8'), '改过的稿');
    // 不认识的 from 不写到别处：只落 project/文案.txt
    assert.equal((await call('POST', '/edit/cut/script', { id: 'p1', text: 'x', from: '../外面.txt', seq: 30 })).from, 'project/文案.txt');
    // 坏请求和没有的视频
    assert.equal((await call('POST', '/edit/cut/script', { id: 'p1', text: 5, seq: 40 })).code, 400);
    assert.equal((await call('POST', '/edit/cut/script', { id: 'p1', text: 'x' })).code, 400);
    assert.equal((await call('POST', '/edit/cut/script', { id: 'p9', text: 'x', seq: 50 })).code, 404);
    // 太长：只给前面一段、标 partial
    await writeFile(path.join(dir, 'project', '文案.txt'), '字'.repeat(200001));
    const long = await call('GET', '/edit/cut/script?id=p1');
    assert.deepEqual([long.text.length, long.partial], [200000, true]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('素材转发：浏览器半路掐掉（拖进度条），这边不卡在等写出，剪辑后台那条也跟着断', async () => {
  const http = await import('node:http');
  let cancelled = false;
  const fetchImpl = async () => new Response(new ReadableStream({
    pull: c => new Promise(r => setImmediate(() => { c.enqueue(new Uint8Array(1 << 20)); r(); })),
    cancel: () => { cancelled = true; },
  }), { status: 200, headers: { 'content-type': 'video/mp4' } });
  const cut = createEditCut({ vibecutFor: async () => ({ origin: 'http://v', token: 't', project: 'vp' }), sendFile: () => {}, fetchImpl });
  let finished = null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    finished = cut.handle({ req, res, url, send: (code, v) => { res.writeHead(code); res.end(JSON.stringify(v)); }, body: async () => ({}) });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    // 只收头、不读身子，让这边的写出缓冲满了，再掐掉
    const req = http.get(`http://127.0.0.1:${server.address().port}/edit/cut/media/p1/vp/a.mp4`, res => { res.pause(); setTimeout(() => req.destroy(), 300); });
    req.on('error', () => {});
    while (!finished) await new Promise(r => setTimeout(r, 10));
    const done = await Promise.race([finished.then(() => true), new Promise(r => setTimeout(() => r(false), 3000))]);
    assert.equal(done, true, '掐掉后这边收尾了');
    assert.equal(cancelled, true, '剪辑后台那条断了');
  } finally { server.closeAllConnections(); server.close(); }
});

test('录音室是自媒体模板声明的服务（端口和录音室默认端口一样）：CatBox 认得它是谁的，不当成没人认领的进程', async () => {
  const { readFile: rf } = await import('node:fs/promises');
  const { fileURLToPath: f2p } = await import('node:url');
  const p = await import('node:path');
  const here = p.dirname(f2p(import.meta.url)), tpl = p.resolve(here, '..', '..');
  const services = JSON.parse(await rf(p.join(tpl, 'template.json'), 'utf8')).services;
  const src = await rf(p.resolve(tpl, '..', 'vibecut', 'src', 'voice-recorder.mjs'), 'utf8');
  const port = Number(/createRecorderServer\(\{[^)]*port = svcPort\((\d+)\)/.exec(src)[1]);
  assert.ok(services.some(s => s.name === '录音室' && s.port === port && !s.command), '声明了、不由平台起');
});

test('非业务底层异常不把原始错误信息直接暴露给前端', async () => {
  const cut = createEditCut({
    vibecutFor: async () => { throw new Error('ECONNREFUSED 127.0.0.1:9999 internal stack'); },
    sendFile: () => {},
  });
  let got = null;
  await cut.handle({
    req: { method: 'GET', headers: {} },
    res: { headersSent: false, end() {} },
    url: new URL('http://127.0.0.1/edit/cut/api/doc?id=p1'),
    send: (code, v) => { got = { code, v }; },
    body: async () => ({}),
  });
  assert.equal(got.code, 502);
  assert.doesNotMatch(got.v.error, /ECONNREFUSED|9999/);
  assert.equal(got.v.error, '剪辑服务暂时不可用，请稍后重试');
});

test('手机「发布」读写交付清单（GET/POST /edit/cut/deliver）：只改传入字段，保留原有封面、响度与其他文案', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cut-deliver-'));
  try {
    await mkdir(path.join(dir, 'project'), { recursive: true });
    await mkdir(path.join(dir, 'final'), { recursive: true });
    await writeFile(path.join(dir, 'final', '封面-3x4.png'), 'png');
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({
      covers: [{ name: '竖版 3:4', path: 'final/封面-3x4.png' }],
      copy: [{ name: '标题', text: '旧标题' }, { name: '简介', text: '简介正文' }],
      tags: ['标签一'],
      loudness: { targetI: -14 },
    }, null, 2));
    const cut = createEditCut({
      vibecutFor: async () => null,
      dirFor: async id => (id === 'p1' ? { dir } : null),
      sendFile: () => {},
    });
    const call = async (method, rawUrl, b) => {
      let out = null;
      await cut.handle({
        req: { method, headers: {} },
        res: {},
        url: new URL(rawUrl, 'http://127.0.0.1'),
        send: (code, body) => { out = { code, body }; },
        body: async () => b,
      });
      return out;
    };
    const r0 = await call('GET', '/edit/cut/deliver?id=p1');
    assert.equal(r0.code, 200);
    assert.equal(r0.body.covers.length, 1);
    assert.equal(r0.body.copy[0].text, '旧标题');
    assert.deepEqual(r0.body.tags, ['标签一']);
    assert.equal(r0.body.plan.at, '');

    const at = '2026-12-26T02:00:00.000Z';
    const r1 = await call('POST', '/edit/cut/deliver', {
      id: 'p1',
      title: '  新标题  ',
      titleEn: 'New English Title',
      tags: ['标签一', '标签二', '标签一'],
      plan: { at, platforms: ['douyin', 'tiktok'] },
    });
    assert.equal(r1.code, 200);
    assert.deepEqual(r1.body, {
      title: '新标题',
      titleEn: 'New English Title',
      tags: ['标签一', '标签二'],
      plan: { at, platforms: ['douyin', 'tiktok'] },
    });
    const saved = JSON.parse(await readFile(path.join(dir, 'project', 'deliverables.json'), 'utf8'));
    assert.deepEqual(saved.covers, [{ name: '竖版 3:4', path: 'final/封面-3x4.png' }]);
    assert.deepEqual(saved.loudness, { targetI: -14 });
    assert.deepEqual(saved.copy, [
      { name: '标题', text: '新标题' },
      { name: '英文标题', text: 'New English Title' },
      { name: '简介', text: '简介正文' },
    ]);

    // 清单里还没有文案、显示的是发布记录里的：改了标题，别的文案和标签还在；标签清空了不会又冒出来
    const recorded = createEditCut({ vibecutFor: async () => null, sendFile: () => {}, dirFor: async () => ({ dir, records: async () => [{ target: 'douyin', title: '发过的标题', data: { platforms: { douyin: { desc: '发过的简介', tags: ['甲', '乙'] } } } }] }) });
    const say = async (method, b) => { let out; await recorded.handle({ req: { method, headers: {} }, res: {}, url: new URL('http://127.0.0.1/edit/cut/deliver?id=p1'), send: (code, body) => { out = { code, body }; }, body: async () => b }); return out; };
    await rm(path.join(dir, 'project', 'deliverables.json'));
    assert.equal((await say('POST', { id: 'p1', title: '新标题' })).code, 200);
    const r2 = (await say('GET')).body;
    assert.equal(r2.copy.find(c => c.name === '标题').text, '新标题');
    assert.ok(r2.copy.some(c => c.text === '发过的简介'), JSON.stringify(r2.copy));
    assert.deepEqual(r2.tags, ['甲', '乙']);
    await say('POST', { id: 'p1', tags: [] });
    assert.deepEqual((await say('GET')).body.tags, []);

    assert.equal((await call('POST', '/edit/cut/deliver', { id: 'p9', title: '无' })).code, 404);
    await writeFile(path.join(dir, 'project', 'deliverables.json'), '{坏掉');
    assert.equal((await call('POST', '/edit/cut/deliver', { id: 'p1', title: '不盖' })).code, 409);
    assert.equal(await readFile(path.join(dir, 'project', 'deliverables.json'), 'utf8'), '{坏掉');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('同名封面覆盖后：/edit/cut/deliver 和 /edit/cut/sheet 的 URL 指纹变化，/edit/cut/file/ 返回 no-store 且不走 304', async () => {
  const { sendFile } = await import('../live/dj.mjs');
  const http = await import('node:http');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cut-cover-cache-'));
  try {
    await mkdir(path.join(dir, 'project'), { recursive: true });
    await mkdir(path.join(dir, 'final'), { recursive: true });
    const coverPath = path.join(dir, 'final', '封面-3x4.png');
    await writeFile(coverPath, 'cover-v1');
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({
      covers: [{ name: '竖版 3:4', path: 'final/封面-3x4.png' }],
    }));
    const thumbPath = path.join(dir, 'final', 'thumb.jpg');
    await writeFile(thumbPath, 'thumb-v1');
    const cut = createEditCut({
      vibecutFor: async () => null,
      dirFor: async id => (id === 'p1' ? { dir } : null),
      fileThumb: async () => thumbPath,
      sendFile,
    });
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      await cut.handle({
        req, res, url,
        send: (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); },
        body: async () => ({}),
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const d1 = await (await fetch(`${base}/edit/cut/deliver?id=p1`)).json();
      const s1 = await (await fetch(`${base}/edit/cut/sheet?id=p1`)).text();
      assert.match(d1.covers[0].url, /\?v=\d+-\d+$/);
      assert.ok(s1.includes(d1.covers[0].url), 'sheet 页面封面 URL 也带指纹');
      const f1 = await fetch(`${base}${d1.covers[0].url}`, { headers: { 'If-Modified-Since': new Date(Date.now() + 60000).toUTCString() } });
      assert.equal(f1.status, 200, '不走 304');
      assert.equal(f1.headers.get('cache-control'), 'no-store');
      assert.equal(await f1.text(), 'cover-v1');

      await writeFile(coverPath, 'cover-v2-longer');
      const d2 = await (await fetch(`${base}/edit/cut/deliver?id=p1`)).json();
      assert.notEqual(d2.covers[0].url, d1.covers[0].url, '覆盖同名封面后 URL 指纹变化');
      const f2 = await fetch(`${base}${d2.covers[0].url}`);
      assert.equal(await f2.text(), 'cover-v2-longer');
      const showHtml = await (await fetch(`${base}/edit/cut/show/p1/final/${encodeURIComponent('封面-3x4.png')}`)).text();
      assert.ok(showHtml.includes(d2.covers[0].url), '/edit/cut/show/ 页面图片 URL 也带指纹');
      const th = await fetch(`${base}/edit/cut/file/p1/final/${encodeURIComponent('封面-3x4.png')}?thumb=1`, { headers: { 'If-Modified-Since': new Date(Date.now() + 60000).toUTCString() } });
      assert.equal(th.status, 200);
      assert.equal(th.headers.get('cache-control'), 'no-store');

      // 动态 HTML 响应统一带 frame-ancestors CSP
      const wantCsp = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*";
      for (const u of [
        `${base}/edit/cut/sheet?id=p1`,
        `${base}/edit/cut/recorder?id=missing`,
        `${base}/edit/cut/show/p1/final/${encodeURIComponent('封面-3x4.png')}`,
        `${base}/edit/cut/?id=p1`,
      ]) {
        const r = await fetch(u);
        assert.match(r.headers.get('content-security-policy') || '', new RegExp(wantCsp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), u);
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('执行批注：Agent 正在改也能提、能交（排在后面），交出去的从文件里撤掉；没发出去、发的时候又改过的留着', async () => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), path = await import('node:path');
  const dir = await mkdtemp(path.join(tmpdir(), 'cue-busy-')), file = path.join(dir, 'project', 'cues.json');
  await mkdir(path.dirname(file)); await writeFile(file, JSON.stringify({ version: 1, cues: [{ id: 'a', time: 1, note: '放大' }] }));
  let ok = false, meanwhile = null; const said = [];
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ id: 'p:x', dir }), sendFile: () => {}, sendToChat: async x => { said.push(x); await meanwhile?.(); return ok; }, working: async w => w.dir === dir });
  const ask = async (method, at, body) => { let got; await cut.handle({ req: { method, headers: {} }, res: {}, url: new URL(at, 'http://x'), send: (code, b) => { got = { code, ...b }; }, body: async () => body }); return got; };
  const save = (base, cues) => ask('POST', '/edit/cut/cues', { id: 'p:x', base, cues }), apply = () => ask('POST', '/edit/cut/cues/apply', { id: 'p:x' }), ids = async () => JSON.parse(await readFile(file, 'utf8')).cues.map(c => c.id);
  try {
    assert.equal((await ask('GET', '/edit/cut/stream?id=p:x')).status, 'working');
    const one = await ask('GET', '/edit/cut/cues?id=p:x');
    assert.equal((await save(one.rev, [...one.cues, { id: 'b', time: 2, note: '换字体' }])).code, 200);
    assert.deepEqual([(await apply()).code, await ids()], [502, ['a', 'b']], '没发出去的都留着');
    ok = true;
    meanwhile = async () => { const now = await ask('GET', '/edit/cut/cues?id=p:x'); await save(now.rev, [now.cues[0], { ...now.cues[1], note: '换字体，再大一点' }, { id: 'c', time: 3, note: '新提的' }]); };
    const got = await apply();
    assert.deepEqual([got.code, got.count, got.cues.map(c => c.id), await ids(), said.at(-1).force], [200, 2, ['b', 'c'], ['b', 'c'], true]);
    assert.equal((await ask('GET', '/edit/cut/cues?id=p:x')).rev, got.rev);
    // 没等到回话又点一次：第一趟还在发，第二趟等它完了再看，已经没有要发的，不发两遍
    const n = said.length; let go; const hold = new Promise(r => { go = r; }); meanwhile = () => hold;
    const first = apply(), second = apply(); go();
    assert.deepEqual([(await first).code, (await second).code, said.length - n, await ids()], [200, 400, 1, []]);
    // 页面一条条交改动：回话没收到、交给 Agent 以后又交来的同一次改动不加回去；还开着的老页面整份带回来的也不收
    const give = (...ops) => ask('POST', '/edit/cut/cues', { id: 'p:x', ops }), op = { op: 'pg-1', id: 'd', cue: { id: 'd', time: 4, note: '去掉这句' } };
    assert.deepEqual([(await give(op)).done, await ids()], [['pg-1'], ['d']]); meanwhile = null; const sent = said.length; assert.equal((await apply()).code, 200);
    assert.deepEqual([(await give(op)).done, await ids()], [['pg-1'], []]);
    assert.deepEqual([(await give({ ...op, op: 'old.x-0' })).done, await ids()], [['old.x-0'], []], '没编号的老备份按内容认');
    assert.deepEqual([(await save((await ask('GET', '/edit/cut/cues?id=p:x')).rev, [op.cue, { id: 'e', time: 5, note: '新的' }])).code, await ids()], [200, ['e']]);
    assert.equal((await apply()).code, 200); assert.equal(said.length - sent, 2); assert.doesNotMatch(said.at(-1).text, /去掉这句/);
    await writeFile(file, '坏了'); assert.equal((await give(op)).code, 500, '读不懂的不覆盖');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('待改批注交给 AI：只发看着的那一版的，写明改哪个工程文件；字幕也取那一版的；没有的版本不发', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cues-variant-'));
  try {
    await mkdir(path.join(dir, 'project'));
    const vs = [];
    for (const [id, label, said] of [['', '中文版', '你好'], ['en', '英文版', 'hello']]) {
      const p = createProject({ name: '样片' }), file = path.join(dir, 'project', id ? `剪辑.${id}.otio` : '剪辑.otio');
      p.seq = 20; p.tracks.unshift({ id: 't9', type: 'text', role: 'captions', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 0, duration: 30, props: { text: said } })], extra: {} });
      await writeDoc(file, p, { rev: null });
      vs.push({ id, label, file });
    }
    const sent = [], cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir }), versions: async () => vs, sendFile: () => {}, sendToChat: async x => { sent.push(x.note || x.text); return true; } });
    const call = async (method, u, payload = {}) => { let got; await cut.handle({ req: { method, headers: {} }, res: {}, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => payload }); return got; };
    const saved = await call('POST', '/edit/cut/cues', { id: 'p1', base: '', cues: [{ id: 'c1', time: 1, note: '默认版改这里' }, { id: 'c2', variant: 'en', time: 2, note: '英文版改这里' }, { id: 'c3', variant: '../x', time: 3, note: '坏版本名' }] });
    assert.deepEqual(saved.cues.map(c => c.variant), [undefined, 'en', undefined]);
    assert.deepEqual([(await call('GET', '/edit/cut/transcript?id=p1&variant=en')).segments[0].text, (await call('GET', '/edit/cut/transcript?id=p1')).segments[0].text], ['hello', '你好']);
    assert.deepEqual(await call('POST', '/edit/cut/cues/apply', { id: 'p1', variant: 'en' }), { code: 200, ok: true, count: 1, cues: saved.cues.filter(c => c.id !== 'c2'), rev: (await call('GET', '/edit/cut/cues?id=p1')).rev });
    assert.match(sent[0], /project\/剪辑\.en\.otio（英文版）/); assert.match(sent[0], /英文版改这里/); assert.doesNotMatch(sent[0], /默认版改这里/); assert.doesNotMatch(sent[0], /cues\.json/);
    await call('POST', '/edit/cut/cues/apply', { id: 'p1' });
    assert.match(sent[1], /project\/剪辑\.otio（中文版）/); assert.doesNotMatch(sent[1], /英文版改这里/);
    assert.equal((await call('POST', '/edit/cut/cues/apply', { id: 'p1', variant: 'fr' })).code, 404); assert.equal(sent.length, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('批注的圈画、画面和语音：跟着批注存，批注删了图就没；坏的图和越界的点不收；语音原样转给识别、结果原样回', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cues-marks-')), shots = path.join(dir, 'project', '批注画面');
  try {
    let heard = null;
    const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir }), sendFile: () => {}, voice: async x => { heard = x; return { status: 500, body: { error: '电脑上还没装语音识别', need: ['whisper-ggml'] } }; } });
    const call = async (method, u, payload = {}, req = {}) => { let got; await cut.handle({ req: { method, headers: {}, ...req }, res: { once() {} }, url: new URL(`http://x${u}`), send: (code, v) => { got = { code, ...v }; }, body: async () => payload }); return got; };
    const jpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 1, 2]).toString('base64')}`, marks = [[[.1, .2], [.5, .25], [2, 0]], [], [['x', 1]]];
    const one = await call('POST', '/edit/cut/cues', { id: 'p1', base: '', cues: [{ id: 'a', time: 1, note: '放大', marks, shot: '../../x.jpg' }, { id: 'b', time: 2, note: '换图', marks }, { id: 'c/../d', time: 3, note: '坏编号', marks }], shots: { a: jpg, b: 'data:image/jpeg;base64,AAAA', 'c/../d': jpg } });
    assert.deepEqual(one.cues.map(c => [c.marks, c.shot]), [[[[[.1, .2], [.5, .25]]], 'project/批注画面/a.jpg'], [[[[.1, .2], [.5, .25]]], undefined], [[[[.1, .2], [.5, .25]]], undefined]]);
    assert.deepEqual(await readdir(shots), ['a.jpg']);
    // 只改字：图还在；批注删了：图跟着没
    const two = await call('POST', '/edit/cut/cues', { id: 'p1', base: one.rev, cues: [{ ...one.cues[0], note: '再放大' }] });
    assert.equal(two.cues[0].shot, 'project/批注画面/a.jpg'); assert.deepEqual(await readdir(shots), ['a.jpg']);
    const three = await call('POST', '/edit/cut/cues', { id: 'p1', base: two.rev, cues: [] });
    assert.deepEqual(three.cues, []); assert.deepEqual(await readdir(shots), []);
    const said = await call('POST', '/edit/cut/voice', {}, { headers: { 'content-type': 'audio/webm' }, async *[Symbol.asyncIterator]() { yield Buffer.from('ab'); yield Buffer.from('c'); } });
    assert.deepEqual([String(heard.bytes), heard.type, said], ['abc', 'audio/webm', { code: 500, error: '电脑上还没装语音识别', need: ['whisper-ggml'] }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
