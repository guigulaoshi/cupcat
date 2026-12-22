// 对话服务（term/term-server.mjs，单独一个进程、只听本机）的转发：客户端只认自媒体主服务这一个入口，/term/ 下面的请求去掉 /term 原样转过去、带上它的口令（口令不出服务端）。
// 改东西的请求只认同一个来源发的；对话服务“只许本机页面嵌”放宽成同一个来源（页面和对话都在这个入口下面）。
import http from 'node:http';

export function createTermProxy({ termInfo }) {
  return async function term(req, res, url) {
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) { res.writeHead(403); return res.end(); }
    const t = await termInfo();
    if (!t) { res.writeHead(503); return res.end(); }
    const headers = { ...req.headers, host: `127.0.0.1:${t.port}`, authorization: `Bearer ${t.token}` };
    delete headers.cookie; delete headers.origin; delete headers.referer;
    const up = http.request({ host: '127.0.0.1', port: t.port, path: url.pathname.slice('/term'.length) + url.search, method: req.method, headers }, r => {
      const out = { ...r.headers };
      if (out['content-security-policy']) out['content-security-policy'] = String(out['content-security-policy']).replace(/frame-ancestors [^;]*/, "frame-ancestors 'self'");
      delete out['set-cookie'];
      res.writeHead(r.statusCode || 502, out);
      const end = () => { if (!res.writableEnded) res.end(); };
      r.on('error', end);
      r.on('aborted', end);
      r.on('close', () => { if (!r.complete) end(); });
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
    // 上游先回了话（拒收、出错）而对方还在发：上游已经断开，没人读的话对方会一直卡在半路。接着读掉一小会儿让它收到回话，还没发完就断开。
    res.on('close', () => {
      up.destroy();
      if (req.complete !== false) return;
      req.unpipe(up); req.resume();
      setTimeout(() => { if (!req.complete) req.destroy(); }, 1000).unref();
    });
  };
}
