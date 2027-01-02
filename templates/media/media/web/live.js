// 直播容器页（/live）：整页嵌着电脑直播台（/studio）；直播记录是自媒体对话自己的页签。经 shell 通道告诉外壳 host.mjs 直播台在这一页的最上面（没有标签栏，偏移是 0）。
(() => {
  const shell = window.webkit?.messageHandlers?.shell;
  const frames = new Map();
  const stage = document.getElementById('frames');
  let lastLang = null, lastSafe = null;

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

  addEventListener('catboxtone', e => { for (const f of allFrames()) sendTone(f, e.detail); });   // 这一页换了（tone.js），套着的跟着换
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
    sendTone(f, window.catboxGetTone());
    if (lastLang) sendLang(f, lastLang);
    if (lastSafe) sendSafe(f, lastSafe);
  };

  window.cupcatTone = t => window.catboxTone(t);   // 应用叫的老名字
  addEventListener('message', e => {
    const d = e.data;
    if (d?.catbox === 'lang') applyLang(d.lang);
    else if (d?.catbox === 'safe') applySafe(d);
  });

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
