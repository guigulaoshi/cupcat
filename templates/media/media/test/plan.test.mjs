// 排好的发布：剪辑页「发布」写进交付清单的 plan（时刻、平台），剪辑部分列出还没去平台定时的，管理的日历上看得到
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleDeliver, planTimes } from '../../../vibecut/engine/serve.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';
import { createAccounts } from '../manage/accounts.mjs';
import { ingest } from '../common/db.mjs';

const HOUR = 3600e3, NOW = Date.parse('2040-06-07T08:00:00Z');
// 项目带一个素材文件才进剪辑清单（media: false 就是只有清单、没素材）
const pub = (db, project, target, status) => ingest([{ record_type: 'video_record', project, kind: 'publish', target, status, scheduled_at: '2040-06-08T04:00:00Z' }], { db });

async function repo() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'plan-')));
  const repo = path.join(root, 'repo'), db = path.join(root, 'store.sqlite3');
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(repo, 'AGENTS.md'), 'x');
  const project = async (name, list, { media = true } = {}) => {
    await mkdir(path.join(repo, 'videos', name, 'project'), { recursive: true });
    if (media) { await mkdir(path.join(repo, 'videos', name, 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', name, 'sources', 'a.mp4'), 'x'); }
    if (list) await writeFile(path.join(repo, 'videos', name, 'project', 'deliverables.json'), JSON.stringify(list));
    return path.join(repo, 'videos', name, 'project', '剪辑.otio');
  };
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), db, desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), now: () => NOW });
  return { root, repo, db, project, edit };
}

