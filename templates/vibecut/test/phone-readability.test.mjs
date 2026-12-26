import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'audit_phone_readability.py');
const python = process.platform === 'win32' ? 'python' : 'python3';

function audit(text) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vc-phone-'));
  try {
    const ass = ['[Script Info]', 'PlayResX: 1080', '', '[V4+ Styles]', 'Format: Name, Fontsize',
      'Style: Speech, 72', 'Style: Small, 30', '', '[Events]', 'Format: Layer, Start, End, Style, Text',
      `Dialogue: 0,0:00:00.00,0:00:01.00,Speech,${text}`].join('\n');
    const doc = { OTIO_SCHEMA: 'Timeline.1', tracks: { children: [] },
      metadata: { vibecut: { canvas: { width: 1080, height: 1920, fps: 30 }, subtitles: { format: 'ass', content: ass } } } };
    const file = path.join(dir, 'p.otio');
    writeFileSync(file, JSON.stringify(doc));
    const r = spawnSync(python, [script, file], { encoding: 'utf8' });
    assert.notEqual(r.status, 2, r.stderr);
    return JSON.parse(r.stdout);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

test('手机可读性：行内 \\r样式名 换成那个样式的字号再查（小字样式被拦下）', () => {
  const small = audit('{\\rSmall}小字');
  assert.ok(small.violations.some(e => e.code === 'small_text' && e.label.startsWith('ASS inline')), JSON.stringify(small.violations));
  const back = audit('{\\rSpeech}正常');
  assert.ok(!back.violations.some(e => e.label?.startsWith('ASS inline')), JSON.stringify(back.violations));
});
