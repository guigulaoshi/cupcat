import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAccounts } from '../manage/accounts.mjs';
import { groupRecord, ingest } from '../common/db.mjs';
import { until } from './until.mjs';

const DAY = 864e5, T0 = Date.parse('2026-12-01T00:00:00Z');
const video = (p, n, extra = {}) => ({ id: `${p}:${n}`, title: `视频${n}`, at: T0 + n * DAY, dur: 60, play: 10, like: 1, comment: 0, share: 0, collect: 0, ...extra });

// 一套临时的库、目录和假 Agent。ask 默认把每条新视频单独成组。
async function setup({ ask, ...more } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'acc-')), asked = [];
  const answer = ask || (prompt => {
    if (!prompt.includes('新视频：')) return '{}';
    const ids = prompt.split('新视频：')[1].split('\n').map(l => l.split(' | ')[0].trim()).filter(Boolean);
    return JSON.stringify({ groups: ids.map(id => [id]) });
  });
  const accounts = createAccounts({
    db: path.join(root, 'store.sqlite3'), cacheDir: path.join(root, 'cache'), account: '测试账号',
    ask: async prompt => { asked.push(prompt); return answer(prompt); },   // answer 可以是异步的
    lives: { list: async () => [{ id: 'live-1', start: T0 }] },
    // 读数日志收在这里不打到标准输出：Node 22 的测试运行器会把子进程标准输出里的中文日志误当成它的消息去解析
    log: () => {},
    ...more,
  });
  const settle = async () => { for (let i = 0; i < 750; i++) { await new Promise(r => setTimeout(r, 20)); if (!(await accounts.readStats()).match.running) return; } };
  return { root, accounts, asked, settle };
}

test('发布记录：读数存下来；这次没读到粉丝就沿用上一次的，旧数据不丢；不认识的平台不收；视频按编号更新、没读到的留着', async () => {
  const { accounts, settle } = await setup();
  await accounts.saveStats({ douyin: { fans: 1000, videos: [video('douyin', 1), video('douyin', 2)] }, weibo: { fans: 5 }, '../x': { fans: 1 } }, T0);
  await settle();
  let s = await accounts.readStats();
  assert.deepEqual(Object.keys(s.latest), ['douyin']);
  assert.deepEqual([s.latest.douyin.fans, s.latest.douyin.videos.length], [1000, 2]);

  // 第二次：跳到了登录页，没读到粉丝；只读到一条视频，播放涨了
  await accounts.saveStats({ douyin: { login: false, videos: [video('douyin', 1, { play: 99 })] } }, T0 + 3600e3);
  await settle();
  s = await accounts.readStats();
  assert.equal(s.latest.douyin.fans, 1000, '沿用上一次读到的粉丝数');
  assert.equal(s.latest.douyin.at, T0 + 3600e3);
  assert.equal(s.latest.douyin.videos.find(v => v.id === 'douyin:1').play, 99);
  assert.equal(s.latest.douyin.videos.length, 2, '这次没读到的 douyin:2 还在');
});

test('发布记录：认视频时又读到了新视频，认完接着认，不留“待认”', async () => {
  let release, calls = 0;
  const gate = new Promise(r => { release = r; });
  const { accounts } = await setup({
    ask: async prompt => {
      if (++calls === 1) await gate;   // 第一批卡着，这时又来了新视频
      if (!prompt.includes('新视频：')) return '{}';
      const ids = prompt.split('新视频：')[1].split('\n').map(l => l.split(' | ')[0].trim()).filter(Boolean);
      return JSON.stringify({ groups: ids.map(id => [id]) });
    },
  });
  await accounts.saveStats({ douyin: { fans: 1, videos: [video('douyin', 1)] } }, T0);
  await accounts.saveStats({ douyin: { fans: 1, videos: [video('douyin', 2)] } }, T0 + 1000);
  release();
  let s;
  for (let i = 0; i < 750; i++) { await new Promise(r => setTimeout(r, 20)); s = await accounts.readStats(); if (!s.match.running && s.judged.length === 2) break; }
  assert.deepEqual(s.judged.sort(), ['douyin:1', 'douyin:2'], '后来的那条也认了');
  assert.equal(s.match.running, false);
});

