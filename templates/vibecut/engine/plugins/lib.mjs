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
