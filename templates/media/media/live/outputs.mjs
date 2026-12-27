// 往各个平台推流。OBS 只往本机的一个中转（mediamtx）推一路；每个平台各有一个 ffmpeg 小进程，从中转把这一路原样转给平台（不重新编码）。
// 这样做是为了三件事：各平台能单独开、单独停；直播台上贴一次推流码就行，不用进 OBS；这些进程不跟着自媒体服务走——
// 直播中途重启服务（比如修问题），中转和各路转推照常跑，重启后的服务按记下来的进程号把它们认回来。
// 推流地址（各平台的服务器）是设置，存在自媒体数据库 settings/push（servers）；推流码是密钥，只存在本机一个只有本人能读的文件里，不出现在页面、状态推送、会话存档和我们自己的日志里。
// 但它会出现在转推进程（ffmpeg）的启动参数里：ffmpeg 不能从文件读它（「-/选项」只认 ffmpeg 自己的选项，RTMP 这类协议选项报不认识；-fpre 预设只给编码器）。
// 所以 macOS 和默认配置的 Linux 上，同一台电脑的其他用户用 ps 也能看到推流码，多人共用的电脑上开播要当心。
// 查这些进程时只看进程号和程序名，不要把参数打印出来。
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, unlink, open, chmod } from 'node:fs/promises';
import { connect } from 'node:net';
import path from 'node:path';
import { memorySetting } from '../common/settings.mjs';
import { svcPort } from '../lib/portable.mjs';

export const PUSH_PLATFORMS = ['bilibili', 'xiaohongshu', 'weixin', 'douyin', 'youtube', 'tiktok'];   // 六个平台同时推流；外网两个（YouTube、TikTok）也是贴“服务器地址 + 推流码”
const SETTLE = 6000;      // 转推进程活过这么久才算“在推”：连不上或推流码不对，平台会马上断开
const MAX_QUICK = 6;      // 连着几次一起来就死，不再重试，报失败
const clip = text => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);

// 默认的进程存活判断：进程号还在，而且确实是那个程序（防止进程号被别的程序重用）。
const realAlive = (pid, name) => new Promise(resolve => {
  if (!pid) return resolve(false);
  execFile('ps', ['-p', String(pid), '-o', 'comm='], (error, out) => resolve(!error && path.basename(out.trim()) === name));
});
const portOpen = port => new Promise(resolve => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); });

