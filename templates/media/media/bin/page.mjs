#!/usr/bin/env node
// 操作 CatBox 里自媒体「数据」页的平台后台网页（经自媒体挂在 CatBox 应用里的 Agent 控制接口，app/control.mjs）。Agent 用它代替 Chrome 插件、computer use。
//   node templates/media/media/bin/page.mjs tabs                    列出平台标签：开没开、在哪一页
//   node … read <平台> [最多几个]                                             读页面：可点可填的东西编号列出来，再带一段页面上的字
//   node … click <平台> <编号>                                                点它（系统级点击，网页当成真人点）
//   node … type <平台> <编号> <字…>                                           往输入框里打字（先清空；加 --append 接着打）
//   node … key <平台> Enter|Escape|Tab|Backspace|Up|Down|Left|Right|Space    按一个键
//   node … scroll <平台> [像素，默认 600，负的往上] [编号]                       滚动整页或某一块
//   node … go <平台> <地址>   back <平台>   reload <平台>   show <平台>（在「数据」页切到这个标签）   open <平台>
//   node … eval <平台> '<脚本，用 return 交回结果>'                             在网页里跑一段脚本
//   node … shot <平台>                                                       截图，打出图片文件的位置
//   node … match                                                         叫 Agent 把最近的视频重认一遍（哪几条是同一个视频）
//   node … collect [--all]                                               去各平台后台读粉丝和最近一个月的作品（--all：一次性读全部历史作品，要好几分钟）
//   node … upload <平台> <文件…>                                              下次网页弹“选文件”时直接交这些文件（接着 click 上传按钮）
// 平台：douyin weixin xiaohongshu bilibili youtube tiktok（app/accounts.mjs 的 ACCOUNT_HOMES；微博、X 用 Chrome）。CatBox 应用没开时会说一声。
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const [op, platform, ...rest] = process.argv.slice(2);
// match：叫 Agent 把最近的视频重认一遍（哪几条是同一个视频），这个走自媒体的服务，不经过应用
if (op === 'match') {
  const r = await fetch('http://127.0.0.1:4319/api/accounts/match', { method: 'POST', headers: { 'X-Cupcat': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }), signal: AbortSignal.timeout(240000) }).catch(() => null);
  if (!r) { console.error('连不上自媒体的服务'); process.exit(1); }
  const j = await r.json(); console.log(j.error || `认好了：${(j.groups || []).length} 组`); process.exit(j.error ? 1 : 0);
}
if (!op) { console.log(readFileSync(new URL(import.meta.url)).toString().split('\n').filter(l => l.startsWith('//')).join('\n').replace(/^\/\/ ?/gm, '')); process.exit(0); }
let cfg;
// 口令在 CatBox 给这段对话（编号 media）的数据目录 chats/media 里；改名前打开、还没重开的 CatBox 应用写在 projects/media，两份取最新写的那份。
// CUPCAT_CONTROL_FILE：试用版的 CatBox 应用把口令写在另一个文件（见 app/control.mjs）
const appData = path.join(homedir(), 'Library/Application Support/CatBox');
const newest = files => files.map(f => { try { return [statSync(f).mtimeMs, f]; } catch { return null; } }).filter(Boolean).sort((a, b) => b[0] - a[0])[0]?.[1];
const controlFile = process.env.CATBOX_CONTROL_FILE || process.env.CUPCAT_CONTROL_FILE || newest(['chats', 'projects'].map(d => path.join(appData, d, 'media', 'control.json')));
try { cfg = JSON.parse(readFileSync(controlFile, 'utf8')); }
catch { console.error('CatBox 应用没开（找不到 Cupcat 的接口口令）。先打开 ~/Applications/CatBox.app'); process.exit(1); }

const body = { op, platform };
const append = rest.includes('--append'), args = rest.filter(a => a !== '--append');
switch (op) {
  case 'read': if (args[0]) body.max = Number(args[0]); break;
  case 'click': body.ref = Number(args[0]); break;
  case 'type': body.ref = Number(args[0]); body.text = args.slice(1).join(' '); body.clear = !append; break;
  case 'key': body.key = args[0] || ''; break;
  case 'scroll': body.dy = Number(args[0] || 600); if (args[1] != null) body.ref = Number(args[1]); break;
  case 'go': body.url = args[0]; break;
  case 'collect': body.all = platform === '--all' || args.includes('--all'); delete body.platform; break;   // --all：一次性把全部历史作品都读下来；不加就是最近一个月
  case 'eval': if (args[0] === '--app') { body.world = 'app'; args.shift(); } body.js = args.join(' '); break;   // --app：在应用自己的脚本环境里跑
  case 'upload': body.files = args.map(f => path.resolve(f)); break;
}

let res;
try {
  res = await fetch(`http://127.0.0.1:${cfg.port}/`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(op === 'collect' ? 1800000 : 30000) });
} catch { console.error('连不上自媒体应用的接口：应用没开，或者刚重开（口令换了）—— 再试一次'); process.exit(1); }
const out = await res.json();
if (op === 'read' && out.items) {
  console.log(`${out.title}\n${out.url}\n`);
  console.log(out.items.join('\n'));
  if (out.more) console.log('…（还有，加大数字再读）');
  console.log(`\n—— 页面上的字 ——\n${out.text}`);
} else if (op === 'tabs' && out.tabs) {
  for (const t of out.tabs) console.log(`${t.platform.padEnd(12)} ${t.name.padEnd(8)} ${t.open ? (t.loading ? '加载中' : '开着') : '没开'}${t.shown ? '（在前面）' : ''}  ${t.title || ''}  ${t.url || ''}`);
} else if (op === 'collect' && out.stats) {
  // 第一行一句话的结果（CatBox 定时页显示它），下面是读到的全部
  const all = Object.entries(out.stats), bad = all.filter(([, g]) => g?.error || g?.videosError);
  console.log(`${out.error ? '没交齐' : '读完'} ${all.length} 个平台${bad.length ? `，没读全：${bad.map(([p, g]) => `${p}（${String(g.error || g.videosError).slice(0, 40)}）`).join('、')}` : ''}${out.error ? `；${out.error}` : ''}`);
  console.log(JSON.stringify(out, null, 1));
} else console.log(JSON.stringify(out, null, 1));
if (out.dialogs) console.log(`网页弹过：${out.dialogs.join('；')}`);
process.exit(out.error ? 1 : 0);
