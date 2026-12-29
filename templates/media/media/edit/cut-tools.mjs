// 手机「剪辑」页的「素材」和「导出」：
//   素材清单：这一版工程素材表里的素材（派生出来的不单列），标出时间轴上用没用、在不在项目目录里（在的给地址能看）；
//   加素材：手机传进 sources/ 的文件（/api/edit/upload）加进这条视频每一版工程的素材表，不放进时间轴（剪辑命令行的 addMedia，只在写工程那一下占锁）；
//   导出：跟 Agent 交付同一条剪辑命令（cli.mjs deliver）：从这一版导到 final/<项目名>[-<版本名>].mp4，逐项检查全过才换上，进度从命令行读。
//   失败时给原因编号 why（loudness 没定响度、loud 响度没达到、changed 导的时候工程改了、interrupted 导到一半服务停了、failed 别的），页面照编号说话，原文只进日志。
// 成片里记的工程版本等于工程现在的版本、帧数也对得上才算导好了，手机直接下载；工程又改过、或成片没有版本标记（拷进来的、另外处理过的）都算过期，要重新导。
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { allItems } from '../../../vibecut/engine/core/model.mjs';
import { apply } from '../../../vibecut/engine/core/ops.mjs';
import { totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { edit, hold, lockState, revOf } from '../../../vibecut/engine/store.mjs';
import { finalPath, preflightAudio, readFinal, whole } from '../../../vibecut/engine/tools/deliver.mjs';
import { fileOf } from '../lib/portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CUT_CLI = path.resolve(here, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs');
const IMAGES = /\.(png|jpe?g|webp|gif|bmp|heic)$/i;
const VIDEOS = /\.(mp4|mov|m4v|webm|mkv)$/i;
const AUDIOS = /\.(m4a|mp3|wav|aac|ogg|opus|flac)$/i;
const SOURCE_MEDIA = /\.(mp4|mov|m4v|webm|mkv|m4a|mp3|wav|aac|ogg|opus|flac|png|jpe?g|webp|gif|bmp|heic)$/i;
const kindOf = name => (IMAGES.test(name) ? 'image' : VIDEOS.test(name) ? 'video' : AUDIOS.test(name) ? 'audio' : 'other');
const localPath = fileOf;

