// 测试入口：默认跑 test/ 下除界面（ui-）和手机（phone-）以外的全部测试文件（提交档）；--ui 只跑界面的，--phone 只跑手机那一头的，--all 全跑（test:all）。
// 单条（Node 22 上连同整个文件）最多 10 分钟：卡住的报出名字来，不让整套一直挂着。
// 用 Node 自己挑文件，不靠 $(ls | grep) 这类 shell 写法：Windows 的 npm 用 cmd 跑脚本，那些写法起不来。
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN } from '../lib/portable.mjs';

// Windows 上只支持「数据」页（直播、对话、终端和这里的剪辑没支持）：测那几块的文件不跑，照实打出来。
// 支持了哪一块，就把它的文件从这里去掉
const NOT_ON_WINDOWS = /^(agent|agent-steady|agents|term|clips|final-guard|engine-agent|engine-deliver)\.test\.mjs$/;
const UI_ON_WINDOWS = /^ui-(accounts-i18n|douyin|loading|readers|settings-switch|studio|studio-en-hints|tone|wall)\.test\.mjs$/;
const PHONE = ['ui-m-edit.test.mjs', 'phone-shoot.test.mjs'];

const dir = import.meta.dirname, flags = ['--all', '--ui', '--phone'], has = f => process.argv.includes(f);
const wanted = f => has('--all') || (has('--phone') ? PHONE.includes(f) : has('--ui') ? f.startsWith('ui-') : !/^(ui|phone)-/.test(f));
const here = f => !IS_WIN || (/^(ui|phone)-/.test(f) ? UI_ON_WINDOWS.test(f) : !NOT_ON_WINDOWS.test(f));
const all = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && wanted(f)).sort(), files = all.filter(here), left = all.filter(f => !here(f));
if (left.length) console.log(`Windows 上只支持「数据」页，这 ${left.length} 个测试文件不跑：${left.join('、')}`);
if (!files.length) process.exit(0);
const r = spawnSync(process.execPath, ['--import', './test/_tmp.mjs', '--test', '--test-timeout=600000', ...process.argv.slice(2).filter(a => !flags.includes(a)), ...files.map(f => path.join('test', f))], { cwd: path.dirname(dir), stdio: 'inherit', env: { ...process.env, CATBOX_API: 'http://127.0.0.1:9' } });
process.exit(r.status ?? 1);
