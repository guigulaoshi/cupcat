// 手机纯录音页的上传：卡住时能取消，取消后录好的这一段还在、点「重新上传」能传上；英文界面不漏中文。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditCut } from '../edit/edit-cut.mjs';
import { CHROME, browser } from './browser.mjs';

const cutDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cut');

test('录音页：上传卡住能取消，留着的这一段能重新上传', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-up-'));
  let hang = true, drops = 0, saved = 0;
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') { req.headers['user-agent'] = 'Android Mobile'; return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => ({}) }); }
    if (url.pathname === '/api/edit/upload') {
      if (url.searchParams.has('drop')) { drops++; return json({ dropped: true }); }
      if (req.headers['x-cupcat'] !== '1') return json({}, 403);
      if (hang) return;
      for await (const d of req) void d;
      saved++; return json({ name: 'take.m4a' });
    }
    req.resume(); json({ files: [], text: '', from: '', rev: '' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
  const shown = i => `(e => !e.hidden && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right <= innerWidth)(document.getElementById('${i}'))`;
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=${encodeURIComponent('p:x')}&lang=en`, 390, 700, `typeof window.sendFile === 'function' && document.readyState === 'complete'`);
    await ed.run(`(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext();
        return ctx.createMediaStreamDestination().stream;
      };
      window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable({ data: new Blob(['audio'], { type: 'audio/webm' }) });
          this.onstop();
        }
      };
      document.getElementById('toggle').click();
    })()`);
    await until(`document.getElementById('status').textContent === 'Recording'`, '开始录音');
    await ed.run(`document.getElementById('toggle').click()`);
    await until(shown('up-cancel'), '取消按钮');
    await ed.run(`document.getElementById('up-cancel').click()`);
    await until(shown('up-retry'), '重新上传按钮');
    assert.equal(await ed.run(`document.getElementById('toggle').disabled`), false);
    assert.doesNotMatch(await ed.run(`document.getElementById('deck').innerText + document.getElementById('status').innerText`), /[\u4e00-\u9fff]/);
    assert.equal(drops, 1);
    hang = false;
    await ed.run(`document.getElementById('up-retry').click()`);
    await until(`document.getElementById('status').textContent === 'Saved'`, '重新上传存好了');
    assert.equal(saved, 1);
    assert.equal(await ed.run(`document.getElementById('up-retry').hidden`), true);
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('录音页的稿子：没读到不能写、能重试；在别处改过不盖、让人选；录音键连点只开一路麦', { skip: !CHROME && '这台机器上没有 chrome-headless-shell' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'audio-script-')), file = path.join(dir, 'project', '文案.txt');
  await mkdir(path.dirname(file)); await writeFile(file, '原稿');
  let down = true, rejectEnglishSave = false;
  const cut = createEditCut({ dirFor: async () => ({ dir }), vibecutFor: async () => null, sendFile: () => {} });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (b, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (/^\/edit\/cut\/web\/[\w-]+\.js$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(cutDir, path.basename(url.pathname)))); }
    if (url.pathname === '/edit/cut/recorder') req.headers['user-agent'] = 'Android Mobile';
    const body = async () => { let t = ''; for await (const d of req) t += d; return JSON.parse(t); };
    if (url.pathname === '/edit/cut/script' && down) return json({}, 502);
    if (url.pathname === '/edit/cut/script' && req.method === 'POST') {
      const data = await body();
      if (rejectEnglishSave && data.scriptLang === 'en') return json({});
      return cut.handle({ req, res, url, send: (c, b) => json(b, c), body: async () => data });
    }
    if (url.pathname.startsWith('/edit/cut/')) return cut.handle({ req, res, url, send: (c, b) => json(b, c), body });
    req.resume(); json({ files: [] });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const ed = await browser();
  const until = async (cond, what) => { for (let i = 0; i < 100; i++) { if (await ed.run(cond).catch(() => false)) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}；页面上是 ${await ed.run('document.body.innerText')}`); };
  const write = text => ed.run(`(() => { const b = document.getElementById('script-body'); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input')); })()`);
  try {
    await ed.open(`http://127.0.0.1:${server.address().port}/edit/cut/recorder?id=p%3Ax&lang=zh`, 390, 700, `document.readyState === 'complete'`);
    await until(`/没连上/.test(document.getElementById('script-note').textContent) && !document.getElementById('script-a').hidden`, '没读到说一声');
    assert.equal(await ed.run(`document.getElementById('script-body').readOnly`), true);
    down = false;
    await ed.run(`document.getElementById('script-a').click()`);
    await until(`document.getElementById('script-body').value === '原稿' && !document.getElementById('script-body').readOnly`, '重试读到');
    await writeFile(file, 'Agent 的新稿');
    await write('原稿加字');
    await until(`!document.getElementById('script-b').hidden`, '问用哪份');
    assert.equal(await readFile(file, 'utf8'), 'Agent 的新稿');
    await ed.run(`document.getElementById('script-b').click()`);
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '留自己写的');
    assert.equal(await readFile(file, 'utf8'), '原稿加字');
    // 自己接连存几次不算撞上
    await write('再改一次');
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '接着存');
    assert.equal(await readFile(file, 'utf8'), '再改一次');
    await ed.run(`document.getElementById('tab-en').click()`);
    await until(`document.getElementById('script-body').value === '' && document.getElementById('script-note').textContent === '还没有文案'`, '打开独立英文稿');
    rejectEnglishSave = true;
    await write('English draft');
    await ed.run(`document.getElementById('script-save').click()`);
    await until(`document.getElementById('script-note').textContent.includes('保存失败') && !document.getElementById('script-save').disabled`, '没有保存确认时提示重试');
    assert.equal(await ed.run(`document.getElementById('script-body').value`), 'English draft');
    rejectEnglishSave = false;
    await ed.run(`document.getElementById('script-save').click()`);
    await until(`document.getElementById('script-note').textContent === '已保存到电脑'`, '手动保存英文稿');
    assert.equal(await readFile(path.join(dir, 'project', '英文文案.txt'), 'utf8'), 'English draft');
    assert.equal(await readFile(file, 'utf8'), '再改一次');
    await ed.run(`document.getElementById('tab-script').click()`);
    await until(`document.getElementById('script-body').value === '再改一次'`, '切回中文稿');
    // 问麦克风的工夫连点两下
    await ed.run(`(() => { window.opens = 0; navigator.mediaDevices.getUserMedia = () => { opens++; return new Promise(() => {}); }; const b = document.getElementById('toggle'); b.click(); b.click(); })()`);
    assert.equal(await ed.run('opens'), 1);
  } finally { await ed.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});
