import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startControl } from '../app/control.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pageScript = path.resolve(here, '../bin/page.mjs');

function runPage(args, env = {}) {
  return new Promise(resolve => {
    execFile(process.execPath, [pageScript, ...args], { env: { ...process.env, ...env }, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (Number(err.code) || 1) : 0, stdout, stderr });
    });
  });
}

test('control.mjs disables 5-min requestTimeout and page.mjs distinguishes timeout vs connection errors', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cupcat-ctrl-'));
  const file = path.join(dir, 'control.json');
  const prevPort = process.env.CUPCAT_CONTROL_PORT;
  const prevFile = process.env.CUPCAT_CONTROL_FILE;
  process.env.CUPCAT_CONTROL_PORT = '0';
  process.env.CUPCAT_CONTROL_FILE = file;
  let server, hold = null, release = () => {};   // hold：第二次读数据时一直不回，直到收尾
  try {
    server = startControl(async body => {
      if (body.op === 'tabs') return { tabs: [{ platform: 'douyin', name: '抖音', open: true, loading: false, shown: false, title: 'ok', url: 'https://creator.douyin.com' }] };
      if (body.op === 'collect') {
        await hold;
        return { stats: { douyin: { fans: 100, videos: [] } } };
      }
      return { ok: true };
    });
    assert.equal(server.requestTimeout, 0, 'control server must disable default 5-min requestTimeout for long collect calls');
    for (let i = 0; i < 40 && !existsSync(file); i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(existsSync(file), 'control.json written');

    const ok = await runPage(['tabs'], { CUPCAT_CONTROL_FILE: file });
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /douyin/);

    const col = await runPage(['collect'], { CUPCAT_CONTROL_FILE: file });
    assert.equal(col.code, 0, col.stderr);
    assert.match(col.stdout, /读完 1 个平台/);

    hold = new Promise(r => { release = r; });
    const timedOut = await runPage(['collect'], { CUPCAT_CONTROL_FILE: file, CUPCAT_PAGE_TIMEOUT_MS: '100' });
    assert.equal(timedOut.code, 1);
    assert.match(timedOut.stderr, /响应超时/);
    assert.doesNotMatch(timedOut.stderr, /应用没开/);
  } finally {
    release();
    if (server) await new Promise(r => server.close(r));
    if (prevPort === undefined) delete process.env.CUPCAT_CONTROL_PORT; else process.env.CUPCAT_CONTROL_PORT = prevPort;
    if (prevFile === undefined) delete process.env.CUPCAT_CONTROL_FILE; else process.env.CUPCAT_CONTROL_FILE = prevFile;
    rmSync(dir, { recursive: true, force: true });
  }
});
