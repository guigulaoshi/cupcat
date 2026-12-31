#!/usr/bin/env node
// 打印一样钥匙现在该在的位置（CatBox 运行目录的 secrets/media），旧位置 .local/media 里还有就先搬过去；给 shell 脚本用：node bin/secret-path.mjs phone-tls.key
// --check：查对话目录的 .local 里有没有落下的钥匙类文件，有就列出来、退出码 1
import path from 'node:path';
import { findMainRoot, SECRETS, secret } from '../common/paths.mjs';
import { strayKeys } from '../common/stray-keys.mjs';
const rel = process.argv[2] || '';
if (rel === '--check') {
  const local = path.join(findMainRoot(), '.local'), found = strayKeys(local).map(p => path.relative(local, p));
  console.log(found.length ? `这些钥匙还在 ${local} 里，该挪到运行目录的 secrets/media/ 下同样的子路径（名单里的运行 node bin/secret-path.mjs <名字> 会搬）：\n${found.join('\n')}` : '没有落下的钥匙');
  process.exit(found.length ? 1 : 0);
}
if (!SECRETS.includes(rel)) { console.error(`用法：node bin/secret-path.mjs <${SECRETS.join('|')}|--check>`); process.exit(1); }
console.log(secret(rel));