test('交付清单接口：带了哪样改哪样（只改排期时标题、标签照留）；排期的时刻存成 UTC，平台只认发布记录那几个，没写过就是除 X 以外的全部；英文标题排在标题后面；同时来的改动排队不丢；清单坏了不改', async t => {
  const { project } = await repo();
  const doc = await project('某支视频', { copy: [{ name: '标题', text: '原来的标题' }], tags: ['甲'], revision: 2 });
  const server = http.createServer((req, res) => handleDeliver(req, res, new URL(req.url, 'http://127.0.0.1'), async () => true));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/vibecut/deliver?path=${encodeURIComponent(doc)}`;
  const list = () => readFile(path.join(path.dirname(doc), 'deliverables.json'), 'utf8').then(JSON.parse);

  assert.deepEqual((await (await fetch(url)).json()).plan, { at: '', platforms: ['douyin', 'wechat', 'xiaohongshu', 'bilibili', 'youtube', 'tiktok'] }, '没写过平台：除 X 都发');
  const put = body => fetch(url, { method: 'PUT', body: JSON.stringify(body) });
  assert.equal((await put({ plan: { at: '2040-06-08T12:00:00+08:00', platforms: ['tiktok', 'douyin', '微博', 'wechat'] } })).status, 200);
  let now = await list();
  assert.deepEqual(now.plan, { at: '2040-06-08T04:00:00.000Z', platforms: ['douyin', 'wechat', 'tiktok'] });
  assert.deepEqual([now.copy, now.tags, now.revision], [[{ name: '标题', text: '原来的标题' }], ['甲'], 2], '只改排期，别的照留');
  assert.deepEqual((await (await fetch(url)).json()).plan, now.plan);

  await put({ title: '新标题', tags: ['乙'] });
  now = await list();
  assert.deepEqual([now.copy[0].text, now.tags, now.plan.at], ['新标题', ['乙'], '2040-06-08T04:00:00.000Z'], '只改标题标签，排期照留');
  // 英文标题排在标题后面，改标题、清空英文标题都不动别的文案
  await writeFile(path.join(path.dirname(doc), 'deliverables.json'), JSON.stringify({ ...(await list()), copy: [{ name: '标题', text: '新标题' }, { name: '口播稿', text: '一段' }] }));
  await put({ titleEn: '  An English  title ' });
  assert.deepEqual((await list()).copy, [{ name: '标题', text: '新标题' }, { name: '英文标题', text: 'An English title' }, { name: '口播稿', text: '一段' }]);
  assert.equal((await (await put({ title: '又一个标题' })).json()).titleEn, 'An English title');
  assert.deepEqual((await list()).copy.map(c => c.name), ['标题', '英文标题', '口播稿']);
  await put({ titleEn: '' });
  assert.deepEqual((await list()).copy, [{ name: '标题', text: '又一个标题' }, { name: '口播稿', text: '一段' }]);
  await put({ plan: { at: '', platforms: ['douyin'] } });
  assert.deepEqual((await list()).plan, { at: '', platforms: ['douyin'] }, '清空时刻就是还没定');
  // 页面只带动过的：排期只写时刻或平台，标签写加了哪个、去了哪个，别处刚改的不盖掉
  await put({ plan: { at: '2040-06-10T00:00:00Z' } }); await put({ plan: { platforms: ['bilibili'] } });
  assert.deepEqual((await list()).plan, { at: '2040-06-10T00:00:00.000Z', platforms: ['bilibili'] });
  await put({ tags: ['甲', '乙'] }); await put({ tags: { add: [' 丙 ', '甲'], drop: ['乙', '没有的'] } });
  assert.deepEqual((await list()).tags, ['甲', '丙']);
  assert.equal((await put('不是对象')).status, 400);

  // 同时来一堆改动（标题、标签、排期交错）：一个不丢，清单一直读得懂
  await Promise.all(Array.from({ length: 30 }, (_, i) => put(i % 3 === 0 ? { title: `标题${i}` } : i % 3 === 1 ? { tags: [`标签${i}`] } : { plan: { at: '2040-06-09T00:00:00Z', platforms: ['douyin'] } })));
  now = await list();
  // 同时发出的请求到服务端的先后不固定：只认三类改动都落下了（没有哪类被读旧了的写回盖掉），别的照留
  assert.match(now.copy[0].text, /^标题\d+$/); assert.match(now.tags.join(), /^标签\d+$/);
  assert.deepEqual([now.plan, now.revision], [{ at: '2040-06-09T00:00:00.000Z', platforms: ['douyin'] }, 2]);

  // 清单坏了（读不懂）：不改、不从空的写起
  await writeFile(path.join(path.dirname(doc), 'deliverables.json'), '{ 坏了');
  assert.equal((await put({ title: '不该写进去' })).status, 409);
  assert.equal(await readFile(path.join(path.dirname(doc), 'deliverables.json'), 'utf8'), '{ 坏了');
});

test('剪辑部分列排好的发布：剪辑清单里的项目、定了时刻、没过去一小时、计划的平台里还有没定时也没发的（状态按开头和关键词认）；标题取交付清单的', async () => {
  const { db, project, edit } = await repo();
  const at = new Date(NOW + 20 * HOUR).toISOString();
  await project('排好的', { copy: [{ name: '标题', text: '计划示例' }], plan: { at, platforms: ['douyin', 'wechat', 'youtube'] } });
  await project('没标题', { plan: { at } });
  await project('过去了', { plan: { at: new Date(NOW - 2 * HOUR).toISOString() } });
  await project('刚过', { plan: { at: new Date(NOW - 0.5 * HOUR).toISOString(), platforms: ['bilibili'] } });
  await project('没定时刻', { plan: { at: '', platforms: ['douyin'] } });
  await project('都定好了', { plan: { at, platforms: ['douyin', 'bilibili'] } });
  await project('没清单');
  await project('没素材', { plan: { at } }, { media: false });
  await project('状态带后缀', { plan: { at, platforms: ['douyin', 'bilibili', 'youtube', 'x'] } });
  await pub(db, '排好的', 'douyin', 'scheduled');
  await pub(db, '都定好了', 'douyin', 'scheduled');
  await pub(db, '都定好了', 'bilibili', 'published');
  // Agent 记的状态常带后缀：定好、发了、不发的都算完；表单填好卡着的不算（字里有 schedule 也不算）
  await pub(db, '状态带后缀', 'douyin', 'scheduled_verified');
  await pub(db, '状态带后缀', 'bilibili', 'published_user_confirmed');
  await pub(db, '状态带后缀', 'x', 'not_requested');
  await pub(db, '状态带后缀', 'youtube', 'form_ready_schedule_blocked_membership');

  const got = (await edit.plans()).sort((a, b) => a.project.localeCompare(b.project));
  assert.deepEqual(got.map(x => x.project).sort(), ['刚过', '排好的', '没标题', '状态带后缀'].sort(), '没素材的不在剪辑清单里，不列');
  assert.deepEqual(got.find(x => x.project === '状态带后缀').platforms, ['youtube']);
  const planned = got.find(x => x.project === '排好的');
  assert.deepEqual(planned, { id: 'p:排好的', project: '排好的', at: Date.parse(at), title: '计划示例', platforms: ['wechat', 'youtube'] }, '抖音定好了就只剩另外两个');
  assert.equal(got.find(x => x.project === '没标题').title, '没标题', '没写标题用项目名');
  assert.deepEqual(got.find(x => x.project === '没标题').platforms, ['douyin', 'wechat', 'xiaohongshu', 'bilibili', 'youtube', 'tiktok'], '没选平台就是除 X 以外的全部');
});

test('分平台定时：清单的 times 只记单独定了的平台，一次改一个、清空就跟回统一时刻，只改统一时刻或平台不动它；旧清单没有这一项照旧，写坏的不认', async t => {
  const { project } = await repo();
  const doc = await project('分开发', { plan: { at: '2040-06-08T04:00:00.000Z', platforms: ['douyin', 'bilibili', 'youtube'] } });
  const server = http.createServer((req, res) => handleDeliver(req, res, new URL(req.url, 'http://127.0.0.1'), async () => true));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/vibecut/deliver?path=${encodeURIComponent(doc)}`, base = { at: '2040-06-08T04:00:00.000Z', platforms: ['douyin', 'bilibili', 'youtube'] };
  const put = plan => fetch(url, { method: 'PUT', body: JSON.stringify({ plan }) }).then(r => r.json()).then(x => x.plan);
  assert.deepEqual((await (await fetch(url)).json()).plan, base, '旧清单读出来没有 times');
  // 两个页面同时各改一个平台，都留下
  await Promise.all([put({ times: { youtube: '2040-06-09T12:00:00+08:00' } }), put({ times: { bilibili: '2040-06-08T06:00:00Z' } })]);
  const times = { bilibili: '2040-06-08T06:00:00.000Z', youtube: '2040-06-09T04:00:00.000Z' };
  assert.deepEqual((await (await fetch(url)).json()).plan, { ...base, times });
  assert.deepEqual(await put({ at: '2040-06-10T00:00:00Z' }), { ...base, at: '2040-06-10T00:00:00.000Z', times }, '只改统一时刻，单独定的不动');
  assert.deepEqual(await put({ platforms: ['douyin', 'youtube'] }), { at: '2040-06-10T00:00:00.000Z', platforms: ['douyin', 'youtube'], times }, '去掉的平台再选回来还是原来的时刻');
  assert.deepEqual(await put({ times: { bilibili: '', 微博: '2040-06-08T06:00:00Z', douyin: '乱写' } }), { at: '2040-06-10T00:00:00.000Z', platforms: ['douyin', 'youtube'], times: { youtube: times.youtube } });
  assert.deepEqual(await put({ times: null }), { at: '2040-06-10T00:00:00.000Z', platforms: ['douyin', 'youtube'], times: { youtube: times.youtube } }, '写成别的类型不动已有的');
  assert.deepEqual(await put({ times: { youtube: '' } }), { at: '2040-06-10T00:00:00.000Z', platforms: ['douyin', 'youtube'] }, '都去掉就回到旧样子');
  assert.deepEqual([...planTimes({ at: '', platforms: ['douyin', 'x'], times: { x: '2040-06-08T06:00:00Z', bilibili: '2040-06-08T06:00:00Z' } })], [['x', Date.parse('2040-06-08T06:00:00Z')]], '没定统一时刻：只列单独定了的，没选的平台不列');
});

