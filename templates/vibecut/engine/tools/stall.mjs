// 起 ffmpeg 这类活防着卡住：多久没进展就停掉，最多做几遍。导出、分段、小段、挡脸、动画、找脸都用这一套。
// ffmpeg 偶尔会起来以后一直不动，不出错也不退；不管它，排在后面的活全等着。
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { children } from './plugins.mjs';

export const STALL_MS = 120000, TRIES = 3;
const stuck = what => Object.assign(new Error(what), { stuck: true });
const lastLines = err => err.trim().split('\n').slice(-3).join(' ');

// 等 promise，超过 ms 毫秒抛卡住（stuck）；promise 自己还在跑，要停的由调用的人停
export function within(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(stuck(what)), ms); })]).finally(() => clearTimeout(timer));
}
// 文件现在什么样：在往里写就会变
export const fileSign = file => stat(file).then(s => `${s.size}:${s.mtimeMs}`, () => '');
// 等 promise 做完，不看总共花多久：每过 stall 毫秒看一眼 sign()，跟上回一样就算卡住，抛 stuck
export async function watching(promise, { stall = STALL_MS, sign, what }) {
  for (let seen = null; ;) {
    try { return await within(promise, stall, what); } catch (e) {
      if (!e.stuck) throw e;
      const now = String(await sign());
      if (now === seen) throw e;
      seen = now;
    }
  }
}
// 做 once(第几遍)，卡住了重来，最多 TRIES 遍；别的错、取消了不重来
export async function tries(once, what, { signal } = {}) {
  for (let n = 1; ; n++) {
    signal?.throwIfAborted();
    try { return await once(n); } catch (e) {
      if (!e.stuck) throw e;
      if (n >= TRIES) throw new Error(`${what}：ffmpeg 卡住不动，试了 ${n} 遍`);
    }
  }
}

// 跑一次 ffmpeg，跑完才回：卡住了停掉重来。file 是它写的文件（看它长没长），what 是出错时开头那句
export const ffmpeg = (args, { signal, stall = STALL_MS, file = args.at(-1), what }) => tries(async () => {
  const child = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL', windowsHide: true });
  let err = '';
  children.add(child);
  child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-4000); });
  const over = new Promise((yes, no) => { let bad = null; child.once('error', e => { bad = e; if (child.pid == null) no(e); }); child.once('close', code => (bad ? no(bad) : yes(code))); });
  over.catch(() => {});
  try {
    const code = await watching(over, { stall, sign: async () => `${err.length}|${await fileSign(file)}`, what });
    if (code !== 0) throw new Error(`${what}：${lastLines(err) || `退出码 ${code}`}`);
  } catch (e) {
    if (e.stuck) { child.kill('SIGKILL'); await within(over, 5000, '').catch(() => {}); }
    throw e;
  } finally { children.delete(child); }
}, what, { signal });
