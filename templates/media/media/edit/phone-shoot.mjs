// 手机拍的视频自动归到对应的那条视频：
// 1. 记「看过」：手机上某条视频的「稿子」页（/edit/cut/recorder）每次真显示到屏幕上（切到这一页、从别的 App 切回来），就报一次（POST /edit/cut/shoot），
//    记进那条视频的 .catbox/shoots.json。藏在后面的页面（App 里切走了但没关的）不报。
// 2. 认领：一段视频的开拍时刻 = 录完时刻（文件修改时间）− 时长；开拍前最后一次显示过「稿子」页的那条视频（不超过 WINDOW 以前）就是它的。
// 3. 拷：服务每隔一会儿问 adb 插着哪些手机，一直插着也照样每次看相机目录；录完一分钟以上、大小不再变的才拷（还在录的不碰）。
//    时间对得上某条视频的才拉回来：先拉进收件目录、读出时长认领，认上了挪进那条视频的 sources/手机/，认不上就删掉；
//    同名的素材按内容去重，不同素材分别保存，手机上的原文件留在原处。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, link, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nestedVideoDirs } from '../common/paths.mjs';
import { renameRetry } from '../lib/portable.mjs';

const WINDOW = 3 * 3600e3, MAX_DURATION = 12 * 3600e3, SETTLE = 60e3, KEEP = 500, MAX_AGE = 30 * 86400e3;
const CAMERA_DIRS = ['/sdcard/DCIM/Camera'];
const VIDEO = /\.(mp4|mov|3gp|mkv|webm)$/i;
const shootsFile = dir => path.join(dir, '.catbox', 'shoots.json');

const run = (file, args, timeout = 30000) => new Promise((done, fail) => execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (e, out) => (e ? fail(e) : done(String(out)))));

// 这条视频的「稿子」页哪些时刻显示过（从早到晚）
export async function readShows(dir) {
  try { const j = JSON.parse(await readFile(shootsFile(dir), 'utf8')); return (Array.isArray(j.shows) ? j.shows : []).filter(Number.isFinite).sort((a, b) => a - b); } catch { return []; }
}

const showWrites = new Map();
export function markShow(dir, at = Date.now()) {
  const file = shootsFile(path.resolve(dir));
  const pending = (showWrites.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const shows = await readShows(dir);
    shows.push(at);
    shows.sort((a, b) => a - b);
    await mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(temp, JSON.stringify({ shows: shows.slice(-KEEP) }, null, 2) + '\n');
      await renameRetry(temp, file);
    } finally { await rm(temp, { force: true }); }
    return at;
  });
  showWrites.set(file, pending);
  return pending.finally(() => { if (showWrites.get(file) === pending) showWrites.delete(file); });
}

// 开拍时刻归哪条：开拍前（容几秒误差）最后显示过的那条，最多往前找 WINDOW
export function claim(start, projects) {
  let best = null;
  for (const p of projects) {
    const last = p.shows.filter(t => t <= start + 5e3 && start - t <= WINDOW).at(-1);
    if (last != null && (!best || last > best.at)) best = { dir: p.dir, at: last };
  }
  return best?.dir || null;
}
// 录完时刻往前一段里有没有哪条视频显示过：没有就不用拉回来读时长
const maybe = (end, projects) => projects.some(p => p.shows.some(t => t <= end + 5e3 && end - t <= WINDOW + MAX_DURATION));

// 手机相机目录里的视频：stat 出「修改时间(秒) 大小 路径」
export function parseListing(text) {
  return String(text).split('\n').map(l => /^(\d+) (\d+) (\/.+)$/.exec(l.trim())).filter(Boolean)
    .map(m => ({ time: Number(m[1]) * 1000, size: Number(m[2]), path: m[3] })).filter(f => VIDEO.test(f.path));
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function saveClip(source, dir, name, size) {
  await mkdir(dir, { recursive: true });
  const { name: stem, ext } = path.parse(name);
  let sourceDigest;
  for (let index = 1; ; index++) {
    const filename = index === 1 ? name : `${stem}-${index}${ext}`;
    const dest = path.join(dir, filename);
    try {
      try { await link(source, dest); }
      catch (e) {
        if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(e.code)) throw e;
        await copyFile(source, dest, constants.COPYFILE_EXCL);
      }
      return filename;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if ((await stat(dest)).size !== size) continue;
      sourceDigest ??= await digest(source);
      if (sourceDigest === await digest(dest)) return null;
    }
  }
}

