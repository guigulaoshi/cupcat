import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSkills, TASKS } from '../manage/skills.mjs';
import { skillRoots } from '../manage/part.mjs';

test('规范页：每个技能带它的细则和脚本表（自己 scripts/、bin/ 下的，加 SKILL.md、细则里写到的别处脚本），干什么的取开头那句注释；脚本能点开看，别的文件不给', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'cupcat-skills-'));
  const put = async (rel, text) => { await mkdir(path.dirname(path.join(repo, rel)), { recursive: true }); await writeFile(path.join(repo, rel), text); };
  try {
    await put('skills/publish/scripts/a.py', '#!/usr/bin/env python3\n"""换算定时时间。第二句不要。"""\n');
    await put('skills/publish/bin/b.mjs', '#!/usr/bin/env node\n// 写发布记录：\nconsole.log(1)\n');
    await put('skills/publish/scripts/node_modules/x.js', '// 依赖');
    await put('skills/publish/test/t.mjs', '// 测试');
    await put('skills/publish/server.mjs', '// 不在 scripts/、bin/ 下');
    await put('skills/tools/scripts/when.py', '# 时区换算\n');
    await put('skills/tools/scripts/pack.py', '# 打包\n');
    await put('skills/publish/SKILL.md', `---\nname: publish\n---\n# 发布\n先跑 \`python3 skills/tools/scripts/when.py\`，再用 skills/tools/scripts/没有.py。\n| 先做的 | [乙](docs/b.md) |\n| 后做的 | [甲](docs/a.md) |\n`);
    await put('skills/publish/docs/a.md', '# 甲细则\n跑 skills/tools/scripts/pack.py\n');
    await put('skills/publish/docs/b.md', '# 乙细则\n');
    await put('skills/secret/docs/x.md', '# 没登记的技能\n');
    const s = createSkills({ repo });
    const pub = (await s.list()).skills.find(x => x.id === 'publish');
    assert.deepEqual(pub.scripts.map(x => [x.title, x.about]), [['bin/b.mjs', '写发布记录'], ['scripts/a.py', '换算定时时间。'], ['tools/scripts/pack.py', '打包'], ['tools/scripts/when.py', '时区换算']], '细则里写到的脚本也在表里');
    assert.deepEqual(pub.docs, [{ path: 'skills/publish/docs/b.md', title: '乙细则' }, { path: 'skills/publish/docs/a.md', title: '甲细则' }], '细则照 SKILL.md 点名的先后排');
    assert.match((await s.doc('skills/publish/docs/a.md')).text, /甲细则/);
    assert.match((await s.doc('skills/publish/scripts/a.py')).text, /换算/);
    assert.match((await s.doc('skills/tools/scripts/when.py')).text, /时区/);
    for (const bad of ['skills/publish/server.mjs', 'skills/publish/test/t.mjs', 'skills/publish/scripts/node_modules/x.js', 'skills/publish/scripts/../server.mjs', 'skills/publish/docs/没有.md', 'skills/publish/docs/../SKILL.md', 'skills/secret/docs/x.md']) await assert.rejects(s.doc(bad), e => e.status === 404, bad);
  } finally { await rm(repo, { recursive: true, force: true }); }
});

test('模板与项目分离：skillsDir 在模板目录、AGENTS.md 和 .catbox/docs 在项目目录时都能正常列出与读取', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cupcat-sep-'));
  const repo = path.join(root, 'project'), tpl = path.join(root, 'template'), skillsDir = path.join(tpl, 'skills');
  const put = async (base, rel, text) => { await mkdir(path.dirname(path.join(base, rel)), { recursive: true }); await writeFile(path.join(base, rel), text); };
  try {
    await put(repo, 'AGENTS.md', '# 项目总纲\n');
    await put(repo, '.catbox/docs/创作档案.md', '# 创作者档案\n');
    await put(tpl, 'skills/publish/SKILL.md', '---\nname: publish\n---\n# 发布规范\n');
    await put(tpl, 'skills/publish/bin/pub.mjs', '// 发布脚本\n');
    const s = createSkills({ repo, skillsDir });
    const res = await s.list();
    assert.ok(res.topics.some(t => t.name === '总纲'));
    assert.ok(res.topics.some(t => t.name === '资料'));
    assert.equal(res.skills[0].id, 'publish');
    assert.match((await s.doc('AGENTS.md')).text, /项目总纲/);
    assert.equal(res.norms[0].items[0].path, '.catbox/docs/创作档案.md');
    assert.match((await s.doc('.catbox/docs/创作档案.md')).text, /创作者档案/);
    await assert.rejects(s.doc('contexts/creator/profile.md'), e => e.status === 404);
    assert.match((await s.doc('skills/publish/SKILL.md')).text, /发布规范/);
    assert.match((await s.doc('skills/publish/bin/pub.mjs')).text, /发布脚本/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('规范页登记的每件事在仓库里都找得到那篇技能（技能改名、挪进模板后这里没跟着改，那一篇就悄悄不见了）', async () => {
  const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { skills, topics } = await createSkills({ repo: os.tmpdir(), ...skillRoots(skill) }).list();
  // 这些技能都在模板里或随导出清单带上，私有总仓库和导出的仓库里一篇都不能少
  const want = { 写稿: 'video-writing', 剪辑: 'vibecut', 封面和配图: 'cover', 发布: 'publish', 备份和清理: 'backup', 收摊: 'wrap-up', 抓取数据: 'crawl', 直播提取口播: 'live-clips', 自媒体开发: 'media-dev', 代码和游戏发布: 'code-publish' };
  const expect = TASKS.map(([name]) => name);
  assert.deepEqual(skills.map(x => x.group), expect);
  // 读到的是哪一篇看它开头写的 name：同名的模板也有一篇 SKILL.md（自媒体模板叫 media），不能拿错
  assert.deepEqual(Object.fromEntries(skills.map(x => [x.group, x.name])), Object.fromEntries(expect.map(n => [n, want[n]])));
  assert.ok(topics.every(t => t.skills.every(x => x.description)), '每篇都读到了说明');
});
