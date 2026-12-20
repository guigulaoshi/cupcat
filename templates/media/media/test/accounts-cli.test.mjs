// bin/accounts.mjs：Agent 取各平台账号、主页、直播间的命令，直接读数据库（测试用临时库）
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setting } from '../common/settings.mjs';

const bin = fileURLToPath(new URL('../bin/accounts.mjs', import.meta.url));
const run = (...args) => promisify(execFile)('node', [bin, ...args], { env: process.env });

test('bin/accounts.mjs：打出各平台账号、主页、直播间；能只要几个；--json 给脚本用；不认识的平台报错', async () => {
  await setting('profile').write({ plate: '名牌', accounts: { bilibili: { name: '某人', uid: '123', home: 'https://space.bilibili.com/123' }, github: { handle: 'someone', home: 'https://github.com/someone' } }, rooms: { bilibili: 'https://live.bilibili.com/9' } });
  const all = (await run()).stdout;
  assert.match(all, /B站（bilibili）  显示名 某人  编号 123  主页 https:\/\/space\.bilibili\.com\/123  直播间 https:\/\/live\.bilibili\.com\/9/);
  assert.match(all, /GitHub（github）  账号 someone  主页 https:\/\/github\.com\/someone/);
  const json = JSON.parse((await run('--json', 'github', 'bilibili')).stdout);
  assert.deepEqual(json, { bilibili: { label: 'B站', name: '某人', uid: '123', home: 'https://space.bilibili.com/123', room: 'https://live.bilibili.com/9' }, github: { label: 'GitHub', handle: 'someone', home: 'https://github.com/someone' } });
  await assert.rejects(run('myspace'), e => e.code === 2 && /不认得这些平台：myspace/.test(e.stderr));
});
