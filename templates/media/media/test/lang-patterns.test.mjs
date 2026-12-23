// 英文对照表里拼出来的句式：设置页复制链接的提示（平台名再查一遍表）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const window = {};
new Function('window', readFileSync(new URL('../web/lang-en.js', import.meta.url), 'utf8'))(window);
// 跟 lang.js 的 tr 一样：先查表，查不到按句式换，抓到的部分再查表
function tr(text) {
  const core = text.trim();
  if (window.CUPCAT_EN[core] != null) return window.CUPCAT_EN[core];
  for (const [re, to] of window.CUPCAT_EN_PATTERNS) {
    const m = core.match(re);
    if (m) return to.replace(/\$(?:<(\w+)>|(\d{1,2})|\$)/g, (tok, name, num) => tok === '$$' ? '$' : (p => window.CUPCAT_EN[p] ?? p)(name ? m.groups?.[name] : m[+num]));
  }
  return null;
}

test('设置页复制链接的提示有英文', () => {
  assert.equal(tr('复制直播间链接'), 'Copy live room link');
  assert.equal(tr('复制抖音直播间链接'), 'Copy Douyin live room link');
  assert.equal(tr('复制B站主页链接'), 'Copy Bilibili profile link');
});

test('数据页的悬停提示有英文', () => {
  assert.equal(tr('抖音 127,947 粉丝，占全平台 45%'), 'Douyin: 127,947 followers, 45% of all platforms');
  assert.equal(tr('B站 播放 6,334，平常 41,306，是平常的 0.2 倍'), 'Bilibili Views 6,334, usually 41,306, 0.2× usual');
  assert.equal(tr('视频号 收藏 31，平常 265，是平常的 0.1 倍（视频号是“喜欢”）'), 'WeChat Channels Saves 31, usually 265, 0.1× usual (“Likes” on WeChat Channels)');
  assert.equal(tr('抖音（发了 2 次，数加在一起） 点赞 643，平常 5,301，是平常的 0.1 倍'), 'Douyin (posted 2 times, added up) Likes 643, usually 5,301, 0.1× usual');
  assert.equal(tr('所有平台加起来：播放×1 + 点赞×2 + 收藏×3 + 转发×3 + 评论×4\n= 42,878 + 1,715×2 + 343×3 + 205×3 + 155×4'), 'All platforms added up: views×1 + likes×2 + saves×3 + shares×3 + comments×4\n= 42,878 + 1,715×2 + 343×3 + 205×3 + 155×4');
});

test('英文对照表里每个中文只写一次：写两次的后一个悄悄盖掉前一个', () => {
  const text = readFileSync(new URL('../web/lang-en.js', import.meta.url), 'utf8');
  const seen = new Map(), dup = [];
  for (const [, k] of text.matchAll(/^\s*('(?:[^'\\]|\\.)+'|"[^"]+")\s*:/gm)) { if (seen.has(k)) dup.push(k); seen.set(k, true); }
  assert.deepEqual(dup, []);
  assert.equal(window.CUPCAT_EN['录像'], 'Recording');
  assert.equal(window.CUPCAT_EN['哈基杯 · 剪辑'], 'CupCat · Edit');
});

test('lang.js 换字：句式里抓到的部分带 $& $\' 这类（评论、礼物名），原样留着，不被当成替换符', async () => {
  const vm = await import('node:vm');
  const src = readFileSync(new URL('../web/lang.js', import.meta.url), 'utf8');
  const start = src.indexOf('  function tr(text, depth = 0) {');
  const code = src.slice(start, src.indexOf('\n  }\n', start) + 4);
  const tr = vm.runInNewContext(`const HAN = /[㐀-鿿]/, dict = {}, patterns = [[/^(.+) 说：(.+)$/, '$1 says: $2']];\n${code}\ntr`);
  assert.equal(tr(' 观众 说：a$&b$\'c '), ' 观众 says: a$&b$\'c ');
});
