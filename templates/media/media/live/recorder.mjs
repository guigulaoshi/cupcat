// 直播录像：直播里有好的段子可以直接拿出来剪成视频。
// - 桌面直播（OBS 在推流）开播时，叫 OBS 同时在本机录一份，录到 dir；停播（和直播记录一样，连着 3 分钟不在播）才停。
// - 一场直播录成一个文件，中途不切段（切一次 OBS 就丢几秒画面和声音）。
// - dir 里的录像加起来超过 maxBytes，就从最早的一场开始删，删到上限以内；正在录的那一个不删。
// - 同一时间只有一个服务实例管录像：标记文件里记着开录的进程号，那个进程还活着、又不是自己，就不碰。
// - 只管自己开的录像：主播自己在 OBS 里点了录像，这里不停它、不切它。
// - 录的设置跟着 OBS（一般是“和推流一样”），不另开一路编码，不给直播添负担。
//
// 两条安全线：
// - 只在自己的目录里删东西：第一次开录时在 dir 里放一个标记文件 MARKER，prune 只认有这个标记的目录。
//   目录配错了（比如指到了“影片”文件夹）也不会删掉别的视频。
// - 只在录的时候把 OBS 的录像目录换到 dir，停了换回原来的。原来的目录记在标记文件里，服务中途重启也换得回去；
//   重启后看到 OBS 正往 dir 里录，就知道那是自己开的，接着管（停录、清旧的）。
import { mkdir, readdir, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJson } from '../platform/agent/jsonfile.mjs';

export const REC = { maxBytes: 10 * 1024 ** 3, grace: 180e3, every: 10e3, settle: 1500 };
export const MARKER = '.media-recordings.json';
const VIDEO = /\.(mkv|mp4|mov|flv|ts|m4v)$/i;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// 同一个目录：软链解开再比（经软链和真实路径两种写法要认成同一个）
const real = p => realpath(p).catch(() => path.resolve(p));
const samePath = async (a, b) => !!a && !!b && (await real(a)) === (await real(b));

// 目录里的录像，从早到晚
export async function listRecordings(dir) {
  let names = [];
  try { names = (await readdir(dir)).filter(n => VIDEO.test(n) && !n.startsWith('.')); } catch { return []; }
  const out = [];
  for (const name of names) {
    try { const s = await stat(path.join(dir, name)); out.push({ name, bytes: s.size, start: s.birthtimeMs || s.mtimeMs, end: s.mtimeMs }); } catch { /* 刚被删 */ }
  }
  return out.sort((a, b) => a.start - b.start);
}

// 超过上限就从最早的删；keep 是正在录的那个文件名，不删。目录里没有标记文件就什么都不删。
export async function prune(dir, { maxBytes = REC.maxBytes, keep = '' } = {}) {
  const files = await listRecordings(dir), gone = [];
  let total = files.reduce((n, f) => n + f.bytes, 0);
  const mark = await readJson(path.join(dir, MARKER), null);
  if (!mark || mark.foreign) return { total, gone };
  for (const f of files) {
    if (total <= maxBytes) break;
    if (f.name === keep) continue;
    try { await unlink(path.join(dir, f.name)); total -= f.bytes; gone.push(f.name); } catch { /* 删不掉就下次 */ }
  }
  return { total, gone };
}

// obs()：OBS 连接（obs.mjs），用它的 record(请求, 数据)；dir：录到哪；limits：改上面那几个数（测试用）。
export function createRecorder({ obs, dir, limits = {}, pid = process.pid } = {}) {
  const L = { ...REC, ...limits }, marker = path.join(dir, MARKER);
  let ours = false, offSince = 0, lastAt = 0, busy = false, note = '';
  const request = (type, data) => obs().record(type, data);

  async function start() {
    await mkdir(dir, { recursive: true });
    const before = (await request('GetRecordDirectory').catch(() => ({}))).recordDirectory || '';
    const saved = await readJson(marker, null);
    // 上次没换回去就重启了：标记里记的才是真正原来的目录，别拿自己的目录盖掉它
    // 头一回用这个目录时里面已经有别的视频（配到了「影片」之类）：记下来，这个目录永远只录不删
    const foreign = saved ? !!saved.foreign : (await listRecordings(dir)).length > 0;
    await writeJson(marker, { restoreTo: (await samePath(before, dir)) ? saved?.restoreTo || '' : before, owner: pid, ...(foreign ? { foreign } : {}) }, { mode: 0o644 });
    await request('SetRecordDirectory', { recordDirectory: dir });
    try { await request('StartRecord'); } catch (error) {
      // 没开录成：录像目录马上换回去，不然主播之后手动录的会落在这里、过后被清掉
      if (before && !(await samePath(before, dir))) await request('SetRecordDirectory', { recordDirectory: before }).catch(() => {});
      throw error;
    }
    ours = true; note = '';
  }
  async function stop(active) {
    if (active) await request('StopRecord');
    ours = false; offSince = 0;
    const restoreTo = (await readJson(marker, null))?.restoreTo;
    if (restoreTo && !(await samePath(restoreTo, dir))) await request('SetRecordDirectory', { recordDirectory: restoreTo }).catch(() => {});
    await sleep(L.settle);   // 等 OBS 把最后一段写完再清
    await prune(dir, { maxBytes: L.maxBytes });
  }
  // 别的实例（还活着的另一个服务进程）开的录像，这里不管
  const other = async () => { const o = (await readJson(marker, null))?.owner; return !!o && o !== pid && alive(o); };

  return {
    status: () => ({ recording: ours, dir, note }),
    // 服务的心跳里叫：live 现在在不在播，streaming OBS 自己在不在推流。每 every 毫秒真正看一次。
    async tick(now, { live, streaming }) {
      if (busy || now - lastAt < L.every) return;
      busy = true; lastAt = now;
      try {
        if (!obs()?.status().connected) return;
        const st = await request('GetRecordStatus');
        // 服务重启过：OBS 正往我们的目录里录，那就是我们开的
        if (st.outputActive && !ours && await samePath((await request('GetRecordDirectory').catch(() => ({}))).recordDirectory, dir) && !(await other())) {
          ours = true;
          await writeJson(marker, { ...(await readJson(marker, {})), owner: pid }, { mode: 0o644 });
        }
        if (ours && await other()) ours = false;
        if (live && streaming) {
          offSince = 0;
          if (!st.outputActive) return await start();
          if (!ours) return;
          await prune(dir, { maxBytes: L.maxBytes, keep: (await listRecordings(dir)).at(-1)?.name || '' });
        } else if (ours) {
          offSince ||= now;
          if (now - offSince >= L.grace) await stop(st.outputActive);
        }
      } catch (e) { note = `录像：${e.message}`.slice(0, 200); }
      finally { busy = false; }
    },
  };
}