test('日历：同一个视频合成一条（按最早的平台算哪天，标题先用抖音、B站的，封面先用竖的）；定时的标出来，过了时间还标着定时的不显示；带上直播', async () => {
  const { root, accounts, settle } = await setup();
  const now = Date.now(), soon = now + 2 * DAY;
  await accounts.saveStats({
    weixin: { fans: 1, videos: [{ ...video('weixin', 1), title: '', cover: 'https://finder.video.qq.com/w.jpg', at: T0 }] },
    douyin: { fans: 1, videos: [{ ...video('douyin', 1), title: '抖音标题', cover: 'https://p3.douyinpic.com/d.jpg', at: T0 + 15 * 3600e3 }, { ...video('douyin', 7), title: '下周的', at: soon, scheduled: true }, { ...video('douyin', 8), title: '改期了的', at: now - DAY, scheduled: true }] },
    bilibili: { fans: 1, videos: [{ ...video('bilibili', 'BV1'), title: 'B站标题', cover: 'https://i0.hdslb.com/b.jpg', at: T0 + 15 * 3600e3 }] },
  });
  await settle();
  const wx = (await accounts.readStats()).latest.weixin.videos[0].id;   // 视频号没有编号，用的是发布时间
  await ingest([groupRecord([[wx, 'douyin:1', 'bilibili:BV1']], '测试账号')], { db: path.join(root, 'store.sqlite3') });

  const cal = await accounts.calendar(now);
  const merged = cal.videos.find(v => v.platforms.length === 3);
  assert.deepEqual([merged.at, merged.title, merged.cover, merged.scheduled], [T0, '抖音标题', 'https://p3.douyinpic.com/d.jpg', false]);
  const dy = merged.platforms.find(x => x.p === 'douyin');
  assert.deepEqual([dy.play, dy.like, dy.comment, dy.share, dy.collect], [10, 1, 0, 0, 0], '每个平台带上五项数，页面拿来算热度');
  const planned = cal.videos.find(v => v.title === '下周的');
  assert.deepEqual([planned.scheduled, planned.at], [true, soon]);
  assert.equal(cal.videos.some(v => v.title === '改期了的'), false, '过了时间还标着定时的不显示');
  assert.deepEqual(cal.lives.map(l => l.id), ['live-1']);
});

test('封面代取：只认几个平台图床的 https 地址，别的一律不取', async () => {
  const { accounts } = await setup();
  const get = async u => {
    let answer = null;
    await accounts.handle({ req: { method: 'GET' }, res: {}, url: new URL(`/api/accounts/cover?u=${encodeURIComponent(u)}`, 'http://127.0.0.1'), send: (status, value) => { answer = { status, value }; }, body: async () => ({}) });
    return answer.status;
  };
  for (const u of ['http://i1.hdslb.com/a.jpg', 'https://evil.example.com/a.jpg', 'https://i1.hdslb.com.evil.com/a.jpg', 'file:///etc/passwd', '-o/tmp/x', '']) assert.equal(await get(u), 400, u);
});

test('发布记录的接口：别的地址不管', async () => {
  const { accounts } = await setup();
  const handled = await accounts.handle({ req: { method: 'GET' }, res: {}, url: new URL('/api/feed', 'http://127.0.0.1'), send: () => {}, body: async () => ({}) });
  assert.equal(handled, false);
});

test('读数出的问题：视频号失败不报；其他平台跳登录页当场报、授权失效报重新授权、连续读不到才报；读好了就没了', async () => {
  const { accounts, settle } = await setup();
  await accounts.saveStats({ douyin: { fans: 10 }, bilibili: { fans: 5 }, tiktok: { login: false }, weixin: { login: false, error: '视频号读不到' } }, T0);
  await settle();
  assert.deepEqual((await accounts.problems()).map(x => x.id), ['tiktok:login']);

  await accounts.saveStats({ douyin: { login: false, url: 'https://creator.douyin.com/login' }, bilibili: { error: '没读到' }, youtube: { error: 'YouTube 授权失效了：invalid_grant', via: 'api' }, weixin: { error: '视频号作品读不到' } }, T0 + 1000);
  await settle();
  let list = await accounts.problems('http://127.0.0.1:4319');
  assert.deepEqual(list.map(x => x.id), ['douyin:login', 'youtube:auth'], 'B站只失败一次不报；TikTok 这一轮没读，不报');
  const [dy, yt] = list;
  assert.equal(dy.title, '抖音登录失效了'); assert.match(dy.what, /登录页/); assert.match(dy.fix, /重新登录/);
  assert.deepEqual([dy.action, dy.since, dy.at], ['open', T0, T0 + 1000]);
  assert.deepEqual([yt.action, yt.url], ['copy', 'http://127.0.0.1:4319/api/youtube/auth']);

  await accounts.saveStats({ douyin: { fans: 11 }, bilibili: { error: '页面改版了' }, youtube: { fans: 3, via: 'api' }, weixin: { error: '视频号仍读不到' } }, T0 + 2000);
  await settle();
  list = await accounts.problems();
  assert.deepEqual(list.map(x => x.id), ['bilibili:read']);
  assert.match(list[0].what, /连着 2 次没读到（页面改版了）/);
  assert.equal((await accounts.readStats()).latest.bilibili.fans, 5, '旧数据照旧');
});

