// 自带的处理插件共用的几个小帮手：读宿主给的 JSON、跑外面的工具、交回结果。插件的规矩见 core/plugins.mjs。
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findMainRoot } from '../core/root.mjs';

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
export const command = (env, fallback) => process.env[env] ? splitCommand(process.env[env]) : fallback;
// 仓库主目录（模型、Python 环境都在它的 .local 下）和剪辑技能的脚本
export const root = findMainRoot();
export const script = name => fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url));
export const ffmpeg = () => process.env.VIBECUT_FFMPEG || 'ffmpeg';
export const fail = e => { console.error(e.message); process.exit(1); };
export { path };
