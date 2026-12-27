// 自媒体抠像器的看管（抠像用自己跑的 RVM，见 matte/matte.py 和 obs.mjs 的 MATTE）：
// 服务起一个 Python 进程读摄像头、跑 RVM、经 Syphon 把遮罩送进 OBS；这里管它开、关、换摄像头、崩了重起，读它每两秒报一次的帧率。
// 必须由服务起（服务是直播台应用起的）：macOS 按“谁起的”给摄像头权限，算在直播台应用头上（应用里写了要用摄像头的理由，第一次会弹窗问主播）。
// 从别处（比如终端里）起，摄像头能打开但一帧画面都拿不到。
// Python 环境、模型、RVM 的代码都在本机运行目录 matting/ 里（不进 Git）：venv/、dl/rvm_mobilenetv3.pth、dl/rvm/。
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { venvPython } from '../lib/portable.mjs';

export function createMatte({ dir, script, onChange = () => {}, spawnImpl = spawn, now = () => Date.now(), backoff = [2000, 5000, 15000, 30000], later = setTimeout, cancel = clearTimeout } = {}) {
  // later / cancel：崩了以后隔一会儿重起用的定时（测试换成手动放行的，不真等）
  const python = venvPython(path.join(dir, 'venv')), weights = path.join(dir, 'dl', 'rvm_mobilenetv3.pth'), rvmDir = path.join(dir, 'dl', 'rvm');
  let child = null, want = null, state = { running: false, fps: 0, ms: 0, at: 0, camera: '', error: '', syphon: '', app: '' }, fails = 0, timer = null, closed = false;
  const set = patch => { const next = { ...state, ...patch }; if (JSON.stringify(next) !== JSON.stringify(state)) { state = next; onChange(); } };
  async function ready() { try { await Promise.all([python, weights, rvmDir, script].map(f => access(f))); return true; } catch { return false; } }
  async function launch() {
    cancel(timer); timer = null;
    if (closed || !want || child) return;
    if (!await ready()) return set({ running: false, error: '抠像器没装好（本机 matting/ 里缺 Python 环境或模型）' });
    // 查文件的工夫里可能已经关掉、停用，或另一次调用先起好了
    if (closed || !want || child) return;
    const args = [script, '--weights', weights, '--rvm-dir', rvmDir, '--name', want.server, ...(want.id ? ['--device-id', want.id] : []), ...(want.name ? ['--device-name', want.name] : [])];
    const p = child = spawnImpl(python, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    set({ running: true, error: '', fps: 0, at: now() });
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', chunk => {
      buf += chunk; const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.error) set({ error: String(m.error).slice(0, 120) });
        if (m.camera) set({ camera: String(m.camera).slice(0, 80) });
        if (m.syphon) set({ syphon: String(m.syphon).slice(0, 120), app: String(m.app || '').slice(0, 60) });
        if (Number.isFinite(m.fps)) { fails = 0; set({ fps: m.fps, ms: m.ms, at: now(), error: '' }); }
      }
    });
    p.stderr.on('data', () => {});   // 模型的警告之类，不管
    // 起不来（没执行权限之类）只发 error，不接住整个服务会跟着退
    const gone = () => {
      if (child !== p) return;
      child = null; set({ running: false, fps: 0, syphon: '' });
      if (!closed && want) { const wait = backoff[Math.min(fails++, backoff.length - 1)]; timer = later(() => void launch(), wait); }
    };
    p.on('exit', gone);
    p.on('error', gone);
  }
  function stopChild() { const p = child; child = null; if (p) { try { p.kill('SIGTERM'); } catch { /* 已经没了 */ } } }
  return {
    // 照这个摄像头跑（id 是 OBS 摄像头来源里存的设备编号，name 是设备名字）；同一个就不动，换了就重起。传 null 就停。
    use(camera) {
      const next = camera && (camera.id || camera.name) ? { id: camera.id || '', name: camera.name || '', server: camera.server || '自媒体抠像' } : null;
      if (JSON.stringify(next) === JSON.stringify(want)) return;
      want = next; fails = 0; cancel(timer); timer = null; stopChild();
      if (want) void launch(); else set({ running: false, fps: 0, camera: '' });
    },
    // 正在送遮罩：进程在、最近 6 秒里报过帧率、帧率像样
    healthy: () => !!child && state.fps >= 10 && now() - state.at < 6000,
    status: () => ({ ...state, healthy: !!child && state.fps >= 10 && now() - state.at < 6000 }),
    close() { closed = true; cancel(timer); stopChild(); },
  };
}
