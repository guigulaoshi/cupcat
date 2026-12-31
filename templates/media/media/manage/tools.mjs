// 后台的「文件」：这台电脑上为剪辑、直播下载的工具和模型、缓存、视频项目和自媒体自己的数据，各占多少地方。
// 只读、只统计，不删不改。清单在下面写死（在哪、叫什么、干什么用的）；没有的不列。
// 五个标签：剪辑工具、其他工具、缓存（删了也没事，下次自动再生成）、视频数据（每支视频一行）、哈基杯数据。
// 数大小要走一遍目录，所以事先数好存在运行目录的 tools-cache.json；服务一起来在后台数一遍，之后每 6 小时数一遍；打开设置直接给存好的，点「重新数」才当场数。
import { readdir, realpath, stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVideoRecords } from '../common/db.mjs';
import { readJson, writeJson } from '../platform/agent/jsonfile.mjs';
import { sizeOf } from '../common/disk.mjs';
import { secretsDir } from '../common/paths.mjs';
import { usesCatboxConnections } from '../common/catbox-connections.mjs';
import { catboxRoot, toolPath } from '../../../vibecut/engine/tools/tool-dirs.mjs';

// 模型：认得的写上谁在用。ggml 由 whisper.cpp 跑；.pt 是 Python 版 Whisper，只有音乐视频认歌词用 base
const FILE_USE = [
  [/^base\.pt$/, () => '音乐视频认歌词'],
  [/^(tiny|small|medium|large[\w.-]*)\.pt$/, () => '没在用'],
  [/^ggml-.*\.bin$/, () => '核字幕；直播转写的备用'],
  [/^silero/, () => '找人声（剪辑切句）'],
];
const fileUse = n => { for (const [re, f] of FILE_USE) if (re.test(n)) return f(n); return ''; };
// Homebrew 装的命令行工具，归哪个标签（whisper-cpp 只是指向 whisper.cpp 的软链，不另列）
const BREW = {
  ffmpeg: ['剪辑工具', '视频音频处理'], 'ffmpeg-full': ['剪辑工具', '视频音频处理（全功能版）'], 'yt-dlp': ['剪辑工具', '下载网上的视频'],
  'whisper.cpp': ['其他工具', '跑 whisper 模型'], mediamtx: ['其他工具', '推流转发'],
};
// OBS 自己录的直播（文件名是开始录的时间）
const OBS_FILE = /^\d{4}-\d{2}-\d{2}[ _-]\d{2}-\d{2}-\d{2}\.(mov|mkv|mp4|flv)$/i;

const exists = p => stat(p).then(() => true, () => false);
const mtime = p => stat(p).then(s => Math.round(s.mtimeMs), () => 0);
const list = p => readdir(p).then(n => n.filter(x => !x.startsWith('.')), () => []);

