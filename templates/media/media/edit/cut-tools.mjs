// 手机「剪辑」页的「素材」和「导出」：
//   素材清单：这一版工程素材表里的素材（派生出来的不单列），标出时间轴上用没用、在不在项目目录里（在的给地址能看）；
//   加素材：手机传进 sources/ 的文件（/api/edit/upload）加进这条视频每一版工程的素材表，不放进时间轴（剪辑命令行的 addMedia，只在写工程那一下占锁）；
//   导出：跟 Agent 交付同一条剪辑命令（cli.mjs deliver）：从这一版导到 final/<项目名>[-<版本名>].mp4，逐项检查全过才换上，进度从命令行读。
//   失败时给原因编号 why（loudness 没定响度、loud 响度没达到、changed 导的时候工程改了、interrupted 导到一半服务停了、failed 别的），页面照编号说话，原文只进日志。
// 成片里记的工程版本等于工程现在的版本、帧数也对得上才算导好了，手机直接下载；工程又改过、或成片没有版本标记（拷进来的、另外处理过的）都算过期，要重新导。
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { allItems } from '../../../vibecut/engine/core/model.mjs';
import { revOf } from '../../../vibecut/engine/store.mjs';
import { finalPath, readFinal, whole } from '../../../vibecut/engine/tools/deliver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CUT_CLI = path.resolve(here, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs');
const IMAGES = /\.(png|jpe?g|webp|gif|bmp|heic)$/i;
const localPath = url => (url?.startsWith('file:') ? fileURLToPath(url) : url?.startsWith('/') || /^[A-Za-z]:[\\/]/.test(url || '') ? url : null);

