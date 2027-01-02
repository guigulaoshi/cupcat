// 自带的处理插件共用的几个小帮手：读宿主给的 JSON、跑外面的工具、交回结果。插件的规矩见 core/plugins.mjs。
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { findMainRoot } from '../core/root.mjs';
import { python } from '../tools/portable.mjs';
import { toolPath } from '../tools/tool-dirs.mjs';

// 宿主从标准输入给的 { input, work, params, models, fps, range?, … }
export async function read() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return JSON.parse(text);
}
// 结果写在标准输出最后一行
export const done = result => console.log(JSON.stringify(result));
// 跑一个工具，出错把它最后几行话带出来
export const run = (cmd, args, env = {}) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 26, env: { ...process.env, ...env } }, (e, stdout, stderr) => e ? reject(new Error(String(stderr || e.message).trim().split('\n').slice(-3).join(' '))) : resolve(stdout)));
// 一个文件的声音解成单声道 16 位采样（从第 0 秒算起，晚开头的前面补静音）
export const samplesOf = (file, rate = 16000) => new Promise((resolve, reject) => execFile(ffmpeg(), ['-v', 'error', '-i', file, '-vn', '-af', `aresample=${rate}:async=1:first_pts=0`, '-ac', '1', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 1 << 30 }, (e, out, err) => e ? reject(new Error(String(err || e.message).trim().split('\n').pop())) : resolve(new Int16Array(out.buffer.slice(out.byteOffset, out.byteOffset + (out.length & ~1))))));
// ebur128 量出来的整体响度和真峰值；单声道按双声道里两边一样响量（dualmono），跟导出放成双声道时一样响
export async function loudnessOf(file) {
  const err = await new Promise((resolve, reject) => execFile(ffmpeg(), ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true:dualmono=true', '-f', 'null', '-'], { maxBuffer: 1 << 26 }, (e, _o, stderr) => e ? reject(new Error(String(stderr).trim().split('\n').slice(-2).join(' '))) : resolve(String(stderr))));
  const sum = err.slice(err.lastIndexOf('Summary'));
  const num = re => Number((sum.match(re) || [])[1]);
  return { lufs: num(/I:\s+(-?[\d.]+|-inf) LUFS/), tp: num(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}
// 命令写在环境变量里时按空格拆开，带空格的路径用双引号括起来；没写用 fallback
export const splitCommand = text => [...String(text).matchAll(/"([^"]*)"|\S+/g)].map(m => m[1] ?? m[0]);
export const command = (env, fallback) => process.env[env] ? splitCommand(process.env[env]) : typeof fallback === 'function' ? fallback() : fallback;
// 仓库主目录（模型、Python 环境都在它的 .local 下）和剪辑技能的脚本
export const root = findMainRoot();
export const script = name => fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url));
// 跑脚本用哪个 Python：使用者指定的（VIBECUT_PYTHON）→ 工具自己的虚拟环境（依赖都装在那里，系统的 python3 多半没装）→ 系统的。
// rel 是「工具名/venv」。must 写着少了它怎么办的，没有这个环境就报这句，不拿系统的凑合
export function pythonIn(rel, { must = '', ...where } = {}) {
  const own = process.env.VIBECUT_PYTHON;
  if (own) return splitCommand(own);
  const venv = toolPath(`${rel}/bin/python`, where);
  if (existsSync(venv)) return [venv];
  if (must) throw new Error(must);
  return python();
}
export const ffmpeg = () => process.env.VIBECUT_FFMPEG || 'ffmpeg';
export const fail = e => { console.error(e.message); process.exit(1); };
export { path };
