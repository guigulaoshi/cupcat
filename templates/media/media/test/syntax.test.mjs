// 只能查文件的几条：每个文件都要能编译（注释插在一行代码中间，后半行被注释掉，页面或服务整个起不来）；
// 直播台脚本里找的元素页面上都有；外壳里新开的网页都关掉「跳转时拿焦点」。功能对不对由别的测试真跑着测，这里只管这几样跑起来测不到的
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile), here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
test('语法：web/*.js、*.mjs、bin/*.mjs、app/*.mjs、app/*.cjs 都能编译', async () => {
  const files = [...(await readdir(path.join(root, 'web'))).filter(n => n.endsWith('.js')).map(n => path.join('web', n)), ...(await readdir(root)).filter(n => n.endsWith('.mjs')), ...(await readdir(path.join(root, 'bin'))).filter(n => n.endsWith('.mjs')).map(n => path.join('bin', n)), ...(await readdir(path.join(root, 'app'))).filter(n => /\.[cm]js$/.test(n)).map(n => path.join('app', n))];
  const bad = [];
  const left = [...files];
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism() - 2) }, async () => { for (let f; (f = left.shift());) await run(process.execPath, ['--check', path.join(root, f)]).catch(e => bad.push(`${f}: ${String(e.stderr).split('\n').find(l => /Error/.test(l)) || e.message}`)); }));
  assert.deepEqual(bad, []);
});

// 改名只改了一边（页面上的 id 或脚本里的 $('…')），脚本拿到 null，整段功能不响应；页面打开时不一定走到那一段，所以对着两份文件查
test('直播台脚本里用到的每个元素页面上都有', async () => {
  const [html, js] = await Promise.all(['studio.html', 'studio.js'].map(f => readFile(path.join(root, 'web', f), 'utf8')));
  const used = [...new Set([...js.matchAll(/\$\('([\w-]+)'\)/g)].map(m => m[1]))];
  assert.ok(used.length > 15);
  assert.deepEqual(used.filter(id => !html.includes(`id="${id}"`)), [], '脚本里用到、页面上却没有的元素');
});

// Electron 默认跳转时把焦点给网页：后台的直播间、平台后台一加载、一刷新就把用户正在打字的那页的焦点抢走。
// 这个选项 Electron 不交出来（getLastWebPreferences 里没有），测试开的窗口又不能真拿焦点（会把窗口叫到用户面前），所以只能查源码：外壳里每处 webPreferences 都写它
test('外壳里新开的每一个网页都关掉「跳转时拿焦点」', async () => {
  const bad = [];
  for (const f of (await readdir(path.join(root, 'app'))).filter(n => n.endsWith('.mjs'))) {
    const src = await readFile(path.join(root, 'app', f), 'utf8');
    const made = (src.match(/webPreferences: \{/g) || []).length, off = (src.match(/webPreferences: \{ focusOnNavigation: false,/g) || []).length;
    if (made !== off) bad.push(`${f}：${made - off} 处`);
  }
  assert.deepEqual(bad, [], '这些地方开的网页没写 focusOnNavigation: false');
});
