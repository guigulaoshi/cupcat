// 手机上的预览页、纯录音页引的脚本都真的取得到：少一个，手机上只剩一个空的视频框
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createEditCut } from '../edit/edit-cut.mjs';

test('手机预览页、纯录音页引的脚本都取得到', async () => {
  const cut = createEditCut({ vibecutFor: async () => null, dirFor: async () => ({ dir: '/v/样片' }), sendFile: async (_req, res, file) => { res.writeHead(existsSync(file) ? 200 : 404); res.end(existsSync(file) ? readFileSync(file) : ''); } });
  const get = async u => { const out = { code: 0, body: '' }; const res = { writeHead(c) { out.code = c; }, setHeader() {}, end(x) { out.body = String(x || ''); } }; await cut.handle({ req: { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Mobile' } }, res, url: new URL(`http://x${u}`), send: c => { out.code = c; }, body: async () => ({}) }); return out; };
  for (const [page, must] of [['/edit/cut/film?id=p1', ['film.js', 'send-file.js', 'tl-zoom.js']], ['/edit/cut/recorder?id=p1', ['mobile-audio.js', 'send-file.js']]]) {
    const { body } = await get(page), refs = [...body.matchAll(/src="(\/edit\/cut\/web\/([^"?]+)[^"]*)"/g)];
    for (const name of must) assert.ok(refs.some(r => r[2] === name), `${page} 引了 ${name}`);
    for (const [, u] of refs) { const r = await get(u); assert.equal(r.code, 200, u); assert.ok(r.body.length, u); }
  }
});

test('服务启动时画乱码边缘字表的脚本还在（server.mjs 用到 mac/Glyphs.swift）', () => {
  const root = path.join(import.meta.dirname, '..');
  assert.match(readFileSync(path.join(root, 'server.mjs'), 'utf8'), /'mac', 'Glyphs\.swift'/, 'server.mjs 不再用它，这条测试和脚本一起删');
  assert.ok(existsSync(path.join(root, 'mac', 'Glyphs.swift')));
});
