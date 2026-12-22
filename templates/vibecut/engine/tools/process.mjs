// 处理插件的宿主：给插件备好要处理的文件、跑它、把它做出来的文件收进工程旁边的旁路文件夹「<工程名>.made/」，工程只引用这些文件，原素材不动。
// 文件名带插件编号和原素材的指纹（真实路径、大小、修改时间、插件版本、参数、用的是哪一截），同一份素材同样的做法再做一次直接用做好的。
// 做的时候在旁路文件夹里开一个 .work- 工作目录，做完把文件搬出来、最后写一份清单（<插件>-<指纹>.json）；命令被打断时工作目录和插件进程一起收掉。
import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { stat, mkdir, mkdtemp, rename, rm, readFile, writeFile, access, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { safeRel, PluginError } from '../core/plugins.mjs';
import { runProcess, children, works } from './plugins.mjs';
import { ensureModels } from './models.mjs';

// 命令被打断（Ctrl-C、超时被杀）时把子进程、工作目录、临时文件一起收掉，不留半截文件、不留没人管的进程
function cleanup() {
  for (const c of children) c.kill('SIGKILL');
  for (const w of works) rmSync(w, { recursive: true, force: true });
}
// 自己崩了也收
process.on('exit', cleanup);
// 看进度的那头先走了（终端关了、管道断了）：进度不写了，活照干，不崩在半路
for (const out of [process.stdout, process.stderr]) out.on('error', e => { if (e.code !== 'EPIPE') throw e; });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { void quit(); });
// 被打断：先叫停，等它们真退了再删临时文件（刚起的那个还没死透时删了，它会又建出来），最多等两秒
async function quit() {
  const over = [...children].filter(c => c.exitCode == null && c.signalCode == null).map(c => new Promise(done => c.once('exit', done)));
  for (const c of children) c.kill('SIGKILL');
  await Promise.race([Promise.all(over), new Promise(done => setTimeout(done, 2000))]);
  cleanup(); process.exit(130);
}
const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { maxBuffer: 1 << 26 }, (e, stdout, stderr) => { children.delete(child); e ? reject(new Error(String(stderr || e.message).trim().split('\n').slice(-3).join(' '))) : resolve(stdout); });
  children.add(child);
});
const ffmpeg = () => process.env.VIBECUT_FFMPEG || 'ffmpeg';
const exists = f => access(f).then(() => true, () => false);

// 素材的声道数
async function channels(src) {
  const info = JSON.parse(await run(process.env.VIBECUT_FFPROBE || 'ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'json', src]));
  return Number(info.streams?.[0]?.channels) || 0;
}
// 把素材的声音解成 wav：从素材第 0 秒算起（声音晚开头的前面补静音，跟画面对齐）；单声道照旧，超过两个声道的混成双声道。
// stereo 给 true 时单声道也变双声道（两边原样响）
export async function extract(src, out, { stereo = false, rate = 48000 } = {}) {
  const n = await channels(src);
  if (!n) throw new Error(`没有声音：${src}`);
  const mix = n === 1 ? (stereo ? ['pan=stereo|c0=c0|c1=c0'] : []) : n > 2 ? ['aformat=channel_layouts=stereo'] : [];
  await run(ffmpeg(), ['-y', '-v', 'error', '-i', src, '-vn', '-af', [`aresample=${rate}:async=1:first_pts=0`, ...mix].join(','), '-c:a', 'pcm_s24le', out]);
}

// 工程的旁路文件夹
export const sidecarDir = doc => path.join(path.dirname(doc), `${path.basename(doc, path.extname(doc))}.made`);

// 按真实路径算（经软链打开的同一个文件也认得出）
async function fingerprint(src, what) {
  const real = await realpath(src), s = await stat(real);
  return createHash('sha1').update(JSON.stringify([what, real, s.size, s.mtimeMs])).digest('hex').slice(0, 16);
}

// 被杀掉的命令留下的工作目录：一天以前的删掉（新的可能是别的命令正在用）
async function sweep(dir) {
  for (const n of await readdir(dir).catch(() => [])) {
    if (!n.startsWith('.work-')) continue;
    const w = path.join(dir, n), s = await stat(w).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 864e5) await rm(w, { recursive: true, force: true });
  }
}

// 插件交回来的 files 收进 dir：只认工作目录里真有的文件，名字是 <插件>-<名字>-<指纹><扩展名>。回 { 名字: 文件名 }
async function collect(plugin, result, work, dir, key) {
  const out = {};
  if (result.files != null && (typeof result.files !== 'object' || Array.isArray(result.files))) throw new PluginError(`插件 ${plugin.id} 交回来的 files 不是对象`);
  for (const [name, rel] of Object.entries(result.files || {})) {
    if (!/^\w+$/.test(name) || !safeRel(rel)) throw new PluginError(`插件 ${plugin.id} 交回来的文件 ${name} 不在工作目录里`);
    const from = path.join(work, rel), s = await stat(from).catch(() => null);
    if (!s?.isFile() || !(await realpath(from)).startsWith(await realpath(work) + path.sep)) throw new PluginError(`插件 ${plugin.id} 说做了 ${name}，文件不在工作目录里`);
    out[name] = `${plugin.id}-${name}-${key}${path.extname(rel).toLowerCase()}`;
    await rename(from, path.join(dir, out[name]));
  }
  return out;
}

// 用插件处理一个文件：回 { files: { 名字: 旁路文件夹里的路径 }, data, ops }。
// src 是要处理的文件（插件的 input 是 project 时不给）；range 是只用其中一截 { from, seconds }；extra 是另外给插件的（工程、片段编号）；
// keep 是 false 时不存（成片的声音每次都不一样），做出来的文件也不留
export async function processFile(plugin, { src = null, dir, params = {}, range = null, fps, extra = {}, keep = true, log } = {}) {
  const models = await ensureModels(plugin.models, { log });
  const key = src ? await fingerprint(src, [plugin.id, plugin.version, params, range]) : 'x', index = path.join(dir, `${plugin.id}-${key}.json`);
  const full = files => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, path.join(dir, f)]));
  if (keep && src) {
    const have = await readFile(index, 'utf8').then(JSON.parse).catch(() => null);
    if (have && (await Promise.all(Object.values(full(have.files)).map(exists))).every(Boolean)) return { files: full(have.files), data: have.data ?? null, ops: have.ops ?? [] };
  }
  await mkdir(dir, { recursive: true });
  await sweep(dir);
  const work = await mkdtemp(path.join(dir, '.work-'));
  works.add(work);
  try {
    let input = src;
    if (src && plugin.audio) { input = path.join(work, 'in.wav'); await extract(src, input, plugin.audio); }
    const result = await runProcess(plugin, { input, work, params, models, fps, ...(range ? { range } : {}), ...extra });
    const files = keep ? await collect(plugin, result, work, dir, key) : {};
    if (keep && src) await writeFile(index, JSON.stringify({ files, data: result.data ?? null, ops: result.ops ?? [] }));
    return { files: full(files), data: result.data ?? null, ops: result.ops ?? [] };
  } finally { await rm(work, { recursive: true, force: true }); works.delete(work); }
}
