// 直播间网页共用的部分（电脑直播 rooms.mjs 用）：
// - 读评论的脚本：照 extension/manifest.json 的 content_scripts，哪个网站用哪几个、在哪个环境（写了 "world": "MAIN" 的放在网页自己的环境，别的放在隔开的环境）、
//   只在主框还是每个框都插。每个网页（每个框）一开，预加载脚本（preload-room.cjs）来要一次，每次现读文件，改了脚本刷新网页就用上新的（热插拔）。
// - 脚本送来的（chrome.runtime.sendMessage({ path, body })）：只放行清单里的几种，转给本机服务，把服务的回答交回去；服务没回就回 { offline: true }。
// - 网页要摄像头、麦克风一律不给（这些网页只读评论；原来某个开播页面会把摄像头一直开着）。
import { ipcMain, session } from 'electron';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { EXTENSION, webPartition } from './paths.mjs';
import { svcPort } from '../lib/portable.mjs';

export const MUTE_PAGE = "setInterval(() => { for (const v of document.querySelectorAll('video, audio')) if (!v.muted) v.muted = true; }, 500);";
// https://live.douyin.com/* 这样的写法换成正则：* 是任意一串字
const rule = m => `^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')}`;
function manifest() { try { return JSON.parse(readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).content_scripts || []; } catch { return []; } }

// 这个地址、这个框要插哪些脚本：[{ world: 'main' | 'cupcat', code }]。
export function scriptsFor(url, isMain) {
  const out = [];
  for (const entry of manifest()) {
    const files = entry.js || [], patterns = (entry.matches || []).map(rule);
    if (!isMain && !entry.all_frames) continue;
    if (!patterns.some(p => new RegExp(p).test(url))) continue;
    for (const file of files) {
      let code; try { code = readFileSync(path.join(EXTENSION, file), 'utf8'); } catch { continue; }
      out.push({ world: entry.world === 'MAIN' ? 'main' : 'cupcat', code: `${code}\n//# sourceURL=cupcat-extension/${file}` });
    }
  }
  return out;
}
// 改了哪些脚本，就刷新用到它们的网页（manifest.json 改了就全刷）：回一组网址正则
export function stamps() {
  const out = {};
  try { for (const n of readdirSync(EXTENSION)) if (n.endsWith('.js') || n === 'manifest.json') out[n] = statSync(path.join(EXTENSION, n)).mtimeMs; } catch { }
  return out;
}
export function changedPatterns(before, now) {
  const changed = new Set([...Object.keys(now).filter(k => now[k] !== before[k]), ...Object.keys(before).filter(k => !(k in now))]);
  if (!changed.size) return [];
  return manifest().filter(e => changed.has('manifest.json') || (e.js || []).some(f => changed.has(f))).flatMap(e => (e.matches || []).map(rule));
}

// 每个直播间网页登记自己转给哪个服务、放行哪几种：wc.cupcatRoom = { base, allow }
let wired = false;
export function wire() {
  if (wired) return;
  wired = true;
  ipcMain.on('room-scripts', (e, { url, main }) => {
    // 小红书找直播间的那一页：只插找直播间的脚本（extension/xhs-look.js，每次现读），在网页自己的环境、主框
    if (e.sender.cupcatFinder) { let look = ''; try { look = readFileSync(path.join(EXTENSION, 'xhs-look.js'), 'utf8'); } catch { } e.returnValue = { mute: MUTE_PAGE, scripts: main && look ? [{ world: 'main', code: look }] : [] }; return; }
    const room = e.sender.cupcatRoom;
    if (!room) { e.returnValue = { mute: '', scripts: [] }; return; }
    // 直播间自己要多插的几段（room.extraMain）：网页自己的环境、主框
    const more = main ? (room.extraMain || []).map(code => ({ world: 'main', code })) : [];
    e.returnValue = { mute: MUTE_PAGE, scripts: [...scriptsFor(String(url || ''), !!main), ...more] };
  });
  ipcMain.handle('cupcat', async (e, message) => {
    const room = e.sender.cupcatRoom, p = message?.path;
    if (!room || !room.allow.includes(p)) return {};
    try {
      const r = await fetch(`${room.base}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(message.body ?? {}), signal: AbortSignal.timeout(20000) });
      return r.ok ? await r.json().catch(() => ({})) : { offline: true };
    } catch { return { offline: true }; }
  });
  for (const s of [session.fromPartition(webPartition()), session.fromPartition('cupcat-guest')]) {
    // 网页要摄像头、麦克风一律不给；只有剪辑页右栏的「录像机」标签（本机 64979，换了端口的一套跟着平移）给摄像头和麦克风（来源和发问的地址有一个是它就算）
    const rec = (...us) => us.some(u => { try { return new URL(u).origin === `http://127.0.0.1:${svcPort(64979)}`; } catch { return false; } });
    s.setPermissionRequestHandler((_wc, permission, done, details) => done(!['media', 'camera', 'microphone'].includes(permission) || rec(details?.requestingUrl)));
    s.setPermissionCheckHandler((_wc, permission, origin, details) => !['media', 'camera', 'microphone'].includes(permission) || rec(origin, details?.requestingUrl));
  }
}
