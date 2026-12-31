#!/usr/bin/env node
// 把自媒体全家装进 CatBox（macOS / Windows 通用）：
//   node install.mjs [CatBox 根目录] [--port <主服务端口> | --api <地址>]
//   装到哪一套：给了根目录就是它；给了 --port / --api（或命令前写了 CATBOX_PORT=…）就问那一套自己在哪；
//   都没给：在 CatBox 的对话里跑就是那一套（CATBOX_EDIT_DIR 往上找），否则 ~/CatBox。
//   在对话里替另一套装时，对话继承来的 CATBOX_API、CATBOX_EDIT_DIR 指的是外面这一套，一律让位给明确给的参数
// macOS：把自媒体、直播、剪辑三个模板和审稿技能链进 <根>/templates、<根>/skills，建「哈基杯」对话，CatBox 在跑就加进左栏。
// Windows：直播暂只支持 macOS，不链；数据页、剪辑和审稿技能照常装。
// 已存在的同名实体目录不动，只提示。Windows 上用目录联接（junction），不要管理员权限。
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { IS_WIN as WIN, python } from './scripts/portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// 在 CatBox 对话里跑：从这段对话的目录往上找带 platform/ 的那一层，装进正在用的这一套（另起的测试实例也不会装进 ~/CatBox）
function rootOfChat(dir) {
  for (let d = dir ? path.resolve(dir) : ''; d && path.dirname(d) !== d; d = path.dirname(d)) if (existsSync(path.join(d, 'platform', 'server.mjs'))) return d;
  return '';
}
const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] || '' : ''; };
const portArg = flag('--port'), apiArg = flag('--api'), rootArg = args[0] || '';
// 对话里继承来的 CATBOX_API 是对话所在那一套；命令前另写了 CATBOX_PORT 而它跟 CATBOX_API 的端口不一样，就是要装另一套
const inherited = process.env.CATBOX_API || '', envPort = process.env.CATBOX_PORT || '';
const portOf = u => { try { return new URL(u).port; } catch { return ''; } };
const envPicked = envPort && !(inherited && portOf(inherited) === String(envPort));
const target = apiArg || (portArg && `http://127.0.0.1:${portArg}`) || (envPicked && `http://127.0.0.1:${envPort}`) || '';
const base = (target || inherited || `http://127.0.0.1:${envPort || 4500}`).replace(/\/$/, '');
// 指了另一套又没给根目录：问那一套它的对话放在哪，往上找到它的根
async function rootOfServer(api) {
  try { const t = await (await fetch(`${api}/api/tree`, { signal: AbortSignal.timeout(3000) })).json(); return rootOfChat(t?.chats); } catch { return ''; }
}
const asked = !rootArg && target ? await rootOfServer(base) : '';
if (!rootArg && target && !asked) { console.error(`连不上 ${base}，不知道那一套装在哪：先把它起来，或者直接给根目录（node install.mjs <CatBox 根目录> --port …）`); process.exit(1); }
const root = path.resolve(rootArg || asked || rootOfChat(process.env.CATBOX_EDIT_DIR) || path.join(homedir(), 'CatBox'));
// 桌面免安装版（dmg / zip）的程序在应用里面，外面的 ~/CatBox 只有 chats/、templates/、skills/，没有 platform/
const packaged = ['chats', 'templates', 'skills'].every(d => existsSync(path.join(root, d)));
if (!packaged && !existsSync(path.join(root, 'platform'))) { console.error(`找不到 ${path.join(root, 'platform')}，先装 CatBox：https://github.com/guigulaoshi/catbox`); process.exit(1); }

function link(part) {
  const src = path.join(here, part), dst = path.join(root, part);
  mkdirSync(path.dirname(dst), { recursive: true });
  let st = null; try { st = lstatSync(dst); } catch { /* 没有 */ }
  if (st && !st.isSymbolicLink()) { console.log(`跳过 ${part}：${dst} 已经是实体目录`); return; }
  if (st) { if (path.resolve(path.dirname(dst), readlinkSync(dst)) === src) { console.log(`已链接 ${part}`); return; } rmSync(dst, { force: true, recursive: false }); }
  symlinkSync(src, dst, WIN ? 'junction' : 'dir');
  console.log(`已链接 ${part}`);
}

