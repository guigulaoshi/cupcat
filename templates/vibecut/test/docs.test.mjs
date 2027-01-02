// 剪辑的规范分两层：SKILL.md 每次都读，docs/ 里的细则做到那一步才读。这里只查单独发布时也要对的：文件和章节的链接都指得到。
// 每份细则在表里有没有一行、SKILL.md 有没有超过上限，平台的 test/skill-docs.test.mjs 查全部技能
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tpl = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = f => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const docs = readdirSync(join(tpl, 'docs')).filter(f => f.endsWith('.md')).sort();

test('SKILL.md 和细则里的链接指得到文件和章节', () => {
  // 标题变成锚点：小写、去标点、空格换成减号（跟 GitHub 一样）
  const slug = h => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const bad = [];
  for (const f of ['SKILL.md', ...docs.map(d => join('docs', d))]) {
    for (const [, to] of read(join(tpl, f)).replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|\/)/.test(to)) continue;
      const [rel, hash] = to.split('#'), at = rel ? resolve(dirname(join(tpl, f)), rel) : join(tpl, f);
      if (!at.startsWith(tpl)) continue;   // 别的模板、全局技能单独发布时不一定在
      if (!existsSync(at)) { bad.push(`${f} → ${to}`); continue; }
      if (hash && ![...read(at).matchAll(/^#+ (.+)$/gm)].some(m => slug(m[1]) === decodeURIComponent(hash))) bad.push(`${f} → ${to}（没有这一节）`);
    }
  }
  assert.deepEqual(bad, []);
});
