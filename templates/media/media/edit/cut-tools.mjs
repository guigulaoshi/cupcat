// 手机「剪辑」页的「素材」和「导出」：
//   素材清单：这一版工程素材表里的素材（派生出来的不单列），标出时间轴上用没用、在不在项目目录里（在的给地址能看）；
//   加素材：手机传进 sources/ 的文件（/api/edit/upload）加进这条视频每一版工程的素材表，不放进时间轴（剪辑命令行的 addMedia，只在写工程那一下占锁）；
//   导出：跟 Agent 交付同一条剪辑命令（cli.mjs deliver）：从这一版导到 final/<项目名>[-<版本名>].mp4，逐项检查全过才换上，进度从命令行读。
//   失败时给原因编号 why（loudness 没定响度、loud 响度没达到、changed 导的时候工程改了、interrupted 导到一半服务停了、failed 别的），页面照编号说话，原文只进日志。
// 成片里记的工程版本等于工程现在的版本、帧数也对得上才算导好了，手机直接下载；工程又改过、或成片没有版本标记（拷进来的、另外处理过的）都算过期，要重新导。
import { spawn } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { rootOf } from '../../../vibecut/engine/core/model.mjs';
import { usedRange } from '../../../vibecut/engine/core/decor.mjs';
import { idsOf, realFile, steadyFrom, usedIds, usersOf } from '../../../vibecut/engine/in-use.mjs';
import { notesOf } from '../../../vibecut/engine/tools/notes.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { edit, hold, LockedError, lockState, revOf } from '../../../vibecut/engine/store.mjs';
import { finalPath, preflightAudio, readFinal, whole } from '../../../vibecut/engine/tools/deliver.mjs';
import { CAPTIONS_OFF } from '../../../vibecut/engine/tools/captions.mjs';
import { fileOf, killTree } from '../lib/portable.mjs';
import { kindInside, secondsInside } from './edit-files.mjs';
import { signOf, sized, sampled, wholeOf } from './same.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CUT_CLI = path.resolve(here, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs');
const IMAGES = /\.(png|jpe?g|webp|gif|bmp|heic)$/i;
const VIDEOS = /\.(mp4|mov|m4v|webm|mkv)$/i;
const AUDIOS = /\.(m4a|mp3|wav|aac|ogg|opus|flac)$/i;
const SOURCE_MEDIA = /\.(mp4|mov|m4v|webm|mkv|m4a|mp3|wav|aac|ogg|opus|flac|png|jpe?g|webp|gif|bmp|heic)$/i;
const kindOf = name => (IMAGES.test(name) ? 'image' : VIDEOS.test(name) ? 'video' : AUDIOS.test(name) ? 'audio' : 'other');
const localPath = fileOf;

