// 假命令行：dir 里放一个叫 name 的命令，跑的是给的那段脚本。Mac 上是可执行脚本，Windows 上是 npm 装出来的那种 .cmd，两边都跟用户真装的一个样
import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { IS_WIN, pathKey } from '../lib/portable.mjs';

export async function fakeCli(dir, name, code) {
  const js = path.join(dir, `${name}-cli.mjs`); await writeFile(js, code);
  if (IS_WIN) await writeFile(path.join(dir, `${name}.cmd`), ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${name}-cli.mjs" %*`, ''].join('\r\n'));
  else { await writeFile(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`); await chmod(path.join(dir, name), 0o755); }
  return path.join(dir, name);
}
// 这条测试里 PATH 只有 dir（最前面）加系统原有的；完了还原
export function onPath(t, dir) {
  const key = pathKey(), was = process.env[key]; process.env[key] = `${dir}${path.delimiter}${was}`; t.after(() => { process.env[key] = was; });
}
