// 每条视频的「资料」页（edit/edit-materials.mjs）：资料清单从上下文的「资料」一节来，文档和图片从 sources/ 和 .catbox/docs/ 来，项目外面的不给
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEditMaterials, parseLinks } from '../edit/edit-materials.mjs';

test('资料清单：只认「## 资料」那一节，每行拆成名称、地址、什么时候用', () => {
  const md = '# 某视频\n\n## 规范\n- 不算 — 这里 — 不是资料\n\n## 资料\n- 汇总 — `sources/汇总.md` — 写稿时看\n- 百科 — https://example.com/a — 核对事实\n- 只有名字\n\n## 别的\n- 也不算 — x — y\n';
  assert.deepEqual(parseLinks(md), [
    { name: '汇总', where: 'sources/汇总.md', when: '写稿时看' },
    { name: '百科', where: 'https://example.com/a', when: '核对事实' },
    { name: '只有名字', where: '', when: '' },
  ]);
  assert.deepEqual(parseLinks('## Materials\n- Wiki — https://example.com — facts\n'), [{ name: 'Wiki', where: 'https://example.com', when: 'facts' }]);
});

test('资料页：清单、文档、图片三块；视频不算资料；只给 sources/ 和 .catbox/docs/ 里的文档，项目外面的不给', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mat-')), dir = path.join(root, 'p');
  const put = async (rel, text = 'x') => { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), text); };
  await put('AGENTS.md', '## 资料\n- 汇总 — `sources/汇总.md` — 写稿时看\n- 笔记 — `docs/笔记.md` — 查规矩\n- 网页 — https://example.com/a — 核对\n- 截图 — sources/screens/a.png — 对照\n');
  await put('sources/汇总.md', '# 汇总\n正文');
  await put('sources/screens/a.png'); await put('sources/screens/b.jpg'); await put('sources/boards/c.png');
  await put('sources/原片.mov'); await put('sources/notes.txt', '纯文本');
  await put('.catbox/docs/笔记.md', '笔记');
  await put('project/剪辑.otio', '{}');
  await writeFile(path.join(root, 'outside.md'), '外面的');
  await symlink(path.join(root, 'outside.md'), path.join(dir, 'sources', '外链.md'));
  const m = createEditMaterials({ dirFor: async id => (id === 'p:p' ? { dir } : null) });
  const d = await m.data('p:p');
  assert.deepEqual(d.links.map(l => [l.name, l.url || l.path || '', l.kind || '']), [
    ['汇总', 'sources/汇总.md', 'doc'], ['笔记', '.catbox/docs/笔记.md', 'doc'], ['网页', 'https://example.com/a', ''], ['截图', 'sources/screens/a.png', 'image'],
  ]);
  assert.deepEqual(d.docs.map(f => f.path).sort(), ['.catbox/docs/笔记.md', 'sources/notes.txt', 'sources/汇总.md'].sort(), '软链不跟');
  assert.deepEqual(d.images, [{ dir: 'sources/boards', items: [{ path: 'sources/boards/c.png', name: 'c.png' }] }, { dir: 'sources/screens', items: [{ path: 'sources/screens/a.png', name: 'a.png' }, { path: 'sources/screens/b.jpg', name: 'b.jpg' }] }]);
  assert.equal(await m.doc('p:p', 'sources/汇总.md'), '# 汇总\n正文');
  assert.equal(await m.doc('p:p', '.catbox/docs/笔记.md'), '笔记');
  assert.equal(await m.doc('p:p', 'sources/外链.md'), null, '软链到项目外面的不给');
  assert.equal(await m.doc('p:p', 'AGENTS.md'), null, '只给 sources/ 和 .catbox/docs/');
  assert.equal(await m.doc('p:p', 'sources/../../outside.md'), null);
  assert.equal(await m.doc('p:p', 'project/剪辑.otio'), null);
  assert.equal(await m.data('p:没有'), null);
  // 什么都没收的视频：三块都空
  await mkdir(path.join(root, 'q'));
  const empty = await createEditMaterials({ dirFor: async () => ({ dir: path.join(root, 'q') }) }).data('p:q');
  assert.deepEqual(empty, { links: [], docs: [], images: [] });
});

test('资料页：一个目录里文件再多也最多列 2000 个', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mat-'));
  await mkdir(path.join(dir, 'sources'), { recursive: true });
  await Promise.all(Array.from({ length: 2100 }, (_, i) => writeFile(path.join(dir, 'sources', `笔记${i}.md`), 'x')));
  const d = await createEditMaterials({ dirFor: async () => ({ dir }) }).data('p:x');
  assert.equal(d.docs.length, 2000);
});
