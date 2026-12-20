#!/usr/bin/env node
// 打印一样钥匙现在该在的位置（CatBox 运行目录的 secrets/media），旧位置 .local/media 里还有就先搬过去；给 shell 脚本用：node bin/secret-path.mjs phone-tls.key
import { SECRETS, secret } from '../common/paths.mjs';
const rel = process.argv[2] || '';
if (!SECRETS.includes(rel)) { console.error(`用法：node bin/secret-path.mjs <${SECRETS.join('|')}>`); process.exit(1); }
console.log(secret(rel));
