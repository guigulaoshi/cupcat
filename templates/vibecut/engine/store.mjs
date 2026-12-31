// 剪辑的工程文件读写和锁：工程文件是唯一的原本，界面（经服务）和 Agent 的命令行都从这里读、往这里写。
// 版本（rev）是文件内容的指纹：写的时候带上读到时的版本，文件中途被别人改过就不写（StaleError），重新读了再做，不覆盖对方的改动。
// 锁是带期限的租约，记在工程旁边的 <工程>.lock：Agent 的命令在跑时不停续期，结束后留一秒左右；没人续期就自己过期，进程死了也不会一直锁着。
// 界面不占锁；锁着的时候界面的写入被拒（LockedError），Agent 的写入照常。
import { readFile, writeFile, unlink, open, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fromOtio, toOtioString } from './core/otio.mjs';
import { validate } from './core/schema.mjs';
import { IS_WIN, renameRetry } from './tools/portable.mjs';
import { keepPast } from './past.mjs';

// 租约一次续多久、多久续一次、命令结束后还留多久（毫秒；最后这个测试里用 VIBECUT_GRACE_MS 调短）
export const LEASE_MS = 10000, RENEW_MS = 2500, GRACE_MS = Number(process.env.VIBECUT_GRACE_MS) || 1000;
// 写入那一下的互斥：等多久、别人的多久算丢下不管的（毫秒）
const WRITE_WAIT_MS = 5000, WRITE_STALE_MS = 5000;

export class StaleError extends Error { constructor(rev) { super('工程文件被别人改过了，重新读了再做'); this.name = 'StaleError'; this.rev = rev; } }
export class LockedError extends Error { constructor(lock) { super(`${lock.who} 正在改这个工程`); this.name = 'LockedError'; this.lock = lock; } }

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const revOf = text => createHash('sha1').update(text).digest('hex').slice(0, 16);
const lockFile = file => `${file}.lock`;

// 读：回 { project, rev, text }
export async function readDoc(file) {
  const text = await readFile(file, 'utf8');
  return { project: fromOtio(JSON.parse(text)), rev: revOf(text), text };
}

// 现在谁锁着：{ who, token, until, doing, what }，没锁（或者过期了）回 null。
// doing 是同一个 who 正占着的每一条在做什么（{ 令牌: { what, at 开始的时候, until } }）；what 是其中最晚开始、说了在做什么的那条（界面上显示它）
export async function lockState(file, now = Date.now()) {
  let lock;
  try { lock = JSON.parse(await readFile(lockFile(file), 'utf8')); } catch { return null; }
  if (!lock || typeof lock.who !== 'string' || !(lock.until > now)) return null;
  const live = Object.values(lock.doing || {}).filter(d => d?.what && d.until > now).sort((a, b) => b.at - a.at);
  return { ...lock, what: live[0]?.what || '' };
}

// 进程还在不在
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
// 写入那一下只让一个进程进：建得出 <工程>.writing（里面写着自己的进程号）的进，别人等。
// 闸门是死掉的进程留下的才清，而且清之前先拿到清理权（<工程>.writing.break，同一时刻只有一个进程拿得到），拿到以后再确认一遍才删：
// 活着的进程不会删别人的闸门，死掉的闸门在被清之前不会变，所以不会删错
export async function exclusive(file, fn, io = {}) {
  const gate = `${file}.writing`, breaker = `${gate}.break`, end = Date.now() + (io.wait ?? WRITE_WAIT_MS);
  for (;;) {
    const got = await claim(gate, io);
    if (got === true) break;
    if (await dead(gate)) {
      if (await claim(breaker, io) === true) {
        try { if (await dead(gate)) await drop(gate, io); } finally { await drop(breaker, io); }
        continue;
      }
      if (await dead(breaker)) await drop(breaker, io);
    }
    if (Date.now() > end) throw got.code === 'EEXIST' ? new Error('工程文件一直有人在写，写不进去') : got;
    await sleep(15);
  }
  try { return await fn(); } finally { await drop(gate, io); }
}
// 建一个写着自己进程号的文件：建得出回 true；那里已经有了、或者（Windows）刚删掉的还在收尾、被别的程序短暂占着，回那个错，等一会儿再来；别的错抛出去
const BUSY = ['EPERM', 'EACCES', 'EBUSY'];
async function claim(path, { win = IS_WIN, create = open } = {}) {
  let h;
  try { h = await create(path, 'wx'); } catch (error) {
    if (error.code === 'EEXIST' || (win && BUSY.includes(error.code))) return error;
    throw error;
  }
  try { await h.writeFile(String(process.pid)); } finally { await h.close(); }
  return true;
}
// 删闸门：Windows 上被别的程序短暂占着删不掉就过一会儿再删，不然进程还活着、闸门留在那里，谁都写不进去
async function drop(path, { win = IS_WIN, remove = unlink } = {}) {
  await renameRetry(path, '', { tries: win ? 10 : 1, doRename: () => remove(path) }).catch(() => {});
}
// 闸门是不是丢下不管的：写着的进程不在了；没写进程号（刚建、还没写进去）的放了 WRITE_STALE_MS 还这样也算
async function dead(gate) {
  try {
    const [text, info] = await Promise.all([readFile(gate, 'utf8'), stat(gate)]);
    const pid = Number(text);
    return pid > 0 ? !alive(pid) : Date.now() - info.mtimeMs > WRITE_STALE_MS;
  } catch { return false; }
}
export async function replaceFile(file, text) {
  const part = `${file}.${randomUUID().slice(0, 8)}.part`;
  await writeFile(part, text);
  await renameRetry(part, file);
}

