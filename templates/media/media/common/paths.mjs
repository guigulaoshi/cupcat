// Cupcat 用到的固定位置和项目编号的规矩：仓库主目录（视频项目、数据库、本机数据都只在主目录，从工作树里跑也找主目录）、本机数据目录；不依赖别的模块，谁都能引。
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { findMediaChat, isMediaChat } from './media-chat.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// 模板目录（templates/media）
export const skillsRoot = path.resolve(here, '..', '..');
let found = '';
const isProjectDir = dir => Boolean(dir && (existsSync(path.join(dir, '.catbox', 'chat.json')) || existsSync(path.join(dir, 'videos')) || existsSync(path.join(dir, '.local', 'media'))));
// 数据主目录：先认覆盖变量，再找当前目录所在的自媒体对话，最后从 Git 公共目录找到正式对话。
export function findMainRoot() {
  if (process.env.CUPCAT_MAIN_ROOT) return process.env.CUPCAT_MAIN_ROOT;
  if (found) return found;
  const cwd = process.cwd();
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (isMediaChat(dir)) return (found = dir);
    if (dir === path.dirname(dir)) break;
  }
  let repo = '';
  try {
    const common = execFileSync('git', ['-C', here, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (path.basename(common) === '.git') {
      repo = path.dirname(common);
      const chat = findMediaChat(path.join(repo, 'chats'));
      if (chat) return (found = chat);
    }
  } catch { /* 不在 Git 里 */ }
  if (cwd !== skillsRoot && !cwd.startsWith(skillsRoot + path.sep) && cwd !== path.dirname(skillsRoot) && isProjectDir(cwd)) return (found = cwd);
  return (found = repo || path.resolve(here, '../../..'));
}
// 本机数据目录（钥匙、令牌、数据库、缓存）：仓库主目录的 .local/media
export const localData = () => path.join(findMainRoot(), '.local', 'media');
// 运行目录（会话、设置、缓存、模型）：CUPCAT_RUNTIME 优先，否则就是本机数据目录
export const runtime = process.env.CUPCAT_RUNTIME || localData();

// 钥匙和登录态（令牌、应用凭据、推流码、配对钥匙、证书私钥、本机服务口令）只放 CatBox 运行目录的 secrets/media（不进 Git、不导出、不进快照），
// 在那里保持原来在 .local/media 里的子路径。找法：CUPCAT_SECRETS；测试和试用版给了 CUPCAT_RUNTIME 就放那里；
// 平台运行目录 CATBOX_HOME 的 secrets/media；从对话主目录往上找 CatBox 根（有 platform/ 和 runtime/）的 runtime/secrets/media；都没有（脱离 CatBox 单独跑）就是本机数据目录。
export const SECRETS = ['youtube-client.json', 'youtube-token.json', 'youtube-api-key.txt', 'drive-token.json', 'instagram-token.json', 'bili-live-open.json', 'tablet-key', 'phone-key', 'phone-tls.key', 'phone-tls.crt', 'term.json', 'push'];
function findSecrets() {
  if (process.env.CUPCAT_SECRETS) return { dir: process.env.CUPCAT_SECRETS, real: false };
  if (process.env.CUPCAT_RUNTIME) return { dir: process.env.CUPCAT_RUNTIME, real: false };
  // 试用版、平台测试也带 CATBOX_HOME（指到它们自己的目录）：用那里，但不把真钥匙搬过去
  if (process.env.CATBOX_HOME) return { dir: path.join(process.env.CATBOX_HOME, 'secrets', 'media'), real: !process.env.CATBOX_STAGING && !process.env.CATBOX_TEST };
  for (let d = findMainRoot(); d !== path.dirname(d); d = path.dirname(d)) {
    if (existsSync(path.join(d, 'platform')) && existsSync(path.join(d, 'runtime'))) return { dir: path.join(d, 'runtime', 'secrets', 'media'), real: true };
  }
  return { dir: localData(), real: false };
}
export const secretsDir = () => findSecrets().dir;
// 一样钥匙的位置（rel 是 SECRETS 里的名字，文件或目录）；旧位置 .local/media/<rel> 还在就搬过去一次，搬完旧的删掉（只搬真的钥匙目录，测试和试用版不碰）：
// 新位置没有就整个挪过去；两边都有，文件留新改过的那份，目录把新位置缺的补过去
export function secret(rel) {
  const { dir, real } = findSecrets(), to = path.join(dir, rel), from = path.join(localData(), rel);
  if (real && from !== to && existsSync(from)) moveSecret(from, to);
  return to;
}
function moveSecret(from, to) {
  mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  if (!existsSync(to)) {
    try { renameSync(from, to); return; } catch { /* 跨磁盘：下面拷过去再删 */ }
    cpSync(from, to, { recursive: true, preserveTimestamps: true });
  } else if (statSync(from).isDirectory()) cpSync(from, to, { recursive: true, force: false, preserveTimestamps: true });
  else if (statSync(from).mtimeMs > statSync(to).mtimeMs) cpSync(from, to, { preserveTimestamps: true });
  rmSync(from, { recursive: true, force: true });
}
// 几样钥匙都搬好，回它们所在的目录（给按目录找文件的模块用：谷歌授权、手机证书）
export const secretsFor = (...rels) => { for (const r of rels) secret(r); return secretsDir(); };

// 项目名就是 videos/ 下的目录名：不能空、不能带斜杠冒号、不能点开头（挡住 .. 和隐藏目录）
export const nameOk = name => typeof name === 'string' && name.length > 0 && name.length <= 120 && !/[\/\\:\x00-\x1f]/.test(name) && !name.startsWith('.') && name === name.trim();
// 收进来的文件名太长就截短主名，扩展名留着（后面靠它认是什么文件）
export function shortName(name, max = 120) {
  const ext = path.extname(name).length <= 16 ? path.extname(name) : '';
  if (name.length <= max) return name;
  // 末尾正好切在一个双码元的字（表情这类）中间，剩下的半个去掉
  return `${name.slice(0, max - ext.length).replace(/[\ud800-\udbff]$/, '').trimEnd()}${ext}`;
}
// 本地项目以 videos/ 下的相对路径为编号，路径分隔符固定用 /。
export const projectKeyOk = key => typeof key === 'string' && key.split('/').length <= 4 && key.split('/').every(nameOk);
export const projectKeyFromDir = (videos, dir) => {
  const key = path.relative(videos, dir).split(path.sep).join('/');
  return projectKeyOk(key) ? key : '';
};
export const idOk = id => typeof id === 'string' && (/^v:[0-9a-f]{12}$/.test(id) || (id.startsWith('p:') && projectKeyOk(id.slice(2))));

// 视频对话下面再挂的下级视频对话（带 .catbox/chat.json 和 project/）：回目录和显示名。
// 第一层由调用方自己列；只顺着视频对话往下找，不进素材目录，不跟软链，最多四层。
export async function nestedVideoDirs(root, depth = 4) {
  const out = [];
  const isDir = d => stat(d).then(i => i.isDirectory(), () => false);
  async function walk(dir, level) {
    if (level >= depth) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || !nameOk(e.name) || ['sources', 'drafts', 'project', 'final'].includes(e.name)) continue;
      const sub = path.join(dir, e.name);
      let chat = null;
      const text = await readFile(path.join(sub, '.catbox', 'chat.json'), 'utf8').catch(() => null);
      if (text == null) continue;
      try { chat = JSON.parse(text); } catch { /* 写坏了：还是一段对话，照目录名列着 */ }
      if (!(await isDir(path.join(sub, 'project')))) continue;
      out.push({ name: e.name, dir: sub, rel: path.relative(root, sub), chatName: String(chat?.name || '').trim(), chatId: String(chat?.id || '') });
      await walk(sub, level + 1);
    }
  }
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && nameOk(e.name)) await walk(path.join(root, e.name), 1);
  return out;
}