test('视频号失败不出警告；其他警告点了「已解决」后消失，同一问题下一轮再出现时重新报告', async () => {
  const { accounts, settle } = await setup();
  await accounts.saveStats({ weixin: { login: false }, bilibili: { error: '读不到' } }, T0);
  await settle();
  assert.deepEqual(await accounts.problems(), [], '视频号和只失败一次的平台都不报');
  await accounts.saveStats({ weixin: { login: false }, bilibili: { error: '还是读不到' } }, T0 + 1000);
  await settle();
  const [bi] = await accounts.problems();
  assert.equal(bi.id, 'bilibili:read');
  await Promise.all([accounts.dismiss(bi.id, bi.at), accounts.dismiss('dbbackup:read', 5)]);
  assert.deepEqual(await accounts.problems(), [], '同时点两条，两条都记下');
  await accounts.saveStats({ weixin: { login: false }, bilibili: { error: '又读不到' } }, T0 + 2000);
  await settle();
  assert.deepEqual((await accounts.problems()).map(x => x.id), ['bilibili:read']);
});

test('视频对照表也存进数据库：一组是一支作品，组里的帖子挂在它下面，连得上标题', async () => {
  const { root, accounts } = await setup({ ask: async prompt => {
    if (!prompt.includes('新视频：')) return '{}';
    const ids = prompt.split('新视频：')[1].split('\n').map(l => l.split(' | ')[0].trim()).filter(Boolean);
    return JSON.stringify({ groups: [ids] });
  } });
  await accounts.saveStats({ douyin: { fans: 1, videos: [video('douyin', 1)] }, weixin: { fans: 1, videos: [video('weixin', 1796184900000, { at: T0 + DAY })] } }, T0);
  let rows = [];
  const { DatabaseSync } = await import('node:sqlite');
  await until(() => {
    const d = new DatabaseSync(path.join(root, 'store.sqlite3'), { readOnly: true });
    try { rows = d.prepare("SELECT w.group_key AS group_id, a.platform AS source, p.external_id, p.title FROM posts p JOIN works w ON w.id = p.work_id JOIN accounts a ON a.id = p.account_id ORDER BY a.platform").all(); } catch { rows = []; } finally { d.close(); }
    return rows.length >= 2;
  }, '后台把两条帖子归进同一组写进库');
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(r => r.group_id)).size, 1, '同一组');
  assert.deepEqual(rows.map(r => [r.source, r.external_id]), [['douyin', '1'], ['wechat', 't1796184900000']]);
  assert.ok(rows.every(r => r.title), '连得上帖子的标题');
});

test('读数记录在数据库里：每一次读数都进库；这次没读到粉丝数就沿用上一次的', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'acc-'));
  const accounts = createAccounts({ db: path.join(root, 'store.sqlite3'), cacheDir: path.join(root, 'cache'), account: '测试账号', ask: async () => '{}', lives: { list: async () => [] } });
  await accounts.saveStats({ douyin: { fans: 500, period: '近7天', videos: [] } }, T0);
  await accounts.saveStats({ douyin: { login: false, videos: [] } }, T0 + DAY);
  const s = await accounts.readStats();
  assert.equal(s.latest.douyin.fans, 500, '这次没读到就沿用上一次的');
  assert.equal(s.latest.douyin.at, T0 + DAY);
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(path.join(root, 'store.sqlite3'), { readOnly: true });
  try { assert.equal(d.prepare("SELECT count(*) n FROM platform_reads r JOIN accounts a ON a.id = r.account_id WHERE a.platform = 'douyin' AND a.handle = '测试账号'").get().n, 2); } finally { d.close(); }
});