// 写：rev 是读到时的版本（新建文件给 null）；who 是谁在写（'ui' 被锁挡住，别的不挡）。回 { rev }
// what 是在做什么（不给就用锁上写的那句），记进历史；写之前的样子先留一份（past.mjs），留不成不耽误写
export async function writeDoc(file, project, { rev, who = 'agent', what = '', back = '' } = {}) {
  const problems = validate(project);
  if (problems.length) throw new Error(`工程不对，不存：${problems.slice(0, 3).join('；')}`);
  const text = toOtioString(project);
  return exclusive(file, async () => {
    const lock = who === 'ui' ? await lockState(file) : null;
    if (lock) throw new LockedError(lock);
    const was = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; }), now = was == null ? null : revOf(was);
    if (now !== (rev ?? null)) throw new StaleError(now);
    if (was != null && was !== text) await keepPast(file, was, { rev: now, to: revOf(text), back, who, what: what || (who === 'ui' ? '' : (await lockState(file))?.what || '') }).catch(error => console.error(`历史没留成：${error.message}`));
    await replaceFile(file, text);
    return { rev: revOf(text) };
  });
}

// 占住：回 { release() }。在跑的时候自己续期；release 以后再留 GRACE_MS（连着的下一条命令接得上），然后过期。
// 同一个 who 的几条命令可以同时占着：谁在跑谁续期（锁上记的是最后续期的那条），一条放手时别的还在跑的照样续着，最后一条放手才开始倒数。
// what 是这一条在做什么（「降噪「旁白」」这样的一句，界面锁着时顶上显示），记在锁的 doing 里，放手时去掉。
// lease、renew、grace 不给就是上面那几个数（测试给小的）
export async function hold(file, who = 'agent', { lease = LEASE_MS, renew = RENEW_MS, grace = GRACE_MS, what = '' } = {}) {
  const token = randomUUID(), path = lockFile(file), at = Date.now();
  const current = async () => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } };
  // 同一个 who 别的几条还在做的照抄，过期的去掉，自己那条也去掉
  const others = (lock, now) => Object.fromEntries(Object.entries(lock?.who === who && lock.until > now ? lock.doing || {} : {}).filter(([k, d]) => k !== token && d?.until > now));
  // 读锁、改锁、写回在锁文件自己的闸门里做，几个进程同时续期、放手不互相盖掉
  const write = (until, first = false) => exclusive(path, async () => {
    const lock = await current();
    if (first && lock && lock.who !== who && lock.until > Date.now()) throw new LockedError(await lockState(file));
    const doing = others(lock, Date.now());
    doing[token] = { what, at, until: typeof until === 'function' ? until(lock) : until };
    await replaceFile(path, JSON.stringify({ who, token, pid: process.pid, until: doing[token].until, doing }));
  });
  const now = await lockState(file);
  if (now && now.who !== who) throw new LockedError(now);
  await write(Date.now() + lease, true);
  let done = false, ticking = null;
  const timer = setInterval(() => {
    if (done || ticking) return;
    ticking = (async () => {
      const lock = await current();
      if (lock && lock.who !== who && lock.until > Date.now()) return;
      await write(l => Math.max(Date.now() + lease, l?.until || 0));
    })().catch(() => {}).finally(() => { ticking = null; });
  }, renew);
  timer.unref();
  return {
    async release() {
      if (done) return;
      done = true;
      clearInterval(timer);
      // 正在续期的那一下写完再放手，免得它在放手之后又把自己写回去
      await ticking;
      await exclusive(path, async () => {
        const lock = await current();
        if (lock?.who !== who) return;
        // 自己是最后一条：开始倒数。同 who 还有别的在跑：锁留到它们各自续到的时候（下一次续期前不能先过期）。自己在做的那句都去掉
        const rest = others(lock, Date.now());
        const until = Math.max(Date.now() + grace, ...Object.values(rest).map(d => d.until));
        await replaceFile(path, JSON.stringify({ ...lock, until, doing: rest }));
      }).catch(() => {});
    },
  };
}

// Agent 改一步：占住、读、fn(工程) 回新工程（或者 { project, result }）、写；写的时候被别人抢先了就重新读了再做。回 { project, rev, result }。
// 外面已经占住了（一条命令从头占到尾）就给 held: true，这里不再占
export async function edit(file, fn, { who = 'agent', tries = 5, held = false, what = '', back = '' } = {}) {
  const lease = held ? { release: async () => {} } : await hold(file, who, { what });
  try {
    for (let i = 0; ; i++) {
      const { project, rev } = await readDoc(file);
      const out = await fn(project), next = out?.project ? out : { project: out };
      try { return { project: next.project, result: next.result, ...(await writeDoc(file, next.project, { rev, who, what, back })) }; } catch (error) {
        if (!(error instanceof StaleError) || i >= tries - 1) throw error;
      }
    }
  } finally { await lease.release(); }
}
