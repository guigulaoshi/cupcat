// 剪辑的播放器画面：照 core/render.mjs 算第几帧画哪几层，视频用 <video>、图片用 <img> 解码，画布叠起来，字幕和文字用 text.js 画在最上面；声音就是这些 <video> 自己的声音。
// 停着的时候每换一帧把要用的几个跳到那一秒、都跳好了再画；正着 1 倍速放的时候让它们自己放，差得多了再拉回来；倒放、快放和浏览器放不了的变速只跳帧不出声。
// 每段片段一个元素（同一个素材用在两处也各一个），不再用的收掉；往后一秒要开始的（连同换过的声音）先载入、跳好，快到点时静音着先放起来。
import { frameLayers, frameTexts, audioClips, sourceSeconds, gainAt } from '../core/render.mjs';
import { drawText } from './text.js';

// 一直连着的请求（读素材的 <video>、工程推送）走本机的另一个名字（127.0.0.1 和 localhost 互换）：浏览器内核连同一个地址最多六条，
// 自媒体别的页面（直播台的推送、音量、预览小窗）一直占着几条，换个名字另算六条；服务给这两种请求放行跨地址（engine/serve.mjs 的 cors）
export function side(p) {
  const h = location.hostname, other = h === '127.0.0.1' ? 'localhost' : h === 'localhost' ? '127.0.0.1' : '';
  return other ? `${location.protocol}//${other}:${location.port}${p}` : p;
}

// 素材在本机的路径：file:// 地址或本机绝对路径；Windows 的 file:///C:/a 是 C:/a（不是 /C:/a），C:\a 这样的路径也认；file://主机/共享/a 是网络盘上的 //主机/共享/a；不在本机的回 null
export function localPath(m) {
  const url = m?.url || '';
  if (url.startsWith('file:')) { const u = new URL(url), p = decodeURIComponent(u.pathname); return u.host ? `//${u.host}${p}` : /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p; }
  return url.startsWith('/') || /^[A-Za-z]:[\\/]/.test(url) ? url : null;
}

// 素材在页面上的地址：本机文件走 /vibecut/file，带上内容哈希避免同名文件被覆盖后复用旧流缓存
export function mediaSrc(m) {
  const file = localPath(m);
  const v = m?.hash ? `&v=${encodeURIComponent(String(m.hash).slice(0, 16))}` : '';
  return file ? side(`/vibecut/file?path=${encodeURIComponent(file)}${v}`) : (m?.url || '');
}

// <video> 的 playbackRate 浏览器只认这个范围
const RATE_MIN = 0.0625, RATE_MAX = 16;
const isImage = (c, m) => c.kind === 'image' || !(m?.duration > 0);
const failed = el => el.tagName === 'IMG' ? el.dataset.failed === '1' : !!el.error;
const decoded = el => el.tagName === 'IMG' ? el.complete && el.naturalWidth > 0 : el.readyState >= 2 && !el.seeking && el.videoWidth > 0;

