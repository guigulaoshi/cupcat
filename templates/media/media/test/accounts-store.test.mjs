import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toRecords, ingest, readVideos } from '../common/db.mjs';

const at1 = Date.parse('2040-05-30T08:00:00Z'), at2 = Date.parse('2040-06-02T08:00:00Z');
const snap = (play, fans) => ({
  douyin: { fans, videos: [{ id: 'douyin:7000000000000000001', title: '晨跑日记', at: Date.parse('2025-12-23T01:33:00Z'), dur: 62, play, like: 10, comment: 2, share: 1, collect: 3, cover: 'https://p26-sign.douyinpic.com/x.jpg' }] },
  xiaohongshu: { fans: 500, videos: [{ id: 'xiaohongshu:1766453580000', title: '日记', at: 1766453580000, play: 50, rejected: true }] },
});

test('发布管理的数据：写进自媒体数据库、读回最新的数', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'acc-')), db = path.join(dir, 'a.sqlite3');
  await ingest(toRecords(snap(100, 1000), at1), { db });
  await ingest(toRecords(snap(180, 1010), at2), { db });
  const v = readVideos({ db });
  assert.equal(v.douyin['douyin:7000000000000000001'].play, 180);   // 最新的数
  assert.equal(v.douyin['douyin:7000000000000000001'].dur, 62);
  assert.equal(v.xiaohongshu['xiaohongshu:1766453580000'].play, 50);
  assert.equal(v.xiaohongshu['xiaohongshu:1766453580000'].rejected, true);   // 审核没通过的标记存得住
  assert.equal(v.douyin['douyin:7000000000000000001'].rejected, false);   // 小红书没号，用发布时间当编号，读回来还是原来的编号
});

test('截断把 emoji 切成两半的字也写得进，不连累同一批', async () => {
  const db = path.join(await mkdtemp(path.join(tmpdir(), 'acc-half-')), 'a.sqlite3');
  const s = snap(100, 1000); s.douyin.videos[0].title = '晨跑\ud83d';
  await ingest(toRecords(s, at1), { db });
  const v = readVideos({ db });
  assert.equal(v.douyin['douyin:7000000000000000001'].play, 100);
  assert.equal(v.xiaohongshu['xiaohongshu:1766453580000'].play, 50);
});
