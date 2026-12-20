// 测试的临时文件都落进这次跑测试自己的临时目录，进程退出时整个删掉：
// 用例里 mkdtemp(tmpdir()) 建的目录、测试起的子进程写的临时文件都在里面，不在系统临时目录里越积越多。
// 用法：node --import ./test/_tmp.mjs --test …（测试运行器把 --import 带给每个测试文件的子进程，子进程在上一层的目录里再建一层）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = mkdtempSync(path.join(tmpdir(), 'cupcat-run-'));
process.env.TMPDIR = process.env.TMP = process.env.TEMP = dir;
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉的留给系统清 */ } });
