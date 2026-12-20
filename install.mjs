#!/usr/bin/env node
// 把自媒体全家装进 CatBox（macOS / Windows 通用）：
//   node install.mjs [CatBox 根目录]        默认：在 CatBox 的对话里跑就是那一套（CATBOX_EDIT_DIR 往上找），否则 ~/CatBox
// macOS：把自媒体、直播、剪辑三个模板和审稿技能链进 <根>/templates、<根>/skills，建「自媒体」对话，CatBox 在跑就加进左栏。
// Windows：自媒体与直播暂只支持 macOS，只链剪辑和审稿技能；剪辑照 templates/vibecut/SKILL.md 单独用。
// 已存在的同名实体目录不动，只提示。Windows 上用目录联接（junction），不要管理员权限。
import { cpSync, existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
// 在 CatBox 对话里跑：从这段对话的目录往上找带 platform/ 的那一层，装进正在用的这一套（另起的测试实例也不会装进 ~/CatBox）
function rootOfChat(dir) {
  for (let d = dir ? path.resolve(dir) : ''; d && path.dirname(d) !== d; d = path.dirname(d)) if (existsSync(path.join(d, 'platform', 'server.mjs'))) return d;
  return '';
}
const root = path.resolve(process.argv[2] || rootOfChat(process.env.CATBOX_EDIT_DIR) || path.join(homedir(), 'CatBox'));
if (!existsSync(path.join(root, 'platform'))) { console.error(`找不到 ${path.join(root, 'platform')}，先装 CatBox：https://github.com/guigulaoshi/catbox`); process.exit(1); }

function link(part) {
  const src = path.join(here, part), dst = path.join(root, part);
  mkdirSync(path.dirname(dst), { recursive: true });
  let st = null; try { st = lstatSync(dst); } catch { /* 没有 */ }
  if (st && !st.isSymbolicLink()) { console.log(`跳过 ${part}：${dst} 已经是实体目录`); return; }
  if (st) { if (path.resolve(path.dirname(dst), readlinkSync(dst)) === src) { console.log(`已链接 ${part}`); return; } rmSync(dst, { force: true, recursive: false }); }
  symlinkSync(src, dst, WIN ? 'junction' : 'dir');
  console.log(`已链接 ${part}`);
}

const parts = WIN ? ['templates/vibecut', 'skills/video-writing'] : ['templates/media', 'templates/live', 'templates/vibecut', 'skills/video-writing'];
for (const p of parts) link(p);

if (WIN) {
  console.log(`\n这台是 Windows：直播和多平台数据暂只支持 macOS，没装。剪辑可以单独用：\n  node "${path.join(root, 'templates', 'vibecut', 'compat', 'open-ui.mjs')}" <视频目录>\n详见 ${path.join(root, 'templates', 'vibecut', 'SKILL.md')}。`);
  process.exit(0);
}

const chatDir = path.join(root, 'chats', 'media');
mkdirSync(path.join(chatDir, '.catbox'), { recursive: true });
if (!existsSync(path.join(chatDir, '.catbox', 'chat.json'))) {
  writeFileSync(path.join(chatDir, '.catbox', 'chat.json'), `${JSON.stringify({ id: 'media', name: '自媒体', template: 'media' }, null, 2)}\n`);
  console.log(`已建对话 ${chatDir}`);
}
const profile = path.join(here, 'templates/media/media/config/profile.json');
if (!existsSync(profile)) {
  cpSync(path.join(here, 'templates/media/media/config/profile.example.json'), profile);
  console.log(`已放主播资料模板：${profile}（填名字和各平台直播间地址，第一次起服务时导入）`);
}
const explicitCustom = Boolean(process.argv[2]) && root !== path.resolve(homedir(), 'CatBox') && !process.env.CATBOX_API && !process.env.CATBOX_PORT;
if (explicitCustom) { console.log(`已安装到自定义目录：起好那套 CatBox 后在左栏「+ 新对话」选目录 ${chatDir} 即可`); process.exit(0); }
const base = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
try {
  const tree = await (await fetch(`${base}/api/tree`, { signal: AbortSignal.timeout(3000) })).json();
  if (JSON.stringify(tree).includes(JSON.stringify(chatDir).slice(1, -1))) console.log('CatBox 里已有这个对话');
  else {
    const r = await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ parent: '', name: '自媒体', dir: chatDir, id: 'media', template: 'media' }) });
    console.log(r.ok ? '已加进 CatBox 左栏' : `没加进左栏（${r.status}）：在左栏「+ 新对话」选目录 ${chatDir} 即可`);
  }
} catch { console.log(`CatBox 没在运行：起来后在左栏「+ 新对话」选目录 ${chatDir} 即可`); }
