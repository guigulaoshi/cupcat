// 视频被下架、没过审、有地区不能看的提醒（manage/video-watch.mjs，经 accounts.mjs 报到顶栏）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { videoProblem, watchVideos } from '../manage/video-watch.mjs';
import { createAccounts } from '../manage/accounts.mjs';

const DAY = 864e5, T = Date.parse('2026-12-20T00:00:00Z');
const v = (p, n, more = {}) => ({ id: `${p}:${n}`, title: `视频${n}`, at: T - n * DAY, ...more });
const list = (p, ...ns) => ns.map(n => v(p, n));
const kinds = s => Object.fromEntries(Object.entries(s.flags).map(([id, x]) => [id, x.kind]));

test('不见了：第一次只记底；走接口的一次就报，边滚边读的连着两次才报；又出现就撤', () => {
  const base = watchVideos('douyin', { videos: list('douyin', 1, 2, 3) }, T);
  assert.deepEqual(base.flags, {});
  const gone = watchVideos('douyin', { videos: list('douyin', 1, 3) }, T + 1, base);
  assert.deepEqual(kinds(gone), { 'douyin:2': 'gone' });
  assert.equal(gone.flags['douyin:2'].title, '视频2');
  const still = watchVideos('douyin', { videos: list('douyin', 1, 3) }, T + 2, gone);
  assert.equal(still.flags['douyin:2'].at, T + 1, '同一条问题时刻不变，点过已解决就不再报');
  assert.deepEqual(watchVideos('douyin', { videos: list('douyin', 1, 2, 3) }, T + 3, still).flags, {});

  let s = watchVideos('tiktok', { videos: list('tiktok', 1, 2) }, T);
  s = watchVideos('tiktok', { videos: list('tiktok', 1) }, T + 1, s);
  assert.deepEqual(s.flags, {}, '漏一次不报');
  assert.deepEqual(kinds(watchVideos('tiktok', { videos: list('tiktok', 1) }, T + 2, s)), { 'tiktok:2': 'gone' });
});

test('没读全的不判断：没登录、出错、空的、少了一大截；太早的、没翻到的、定时的、视频号的不报', () => {
  const ns = Array.from({ length: 20 }, (_, i) => i + 1), prev = watchVideos('douyin', { videos: list('douyin', ...ns) }, T);
  for (const snap of [null, { login: false, videos: [] }, { videos: list('douyin', 1), videosError: 'x' }, { error: 'x' }, { videos: [] }, { videos: list('douyin', 1, 2, 3) }]) assert.equal(watchVideos('douyin', snap, T + 1, prev), null);
  assert.deepEqual(watchVideos('douyin', { videos: list('douyin', ...ns.slice(0, 15)) }, T + 1, prev).flags, {}, '只翻到第 15 条，后面的说不准');
  assert.deepEqual(watchVideos('douyin', { videos: list('douyin', 1) }, T + 20 * DAY, watchVideos('douyin', { videos: list('douyin', 1, 15) }, T)).flags, {}, '过了读取范围');
  const planned = watchVideos('douyin', { videos: [v('douyin', 1), v('douyin', -1, { scheduled: true })] }, T);
  assert.deepEqual(watchVideos('douyin', { videos: list('douyin', 1) }, T + 1, planned).flags, {}, '还没发的改期或删了不算');
  assert.deepEqual(watchVideos('weixin', { videos: list('weixin', 1) }, T + 1, watchVideos('weixin', { videos: list('weixin', 1, 2) }, T)).flags, {});
});

test('官方接口读全了的：不管多早、剩几条都认；原因变了重新报；刚装上时的老问题只记不报', () => {
  const old = v('youtube', 200, { blocked: '2 个地区不能看（DE, FR）' });
  const s = watchVideos('youtube', { full: true, videos: [old, v('youtube', 100), v('youtube', 1)] }, T);
  assert.equal(s.flags['youtube:200'].quiet, true);
  const next = watchVideos('youtube', { full: true, videos: [{ ...old, blocked: '所有地区都不能看' }] }, T + 1, s);
  assert.deepEqual(kinds(next), { 'youtube:200': 'blocked', 'youtube:100': 'gone', 'youtube:1': 'gone' });
  assert.deepEqual([next.flags['youtube:200'].quiet, next.flags['youtube:200'].at], [undefined, T + 1]);
});

test('报到顶栏：写明哪条、什么原因；点「已解决」就没了；0 粉丝照存，读丢了的 0 不盖掉原来的', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'watch-'));
  const accounts = createAccounts({ db: path.join(root, 'store.sqlite3'), cacheDir: path.join(root, 'cache'), account: '测试账号', ask: async () => '{}', log: () => {} });
  const save = (stats, at) => accounts.saveStats(stats, at, { match: false });
  await save({ douyin: { fans: 0, videos: list('douyin', 1, 2) }, bilibili: { fans: 900 }, youtube: { fans: 3, via: 'api', full: true, videos: list('youtube', 1) } }, T);
  assert.deepEqual(await accounts.problems('', T), []);
  assert.equal((await accounts.readStats()).latest.douyin.fans, 0);
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(path.join(root, 'store.sqlite3'), { readOnly: true });
  try { assert.equal(d.prepare("SELECT count(*) n FROM metrics WHERE name = 'follower_count' AND value = 0").get().n, 1, '涨粉的起点存下了'); } finally { d.close(); }

  await save({ douyin: { fans: 0, videos: list('douyin', 1) }, bilibili: { fans: 0 }, youtube: { fans: 3, via: 'api', full: true, videos: [v('youtube', 1, { rejected: true, why: '侵犯版权' })] } }, T + 1000);
  assert.equal((await accounts.readStats()).latest.bilibili.fans, 900);
  const got = await accounts.problems('', T + 1000);
  assert.deepEqual(got.map(x => [x.id, x.kind, x.action]), [['douyin:video-2', 'gone', 'open'], ['youtube:video-1', 'rejected', 'copy']]);
  assert.match(got[0].what, /「视频2」上次读到还是公开的/); assert.match(got[1].what, /侵犯版权/);
  await accounts.dismiss(got[0].id, got[0].at);
  await save({ douyin: { fans: 0, videos: list('douyin', 1) } }, T + 2000);
  assert.deepEqual((await accounts.problems('', T + 2000)).filter(x => x.platform === 'douyin'), []);
});

test('提醒里的话都有英文', async () => {
  const box = { window: {}, document: { documentElement: { dataset: {} } } };
  vm.runInNewContext(await readFile(new URL('../web/lang-en.js', import.meta.url), 'utf8'), box);
  const { CUPCAT_EN: dict, CUPCAT_EN_PATTERNS: patterns } = box.window;
  for (const x of [{ kind: 'gone', why: '' }, { kind: 'rejected', why: '' }, { kind: 'rejected', why: '侵犯版权' }, ...['所有地区都不能看', '6 个地区不能看（A, B…）', '只有 2 个地区能看（A, B）'].map(why => ({ kind: 'blocked', why }))]) {
    const p = videoProblem('YouTube', { ...x, title: 'demo' });
    for (const text of [p.title, p.what, p.fix]) {
      const hit = patterns.find(([re]) => re.test(text));
      assert.ok(hit, text);
      for (const part of text.match(hit[0]).slice(1)) if (/[一-鿿]/.test(part)) assert.ok(dict[part], part);
    }
  }
});
