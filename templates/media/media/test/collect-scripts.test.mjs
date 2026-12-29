// 应用里读各平台数据的脚本（app/scripts/ 下 collect-*.js、videos-*.js）：
// 写错一个字，那个平台就悄悄读不到（比如 if 后面直接跟 const，一条视频都读不到）。这里把每段拼成应用里跑的样子编译一遍。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const script = name => readFile(new URL(`../app/scripts/${name}.js`, import.meta.url), 'utf8');

test('读数脚本：每个平台的粉丝、作品脚本都能编译（写错一个字，平台就悄悄读不到）', async () => {
  const common = await script('collect-common');
  for (const p of ['douyin', 'weixin', 'xiaohongshu', 'bilibili', 'youtube', 'tiktok']) {
    const collect = await script(`collect-${p}`), videos = await script(`videos-${p}`);
    // 两种脚本不能拷混（拷混了粉丝和近期数据就读不到）：读粉丝的要定义 grab，读作品的要定义 grabVideos
    assert.match(collect, /\b(let|const) grab\b/, `collect-${p} 要定义 grab（读粉丝、近期数据）`);
    assert.doesNotMatch(collect, /grabVideos/, `collect-${p} 不该是读作品的脚本`);
    assert.match(videos, /\b(let|const) grabVideos\b/, `videos-${p} 要定义 grabVideos（读作品）`);
    assert.doesNotThrow(() => new vm.Script(`(async () => {\n${common}\n${collect}\nreturn await poll(grab);\n})`), `collect-${p} 有语法错误`);
    assert.doesNotThrow(() => new vm.Script(`(async (days, pagesMax) => {\n${common}\n${videos}\nreturn await pollVideos(grabVideos);\n})`), `videos-${p} 有语法错误`);
  }
  for (const [name, args] of [['read', 'max, textMax'], ['point', 'ref'], ['type', 'ref, text, clear']]) {
    const code = await script(name);
    assert.doesNotThrow(() => new vm.Script(`(async (${args}) => {\n${code}\n})`), `${name} 有语法错误`);
  }
});

test('视频号作品：页面上的时间是本机时间，按本机时间算；编号还是以前当北京时间算出的那个数（存着的视频不换编号）', async () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    const lines = ['晨跑日记', '将于2099年12月21日 17:00发表', '旧物改造', '2026年12月07日 17:00', '1,234', '56', '7', '8', '9'];
    const document = { body: { innerText: lines.join('\n') }, querySelectorAll: () => [] };
    const code = `${await script('collect-common')}\n${await script('videos-weixin')}\nreadPage();`;
    const got = vm.runInNewContext(code, { document, Date, setTimeout, Promise, URL });
    const later = got.find(v => v.scheduled), done = got.find(v => !v.scheduled);
    assert.equal(new Date(later.at).toString().slice(4, 21), 'Dec 21 2099 17:00', '定时的按本机 17:00');
    assert.equal(later.id, `weixin:${Date.parse('2099-12-21T17:00:00+08:00')}`);
    assert.equal(done.at, Date.parse('2026-12-07T17:00:00-08:00'), '发过的按本机 17:00，不再差 16 小时');
    assert.equal(done.id, `weixin:${Date.parse('2026-12-07T17:00:00+08:00')}`);
    assert.equal(done.play, 1234);
  } finally { if (tz == null) delete process.env.TZ; else process.env.TZ = tz; }
});

