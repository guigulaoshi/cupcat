// 手机预览里现画的那层（vibecut/engine/GRAPHICS.md「手机」）：底下是视频流，HTML 动画由手机照视频正显示的那一帧画，动画上面的字用电脑画好的图。
// 改了动画、参数、字，只重取这一层，视频流不重出。
window.cupcatLive = (() => {
  const LATE_MS = 120, SPARE_S = 8, QUIET_MS = 250;
  let over = null, who = null, doc = null, rev = '', asking = '', core = null, shown = -1, ticket = 0, images = new Map();
  // 这台手机的浏览器画不画得了：Chromium 的大版本，别的内核是 0
  const chrome = Number(/(?:Chrome|Chromium)\/(\d+)/.exec(navigator.userAgent)?.[1]) || 0;
  const v = document.getElementById('v'), box = document.getElementById('live'), stage = v.closest('.stage');
  const base = () => (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
  const load = async () => (core ||= Promise.all(['web/overlay.js', 'core/graphics.mjs', 'core/render.mjs'].map(f => import(`${base()}/vibecut/${f}`))).catch(e => { core = null; throw e; }));
  // 盖在画面正上方：视频在它的框里按比例居中（竖着靠上），照实际画面的位置摆
  function fit() {
    if (!doc || box.hidden) return;
    const s = stage.getBoundingClientRect(), r = v.getBoundingClientRect(), k = Math.min(r.width / doc.project.width, r.height / doc.project.height), w = doc.project.width * k, h = doc.project.height * k;
    const top = document.fullscreenElement ? (r.height - h) / 2 : 0;
    Object.assign(box.style, { left: `${r.left - s.left - stage.clientLeft + (r.width - w) / 2}px`, top: `${r.top - s.top - stage.clientTop + top}px`, width: `${w}px`, height: `${h}px` });
    draw(shown, !v.paused);
  }
  // 要看的动画还没画出来：叫页面转圈（film.js 的 showBuf），底下是黑的不能就那么黑着。很快就好的不闪
  let late = 0, waiting = false;
  const say = on => { waiting = on; document.dispatchEvent(new CustomEvent('live-wait')); };
  function mark() {
    if (over && doc && shown >= 0 && over.pending(doc.project, shown)) { if (!waiting) late ||= setTimeout(() => { late = 0; say(true); }, LATE_MS); return; }
    clearTimeout(late); late = 0; if (waiting) say(false);
  }
  // 闲着时把别处的动画一段段先载好；视频流自己要用网时让着它：后面缓冲够了、或者播放器不在下东西才载，一卡就停手
  let warming = null;
  const roomy = () => { const t = v.currentTime, b = v.buffered; if (v.networkState === 1) return true; for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.1 && b.end(i) > t) return b.end(i) - t >= SPARE_S || b.end(i) >= v.duration - 0.5; return false; };
  setInterval(() => {
    if (warming || !over || !doc || shown < 0 || document.hidden || v.seeking || v.readyState < 2 || busy || wait.length || over.pending(doc.project, shown) || !roomy()) return;
    const job = warming = over.warm(doc.project, shown);
    void job?.done.then(() => { if (warming === job) warming = null; });
  }, 500);
  v.addEventListener('waiting', () => { warming?.cancel(); warming = null; });
  const frameAt = t => Math.min(doc.total - 1, Math.max(0, Math.floor(t * doc.project.fps + 0.01)));
  function text(ctx, p, c) { const img = images.get(doc.texts[c.id]); if (img?.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, p.width, p.height); }
  async function draw(f, playing) {
    if (!over || f < 0) return;
    const my = ++ticket;
    shown = f;
    if (playing) { over.prepare(doc.project, f); over.place(doc.project, f); mark(); return; }
    // 停着：先照旧叠好，画准了再叠一次
    over.place(doc.project, f);
    const ready = over.prepare(doc.project, f, true); mark();
    await ready;
    if (my === ticket && over) { over.place(doc.project, f); mark(); }
  }
  // 照视频真正显示的那一帧走；没有这个接口的浏览器照播放位置走
  // 字的图一条片子有上百张：手机跟电脑之间能同时跑的请求就几条，全放出去会把视频要的那段堵在后面。眼前正要用的马上取，别的一次两张、离得近的先取
  let wait = [], busy = 0;
  function fetchTexts() {
    const t = v.currentTime || 0, far = x => (t < x.at[0] ? x.at[0] - t : t >= x.at[1] ? (t - x.at[1]) * 2 : 0);
    wait.sort((a, b) => far(a) - far(b));
    while (wait.length && (far(wait[0]) === 0 || (busy < 2 && !v.seeking))) {
      const x = wait.shift(), { img, src } = x;
      if (img.getAttribute('src')) continue;
      busy++;
      img.onload = () => { busy--; if (over) over.place(doc.project, shown); fetchTexts(); };
      img.onerror = () => { busy--; img.removeAttribute('src'); again(x); fetchTexts(); };
      img.src = src;
    }
  }
  // 有一张没取到（网断一下、电脑那头一时没读出来）：隔一会儿再取，越等越久，最多隔 8 秒；不再取的话这条字要到重开页面才有。这一版已经不用它了就算了
  function again(x) {
    const n = x.tries = (x.tries || 0) + 1;
    setTimeout(() => { if ([...images.values()].includes(x.img)) { wait.push(x); fetchTexts(); } }, Math.min(8000, 250 * 2 ** n));
  }
  for (const t of ['seeking', 'seeked', 'timeupdate']) v.addEventListener(t, () => { if (wait.length) fetchTexts(); });
  // 放着时照浏览器「出了新一帧」的通知画；通知断了（隔 QUIET_MS 没来，视频却在走）就照播放位置画，字和动画不能等到暂停才出来
  let raf = 0, frame = 0, heard = 0, told = false;
  const onFrame = (_, m) => { frame = 0; heard = performance.now(); if (!over) return; draw(frameAt(m.mediaTime), !v.paused); frame = v.requestVideoFrameCallback(onFrame); };
  const poll = () => {
    raf = 0; if (!over || v.paused) return;
    const f = frameAt(v.currentTime);
    if (f !== shown && performance.now() - heard > QUIET_MS) {
      draw(f, true);
      if (v.requestVideoFrameCallback && !told) { told = true; try { window.top.postMessage({ catbox: 'log', level: 'warn', source: '手机预览', message: '放着时没有新帧的通知，改照播放位置画', detail: navigator.userAgent }, location.origin); } catch { /* 记不下就算了 */ } }
    }
    raf = requestAnimationFrame(poll);
  };
  const start = () => { if (!over) return; if (v.requestVideoFrameCallback) frame ||= v.requestVideoFrameCallback(onFrame); if (!v.paused) { heard = performance.now(); raf ||= requestAnimationFrame(poll); } };
  v.addEventListener('play', start);
  for (const t of ['seeked', 'pause', 'loadeddata']) v.addEventListener(t, () => { if (over) draw(frameAt(v.currentTime), false); });
  new ResizeObserver(fit).observe(v);
  addEventListener('resize', fit); document.addEventListener('fullscreenchange', () => requestAnimationFrame(fit));

  function off() { ticket++; asking = '';   // 还在路上的那次也作废
    if (frame) v.cancelVideoFrameCallback(frame); cancelAnimationFrame(raf); frame = raf = 0; over?.close(); over = null; doc = null; rev = ''; shown = -1; warming = null; mark(); images.clear(); wait = []; box.hidden = true; box.replaceChildren(); }
  return {
    chrome,
    on: () => !!over,
    waiting: () => waiting,
    off,
    // want 是这一版现画的是哪一份（stream 接口的 live）；没有就收起来。回 false 是这台手机画不了，要整条的视频流
    async sync(want, { id, variant, seconds, key: old = '' }) {
      const key = `${id}\n${variant}\n${want}\n${old}`;   // old：放的是以前出好的那一份，字和动画也要那一份的
      if (!want) { asking = ''; off(); return true; }
      if (key === rev || key === asking) return true;
      asking = key;
      const q = new URLSearchParams({ id, variant, ...(old ? { key: old } : {}) });
      const [[{ createOverlay }, { engineOk }], got] = await Promise.all([load(), fetch(`${base()}/edit/cut/live?${q}`, { headers: { 'X-Cupcat': '1' } }).then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))]).catch(e => { if (asking === key) asking = ''; throw e; });   // 没取到：下一轮再取
      if (asking !== key) return true;
      if (Object.values(got.project.media).some(m => !engineOk(m.requirements, chrome))) { asking = ''; off(); return false; }
      const next = new Map(), at = new Map(got.project.tracks.flatMap(t => t.items).map(c => [c.id, [c.start / got.project.fps, (c.start + c.duration) / got.project.fps]]));
      wait = [];
      for (const [c, n] of Object.entries(got.texts)) {
        const img = images.get(n) || next.get(n) || new Image(); next.set(n, img);
        if (!img.getAttribute('src')) wait.push({ img, src: `${base()}/edit/cut/text?${q}&name=${n}`, at: at.get(c) || [0, 0] });
      }
      images = next; fetchTexts();
      // 换了一版：旧的动画留在框里，没变的不重新载入
      who = { id, variant };
      doc = { ...got, total: Math.max(1, Math.round(seconds * got.project.fps)) };
      box.hidden = false;
      over ||= createOverlay(box, { most: 6, onReady: () => { if (over && doc) { over.place(doc.project, shown); mark(); } }, srcOf: at => `${base()}/edit/cut/graphic?${new URLSearchParams({ ...who, at })}`, text, onBad: (_, why) => { document.dispatchEvent(new CustomEvent('live-bad', { detail: why })); } });
      rev = key; asking = '';
      fit();
      draw(frameAt(v.currentTime || 0), !v.paused);
      start();
      return true;
    },
  };
})();
