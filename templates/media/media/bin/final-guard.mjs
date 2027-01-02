#!/usr/bin/env node
// 发布上传前的兜底：Claude Code 的 PreToolUse 钩子（Bash）。命令里调了前台操控脚本的 paste / type、参数路径指向某个视频项目的 final/（目录或其中的 mp4），
// 就对要传的成片跑剪辑命令行的核对（vibecut/engine/tools/deliver.mjs 的 verifyExport）：成片里记的工程版本要等于工程现在的版本。
// 给的是 final/ 目录就查里面每个 mp4；成片按交付规则（finalPath）对上是哪一版工程就跟那一版比，对不上名字的跟项目里任一版工程比。
// 命令里先赋的变量（F=…）、通配符会展开；final/ 路径里还有展不开的变量、命令替换，拦下要求写全路径。
// 没过以退出码 2 拦下，原因写到标准错误回给 Agent；项目没有剪辑工程、命令不相干的一律放行。
// 用法：在 Claude Code 设置的 hooks.PreToolUse 里登记 { matcher: "Bash", hooks: [{ type: "command", command: "node <本文件>" }] }；
//   自己试：echo '{"tool_name":"Bash","tool_input":{"command":"mac-input paste <路径>"},"cwd":"<目录>"}' | node <本文件>
import { glob, readdir, stat, realpath } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// 按 shell 的规矩切词：单双引号、反斜杠转义；分号、与或、管道、换行也当分隔
export function words(cmd) {
  const out = [];
  let cur = '', has = false, q = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") { if (ch === "'") q = ''; else cur += ch; continue; }
    if (q === '"') { if (ch === '"') q = ''; else if (ch === '\\' && i + 1 < cmd.length && '"\\$`'.includes(cmd[i + 1])) cur += cmd[++i]; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < cmd.length) { cur += cmd[++i]; has = true; continue; }
    // 后面紧跟着路径的 $(…) 是这个词的一部分，不能在括号处切开（切开后剩半截路径，会当成不存在的文件放行）
    if (ch === '$' && cmd[i + 1] === '(') {
      let depth = 0, j = i + 1;
      for (; j < cmd.length; j++) { if (cmd[j] === '(') depth++; else if (cmd[j] === ')' && !--depth) break; }
      if (j < cmd.length && /[^\s;&|()<>]/.test(cmd[j + 1] || ' ')) { cur += cmd.slice(i, j + 1); has = true; i = j; continue; }
    }
    if (/\s|[;&|()<>]/.test(ch)) { if (has || cur) out.push(cur); cur = ''; has = false; continue; }
    cur += ch; has = true;
  }
  if (has || cur) out.push(cur);
  return out;
}

const home = () => process.env.HOME || homedir();
// 词里的 ~、$HOME 换成家目录，相对路径按命令所在目录算
function toPath(word, cwd) {
  let p = word.replace(/^~(?=$|\/)/, home()).replace(/^\$\{?HOME\}?(?=$|\/)/, home());
  if (!path.isAbsolute(p)) p = path.resolve(cwd, p);
  return path.normalize(p);
}

// 命令里要上传的成片：[{ file, home }]（home 是视频项目目录）；cwd 是命令开始时所在的目录
export async function targets(cmd, cwd) {
  const list = words(cmd);
  if (!list.some((w, i) => i && /^(?:paste|type)$/.test(w))) return [];
  const out = new Map(), vars = new Map();
  const fill = w => w.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => vars.get(a || b) ?? all);
  for (let i = 0; i < list.length; i++) {
    const set = /^(\w+)=(.*)$/s.exec(list[i]);
    if (set) { vars.set(set[1], fill(set[2])); continue; }
    const w = fill(list[i]);
    // 命令里先 cd 了的，后面的相对路径按 cd 到的目录算
    if (w === 'cd' && list[i + 1]) { cwd = toPath(fill(list[++i]), cwd); continue; }
    const p = toPath(w, cwd);
    if (!/(^|[\\/])final([\\/]|$)/.test(p)) continue;
    if (/[*?[]/.test(w) && !(await stat(p).catch(() => null))) {
      let hit = false;
      for await (const f of glob(p)) { hit = true; list.push(f); }
      if (hit) continue;
    }
    const parts = p.split(path.sep), at = parts.lastIndexOf('final');
    if (at < 1) continue;
    const finalDir = parts.slice(0, at + 1).join(path.sep) || path.sep, projectHome = path.dirname(finalDir);
    const info = await stat(p).catch(() => null);
    if (!info) { if (/[$`]/.test(p)) out.set(w, { file: w, unclear: true }); continue; }
    const files = info.isDirectory() && p.replace(/[\\/]+$/, '') === finalDir
      ? (await readdir(p)).filter(f => /\.mp4$/i.test(f) && !f.startsWith('.')).map(f => path.join(p, f))
      : info.isFile() && /\.mp4$/i.test(p) ? [p] : [];
    for (const f of files) out.set(f, { file: f, home: projectHome });
  }
  return [...out.values()];
}

// 查一份成片：回 ''（过了或不归剪辑工程管）或没过的原因
export async function check({ file, home: projectHome, unclear }) {
  if (unclear) return `${file}\n  看不出要传的是哪个文件：把成片的完整路径直接写进命令。`;
  const { versionsOf, finalPath, verifyExport } = await import('../../../vibecut/engine/tools/deliver.mjs');
  const docs = (await versionsOf(path.join(projectHome, 'project'))).map(v => v.file);
  if (!docs.length) return '';
  const real = async f => realpath(f).catch(() => path.resolve(f));
  const me = await real(file);
  let mine = '';
  for (const d of docs) if (await real(await finalPath(d).catch(() => '')) === me) mine = d;
  const results = [];
  for (const d of mine ? [mine] : docs) {
    const r = await verifyExport(d, file);
    if (r.ok) return '';
    results.push(`${path.basename(d)}：${r.reason}`);
  }
  const deliverCmd = `node ${path.resolve(import.meta.dirname, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs')} deliver ${mine || docs[0]}`;
  return `${file}\n  ${results.join('\n  ')}\n  先重新交付成片（${deliverCmd}），给用户看过再上传。`;
}

async function main() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) text += c;
  let input;
  try { input = JSON.parse(text || '{}'); } catch { return 0; }
  const cmd = String(input?.tool_input?.command || '');
  if (input?.tool_name && input.tool_name !== 'Bash') return 0;
  if (!/\s(?:paste|type)\s/.test(cmd) || (!cmd.includes('final') && !/(^|[\\/])final([\\/]|$)/.test(input.cwd || ''))) return 0;
  const list = await targets(cmd, input.cwd || process.cwd()).catch(() => []);
  const bad = [];
  for (const t of list) {
    const why = await check(t).catch(e => `${t.file}\n  核对不了：${e.message}`);
    if (why) bad.push(why);
  }
  if (!bad.length) return 0;
  process.stderr.write(`拦下了：要上传的成片不是从剪辑工程当前版本交付的。\n${bad.join('\n')}\n`);
  return 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) main().then(code => { process.exitCode = code; }, () => { process.exitCode = 0; });