// 回 { sides, groups: [{ side, name, items: [{ name, use, path, size, at, keep? }] }] }；sides 五个都在，没东西的标签也列（大小 0）
export const SIDES = ['剪辑工具', '其他工具', '缓存', '视频数据', '哈基杯数据'];
const VIBECUT_MODELS = fileURLToPath(new URL('../../../vibecut/engine/models.json', import.meta.url)), VIBECUT_PLUGINS = fileURLToPath(new URL('../../../vibecut/engine/plugins/', import.meta.url));
const KINDS = ['模型', '命令行工具', '程序', '剪辑', '哈基杯', '视频项目', '原本', '直播', '设置', '密钥', '素材', '没在用'];
// catbox：CatBox 总目录（'' 表示不在 CatBox）；剪辑的工具和模型在 CatBox 里放总目录 tools/<名>/，不在放 repo 的旧目录（规则见 vibecut 的 tool-dirs.mjs）
// home、brewRoot：用户目录和 Homebrew 装东西的地方，测试指到临时目录
export async function scanTools({ repo, skill, runtime, recordDir, liveModel, home = homedir(), brewRoot = '/opt/homebrew/Cellar', obsDir = path.join(home, 'Movies'), db, secrets = secretsDir(), catbox = catboxRoot() }) {
  const h = p => path.join(home, p);
  const groups = [];
  const push = (side, kind, item) => { let g = groups.find(x => x.side === side && x.name === kind); if (!g) groups.push(g = { side, name: kind, items: [] }); g.items.push(item); };
  const add = async (side, kind, name, use, p, keep) => { if (await exists(p)) push(side, kind, { name, use, path: p, size: await sizeOf(p), at: await mtime(p), ...(keep ? { keep } : {}) }); };
  const local = path.join(repo, '.local');
  const T = rel => toolPath(rel, { root: catbox, workspaces: [repo] }), R = f => path.join(runtime, f), S = f => path.join(secrets, f), L = f => path.join(local, f), app = f => path.join(home, 'Library', 'Application Support', f);

  // —— 剪辑工具 ——
  for (const f of await list(h('.cache/whisper'))) await add('剪辑工具', '模型', f, fileUse(f), h(`.cache/whisper/${f}`));
  for (const f of await list(T('silero-vad'))) if (f !== 'tool.json') await add('剪辑工具', '模型', f, fileUse(f), path.join(T('silero-vad'), f));
  await add('剪辑工具', '模型', 'BiRefNet-portrait', '人像抠像', T('birefnet-portrait'));
  await add('剪辑工具', '模型', 'ClearVoice（MossFormer2）', '户外风声大时的降噪', T('clearvoice'));
  await add('剪辑工具', '模型', 'DeepFilterNet3', '口播降噪（平常用这个）', T('deepfilternet3'));
  await add('剪辑工具', '模型', 'FunASR', '直播转写、剪辑逐字转写', T('funasr'));
  await add('剪辑工具', '模型', 'Fish Speech S2', '语音合成', T('fish-s2'));
  await add('剪辑工具', '程序', 'Codex（剪辑专用）', '剪辑里生图、改图', L('ai-cut/tools'));
  await add('剪辑工具', '程序', '视频特效环境', '抠像、特效', L('video-fx'));
  await add('剪辑工具', '程序', '剪辑的 OTIO 检查环境', '测试里用官方 OpenTimelineIO 读回剪辑的工程', L('vibecut/otio-venv'));
  // 剪辑插件要的模型（engine/models.json，写 tool 的照工具目录找，写 path 的从仓库根算起）：上面没登记到的补上，写明哪几个插件用
  const users = new Map();
  for (const d of await list(VIBECUT_PLUGINS)) {
    const m = await readJson(path.join(VIBECUT_PLUGINS, d, 'plugin.json'), null);
    for (const id of Array.isArray(m?.models) ? m.models : []) users.set(id, [...(users.get(id) || []), m.name || d]);
  }
  for (const m of (await readJson(VIBECUT_MODELS, [])) || []) {
    const p = m.tool ? T(m.tool) : path.join(repo, m.path || '');
    if (!(m.tool || m.path) || groups.some(g => g.items.some(i => p === i.path || p.startsWith(i.path + path.sep)))) continue;
    await add('剪辑工具', '模型', m.name || m.id, `剪辑${(users.get(m.id) || []).map(x => `「${x}」`).join('')}`, p);
  }

  // —— 其他工具 ——
  // 直播转写的模型：服务实际用的那个所在目录
  const liveModels = liveModel ? path.dirname(liveModel) : R('models');
  for (const f of await list(liveModels)) await add('其他工具', '模型', f, fileUse(f), path.join(liveModels, f));
  await add('其他工具', '程序', '直播抠像器', '直播 RVM 抠像的 Python 环境和模型', R('matting'));
  for (const [name, [side, use]] of Object.entries(BREW)) await add(side, '命令行工具', name, use, path.join(brewRoot, name));

  // —— 缓存：删了也没事，下次用到自动再生成，只是慢一点 ——
  await add('缓存', '剪辑', '剪辑缓存', '剪辑预览、抽帧', L('ai-cut/cache'));
  await add('缓存', '剪辑', '剪辑缩略图', '剪辑页左栏', R('edit-thumbs'));
  await add('缓存', '哈基杯', '直播现场', '最近的评论、发言、礼物，重启后接着显示', R('studio-session.json'));
  await add('缓存', '哈基杯', '视频封面', '平台封面代取', R('covers'));
  await add('缓存', '哈基杯', '朗读', '朗读的语音', R('tts'));
  await add('缓存', '哈基杯', '字形', '直播字幕雨的字', R('glyphs'));
  await add('缓存', '哈基杯', '占用空间', '这一页数好的大小', R('tools-cache.json'));
  // 应用里网页的数据（CatBox 应用的 Partitions/logins）：登录只是 Cookie 和网页存的那点；大头是网页缓存，删了再打开网页会自己重下
  {
    const part = app('CatBox/Partitions/logins'), WEB_CACHE = ['Cache', 'Code Cache', 'GPUCache', 'DawnWebGPUCache', 'DawnGraphiteCache', 'Service Worker', 'Shared Dictionary'];
    let cache = 0, login = 0, at = 0;
    for (const n of await list(part)) { const n2 = await sizeOf(path.join(part, n)); if (WEB_CACHE.includes(n)) cache += n2; else login += n2; at = Math.max(at, await mtime(path.join(part, n))); }
    if (cache) push('缓存', '哈基杯', { name: '应用里的网页缓存', use: '平台网页的图片、脚本', path: part, size: cache, at });
    if (login) push('哈基杯数据', '密钥', { name: '平台登录', use: '应用里各平台的登录（Cookie 和网页存的数据）', keep: '只在本机', path: part, size: login, at });
  }

  // —— 视频数据：videos/ 下每支视频一行（原片、工程、成片、草稿），直播录像也在这一栏；各项目 project/.cache 是剪辑中间渲染，算缓存 ——
  {
    const root = path.join(repo, 'videos'), backedUp = new Map();
    // 备份到了哪：库里的备份记录（work_log，kind = backup）
    for (const r of db ? readVideoRecords({ db, kind: 'backup' }) : []) { if (!backedUp.has(r.project)) backedUp.set(r.project, new Set()); backedUp.get(r.project).add(r.target); }
    let cache = 0, cacheAt = 0;
    for (const name of await list(root)) {
      const dir = path.join(root, name);
      if (dir === recordDir || name === '直播录像' || !(await stat(dir).then(x => x.isDirectory(), () => false))) continue;
      let size = 0, at = 0;
      const parts = [];
      for (const part of await list(dir)) {
        const p = path.join(dir, part);
        if (part === 'project') {
          for (const q of await readdir(p).catch(() => [])) {
            const n = await sizeOf(path.join(p, q)), t = await mtime(path.join(p, q));
            if (q === '.cache') { cache += n; cacheAt = Math.max(cacheAt, t); } else { size += n; at = Math.max(at, t); }
          }
          parts.push('工程');
          continue;
        }
        size += await sizeOf(p); at = Math.max(at, await mtime(p));
        parts.push({ sources: '原片', drafts: '草稿', final: '成片', assets: '素材' }[part] || '其他');
      }
      const chat = await readFile(path.join(dir, '.catbox', 'chat.json'), 'utf8').then(JSON.parse).catch(() => null);
      const keep = [name, chat?.name].some(x => backedUp.get(x)?.has('photos') || backedUp.get(x)?.has('drive')) ? '视频已云端备份，其余随快照' : '视频只在本机，其余随快照';
      push('视频数据', '视频项目', { name, use: ['原片', '工程', '素材', '草稿', '成片', '其他'].filter(x => parts.includes(x)).join('、'), keep, path: dir, size, at });
    }
    if (cache) push('缓存', '剪辑', { name: '剪辑渲染缓存', use: '各项目 project/.cache', path: root, size: cache, at: cacheAt });
  }

  // —— 哈基杯数据：应用读写的文件；keep 是这份东西还有哪里有（数据库、Drive、Git，或者只在本机） ——
  const dep = (kind, name, use, keep, p) => add('哈基杯数据', kind, name, use, p, keep);
  if (db) {
    let size = 0; for (const x of ['', '-wal', '-shm']) size += await sizeOf(`${db}${x}`);
    if (size) push('哈基杯数据', '原本', { name: '哈基杯数据库', use: '视频、读数、对照表、评论私信、直播、发布和备份记录、新开的项目、设置', keep: usesCatboxConnections() ? '随 CatBox 每小时快照' : '只在本机', path: db, size, at: await mtime(db) });
  }
  if (recordDir) await add('视频数据', '直播', '直播录像', '自媒体录的直播', recordDir, '只在本机');
  const obs = [];
  for (const f of await list(obsDir)) if (OBS_FILE.test(f)) obs.push(path.join(obsDir, f));
  if (obs.length) {
    let size = 0, at = 0;
    for (const f of obs) { size += await sizeOf(f); at = Math.max(at, await mtime(f)); }
    push('视频数据', '直播', { name: `OBS 录的直播（${obs.length} 个）`, use: '直播录像', keep: '只在本机', path: obsDir, size, at });
  }
  await dep('设置', '换 Agent 的交接', '换对话 Agent 时整理出来的各个对话，新 Agent 开头读一遍', '只在本机', R('agent-handoff'));
  await dep('密钥', '推流码', '各平台的推流码，转推进程的记录', '只在本机', S('push'));
  await dep('密钥', 'YouTube 授权', '', '只在本机', S('youtube-token.json'));
  await dep('密钥', 'Instagram 授权', '', '只在本机', S('instagram-token.json'));
  await dep('密钥', '平板钥匙', '', '只在本机', S('tablet-key'));
  await dep('密钥', '手机钥匙和证书', '', '只在本机', S('phone-key'));
  await dep('密钥', 'Agent 操作网页的口令', '', '每次开 CatBox 应用重写', app('CatBox/chats/media/control.json'));
  // 直播特效的固定素材（背景、场景、纸偶、平台标志、滤镜格子图）在仓库 assets/ 里，是代码的一部分，不列。DJ 台的图用过就删，只留正在屏上的
  await add('缓存', '哈基杯', 'DJ 台的图', '正在屏上的那一张，换下、撤下就删', R('dj'));

  for (const g of groups) g.items.sort((a, b) => b.size - a.size);
  return groups.sort((a, b) => SIDES.indexOf(a.side) - SIDES.indexOf(b.side) || KINDS.indexOf(a.name) - KINDS.indexOf(b.name));
}

