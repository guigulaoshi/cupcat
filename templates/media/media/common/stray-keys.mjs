// 找一个目录里的钥匙类文件：令牌、应用凭据、推流码、配对钥匙、私钥、签名钥匙串、Cookie、本机服务口令。
// 这些只该在 CatBox 运行目录的 secrets/media；node bin/secret-path.mjs --check 用它查对话目录的 .local。
import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { SECRETS } from './paths.mjs';

// 名单（SECRETS）里的按名字认，在哪都算；push 是目录，只认 media/push/ 里的。名单以外常见的照样子认
const LISTED = new Set(SECRETS.filter(n => n !== 'push').map(n => n.toLowerCase())), PUSH = /(^|[\\/])media[\\/]push[\\/][^\\/]+$/;
const SECRET_NAME = /^(access-token|mobile-access-token)$|\.(key|keystore|jks|p12|pfx)$|^client_secret.*\.json$|^cookies(\.(json|txt|sqlite))?$|^login data$/i;
const SKIP = new Set(['node_modules', 'venv', '.venv', 'deps', 'site-packages', 'models', '.git', '.cache', 'cache']);
export function strayKeys(dir, depth = 4, out = []) {
  if (depth < 0) return out;
  let list = []; try { list = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) { if (!SKIP.has(d.name) && !/venv$/.test(d.name)) strayKeys(p, depth - 1, out); }
    else if ((LISTED.has(d.name.toLowerCase()) || PUSH.test(p) || SECRET_NAME.test(d.name)) && lstatSync(p).isFile()) out.push(p);
  }
  return out;
}
