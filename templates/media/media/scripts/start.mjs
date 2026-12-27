#!/usr/bin/env node
// 把自媒体的一个后台服务开起来（macOS / Windows 通用）：node scripts/start.mjs [server|term] [--connections]
// server（默认）：自媒体服务 4319；term：剪辑页的终端服务 4359（另装的一套猫窝整体平移，见 lib/portable.mjs 的 svcPort）。--connections：平台登录用 CatBox「连接」里的（等于 CATBOX_CONNECTIONS=1，不靠 shell 的「变量=值 命令」写法）。
// 已经在跑就什么都不做；没在跑就在本进程里前台跑着，不自己脱离：CatBox 平台按需起它（模板 template.json 的 services），整组起停。也可以手动跑。
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pathKey, svcPort } from '../lib/portable.mjs';
import { migrateLocal } from '../common/migrate.mjs';
import { findMainRoot } from '../common/paths.mjs';

const skill = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.includes('--connections')) process.env.CATBOX_CONNECTIONS = '1';
const what = args.includes('term') ? 'term' : 'server';
const port = Number(what === 'term' ? process.env.CUPCAT_TERM_PORT || svcPort(4359) : process.env.CUPCAT_PORT || svcPort(4319));
const entry = path.join(skill, what === 'term' ? path.join('term', 'term-server.mjs') : 'server.mjs');

const up = () => new Promise(resolve => {
  const s = net.connect({ host: '127.0.0.1', port, timeout: 1500 });
  const end = ok => { s.destroy(); resolve(ok); };
  s.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
});

if (await up()) console.log('已经在跑');
else {
  // 从图形程序里调过来时找不到 Homebrew 等处装的 claude、codex、ffmpeg：把常见的位置补上（这台电脑上有的才补）
  const key = pathKey(), extra = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', path.join(homedir(), '.local', 'bin')].filter(d => existsSync(d));
  process.env[key] = [...extra, process.env[key]].filter(Boolean).join(path.delimiter);
  const repo = path.resolve(findMainRoot());
  process.env.CUPCAT_MAIN_ROOT = repo;
  // 改名前的本机数据挪到新名字：要在建新目录之前（新的在就不挪了）；挪不动也照常起
  try { migrateLocal(repo); } catch (e) { console.error(`旧数据没挪成：${e.message}`); }
  mkdirSync(path.join(repo, '.local', 'media'), { recursive: true });
  process.chdir(repo);
  console.log('已启动');
  // 输出进自媒体数据库（app_logs，见 bin/run-logged.mjs）。就在本进程里跑它，不多套一层进程
  const logged = path.join(skill, 'bin', 'run-logged.mjs');
  process.argv = [process.execPath, logged, what, entry];
  await import(pathToFileURL(logged).href);
}
