// 量素材晃不晃：剪辑命令行的 look 和手机「素材」页共用。一次把没量过的几条交给 scripts/steady_video.py，量好一条存一条，
// 存在项目的 project/.cache/steady/<指纹>.json（指纹是真实路径、大小、修改时间），同一个文件不重复量；删了会重新量。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { steadyParts } from '../core/steady.mjs';
import { splitCommand } from '../plugins/lib.mjs';
import { ensureModels } from './models.mjs';
import { renameRetry, venvPython } from './portable.mjs';
import { toolPath } from './tool-dirs.mjs';

const VERSION = 2;   // 量法变了就加一，存着的作废
const script = fileURLToPath(new URL('../../scripts/steady_video.py', import.meta.url));
export const lookDir = home => path.join(home, 'project', '.cache', 'steady');
const command = () => (process.env.VIBECUT_STEADY ? splitCommand(process.env.VIBECUT_STEADY) : [venvPython(toolPath('birefnet-portrait/venv')), script]);
// 这台电脑量不量得了（环境跟抠像同一个）
export const canLook = () => !!process.env.VIBECUT_STEADY || existsSync(command()[0]);

async function keyOf(file) {
  const real = await realpath(file), s = await stat(real);
  return createHash('sha1').update(JSON.stringify([VERSION, real, s.size, s.mtimeMs])).digest('hex').slice(0, 20);
}
// 量过的：回 [{ from, to, kind }]；没量过回 null；量不了的（坏文件）回 []
export async function looked(file, dir) { const x = await raw(file, dir); return x && (x.half ? steadyParts(x.half, x.seconds) : []); }
// 量出来的原样：{ half（每半秒晃多少）, sharp（每半秒多清楚，1 是这条最清楚的）, seconds } 或 { error }；没量过回 null
export async function raw(file, dir) { try { return JSON.parse(await readFile(path.join(dir, `${await keyOf(file)}.json`), 'utf8')); } catch { return null; } }
// 把没量过的量完。onDone(文件, 几段) 量好一条叫一次；signal 停下。slow 是给后台用的：让着别的活
export async function lookAll(files, dir, { onDone = () => {}, signal, slow = false, log } = {}) {
  const want = [];
  for (const f of new Set(files)) { const had = await looked(f, dir); if (had) onDone(f, had); else want.push(f); }
  if (!want.length) return;
  if (!canLook()) throw new Error('量晃动要的 Python 环境没装：照功能清单（features/registry.json）里 visual.steady-raft 的 setup 装');
  if (!process.env.VIBECUT_STEADY) await ensureModels(['raft-small'], { log });
  signal?.throwIfAborted();
  await mkdir(dir, { recursive: true });
  const [cmd, ...pre] = command(), child = spawn(cmd, [...pre, '--look', ...want], { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL', windowsHide: true });
  if (slow && child.pid) try { os.setPriority(child.pid, 10); } catch { /* 让不了就算了 */ }
  let rest = '', err = '', saving = Promise.resolve();
  const told = new Set();
  const line = text => {
    let x; try { x = JSON.parse(text); } catch { return; }
    if (!want.includes(x.file)) return;
    told.add(x.file);
    saving = saving.then(async () => {
      const at = path.join(dir, `${await keyOf(x.file)}.json`), part = `${at}.${process.pid}.part`;
      await writeFile(part, JSON.stringify(x.half ? { half: x.half, sharp: x.sharp || [], seconds: x.seconds } : { error: String(x.error || '') })); await renameRetry(part, at);
      onDone(x.file, x.half ? steadyParts(x.half, x.seconds) : []);
    });
    saving.catch(() => {});
  };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', d => { rest += d; const lines = rest.split('\n'); rest = lines.pop(); lines.forEach(line); });
  child.stderr.on('data', d => { err = (err + d).slice(-2000); });
  const [code, killed] = await new Promise((ok, no) => { child.once('error', no); child.once('close', (...x) => ok(x)); });
  await saving;
  // 被系统杀掉、自己崩了的没有退出码
  if (code !== 0) throw new Error(`没量成：${err.trim().split('\n').at(-1) || (killed ? `进程没了（${killed}）` : `退出码 ${code}`)}`);
  const lost = want.filter(f => !told.has(f));
  if (lost.length) throw new Error(`没量成：有 ${lost.length} 条没回话，第一条是 ${path.basename(lost[0])}`);
}
