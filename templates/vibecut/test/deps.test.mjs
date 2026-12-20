import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkDeps, missingHint } from '../compat/deps.mjs';

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const binDir = names => { const d = mkdtempSync(path.join(tmpdir(), 'deps-')); made.push(d); for (const n of names) { writeFileSync(path.join(d, n), '#!/bin/sh\n'); chmodSync(path.join(d, n), 0o755); } return d; };

test('ffmpeg、ffprobe 都在、Node 够新：齐了，不出提示', () => {
  const d = binDir(['ffmpeg', 'ffprobe', 'chrome']);
  const r = checkDeps({ env: { PATH: d, VIBECUT_CHROME: path.join(d, 'chrome') }, version: '22.13.0' });
  assert.equal(r.ok, true);
  assert.equal(missingHint(r), '');
});

test('缺 ffmpeg、有 Homebrew：让 Agent 直接 brew install', () => {
  const hint = missingHint({ brew: '/x/brew', items: [{ id: 'node', ok: true }, { id: 'ffmpeg', ok: false }], platform: 'darwin' });
  assert.match(hint, /brew install ffmpeg/);
  assert.doesNotMatch(hint, /别替用户输/);
});

test('缺 ffmpeg、没有 Homebrew：装 Homebrew 交给用户，Agent 不代输密码', () => {
  const hint = missingHint({ brew: '', items: [{ id: 'node', ok: true }, { id: 'ffmpeg', ok: false }], platform: 'darwin' });
  assert.match(hint, /Homebrew\/install/);
  assert.match(hint, /别替用户输/);
  assert.match(hint, /brew install ffmpeg/);
});

test('Node 太旧也报出来', () => {
  const d = binDir(['ffmpeg', 'ffprobe', 'chrome']);
  const r = checkDeps({ env: { PATH: d, VIBECUT_CHROME: path.join(d, 'chrome') }, version: '20.1.0' });
  assert.equal(r.items[0].ok, false);
  assert.match(missingHint(r), /Node\.js 22\.13\+/);
});