export function createCutTools({ dirFor, versions, node = process.execPath, cli = CUT_CLI, addMedia = null, log = () => {} }) {
  const pick = (vs, variant) => vs.find(x => x.id === variant) || vs.find(x => x.id === '') || vs[0];
  const fileUrl = (id, rel) => `/edit/cut/file/${encodeURIComponent(id)}/${rel.split(/[\\/]/).map(encodeURIComponent).join('/')}`;

  // 这一版的素材清单
  async function media(id, variant = '') {
    const v = pick(await versions(id), variant), where = await dirFor(id);
    if (!v || !where) return null;
    const p = fromOtio(JSON.parse(await readFile(v.file, 'utf8')));
    const used = new Set(allItems(p).map(c => c.media).filter(Boolean));
    // 派生素材（降噪、分离出来的）记在原素材名下：时间轴上用了派生的也算原素材用上了
    for (const [k, m] of Object.entries(p.media)) if (m?.from && used.has(k)) { let r = m.from; while (p.media[r]?.from) r = p.media[r].from; used.add(r); }
    const home = path.resolve(where.dir), out = [];
    for (const [k, m] of Object.entries(p.media)) {
      if (!m || m.from) continue;
      const f = localPath(m.url), rel = f ? path.relative(home, f) : '';
      const inside = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      const there = f ? await stat(f).then(s => s.isFile(), () => false) : false;
      out.push({
        id: k, name: m.name || (f ? path.basename(f) : k),
        kind: IMAGES.test(f || m.name || '') ? 'image' : m.video ? 'video' : m.audio ? 'audio' : 'other',
        duration: (Number(m.duration) || 0) / p.fps, used: used.has(k), missing: !there,
        ...(inside && there ? { url: fileUrl(id, rel) } : {}),
      });
    }
    // 用上的在前，同一组里按名字
    return out.sort((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name, 'zh'));
  }

  // 手机传进 sources/ 的几个文件加进每一版的素材表
  async function add(id, names) {
    const where = await dirFor(id), vs = await versions(id);
    if (!where || !vs.length) return null;
    const dir = path.join(where.dir, 'sources'), files = [];
    for (const n of names) {
      const f = path.join(dir, path.basename(String(n)));
      if (path.dirname(f) === dir && await stat(f).then(s => s.isFile(), () => false)) files.push(f);
    }
    if (!files.length) return { added: 0 };
    const doAdd = addMedia || (await import('../../../vibecut/engine/tools/cli.mjs')).addMedia;
    for (const v of vs) await doAdd(v.file, files, { who: 'agent' });
    log(`剪辑：手机加了 ${files.length} 个素材`);
    return { added: files.length };
  }

  // 导出：一版一个任务（工程文件 → { status, progress, error }）
  const jobs = new Map();
  // 成片放哪照剪辑命令行的交付规则（deliver.mjs 的 finalPath），两边一样
  async function target(id, variant) {
    const vs = await versions(id), v = pick(vs, variant), where = await dirFor(id);
    if (!v || !where) return null;
    const out = await finalPath(v.file).catch(() => null);
    if (!out) return null;
    return { v, out, rel: path.relative(path.dirname(path.dirname(v.file)), out).split(path.sep).join('/') };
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
  async function exportStatus(id, variant = '') {
    const t = await target(id, variant);
    if (!t) return { status: 'none' };
    const job = jobs.get(t.v.file);
    if (job?.status === 'running') return { status: 'running', progress: job.progress };
    const [text, out] = await Promise.all([readFile(t.v.file, 'utf8').catch(() => null), stat(t.out).catch(() => null)]);
    const made = out && text != null ? await finalOf(t.out, out) : null, p = made?.stamp && made.stamp === revOf(text) ? parse(text) : null;
    if (p && whole(p, made.frames)) { await rm(markOf(t), { force: true }).catch(() => {}); return { status: 'done', name: path.basename(t.out), size: out.size, url: fileUrl(id, t.rel) }; }   // 已经有对得上的成片：上次断没断都不用再说
    if (job?.status === 'failed') return { status: 'failed', why: job.why };
    if (!job && await stat(markOf(t)).then(() => true, () => false)) return { status: 'failed', why: 'interrupted' };
    return { status: out ? 'stale' : 'idle', ...(out ? { name: path.basename(t.out), size: out.size, url: fileUrl(id, t.rel) } : {}) };
  }
  async function startExport(id, variant = '') {
    const t = await target(id, variant);
    if (!t) return { status: 'none' };
    if (jobs.get(t.v.file)?.status === 'running') return exportStatus(id, variant);
    const job = { status: 'running', progress: 0, why: '' }, mark = markOf(t);
    jobs.set(t.v.file, job);
    await mkdir(path.dirname(mark), { recursive: true }).then(() => writeFile(mark, JSON.stringify({ at: Date.now() }))).catch(() => {});
    log(`剪辑：手机要导出 ${t.rel}`);
    const child = spawn(node, [cli, 'deliver', t.v.file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let tail = '';
    child.stderr.on('data', d => {
      const s = String(d); tail = (tail + s).slice(-2000);
      const m = [...s.matchAll(/(\d{1,3})%/g)].pop();
      if (m) job.progress = Math.min(99, Number(m[1]));
    });
    const over = () => rm(mark, { force: true }).catch(() => {});
    child.on('close', code => {
      void over();
      if (code === 0) { job.status = 'done'; job.progress = 100; log(`剪辑：导好了 ${t.rel}`); return; }
      const said = tail.replace(/\r?\d{1,3}%/g, '').trim();
      job.why = /没做响度|旧做法|统一成一个|loudness 要写成/.test(said) ? 'loudness' : /导出期间没改工程/.test(said) ? 'changed' : /没换：.*响度|真峰值（/.test(said) ? 'loud' : 'failed';
      job.status = 'failed';
      log(`剪辑：导出 ${t.rel} 没成：${said.split('\n').filter(Boolean).pop() || `退出码 ${code}`}`);
    });
    child.on('error', e => { void over(); job.status = 'failed'; job.why = 'failed'; log(`剪辑：导出 ${t.rel} 起不来：${e.message}`); });
    return { status: 'running', progress: 0 };
  }
  const exporting = () => [...jobs.values()].some(j => j.status === 'running');
  return { media, add, exportStatus, startExport, exporting };
}
