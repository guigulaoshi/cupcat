// 「人设画像」页：服务读这段对话的 .catbox/docs/人设与语气画像.md（没有回空）；页面排好版只读展示，没有显示空白默认态；英文界面除文档正文外不剩中文、不横向溢出
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPersona, PERSONA_DOC } from '../manage/part.mjs';
import { CHROME, browser } from './browser.mjs';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const skip = !CHROME && '这台机器上没有 chrome-headless-shell';

test('人设画像接口：有文件回正文和修改时间，没有回空文本', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'persona-'));
  try {
    assert.deepEqual(await readPersona(dir), { text: '', at: 0 });
    await mkdir(path.dirname(path.join(dir, PERSONA_DOC)), { recursive: true });
    await writeFile(path.join(dir, PERSONA_DOC), '# 画像\n\n- 短句');
    const got = await readPersona(dir);
    assert.equal(got.text, '# 画像\n\n- 短句');
    assert.ok(got.at > 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('人设画像页：有画像排好版显示（表格、列表），没有显示空白默认态；英文界面不剩中文、不横向溢出', { skip }, async t => {
  let persona = { text: '# 示例画像\n\n| 主题 | 立场 |\n|---|---|\n| 甲 | 乙 |\n\n- 短句为主', at: Date.UTC(2026, 0, 2) };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/persona') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(persona)); }
    const map = { '/persona': 'persona.html', '/persona.js': 'persona.js', '/md.js': 'md.js', '/pane.css': 'pane.css', '/loading.css': 'loading.css', '/lang.js': 'lang.js', '/lang-en.js': 'lang-en.js' };
    const f = map[url.pathname];
    if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.css') ? 'text/css' : 'text/javascript' });
    res.end(await readFile(path.join(web, f)));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  t.after(async () => { await ed.close(); server.closeAllConnections(); server.close(); });
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}`); };
  const base = `http://127.0.0.1:${server.address().port}/persona`;
  await ed.open(`${base}?lang=zh`, 390, 700, `document.readyState === 'complete'`);
  await until(`!!document.querySelector('#doc table')`, '排好版的表格');
  assert.equal(await ed.run(`document.querySelectorAll('#doc li').length`), 1);
  assert.equal(await ed.run(`document.getElementById('doc').getAttribute('translate')`), 'no');
  assert.match(await ed.run(`document.getElementById('at').textContent`), /更新于 2026-01-0[12]/);
  // 猫窝右栏切回这一页（外壳发 shown，页面拿不到 focus）：Agent 刚改过的要读出来
  persona = { text: '# 改过的画像\n\n- 一\n- 二', at: Date.UTC(2026, 0, 3) };
  await ed.run(`postMessage({ catbox: 'shown', on: true }, '*')`);
  await until(`document.querySelectorAll('#doc li').length === 2`, '切回来就是新画像');
  persona = { text: '', at: 0 };
  await ed.open(`${base}?lang=en`, 390, 700, `document.readyState === 'complete'`);
  await until(`/No persona yet/.test(document.body.innerText)`, '英文空白默认态');
  const left = await ed.run(`(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (/[\\u4e00-\\u9fff]/.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); return out; })()`);
  assert.deepEqual(left, []);
  assert.equal(await ed.run(`document.documentElement.scrollWidth <= innerWidth`), true);
});