test('读数一个平台一个交：同一轮记同一个时刻，问题照样按这一轮认；交齐那次才问官方接口；定时读数开着、两个间隔没读到就报好久没读到', async () => {
  let asked = 0;
  const apis = { youtube: { status: async () => ({ authorized: true }), collect: async () => { asked++; return { fans: 3, via: 'api' }; } } };
  const { accounts, settle } = await setup({ apis, collectHours: async () => 3 });
  const post = async b => { let got; await accounts.handle({ req: { method: 'POST' }, res: {}, url: new URL('/api/accounts/stats', 'http://127.0.0.1'), send: (status, value) => { got = { status, value }; }, body: async () => b }); return got; };
  const round = Date.now() - 60e3;
  assert.equal((await post({ stats: { douyin: { fans: 10 } }, at: round, partial: true })).status, 200);
  assert.equal((await post({ stats: { weixin: { error: '读了 120 秒没读完（停在 channels.weixin.qq.com/login.html）', login: false } }, at: round, partial: true })).status, 200);
  assert.equal((await post({ stats: { youtube: { fans: 999 } }, at: round, partial: true })).status, 200, '应用从网页读的 YouTube 不收，交齐时问接口');
  assert.equal(asked, 0, '一个平台一个交的时候不问官方接口');
  assert.equal((await post({ stats: {}, at: round })).status, 200);
  await settle();
  assert.equal(asked, 1);
  const s = await accounts.readStats();
  assert.deepEqual([s.latest.douyin.at, s.latest.weixin.at, s.latest.youtube.at, s.latest.youtube.fans], [round, round, round, 3]);
  assert.deepEqual((await accounts.problems()).map(x => x.id), []);
  // 下一轮刚交了抖音：视频号不报单平台抓取警告；这一轮过了一轮最长的时间还没读到它，就当这一轮没读它
  const next = round + 30e3;
  await post({ stats: { douyin: { fans: 11 } }, at: next, partial: true });
  assert.deepEqual((await accounts.problems('', next + 60e3)).map(x => x.id), []);
  assert.deepEqual((await accounts.problems('', next + 71 * 60e3)).map(x => x.id), [], '这一轮早该读完了，没读的平台不报');

  const later = next + 7 * 3600e3;
  const list = await accounts.problems('', later);
  assert.deepEqual(list.map(x => x.id), ['collect:stale']);
  assert.match(list[0].title, /7 小时没读到/);
  assert.deepEqual((await accounts.problems('', next + 5 * 3600e3)).map(x => x.id), [], '没过两个间隔不报');
  const off = (await setup({ collectHours: async () => 0 })).accounts;
  await off.saveStats({ douyin: { fans: 1 } }, round);
  assert.deepEqual((await off.problems('', later)).map(x => x.id), [], '定时读数没开不报');
});

test('认视频：库这会儿读不出来就不认、不写，认好的分组一条不少；全部重认也一样', async () => {
  const { root, accounts, settle, asked } = await setup();
  await accounts.saveStats({ douyin: { fans: 1, videos: [video('douyin', 1), video('douyin', 2)] } }, T0);
  await settle();
  const db = path.join(root, 'store.sqlite3'), count = async () => { const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(db); try { return d.prepare('SELECT count(*) n FROM works WHERE group_key IS NOT NULL').get().n; } finally { d.close(); } };
  const version = async v => { const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(db); try { const old = d.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value; d.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(v); return old; } finally { d.close(); } };
  assert.equal(await count(), 2);
  const n = asked.length, old = await version('999');
  for (const force of [false, true]) await assert.rejects(accounts.matchVideos(force), /暂时读不了/);
  assert.equal(asked.length, n, '没去问 Agent');
  await version(old);
  assert.equal(await count(), 2);
});

test('写不进数据库：只回一句，英文原因不给页面看', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'acc-')), was = console.error, logged = [];
  await writeFile(path.join(root, 'bad.sqlite3'), '不是数据库'.repeat(200));
  const { accounts } = await setup({ db: path.join(root, 'bad.sqlite3') });
  let got;
  console.error = (...a) => logged.push(a.join(' '));
  try { await accounts.handle({ req: { method: 'POST' }, res: {}, url: new URL('/api/problems/dismiss', 'http://127.0.0.1'), send: (status, value) => { got = { status, value }; }, body: async () => ({ id: 'douyin:login', at: 5 }) }); } finally { console.error = was; }
  assert.deepEqual(got, { status: 500, value: { error: '写数据库没成' } });
  assert.ok(logged.some(l => l.includes('写数据库没成')), '原因在日志里');
});
