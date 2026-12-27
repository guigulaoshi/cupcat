// 手机剪辑：不带直播功能；能看所有项目、点开预览、开新项目、上传素材、录音，
// 能用语音输入跟 Agent 聊（经服务器中转给电脑上的 Agent），也能换 Agent、选模型和强度。
// 做成手机网页（web/m-edit.*），和电脑上的剪辑页同一套接口；从局域网进来，用单独一把更长的钥匙（不是平板那把）：
// 剪辑能操作电脑上的 Agent，比直播面板要紧得多。地址里带一次钥匙（/e/<钥匙>），之后记在手机浏览器的 Cookie 里（cupcat_edit）。
// 钥匙只给本机看（应用菜单「手机剪辑地址…」，/api/phone/links 只在本机入口给），不打进日志。
// 走 https（端口 4322，默认关着，用的时候才开，见 server.mjs 的 lan；自签名证书，第一次打开手机上点一次“继续前往”）：手机网页里录音（麦克风）只在 https 下能用。
// 终端：终端服务只听本机，手机网页在 4322 的 /term/ 下面取它（转发见 platform/term-proxy.mjs，口令不进手机）；手机凭同一个 Cookie 进门。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { networkInterfaces, hostname } from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { which } from '../lib/portable.mjs';
import { remoteRules } from '../common/remote.mjs';
import { createTermProxy } from '../platform/term-proxy.mjs';
import { svcPort } from '../lib/portable.mjs';

export async function phoneKey(dir) {
  const file = path.join(dir, 'phone-key');
  let key = '';
  try { key = (await readFile(file, 'utf8')).trim(); } catch { /* 第一次用 */ }
  if (!/^[0-9a-f]{40}$/.test(key)) { key = randomBytes(20).toString('hex'); await mkdir(dir, { recursive: true }); await writeFile(file, `${key}\n`, { mode: 0o600 }); }
  return key;
}

// 自签名证书：生成一次存在本机（十年），手机认一次就行
export async function phoneTls(dir) {
  const key = path.join(dir, 'phone-tls.key'), cert = path.join(dir, 'phone-tls.crt');
  try { return { key: await readFile(key), cert: await readFile(cert) }; } catch { /* 第一次用 */ }
  await mkdir(dir, { recursive: true });
  const host = hostname().replace(/\.local$/, '');
  const openssl = existsSync('/usr/bin/openssl') ? '/usr/bin/openssl' : which('openssl') || 'openssl';
  await promisify(execFile)(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=media-phone', '-addext', `subjectAltName=DNS:${host}.local,DNS:localhost`]);
  await chmod(key, 0o600);
  return { key: await readFile(key), cert: await readFile(cert) };
}

// 手机能用的地址在公共部分的清单里（common/remote.mjs 的 phone）
const allowed = remoteRules();

export function createPhone({ key, tls, termInfo, sitePort = Number(process.env.CUPCAT_SITE_PORT || svcPort(4322)) }) {
  const same = v => !!key && typeof v === 'string' && v.length === key.length && timingSafeEqual(Buffer.from(v), Buffer.from(key));
  const cookieOk = req => same(/(?:^|;\s*)(?:cupcat|hive)_edit=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1]);
  // 平板入口那边先问这里：是手机剪辑的进门地址、或者带着手机钥匙来的、要的是手机能用的地址，就放行
  function gate(req, res, url) {
    const entry = /^\/e\/([0-9a-f]{40})$/.exec(url.pathname);
    if (req.method === 'GET' && entry) {
      if (!same(entry[1])) { res.writeHead(403); res.end(); return 'done'; }
      res.writeHead(302, { Location: '/m/edit', 'Set-Cookie': `cupcat_edit=${entry[1]}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
      res.end();
      return 'done';
    }
    if (!cookieOk(req)) return '';
    return allowed('phone', req.method, url.pathname) ? 'ok' : '';
  }
  // 手机剪辑地址（只给本机）：局域网里每个地址一条、再加 主机名.local
  const links = () => {
    const ips = Object.values(networkInterfaces()).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
    return [...new Set([...ips, `${hostname().replace(/\.local$/, '')}.local`])].map(h => `https://${h}:${sitePort}/e/${key}`);
  };

  // 终端转发和电脑上的主入口同一套（platform/term-proxy.mjs）
  const term = createTermProxy({ termInfo });
  // 证书的指纹（SHA-256，小写十六进制）：安卓 App 只认这一张自签名证书
  const pin = new X509Certificate(tls.cert).fingerprint256.replace(/:/g, '').toLowerCase();
  return { gate, links, pin, term, sitePort, cookieOk };
}