export function createOutputs({ dir, servers = memorySetting({}), port = Number(process.env.CUPCAT_RELAY_PORT || svcPort(19350)), ffmpeg = 'ffmpeg', mediamtx = 'mediamtx', feed = async () => {}, unfeed = async () => {},
  onChange = () => {}, spawn = nodeSpawn, alive = realAlive, ready = portOpen, kill = (pid, signal = 'SIGTERM') => { try { process.kill(pid, signal); } catch { /* 已经没了 */ } }, tickMs = 2000, now = () => Date.now() } = {}) {
  // OBS 推进中转的地址要带一段应用名（这里是 live）：OBS 用的 librtmp 把“服务器”拆成主机和应用名，只有主机没有应用名时报“No application or playpath in URL!”，连上就自己断开，转推那头就一直“打不开输入”。
  const feedApp = 'live', feedUrl = `rtmp://127.0.0.1:${port}/${feedApp}`, feedKey = 'cupcat';
  const file = name => path.join(dir, name);
  // want：主播要它开着；pid：转推进程；since：这一次是什么时候起的；quick：连着几次一起来就死；error：最近一次为什么停
  let state = { relay: 0, targets: {} }, saved = {}, loaded = null, closed = false, busy = Promise.resolve();
  const target = platform => state.targets[platform] ||= { want: false, pid: 0, since: 0, quick: 0, error: '' };
  const persist = () => writeFile(file('state.json'), JSON.stringify(state), { mode: 0o600 }).catch(() => {});
  // 这些操作一个一个来，免得连点两下起出两个进程。
  const serial = work => { const next = busy.then(work, work); busy = next.catch(() => {}); return next; };

  async function load() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try { const old = JSON.parse(await readFile(file('state.json'), 'utf8')); if (old?.targets) state = { relay: old.relay || 0, targets: old.targets }; } catch { /* 第一次用 */ }
    // 推流地址在库里；只认推流码文件还在的
    const stored = (await servers.read({})) || {};
    for (const platform of PUSH_PLATFORMS) {
      try { if (!stored[platform]) throw new Error('没存过'); await readFile(file(`${platform}.key`)); saved[platform] = stored[platform]; } catch { delete saved[platform]; }
    }
    // 上一个服务留下的进程：还活着就认回来，没了就照主播原来的意思重新起。
    if (!await alive(state.relay, path.basename(mediamtx))) state.relay = 0;
    for (const t of Object.values(state.targets)) if (!await alive(t.pid, path.basename(ffmpeg))) t.pid = 0;
    onChange();
  }
  // 没读成不记着失败：下次再读
  const whenLoaded = () => loaded ||= load().catch(e => { loaded = null; throw e; });

  async function startRelay() {
    if (await alive(state.relay, path.basename(mediamtx))) return;
    // 中转只听本机，只开 RTMP，别的协议和管理接口都关掉（漏关一个，它默认的端口被别的程序占着时整个中转起不来）。
    await writeFile(file('mediamtx.yml'), ['logLevel: warn', 'api: no', 'metrics: no', 'pprof: no', 'playback: no', 'rtsp: no', 'hls: no', 'webrtc: no', 'srt: no', 'moq: no', 'rtmp: yes', `rtmpAddress: 127.0.0.1:${port}`, 'paths:', `  ${feedApp}/${feedKey}:`, '    source: publisher', ''].join('\n'));
    const log = await open(file('relay.log'), 'w');
    const child = spawn(mediamtx, [file('mediamtx.yml')], { detached: true, stdio: ['ignore', log.fd, log.fd] });
    child.on?.('error', () => {}); child.unref?.(); await log.close();
    state.relay = child.pid || 0; await persist();
    for (let i = 0; i < 40 && !await ready(port); i++) await new Promise(r => setTimeout(r, 100));
    if (!await ready(port)) throw new Error('本机中转没起来（mediamtx 装了吗？）');
  }
  async function startPusher(platform) {
    const t = target(platform);
    const key = (await readFile(file(`${platform}.key`), 'utf8')).trim();
    // 原样转发，不重新编码。推流码单独用 -rtmp_playpath 给，和 OBS 的“服务器 + 推流码”是同一种拼法。
    const log = await open(file(`${platform}.log`), 'w');
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'warning', '-rw_timeout', '15000000', '-i', `${feedUrl}/${feedKey}`, '-c', 'copy', '-f', 'flv', '-flvflags', 'no_duration_filesize', '-rtmp_playpath', key, saved[platform]],
      { detached: true, stdio: ['ignore', log.fd, log.fd] });
    child.on?.('error', () => {}); child.unref?.(); await log.close();
    t.pid = child.pid || 0; t.since = now(); await persist();
    if (!t.pid) throw new Error('转推没起来（ffmpeg 装了吗？）');
  }
  // 转推进程死了：从它的日志里取最后一行当原因（万一里面带着推流码，抹掉）。
  async function reason(platform) {
    try {
      const key = (await readFile(file(`${platform}.key`), 'utf8')).trim();
      const line = (await readFile(file(`${platform}.log`), 'utf8')).trim().split('\n').filter(Boolean).at(-1) || '';
      return clip(key ? line.split(key).join('（推流码）') : line);
    } catch { return ''; }
  }
  const wanted = () => Object.values(state.targets).some(t => t.want);

  // 每两秒看一眼：该开着的转推进程死了就重起；连着几次都是一起来就死，说明地址或推流码不对，停下来报失败。
  async function tick() {
    if (closed) return;
    await whenLoaded();
    let changed = false;
    for (const [platform, t] of Object.entries(state.targets)) {
      if (!t.want || await alive(t.pid, path.basename(ffmpeg))) continue;
      const lived = t.pid ? now() - t.since : 0;
      // 推稳了以后断的（平台把流掐了、网断了）：记下时刻，直播台报警“平台断开了推流”
      if (t.pid) {
        if (lived >= SETTLE) t.droppedAt = now();
        t.error = await reason(platform); t.pid = 0; changed = true;
        // 是本机这头还没画面（OBS 还没推进中转，转推进程打不开输入）：不算“连不上平台”，最多再等 10 轮（约 20 秒）；OBS 推进来要一两秒，等得太短会误判失败、把中转关掉
        if (lived < SETTLE && /Error opening input/i.test(t.error) && (t.waiting || 0) < 10) t.waiting = (t.waiting || 0) + 1;
        else { t.quick = lived >= SETTLE ? 0 : t.quick + 1; if (lived >= SETTLE) t.waiting = 0; }
      }
      if (t.quick >= MAX_QUICK) { t.want = false; t.error ||= '连不上平台'; changed = true; continue; }
      try { await startRelay(); await feed(feedUrl, feedKey); await startPusher(platform); changed = true; }
      catch (e) { t.error = clip(e.message); t.quick++; changed = true; }   // 起都起不来也算一次，不然会一直显示「连接中」
    }
    if (!wanted() && state.relay) { await unfeed().catch(() => {}); kill(state.relay); state.relay = 0; changed = true; }
    if (changed) { await persist(); onChange(); }
  }
  const timer = setInterval(() => { serial(tick).catch(() => {}); }, tickMs);
  timer.unref?.();
  serial(tick).catch(() => {});

  return {
    dir, feedUrl,
    ready: whenLoaded,
    tick: () => serial(tick),
    // 面板拿到的：有没有存过推流码、平台服务器的主机名、现在的状态。不含推流码，也不含完整地址（有的平台把码放在地址里）。
    view() {
      const out = {};
      for (const platform of PUSH_PLATFORMS) {
        const t = state.targets[platform] || {}, server = saved[platform];
        let host = ''; try { host = server ? new URL(server.replace(/^rtmps?:/i, 'http:')).hostname : ''; } catch { /* 地址怪，不显示 */ }
        out[platform] = { saved: !!server, host, state: !t.want ? (t.error ? 'failed' : 'off') : t.pid && now() - t.since >= SETTLE ? 'live' : 'connecting', since: t.want && t.pid ? t.since : 0, error: t.want ? '' : t.error || '', droppedAt: t.want ? t.droppedAt || 0 : 0, why: t.want && t.droppedAt ? t.error || '' : '' };   // 重试中、在推的时候不挂着上一次的原因
      }
      return out;
    },
    // 存一个平台的推流地址和推流码。平台只给一整条地址时，码留空，按最后一个斜杠拆开。
    save: (platform, { server, key } = {}) => serial(async () => {
      await whenLoaded();
      if (!PUSH_PLATFORMS.includes(platform)) throw new Error('不认识的平台');
      if (state.targets[platform]?.want) throw new Error('这个平台正在推流，先停掉再改');
      server = String(server || '').trim(); key = String(key || '').trim();
      if (!key && /^rtmps?:\/\/[^/]+\/.+\/[^/]+$/i.test(server)) { const cut = server.lastIndexOf('/'); key = server.slice(cut + 1); server = server.slice(0, cut); }
      if (!/^rtmps?:\/\/[^\s/]+\/\S*$/i.test(server) || server.length > 500) throw new Error('推流地址要以 rtmp:// 或 rtmps:// 开头，并带上后面的路径');
      if (!key || /\s/.test(key) || key.length > 2000) throw new Error('推流码是空的或者里面有空格');
      await writeFile(file(`${platform}.key`), key, { mode: 0o600 }); await chmod(file(`${platform}.key`), 0o600);
      saved[platform] = server.replace(/\/+$/, ''); await servers.write({ ...saved }); target(platform).error = ''; await persist(); onChange();
    }),
    // 直播台点钥匙时给它看现在存的推流地址和推流码。只给本机直播台（server.mjs 挡掉平板），不进状态推送、不写日志。
    reveal: platform => serial(async () => {
      await whenLoaded();
      if (!PUSH_PLATFORMS.includes(platform)) throw new Error('不认识的平台');
      if (!saved[platform]) return { server: '', key: '' };
      const key = (await readFile(file(`${platform}.key`), 'utf8').catch(() => '')).trim();
      return { server: saved[platform], key };
    }),
    clear: platform => serial(async () => {
      await whenLoaded();
      if (!PUSH_PLATFORMS.includes(platform)) throw new Error('不认识的平台');
      if (state.targets[platform]?.want) throw new Error('这个平台正在推流，先停掉再清');
      await unlink(file(`${platform}.key`)).catch(() => {});
      delete saved[platform]; await servers.write({ ...saved }); delete state.targets[platform]; await persist(); onChange();
    }),
    start: platform => serial(async () => {
      await whenLoaded();
      if (!saved[platform]) throw new Error('先贴上这个平台的推流地址和推流码');
      const t = target(platform);
      if (t.want) return;
      t.want = true; t.quick = 0; t.waiting = 0; t.error = ''; t.droppedAt = 0;
      try { await startRelay(); await feed(feedUrl, feedKey); await startPusher(platform); }
      catch (e) { t.want = false; t.error = clip(e.message); await persist(); onChange(); throw e; }
      await persist(); onChange();
    }),
    stop: platform => serial(async () => {
      await whenLoaded();
      const t = state.targets[platform];
      if (!t) return;
      t.want = false; t.error = ''; if (t.pid) kill(t.pid); t.pid = 0;
      if (!wanted() && state.relay) { await unfeed().catch(() => {}); kill(state.relay); state.relay = 0; }
      await persist(); onChange();
    }),
    // 服务退出时不动中转和转推进程：直播还在进行。
    close() { closed = true; clearInterval(timer); },
  };
}
