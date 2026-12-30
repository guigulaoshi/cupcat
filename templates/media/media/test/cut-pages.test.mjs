// 手机端「剪辑」预览页和纯录音页的脚本（cut/film.js、cut/mobile-audio.js）还在：页面 HTML 在 edit/edit-cut.mjs 里，脚本少了手机上只剩一个空的视频框。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('手机预览页、纯录音页引的脚本都在 cut/ 里，预览页没视频时只显示一行字', () => {
  const html = readFileSync(path.join(root, 'edit', 'edit-cut.mjs'), 'utf8');
  for (const name of ['film.js', 'mobile-audio.js', 'send-file.js', 'tl-zoom.js']) {
    assert.ok(html.includes(`/edit/cut/web/${name}`), `edit-cut.mjs 不再引 ${name}，这条测试要跟着改`);
    assert.ok(existsSync(path.join(root, 'cut', name)), `cut/${name} 不见了`);
  }
  assert.match(readFileSync(path.join(root, 'cut', 'film.js'), 'utf8'), /还没有视频，视频还没有生成/);
  assert.match(html, /<body class="empty">/);
});

test('服务启动时画乱码边缘字表的脚本还在（server.mjs 用到 mac/Glyphs.swift）', () => {
  assert.match(readFileSync(path.join(root, 'server.mjs'), 'utf8'), /'mac', 'Glyphs\.swift'/, 'server.mjs 不再用它，这条测试和脚本一起删');
  assert.ok(existsSync(path.join(root, 'mac', 'Glyphs.swift')));
});
