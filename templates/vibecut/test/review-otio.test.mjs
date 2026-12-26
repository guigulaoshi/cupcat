import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject } from '../engine/core/model.mjs';
import { toOtio } from '../engine/core/otio.mjs';
import { duplicateReviewAudio } from '../scripts/check-review-audio.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const checkScript = path.join(here, '..', 'scripts', 'check-review-audio.mjs');
const alignScript = path.join(here, '..', 'scripts', 'align_captions.py');

test('check-review-audio：支持 OTIO 工程，检出同源重叠双声并忽略静音轨/静音片段', () => {
  const p = createProject({ name: '审片测试', fps: 30 });
  p.media.m1 = { name: 'a.mp4', url: '/tmp/a.mp4', duration: 300 };
  p.tracks = [
    { id: 'v1', type: 'video', locked: false, hidden: false, muted: false, extra: {}, items: [
      { id: 'c1', kind: 'video', media: 'm1', start: 0, duration: 150, in: 0, speed: 1, enabled: true, props: { volume: 1 }, markers: [], extra: {} },
    ] },
    { id: 'a1', type: 'audio', locked: false, hidden: false, muted: false, extra: {}, items: [
      { id: 'c2', kind: 'audio', media: 'm1', start: 30, duration: 90, in: 30, speed: 1, enabled: true, props: { volume: 1 }, markers: [], extra: {} },
    ] },
  ];
  const otio = toOtio(p);
  const issues = duplicateReviewAudio(otio);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].clips, ['c1', 'c2']);
  assert.equal(issues[0].start, 1);
  assert.equal(issues[0].end, 4);

  // 静音音轨后不再报错
  p.tracks[1].muted = true;
  assert.deepEqual(duplicateReviewAudio(toOtio(p)), []);

  // CLI 读取 .otio 文件
  const dir = mkdtempSync(path.join(tmpdir(), 'review-otio-'));
  try {
    const file = path.join(dir, '剪辑.otio');
    writeFileSync(file, JSON.stringify(otio));
    const r = spawnSync(process.execPath, [checkScript, file], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.passed, false);
    assert.equal(out.duplicates.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('align_captions.py：能从 OTIO 工程提取字幕并跳过隐藏轨与装饰文字；缺依赖退出码为 2', t => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const hasPy = spawnSync(py, ['--version']).status === 0;
  if (!hasPy) return t.skip('这台机器没有 Python');

  const p = createProject({ name: '字幕测试', fps: 30 });
  p.tracks = [
    { id: 't1', type: 'text', locked: false, hidden: false, muted: false, extra: {}, items: [
      { id: 'cap1', kind: 'text', start: 30, duration: 60, in: 0, speed: 1, enabled: true, props: { text: '第一句字幕' }, markers: [], extra: {} },
      { id: 'dec1', kind: 'text', start: 90, duration: 30, in: 0, speed: 1, enabled: true, props: { text: '装饰标题', role: 'decorative-text' }, markers: [], extra: {} },
      { id: 'cap2', kind: 'text', start: 150, duration: 60, in: 0, speed: 1, enabled: true, props: { text: '第二句字幕' }, markers: [], extra: {} },
    ] },
    { id: 't2', type: 'text', locked: false, hidden: true, muted: false, extra: {}, items: [
      { id: 'hid1', kind: 'text', start: 0, duration: 30, in: 0, speed: 1, enabled: true, props: { text: '隐藏字幕' }, markers: [], extra: {} },
    ] },
  ];
  const otio = toOtio(p);
  const code = `
import json, sys, importlib.util
spec = importlib.util.spec_from_file_location('align_captions', ${JSON.stringify(alignScript)})
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
fps, caps = mod.load_captions(json.loads(sys.stdin.buffer.read().decode('utf-8')))
sys.stdout.buffer.write(json.dumps({'fps': fps, 'caps': caps}, ensure_ascii=False).encode('utf-8'))
`;
  const got = JSON.parse(execFileSync(py, ['-c', code], { input: JSON.stringify(otio), encoding: 'utf8' }));
  assert.equal(got.fps, 30);
  assert.deepEqual(got.caps.map(c => [c.id, c.start, c.duration, c.props.text]), [
    ['cap1', 1, 2, '第一句字幕'],
    ['cap2', 5, 2, '第二句字幕'],
  ]);

  // 无字幕 OTIO 返回 0；有字幕但缺 ffmpeg 时返回退出码 2（不是崩溃 1）
  const dir = mkdtempSync(path.join(tmpdir(), 'align-otio-'));
  try {
    const emptyFile = path.join(dir, 'empty.otio');
    const pEmpty = createProject({ name: '空工程', fps: 30 });
    pEmpty.tracks = [];
    writeFileSync(emptyFile, JSON.stringify(toOtio(pEmpty)));
    const r0 = spawnSync(py, [alignScript, '--project', emptyFile, '--audio', path.join(dir, 'x.wav')], { encoding: 'utf8' });
    assert.equal(r0.status, 0);

    const pyBin = execFileSync(py, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
    const capFile = path.join(dir, 'caps.otio');
    writeFileSync(capFile, JSON.stringify(otio));
    const r2 = spawnSync(pyBin, [alignScript, '--project', capFile, '--audio', path.join(dir, 'x.wav')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: dir },
    });
    assert.equal(r2.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
