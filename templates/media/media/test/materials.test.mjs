// 每条视频的「资料」页（edit/edit-materials.mjs）：全项目自动扫描（加 .catbox/docs/），排除隐藏、缓存、衍生、下级对话、工程内部文件与音视频
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';
import { createEditMaterials, parseLinks } from '../edit/edit-materials.mjs';

const PLATFORM_FILES = fileURLToPath(new URL('../../../../platform/core/files.mjs', import.meta.url));

test('资料清单：只认「## 资料」那一节，每行拆成名称、地址、什么时候用', () => {
  const md = '# 某视频\n\n## 规范\n- 不算 — 这里 — 不是资料\n\n## 资料\n- 汇总 — `sources/汇总.md` — 写稿时看\n- 百科 — https://example.com/a — 核对事实\n- 只有名字\n\n## 别的\n- 也不算 — x — y\n';
  assert.deepEqual(parseLinks(md), [
    { name: '汇总', where: 'sources/汇总.md', when: '写稿时看' },
    { name: '百科', where: 'https://example.com/a', when: '核对事实' },
    { name: '只有名字', where: '', when: '' },
  ]);
  assert.deepEqual(parseLinks('## Materials\n- Wiki — https://example.com — facts\n'), [{ name: 'Wiki', where: 'https://example.com', when: 'facts' }]);
});

