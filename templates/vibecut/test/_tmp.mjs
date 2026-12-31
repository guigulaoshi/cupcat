// 测试的临时文件都落进这次跑测试自己的临时目录，进程退出时整个删掉：
// 用例里 mkdtemp(tmpdir()) 建的目录、测试起的子进程写的临时文件都在里面，不在系统临时目录里越积越多。
// 用法：node --import ./test/_tmp.mjs --test …（测试运行器把 --import 带给每个测试文件的子进程，子进程在上一层的目录里再建一层）
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
const dir = mkdtempSync(path.join(process.env.CATBOX_TEST_TMP || os.tmpdir(), 'vibecut-run-'));
process.env.CATBOX_TEST_TMP = process.env.TMPDIR = process.env.TEMP = process.env.TMP = dir;
os.tmpdir = () => dir;
syncBuiltinESMExports();
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉的留给系统清 */ } });
// 测试文件子进程的标准输出是测试运行器收消息的通道：用例和被测代码 console.log 打的东西夹进去，Node 22 偶尔整段解析不了、整个文件算挂。
// 一律改打到标准错误（照样看得见），不往标准输出写
for (const k of ['log', 'info', 'debug']) console[k] = (...a) => console.error(...a);
