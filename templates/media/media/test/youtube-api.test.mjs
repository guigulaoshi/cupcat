// YouTube 官方接口读数（youtube-api.mjs）：时长换算、哪些作品算、授权跳转、换钥匙、读一遍的结果和网页读的一样
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createYoutubeApi, seconds, toVideo } from '../common/youtube-api.mjs';

test('YouTube 接口：ISO 时长换成秒', () => {
  assert.equal(seconds('PT49S'), 49);
  assert.equal(seconds('PT1M2S'), 62);
  assert.equal(seconds('PT1H0M5S'), 3605);
  assert.equal(seconds(''), 0);
});

test('YouTube 接口：公开的、定时发布的算，私享、不公开的不算', () => {
  const now = Date.parse('2026-12-05T00:00:00Z');
  const base = { id: 'abc', snippet: { title: ' 标题 ', description: '简介', publishedAt: '2026-12-01T10:00:00Z' }, contentDetails: { duration: 'PT1M' }, statistics: { viewCount: '12', likeCount: '3', commentCount: '1' } };
  assert.deepEqual(toVideo({ ...base, status: { privacyStatus: 'public' } }, now), { id: 'youtube:abc', dur: 60, title: '标题', alt: '简介', cover: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', at: Date.parse('2026-12-01T10:00:00Z'), scheduled: false, play: 12, like: 3, comment: 1 });
  const planned = toVideo({ ...base, status: { privacyStatus: 'private', publishAt: '2026-12-08T01:00:00Z' } }, now);
  assert.equal(planned.scheduled, true);
  assert.equal(planned.at, Date.parse('2026-12-08T01:00:00Z'));
  assert.equal(toVideo({ ...base, status: { privacyStatus: 'private' } }, now), null);
  assert.equal(toVideo({ ...base, status: { privacyStatus: 'unlisted' } }, now), null);
});

test('YouTube 接口：授权地址、换钥匙、读一遍', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'yt-'));
  const calls = [];
  const reply = (body, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body });
  const fake = async (url, opts = {}) => {
    calls.push(String(url));
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const b = new URLSearchParams(opts.body);
      if (b.get('grant_type') === 'authorization_code') { assert.ok(b.get('code_verifier')); return reply({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }); }
      return reply({ access_token: 'a2', expires_in: 3600 });
    }
    assert.match(opts.headers?.Authorization || '', /^Bearer a/);
    if (url.includes('/channels?')) return reply({ items: [{ statistics: { subscriberCount: '48' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] });
    if (url.includes('/reports?')) return reply({ rows: [[4400, 1230, 5, 1]] });
    if (url.includes('/playlistItems?')) return reply({ items: [{ contentDetails: { videoId: 'v1' } }, { contentDetails: { videoId: 'v2' } }] });
    if (url.includes('/videos?')) return reply({ items: [
      { id: 'v1', status: { privacyStatus: 'public' }, snippet: { title: 'a', publishedAt: '2026-12-01T00:00:00Z' }, contentDetails: { duration: 'PT10S' }, statistics: { viewCount: '7' } },
      { id: 'v2', status: { privacyStatus: 'unlisted' }, snippet: { title: 'b', publishedAt: '2026-12-02T00:00:00Z' }, contentDetails: { duration: 'PT10S' }, statistics: {} },
    ] });
    throw new Error(`没想到的请求 ${url}`);
  };
  const yt = createYoutubeApi({ dir, fetch: fake });
  assert.deepEqual(await yt.status(), { client: false, authorized: false, at: 0, error: '' });
  assert.equal(await yt.authUrl(), null);
  await writeFile(path.join(dir, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 'sec' } }));
  const to = new URL(await yt.authUrl());
  assert.equal(to.searchParams.get('client_id'), 'cid');
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  assert.match(to.searchParams.get('scope'), /youtube\.readonly/);
  // 谷歌跳回来：state 不对不收
  const sent = [];
  const res = { writeHead: (s) => sent.push(s), end: () => {} };
  await yt.handle({ req: { method: 'GET' }, res, url: new URL('http://127.0.0.1/api/youtube/callback?code=x&state=wrong'), send: () => {} });
  assert.equal(sent.pop(), 400);
  await yt.handle({ req: { method: 'GET' }, res, url: new URL(`http://127.0.0.1/api/youtube/callback?code=x&state=${to.searchParams.get('state')}`), send: () => {} });
  assert.equal(sent.pop(), 200);
  assert.equal((await yt.status()).authorized, true);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'youtube-token.json'), 'utf8')).refresh_token, 'r1');
  const got = await yt.collect();
  assert.equal(got.fans, 48);
  assert.deepEqual(got.top, [{ label: '近28天订阅', value: '+4', note: '' }]);
  assert.deepEqual(got.stats.map(s => s.value), ['4400', '20.5']);
  assert.deepEqual(got.videos.map(v => v.id), ['youtube:v1']);
});

test('YouTube：CatBox 里读取平台连接并引导到平台设置', async t => {
  const before = process.env.CATBOX_CONNECTIONS;
  process.env.CATBOX_CONNECTIONS = '1';
  // 默认平台地址要看没设 CATBOX_API 时的；请求走下面的假 fetch，不会碰到真的平台
  const api = process.env.CATBOX_API, port = process.env.CATBOX_PORT;
  delete process.env.CATBOX_API; delete process.env.CATBOX_PORT;
  t.after(() => { if (before == null) delete process.env.CATBOX_CONNECTIONS; else process.env.CATBOX_CONNECTIONS = before; if (api != null) process.env.CATBOX_API = api; if (port != null) process.env.CATBOX_PORT = port; });
  const yt = createYoutubeApi({ dir: '/missing/local/google-keys', fetch: async (url, init = {}) => {
    assert.equal(init.headers?.['X-Catbox'], '1');
    return new Response(JSON.stringify({ list: [{ id: 'google', connected: true, client: true, scopes: ['youtube'] }] }));
  } });
  assert.deepEqual(await yt.status(), { client: true, authorized: true, at: 0, error: '' });
  assert.equal(await yt.authUrl(), 'http://127.0.0.1:4500/settings#conn');
});

test('YouTube 接口：没过审的带原因，有地区不能看的写明哪些', () => {
  const make = (status, regionRestriction) => toVideo({ id: 'abc', snippet: { title: 'a', publishedAt: '2026-12-01T10:00:00Z' }, contentDetails: { duration: 'PT1M', ...(regionRestriction ? { regionRestriction } : {}) }, statistics: {}, status: { privacyStatus: 'public', ...status } });
  const { rejected, why } = make({ uploadStatus: 'rejected', rejectionReason: 'copyright' });
  assert.deepEqual([rejected, why], [true, '侵犯版权']);
  assert.equal(make({}, { blocked: ['DE', 'FR'] }).blocked, '2 个地区不能看（DE, FR）');
  assert.equal(make({}, { allowed: ['US'] }).blocked, '只有 1 个地区能看（US）');
  assert.equal(make({}, { allowed: [] }).blocked, '所有地区都不能看');
  assert.equal('blocked' in make({}, { blocked: [] }), false);
});
