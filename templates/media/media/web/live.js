// 直播容器页（/live）：整页嵌着电脑直播台（/studio）；直播记录是自媒体对话自己的页签。经 shell 通道告诉外壳 host.mjs 直播台在这一页的最上面（没有标签栏，偏移是 0）。
(() => {
  const TONE_KEY = 'cupcat-studio-mode';
  const shell = window.webkit?.messageHandlers?.shell;
  const frames = new Map();
  const stage = document.getElementById('frames');
  let lastTone = null, lastLang = null, lastSafe = null;

  const sendTone = (f, t) => {
    try { f.contentWindow?.cupcatTone?.(t); } catch { /* 跨端口 */ }
    try { f.contentWindow?.postMessage({ catbox: 'tone', tone: t }, '*'); } catch { /* 忽略 */ }
  };
  const sendLang = (f, l) => {
    try { f.contentWindow?.postMessage({ catbox: 'lang', lang: l }, '*'); } catch { /* 忽略 */ }
  };
  const sendSafe = (f, s) => {
    try { f.contentWindow?.postMessage(s, '*'); } catch { /* 忽略 */ }
  };
  const allFrames = () => new Set([...frames.values(), ...stage.querySelectorAll('iframe')]);

  const applyTone = t => {
    lastTone = t;
    if (t === 'dark') document.documentElement.dataset.mode = 'dark';
    else if (t === 'light') document.documentElement.dataset.mode = 'light';
    else delete document.documentElement.dataset.mode;
    for (const f of allFrames()) sendTone(f, t);
  };
  const applyLang = l => {
    if (l !== 'en' && l !== 'zh') return;
    lastLang = l;
    for (const f of allFrames()) sendLang(f, l);
  };
  const applySafe = data => {
    lastSafe = { catbox: 'safe', top: Number(data.top) || 0, right: Number(data.right) || 0, bottom: Number(data.bottom) || 0, left: Number(data.left) || 0, exit: Number(data.exit) || 0 };
    for (const f of allFrames()) sendSafe(f, lastSafe);
  };
  const syncFrame = f => {
    if (lastTone != null) sendTone(f, lastTone);
    if (lastLang) sendLang(f, lastLang);
    if (lastSafe) sendSafe(f, lastSafe);
  };

  window.cupcatTone = window.catboxTone = t => applyTone(t);
  addEventListener('message', e => {
    const d = e.data;
    if (d?.catbox === 'tone') applyTone(d.tone);
    else if (d?.catbox === 'lang') applyLang(d.lang);
    else if (d?.catbox === 'safe') applySafe(d);
  });
  try { const saved = localStorage.getItem(TONE_KEY); if (saved) applyTone(saved); } catch { /* 忽略 */ }
  addEventListener('storage', e => { if (e.key === TONE_KEY && e.newValue) applyTone(e.newValue); });

  const f = document.createElement('iframe');
  f.src = '/studio';
  f.allow = 'microphone; camera; clipboard-read; clipboard-write; fullscreen';
  f.addEventListener('load', () => syncFrame(f));
  stage.append(f);
  frames.set('desktop', f);
  const report = () => shell?.postMessage({ op: 'liveTab', mode: 'desktop', top: 0 });
  window.cupcatLiveTab = () => report();
  report();
})();