// onLoading(true / false)：要画的那一帧读了 LOADING_MS 还没读出来就叫 true（页面转圈），画出来了叫 false
const LOADING_MS = 300, REBUILD_MS = 1000, SEEK_TIMEOUT_MS = 6000, IDLE_RESET_MS = 60000;
// 放着的时候，下一段（画面和换过的声音）提前这么多秒静音起播，到点只取消静音
const PREROLL_S = 0.3;
export function createPreview(canvas, getProject, onLoading = () => {}) {
  const ctx = canvas.getContext('2d'), els = new Map(), rebuiltAt = new Map();
  let token = 0, painted = -1, waiters = [], audio = null, slow = null, loading = false, lastShowAt = Date.now();
  function wait(on) {
    if (on) { slow ||= setTimeout(() => { loading = true; onLoading(true); }, LOADING_MS); return; }
    clearTimeout(slow); slow = null;
    if (loading) { loading = false; onLoading(false); }
  }
  function element(c, m) {
    const src = mediaSrc(m), image = isImage(c, m);
    let el = els.get(c.id);
    if (el && el.dataset.src === src && (el.tagName === 'IMG') === image) {
      // 静置、断连或服务重启后 <video> 一旦出错或长时间无源不会自己恢复：隔 REBUILD_MS 重建一个干净的元素，避免永久黑屏
      const now = Date.now();
      const dead = failed(el) || (el.tagName === 'VIDEO' && el.networkState === 3 && now - Number(el.dataset.born || 0) > REBUILD_MS);
      if (!dead) return el;
      if (now - (rebuiltAt.get(c.id) || 0) < REBUILD_MS) return el;
      rebuiltAt.set(c.id, now);
    }
    if (el) drop(el);
    if (image) {
      el = new Image(); el.decoding = 'async';
      el.addEventListener('error', () => { el.dataset.failed = '1'; });
      el.addEventListener('load', () => { rebuiltAt.delete(c.id); });
    } else {
      el = document.createElement('video'); el.preload = 'auto'; el.playsInline = true;
      el.dataset.born = String(Date.now());
      el.addEventListener('loadeddata', () => { rebuiltAt.delete(c.id); });
    }
    el.crossOrigin = 'anonymous';
    el.dataset.src = src; el.src = src;
    els.set(c.id, el);
    return el;
  }
  function drop(el) { if (el.tagName === 'VIDEO') { el.pause(); el.removeAttribute('src'); el.load(); } else el.removeAttribute('src'); }
  // 第 f 帧用到的：画面几层、出声的几段
  function wanted(p, f) {
    const layers = frameLayers(p, f), sounds = audioClips(p).filter(a => f >= Math.round(a.start * p.fps) && f < Math.round((a.start + a.seconds) * p.fps));
    const byId = new Map(p.tracks.flatMap(t => t.items.map(c => [c.id, c])));
    // 视频换过的声音（降噪、分离的）另开一个元素放，片段本身不出声
    for (const a of sounds) if (!byId.has(a.id)) byId.set(a.id, { ...byId.get(a.clip), id: a.id, media: a.media });
    return { layers, sounds, byId };
  }
  // 等 el 发出 events 中的一个（出错或超时也算等到了，防止静置后解码器挂死永久不回）
  const once = (el, events, ms = SEEK_TIMEOUT_MS) => new Promise(resolve => {
    let timer = 0;
    const done = () => { clearTimeout(timer); for (const e of [...events, 'error']) el.removeEventListener(e, done); resolve(); };
    for (const e of [...events, 'error']) el.addEventListener(e, done);
    if (ms > 0) timer = setTimeout(done, ms);
  });
  // 静置很久（如休眠唤醒、后台挂起很久）后浏览器可能已回收空闲视频解码器：释放旧元素让本次按需重建
  function recoverIfIdle() {
    const now = Date.now(), gap = now - lastShowAt;
    lastShowAt = now;
    if (gap > IDLE_RESET_MS && els.size) {
      for (const el of els.values()) drop(el);
      els.clear();
      rebuiltAt.clear();
    }
    if (audio?.state === 'suspended') audio.resume().catch(() => {});
  }
  // 素材第 t 秒那一帧：导出取离 t 最近的一帧，浏览器跳到 t 显示的是 t 之前那一帧，所以多跳半帧
  const aim = (p, t, el) => Math.min(t + 0.5 / p.fps, Math.max(0, el.duration - 1e-3));
  // 跳到第 t 秒、那一帧能画了再回。还没读到长度时跳不了（浏览器不报跳好了），先等读到。图片等它载入
  async function seekTo(p, el, t) {
    if (el.tagName === 'IMG') { if (!el.complete) await once(el, ['load']); return; }
    if (el.error) return;
    if (el.readyState < 1) await once(el, ['loadedmetadata']);
    if (el.error) return;
    const want = aim(p, t, el);
    if (Math.abs(el.currentTime - want) > 1e-3 || el.seeking) { const seeked = once(el, ['seeked']); el.currentTime = want; await seeked; }
    if (el.readyState < 2) await once(el, ['loadeddata', 'canplay']);
  }
  // 有一层还没解码出来就先不画，留着上一帧（不闪黑）；出错的那层跳过
  function draw(p, f, layers) {
    if (layers.some(l => { const el = els.get(l.id); return !el || (!failed(el) && !decoded(el)); })) { wait(true); return; }
    wait(false);
    if (canvas.width !== p.width || canvas.height !== p.height) { canvas.width = p.width; canvas.height = p.height; }
    ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const l of layers) {
      const el = els.get(l.id);
      if (failed(el)) continue;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      ctx.translate(l.cx, l.cy); ctx.rotate(l.rotation * Math.PI / 180);
      ctx.drawImage(el, -l.width / 2, -l.height / 2, l.width, l.height);
      ctx.restore();
    }
    for (const c of frameTexts(p, f)) drawText(ctx, p, c);
  }
  // 音量：1 以下用 <video> 自己的音量（el.volume 要在 0 到 1 之间）；超过 1 接到 Web Audio 上放大（接上以后一直走它）
  function loudness(el, volume) {
    if (volume <= 1 && !el.gain) { el.volume = Math.max(0, volume); return; }
    if (!el.gain) {
      audio ||= new AudioContext();
      el.gain = audio.createGain();
      audio.createMediaElementSource(el).connect(el.gain).connect(audio.destination);
    }
    el.volume = 1; el.gain.gain.value = volume;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  }
  // 不再用的收掉（留着正在用的）
  function prune(keep) { for (const [id, el] of els) if (!keep.has(id)) { drop(el); els.delete(id); } }
  function settle(f) { painted = f; const w = waiters; waiters = []; for (const r of w) r(); }

  // 停着：画第 f 帧
  async function still(f) {
    const p = getProject(), my = ++token, { layers, sounds, byId } = wanted(p, f);
    wait(true);
    prune(new Set([...layers.map(l => l.id), ...sounds.map(s => s.id)]));
    for (const el of els.values()) if (el.tagName === 'VIDEO') el.pause();
    await Promise.all(layers.map(l => { const c = byId.get(l.id); return seekTo(p, element(c, p.media[l.media]), l.seconds); }));
    if (my !== token) return;
    draw(p, f, layers);
    settle(f);
  }
  // 放着：1 倍速正着放、浏览器放得了的变速，让它们自己放，差 0.15 秒以上拉回来；别的只跳到那一帧、不出声。每次调都重画
  function playing(f, rate) {
    const p = getProject(), { layers, sounds, byId } = wanted(p, f);
    const keep = new Set([...layers.map(l => l.id), ...sounds.map(s => s.id)]), audible = new Map(sounds.map(s => [s.id, s]));
    const ahead = start => start > f && start <= f + p.fps * rate;
    const soon = rate > 0 ? [
      ...[...byId.values()].filter(c => c.media && p.media[c.media] && !keep.has(c.id) && c.enabled && ahead(c.start)),
      ...audioClips(p).filter(a => !keep.has(a.id) && !byId.has(a.id) && byId.has(a.clip) && ahead(Math.round(a.start * p.fps))).map(a => ({ ...byId.get(a.clip), id: a.id, media: a.media })),
    ] : [];
    prune(new Set([...keep, ...soon.map(c => c.id)]));
    token++;
    for (const c of soon) {
      const el = element(c, p.media[c.media]);
      if (el.tagName !== 'VIDEO') continue;
      el.muted = true;
      const t = c.in / p.fps, lead = (c.start - f) / p.fps, speed = c.speed || 1;
      const runs = rate === 1 && !c.freeze && speed >= RATE_MIN && speed <= RATE_MAX;
      const window = runs ? Math.min(PREROLL_S, t / speed) : 0;
      if (window > 0 && lead <= window) {
        // 快到了：静音着先放起来，到点只取消静音，不用等它起播（起播要一小会儿，到点才放会吞掉开头的字）
        const at = t - lead * speed;
        el.playbackRate = speed;
        if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - at) > 0.15) el.currentTime = at;
        if (el.paused) el.play().catch(() => {});
        continue;
      }
      if (!el.paused) el.pause();
      const at = aim(p, t - window * speed, el);
      if (!el.seeking && el.readyState >= 1 && Math.abs(el.currentTime - at) > 0.5 / p.fps) el.currentTime = at;
    }
    for (const id of keep) {
      const c = byId.get(id), el = element(c, p.media[c.media]);
      if (el.tagName !== 'VIDEO') continue;
      const t = sourceSeconds(p, c, f), s = audible.get(id);
      const runs = rate === 1 && !c.freeze && c.speed >= RATE_MIN && c.speed <= RATE_MAX;
      el.muted = !runs || !s;
      // 音量照这一帧的淡入淡出算
      if (s) loudness(el, gainAt(s, f / p.fps - s.start));
      if (!runs) { if (!el.paused) el.pause(); if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - aim(p, t, el)) > 0.5 / p.fps) el.currentTime = aim(p, t, el); continue; }
      el.playbackRate = c.speed;
      if (el.readyState >= 1 && Math.abs(el.currentTime - t) > 0.15) el.currentTime = aim(p, t, el);
      if (el.paused) el.play().catch(() => {});
    }
    draw(p, f, layers);
    settle(f);
  }
  return {
    // 播放头到了第 f 帧：rate 是 0（停着）或者正在放的倍速
    show(f, rate = 0) { recoverIfIdle(); return rate ? playing(f, rate) : still(f); },
    stop() { for (const el of els.values()) if (el.tagName === 'VIDEO') el.pause(); },
    // 放掉所有素材（停播、断开读视频的连接）：切走这一页时用，下一次 show 再按需载入
    release() { token++; wait(false); for (const el of els.values()) drop(el); els.clear(); rebuiltAt.clear(); painted = -1; },
    // 画好第 f 帧以后回（测试用）
    painted(f) { return painted === f ? Promise.resolve() : new Promise(r => waiters.push(r)).then(() => painted === f ? null : this.painted(f)); },
  };
}
