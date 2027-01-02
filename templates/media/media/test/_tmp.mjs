// 测试的临时文件都落进这次跑测试自己的临时目录，进程退出时整个删掉：
// 用例里 mkdtemp(tmpdir()) 建的目录、测试起的子进程写的临时文件都在里面，不在系统临时目录里越积越多。
// 用法：node --import ./test/_tmp.mjs --test …（测试运行器把 --import 带给每个测试文件的子进程，子进程在上一层的目录里再建一层）
import fs, { mkdtempSync, rmSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { blockRealShell } from './_userdirs.mjs';
const dir = mkdtempSync(path.join(process.env.CATBOX_TEST_TMP || os.tmpdir(), 'cupcat-run-'));
process.env.CATBOX_TEST_TMP = process.env.TMPDIR = process.env.TEMP = process.env.TMP = dir;
os.tmpdir = () => dir;
// 用户自己选的实现、做的插件：每个测试文件用自己的空目录，不读这台电脑上真的
process.env.VIBECUT_USER_DIR = path.join(dir, 'vibecut-user');
// 测试收尾删目录时，Windows 上刚退的进程还占着文件会报 ENOTEMPTY / EBUSY：测试文件自己删的统一带上重试；被测的代码照它原来的写法跑
const byTest = () => /[\\/](?:[^\\/]+\.)?test\.mjs[:)]/.test(new Error().stack.split('\n')[4] || ''), patient = opts => (opts?.recursive && byTest() ? { maxRetries: 20, retryDelay: 100, ...opts } : opts);
blockRealShell();   // 先装：下面认是不是测试文件自己删的，靠调用栈第几层
for (const [box, name] of [[fsp, 'rm'], [fs, 'rmSync']]) { const real = box[name]; box[name] = function rm(at, opts) { return real.call(this, at, patient(opts)); }; }
syncBuiltinESMExports();
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉的留给系统清 */ } });
// 测试文件子进程的标准输出是测试运行器收消息的通道：用例和被测代码 console.log 打的东西夹进去，Node 22 偶尔整段解析不了、整个文件算挂。
// 一律改打到标准错误（照样看得见），不往标准输出写
for (const k of ['log', 'info', 'debug']) console[k] = (...a) => console.error(...a);