const parts = WIN ? ['templates/media', 'templates/vibecut', 'skills/video-writing'] : ['templates/media', 'templates/live', 'templates/vibecut', 'skills/video-writing'];
for (const p of parts) link(p);

if (WIN) {
  console.log('这台是 Windows：直播暂只支持 macOS，没装');
  // Windows 的 Python 不带时区数据，数据页按时区算发布时间要用：没有就装上
  const [bin, ...pre] = python(), py = (...a) => spawnSync(bin, [...pre, ...a], { stdio: 'ignore', windowsHide: true, timeout: 120000 }).status === 0;
  if (!py('-c', "import zoneinfo; zoneinfo.ZoneInfo('UTC')") && !py('-m', 'pip', 'install', '--user', '--quiet', 'tzdata')) console.log(`Python 的时区数据没装上，数据页会读不了发布时间。装好 Python 3 后跑一次：${[bin, ...pre].join(' ')} -m pip install --user tzdata`);
}

let uiLang = '';
for (const tf of [path.join(root, 'chats', '.catbox', 'theme.json'), path.join(root, 'runtime', 'theme.json')]) {
  try { const j = JSON.parse(readFileSync(tf, 'utf8')); if (j?.lang) { uiLang = j.lang; break; } } catch {}
}
const chatName = uiLang === 'en' ? 'CupCat' : '哈基杯';
const chatDir = path.join(root, 'chats', 'media');
mkdirSync(path.join(chatDir, '.catbox'), { recursive: true });
if (!existsSync(path.join(chatDir, '.catbox', 'chat.json'))) {
  writeFileSync(path.join(chatDir, '.catbox', 'chat.json'), `${JSON.stringify({ id: 'media', name: chatName, template: 'media' }, null, 2)}\n`);
  console.log(`已建对话 ${chatDir}`);
}
const profile = path.join(here, 'templates/media/media/config/profile.json');
if (!existsSync(profile)) {
  cpSync(path.join(here, 'templates/media/media/config/profile.example.json'), profile);
  console.log(`已放主播资料模板：${profile}（填名字和各平台直播间地址，第一次起服务时导入）`);
}
// 只给了根目录、没说是哪一套的服务：不去登记（登记到别的服务上，对话会记进那一套）
const explicitCustom = Boolean(rootArg) && !target && root !== path.resolve(homedir(), 'CatBox') && root !== rootOfChat(process.env.CATBOX_EDIT_DIR);
if (explicitCustom) { console.log(`已安装到自定义目录：起好那套 CatBox 后在左栏「+ 新对话」选目录 ${chatDir} 即可`); process.exit(0); }
try {
  // 登记前核对：那一套的对话目录得是这里，不然不登记（免得记进别的那一套）
  const there = await rootOfServer(base);
  if (there && path.resolve(there) !== root) { console.log(`${base} 是另一套（${there}），没登记：起好 ${root} 那一套后在左栏「+ 新对话」选目录 ${chatDir} 即可`); process.exit(0); }
  const tree = await (await fetch(`${base}/api/tree`, { signal: AbortSignal.timeout(3000) })).json();
  if (JSON.stringify(tree).includes(JSON.stringify(chatDir).slice(1, -1))) console.log('CatBox 里已有这个对话');
  else {
    const r = await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ parent: '', name: chatName, dir: chatDir, id: 'media', template: 'media' }) });
    console.log(r.ok ? '已加进 CatBox 左栏' : `没加进左栏（${r.status}）：在左栏「+ 新对话」选目录 ${chatDir} 即可`);
  }
} catch { console.log(`CatBox 没在运行：起来后在左栏「+ 新对话」选目录 ${chatDir} 即可`); }