test('读数不打得太勤：走接口的平台一轮只问一回接口，读不到时重试只重读页面；小红书页面还没出笔记时不滚', async () => {
  const common = await script('collect-common'), now = setTimeout, fast = f => now(f, 0);
  // 抖音作品：接口回空，pollVideos 重试 30 回，接口还是只问一回
  let calls = 0;
  const fetch = async () => { calls++; return { json: async () => ({ aweme_list: [], has_more: false }) }; };
  const douyin = `(async (days, pagesMax) => {\n${common}\n${await script('videos-douyin')}\nreturn await pollVideos(grabVideos);\n})(31, 4)`;
  assert.equal((await vm.runInNewContext(douyin, { fetch, setTimeout: fast, Promise, Date, Math, Set, Map })).length, 0);
  assert.equal(calls, 1, '接口只问一回');
  // B站粉丝：页面上没有数、接口也没给，poll 重试 30 回，三个接口各只问一回
  calls = 0;
  const bili = `(async () => {\n${common}\n${await script('collect-bilibili')}\nreturn await poll(grab);\n})()`;
  const document = { body: { innerText: '' }, querySelectorAll: () => [] }, location = { host: 'member.bilibili.com', pathname: '/platform/home', href: 'https://member.bilibili.com/platform/home' };
  const got = await vm.runInNewContext(bili, { fetch: async () => { calls++; return { json: async () => ({ code: -1 }) }; }, document, location, setTimeout: fast, Promise, Date, Math });
  assert.equal(got.fans, null);
  assert.ok(calls <= 2, `接口问了 ${calls} 回`);
  // 小红书作品：页面还没出笔记就交空，不滚
  let scrolled = 0;
  const xhs = `(async (days, pagesMax) => {\n${common}\n${await script('videos-xiaohongshu')}\nreturn await grabVideos();\n})(31, 4)`;
  const win = { scrollBy: () => scrolled++, innerHeight: 800 };
  assert.equal((await vm.runInNewContext(xhs, { document, window: win, innerHeight: 800, getComputedStyle: () => ({ overflowY: 'visible' }), setTimeout: fast, Promise, Date, Math, Map })).length, 0);
  assert.equal(scrolled, 0);
  // 审核没通过的笔记：时长、「未通过」、标题、「查看修改建议」、发布时间、五个数；标题要跳过状态字
  const page = { body: { innerText: ['01:02', '未通过', '某条笔记标题', '查看修改建议', '2026-12-01 09:00', '1218', '7', '40', '6', '24', '00:30', '另一条', '2026-11-30 09:00', '5', '0', '1', '0', '0'].join('\n') }, querySelectorAll: () => [] };
  const notes = await vm.runInNewContext(xhs, { document: page, window: win, innerHeight: 800, getComputedStyle: () => ({ overflowY: 'visible' }), setTimeout: fast, Promise, Date, Math, Map });
  assert.deepEqual(JSON.parse(JSON.stringify(notes.map(v => [v.title, v.play, v.dur, !!v.rejected]))), [['某条笔记标题', 1218, 62, true], ['另一条', 5, 30, false]]);
});

test('小红书首页读粉丝：数在字段名上面的版式，不把下一项「获赞与收藏」的数当粉丝数', async () => {
  const body = ['8', '关注数', '1.2万', '粉丝数', '3.4万', '获赞与收藏', '笔记数据总览'].join('\n');
  const got = await vm.runInNewContext(`(() => {\n${await script('collect-common')}\n${await script('collect-xiaohongshu')}\nreturn grab(); })()`, { document: { body: { innerText: body }, querySelectorAll: () => [] }, setTimeout, Promise, Date, Math, Map });
  assert.equal(got.fans, 12000);
});

test('粉丝是 0 的新号：等满了还是 0 就当真的 0；先出 0 后出数的拿后来的数；没找到粉丝数的照旧算没读到', async () => {
  const common = await script('collect-common'), now = setTimeout, fast = f => now(f, 0);
  const xhs = `(async () => {\n${common}\n${await script('collect-xiaohongshu')}\nreturn await poll(grab);\n})()`;
  const location = { host: 'creator.xiaohongshu.com', pathname: '/new/home', href: 'https://creator.xiaohongshu.com/new/home' };
  const run = texts => { let n = 0; const document = { get body() { return { innerText: texts[Math.min(n++, texts.length - 1)].join('\n') }; }, querySelectorAll: () => [] }; return vm.runInNewContext(xhs, { document, location, setTimeout: fast, Promise, Date, Math }); };
  const zero = await run([['粉丝', '0']]);
  assert.deepEqual([zero.fans, zero.error], [0, undefined]);
  assert.equal((await run([['粉丝', '0'], ['粉丝', '0'], ['粉丝', '12']])).fans, 12);
  const none = await run([['首页']]);
  assert.equal(none.fans, null); assert.match(none.error, /没读到粉丝数/);
});

test('B站粉丝：接口明确给 0 算 0；没给不当成 0；接口给 0、页面上有数的信页面', async () => {
  const now = setTimeout, code = `(async () => {\n${await script('collect-common')}\n${await script('collect-bilibili')}\nreturn await poll(grab);\n})()`;
  const location = { host: 'member.bilibili.com', pathname: '/platform/home', href: 'https://member.bilibili.com/platform/home' };
  const run = (stat, follower, text = '') => vm.runInNewContext(code, { location, document: { body: { innerText: text }, querySelectorAll: () => [] }, setTimeout: f => now(f, 0), Promise, Date, Math,
    fetch: async u => ({ json: async () => (u.includes('/index/stat') ? { code: 0, data: stat } : u.includes('/nav') ? { data: { mid: 1 } } : { code: 0, data: { follower } }) }) });
  assert.equal((await run({ total_fans: 0 }, 0)).fans, 0);
  assert.equal((await run(null, 0)).fans, 0, '公开接口给 0 也算');
  assert.equal((await run({ total_fans: null }, null)).fans, null);
  assert.equal((await run({ total_fans: 0 }, 0, '粉丝总数\n35')).fans, 35);
});
