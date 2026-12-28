// 试用版（前端）：在工作树里改了自媒体的页面（web/），不碰正在用的服务就能看。
// 开一个转发口（默认 4519）：页面、脚本、样式从这份工作树的 web/ 给，读数据的接口照转给正在用的自媒体服务（4319），改数据的请求（GET、HEAD 以外）一律拦下，不动正式数据；拿掉不许被嵌的头，嵌进 CatBox 试用版也能看。
// 用法：node templates/media/media/scripts/staging-web.mjs [端口]（在工作树里跑），打开 http://127.0.0.1:4519/<页面>；改服务端代码的不在这里试。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { svcPort } from '../lib/portable.mjs';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const port = Number(process.argv[2] || 4519);
const upstream = svcPort(4319);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// /accounts → web/accounts.html，/topbar.js → web/topbar.js；工作树里没有的照转
async function local(p) {
  const name = path.basename(p);
  if (!/^[\w.-]+$/.test(name) || path.dirname(p) !== '/') return '';
  for (const f of [name, `${name}.html`]) { const at = path.join(web, f); if (TYPES[path.extname(f)] && (await stat(at).catch(() => null))?.isFile()) return at; }
  return '';
}
http.createServer(async (req, res) => {
  // 只收本机地址来的：别的网站把自己的域名解析到本机（DNS 重绑定）也读不到
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
  const mine = req.method === 'GET' ? await local(req.url.split('?')[0]).catch(() => '') : '';
  if (mine) { res.writeHead(200, { 'Content-Type': TYPES[path.extname(mine)], 'Cache-Control': 'no-store' }); return res.end(await readFile(mine).catch(() => '')); }
  if (!['GET', 'HEAD'].includes(req.method)) { req.resume(); res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: '试用版只看不改' })); }
  const up = http.request({ host: '127.0.0.1', port: upstream, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${upstream}` } }, r => {
    const h = { ...r.headers }; delete h['x-frame-options'];
    if (h['content-security-policy']) h['content-security-policy'] = String(h['content-security-policy']).replace(/frame-ancestors[^;]*;?/g, '');
    res.writeHead(r.statusCode, h); r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => up.destroy());   // 浏览器走了：长连接那头也收掉
  req.pipe(up);
}).listen(port, '127.0.0.1', () => console.log(`试用版（前端）：http://127.0.0.1:${port}/`));
