// 英文对照表里拼出来的句式：设置页复制链接的提示（平台名再查一遍表）
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { HOLE, pageStrings, scriptStrings } from './han-strings.mjs';

const window = {};
new Function('window', readFileSync(new URL('../web/lang-en.js', import.meta.url), 'utf8'))(window);
// 跟 lang.js 的 tr 一样：先查表，查不到按句式换，抓到的部分再查表
function tr(text) {
  const core = text.trim();
  if (window.CUPCAT_EN[core] != null) return window.CUPCAT_EN[core];
  for (const [re, to] of window.CUPCAT_EN_PATTERNS) {
    const m = core.match(re);
    if (m) return to.replace(/\$(?:<(\w+)>|(\d{1,2})|\$)/g, (tok, name, num) => tok === '$$' ? '$' : (p => window.CUPCAT_EN[p] ?? p)(name ? m.groups?.[name] : m[+num]));
  }
  return null;
}

test('设置页复制链接的提示有英文', () => {
  assert.equal(tr('复制直播间链接'), 'Copy live room link');
  assert.equal(tr('复制抖音直播间链接'), 'Copy Douyin live room link');
  assert.equal(tr('复制B站主页链接'), 'Copy Bilibili profile link');
});

test('数据页的悬停提示有英文', () => {
  assert.equal(tr('抖音 127,947 粉丝，占全平台 45%'), 'Douyin: 127,947 followers, 45% of all platforms');
  assert.equal(tr('B站 播放 6,334，平常 41,306，是平常的 0.2 倍'), 'Bilibili Views 6,334, usually 41,306, 0.2× usual');
  assert.equal(tr('视频号 收藏 31，平常 265，是平常的 0.1 倍（视频号是“喜欢”）'), 'WeChat Channels Saves 31, usually 265, 0.1× usual (“Likes” on WeChat Channels)');
  assert.equal(tr('抖音（发了 2 次，数加在一起） 点赞 643，平常 5,301，是平常的 0.1 倍'), 'Douyin (posted 2 times, added up) Likes 643, usually 5,301, 0.1× usual');
  assert.equal(tr('所有平台加起来：播放×1 + 点赞×2 + 收藏×3 + 转发×3 + 评论×4\n= 42,878 + 1,715×2 + 343×3 + 205×3 + 155×4'), 'All platforms added up: views×1 + likes×2 + saves×3 + shares×3 + comments×4\n= 42,878 + 1,715×2 + 343×3 + 205×3 + 155×4');
});

test('英文对照表里每个中文只写一次：写两次的后一个悄悄盖掉前一个', () => {
  const text = readFileSync(new URL('../web/lang-en.js', import.meta.url), 'utf8');
  const seen = new Map(), dup = [];
  for (const [, k] of text.matchAll(/^\s*('(?:[^'\\]|\\.)+'|"[^"]+")\s*:/gm)) { if (seen.has(k)) dup.push(k); seen.set(k, true); }
  assert.deepEqual(dup, []);
  assert.equal(window.CUPCAT_EN['录像'], 'Recording');
  assert.equal(window.CUPCAT_EN['哈基杯 · 剪辑'], 'CupCat · Edit');
});

test('lang.js 换字：句式里抓到的部分带 $& $\' 这类（评论、礼物名），原样留着，不被当成替换符', async () => {
  const vm = await import('node:vm');
  const src = readFileSync(new URL('../web/lang.js', import.meta.url), 'utf8');
  const start = src.indexOf('  function tr(text, depth = 0) {');
  const code = src.slice(start, src.indexOf('\n  }\n', start) + 4);
  const tr = vm.runInNewContext(`const HAN = /[㐀-鿿]/, dict = {}, patterns = [[/^(.+) 说：(.+)$/, '$1 says: $2']];\n${code}\ntr`);
  assert.equal(tr(' 观众 说：a$&b$\'c '), ' 观众 says: a$&b$\'c ');
});

test('直播记录「提取口播」画出来的字、顶栏「好久没读到数」都有英文', async () => {
  const src = readFileSync(new URL('../web/lives.js', import.meta.url), 'utf8'), from = src.indexOf('function clipList('), body = src.slice(from, src.indexOf('\n}\n', from));
  const texts = [...body.replace(/\/\/.*$/gm, '').matchAll(/'([^']*[㐀-鿿][^']*)'/g)].map(m => m[1]).filter(t => !['缺', '风险'].includes(t));
  assert.ok(texts.length > 10, `没认出字：${texts}`);
  for (const t of texts) assert.doesNotMatch(tr(t) ?? t, /[㐀-鿿]/, t);
  for (const [k, en] of [['缺', 'Missing'], ['风险', 'Risk']]) assert.equal(tr(`${k}：开头\n一句`), `${en}: 开头\n一句`);
  const accounts = readFileSync(new URL('../manage/accounts.mjs', import.meta.url), 'utf8'), stale = /kind: 'stale', title: `([^`]*)`, what: `([^`]*)`, fix: '([^']*)'/.exec(accounts);
  for (const t of stale.slice(1)) assert.doesNotMatch(tr(t.replace(/\$\{\w+\}/g, '7')) ?? t, /[㐀-鿿]/, t);
});