export function createCutTools({ dirFor, versions, node = process.execPath, cli = CUT_CLI, addMedia = null, preflight = preflightAudio, sendToChat = null, chatBusy = async () => false, maxAutoFix = 2, fixPollMs = 3000, fixSettleMs = 30000, fixTimeoutMs = 10 * 60 * 1000, log = () => {} }) {
  const pick = (vs, variant) => vs.find(x => x.id === variant) || vs.find(x => x.id === '') || vs[0];
  const fileUrl = (id, rel, info = null) => {
    const v = info ? `${Math.round(info.mtimeMs)}-${info.size}` : '';
    return `/edit/cut/file/${encodeURIComponent(id)}/${rel.split(/[\\/]/).map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
  };

  // 这一版的素材清单：合并已有工程的素材表与 sources/ 目录里的媒体文件（尚未建工程的新项目也能直接看到刚上传的素材和录音）
  async function media(id, variant = '') {
    const where = await dirFor(id);
    if (!where) return null;
    const v = pick(await versions(id), variant);
    const home = path.resolve(where.dir), out = [], seen = new Set();
    const markSeen = async f => {
      seen.add(path.resolve(f));
      const real = await realpath(f).catch(() => null);
      if (real) seen.add(real);
    };
    if (v) {
      const p = fromOtio(JSON.parse(await readFile(v.file, 'utf8')));
      const used = new Set(allItems(p).map(c => c.media).filter(Boolean));
      // 派生素材（降噪、分离出来的）记在原素材名下：时间轴上用了派生的也算原素材用上了
      for (const [k, m] of Object.entries(p.media)) if (m?.from && used.has(k)) { let r = m.from; while (p.media[r]?.from) r = p.media[r].from; used.add(r); }
      for (const [k, m] of Object.entries(p.media)) {
        if (!m || m.from) continue;
        const f = localPath(m.url), rel = f ? path.relative(home, f) : '';
        const inside = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        const info = f ? await stat(f).then(s => (s.isFile() ? s : null), () => null) : null;
        if (f) await markSeen(f);
        out.push({
          id: k, name: m.name || (f ? path.basename(f) : k),
          kind: IMAGES.test(f || m.name || '') ? 'image' : m.video ? 'video' : m.audio ? 'audio' : 'other',
          duration: (Number(m.duration) || 0) / p.fps, used: used.has(k), missing: !info,
          ...(inside && info ? { url: fileUrl(id, rel, info) } : {}),
        });
      }
    }
    // 补入 sources/ 目录里尚未写入工程素材表的媒体文件（例如刚上传的录音或新项目尚未创建 剪辑.otio 时的素材）
    const homeReal = await realpath(home).catch(() => home);
    const srcDir = path.join(home, 'sources');
    for (const n of await readdir(srcDir).catch(() => [])) {
      if (n.startsWith('.') || n.endsWith('.lock') || !SOURCE_MEDIA.test(n)) continue;
      const f = path.join(srcDir, n);
      if (seen.has(path.resolve(f))) continue;
      const real = await realpath(f).catch(() => null);
      if (!real || !real.startsWith(homeReal + path.sep) || seen.has(real)) continue;
      const info = await stat(real).then(s => (s.isFile() ? s : null), () => null);
      if (!info) continue;
      out.push({
        id: `source:${n}`,
        name: path.parse(n).name,
        kind: kindOf(n),
        duration: 0,
        used: false,
        missing: false,
        url: fileUrl(id, `sources/${n}`, info),
      });
    }
    // 用上的在前，同一组里按名字
    return out.sort((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name, 'zh'));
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
    const vs = await versions(id, { exact: true });
    if (!vs.length) return { added: files.length };
    const doAdd = addMedia || (await import('../../../vibecut/engine/tools/cli.mjs')).addMedia;
    for (const v of vs) await doAdd(v.file, files, { who: 'agent' });
    log(`剪辑：手机加了 ${files.length} 个素材`);
    return { added: files.length };
  }

  const trash = async f => (await import('../../../vibecut/engine/tools/cli.mjs')).toTrash(f);
  // 删除素材：从所有版本工程素材表移除，本项目 sources/ 下的对应文件移到废纸篓（原片没有别的备份）；时间轴上正在用的拒绝删除
  async function remove(id, mediaId) {
    const mid = String(mediaId || '').trim();
    if (!mid) return { status: 400, error: '没指定要删哪个素材' };
    const where = await dirFor(id, { exact: true });
    if (!where) return { status: 404, error: '没有这个视频' };
    const home = path.resolve(where.dir);
    const homeReal = await realpath(home).catch(() => home);
    const sourcesReal = path.join(homeReal, 'sources');
    const inSources = async f => {
      if (!f) return '';
      const real = await realpath(f).catch(() => '');
      return real && real.startsWith(sourcesReal + path.sep) ? real : '';
    };

    // 1. 尚未写入工程素材表的 sources/ 文件（id 形如 source:<文件名>）
    if (mid.startsWith('source:')) {
      const name = path.basename(mid.slice('source:'.length));
      if (!name || name === '.' || name === '..' || name.startsWith('.')) return { status: 400, error: '素材编号无效' };
      const real = await inSources(path.join(home, 'sources', name));
      if (!real) return { status: 404, error: '找不到这个素材' };
      await trash(real);
      log(`剪辑：手机删了素材 ${name}`);
      return { ok: true, removed: name };
    }

    // 2. 剪辑工程素材表里的素材：先检查所有版本的时间轴是否正在用
    const vs = await versions(id, { exact: true });
    if (!vs.length) return { status: 404, error: '找不到这个素材' };
    const matchedFiles = new Set();
    let foundAny = false;
    const targetsByVersion = [];
    for (const v of vs) {
      let p;
      try { p = fromOtio(JSON.parse(await readFile(v.file, 'utf8'))); } catch { continue; }
      const m = p.media?.[mid];
      if (!m) continue;
      foundAny = true;
      const used = new Set(allItems(p).map(c => c.media).filter(Boolean));
      for (const [k, item] of Object.entries(p.media)) {
        if (item?.from && used.has(k)) { let r = item.from; while (p.media[r]?.from) r = p.media[r].from; used.add(r); }
      }
      if (used.has(mid)) return { status: 409, error: '时间轴上正在用这个素材，不能直接删' };
      const idsToDrop = [mid];
      for (const [k, item] of Object.entries(p.media)) {
        if (!item?.from) continue;
        let r = item.from;
        while (p.media[r]?.from) r = p.media[r].from;
        if (r === mid) idsToDrop.push(k);
      }
      const f = localPath(m.url);
      const real = await inSources(f);
      if (real) matchedFiles.add(real);
      targetsByVersion.push({ file: v.file, ids: idsToDrop, name: m.name || mid });
    }
    if (!foundAny) return { status: 404, error: '找不到这个素材' };

    for (const t of targetsByVersion) {
      const lease = await hold(t.file, 'agent', { what: `删素材「${t.name}」` });
      try {
        await edit(t.file, p => ({ project: apply(p, { type: 'removeMedia', ids: t.ids }).project }), { held: true });
      } finally { await lease.release(); }
    }
    // 确认项目里没有任何版本再引用该 sources/ 文件后，才安全删磁盘文件
    for (const real of matchedFiles) {
      let stillReferenced = false;
      for (const v of vs) {
        try {
          const p = fromOtio(JSON.parse(await readFile(v.file, 'utf8')));
          for (const item of Object.values(p.media || {})) {
            if (!item?.url) continue;
            const other = await inSources(localPath(item.url));
            if (other && other === real) { stillReferenced = true; break; }
          }
        } catch { /* 忽略读不到的版本 */ }
        if (stillReferenced) break;
      }
      if (!stillReferenced) await trash(real);
    }
    log(`剪辑：手机删了素材 ${mid}`);
    return { ok: true, removed: mid };
  }

  // 导出：一版一个任务（工程文件 → { status, progress, why, detail, attempt, maxAttempts, exhausted }）
  const jobs = new Map();
  // 防死循环：记录同一工程文件自动派给 Agent 调响度的次数
  const fixAttempts = new Map();
  // 正在等 Agent 改完工程的轮询定时器（服务关闭时统一清理）
  const fixTimers = new Map();
  let closed = false;
  // 音频预检缓存：按工程文件与 deliverables.json 的修改时间+大小缓存，同一版本只测一次
  const audioChecks = new Map();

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

  async function audioCheck(id, variant = '') {
    const t = await target(id, variant);
    if (!t) return { status: 'none' };
    const cacheKey = await audioKey(t.v.file);
    if (!cacheKey) return { status: 'none' };
    const cached = audioChecks.get(t.v.file);
    if (cached?.key === cacheKey) return cached.result;
    try {
      const r = await preflight(t.v.file);
      const result = {
        status: r.ok ? 'ok' : 'warn',
        ok: !!r.ok,
        silent: !!r.silent,
        why: r.why || '',
        detail: shownDetail(r),
        lufs: Number.isFinite(r.lufs) ? Math.round(r.lufs * 10) / 10 : null,
        tp: Number.isFinite(r.tp) ? Math.round(r.tp * 10) / 10 : null,
        target: r.target || null,
      };
      audioChecks.set(t.v.file, { key: cacheKey, result });
      return result;
    } catch {
      return { status: 'none' };
    }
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
      `剪辑页导出高清版时音频响度未达标，自动派给你调整（第 ${attempt}/${maxAutoFix} 次）：`,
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
    const child = spawn(node, [cli, 'deliver', t.v.file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let tail = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', d => {
      tail = (tail + d).slice(-2000);
      const m = [...d.matchAll(/(\d{1,3})%/g)].pop();
      if (m) job.progress = Math.min(99, Number(m[1]));
    });
    const over = () => rm(mark, { force: true }).catch(() => {});
    child.on('close', code => {
      void over();
      if (code === 0) {
        fixAttempts.delete(t.v.file);
        audioChecks.delete(t.v.file);
        job.status = 'done'; job.progress = 100;
        log(`剪辑：导好了 ${t.rel}`);
        return;
      }
      const said = tail.replace(/\r?\d{1,3}%/g, '').trim();
      const why = /没做响度|旧做法|统一成一个|loudness 要写成/.test(said) ? 'loudness' : /导出期间没改工程/.test(said) ? 'changed' : /没换：.*响度|真峰值（/.test(said) ? 'loud' : 'failed';
      log(`剪辑：导出 ${t.rel} 没成：${said.split('\n').filter(Boolean).pop() || `退出码 ${code}`}`);
      if (why === 'loudness' || why === 'loud') {
        void tryAutoFix(id, variant, t, job, why, said);
        return;
      }
      job.why = why;
      job.status = 'failed';
    });
    child.on('error', e => { void over(); job.status = 'failed'; job.why = 'failed'; log(`剪辑：导出 ${t.rel} 起不来：${e.message}`); });
    return { status: 'running', progress: 0 };
  }
  const exporting = () => [...jobs.values()].some(j => j.status === 'running' || j.status === 'fixing');
  const close = () => { closed = true; for (const f of [...fixTimers.keys()]) clearFixTimer(f); };
  return { media, add, remove, audioCheck, exportStatus, startExport, exporting, close };
}