export function createTools({ repo, skill, runtime, recordDir, liveModel, db, file = runtime && path.join(runtime, 'tools-cache.json'), every = 6 * 3600e3, now = () => Date.now(), scan = scanTools }) {
  let last = null, running = null, loaded = null;
  // 存好的那份：先从文件读一次
  const load = () => (loaded ||= (file ? readJson(file, null) : Promise.resolve(null)).then(v => { if (v?.groups && !last && v.sides) last = v; }, () => {}));
  function count() {
    running ||= scan({ repo, skill, runtime, recordDir, liveModel, db })
      .then(async groups => { last = { at: now(), sides: SIDES, groups }; if (file) await writeJson(file, last).catch(() => {}); return last; })
      .finally(() => { running = null; });
    return running;
  }
  // fresh：当场重数、等数完；不然有存好的就直接给（太旧了顺便在后台再数一遍），一份都没有才等着数
  async function get(fresh = false) {
    await load();
    if (fresh || !last) return count();
    if (now() - last.at > every) count().catch(() => {});
    return last;
  }
  // 服务起来以后：后台数一遍，之后定时数
  function start() {
    // 每次启动都重数一遍：换了版本，文件页上的条目可能变了
    load().then(() => count().catch(() => {}));
    const timer = setInterval(() => count().catch(() => {}), every); timer.unref?.();
  }
  async function handle({ req, url, send }) {
    if (url.pathname !== '/api/tools' || req.method !== 'GET') return false;
    try { send(200, await get(url.searchParams.get('fresh') === '1')); } catch (e) { send(500, { error: e.message }); }
    return true;
  }
  return { handle, get, start };
}