export function createPhoneShoot({ dirFor, videosDir, inboxDir, adb = 'adb', ffprobe = 'ffprobe', stateFile = `${inboxDir}-done.json`, exec = run, log = text => console.log(text), now = () => Date.now() }) {
  // 处理过的记在盘上：重启后不整段重拉，用户删掉（归档）的素材也不会再拷回来
  const done = new Set(), sizes = new Map();   // 处理过的（手机|路径|大小|时间）；上一次看到的大小（还在录的会变）
  let busy = false;
  let loaded = false;
  const load = async () => {
    if (loaded) return;
    try { for (const k of JSON.parse(await readFile(stateFile, 'utf8')).done) if (now() - Number(String(k).split('|').at(-1)) <= MAX_AGE) done.add(k); } catch { /* 没记过 */ }
    loaded = true;
  };
  const finish = async key => {
    done.add(key);
    try {
      await mkdir(path.dirname(stateFile), { recursive: true });
      await writeFile(`${stateFile}.tmp`, JSON.stringify({ done: [...done].filter(k => now() - Number(k.split('|').at(-1)) <= MAX_AGE) }) + '\n');
      await renameRetry(`${stateFile}.tmp`, stateFile);
    } catch (e) { log(`手机素材：处理记录没存上（${e.message}）`); }
  };
  const projects = async () => {
    const out = [];
    const dirs = [...(await readdir(videosDir).catch(() => [])).map(name => path.join(videosDir, name)), ...(await nestedVideoDirs(videosDir)).map(x => x.dir)];
    for (const dir of dirs) {
      const shows = await readShows(dir);
      if (shows.length) out.push({ dir, shows });
    }
    return out;
  };
  const duration = async file => {
    let out;
    try { out = await exec(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]); }
    catch (e) {
      if (e?.code === 'ENOENT' || e?.killed || e?.signal || e?.code === 'ETIMEDOUT') throw e;
      return null;
    }
    const sec = Number(String(out).trim());
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  };
  // 从一台手机拷新录好的：回拷了哪些
  async function importFrom(serial) {
    await load();
    const all = await projects();
    if (!all.length) return [];
    // 相机目录为空或不存在时 stat 会返回非 0；加上 `; true` 避免空目录被当成读手机失败反复刷屏日志
    const listing = await exec(adb, ['-s', serial, 'shell', `for d in ${CAMERA_DIRS.join(' ')}; do stat -c '%Y %s %n' "$d"/* 2>/dev/null || true; done`]);
    const got = [];
    for (const f of parseListing(listing)) {
      const key = `${serial}|${f.path}|${f.size}|${f.time}`;
      if (done.has(key) || now() - f.time > MAX_AGE) continue;
      const was = sizes.get(`${serial}|${f.path}`); sizes.set(`${serial}|${f.path}`, f.size);
      if (now() - f.time < SETTLE || was !== f.size) continue;   // 还在录、刚录完：下一次再看
      if (!maybe(f.time, all)) { done.add(key); continue; }   // 只看时间就知道不是，重启再看一眼也不费事，不落盘
      const name = path.posix.basename(f.path);
      await mkdir(inboxDir, { recursive: true });
      const tmp = path.join(inboxDir, `${serial.replace(/[^\w.-]/g, '_')}-${name}`);
      try {
        await exec(adb, ['-s', serial, 'pull', '-a', f.path, tmp], 30 * 60e3);
        if ((await stat(tmp)).size !== f.size) continue;
        // 整段拷过来了、读不出时长（坏的、不是视频）：记住，不再一遍遍拉；ffprobe 缺失或超时会抛错走外层 catch，不记 done
        const long = await duration(tmp);
        if (long === null) { await finish(key); log(`手机素材：${name} 读不出时长，跳过`); continue; }
        const dir = claim(f.time - long, all);
        if (dir) {
          const file = await saveClip(tmp, path.join(dir, 'sources', '手机'), name, f.size);
          if (file) got.push({ project: path.basename(dir), file });
        }
        await finish(key);
      } catch (e) { log(`手机素材：${name} 没拷过来（${e.message.split('\n')[0]}）`); }
      finally { await rm(tmp, { force: true }); }
    }
    for (const g of got) log(`手机素材：${g.file} → ${g.project}/sources/手机/`);
    return got;
  }
  // 看插着哪些手机，每台都看有没有新录好的；adb 没装、没手机、或安卓模拟器（emulator-*）都安静跳过
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const plugged = (await exec(adb, ['devices'], 10000).catch(() => '')).split('\n')
        .map(l => /^(\S+)\tdevice$/.exec(l.trim())?.[1])
        .filter(s => s && !/^emulator-\d+$/.test(s));
      for (const serial of plugged) await importFrom(serial).catch(e => log(`手机素材：读手机失败（${e.message.split('\n')[0]}）`));
    } finally { busy = false; }
  }
  let timer = null;
  const start = (every = 20000) => { if (!timer) { timer = setInterval(() => void poll(), every); timer.unref?.(); void poll(); } };
  const close = () => { clearInterval(timer); timer = null; };
  async function handle({ req, url, send, body }) {
    if (url.pathname !== '/edit/cut/shoot' || req.method !== 'POST') return false;
    const where = await dirFor(String((await body())?.id || ''), { exact: true });
    if (!where) { send(404, { error: '没有这个视频' }); return true; }
    send(200, { ok: true, at: await markShow(where.dir, now()) });
    return true;
  }
  return { handle, poll, importFrom, start, close };
}
