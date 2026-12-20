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
