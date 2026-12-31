// 测试不碰真的数据：发布管理的自媒体数据库和导出目录都换到临时目录，免得测试的假视频写进真库和仓库的导出文本。
// 要在 import server.mjs 之前先 import 这个文件。
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = mkdtempSync(path.join(tmpdir(), 'cupcat-test-'));
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉的留给系统清 */ } });
// 对话数据主目录和运行目录（会话、设备清单、视频清单都从这里找）：不设就会读写这台电脑上真的那份
const main = process.env.CUPCAT_MAIN_ROOT = path.join(dir, 'main');
process.env.CUPCAT_RUNTIME = path.join(main, '.local', 'media');
for (const d of [process.env.CUPCAT_RUNTIME, path.join(main, 'videos')]) mkdirSync(d, { recursive: true });
process.env.INTERACTION_STORE_DB = path.join(dir, 'interaction-store.sqlite3');
process.env.CUPCAT_RECORD_DIR = path.join(dir, 'recordings');
process.env.CUPCAT_YOUTUBE_DIR = path.join(dir, 'youtube');
// 钥匙目录也换到临时目录：不读真钥匙，也不把 .local 里的旧钥匙搬走
process.env.CUPCAT_SECRETS = path.join(dir, 'secrets');
// 不去问这台电脑上真在跑的平台（哪段对话用哪个 Agent）：指到没人听的端口
process.env.CATBOX_API = 'http://127.0.0.1:9';
process.env.CUPCAT_SUGGEST = 'off';   // 推荐上屏不真去叫 Agent
process.env.CUPCAT_TITLES = 'off';   // 素材起名字也不真去叫
// 设置里 Codex、Antigravity 的模型清单不去问这台电脑上真装的命令行
process.env.CUPCAT_FIND_MODELS = 'off';
// 不去读这台电脑上真的 Claude 会话和对话记录：服务一启动会挨个数几百兆的对话记录，测试进程要空转一分多钟才退得出来。
// 要测「会话对上哪个视频」的测试自己给 createEditProjects 传 desktopDir。
process.env.CUPCAT_DESKTOP_DIR = 'off';
// 服务建好以后不在后台数这台电脑上真的文件占用（仓库、模型、录像目录加起来要数好几秒）
process.env.CUPCAT_BACKGROUND = 'off';
// 剪辑页打开项目时不在真的视频项目里建剪辑的工程文件（edit-engine.mjs）：测试里的剪辑页会打开真项目清单的第一条
process.env.CUPCAT_EDIT_WRITE = 'off';
// 设置里「服务」的服务状态不去问这台电脑上真在跑的终端服务：指到没人听的端口
process.env.CUPCAT_TERM_PORT = '9';