export function createCutTools({ dirFor, versions, node = process.execPath, cli = CUT_CLI, addMedia = null, preflight = preflightAudio, sendToChat = null, chatBusy = async () => false, smalls = null, titles = null, maxAutoFix = 2, fixPollMs = 3000, fixSettleMs = 30000, fixTimeoutMs = 10 * 60 * 1000, log = () => {} }) {
  const pick = (vs, variant) => vs.find(x => x.id === variant) || vs.find(x => x.id === '') || vs[0];
  const fileUrl = (id, rel, info = null) => {
    const v = info ? `${Math.round(info.mtimeMs)}-${info.size}` : '';
    return `/edit/cut/file/${encodeURIComponent(id)}/${rel.split(/[\\/]/).map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
  };

  // 这一版的素材清单：合并已有工程的素材表与 sources/ 目录里的媒体文件（尚未建工程的新项目也能直接看到刚上传的素材和录音）
  const media = async (id, variant = '') => (await gather(id, variant))?.out || null;
  // files 是素材编号 → 文件；p 是这一版的工程（还没有的是 null）
  async function gather(id, variant) {
    const where = await dirFor(id);
    if (!where) return null;
    const v = pick(await versions(id), variant);
    let p = null;
    const home = path.resolve(where.dir), files = new Map(), out = [], videos = [], seen = new Set(), noted = new Map(), came = new Map();   // came：什么时候传进来的
    const cameAt = s => s?.birthtimeMs || s?.mtimeMs || 0;
    // 在不在项目里按解开软链以后的位置算，跟送文件的（edit-cut.mjs 的 inProject）同一个说法：不在的手机上放不了，标 outside
    const homeReal = await realpath(home).catch(() => home);
    const place = async f => {
      const real = await realpath(f).catch(() => null), rel = real?.startsWith(homeReal + path.sep) ? path.relative(homeReal, real) : '';
      return { real, rel, served: !!rel && !rel.split(path.sep).some(x => x.startsWith('.')) };
    };
    if (v) {
      p = fromOtio(JSON.parse(await readFile(v.file, 'utf8')));
      const used = usedIds(p);   // 用着的是防抖过的、降噪过的，也算原片用上了
      for (const [k, m] of Object.entries(p.media)) {
        if (!m || m.from || m.graphic || steadyFrom(p, k)) continue;   // HTML 动画在工程里管，手机的素材页不列；防抖过的归在原片名下
        let f = localPath(m.url);
        const { real, rel, served } = f ? await place(f) : {};
        if (f) { seen.add(path.resolve(f)); if (real) seen.add(real); }
        if (rel && path.relative(home, f).startsWith('..')) f = path.join(home, rel);   // 项目目录本身经过软链：换成从项目目录算的写法
        const info = f ? await stat(f).then(s => (s.isFile() ? s : null), () => null) : null;
        if (info) files.set(k, f);
        out.push({
          id: k, name: m.name || (f ? path.basename(f) : k),
          kind: IMAGES.test(f || m.name || '') ? 'image' : m.video ? 'video' : m.audio ? 'audio' : 'other',
          duration: (Number(m.duration) || 0) / p.fps, used: used.has(k), missing: !info,
          ...(served && info ? { url: fileUrl(id, rel, info) } : info && !rel ? { outside: true } : {}),
        });
        came.set(k, cameAt(info));
        if (info && m.video && m.duration > 0 && !IMAGES.test(f)) videos.push([out.at(-1), f]);
      }
    }
    // 补入 sources/ 目录里尚未写入工程素材表的媒体文件（例如刚上传的录音或新项目尚未创建 剪辑.otio 时的素材）
    const srcDir = path.join(home, 'sources');
    for (const n of await readdir(srcDir).catch(() => [])) {
      if (n.startsWith('.') || n.endsWith('.lock') || !SOURCE_MEDIA.test(n)) continue;
      const f = path.join(srcDir, n);
      if (seen.has(path.resolve(f))) continue;
      const { real, rel } = await place(f);
      if (!real || seen.has(real)) continue;
      // 指到项目外面的只列名字，不读它
      if (!rel) { out.push({ id: `source:${n}`, name: path.parse(n).name, kind: kindOf(n), duration: 0, used: false, missing: false, outside: true }); came.set(`source:${n}`, cameAt(await lstat(f).catch(() => null))); continue; }
      const info = await stat(real).then(s => (s.isFile() ? s : null), () => null);
      if (!info) continue;
      const kind = await kindInside(real, n, info);
      out.push({
        id: `source:${n}`,
        name: path.parse(n).name,
        kind,
        duration: ['video', 'audio'].includes(kind) ? await secondsInside(real, info) : 0,
        used: false,
        missing: false,
        url: fileUrl(id, `sources/${n}`, info),
      });
      const at = path.join(home, rel);   // 从项目目录算的写法：项目目录经过软链时，素材分析也对得上
      files.set(`source:${n}`, at); came.set(`source:${n}`, cameAt(info));
      if (kind === 'video') videos.push([out.at(-1), at]);
    }
    // 手机上放的小版本：做好的给地址，没有的后台排上
    if (smalls) for (const [x, f] of videos) if (!x.outside) {
      const info = await stat(f).catch(() => null), name = info && await smalls.of(home, f, info).catch(() => '');
      if (name) x.small = `/edit/cut/small/${encodeURIComponent(id)}/${name}`;
    }
    // AI 看过、写下拍了什么的（素材分析.json）：手机上只给这一句，别的是 Agent 自己剪的时候用的
    const notes = await notesOf(home);
    for (const x of out) { const f = files.get(x.id), note = f && ['video', 'image'].includes(x.kind) ? await notes(f) : null; if (note) noted.set(x.id, { summary: note.summary, ...(note.old ? { old: true } : {}) }); }
    // 说内容的短名字（titles.mjs）：起好的带上，没有的后台排上，先标着正在起
    const called = titles && await titles.open(home);
    if (called) for (const x of out) { const f = files.get(x.id), info = f && ['video', 'image'].includes(x.kind) ? await stat(f).catch(() => null) : null; if (info) Object.assign(x, called(f, info.size, x.kind, x.duration)); }
    // 新传进来的在最上面，不分种类、用没用上；文件不在了的在最后
    out.sort((a, b) => came.get(b.id) - came.get(a.id) || b.name.localeCompare(a.name, 'zh', { numeric: true }));
    return { out, files, p, home, where, noted };
  }
  // 「详情」：一条素材。note 是 AI 看过写下的那句拍了什么（没看过是 null）；used 是片子里用了哪几秒、放在成片第几秒
  async function detail(id, variant, mediaId) {
    const got = await gather(id, variant);
    return got ? detailOf(got, mediaId) : null;
  }
  // 全部素材的「详情」一次给齐：手机打开页面就同步过去，点开不用等。rev 跟 have 一样（没变过）的只回 same
  async function details(id, variant, have = '') {
    const got = await gather(id, variant);
    if (!got) return null;
    const list = await Promise.all(got.out.map(async m => await detailOf(got, m.id) || m)), rev = createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 16);
    return rev === have ? { rev, same: true } : { rev, media: list };
  }
  async function detailOf(got, mediaId) {
    const m = got.out.find(x => x.id === mediaId), f = got.files.get(mediaId);
    if (!m || !f) return null;
    const { p } = got, used = [];
    if (p) for (const t of p.tracks) if ((t.type === 'video' || t.type === 'audio') && !t.hidden && !(t.type === 'audio' && t.muted)) for (const c of t.items) {
      if (!c.enabled) continue;
      const hitMedia = c.media && (rootOf(p, c.media) === mediaId || steadyFrom(p, rootOf(p, c.media)) === mediaId);
      const hitSound = c.props?.sound && (rootOf(p, c.props.sound) === mediaId || steadyFrom(p, rootOf(p, c.props.sound)) === mediaId);
      if (!hitMedia && !hitSound) continue;
      const refId = hitMedia ? c.media : c.props.sound, root = rootOf(p, refId), s = steadyFrom(p, root);
      const at = s ? p.media[root].was?.in : 0, [a, b] = usedRange(p, c);
      used.push({ at: c.start / p.fps, long: c.duration / p.fps, ...(at != null && m.duration ? { from: (a + at) / p.fps, to: (b + at) / p.fps } : {}), ...(s ? { steady: true } : {}) });
    }
    return { ...m, seconds: m.duration, inUse: m.used, used: used.sort((a, b) => a.at - b.at), note: got.noted.get(mediaId) || null };
  }
  const relOf = (home, f) => path.relative(home, f).split(path.sep).join('/');

  const register = async (v, files) => (addMedia || (await import('../../../vibecut/engine/tools/cli.mjs')).addMedia)(v.file, files, { who: 'agent' });
  // 每个文件还有哪几版的素材表里没有它
  async function lacking(vs, files) {
    const out = new Map(files.map(f => [f, []]));
    for (const v of vs) { const p = fromOtio(JSON.parse(await readFile(v.file, 'utf8'))); for (const f of files) if (!(await idsOf(p, await realFile(f))).length) out.get(f).push(v); }
    return out;
  }
  // 手机要导入的这个文件（大小、摘要）项目里有没有一样的：先看 sources/，再看素材表里放在项目别处的。
  // 有就回 { name, at }：at 是从项目目录算的路径；哪一版的素材表里还没有，一并加上。没有回 null。大文件摘要对上、还没报整个文件的（whole），回 { check: true }：要手机再算一遍整个的
  async function same(id, { size, sign, whole = '' }) {
    const where = await dirFor(id, { exact: true });
    if (!where || !(size > 0) || !/^[a-f0-9]{64}$/.test(sign)) return null;
    const home = path.resolve(where.dir), homeReal = await realFile(home), vs = await versions(id, { exact: true }), like = await sized(path.join(home, 'sources'), size);
    for (const v of vs) {
      const p = await readFile(v.file, 'utf8').then(t => fromOtio(JSON.parse(t))).catch(() => null);
      for (const m of Object.values(p?.media || {})) {
        if (!m || m.from || m.graphic) continue;
        const f = await realFile(localPath(m.url)), rel = path.relative(homeReal, f), at = path.join(home, rel);
        if (!f.startsWith(homeReal + path.sep) || rel.split(path.sep).some(x => x.startsWith('.')) || like.includes(at)) continue;
        if (await stat(f).then(s => s.isFile() && s.size === size, () => false)) like.push(at);
      }
    }
    for (const f of like) {
      if (!SOURCE_MEDIA.test(f) || await signOf(f).catch(() => '') !== sign) continue;
      if (sampled(size)) { if (!whole) return { check: true }; if (await wholeOf(f).catch(() => '') !== whole) continue; }
      if (path.dirname(f) !== path.join(home, 'sources')) for (const v of (await lacking(vs, [f])).get(f)) await register(v, [f]);   // sources/ 里的由页面接着调 add
      return { name: path.basename(f), at: relOf(home, f) };
    }
    return null;
  }

  // 刚传上来的马上去起名字，排在最前面，不等它
  async function titleNew(home, files) {
    const called = titles && await titles.open(home, { first: true });
    if (called) for (const f of files) { const info = await stat(f), kind = await kindInside(f, path.basename(f), info); if (['video', 'image'].includes(kind)) called(f, info.size, kind, kind === 'video' ? await secondsInside(f, info) : 0); }
  }

  // 手机传进 sources/ 的几个文件加进每一版的素材表；尚无工程时文件已在 sources/，media() 会直接列出
  async function add(id, names) {
    const where = await dirFor(id, { exact: true });
    if (!where) return null;
    const dir = path.join(where.dir, 'sources'), files = [];
    for (const n of names) {
      const f = path.join(dir, path.basename(String(n)));
      if (path.dirname(f) === dir && await stat(f).then(s => s.isFile(), () => false)) files.push(f);
    }
    if (!files.length) return { added: 0 };
    void titleNew(path.resolve(where.dir), files).catch(() => {});
    const vs = await versions(id, { exact: true });
    if (!vs.length) return { added: files.length };
    // 每一版都登记过的不用再加，传上来只登记，看、量、听写等剪到它的时候 Agent 自己做（templates/vibecut/docs/picture.md「素材用到才看」）
    const lack = await lacking(vs, files), fresh = files.filter(f => lack.get(f).length === vs.length);
    for (const v of vs) { const mine = files.filter(f => lack.get(f).includes(v)); if (mine.length) await register(v, mine); }
    if (fresh.length) log(`剪辑：手机加了 ${fresh.length} 个素材`);
    return { added: files.length };
  }

  const trash = async f => (await import('../../../vibecut/engine/tools/cli.mjs')).toTrash(f);
  const UNREAD = '有一版剪辑工程读不出来，说不准这个素材用没用，没删；先让 Agent 看看工程';
  const LOCKED = '剪辑工程正在被改，这个素材没删，稍后再试';
  // 还有谁在用，拒删时怎么说；没人用回 ''。versions 有好几版的写明是哪一版
  function whyKeep(users, vs) {
    const hit = users.find(x => x.how === 'timeline') || users.find(x => x.how === 'decor') || users[0];
    if (!hit) return '';
    if (hit.how === 'timeline') return '时间轴上正在用这个素材，不能直接删';
    if (hit.how === 'decor') return '这个素材贴在画面上用着，不能直接删';
    const name = vs.length > 1 ? vs.find(v => v.file === hit.doc)?.label : '';
    return `${name ? `「${name}」的` : ''}版本「${hit.label}」还用着这个素材，没删`;
  }
  // 删除素材：variant 是列表上看着的那一版，在那一版里（或 sources/ 里）认出是哪个文件，再到每一版里按文件找它（各版的编号各起各的，不能拿编号对）。
  // 哪一版、版本树上哪个点都没在用（vibecut 的 in-use.mjs）、每一版都读得出，才从素材表去掉、把 sources/ 里的文件移到废纸篓（原片没有别的备份）；拿不准的一律不删
  async function remove(id, mediaId, variant = '') {
    const mid = String(mediaId || '').trim();
    if (!mid) return { status: 400, error: '没指定要删哪个素材' };
    const where = await dirFor(id, { exact: true });
    if (!where) return { status: 404, error: '没有这个视频' };
    const home = path.resolve(where.dir), sourcesReal = path.join(await realpath(home).catch(() => home), 'sources');
    const refuse = error => Object.assign(new Error(error), { status: 409 });
    const vs = await versions(id, { exact: true });
    // 一版都没列出来，却有工程文件或目录读不了：不当成没有工程
    if (!vs.length && (await readdir(path.join(home, 'project')).catch(e => (e.code === 'ENOENT' ? [] : ['剪辑.otio']))).some(n => n.endsWith('.otio'))) return { status: 409, error: UNREAD };
    const read = async v => { try { return fromOtio(JSON.parse(await readFile(v.file, 'utf8'))); } catch { throw refuse(UNREAD); } };
    const users = target => usersOf(vs.map(v => v.file), target).catch(() => { throw refuse(UNREAD); });
    const drop = async (p, target) => { const ids = await idsOf(p, target); return ids.length ? apply(p, { type: 'removeMedia', ids }).project : null; };
    const leases = [];
    try {
      // 先把每一版都占住再查、再改：查完到删之间不会有人又用上
      for (const v of vs) leases.push(await hold(v.file, 'agent', { what: '删素材' }));
      let target = '', name = mid;
      if (mid.startsWith('source:')) {
        name = path.basename(mid.slice('source:'.length));
        if (!name || name === '..' || name.startsWith('.')) return { status: 400, error: '素材编号无效' };
        target = await realpath(path.join(home, 'sources', name)).catch(() => '');
      } else if (vs.length) {
        const m = (await read(pick(vs, variant))).media[mid];
        if (m) { name = m.name || mid; target = await realFile(localPath(m.url)); }
      }
      const mine = target.startsWith(sourcesReal + path.sep);
      if (target && mid.startsWith('source:') && !mine) return { status: 409, error: '这个素材在项目外面，请在电脑上处理' };
      if (!target) return { status: 404, error: '找不到这个素材' };
      const keep = whyKeep(await users(target), vs);
      if (keep) throw refuse(keep);
      // 每一版都先试着去掉一遍，全行才动第一版：不留下有的去掉了、有的没去掉
      const found = [];
      for (const v of vs) if (await drop(await read(v), target)) found.push(v);
      for (const v of found) await edit(v.file, async p => ({ project: await drop(p, target) || p }), { held: true });
      // 移文件前再看一遍：哪一版又登记上了就留着
      if (mine) for (const v of vs) if ((await idsOf(await read(v), target)).length) throw refuse(LOCKED);
      const trashed = mine && await stat(target).then(() => true, () => false);
      if (trashed) { await trash(target); await smalls?.drop(home, path.join(home, path.relative(path.dirname(sourcesReal), target))); }
      log(`剪辑：手机删了素材 ${name}`);
      return { ok: true, removed: mid.startsWith('source:') ? name : mid, trashed };
    } catch (e) {
      if (e instanceof LockedError) return { status: 409, error: LOCKED };
      if (e.status) return { status: e.status, error: e.message };
      throw e;
    } finally { for (const x of leases) await x.release(); }
  }

  // 导出：一版一个任务（工程文件 → { status, progress, why, detail, attempt, maxAttempts, exhausted }）
  const jobs = new Map();
  // 防死循环：记录同一工程文件自动派给 Agent 调响度的次数
  const fixAttempts = new Map();
  // 正在等 Agent 改完工程的轮询定时器（服务关闭时统一清理）
  const fixTimers = new Map();
  let closed = false;

  function clearFixTimer(file) {
    const t = fixTimers.get(file);
    if (t) { clearTimeout(t); fixTimers.delete(file); }
  }

  // 成片放哪照剪辑命令行的交付规则（deliver.mjs 的 finalPath），两边一样
  async function target(id, variant, opts) {
    const vs = await versions(id, opts), v = pick(vs, variant), where = await dirFor(id, opts);
    if (!v || !where) return null;
    const out = await finalPath(v.file).catch(() => null);
    if (!out) return null;
    return { v, where, out, rel: path.relative(path.dirname(path.dirname(v.file)), out).split(path.sep).join('/') };
  }

  // 响度看的两份文件（工程、交付清单）现在是哪一版：哪份动了都会变；工程读不到回空
  async function audioKey(file) {
    const at = f => stat(f).then(s => `${s.mtimeMs}:${s.size}`, () => '');
    const [doc, list] = await Promise.all([at(file), at(path.join(path.dirname(file), 'deliverables.json'))]);
    return doc && `${doc}|${list || 'none'}`;
  }


  // 给页面看的只有量出来的数（界面有对应的英文句式）；命令行的原话只写进给 Agent 的话
  const shownDetail = pre => (pre?.why === 'loud' ? pre.detail || '' : '');

  function buildFixPrompt(t, why, detail, pre, attempt) {
    const measured = pre && Number.isFinite(pre.lufs)
      ? `实测整片混音：${pre.lufs.toFixed(1)} LUFS，真峰值 ${Number.isFinite(pre.tp) ? pre.tp.toFixed(1) : '?'} dBTP`
      : '';
    const goal = pre?.target
      ? `目标：${pre.target.lufs}±${pre.target.tolerance} LUFS，真峰值上限 ${pre.target.tp} dBTP（来源：${pre.target.from}）`
      : '目标：按剪辑规范做好响度并留出真峰值余量（默认约 -14 LUFS、真峰值 ≤ -1 dBTP）';
    const cause = why === 'loudness'
      ? '当前工程尚未设置响度目标或仍使用未记录目标的旧响度做法。'
      : '当前工程整片混音响度或真峰值未达标（叠完音效/配乐后真峰值易超限）。';
    return [
      `剪辑页导出成片时音频响度未达标，自动派给你调整（第 ${attempt}/${maxAutoFix} 次）：`,
      `- 工程文件：${t.v.file}`,
      `- 原因：${cause}${detail ? `（${detail}）` : ''}`,
      ...(measured ? [`- ${measured}`] : []),
      `- ${goal}`,
      `请直接调整工程里的响度/混音电平或真峰值余量（改完用 \`node "${cli}" check-audio "${t.v.file}"\` 复测，达标为止）。工程保存且达标后，剪辑页会自动重新触发高清版导出，无需用户手动转述。`,
    ].join('\n');
  }

  function parseDetail(said) {
    const lufs = /响度（([^）]+)）/.exec(said)?.[1];
    const tp = /真峰值（([^）]+)）/.exec(said)?.[1];
    return [lufs ? `响度 ${lufs}` : '', tp ? `真峰值 ${tp}` : ''].filter(Boolean).join('；');
  }

  // 成片里记的工程版本：按文件的修改时间和大小缓存（状态问得勤，不每次起 ffprobe）
  const finals = new Map();
  async function finalOf(file, info) {
    const key = `${info.mtimeMs}:${info.size}`, have = finals.get(file);
    if (have?.key === key) return have.info;
    const got = await readFinal(file).catch(() => ({ stamp: '', frames: 0 }));
    finals.set(file, { key, info: got });
    return got;
  }
  // 正在导的在项目的缓存目录里留个记号，导完拿掉；服务停了再起来，看记号还在就知道上次导到一半断了
  const markOf = t => path.join(path.dirname(t.v.file), '.cache', `导出-${path.basename(t.v.file, '.otio')}.json`);
  const parse = text => { try { return fromOtio(JSON.parse(text)); } catch { return null; } };

  async function tryAutoFix(id, variant, t, job, why, said) {
    const file = t.v.file;
    const tries = fixAttempts.get(file) || 0;
    let pre = null;
    try { pre = await preflight(file); } catch { /* 下面回退到 stderr 解析 */ }
    const detail = shownDetail(pre), told = pre?.detail || parseDetail(said);
    if (!sendToChat) {
      job.status = 'failed'; job.why = why;
      if (detail) job.detail = detail;
      return;
    }
    if (tries >= maxAutoFix) {
      job.status = 'failed'; job.why = why; job.exhausted = true; job.attempt = tries; job.maxAttempts = maxAutoFix;
      if (detail) job.detail = detail;
      log(`剪辑：导出 ${t.rel} 自动调整已达上限（${tries}/${maxAutoFix}），停止自动重试`);
      return;
    }
    const before = await audioKey(file);
    if (job.stopped) return;   // 正要派出去时用户取消了
    const attempt = tries + 1;
    const prompt = buildFixPrompt(t, why, told, pre, attempt);
    let sent = false;
    try {
      sent = !!(await sendToChat({ id, dir: t.where.dir, file, variant, why, detail, attempt, maxAttempts: maxAutoFix, text: prompt }));
    } catch (e) {
      log(`剪辑：自动通知 Agent 调响度失败：${e.message}`);
    }
    // 再派时那段对话正好在忙：接着等，下一轮再派；头一次就派不出去才算没成
    if (!sent) {
      if (job.status === 'fixing') return false;
      job.status = 'failed'; job.why = why;
      if (detail) job.detail = detail;
      return false;
    }
    fixAttempts.set(file, attempt);
    job.status = 'fixing';
    job.why = why;
    job.detail = detail;
    job.attempt = attempt;
    job.maxAttempts = maxAutoFix;
    job.startedAt = Date.now();
    log(`剪辑：导出 ${t.rel} 响度未达标，已自动交给 Agent 调整（第 ${attempt}/${maxAutoFix} 次）`);
    waitForFix(id, variant, t, job, why, before);
    return true;
  }

  // 等 Agent 改完：工程或交付清单动了、锁也松了就先量一遍，达标才重导（Agent 常分几步存）；
  // 没达标接着等，那段对话停下来、文件也有 fixSettleMs 没再动，才算这次没改成，再派一次
  function waitForFix(id, variant, t, job, why, before) {
    const file = t.v.file;
    let seen = before, changedAt = 0;
    clearFixTimer(file);
    const again = () => { const timer = setTimeout(() => void look().catch(e => { log(`剪辑：看 ${t.rel} 调好没有时出错：${e.message}`); if (mine()) again(); }), fixPollMs); timer.unref?.(); fixTimers.set(file, timer); };
    const mine = () => !closed && jobs.get(file) === job && job.status === 'fixing';
    const look = async () => {
      if (!mine()) return;
      if (Date.now() - job.startedAt > fixTimeoutMs) {
        clearFixTimer(file);
        job.status = 'failed'; job.why = why; job.exhausted = true;
        log(`剪辑：等待 Agent 调整 ${t.rel} 超时，停止自动重试`);
        return;
      }
      const key = await audioKey(file);
      if (!key || await lockState(file).catch(() => null)) { if (mine()) again(); return; }
      if (key !== seen) {
        const pre = await preflight(file).catch(() => null);
        if (!mine()) return;
        if (pre?.ok) {
          clearFixTimer(file);
          log(`剪辑：${t.rel} 响度调好了，自动重新导出`);
          // 项目这时没了、起导出出错：任务记成没成，不能一直挂在「在调」
          const lost = () => { if (jobs.get(file) === job) { job.status = 'failed'; job.why = 'failed'; } };
          void startExport(id, variant, { autoRetry: true }).then(r => { if (r?.status === 'none') lost(); }, e => { log(`剪辑：重新导出 ${t.rel} 没起来：${e.message}`); lost(); });
          return;
        }
        // 正写到一半读不出来的下一轮再量
        if (pre) { seen = key; changedAt = Date.now(); }
      } else if (changedAt && Date.now() - changedAt >= fixSettleMs && !(await chatBusy({ id, dir: t.where.dir }).catch(() => false))) {
        if (!mine() || await tryAutoFix(id, variant, t, job, why, '')) return;
      }
      if (mine()) again();
    };
    again();
  }

  async function exportStatus(id, variant = '') {
    const t = await target(id, variant);
    if (!t) return { status: 'none' };
    const job = jobs.get(t.v.file);
    if (job?.status === 'running') return { status: 'running', progress: job.progress };
    if (job?.status === 'fixing') {
      return {
        status: 'fixing',
        why: job.why,
        ...(job.detail ? { detail: job.detail } : {}),
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
      };
    }
    const [text, out] = await Promise.all([readFile(t.v.file, 'utf8').catch(() => null), stat(t.out).catch(() => null)]);
    const doc = text == null ? null : parse(text);
    if (doc && !totalFrames(doc)) return { status: 'none' };   // 时间轴上一段都没有：没东西可导，手机页不给导出钮
    const made = out && text != null ? await finalOf(t.out, out) : null, p = made?.stamp && made.stamp === revOf(text) ? doc : null;
    if (p && whole(p, made.frames)) { await rm(markOf(t), { force: true }).catch(() => {}); return { status: 'done', name: path.basename(t.out), size: out.size, mtime: Math.round(out.mtimeMs), url: fileUrl(id, t.rel) }; }   // 已经有对得上的成片：上次断没断都不用再说
    if (job?.status === 'failed') {
      return {
        status: 'failed',
        why: job.why,
        ...(job.detail ? { detail: job.detail } : {}),
        ...(job.exhausted ? { exhausted: true, attempt: job.attempt, maxAttempts: job.maxAttempts } : {}),
      };
    }
    if (!job && await stat(markOf(t)).then(() => true, () => false)) return { status: 'failed', why: 'interrupted' };
    return { status: out ? 'stale' : 'idle', ...(out ? { name: path.basename(t.out), size: out.size, url: fileUrl(id, t.rel) } : {}) };
  }

  async function startExport(id, variant = '', { autoRetry = false } = {}) {
    const t = await target(id, variant, { exact: true });
    if (!t) return { status: 'none' };
    if (jobs.get(t.v.file)?.status === 'running') return exportStatus(id, variant);
    clearFixTimer(t.v.file);
    if (!autoRetry) fixAttempts.delete(t.v.file);
    const job = { status: 'running', progress: 0, why: '' }, mark = markOf(t);
    jobs.set(t.v.file, job);
    await mkdir(path.dirname(mark), { recursive: true }).then(() => writeFile(mark, JSON.stringify({ at: Date.now() }))).catch(() => {});
    log(`剪辑：${autoRetry ? '自动重新导出' : '手机要导出'} ${t.rel}`);
    // cmd：deliver 是导出；realign 是字幕没跟上声音时先照声音对一遍时间（字不变），对好了接着导，只对一次
    let aligned = false, tail = '';
    const go = cmd => {
      tail = '';
      const child = spawn(node, [cli, cmd, t.v.file], { stdio: ['ignore', 'ignore', 'pipe'] });
      job.child = child; job.closed = new Promise(r => { child.once('close', r); child.once('error', r); });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', d => {
        tail = (tail + d).slice(-2000);
        const m = [...d.matchAll(/(\d{1,3})%/g)].pop();
        if (m && cmd === 'deliver') job.progress = Math.min(99, Number(m[1]));
      });
      const over = () => rm(mark, { force: true }).catch(() => {});
      child.on('close', code => {
        if (cmd === 'realign' && code === 0 && !job.stopped && !closed) { log(`剪辑：${t.rel} 的字幕对好了，接着导`); return go('deliver'); }
        if (cmd === 'deliver' && code && !job.stopped && !closed && !aligned && tail.includes(CAPTIONS_OFF)) { aligned = true; job.progress = 0; log(`剪辑：${t.rel} 的字幕没跟上声音，先照声音对一遍`); return go('realign'); }
        void over();
        if (code === 0) {
          fixAttempts.delete(t.v.file);
          job.status = 'done'; job.progress = 100;
          log(`剪辑：导好了 ${t.rel}`);
          return;
        }
        if (job.stopped) { if (jobs.get(t.v.file) === job) jobs.delete(t.v.file); log(`剪辑：用户取消了导出 ${t.rel}`); return; }
        const said = tail.replace(/\r?\d{1,3}%/g, '').trim();
        const why = /没做响度|旧做法|统一成一个|loudness 要写成/.test(said) ? 'loudness' : /导出期间没改工程/.test(said) ? 'changed' : /没换：.*响度|真峰值（/.test(said) ? 'loud' : cmd === 'realign' || said.includes(CAPTIONS_OFF) ? 'captions' : 'failed';
        log(`剪辑：导出 ${t.rel} 没成：${said.split('\n').filter(Boolean).pop() || `退出码 ${code}`}`);
        if (why === 'loudness' || why === 'loud') {
          void tryAutoFix(id, variant, t, job, why, said);
          return;
        }
        job.why = why;
        job.status = 'failed';
      });
      child.on('error', e => { void over(); job.status = 'failed'; job.why = 'failed'; log(`剪辑：导出 ${t.rel} 起不来：${e.message}`); });
    };
    go('deliver');
    return { status: 'running', progress: 0 };
  }
  // 取消导出：正在导的停掉、等它收拾干净（final/ 里原来的成片不动）；在等 Agent 调响度的不再等、调好了也不自动重导
  async function cancelExport(id, variant = '') {
    const t = await target(id, variant, { exact: true }), job = t && jobs.get(t.v.file);
    if (!t) return { status: 'none' };
    if (job?.status === 'fixing') { clearFixTimer(t.v.file); fixAttempts.delete(t.v.file); jobs.delete(t.v.file); log(`剪辑：用户取消了导出 ${t.rel}`); }
    if (job?.status === 'running') {
      job.stopped = true;
      killTree(job.child.pid);   // 命令行收到会自己停掉 ffmpeg、删临时文件
      const hard = setTimeout(() => killTree(job.child.pid, 'SIGKILL'), 5000);
      await job.closed; clearTimeout(hard);
      if (jobs.get(t.v.file) === job && job.status !== 'done') jobs.delete(t.v.file);
    }
    return exportStatus(id, variant);
  }
  const exporting = () => [...jobs.values()].some(j => j.status === 'running' || j.status === 'fixing');
  const close = () => { closed = true; smalls?.close(); titles?.close(); for (const f of [...fixTimers.keys()]) clearFixTimer(f); };
  return { media, detail, details, add, same, remove, exportStatus, startExport, cancelExport, exporting, close };
}