test('几截拼起来的句子有英文：日历悬停、趋势图日期、文件详情、对话页换厂商和额度、设置里的服务和模型', () => {
  for (const [zh, en] of [
    ['直播 20:30–22:00，1小时30分\n12 条评论，高峰在线 1.2万，7 个礼物', 'Live 20:30–22:00, 1 h 30 min\n12 comments, peak viewers 12K, 7 gifts'],
    ['直播 20:30–22:00，45分钟\n0 条评论', 'Live 20:30–22:00, 45 min\n0 comments'],
    ['直播 20:30，45分钟\nA title', 'Live 20:30, 45 min\nA title'],
    ['2026年12月4日　最高在线 9', '12/4/2026　Peak viewers 9'],
    ['1080 × 1920（竖）', '1080 × 1920 (portrait)'],
    ['AAC · 48 kHz · 立体声', 'AAC · 48 kHz · stereo'],
    ['这一段写好交接稿交给 Claude 接着做。', 'This chat writes a handoff note and Claude carries on from it.'],
    ['正在干的会停下，这一段写好交接稿交给 Claude 接着做。', 'The current work stops. This chat writes a handoff note and Claude carries on from it.'],
    ['5 小时还剩 8%，3pm 恢复', '5 h: 8% left, resets 3pm'],
    ['每周还剩 64%，周一 9am 恢复', 'Weekly: 64% left, resets Mon 9am'],
    ['在跑　端口 4319　12/4 20:30 起的　进程 88　Node v24.1.0', 'Running · port 4319 · since 12/4 20:30 · process 88 · Node v24.1.0'],
    ['abc1234　12/4 20:30 提交的', 'abc1234 · committed 12/4 20:30'],
    ['不在　端口 4359', 'Not running · port 4359'],
    ['没下载　MIT　不能商用', 'Not downloaded · MIT · Non-commercial only'],
    ['抖音那边开播了：让应用里的抖音直播间重新打开，接上直播', 'Live on Douyin now: reopen the Douyin room in the app to hook up the stream'],
  ]) assert.equal(deep(zh), en);
});

test('设置里的插件和模型：名字、介绍带着许可都有英文', () => {
  const engine = new URL('../../../vibecut/engine/', import.meta.url), json = f => JSON.parse(readFileSync(new URL(f, engine), 'utf8'));
  const plugins = readdirSync(new URL('plugins/', engine), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => json(`plugins/${d.name}/plugin.json`));
  assert.ok(plugins.length > 3);
  for (const text of [...plugins.flatMap(p => [p.name, `${p.about}　${p.license}`]), ...json('models.json').map(m => m.name)]) assert.doesNotMatch(deep(text), /[㐀-鿿　]/, text);
});

