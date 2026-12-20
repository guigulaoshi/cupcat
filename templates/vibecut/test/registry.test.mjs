// 功能登记表里写的剪辑模板自己的文件（依赖路径、命令和检查里的脚本、说明文档）都得真有：代码搬家后登记表跟着改。
// 指向别的技能的（skills/…）是可选的，单独发布的仓库里不一定有，不查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tpl = fileURLToPath(new URL('..', import.meta.url));
const repo = join(tpl, '../..');
const reg = JSON.parse(readFileSync(join(tpl, 'features/registry.json'), 'utf8'));

test('功能登记表引用的剪辑模板文件都存在', () => {
  const missing = [];
  const need = (id, p) => { if (p.startsWith('templates/vibecut/') && !existsSync(join(repo, p))) missing.push(`${id}: ${p}`); };
  const scripts = (id, s) => { for (const m of String(s).matchAll(/templates\/vibecut\/[^\s'"`]+?\.(?:mjs|js|py)\b/g)) need(id, m[0]); };
  for (const f of reg.features) {
    for (const d of f.dependencies || []) if (d.path?.startsWith('${repo}/')) need(f.id, d.path.slice(8));
    for (const c of [f.entry?.command, ...(f.entry?.commands || []), ...(f.check?.command || []), f.setup]) if (c) scripts(f.id, c);
    for (const d of f.docs || []) need(f.id, d.split('#')[0]);
  }
  assert.deepEqual(missing, []);
});
