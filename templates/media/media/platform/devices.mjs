// 配过对的设备（自己的手机、平板、别的电脑经 Tailscale 或局域网连进来）：每台一把自己的凭据，权限和本机一样。
// 配对：本机设置里点「配对」拿一个一次性地址（十分钟内有效、用一次就作废），设备打开它就记下凭据（Cookie cupcat_dev，一年）。
// 存的是凭据的 sha256，不存凭据本身；移除一台，它的凭据当场失效。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { readJson, writeJson } from './agent/jsonfile.mjs';

const CODE_MS = 10 * 60e3;
const sha = t => createHash('sha256').update(t).digest();

// 设备叫什么：从浏览器标识里认系统和浏览器
export function deviceName(ua = '') {
  const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? '安卓' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '设备';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} ${br}` : os;
}

// 这台电脑能被连到的地址：Tailscale 的（100.64.0.0/10）排前面，再是局域网的，最后 主机名.local
export function reachHosts(nets = networkInterfaces(), host = hostname()) {
  const ips = Object.values(nets).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  const tail = ip => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
  return [...new Set([...ips.filter(tail), ...ips.filter(ip => !tail(ip)), `${host.replace(/\.local$/, '')}.local`])];
}

export function createDevices({ file, now = Date.now }) {
  const codes = new Map();
  let book = null;
  // 这会儿读不了：先当没有配过的（不记住，下次再读）；要写的（change）停下报错，不拿空的盖掉配过的设备
  const load = async (change = false) => {
    if (book) return book;
    try { const got = await readJson(file, null, { strict: true }); return (book ||= Array.isArray(got?.devices) ? got : { devices: [] }); }
    catch { if (change) throw new Error('配对记录暂时读不了，稍后再试'); return { devices: [] }; }
  };
  const save = () => writeJson(file, book);
  // 一次性的配对码
  function newCode() {
    for (const [c, until] of codes) if (until < now()) codes.delete(c);
    const code = randomBytes(9).toString('hex');
    codes.set(code, now() + CODE_MS);
    return code;
  }
  // 设备拿配对码来换凭据：对、没过期就给一把新的（回凭据），不然回空
  async function pair(code, name) {
    const until = codes.get(code);
    if (!until || until < now()) return '';
    await load(true);
    if (!codes.delete(code)) return '';   // 读记录的工夫别的设备先用掉了
    const token = randomBytes(32).toString('hex');
    book.devices.push({ id: randomBytes(4).toString('hex'), name: String(name || '设备').slice(0, 60), hash: sha(token).toString('hex'), at: now(), seen: now() });
    await save();
    return token;
  }
  // 带来的凭据是哪台配过对的设备：回那台（没有就回空）；用过的时间记在内存里，一小时写一次盘
  async function check(token) {
    if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
    const h = sha(token), all = await load();
    const d = all.devices.find(x => timingSafeEqual(Buffer.from(x.hash, 'hex'), h));
    if (!d) return null;
    if (now() - (d.seen || 0) > 3600e3) { d.seen = now(); await save(); }
    return d;
  }
  const list = async () => (await load()).devices.map(({ id, name, at, seen }) => ({ id, name, at, seen }));
  async function remove(id) { await load(true); const n = book.devices.length; book.devices = book.devices.filter(d => d.id !== id); if (book.devices.length !== n) await save(); return n !== book.devices.length; }
  return { newCode, pair, check, list, remove };
}