// 每一页自己写的字都要有英文：接了 lang.js 的页面（web/ 里的，加上对话页、终端）和它引的脚本，从源码抓字逐个查。
// 插了值的句子拿几种常见的值去试，有一种翻得全就算有；下面这些不单独查，写明为什么
const SPARE = {
  'web/studio.js': ['\0 分 ', '\0\0前', ' 前', '前'],                                       // 「N 分 N 秒前」拼之前的几截，整句有
  'web/accounts.js': [' \0 分', '\0 小时\0', '\0年\0月\0日　\0', '\0\0 \0 \0，平常 \0，是平常的 \0 倍\0'],   // 时长拼之前的几截；后两句别的条查整句
  'web/calendar.js': ['\0分', '\0小时\0', '直播 \0–\0，\0\n\0 条评论\0\0'],                      // 时长拼之前的几截；后一句别的条查整句
  'web/files.js': ['（竖）', '（横）'],                                                       // 接在「宽 × 高」后面，整句别的条查
  'web/lives.js': ['　积分 \0', '缺', '风险'],                                              // 拼之前的几截；后两个上面单独查过
  'web/settings-page.js': ['复制\0链接', '复制\0\0链接'],                                    // 整句上面「复制链接」那条查过
  'web/settings.js': ['　端口 \0', '\0 提交的', '中文'],                                      // 前两个接在别的字后面，整句别的条查；「中文」是语言自己的名字
  'web/topbar.js': ['自媒体账号', '平台登录需要处理', ' 建议：\0'],                            // 发给 CatBox 记日志的，不在这一页显示
  'web/m-edit.js': ['录音-\0\0', '录音-\0'],                                                // 存下来的文件名
  'web/gift.js': ['感谢', '送的 \0\0', '小王', '\0 抖币的礼物'],                               // 画在直播画面上给观众看的
  'platform/agent/chat.js': ['正在干的会停下，', '，\0 恢复', '\0这一段写好交接稿交给 \0 接着做。'],   // 整句里的一截，整句别的条查
};
const FILL = ['7', '12', '2026', '1:02', '7分钟', '抖音', '评论', '禁言', '生图', '在', '直播间', '竖', '周一', '高', '，7 个礼物', '（7）', '：7'];
const fills = text => {
  const parts = text.split(HOLE), n = parts.length - 1, join = pick => parts.reduce((s, p, i) => s + pick(i - 1) + p);
  if (n < 1) return [text];
  if (n > 3) return FILL.map(v => join(() => v));
  return Array.from({ length: FILL.length ** n }, (_, k) => join(i => FILL[Math.floor(k / FILL.length ** i) % FILL.length]));
};
const deep = (text, depth = 0) => {   // 跟 lang.js 一样，抓到的部分也照句式换
  const core = text.trim();
  if (depth > 3) return text;
  if (window.CUPCAT_EN[core] != null) return text.replace(core, () => window.CUPCAT_EN[core]);
  for (const [re, to] of window.CUPCAT_EN_PATTERNS) {
    const m = core.match(re);
    if (m) return to.replace(/\$(?:<(\w+)>|(\d{1,2})|\$)/g, (tok, name, num) => tok === '$$' ? '$' : deep((name ? m.groups?.[name] : m[+num]) ?? '', depth + 1));
  }
  return text;
};
test('接了 lang.js 的页面，页面和脚本里写的每个字都有英文', () => {
  const root = new URL('../', import.meta.url), read = f => readFileSync(new URL(f, root), 'utf8'), files = new Set(['app/mic.mjs']);
  for (const page of [...readdirSync(new URL('web/', root)).filter(f => f.endsWith('.html')).map(f => `web/${f}`), 'platform/agent/chat.html', 'platform/term/term.html']) {
    const html = read(page), dir = page.slice(0, page.lastIndexOf('/') + 1), scripts = [...html.matchAll(/<script src="\/?([^"]+)"/g)].map(m => dir + m[1]);
    if (page === 'web/wall.html') continue;   // 投在直播画面上给观众看的
    assert.ok(scripts.some(f => f.endsWith('/lang.js')), `${page} 没引 lang.js`);
    files.add(page);
    for (const f of scripts) if (!/\/(lang|lang-en|cards)\.js$|\/vendor\//.test(f) && existsSync(new URL(f, root))) files.add(f);
  }
  // 可选卡片（带 lang.json 的查它自己的词典，别的走这里的；公用的 web/cards.js 自带中英文，不查）
  for (const d of readdirSync(new URL('cards/', root), { withFileTypes: true })) if (d.isDirectory()) files.add(`cards/${d.name}/card.js`);
  const missing = [], own = f => { const at = new URL(f.replace(/[^/]+$/, 'lang.json'), root); return f.startsWith('cards/') && existsSync(at) ? Object.keys(JSON.parse(readFileSync(at, 'utf8'))) : []; };
  for (const f of files) {
    const all = f.endsWith('.html') ? pageStrings(read(f)) : scriptStrings(read(f)), spare = [...(SPARE[f] || []), ...own(f)];
    assert.deepEqual(spare.filter(x => !all.includes(x)), [], `${f} 里已经没有这些字，从 SPARE 去掉`);
    for (const text of all) if (!spare.includes(text) && fills(text).every(x => /[㐀-鿿]/.test(deep(x)))) missing.push(`${f}：${text.replaceAll(HOLE, '…')}`);
  }
  assert.deepEqual(missing, []);
});
