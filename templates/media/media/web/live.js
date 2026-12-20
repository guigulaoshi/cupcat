// 直播容器页（/live）：整页嵌着电脑直播台（/studio）；直播记录是自媒体对话自己的页签。经 shell 通道告诉外壳 host.mjs 直播台在这一页的最上面（没有标签栏，偏移是 0）。
(() => {
  const TONE_KEY = 'cupcat-studio-mode';
  const shell = window.webkit?.messageHandlers?.shell;
  const frames = new Map();
  const stage = document.getElementById('frames');

  const applyTone = t => {
    if (t === 'dark') document.documentElement.dataset.mode = 'dark';
    else if (t === 'light') document.documentElement.dataset.mode = 'light';
    else delete document.documentElement.dataset.mode;
    for (const f of frames.values()) {
      try { f.contentWindow?.cupcatTone?.(t); } catch { /* 跨端口 */ }
      try { f.contentWindow?.postMessage({ catbox: 'tone', tone: t }, '*'); } catch { /* 忽略 */ }
    }
  };
  window.cupcatTone = window.catboxTone = t => applyTone(t);
  addEventListener('message', e => { if (e.data?.catbox === 'tone') applyTone(e.data.tone); });
  try { const saved = localStorage.getItem(TONE_KEY); if (saved) applyTone(saved); } catch { /* 忽略 */ }
  addEventListener('storage', e => { if (e.key === TONE_KEY && e.newValue) applyTone(e.newValue); });

  const f = document.createElement('iframe');
  f.src = '/studio';
  f.allow = 'microphone; camera; clipboard-read; clipboard-write; fullscreen';
  stage.append(f);
  frames.set('desktop', f);
  const report = () => shell?.postMessage({ op: 'liveTab', mode: 'desktop', top: 0 });
  window.cupcatLiveTab = () => report();
  report();
})();
