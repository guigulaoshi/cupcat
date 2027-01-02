// 发布记录（原「账号汇总」）的服务端：各平台视频的数、粉丝数，哪几条是同一个视频，日历。
// - 数据：应用去各平台后台读数后 POST /api/accounts/stats；视频和粉丝写进自媒体数据库（accounts-store.mjs）；
//   每次读平台后台的结果存在数据库 platform_reads（读不到时拿上一次的粉丝数用）；cacheDir 里是 covers/（代取的封面）。
// - 认同一个视频：交给 Agent（ask），对照表在数据库：一组是 works 里的一支作品，帖子 posts.work_id 指向它。
// - 接口都在 handle() 里，处理了就回 true；只在本机入口给（server.mjs 里挂在本机入口后面）。
import { renameRetry, svcPort } from '../lib/portable.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { usesCatboxConnections } from '../common/catbox-connections.mjs';
import { groupRecord, ingest, platformReadRecord, readGroupsDb, readPlatformReads, readState, readVideos, stateRecord, toRecords } from '../common/db.mjs';
import { videoProblem, watchVideos } from './video-watch.mjs';
import { jsonFrom } from '../platform/agent/agents.mjs';

export const PLATFORM_NAMES = { douyin: '抖音', weixin: '视频号', xiaohongshu: '小红书', bilibili: 'B站', youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' };
// 一轮读数最长多久（应用 --all 时一个平台最多十分钟，六个平台）
const ROUND_MS = 70 * 60e3;
// 网页读到粉丝是 0 时，上次至少有这么多就当没读全
const FANS_LOST = 10;
const WATCH = 'video_watch';
const BATCH = 50, NEAR = 5 * 864e5;   // 一批交给 Agent 多少条；带上这批前后几天里已经认好的组
const COVER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const COVER_HOSTS = /(^|\.)(douyinpic\.com|hdslb\.com|xhscdn\.com|qpic\.cn|sinaimg\.cn|video\.qq\.com|ytimg\.com|tiktokcdn\.com|tiktokcdn-us\.com|cdninstagram\.com|fbcdn\.net)$/;

// db：自媒体数据库；cacheDir：本机缓存；ask(prompt)：叫 Agent；agentName()：现在用的 Agent 叫什么；
// lives：直播记录（日历用）；account：数据库里的账号名；hints：这位创作者发视频的习惯（给 Agent 的线索，写在主播资料里）。
// apis：走官方接口读数的平台（youtube、instagram，见 common/ 里的 youtube-api.mjs、instagram-api.mjs）：授权过了就用接口读到的那一份顶替应用从网页读的
// collectHours()：CatBox 定时任务「抓各平台数据」隔几小时（0 是没开），太久没读到时顶栏报警用
export function createAccounts({ db, cacheDir, ask, agentName = async () => 'Agent', lives, plans = null, account, hints = '', apis = {}, collectHours = async () => 0, log = (...a) => console.log(...a) }) {
  // 认同一个视频：几个平台各发一次的同一个视频要把数据汇在一起，哪几条是同一个交给 Agent 判断。对照表是
  // { groups: [[编号…]…], judged: [认过的编号], at, error }。认法是增量、分批的：只把没认过的视频交给 Agent，一批最多 BATCH 条（从最新的往前），
  // 同时带上这批日期前后几天里已经认好的组，让它说新视频并进哪一组、还是另起一组；一批一存，中途出错已认的不丢。
  const coverDir = path.join(cacheDir, 'covers');
  const loadVideos = () => { try { return readVideos({ db }); } catch { return {}; } };
  // 对照表的原本在数据库：works / posts 是哪几条是同一个视频，app_state（video_groups/账号）是认到什么时候、出的错、认过但不在任何组里的编号。
  async function readGroups(strict = false) {
    const groups = db && readGroupsDb({ db, strict });
    if (!groups) return { groups: [], judged: [] };
    const meta = readState({ db, namespace: 'video_groups', key: account, fallback: {} });
    return { groups, judged: [...new Set([...groups.flat(), ...(meta.judged || [])])], at: meta.at || 0, error: meta.error || '' };
  }
  const saveGroups = s => {
    if (!db) return Promise.resolve();
    const grouped = new Set((s.groups || []).flat());
    return ingest([groupRecord(s.groups || [], account), stateRecord('video_groups', account, { at: s.at || 0, error: s.error || '', judged: (s.judged || []).filter(id => !grouped.has(id)) })], { db });
  };
  // 读平台后台的每一次结果存在库里 platform_reads
  const reads = () => (db ? readPlatformReads({ db }) : {});
  let matching = null, matchingForce = false, pendingForce = false, progress = null, last = null;   // progress：正在认时认到哪了（全部重认时页面上的组先不换，只看这个数）
  function matchVideos(force = false) {
    if (matching) {
      if (force && !matchingForce) {
        pendingForce = true;
        return matching.catch(() => {}).then(() => matchVideos(true));
      }
      return matching;
    }
    matchingForce = !!force;
    pendingForce = false;
    matching = (async () => {
      // 库读不出来就停下：当成一条视频都没有的话，会把认好的对照表写成空的
      let archive, state;
      try { archive = readVideos({ db }); state = await readGroups(true); }
      catch (e) { log(`认视频没开始，数据库读不出来：${e.message}`); throw new Error('数据库暂时读不了，这次没认，原来的分组没动'); }
      const vids = [];
      for (const [p, byId] of Object.entries(archive)) if (PLATFORM_NAMES[p]) for (const v of Object.values(byId)) if (v.id) vids.push({ ...v, p });
      const byId = new Map(vids.map(v => [v.id, v]));
      const before = state;
      if (!vids.length) return state;
      if (force) state = { groups: [], judged: [] };   // 全部重认（第一批就失败的话保留原来的表）
      const judged = new Set(state.judged || []), todo = vids.filter(v => !judged.has(v.id)).sort((a, b) => b.at - a.at);   // 从最新的往前认：最近的视频最要紧，先合好（老视频在后面慢慢认）
      if (!todo.length && !force) return state;
      const day = at => new Date(at + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
      const line = v => `${v.id} | ${PLATFORM_NAMES[v.p]} | ${day(v.at)} | ${v.dur ? `${v.dur}秒` : '0秒'} | ${v.title || '（无标题）'} | ${v.alt && v.alt !== v.title ? v.alt : ''}`;
      let groups = (state.groups || []).map(g => g.filter(id => byId.has(id))).filter(g => g.length);
      for (let k = 0; k < todo.length; k += BATCH) {
        const batch = todo.slice(k, k + BATCH), lo = Math.min(...batch.map(v => v.at)) - NEAR, hi = Math.max(...batch.map(v => v.at)) + NEAR;
        const near = groups.map((g, n) => ({ n, g })).filter(({ g }) => g.some(id => { const v = byId.get(id); return v.at >= lo && v.at <= hi; }));
        const prompt = [
          '下面是同一个创作者在抖音、视频号、小红书、B站发的视频，每行一条：编号 | 平台 | 发布时间（北京时间）| 时长 | 标题 | 简介。',
          '同一个视频（同一段内容）往往在几个平台各发一次。线索：',
          '- 时长：同一个视频各平台的时长基本一样，差一两秒以内是很强的证据（0 秒表示没读到，视频号、Instagram 读不到时长）。',
          '- 时间：同一个视频各平台一般在一两天之内先后发出。',
          '- 标题：各平台的标题、简介常常写得完全不一样，视频号经常不写标题、只写话题或什么都不写。标题不同不代表不是同一个视频，要结合时长和时间看；反过来标题相似但时长差很多的不是同一个。',
          ...(hints ? [`- 这位创作者的习惯：${hints}`] : []),
          near.length ? '「已经认好的组」是之前认定的同一个视频（组号 G 开头），新视频如果和其中某组是同一个视频，就并进那一组。' : '',
          '请给「新视频」分组：每组里每个平台一般只有一条，只有确实是同一段内容在同一个平台又发了一次（重发、删了再发）才放两条；时长、时间都对得上的就放一组，实在拿不准的才单独成组。每个新视频编号恰好出现一次。要并进已有组的，在那一组里写上组号。',
          '只输出 JSON，不要别的字：{"groups":[["G3","编号"],["编号","编号"],["编号"]]}',
          '',
          ...(near.length ? ['已经认好的组：', ...near.flatMap(({ n, g }) => [`G${n}:`, ...g.map(id => `  ${line(byId.get(id))}`)]), ''] : []),
          '新视频：',
          ...batch.map(line),
        ].filter(x => x !== null).join('\n');
        try {
          const text = await ask(prompt), json = jsonFrom(text);
          const fresh = new Set(batch.map(v => v.id)), seen = new Set(), plat = id => id.split(':')[0];
          for (const raw of json.groups || []) {
            const label = raw.find(x => /^G\d+$/.test(String(x))), target = label != null && near.some(x => `G${x.n}` === label) ? groups[Number(label.slice(1))] : null;
            const g = target || [], plats = new Set(g.map(plat));
            for (const id of raw) if (fresh.has(id) && !seen.has(id)) { seen.add(id); g.push(id); }   // 同一平台两条也收：同一个视频在一个平台可能重发
            if (!target && g.length) groups.push(g);
          }
          for (const id of fresh) if (!seen.has(id)) groups.push([id]);   // Agent 漏掉的单独一组
          for (const id of fresh) judged.add(id);
          state = { groups, judged: [...judged], at: Date.now(), error: '' };
        } catch (e) {
          state = { ...(force && k === 0 ? before : { groups, judged: [...judged] }), at: Date.now(), error: `认视频没成：${e.message}`.slice(0, 300) };
          if (!force) await saveGroups(state); else { state = { ...before, error: state.error, at: Date.now() }; await saveGroups(state); }   // 全部重认失败：原表照旧，记下原因
          return state;
        }
        progress = { judged: judged.size, total: vids.length };
        if (!force) await saveGroups(state);   // 平时一批一存；全部重认时（force）先不存，页面继续显示原来的，全部认完、复查完才一次换上，免得认到一半页面上一大片“待认”
      }
      // 复查：规则筛不可靠，漏合、错合的都交给 Agent 看。
      // ① 只有一个平台的组：一次 25 条，把它们前后一周里的所有组都给 Agent，让它说哪条该并进哪一组（同一平台重发的也可以并）。
      // ② 看着可疑的组（组里时长差 3 秒以上、最早最晚相差 3 天以上、或者同一平台有两条）：一次 20 组给 Agent 看是不是合错了，错了就把那条拆出来单独成组。
      const plat = id => id.split(':')[0], atOf = g => Math.min(...g.map(id => byId.get(id)?.at || 0)), WEEK = 7 * 864e5;
      let reviewError = '';
      const save = async (error = reviewError) => { state = { groups, judged: [...judged], at: Date.now(), error }; if (!force) await saveGroups(state); };
      const askJson = async prompt => jsonFrom(await ask(prompt));
      const HINTS = `线索：时长差一两秒以内是很强的证据（0 秒表示没读到，视频号、Instagram 读不到时长）；同一个视频各平台一般在一两天之内先后发出；各平台标题常常写得完全不一样，视频号经常不写标题或只写话题；标题相似但时长差很多的不是同一个。${hints ? `这位创作者的习惯：${hints}` : ''}`;
      // 平时（不是全部重认）只复查这次新认的视频前后一周的，每次复查全部历史要十几分钟；全部重认时全看
      const newAts = todo.map(v => v.at), nearNew = g => force || newAts.some(t => Math.abs(atOf(g) - t) <= WEEK);
      const singles = groups.filter(g => g.length === 1 && byId.has(g[0]) && nearNew(g)).sort((a, b) => atOf(b) - atOf(a));
      for (let k = 0; k < singles.length; k += 25) {
        const part = singles.slice(k, k + 25).filter(g => groups.includes(g)), lo = Math.min(...part.map(atOf)) - WEEK, hi = Math.max(...part.map(atOf)) + WEEK;
        // 前后一周里所有的组（也包括别的单独视频：两条单独的也可能是同一个）
        const ctx = groups.filter(g => atOf(g) >= lo && atOf(g) <= hi), label = new Map(ctx.map((g, n) => [g, `G${n}`])), byLabel = new Map(ctx.map((g, n) => [`G${n}`, g]));
        if (!part.length || ctx.length < 2) continue;
        const prompt = ['同一个视频（同一段内容）往往在抖音、视频号、小红书、B站各发一次。下面「单独的视频」现在还没有和别的平台合在一起；请看它是不是和某个「组」是同一个视频。' + HINTS,
          '是就给出组号，不是或拿不准就不写。同一个平台在一组里一般只有一条，除非确实是同一段内容在这个平台又发了一次（重发）。只输出 JSON：{"merge":[["编号","G3"]]}', '',
          '组：', ...ctx.flatMap(g => [`${label.get(g)}:`, ...g.map(id => `  ${line(byId.get(id))}`)]), '', '单独的视频（它们自己也在上面的组里，别并给自己）：', ...part.map(g => line(byId.get(g[0])))].join('\n');
        try {
          for (const [id, l] of (await askJson(prompt)).merge || []) {
            const single = part.find(g => g[0] === id), g = byLabel.get(l);
            if (!single || !g || g === single || !groups.includes(single) || !groups.includes(g)) continue;
            for (const x of single) if (!g.includes(x)) g.push(x);
            groups = groups.filter(o => o !== single);
          }
          await save();
        } catch (e) { reviewError = `复查没成：${e.message}`.slice(0, 300); await save(reviewError); }
      }
      const odd = g => { const vs = g.map(id => byId.get(id)).filter(Boolean), durs = vs.map(v => v.dur).filter(Boolean), ats = vs.map(v => v.at); return g.length > 1 && ((durs.length > 1 && Math.max(...durs) - Math.min(...durs) > 3) || Math.max(...ats) - Math.min(...ats) > 3 * 864e5 || new Set(g.map(plat)).size < g.length); };   // 同一平台两条的也给 Agent 再看一眼
      const suspect = groups.filter(g => odd(g) && nearNew(g));
      for (let k = 0; k < suspect.length; k += 20) {
        const part = suspect.slice(k, k + 20).filter(g => groups.includes(g)), byLabel = new Map(part.map((g, n) => [`G${n}`, g]));
        if (!part.length) continue;
        const prompt = ['下面每一组是之前认定的“同一个视频在几个平台各发了一次”，但组里的时长或发布时间对不太上，请看是不是合错了。' + HINTS,
          '合错的就把不属于这一组的那条拆出来；都对就不写。只输出 JSON：{"split":[["G3","编号"]]}', '',
          ...part.flatMap((g, n) => [`G${n}:`, ...g.map(id => `  ${line(byId.get(id))}`)])].join('\n');
        try {
          for (const [l, id] of (await askJson(prompt)).split || []) {
            const g = byLabel.get(l); if (!g || !g.includes(id) || g.length < 2) continue;
            g.splice(g.indexOf(id), 1); groups.push([id]);
          }
          await save();
        } catch (e) { reviewError = `复查没成：${e.message}`.slice(0, 300); await save(reviewError); }
      }
      if (force) await saveGroups(state);   // 全部重认：认完、复查完一次换上
      last = state; return state;
    })().finally(() => {
      matching = null; matchingForce = false; progress = null;
      if (pendingForce) { pendingForce = false; void matchVideos(true).catch(() => {}); }
      // 认的时候又读到了新视频（这一轮开始时还没有这几条，不接着认的话新视频会一直“待认”）：
      // 没出错、还有没认的，就接着再认一轮；这里同步接上，中间页面问不到“认完了”，不会先刷新出一排“待认”
      else if (last && !last.error) { const judged = new Set(last.judged || []); if (Object.values(loadVideos()).some(m => Object.keys(m).some(id => !judged.has(id)))) void matchVideos().catch(() => {}); }
      last = null;
    });
    return matching;
  }

  // 视频封面：平台的图有防盗链，页面直接打不开；这里用 curl 代取（Node 自己去取抖音的图连不上），存在 covers/，同一张图只取一次。
  // 只代取几个平台图床的 https 地址；抖音、Instagram 地址问号后面是会变的签名，按去掉问号的地址认是不是同一张，别的平台按完整地址认。
  // 回图的内容；地址不是平台图床的回 false，取不到回 null。
  const coverJobs = new Map();   // 正在取的：同一张图同时来几个请求只取一次
  async function cover(u) {
    let at;
    try { at = new URL(u); } catch { return false; }
    if (at.protocol !== 'https:' || !COVER_HOSTS.test(at.hostname)) return false;   // 不是平台图床的地址：不代取
    const key = /(douyinpic|cdninstagram)\.com$|fbcdn\.net$/.test(at.hostname) ? u.split('?')[0] : u, file = path.join(coverDir, `${createHash('sha1').update(key).digest('hex')}.img`);
    try { return await readFile(file); } catch { /* 还没取过 */ }
    if (!coverJobs.has(file)) {
      coverJobs.set(file, (async () => {
        await mkdir(coverDir, { recursive: true });
        const args = ['-s', '-f', '-m', '20', '--proto', '=https', '--max-filesize', '8000000', '-o', `${file}.tmp`, '-A', COVER_AGENT, '--', at.href];
        const ok = await new Promise(done => execFile('curl', args, err => done(!err)));
        if (!ok) { await unlink(`${file}.tmp`).catch(() => {}); return null; }
        try { await renameRetry(`${file}.tmp`, file); return await readFile(file); } catch { await unlink(`${file}.tmp`).catch(() => {}); return null; }
      })().finally(() => coverJobs.delete(file)));
    }
    return coverJobs.get(file);
  }
  const imageType = image => (image[0] === 0xff ? 'image/jpeg' : image[0] === 0x89 ? 'image/png' : image.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : 'application/octet-stream');

  // 日历：视频按「同一个视频」对照表合成一条（各平台各什么时候发的都带上，按最早那个平台算哪天），没认过的单独一条；直播是直播记录里的每一场。
  // 定时发布的只要还没到时间的（到了时间还标着定时，是改期或删了，不显示）。
  // 日历里每个平台带上这五项数：页面用它们算这个平台的热度
  const METRIC_FIELDS = ['play', 'like', 'comment', 'share', 'collect'];
  const TITLE_FIRST = ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok', 'instagram'];   // 标题先用抖音、B站的（视频号常常不写标题）
  const COVER_FIRST = ['douyin', 'xiaohongshu', 'weixin', 'tiktok', 'instagram', 'bilibili', 'youtube'];   // 封面先用竖的，B站的是横的放最后
  async function posted(now = Date.now()) {
    const byId = new Map();
    for (const [p, m] of Object.entries(loadVideos())) if (PLATFORM_NAMES[p]) for (const v of Object.values(m)) if (!v.scheduled || v.at > now - 3600e3) byId.set(v.id, { ...v, p });
    const eventOf = vs => {
      vs.sort((a, b) => a.at - b.at);
      const named = TITLE_FIRST.map(p => vs.find(v => v.p === p && v.title)).find(Boolean) || vs[0];
      const pictured = COVER_FIRST.map(p => vs.find(v => v.p === p && v.cover)).find(Boolean);
      return { at: vs[0].at, scheduled: vs.every(v => v.scheduled), title: named.title || named.alt || '（无标题）', cover: pictured?.cover || '', platforms: vs.map(v => ({ p: v.p, at: v.at, scheduled: !!v.scheduled, ...Object.fromEntries(METRIC_FIELDS.map(f => [f, Number(v[f]) || 0])) })) };
    };
    const seen = new Set(), videos = [];
    for (const group of (await readGroups()).groups || []) {
      const vs = group.map(id => byId.get(id)).filter(Boolean);
      if (!vs.length) continue;
      for (const v of vs) seen.add(v.id);
      videos.push(eventOf(vs));
    }
    for (const v of byId.values()) if (!seen.has(v.id)) videos.push(eventOf([v]));
    return { videos };
  }
  // 日历：上面那些，加剪辑页「发布」排好还没定时的（剪辑部分给，planned 标着；平台编号换成这边的，视频号是 weixin），再带上直播。
  // 问不到剪辑部分就只少那几条
  async function calendar(now = Date.now()) {
    const { videos } = await posted(now);
    const zero = Object.fromEntries(METRIC_FIELDS.map(f => [f, 0]));
    for (const x of plans ? await Promise.resolve(plans(now)).catch(() => []) : []) {
      videos.push({ at: x.at, scheduled: true, planned: true, item: x.id, title: x.title, cover: '', platforms: x.platforms.map(p => ({ p: p === 'wechat' ? 'weixin' : p, at: x.times?.[p] || x.at, scheduled: true, ...zero })) });
    }
    return { videos, lives: lives ? await lives.list() : [] };
  }

  // 应用读完各平台的数送来：读数、视频和粉丝写进自媒体数据库，每个平台读到什么记一行日志；match 是 true 时再叫 Agent 认新视频（在后台，不等）。
  async function saveStats(stats, at = Date.now(), { match = true } = {}) {
    const recs = [], before = reads(), watched = [];
    stats = { ...stats };
    for (const [p, given] of Object.entries(stats)) {
      if (!PLATFORM_NAMES[p] || !given || typeof given !== 'object') continue;
      // 网页读到 0、上次却有不少粉丝：是页面没出全，不是真掉光了
      const had = (before[p] || []).filter(x => !x.error && x.fans != null).at(-1)?.fans || 0;
      const snap = stats[p] = given.fans === 0 && given.via !== 'api' && had >= FANS_LOST ? { ...given, fans: null, error: '粉丝数读到的是 0，和上次对不上（页面可能没出全）' } : given;
      const { videos, full, ...rest } = snap;
      watched.push([p, snap]);
      recs.push(platformReadRecord(p, { ...rest, ...(Array.isArray(videos) ? { videoCount: videos.length } : {}) }, at, account));
      recs.push({
        record_type: 'source_run',
        source: p === 'weixin' ? 'wechat' : p,
        account_key: account,
        stream: 'stats',
        started_at: new Date(at).toISOString(),
        finished_at: new Date(at).toISOString(),
        status: snap.login === false ? 'auth_failed' : (snap.error || snap.videosError) ? 'partial' : 'success',
        fetched_count: Array.isArray(videos) ? videos.length : 0,
        error_kind: snap.login === false ? 'auth' : (snap.error || snap.videosError) ? 'read_error' : null,
        error_message: snap.error || snap.videosError || null,
      });
      log(`读数：${PLATFORM_NAMES[p]}${snap.login === false ? '登录失效了' : snap.fans != null ? `粉丝 ${snap.fans}` : `没读到粉丝（${String(snap.error || '').slice(0, 120)}）`}${Array.isArray(videos) ? `，作品 ${videos.length} 条` : ''}${snap.videosError ? `，作品没读到（${String(snap.videosError).slice(0, 120)}）` : ''}`);
    }
    await ingest([...recs, ...toRecords(stats, at, { account })], { db });
    // 视频不见了、没过审的提醒单独存：存不上也不耽误上面的读数
    try {
      const states = watched.map(([p, snap]) => [p, watchVideos(p, snap, at, readState({ db, namespace: WATCH, key: p, fallback: null }))]).filter(([, s]) => s);
      await ingest(states.map(([p, s]) => stateRecord(WATCH, p, s)), { db });
    } catch (e) { log(`视频有没有被下架这次没记上：${e.message}`); }
    if (match) void matchVideos().catch(() => {});
  }
  // 给页面的：每个平台最新的一次读数（这次没读到粉丝——跳了登录页、页面改版——就沿用上一次读到的，旧数据不丢），带上库里这个平台的全部视频；对照表。
  async function readStats() {
    const all = reads(), videos = loadVideos(), groups = await readGroups(), latest = {};
    for (const p of Object.keys(PLATFORM_NAMES)) {
      const list = all[p] || [], last = list.at(-1), good = list.filter(x => !x.error && x.fans != null).at(-1);
      const snap = last && last.fans == null && good ? { ...good, at: last.at } : last;
      if (snap || videos[p]) latest[p] = { ...snap, videos: Object.values(videos[p] || {}) };
    }
    return { latest, groups: groups.groups || [], judged: groups.judged || [], match: { at: groups.at || 0, error: groups.error || '', running: !!matching } };
  }
  // 读数出的问题（顶栏的警告用）：只看最近一轮读数里读过的平台，关掉不读的平台不报。
  // 最近一轮还在读（开始不到 ROUND_MS）时，还没轮到的平台看它上一轮的，免得读到一半它的警告先不见了。
  // - 跳到了登录页（应用已经重开读过第二次）：登录失效
  // - 官方接口说授权失效：重新授权
  // - 别的原因连着两次没读到：读不到数（只一次不报，下回多半就好了）
  // - 视频不见了、没过审、有地区不能看（video-watch.mjs），一条视频一条
  // - 定时读数开着、最近一轮读数比两个间隔还早（应用没开，或者读数卡住了）：好久没读到数
  async function problems(base = '', now = Date.now()) {
    const all = reads(), out = [];
    const ats = [...new Set(Object.values(all).flatMap(list => list.map(x => x.at)))].sort((a, b) => b - a), round = ats[0] || 0;
    const counted = new Set([round, ...(now - round < ROUND_MS && ats[1] ? [ats[1]] : [])]);
    const hours = await Promise.resolve(collectHours()).catch(() => 0);
    if (round && hours > 0 && now - round > 2 * hours * 3600e3) {
      const ago = Math.floor((now - round) / 3600e3);
      out.push({ id: 'collect:stale', platform: '', name: '', kind: 'stale', title: `${ago} 小时没读到各平台的数了`, what: `定时读数是每 ${hours} 小时一次，最近一次读到是 ${ago} 小时前。CatBox 应用没开着就读不了；开着也没读到，看 CatBox「任务」页里「抓各平台数据」最近几次的记录。`, fix: '开着 CatBox，到「数据」页点「刷新数据」；还读不到就让 Agent 看那条定时任务的记录和应用的 app.log。', at: round, since: round });
    }
    for (const [p, name] of Object.entries(PLATFORM_NAMES)) {
      const list = all[p] || [], last = list.at(-1);
      if (!last || !counted.has(last.at)) continue;
      if (p === 'weixin') continue; // 视频号读不到时保留旧数据，不在数据页报错
      const since = list.filter(x => !x.error && x.login !== false && x.fans != null).at(-1)?.at || 0;
      const one = (kind, title, what, fix, more = {}) => out.push({ id: `${p}:${kind}`, platform: p, name, kind, title, what, fix, at: last.at, since, ...more });
      if (last.login === false) one('login', `${name}登录失效了`, `刷新数据时${name}后台跳到了登录页，这次没读到新数据，页面上还是上一次读到的。`, `打开${name}后台重新登录，登好以后回到列表点「刷新数据」。`, { action: 'open' });
      else if (last.via === 'api' && last.error && /授权/.test(last.error)) one('auth', `${name}授权失效了`, `用官方接口读${name}的数据被拒绝了（${last.error.replace(/^.*授权失效了[:：]\s*/, '')}）。`, usesCatboxConnections() ? `打开下面的地址进入 CatBox「设置 › 连接」${p === 'instagram' ? '重新粘贴一把钥匙' : '重新授权'}，再回到列表点「刷新数据」。` : p === 'instagram' ? '打开下面的地址，重新贴一把 Instagram 钥匙，然后回到列表点「刷新数据」。' : `在主浏览器里打开下面的地址，在授权页上点「允许」，然后回到列表点「刷新数据」。`, { action: 'copy', url: `${base}/api/${p}/auth` });
      else if (last.error && last.fans == null) {
        let n = 0; for (let i = list.length - 1; i >= 0 && list[i].error && list[i].fans == null && list[i].login !== false; i--) n++;
        if (n >= 2) one('read', `${name}的数据读不到`, `连着 ${n} 次没读到（${String(last.error).slice(0, 120)}），页面上还是上一次读到的。`, last.via === 'api' ? `过一会儿再点「刷新数据」；还读不到就让 Agent 查接口。` : `打开${name}后台看页面是不是正常；正常就回到列表点「刷新数据」，还读不到多半是后台改版了，让 Agent 修读数脚本。`, last.via === 'api' ? {} : { action: 'open' });
      }
      const watch = readState({ db, namespace: WATCH, key: p, fallback: null });
      for (const [id, x] of Object.entries(watch?.flags || {})) {
        if (x.quiet) continue;
        // YouTube 走接口时没有内嵌的后台（谷歌不让在里面登录），Instagram 没有后台页
        const go = last.via !== 'api' ? { action: 'open' } : p === 'youtube' ? { action: 'copy', url: 'https://studio.youtube.com/' } : {};
        out.push({ id: `${p}:video-${id.slice(p.length + 1)}`, platform: p, name, kind: x.kind, ...videoProblem(name, x), at: x.at, since: x.at, ...go });
      }
    }
    // 用户点了「已解决」的不再报，直到这条问题又出了一回（at 变了）
    const gone = dismissed();
    return out.filter(x => !(gone[x.id] >= (x.at || 0)));
  }
  const dismissed = () => { try { return readState({ db, namespace: 'problems', key: 'dismissed', fallback: {} }) || {}; } catch { return {}; } };
  // 一条一条排着写，免得同时点两条，后写的盖掉先写的
  let dismissing = Promise.resolve();
  function dismiss(id, at) {
    const work = dismissing.then(() => ingest([stateRecord('problems', 'dismissed', { ...dismissed(), [id]: at })], { db }));
    dismissing = work.catch(() => {});
    return work;
  }
  // 认视频认到哪了（页面那个小指示用，很轻）
  async function matchStatus() {
    const groups = await readGroups(), judged = new Set(groups.judged || []), ids = Object.values(loadVideos()).flatMap(m => Object.keys(m));
    return { running: !!matching, judged: progress ? progress.judged : ids.filter(id => judged.has(id)).length, total: progress ? progress.total : ids.length, error: groups.error || '', at: groups.at || 0, agent: await agentName() };
  }

  async function handle({ req, res, url, send, body }) {
    const route = `${req.method} ${url.pathname}`;
    const reply = (status, value) => { send(status, value); return true; };
    // 没写进数据库：原因（python、SQLite 的英文原文）记日志，只回一句
    const unsaved = e => { console.error('[写数据库没成]', url.pathname, e.message); return reply(500, { error: '写数据库没成' }); };
    switch (route) {
      case 'GET /api/accounts/cover': {
        const image = await cover(String(url.searchParams.get('u') || ''));
        if (image === false) return reply(400, { error: '不是平台的封面地址' });
        if (!image) return reply(404, { error: '取不到这张封面' });
        res.writeHead(200, { 'Content-Type': imageType(image), 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' });
        res.end(image);
        return true;
      }
      case 'GET /api/calendar': return reply(200, await calendar());
      case 'GET /api/accounts/match': return reply(200, await matchStatus());
      case 'POST /api/accounts/match': return reply(200, await matchVideos(!!(await body()).force));
      case 'GET /api/accounts/stats': return reply(200, await readStats());
      case 'GET /api/problems': return reply(200, { problems: await problems(`http://${req.headers.host || `127.0.0.1:${svcPort(4319)}`}`) });
      case 'POST /api/problems/dismiss': {
        const b = await body(), id = String(b.id || ''), at = Number(b.at);
        if (!/^[\w-]+:[\w-]+$/.test(id) || !Number.isFinite(at)) return reply(400, { error: '哪一条、哪一回没说清' });
        try { await dismiss(id, at); } catch (e) { return unsaved(e); }
        return reply(200, { ok: true });
      }
      // 应用一个平台读完交一次（partial: true，只存这一个），一轮读完再交一次（不带 partial：再问官方接口的平台、认新视频）；
      // at 是这一轮开始的时刻，一轮的读数记同一个时刻（problems 按它认最近一轮），不给或者不像样就用现在
      case 'POST /api/accounts/stats': {
        const b = await body(), stats = { ...(b.stats || {}) }, now = Date.now();
        const at = Number.isFinite(b.at) && b.at <= now && b.at > now - 6 * 3600e3 ? b.at : now;
        // 授权过的官方接口平台由交齐那次去问：一个一个交时应用从网页读到的这些平台不收（同一轮同一时刻只记得下一条）
        for (const [p, api] of Object.entries(apis)) {
          if (!(await api.status().catch(() => ({}))).authorized) continue;
          if (b.partial) { delete stats[p]; continue; }
          try { stats[p] = await api.collect(); } catch (e) { stats[p] = { error: e.message.slice(0, 200), via: 'api' }; }
        }
        try { await saveStats(stats, at, { match: !b.partial }); } catch (e) { return unsaved(e); }
        if (!b.partial) log('读数：这一轮交齐了');
        return reply(200, { ok: true });
      }
      default: return false;
    }
  }
  return { matchVideos, handle, calendar, posted, readStats, saveStats, problems, dismiss };
}
