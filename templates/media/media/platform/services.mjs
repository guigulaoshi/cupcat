// 服务状态（设置里的「服务」看）：GET /api/services
// 这个服务自己（起了多久、进程号、Node 版本、代码在哪个提交），和旁边单独跑的几样在不在（终端服务、OBS）。只读，不重启任何东西。
// checks：[{ name, port }] 问本机这个端口，回了就算在；或者 { name, up: () => 真假 }。optional：平时不开、用到才起的（不在不算出事）。
// port 是这个服务自己的端口（函数：测试里端口是现挑的）。
import { execFile } from 'node:child_process';

const commitOf = dir => new Promise(resolve => execFile('git', ['-C', dir, 'log', '-1', '--format=%h %cI'], { timeout: 3000 }, (e, out) => { const [hash, at] = e ? [] : out.trim().split(' '); resolve(hash ? { hash, at: Date.parse(at) || 0 } : null); }));
const answers = port => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);

export function createServices({ dir, port, checks = [], started = Date.now() }) {
  async function view() {
    const services = await Promise.all(checks.map(async c => ({ name: c.name, port: c.port || null, optional: !!c.optional, up: c.up ? !!(await c.up()) : await answers(c.port) })));
    return { started, pid: process.pid, node: process.version, port: typeof port === 'function' ? port() : port, commit: await commitOf(dir), services };
  }
  async function handle({ req, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/api/services') return false;
    send(200, await view());
    return true;
  }
  return { view, handle };
}