test('资料页：全项目扫描分四块（文稿、清单、文档与附件、图片）；排除音视频、工程内部、隐藏、缓存、下级对话和项目外软链', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mat-')), dir = path.join(root, 'p');
  const put = async (rel, text = 'x') => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), text); };
  await put('AGENTS.md', '## 资料\n- 汇总 — `sources/汇总.md` — 写稿时看\n- 笔记 — `docs/笔记.md` — 查规矩\n- 大纲 — `project/文稿/大纲.md` — 定方向\n- 简报 — `sources/资料/简报.pdf` — 看卖点\n- 网页 — https://example.com/a — 核对\n- 截图 — drafts/沟通截图/a.png — 对照\n');
  await put('project/文稿/大纲.md', '# 大纲\n第一段');
  await put('project/文稿/.hidden.md', '隐藏');
  await put('project/文案.txt', '口播词');
  await put('备忘.md', '根上文稿');
  await put('project/.cache/tmp.md', '缓存');
  await put('project/剪辑.made/out.png', '衍生图');
  await put('project/deliverables.json', '{}');
  await put('project/剪辑.otio', '{}');
  // 剪辑自己存的不算资料；用户自己放在 project/ 里的照列
  for (const f of ['历史/剪辑/a1.otio.gz', '历史/剪辑/log.jsonl', '历史/剪辑/tree.json', '素材分析.json', 'cues.json', '剪辑版本.json', '剪辑.en.made/b.json']) await put(`project/${f}`, '{}');
  await put('sources/汇总.md', '# 汇总\n正文');
  await put('sources/资料/简报.pdf', '%PDF-1.4');
  await put('sources/资料/表格.xlsx', 'xlsx');
  await put('sources/screens/a.png'); await put('sources/screens/b.jpg'); await put('sources/boards/c.png');
  await put('sources/原片.mov'); await put('sources/旁白.m4a'); await put('sources/notes.txt', '纯文本');
  await put('drafts/沟通截图/a.png'); await put('drafts/字幕.srt', '1\n00:00:00,000 --> 00:00:01,000\n你好');
  await put('.catbox/docs/笔记.md', '笔记');
  await put('.catbox/chat.json', '{}');
  await put('.env', 'SECRET=1');
  // 下级对话目录：有自己的 .catbox/chat.json，不混进父对话
  await put('英文版/.catbox/chat.json', '{}');
  await put('英文版/project/文案.txt', 'en script');
  await put('英文版/drafts/a.png', 'en img');
  await writeFile(path.join(root, 'outside.md'), '外面的');
  await symlink(path.join(root, 'outside.md'), path.join(dir, 'sources', '外链.md'));
  await symlink(path.join(root, 'outside.md'), path.join(dir, 'project', '文稿', '外链.md'));
  const m = createEditMaterials({ dirFor: async id => (id === 'p:p' ? { dir } : null) });
  const d = await m.data('p:p');
  assert.deepEqual(d.scripts.map(f => f.path), ['project/文稿/大纲.md', '备忘.md', 'project/文案.txt']);
  assert.deepEqual(d.links.map(l => [l.name, l.url || l.path || '', l.kind || '']), [
    ['汇总', 'sources/汇总.md', 'doc'], ['笔记', '.catbox/docs/笔记.md', 'doc'], ['大纲', 'project/文稿/大纲.md', 'doc'], ['简报', 'sources/资料/简报.pdf', 'pdf'], ['网页', 'https://example.com/a', ''], ['截图', 'drafts/沟通截图/a.png', 'image'],
  ]);
  assert.deepEqual(d.docs.map(f => [f.path, f.kind]), [
    ['.catbox/docs/笔记.md', 'doc'],
    ['drafts/字幕.srt', 'doc'],
    ['sources/汇总.md', 'doc'],
    ['sources/资料/表格.xlsx', 'file'],
    ['sources/资料/简报.pdf', 'pdf'],
    ['sources/notes.txt', 'doc'],
  ], '文档、PDF、字幕和附件全列出来，排除工程内部、隐藏、下级对话和软链');
  assert.deepEqual(d.images, [
    { dir: 'drafts/沟通截图', items: [{ path: 'drafts/沟通截图/a.png', name: 'a.png' }] },
    { dir: 'sources/boards', items: [{ path: 'sources/boards/c.png', name: 'c.png' }] },
    { dir: 'sources/screens', items: [{ path: 'sources/screens/a.png', name: 'a.png' }, { path: 'sources/screens/b.jpg', name: 'b.jpg' }] },
  ]);
  assert.equal(await m.doc('p:p', 'project/文稿/大纲.md'), '# 大纲\n第一段');
  assert.equal(await m.doc('p:p', 'project/素材分析.json'), null, '没列的也不给看');
  // 只有剪辑自己存的文件：是空的
  await mkdir(path.join(root, 'q2', 'project', '历史', '剪辑'), { recursive: true }); await writeFile(path.join(root, 'q2', 'project', '历史', '剪辑', 'log.jsonl'), '{}'); await writeFile(path.join(root, 'q2', 'project', '素材分析.json'), '{}');
  const blank = await createEditMaterials({ dirFor: async () => ({ dir: path.join(root, 'q2') }) }).data('p:q2'); assert.deepEqual([blank.scripts, blank.links, blank.docs, blank.images], [[], [], [], []]);
  assert.equal(await m.doc('p:p', 'project/文案.txt'), '口播词');
  assert.equal(await m.doc('p:p', 'drafts/字幕.srt'), '1\n00:00:00,000 --> 00:00:01,000\n你好');
  assert.equal(await m.doc('p:p', 'sources/汇总.md'), '# 汇总\n正文');
  assert.equal(await m.doc('p:p', '.catbox/docs/笔记.md'), '笔记');
  for (const bad of ['sources/外链.md', 'project/文稿/外链.md', 'project/文稿/.hidden.md', 'project/.cache/tmp.md', 'AGENTS.md', '.catbox/chat.json', '.env', 'sources/../../outside.md', 'project/剪辑.otio', 'project/deliverables.json', '英文版/project/文案.txt']) {
    assert.equal(await m.doc('p:p', bad), null, `不给读 ${bad}`);
  }
  // /edit/materials/file：PDF 内联预览，其他附件安全下载，音视频和内部文件拒绝
  const reqFile = async q => {
    let status = 0, headers = {}, chunks = [];
    const res = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } });
    res.writeHead = (s, h) => { status = s; headers = h; };
    await new Promise(resolve => {
      res.on('finish', resolve);
      m.handle({ req: { method: 'GET' }, res, url: new URL(`http://x${q}`), send: (s, body) => { status = s; chunks.push(Buffer.from(JSON.stringify(body))); resolve(); } });
    });
    return { status, headers, body: Buffer.concat(chunks).toString() };
  };
  const pdf = await reqFile('/edit/materials/file?id=p:p&path=sources/资料/简报.pdf');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers['Content-Type'], 'application/pdf');
  assert.match(pdf.headers['Content-Disposition'], /^inline;/);
  const xlsx = await reqFile('/edit/materials/file?id=p:p&path=sources/资料/表格.xlsx');
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.headers['Content-Type'], 'application/octet-stream');
  assert.match(xlsx.headers['Content-Disposition'], /^attachment;/);
  assert.equal((await reqFile('/edit/materials/file?id=p:p&path=sources/原片.mov')).status, 404);
  assert.equal((await reqFile('/edit/materials/file?id=p:p&path=.catbox/chat.json')).status, 404);
  assert.equal((await reqFile('/edit/materials/file?id=p:p&path=英文版/project/文案.txt')).status, 404);
  assert.equal(await m.data('p:没有'), null);
  // 什么都没收的视频：四块都空
  await mkdir(path.join(root, 'q'));
  const empty = await createEditMaterials({ dirFor: async () => ({ dir: path.join(root, 'q') }) }).data('p:q');
  assert.deepEqual(empty, { scripts: [], links: [], docs: [], images: [] });
});

test('资料页：一个目录里文件再多也最多列 2000 个', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mat-'));
  await mkdir(path.join(dir, 'sources'), { recursive: true });
  await Promise.all(Array.from({ length: 2100 }, (_, i) => writeFile(path.join(dir, 'sources', `笔记${i}.md`), 'x')));
  const d = await createEditMaterials({ dirFor: async () => ({ dir }) }).data('p:x');
  assert.equal(d.docs.length, 2000);
});

