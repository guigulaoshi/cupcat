// Agent 对话页（platform/agent/chat.js）的那一小段 Markdown：什么样的回复都画得完，不卡死页面
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const src = await readFile(new URL('../platform/agent/chat.js', import.meta.url), 'utf8');
const code = src.slice(src.indexOf('const esc ='), src.indexOf("return out.join('');\n}") + "return out.join('');\n}".length);
const ctx = vm.createContext({});
vm.runInContext(`const q = '?id=x';\n${code}\nglobalThis.md = md;`, ctx);
// 每画一次最多等 1 秒：卡死的当场报出来，不把测试拖到内存耗尽
const md = text => vm.runInContext(`md(${JSON.stringify(text)})`, ctx, { timeout: 1000 });

test('对话页 Markdown：像表格一行、下面没有分隔行的，当普通段落画出来，不原地打转', () => {
  assert.equal(md('|a|b|'), '<p>|a|b|</p>');
  assert.equal(md('开头\n|a|b|\n结尾'), '<p>开头</p><p>|a|b|<br>结尾</p>');
  assert.match(md('|a|b|\n|---|---|\n|1|2|'), /^<table>/, '真表格照样画成表格');
});

test('对话页 Markdown：嵌套占位符完整展开，原始 NUL 不串位，图片 alt 不塞入 HTML 标签', () => {
  assert.equal(
    md('[`foo`](https://example.com)'),
    '<p><a href="https://example.com" target="_blank" rel="noreferrer"><code>foo</code></a></p>',
  );
  assert.equal(
    md('**[`foo`](https://example.com)**'),
    '<p><strong><a href="https://example.com" target="_blank" rel="noreferrer"><code>foo</code></a></strong></p>',
  );
  assert.equal(
    md('前\x000\x00中 `code` \x001\x00后'),
    '<p>前0中 <code>code</code> 1后</p>',
  );
  assert.equal(
    md('![`shot.png`](/tmp/shot.png)'),
    '<p><img class="pic" src="api/agent/image?id=x&path=%2Ftmp%2Fshot.png" alt="shot.png" loading="lazy"></p>',
  );
});

// 资料、画像页（web/md.js）和对话页是两份渲染，规矩一样
const win = {}; vm.runInNewContext(await readFile(new URL('../web/md.js', import.meta.url), 'utf8'), { window: win });
for (const [name, draw, b] of [['对话页', md, 'strong'], ['资料和画像页', t => win.cupcatMarkdown(t), 'b']]) test(`${name}：<br> 换行、几个不带属性的行内标签照画；代码里的原样；带属性的、没关上的、别的标签都当字`, () => {
  assert.match(draw('|a|b|\n|---|---|\n|一<br>二<br/>三<BR />四|`<br>`|'), /<td>一<br>二<br>三<br>四<\/td><td><code>&lt;br&gt;<\/code><\/td>/);
  assert.equal(draw('水 H<sub>2</sub>O，按 <kbd>K</kbd>，<mark>**重点** `<s>`</mark>'), `<p>水 H<sub>2</sub>O，按 <kbd>K</kbd>，<mark><${b}>重点</${b}> <code>&lt;s&gt;</code></mark></p>`);
  assert.equal(draw('```\n<br>\n```'), '<pre><code>&lt;br&gt;</code></pre>');
  for (const t of ['<br onclick=x()>', '<br/onclick=x()>', '<mark style=x>a</mark>', '<img src=x onerror=x()>', '<script>x()</script>', '<s>没关上', '没开</kbd>', '&lt;br&gt;']) assert.equal(draw(t), `<p>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`, t);
  assert.match(draw('看 [说明](https://example.com/a)<br>下一行'), /href="https:\/\/example\.com\/a"[^>]*>说明<\/a><br>下一行/);
});
test('资料和画像页：网址后面紧跟 <br>，不并进链接里', () => {
  assert.equal(win.cupcatMarkdown('https://example.com/a<br>下一行'), '<p><a href="https://example.com/a" target="_blank" rel="noopener">https://example.com/a</a><br>下一行</p>');
});
