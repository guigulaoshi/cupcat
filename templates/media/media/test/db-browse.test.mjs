import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ingest } from '../common/db.mjs';
import { tables, query } from '../manage/db-browse.mjs';

test('设置里的数据库：列表、只读查询、写不进去、慢查询会停', async () => {
  const db = path.join(await mkdtemp(path.join(tmpdir(), 'dbb-')), 's.sqlite3');
  await ingest([{ record_type: 'interaction', source: 'douyin', account_key: 'me', kind: 'live_chat', parent_external_id: 'x', body: '你好', occurred_at: '2026-12-06T14:00:00Z' }], { db });
  const t = await tables(db);
  const inter = t.tables.find(x => x.name === 'live_events');
  assert.equal(inter.rows, 1); assert.ok(inter.columns.some(c => c.name === 'body'));
  const q = await query(db, 'SELECT kind, body FROM live_events');
  assert.deepEqual(q.columns, ['kind', 'body']); assert.deepEqual(q.rows, [['chat', '你好']]);
  assert.match((await query(db, 'DELETE FROM live_events')).error, /readonly|只能查询/i);
  assert.match((await query(db, `VACUUM INTO '${path.join(tmpdir(), 'dbb-evil.sqlite')}'`)).error, /只能查询/);
  assert.match((await query(db, "ATTACH DATABASE ':memory:' AS m")).error, /只能查询/);
  assert.equal((await query(db, 'SELECT count(*) FROM live_events')).rows[0][0], 1);
  const many = await query(db, 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 5000) SELECT x FROM c');
  assert.equal(many.rows.length, 1000); assert.equal(many.truncated, true);
  assert.match((await query(db, 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c', { timeout: 400 })).error, /停止/);
  assert.match((await query(path.join(tmpdir(), 'nope.sqlite3'), 'SELECT 1')).error, /还没有/);
});

test('一大批中文内容查出来每个字都完整', async () => {
  const db = path.join(await mkdtemp(path.join(tmpdir(), 'dbb-')), 's.sqlite3'), body = '中文内容测试'.repeat(60);
  await ingest([{ record_type: 'interaction', source: 'douyin', account_key: 'me', kind: 'live_chat', parent_external_id: 'x', body: '你好', occurred_at: '2026-12-06T14:00:00Z' }], { db });
  const { rows } = await query(db, `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 900) SELECT '${body}' FROM c`);
  assert.equal(rows.length, 900);
  assert.equal(rows.filter(([v]) => v !== body).length, 0);
});