test('资料页：钥匙和登录态不列、不给看、不给下载；一大堆图片和音视频不把后面的文稿挤没', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mat-many-'));
  const put = async (rel, text = 'x') => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), text); };
  const secret = ['cookies.json', 'token.json', 'sources/a.pem', 'id_rsa', 'client_secret_1.json', 'db.sqlite3', 'sources/.env.local', 'client_secret.txt', 'youtube-client.json', 'bili-live-open.json', 'sources/phone-key', 'tablet-key', 'a/app.db-wal', 'data.sqlite-wal', 'x.sqlite3-shm', 'x.db', 'y.sqlite-journal'];
  for (const f of secret) await put(f);
  await Promise.all(Array.from({ length: 2005 }, (_, i) => put(`drafts/frames/${i}.jpg`)));
  await put('project/文稿/稿.md'); await put('sources/z.pdf');
  const m = createEditMaterials({ dirFor: async () => ({ dir }) }), d = await m.data('p:p');
  assert.deepEqual([d.scripts.map(f => f.path), d.docs.map(f => f.path), d.images[0].items.length, d.cut], [['project/文稿/稿.md'], ['sources/z.pdf'], 2000, true]);
  for (const f of secret) {
    assert.equal(await m.doc('p:p', f), null, f);
    let code = 0;
    await m.handle({ req: { method: 'GET' }, url: new URL(`http://x/edit/materials/file?id=p&path=${encodeURIComponent(f)}`), send: c => { code = c; }, res: null });
    assert.equal(code, 404, f);
  }
});

test('资料页：放得太深没列出来的说一声（cut），只有素材、下级对话和点开头的不算', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mat-deep-')), deep = 'a/b/c/d/e';
  const put = async rel => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), 'x'); };
  const data = () => createEditMaterials({ dirFor: async () => ({ dir }) }).data('p:x');
  await put(`${deep}/还列得到.md`); await put(`${deep}/f/原片.mov`); await put(`${deep}/f/.藏着.md`);
  let d = await data();
  assert.deepEqual([d.docs.map(f => f.path), d.cut], [[`${deep}/还列得到.md`], undefined]);
  await put(`${deep}/f/太深.md`);
  d = await data();
  assert.deepEqual([d.docs.length, d.cut], [1, true]);
});

test('资料页挡钥匙的规矩跟平台「文件」页一样', { skip: !existsSync(PLATFORM_FILES) && '单独的仓库里没有平台' }, async () => {
  const rule = async (file, name) => new RegExp(`^const ${name} = (.+);$`, 'm').exec(await readFile(file, 'utf8'))?.[1];
  const want = await rule(PLATFORM_FILES, 'KEY_FILE');
  assert.ok(want);
  assert.equal(await rule(new URL('../edit/edit-materials.mjs', import.meta.url), 'SECRET'), want);
});

test('资料页：刚新建尚无工程/素材的合法目录传 ?dir= 返回 200 空资料，不存在或越权目录依然 404', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'mat-newdir-')));
  try {
    const videos = path.join(root, 'videos'), fresh = path.join(videos, '刚新建'), outside = path.join(root, 'outside');
    await mkdir(fresh, { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, path.join(videos, '外链目录'));
    const idForDir = dir => {
      if (!dir || !path.isAbsolute(dir)) return '';
      const rel = path.relative(videos, dir).split(path.sep).join('/');
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `p:${rel}` : '';
    };
    const m = createEditMaterials({ dirFor: async () => null, idForDir });
    const get = async q => {
      let status = 0, body = null;
      await m.handle({ req: { method: 'GET' }, url: new URL(`http://x${q}`), send: (s, b) => { status = s; body = b; }, res: null });
      return { status, body };
    };
    const ok = await get(`/edit/materials/data?dir=${encodeURIComponent(fresh)}`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { scripts: [], links: [], docs: [], images: [], id: 'p:刚新建' });
    assert.equal((await get(`/edit/materials/data?dir=${encodeURIComponent(path.join(videos, '不存在'))}`)).status, 404);
    assert.equal((await get(`/edit/materials/data?dir=${encodeURIComponent(outside)}`)).status, 404);
    assert.equal((await get(`/edit/materials/data?dir=${encodeURIComponent(path.join(videos, '外链目录'))}`)).status, 404);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('资料页不列工程用的动画副本、批注画面和素材名字', async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'mat-in-')));
  const put = async rel => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), 'x'); };
  try {
    for (const f of ['project/graphics/title-0123/main.js', 'project/graphics/title-0123/a.ograf.json', 'project/graphics/files/a.png', 'project/批注画面/已发/a.jpg', 'project/素材名字.json', 'sources/说明.md']) await put(f);
    const m = createEditMaterials({ dirFor: async () => ({ dir }) }), d = await m.data('p:p');
    assert.deepEqual([d.scripts, d.docs.map(f => f.path), d.images], [[], ['sources/说明.md'], []]);
    assert.equal(await m.doc('p:p', 'project/素材名字.json'), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
