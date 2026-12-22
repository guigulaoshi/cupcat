// 提交档测试入口：跑 test/ 下除界面（ui-）和手机（phone-）以外的全部测试文件；--all 连这两类一起跑（test:all）。
// 单条（Node 22 上连同整个文件）最多 10 分钟：卡住的报出名字来，不让整套一直挂着。
// 用 Node 自己挑文件，不靠 $(ls | grep) 这类 shell 写法：Windows 的 npm 用 cmd 跑脚本，那些写法起不来。
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const dir = import.meta.dirname, all = process.argv.includes('--all');
const files = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && (all || !/^(ui|phone)-/.test(f))).sort().map(f => path.join('test', f));
const r = spawnSync(process.execPath, ['--import', './test/_tmp.mjs', '--test', '--test-timeout=600000', ...process.argv.slice(2).filter(a => a !== '--all'), ...files], { cwd: path.dirname(dir), stdio: 'inherit' });
process.exit(r.status ?? 1);
