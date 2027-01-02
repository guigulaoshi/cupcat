// 服务端拼的页（手机预览、手机录音、对话页和终端的遮罩）等数据时也是蜂蜜色转圈（common/loading.mjs 嵌 web/loading.css），不写「正在……」的字。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEditCut } from '../edit/edit-cut.mjs';

const page = async (pathname, headers = {}) => {
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir: '/v/x', records: async () => [] }), sendFile: () => {} });
  const out = {};
  const res = { writeHead(code, head) { out.code = code; out.headers = head; }, setHeader() {}, end(x) { out.html = String(x || ''); } };
  await cut.handle({ req: { method: 'GET', headers }, res, url: new URL(`http://x${pathname}`), send: () => {}, body: async () => ({}) });
  return out;
};
const phone = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' };

test('手机预览、手机录音：等电脑回话、读录音列表时转圈（样式嵌在页面里），不写「正在问电脑」「正在读取」', async () => {
  const film = await page('/edit/cut/film?id=p1');
  assert.match(film.html, /<div id="note"[^>]*><div class="cb-loading cb-page"/);
  assert.doesNotMatch(film.html, /正在问电脑/);
  assert.match(film.html, /\.cb-loading::before \{[^}]*width: 22px[^}]*animation: cb-spin/); assert.doesNotMatch(film.html, /#buf \.cb-loading::before/, '预览上的圈跟别处一样大');
  assert.match(film.headers['Content-Security-Policy'], /img-src 'self' data:/);
  for (const lang of ['zh', 'en']) {
    const rec = await page(`/edit/cut/recorder?id=p1&lang=${lang}`, phone);
    assert.match(rec.html, /<div id="script-loading"><div class="cb-loading cb-pane"/);
    assert.doesNotMatch(rec.html, /正在读取|Loading…/);
    assert.match(rec.headers['Content-Security-Policy'], /img-src 'self' data:/);
  }
  assert.doesNotMatch(await readFile(new URL('../cut/film.js', import.meta.url), 'utf8'), /正在问电脑/);
  assert.doesNotMatch(await readFile(new URL('../cut/mobile-audio.js', import.meta.url), 'utf8'), /正在读取|Loading…/, '稿子在读时只转圈，不另写字');
});

test('对话页、终端的遮罩：正在打开、正在恢复时只转圈（终端服务给 loading.svg），不再是一闪一闪的字', async () => {
  for (const f of ['../platform/agent/chat.css', '../platform/term/term.css']) {
    const css = await readFile(new URL(f, import.meta.url), 'utf8');
    assert.match(css, /\.cover\.wait \{[^}]*url\(loading\.svg\) center 30% \/ 26px no-repeat/, f);
    assert.doesNotMatch(css, /breathe/, f);
  }
  const svc = await readFile(new URL('../platform/term/service.mjs', import.meta.url), 'utf8');
  assert.match(svc, /'\/loading\.svg': \['\.\.\/\.\.\/web\/loading\.svg', 'image\/svg\+xml'\]/);
});
