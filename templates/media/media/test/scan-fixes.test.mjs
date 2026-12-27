// 几处小地方：上屏记录、数据库查询结果、Markdown 里的网址、终端命令里带空格的路径
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createStack } from '../live/stack.mjs';
import { ingest } from '../common/db.mjs';
import { query } from '../manage/db-browse.mjs';
import { shellOf } from '../platform/agent/agents.mjs';

test('屏幕写满、没放上去的，不记成上过屏', () => {
  const stack = createStack({ clean: s => String(s) }), aired = [];
  const live = { audience: [{ ref: 'a', text: '一' }, { ref: 'b', text: '二' }] };
  const add = id => stack.apply({ op: 'add', id }, { live, aired: x => aired.push(x.ref), speak() {} });
  add('a');
  stack.report({ boxes: [{ key: stack.view().stack[0].key, top: 0, bottom: 1 }], free: 0, need: 0.1 });
  assert.throws(() => add('b'), /写满/);
  assert.deepEqual(aired, ['a']);
});

test('查询结果里同名的两列各是各的值，特别大的整数不报错', async () => {
  const db = path.join(await mkdtemp(path.join(tmpdir(), 'dbb-')), 's.sqlite3');
  await ingest([{ record_type: 'interaction', source: 'douyin', account_key: 'me', kind: 'live_chat', parent_external_id: 'x', body: '你好', occurred_at: '2026-12-06T14:00:00Z' }], { db });
  const got = await query(db, 'SELECT 1 AS id, 2 AS id, 9007199254740993 AS big');
  assert.deepEqual(got.rows, [[1, 2, '9007199254740993']]);
});

test('文档里的链接网址带引号不变样', async () => {
  const window = {};
  vm.runInNewContext(await readFile(new URL('../web/md.js', import.meta.url), 'utf8'), { window });
  assert.match(window.cupcatMarkdown("[a](https://example.com/O'Brien?a=1&b=2)"), /href="https:\/\/example\.com\/O&#39;Brien\?a=1&amp;b=2"/);
  assert.equal(window.cupcatUnesc('Tom&#39;s &quot;x&quot;.png'), 'Tom\'s "x".png');
});

test('命令路径带空格：拼进终端命令时引起来', () => {
  assert.match(shellOf({ id: 'mine', command: '"/opt/my tools/agent" --x' }, {}).start, /^'\/opt\/my tools\/agent'/);
});
