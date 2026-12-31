// 测试入口：默认跑 test/ 下除界面（ui-）和手机（phone-）以外的全部测试文件（提交档）；--ui 只跑界面的，--phone 只跑手机那一头的，--all 全跑（test:all）。
// 单条（Node 22 上连同整个文件）最多 10 分钟：卡住的报出名字来，不让整套一直挂着。
// 同时跑的文件数封顶（跟平台的测试一样，CATBOX_TEST_CONCURRENCY 可以改）：界面测试每个文件一个 Chrome，全放开时互相抢，页面半天画不出来。
// 用 Node 自己挑文件，不靠 $(ls | grep) 这类 shell 写法：Windows 的 npm 用 cmd 跑脚本，那些写法起不来。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN } from '../lib/portable.mjs';
import { CHROME } from './headless.mjs';

// Windows 上只跳过明确不支持的模块（直播、独立应用内嵌对话与终端、手机端），并且每条必须写明原因；
// 凡是不在名单里的新测试（含界面测试）默认都在 Windows 上跑，防止对外宣称支持的功能静悄悄漏测。
// 支持了哪一块，就把它的文件从这里去掉。
export const WIN_SKIP_FILES = {
  'agent.test.mjs': '独立应用内嵌 Agent 对话仅支持 macOS',
  'agent-steady.test.mjs': '独立应用内嵌 Agent 对话仅支持 macOS',
  'term.test.mjs': '独立应用终端仅支持 macOS',
  'clips.test.mjs': '直播录像剪辑仅支持 macOS',
  'final-guard.test.mjs': '直播与独立应用归档守卫仅支持 macOS',
  'ui-agent-chat.test.mjs': '独立应用内嵌 Agent 对话页仅支持 macOS',
  'ui-float-prompter.test.mjs': '手机浮窗提词仅在手机与 macOS 测',
  'ui-lang-nested.test.mjs': '直播页嵌套直播台仅支持 macOS',
  'ui-m-edit.test.mjs': '手机端剪辑页（--phone 档）',
  'ui-mobile-audio-upload.test.mjs': '手机端录音上传页',
  'phone-shoot.test.mjs': '手机端拍摄（--phone 档）',
};

const PHONE = ['ui-m-edit.test.mjs', 'phone-shoot.test.mjs'];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = import.meta.dirname, flags = ['--all', '--ui', '--phone'], has = f => process.argv.includes(f);
  const wanted = f => has('--all') || (has('--phone') ? PHONE.includes(f) : has('--ui') ? f.startsWith('ui-') : !/^(ui|phone)-/.test(f));
  const here = f => !IS_WIN || !Object.hasOwn(WIN_SKIP_FILES, f);
  const all = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && wanted(f)).sort(), files = all.filter(here), left = all.filter(f => !here(f));
  if (left.length) console.log(`Windows 上只支持「数据」页和剪辑，这 ${left.length} 个测试文件按名单跳过：${left.map(f => `${f}（${WIN_SKIP_FILES[f]}）`).join('、')}`);
  if (!files.length) process.exit(0);
  // 没有无头浏览器时界面测试会整批跳过，看着像全过了：点名要跑界面的（--ui、--all）直接算没过
  if ((has('--all') || has('--ui')) && !(CHROME && existsSync(CHROME))) { console.error('✖ 没找到 chrome-headless-shell，界面测试一条都跑不了：npx playwright install chromium-headless-shell，或用 CUPCAT_CHROME 指到装好的'); process.exit(1); }
  const r = spawnSync(process.execPath, ['--import', './test/_tmp.mjs', '--test', '--test-timeout=600000', `--test-concurrency=${process.env.CATBOX_TEST_CONCURRENCY || Math.max(2, Math.min(4, availableParallelism() - 2))}`, ...process.argv.slice(2).filter(a => !flags.includes(a)), ...files.map(f => path.join('test', f))], { cwd: path.dirname(dir), stdio: 'inherit', env: { ...process.env, CATBOX_API: 'http://127.0.0.1:9' } });
  process.exit(r.status ?? 1);
}
