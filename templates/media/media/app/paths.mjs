// 自媒体在 CatBox 里那一层（app/）要用到的几个位置和地址：自媒体技能目录（读弹幕的 extension/）、手机版技能目录、两个服务的地址、数据目录和日志；应用设置存在自媒体数据库里。
// 技能目录就是这个目录的上一层（CatBox 的外壳直接从仓库里装 app/shell.mjs，不打包）。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync, statSync, renameSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { IS_MAC, IS_WIN, python, svcPort } from '../lib/portable.mjs';
import { findMainRoot } from '../common/paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

const pick = list => list.find(p => p && existsSync(path.join(p, 'scripts', 'start.mjs'))) || '';
export const SKILL = pick([env.CUPCAT_SKILL, path.resolve(here, '..')]);
export const EXTENSION = SKILL ? path.join(SKILL, 'extension') : '';
export const APP_DIR = here;

// 自媒体服务的地址（页面、评论、语音、读数都送到这里）：CUPCAT_URL（测试用它指到别的服务），没设按 CUPCAT_PORT
export const BASE = (env.CUPCAT_URL || `http://127.0.0.1:${env.CUPCAT_PORT || svcPort(4319, env)}`).replace(/\/+$/, '');

// 测试用（CUPCAT_TEST=1）：不防休眠、不给网页焦点
export const TESTING = env.CUPCAT_TEST === '1';
let partition = 'persist:logins';
export const webPartition = () => partition;
export function setWebPartition(value) { if (typeof value === 'string' && value.trim()) partition = value.trim(); }

// 自媒体自己的数据（Agent 接口的口令文件、日志）：CatBox 给这段对话的数据目录（应用数据目录 chats/media），room.mjs 一开始就设好；CUPCAT_USER_DATA 换一个目录（测试用临时目录）。
// 网页登录分区由 CatBox 外壳传入；独立运行时回退到 persist:logins。
export const catboxAppData = (e = env) => (IS_WIN
  ? path.join(e.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'CatBox')
  : IS_MAC
    ? path.join(homedir(), 'Library', 'Application Support', 'CatBox')
    : path.join(e.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'CatBox'));
export let USER_DATA = env.CATBOX_USER_DATA || env.CUPCAT_USER_DATA || path.join(catboxAppData(), 'chats', 'media');
export let CONTROL_DIR = USER_DATA;
// 错误日志：数据目录里的 app.log，超过 500 KB 换一份（旧的改名 app.log.1）；同时打到 stderr
export let LOG_FILE = path.join(USER_DATA, 'app.log');
export function setUserData(dir) { if (env.CUPCAT_USER_DATA || !dir) return; USER_DATA = dir; CONTROL_DIR = dir; LOG_FILE = path.join(dir, 'app.log'); }
export function logError(what, err) {
  const why = err == null ? '' : (err.stack || err.message || String(err));
  console.error(`[自媒体] ${what}${why ? `：${why}` : ''}`);
  try {
    mkdirSync(USER_DATA, { recursive: true });
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > 500e3) renameSync(LOG_FILE, `${LOG_FILE}.1`);
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${what}${why ? `：${why}` : ''}\n`);
  } catch { /* 日志写不进去：只剩 stderr 那一份 */ }
}

// 应用设置（mode、liveMode、tone、room.<平台>、account.<平台>、窗口位置）：自媒体数据库 app_state 里 settings/app 一条。
// 读是开应用时只读查一次；写经 interaction_store.py 的 ingest（停一秒再写，连着改只写一次；退出时把没写的写掉，写的进程不跟着应用退，出错写进 app.log）。
// 库文件还没建、表还没有、没有这一条，才算「没有设置」；库在但读不出来时先用默认值顶着，不写回去（写回去会把库里这一条盖成只剩改的那几个键），下次改设置时再读一次。
let projectDir = findMainRoot();
const dbFile = () => env.INTERACTION_STORE_DB || (projectDir && path.join(projectDir, '.local', 'media', 'media.sqlite3'));
export function setProjectDir(dir) { if (!env.INTERACTION_STORE_DB && dir) { projectDir = dir; prefs = null; } }
const STORE = SKILL && path.join(SKILL, '..', 'crawl', 'scripts', 'interaction_store.py');
// 回 { prefs } 或 { error }
function readPrefs() {
  const DB = dbFile();
  if (!DB || !existsSync(DB)) return { prefs: {} };
  try {
    const d = new DatabaseSync(DB, { readOnly: true }); d.exec('PRAGMA busy_timeout = 5000');   // 写库的正锁着时等它放开（见 common/db.mjs open）
    try {
      const row = d.prepare("SELECT value_json FROM app_state WHERE namespace = 'settings' AND key = 'app'").get();
      const value = row ? JSON.parse(row.value_json) : {};
      return value && typeof value === 'object' && !Array.isArray(value) ? { prefs: value } : { error: new Error('settings/app 不是一个对象') };
    } finally { d.close(); }
  } catch (e) {
    if (/no such table/i.test(e.message)) return { prefs: {} };
    return { error: e };
  }
}
let prefs = null, unreadable = false, timer = null;
function load() {
  const DB = dbFile();
  const got = readPrefs();
  if (got.error) {
    if (!unreadable) logError(`读不出应用设置（${DB}），这次先用默认值、改了也不写回库里`, got.error);
    unreadable = true;
    return false;
  }
  unreadable = false;
  prefs = { ...got.prefs, ...(prefs || {}) };
  return true;
}
export function pref(key, fallback) {
  if (!prefs) { prefs = {}; load(); }
  return key in prefs ? prefs[key] : fallback;
}
export function flushPrefs() {
  if (!timer) return;
  clearTimeout(timer); timer = null;
  const DB = dbFile();
  if (!DB || !STORE) return;
  // 开应用时库读不出来：这时手里的设置不全，再读一次，读得出来就把改过的几项并进去再写，还是读不出来就不写
  if (unreadable && !load()) return;
  let fd = null;
  try {
    mkdirSync(USER_DATA, { recursive: true });
    fd = openSync(LOG_FILE, 'a');
    const [pyBin, ...pyArgs] = python();
    const job = spawn(pyBin, [...pyArgs, STORE, '--db', DB, 'ingest', '--input', '-'], { detached: true, stdio: ['pipe', 'ignore', fd], windowsHide: true });
    job.on('error', e => logError('存应用设置的进程起不来', e));
    job.on('exit', code => { if (code) logError(`存应用设置失败（interaction_store.py 退出码 ${code}，出错信息在上面）`); });
    job.stdin.on('error', e => logError('存应用设置时写不进去', e));
    job.stdin.end(`${JSON.stringify({ record_type: 'state', namespace: 'settings', key: 'app', value: prefs })}\n`);
    job.unref();
  } catch (e) { logError('存应用设置失败', e); } finally { if (fd != null) try { closeSync(fd); } catch { } }
}
export function setPref(key, value) {
  pref('');
  if (value === undefined) delete prefs[key]; else prefs[key] = value;
  clearTimeout(timer); timer = setTimeout(flushPrefs, 1000);
}
