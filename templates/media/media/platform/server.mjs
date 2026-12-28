// 平台的入口：本机一个口（http，只听 127.0.0.1，不要钥匙），外面一个口（https，Tailscale 或局域网）。
// 认人：本机来的；配过对的设备（devices.mjs，和本机一样）；外面别的再交给用的一方的门（gates：各自的钥匙和能调的清单）。
// 认完：对话服务在 /term/ 下面（term-proxy.mjs）；设备配对在本机管；改东西的请求要带本机请求标记 X-Cupcat: 1；
// 再按顺序交给各 App（apps：ctx => 接了回真），都不接的 GET 问 files，最后是静态页（pages）。
// 不认识任何具体的 App：新地址 /api/<部分>/… 照各 App 的登记表（registries）换回老地址。
import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { oldAddress } from './registry.mjs';
import { deviceName, reachHosts } from './devices.mjs';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/manifest+json' };
const LOCAL = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

// registries：各 App 的登记表；devices：createDevices 造的；term：对话服务的转发；gates：外面来的、没配过对的人交给谁认
// （gate(ctx) 回 'done' 已经答了、'pass' 放行（之后按外面的人对待，ctx.remote 为真）、'' 不归它管；都不认就 403）；
// landing(ua)：设备配对完跳到哪一页；pages：地址 → 静态文件（相对 root）；pageHeaders(地址)：静态页另加的响应头（内容安全策略这些）；
// tls：外面那个口的证书（没有就不开外面的口）；sitePort：外面那个口的端口（配对地址里用）；lanOpen：配对前把外面那个口打开（它默认关着）
export function createPlatform({ registries = [], devices, term, gates = [], apps = [], files = [], pages = {}, root, pageHeaders = () => ({}), landing = () => '/', tls = null, sitePort = 4322, lanOpen = async () => {} }) {
  const handler = remote => async (req, res) => {
    const send = (status, value) => {
      // 给人看的报错都是中文写的；一个汉字都没有的是程序出错的英文原文：记日志，回一句通用的
      if (status >= 400 && typeof value?.error === 'string' && !/[㐀-鿿]/.test(value.error)) { console.error('[服务出错]', String(req.url).split('?')[0], value.error); value = { ...value, error: '服务出错了' }; }
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value));
    };
    let url;
    // 编码坏的（%E0%A4%A 这种）也算无效：各 App 解地址时不会再抛
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); decodeURIComponent(url.pathname); }
    catch { return send(400, { error: '请求地址无效' }); }
    const body = () => new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let failed = false;
      req.on('data', c => {
        if (failed) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        size += buf.length;
        if (size > 12000000) {
          failed = true;
          chunks.length = 0;
          reject(new Error('请求太大'));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (failed) return;
        const data = Buffer.concat(chunks).toString('utf8');
        try { resolve((data ? JSON.parse(data) : null) ?? {}); } catch { reject(new Error('请求格式不正确')); }
      });
      req.on('error', err => { if (!failed) { failed = true; reject(err); } });
    });
    // 新地址（/api/<部分>/…）换回各 App 认的老地址；外面的门也照老地址查
    const old = oldAddress(registries, url.pathname);
    if (old) url.pathname = old;
    try {
      // 设备配对：配对地址换凭据（Cookie cupcat_dev，一年）
      const pairing = remote && req.method === 'GET' ? /^\/p\/([0-9a-f]{18})$/.exec(url.pathname) : null;
      if (pairing) {
        const ua = req.headers['user-agent'] || '', token = await devices.pair(pairing[1], deviceName(ua));
        if (!token) return send(403, { error: '配对地址不对或过期了，在电脑上重新点「配对」' });
        res.writeHead(302, { Location: landing(ua), 'Set-Cookie': `cupcat_dev=${token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      const device = remote ? await devices.check(/(?:^|;\s*)(?:cupcat|hive)_dev=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1]) : null;
      const outside = remote && !device;
      if (outside) {
        let pass = false;
        for (const gate of gates) {
          const r = await gate({ req, res, url, send });
          if (r === 'done') return;
          if (r === 'pass') { pass = true; break; }
        }
        if (!pass) return send(403, { error: '请用电脑上给的完整地址打开' });
      }
      // 本机那个口只认本机地址，挡住别的网站借域名解析绕进来
      else if (!remote && !LOCAL.test(req.headers.host || '')) return send(403, { error: '只接受本机访问' });
      // 对话服务（单独一个进程）在 /term/ 下面：客户端只认这一个入口
      if (!outside && url.pathname.startsWith('/term/')) return await term(req, res, url);
      // 设备配对只在本机管：拿一次性地址、看配过的、移除
      if (!remote && url.pathname === '/api/devices' && req.method === 'GET') return send(200, { devices: await devices.list() });
      if (!remote && url.pathname === '/api/devices/pair' && req.method === 'POST' && req.headers['x-cupcat'] === '1') { if (tls) await lanOpen(); const code = devices.newCode(); return send(200, { links: tls ? reachHosts().map(h => `https://${h}:${sitePort}/p/${code}`) : [] }); }
      if (!remote && url.pathname === '/api/devices/remove' && req.method === 'POST' && req.headers['x-cupcat'] === '1') return send(200, { removed: await devices.remove(String((await body()).id || '')) });
      if (req.method === 'POST' && req.headers['x-cupcat'] !== '1') return send(403, { error: '缺少本机请求标记' });
      const ctx = { req, res, url, send, body, remote: outside, fromSite: remote };
      for (const app of apps) if (await app(ctx)) return;
      if (req.method !== 'GET') return send(405, { error: '不支持的方法' });
      for (const f of files) if (await f(ctx)) return;
      const file = pages[url.pathname];
      if (!file) return send(404, { error: '页面不存在' });
      const page = await readFile(path.join(root, file));   // 先读：读不到时还没回头，下面能回 500 而不是一个空的 200
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...pageHeaders(url.pathname) });
      res.end(page);
    } catch (error) {
      // 系统层的报错（找不到文件、没权限……）带着本机路径，程序出错的是英文原文：不原样回给外面，记日志、回一句通用的
      const raw = !error.status && ((typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code)) || !/[㐀-鿿]/.test(error.message || ''));
      if (raw) console.error('[服务出错]', url.pathname, error);
      if (!res.headersSent) send(raw ? 500 : error.status || 400, { error: raw ? '服务出错了' : error.message }); else res.end();
    }
  };
  const server = http.createServer(handler(false));
  const site = tls ? https.createServer(tls, handler(true)) : null;
  // 手机传大文件（原片、录屏）要好几分钟，两个口都不按 Node 默认的五分钟掐断（只收请求头仍有时限）
  server.requestTimeout = 0;
  if (site) site.requestTimeout = 0;
  return { server, site };
}
