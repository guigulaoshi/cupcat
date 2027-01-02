// 剪辑页切英文：engine/web 里写给人看的中文字（字符串、页面上的字和提示）都要在自媒体的英文对照表（templates/media/media/web/lang-en.js）里查得到，
// 查不到的切了英文还是中文。注释不算；带 ${…} 的拼接句把空填成 1 再对句式。对照表不在旁边（单独拷走剪辑）时跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, '..', 'engine', 'web'), langEn = path.join(here, '..', '..', 'media', 'media', 'web', 'lang-en.js');
const HAN = /[㐀-鿿]/;
// 不是整句的：拼句子用的半截
// 「定在 …」那句的年份、时刻填成 1 对不上句式，整句的句式另外对过（见对照表「剪辑器「发布」的排期那一行」）
// 最后一句旁边就写着英文，按页面语言挑着发
const SKIP = new Set(['日一二三四五六', '1 年', '定在 11 月 1 日 周1 1 · 1', '用 sources/ 里的素材剪一条视频：']);

test('剪辑页的中文界面字都有英文', { skip: !existsSync(langEn) && '旁边没有自媒体的对照表' }, () => {
  const ctx = { window: {} }; vm.runInNewContext(readFileSync(langEn, 'utf8'), ctx);
  const dict = ctx.window.CUPCAT_EN, pats = ctx.window.CUPCAT_EN_PATTERNS;
  const tr = (s, d = 0) => {
    if (!HAN.test(s)) return true;
    if (dict[s] != null) return true;
    if (d > 3) return false;
    for (const [re] of pats) { const m = s.match(re); if (m) return m.slice(1).every(p => p == null || tr(p.trim(), d + 1)); }
    return false;
  };
  const miss = [];
  // tone.js 是同步过来的共用件，英文自己带着（对照表没载上时也要说得出）
  for (const f of readdirSync(web).filter(f => /\.(js|html)$/.test(f) && f !== 'tone.js')) {
    let src = readFileSync(path.join(web, f), 'utf8');
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');
    const lits = [];
    if (f.endsWith('.html')) {
      for (const m of src.matchAll(/>([^<>]*[㐀-鿿][^<>]*)</g)) lits.push(m[1]);
      for (const m of src.matchAll(/(?:title|aria-label|placeholder|alt)="([^"]*[㐀-鿿][^"]*)"/g)) lits.push(m[1]);
    } else for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
      if (m[3] != null) { if (HAN.test(m[3])) lits.push(m[3].replace(/\$\{[^}]*\}/g, '1')); }
      else lits.push(m[1] ?? m[2]);
    }
    for (const raw of lits) { const s = raw.trim(); if (HAN.test(s) && !SKIP.has(s) && !tr(s)) miss.push(`${f}: ${s}`); }
  }
  assert.deepEqual(miss, []);
});