test('分平台定时的上日历：同一天的一条、不同天的各一条，每个平台带自己的时刻；过去的、已经定好的平台各去各的', async () => {
  const { root, db, project, edit } = await repo();
  const at = new Date(2040, 5, 9, 10).getTime(), late = new Date(2040, 5, 9, 18).getTime(), next = new Date(2040, 5, 12, 9).getTime(), iso = ms => new Date(ms).toISOString();
  await project('分开发', { copy: [{ name: '标题', text: '计划示例' }], plan: { at: iso(at), platforms: ['douyin', 'wechat', 'bilibili', 'youtube', 'x'], times: { wechat: iso(late), youtube: iso(next), x: iso(NOW - 2 * HOUR), xiaohongshu: iso(next) } } });
  await pub(db, '分开发', 'bilibili', 'scheduled');
  await project('只单独定', { plan: { at: '', platforms: ['douyin', 'youtube'], times: { youtube: iso(next) } } });
  const got = await edit.plans(), of = name => got.filter(x => x.project === name).map(({ at, platforms, times }) => ({ at, platforms, ...(times ? { times } : {}) }));
  assert.deepEqual(of('分开发'), [{ at, platforms: ['douyin', 'wechat'], times: { douyin: at, wechat: late } }, { at: next, platforms: ['youtube'] }]);
  assert.deepEqual(of('只单独定'), [{ at: next, platforms: ['youtube'] }]);
  const accounts = createAccounts({ db, cacheDir: path.join(root, 'acc'), account: '测试账号', ask: async () => '{}', lives: { list: async () => [] }, plans: now => edit.plans(now) });
  const shown = (await accounts.calendar(NOW)).videos.filter(v => v.planned && v.item === 'p:分开发').map(v => [v.at, v.platforms.map(p => [p.p, p.at])]);
  assert.deepEqual(shown, [[at, [['douyin', at], ['weixin', late]]], [next, [['youtube', next]]]]);
});

test('日历带上排好的（标着 planned，视频号换成这边的编号）；给剪辑清单的已发布不带它们；剪辑部分问不到时日历照出', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plan-cal-'));
  const at = NOW + 20 * HOUR;
  let fail = false;
  const accounts = createAccounts({
    db: path.join(root, 'store.sqlite3'), cacheDir: path.join(root, 'cache'), account: '测试账号', ask: async () => '{}',
    lives: { list: async () => [] },
    plans: async () => { if (fail) throw new Error('剪辑部分没起来'); return [{ id: 'p:排好的', project: '排好的', at, title: '计划示例', platforms: ['douyin', 'wechat'] }]; },
  });
  const cal = await accounts.calendar(NOW);
  const v = cal.videos.find(x => x.planned);
  assert.deepEqual([v.at, v.title, v.item, v.scheduled, v.platforms.map(p => p.p)], [at, '计划示例', 'p:排好的', true, ['douyin', 'weixin']]);
  assert.equal((await accounts.posted(NOW)).videos.some(x => x.planned), false);
  fail = true;
  assert.deepEqual((await accounts.calendar(NOW)).videos, []);
});
