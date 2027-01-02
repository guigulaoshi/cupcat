// 写批注用的两样：在冻住的画面上圈画，和跟对话页一样的输入框（打字、说话、附素材）。手机预览页（media/cut/film.js）和电脑剪辑页（cues.js）共用，挂在 window.cueKit。
// 圈画记成几笔（marks），每笔一串点 [横, 竖]，是画面宽、高的几分之几（0–1），画面放大缩小都对得上。
window.cueKit = (() => {
  const STROKES = 20, POINTS = 200;   // 跟服务端 cleanMarks 的上限一样
  // 把几笔画到 w×h 的画布上：红线、白边，深浅画面上都看得清；只点了一下的画成一个点
  function paint(g, marks, w, h) {
    const thick = Math.max(3, Math.min(w, h) * 0.011);
    g.lineCap = g.lineJoin = 'round';
    for (const [style, extra] of [['rgba(255,255,255,.92)', thick * 0.9], ['#ff3b30', 0]]) {
      g.strokeStyle = g.fillStyle = style; g.lineWidth = thick + extra;
      for (const s of marks) {
        g.beginPath();
        if (s.length === 1) { g.arc(s[0][0] * w, s[0][1] * h, thick * 1.8 + extra / 2, 0, Math.PI * 2); g.fill(); continue; }
        s.forEach(([x, y], i) => (i ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)));
        g.stroke();
      }
    }
  }
  // 盖在画面上的画布：大小位置由页面摆，on 的时候手指、鼠标在上面就是画，点一下画过的那一笔就擦掉。
  // 没画过的人写批注时，画面上演示一下能圈；画了第一笔再说一次怎么擦。会了就不再出
  function ink(canvas, changed = () => {}) {
    let marks = [], on = false, live = null, hintTimer = 0;
    const KEY = 'catbox.cueGuide', know = () => { try { return Number(localStorage.getItem(KEY)) || 0; } catch { return 9; } }, learn = n => { try { localStorage.setItem(KEY, String(n)); } catch { /* 隐私模式忽略 */ } };
    const TIMES = 3, KNOWN = 9;   // 出过三回还没画的不再出；9 是已经会了
    const hint = el('div', 'ink-hint'); hint.hidden = true; canvas.after(hint);
    function guide(text, show) {
      clearTimeout(hintTimer);
      hint.hidden = !text; if (!text) return hint.replaceChildren();
      hint.replaceChildren(el('span', '', text)); hint.classList.toggle('show', !!show);
      if (show) hint.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 120 90" aria-hidden="true"><path class="w" pathLength="100" d="M84 20C52 6 16 22 18 48s46 34 70 20 24-40-2-50"/><path pathLength="100" d="M84 20C52 6 16 22 18 48s46 34 70 20 24-40-2-50"/></svg>');
      seat();
    }
    const seat = () => { if (!hint.hidden) Object.assign(hint.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${canvas.offsetWidth}px`, height: `${canvas.offsetHeight}px` }); };
    const draw = () => {
      seat();
      const k = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(h * k); }
      const g = canvas.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
      if (marks.length) paint(g, marks, canvas.width, canvas.height);
    };
    // 离这一点够近的那一笔（最后画的先认）
    const near = ([x, y]) => {
      const w = canvas.clientWidth, h = canvas.clientHeight, reach = 18;
      return marks.findLast(s => s.some(([ax, ay], i) => {
        const [bx, by] = s[i + 1] || [ax, ay], dx = (bx - ax) * w, dy = (by - ay) * h, px = (x - ax) * w, py = (y - ay) * h, k = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(px - k * dx, py - k * dy) <= reach;
      })) || null;
    };
    const at = e => { const r = canvas.getBoundingClientRect(), n = v => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000; return [n((e.clientX - r.left) / Math.max(1, r.width)), n((e.clientY - r.top) / Math.max(1, r.height))]; };
    canvas.addEventListener('pointerdown', e => {
      if (!on || live || e.button) return;
      e.preventDefault(); canvas.setPointerCapture?.(e.pointerId); guide('');
      const p = at(e), old = near(p);
      if (marks.length >= STROKES && !old) return;
      live = { id: e.pointerId, points: [p], old }; if (marks.length < STROKES) marks.push(live.points); draw(); changed();
    });
    canvas.addEventListener('pointermove', e => {
      if (live?.id !== e.pointerId) return;
      const p = at(e), l = live.points.at(-1);
      if (Math.hypot(p[0] - l[0], p[1] - l[1]) < 0.006) return;
      live.points.push(p);
      if (live.points.length > POINTS) live.points.splice(0, live.points.length, ...live.points.filter((_, i) => i % 2 === 0));   // 画得很长的隔一个留一个
      draw();
    });
    for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, e => {
      if (live?.id !== e.pointerId) return;
      const { points, old } = live; live = null;
      // 没挪就松手、点在画过的一笔上：擦掉那一笔
      if (points.length === 1 && old) { marks = marks.filter(m => m !== points && m !== old); draw(); changed(); return; }
      if (know() < KNOWN && points.length > 1) { learn(KNOWN); guide('画错了，点一下那一笔就擦掉'); hintTimer = setTimeout(() => guide(''), 4000); }
    });
    if ('ResizeObserver' in window) new ResizeObserver(draw).observe(canvas);
    return {
      get marks() { return marks; },
      get full() { return marks.length >= STROKES; },
      show(list, edit = false) { on = edit; live = null; marks = (list || []).map(s => s.map(p => [...p])); if (edit && !marks.length && know() < TIMES) { learn(know() + 1); guide('在画面上圈出要改的地方', true); } else guide(''); draw(); },
    };
  }
  // 画面加圈画压成一张 JPEG（data 地址）给 Agent 看；layers 从下到上叠。取不到画面的回 ''，只留圈的位置
  function shot(layers, width, height, marks) {
    try {
      const k = Math.min(1, 1280 / Math.max(width, height)), c = document.createElement('canvas');
      c.width = Math.round(width * k); c.height = Math.round(height * k);
      const g = c.getContext('2d');
      for (const l of layers) g.drawImage(l, 0, 0, c.width, c.height);
      paint(g, marks, c.width, c.height);
      const url = c.toDataURL('image/jpeg', 0.85);
      return url.startsWith('data:image/jpeg') ? url : '';
    } catch { return ''; }
  }
  // App 里被拒：问系统到底给没给权限（没给会当场弹授权窗口），给了再开一次。关掉回声消除，不然安卓会切进通话模式
  async function openMic() {
    const audio = { echoCancellation: false }, ask = () => (window.catboxListen ? window.catboxListen(audio) : navigator.mediaDevices.getUserMedia({ audio }));   // 手机上优先蓝牙耳机（headset.js）
    try { return await ask(); } catch (e) {
      let given = null;
      if (e?.name === 'NotAllowedError') try { given = await window.parent.catboxMic?.() ?? null; } catch { /* 单独打开的 */ }
      if (given) return ask();
      throw e;
    }
  }
  const el = (tag, cls = '', text = null, attrs = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const button = (cls, text, onClick, attrs = {}) => { const b = el('button', cls, text, { type: 'button', ...attrs }); b.onclick = onClick; return b; };
  const spoken = t => t.replace(/[\s\p{P}]/gu, '');

  // 说话，跟对话页一样：边说边出字，停顿处切段，录完定稿；没转成的留着能重试。ui 是输入框上的那几件，url 收录音、回 { text } 或 { error, need }
  function voice({ field, ui, url, headers, toast, changed }) {
    let stream = null, rec = null, live = null, turn = 0, opening = false, failed = false, ours = false, pumping = null, stop = null, peekAt = 0, peeking = false, peekOn = true, timers = [], raf = 0, audio = null, an = null, need = [], keep = true;
    let head = '', tail = '', segs = [];   // 框里的字 = head + 各段 + tail；用户动了字就从光标处重新断开
    let floor = 0, loud = 0, quietAt = 0;
    const buf = new Float32Array(1024), waiting = () => segs.some(s => s.blob || (s.open && s !== live));   // open：停了，最后那点还没交出来
    const busy = () => !!rec || waiting();
    function draw() {
      let out = head;
      for (const s of segs) if (s.shown) out += (/[\x21-\x7e]$/.test(out) && /^[\x21-\x7e]/.test(s.shown) ? ' ' : '') + s.shown;
      const at = out.length;
      ours = true;
      field.value = (out + tail).slice(0, field.maxLength > 0 ? field.maxLength : undefined);
      field.setSelectionRange(Math.min(at, field.value.length), Math.min(at, field.value.length));
      field.dispatchEvent(new Event('input')); ours = false;
      field.scrollTop = field.scrollHeight;
    }
    const cutAt = () => { const p = field.selectionEnd ?? field.value.length; head = field.value.slice(0, p); tail = field.value.slice(p); };
    field.addEventListener('input', () => {
      if (ours) return;
      if (!segs.length) return;
      cutAt();
      segs = segs.filter(s => !s.done);
      for (const s of segs) { s.skip = (s.skip || 0) + spoken(s.shown).length; s.shown = ''; }   // 写出来的那截归用户，后面只补没出来的
    });
    function write(seg, said) {
      let n = seg.skip || 0, k = 0;
      while (k < said.length && n > 0) { if (spoken(said[k])) n--; k++; }
      if (k) said = said.slice(k).replace(/^[\s\p{P}]+/u, '');
      if (said || seg.done) { if (said) seg.shown = said; draw(); }
    }
    function look() {
      const on = !!rec, wait = !on && waiting();
      if (on) ui.mic.dataset.rec = '1'; else delete ui.mic.dataset.rec;
      if (wait) ui.mic.dataset.wait = '1'; else delete ui.mic.dataset.wait;
      ui.time.hidden = !on; ui.wave.hidden = !on;
      ui.busy.hidden = !wait; ui.busy.toggleAttribute('data-failed', failed); ui.retry.hidden = !failed;
      ui.say.textContent = !failed ? '识别中' : need.length ? '电脑没装语音识别' : '没转成'; ui.retry.textContent = need.length ? '安装' : '重试';
      changed();
    }
    const post = (blob, extra, signal) => fetch(url(), { method: 'POST', headers: { ...headers, ...extra, 'Content-Type': blob.type || 'audio/webm' }, body: blob, signal }).then(async r => ({ ok: r.ok, j: await r.json().catch(() => ({})) }));
    const install = () => { if (window.parent !== window) window.parent.postMessage({ catbox: 'popup', title: '语音输入', url: `/raw/catbox/tabs/need/index.html?${new URLSearchParams({ tools: need.join(','), lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}` }, '*'); };
    // 录完的一段段按先后定稿；哪段没成就停在哪段，等点重试
    function pump() {
      failed = false; look();
      return pumping ||= (async () => {
        const mine = turn;
        try {
          for (let s; !failed && (s = segs.find(x => x.blob));) {
            const ctrl = stop = new AbortController(), t = setTimeout(() => ctrl.abort(), 100e3);
            const r = await post(s.blob, {}, ctrl.signal).catch(() => null);
            clearTimeout(t);
            if (mine !== turn) return;
            if (r?.ok && typeof r.j.text === 'string') { s.blob = null; s.done = true; need = []; write(s, r.j.text.trim()); }
            else { failed = true; need = Array.isArray(r?.j?.need) ? r.j.need : []; toast(r?.j?.error || '语音识别没连上，再试一次'); if (need.length) install(); }
          }
        } finally { pumping = null; look(); }
      })();
    }
    // 正在说的那段隔一会儿先认一遍，字先出来
    async function peek(seg) {
      peeking = true; seg.sent = seg.parts.length;
      try {
        const r = await post(new Blob(seg.parts, { type: seg.type }), { 'X-Voice-Partial': '1' });
        if (r.j.skip === 'none' || !r.ok) peekOn = false;
        const said = String(r.j.text || '').trim().replace(/[。.]$/, '');
        if (said && !seg.done && segs.includes(seg)) write(seg, said);
      } catch { /* 等定稿 */ } finally { peeking = false; peekAt = Date.now(); }
    }
    function begin() {
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
      const me = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 16000 }), seg = { parts: [], type: me.mimeType || type || 'audio/webm', t0: Date.now(), shown: '', open: true }, mine = turn;
      me.ondataavailable = e => { if (e.data?.size) seg.parts.push(e.data); };
      me.onstop = () => {
        seg.open = false;
        if (mine !== turn) return;
        if (rec === me) release();   // 不是我们停的（麦克风被占了、拔了）也收干净
        const blob = new Blob(seg.parts, { type: seg.type });
        if (blob.size < 200) { segs = segs.filter(s => s !== seg); return look(); }
        seg.blob = blob; void pump();
      };
      me.start(500); rec = me; live = seg; segs.push(seg); quietAt = 0;
    }
    // 说了一阵停下来就切一段，一直不停的到 28 秒硬切：新的先录上，旧的再停，中间不漏字
    function hear() {
      const seg = live, now = Date.now(), age = now - (seg?.t0 || now);
      if (!seg || rec?.state !== 'recording') return;
      if (an && audio?.state === 'running') {
        an.getFloatTimeDomainData(buf);
        let peak = 0; for (const x of buf) peak = Math.max(peak, Math.abs(x));
        floor = floor ? Math.min(peak || floor, floor * 1.004) : peak; loud = Math.max(peak, loud * 0.9995);
        if (peak > Math.min(loud * 0.25, Math.max(loud * 0.06, floor * 2.5))) { quietAt = 0; seg.heard = true; } else quietAt ||= now;
      } else { quietAt = 0; seg.heard = true; }
      const quiet = quietAt ? now - quietAt : 0;
      if (age >= 28000 || (seg.heard && ((age >= 4000 && quiet >= 600) || (age >= 18000 && quiet >= 250)))) { const old = rec; try { begin(); } catch { return; } old.stop(); return; }
      if (peekOn && !peeking && !waiting() && seg.heard && seg.parts.length > (seg.sent || 0) && age >= 800 && now - peekAt >= 700) void peek(seg);
    }
    function wave() {
      try {
        audio = new (window.AudioContext || window.webkitAudioContext)();
        an = audio.createAnalyser(); an.fftSize = 1024; audio.createMediaStreamSource(stream).connect(an);
        const bytes = new Uint8Array(an.fftSize), g = ui.wave.getContext('2d'), hist = [], color = getComputedStyle(ui.wave).getPropertyValue('--honey').trim() || '#f5b92e', STEP = 60;
        let acc = 0, last = performance.now();
        const step = () => {
          an.getByteTimeDomainData(bytes);
          for (const x of bytes) acc = Math.max(acc, Math.abs(x - 128));
          const now = performance.now();
          if (now - last >= STEP) { hist.push(Math.min(1, acc / 64)); acc = 0; last = now - ((now - last) % STEP); }
          const k = devicePixelRatio || 1, w = ui.wave.clientWidth, h = ui.wave.clientHeight;
          if (ui.wave.width !== w * k) { ui.wave.width = w * k; ui.wave.height = h * k; }
          while (hist.length > Math.floor(w / 4)) hist.shift();
          g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h); g.fillStyle = color;
          hist.forEach((v, i) => { const bh = Math.max(2, v * h); g.fillRect(w - (hist.length - i) * 4, (h - bh) / 2, 2, bh); });
          raf = requestAnimationFrame(step);
        };
        step();
      } catch { an = null; }
    }
    function release() {
      for (const t of timers) clearInterval(t); timers = [];
      cancelAnimationFrame(raf); an = null; if (audio) void audio.close().catch(() => {}); audio = null;
      for (const t of stream?.getTracks?.() || []) t.stop();
      stream = null; rec = null; live = null;
    }
    const halt = () => { const me = rec; if (me?.state === 'recording') { release(); me.stop(); look(); } };
    async function start() {
      keep = true;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast('当前环境不支持语音输入'); return; }
      const mine = turn; let got;
      opening = true; ui.mic.dataset.open = '1';   // 连蓝牙耳机要一两秒
      try { got = await openMic(); } catch (e) { if (mine === turn) toast(e?.name === 'NotAllowedError' ? '没有麦克风权限，到手机或浏览器的设置里允许' : e?.name === 'NotFoundError' ? '没找到可用的麦克风设备' : '麦克风打不开，可能正被别的应用占着，过会儿再试'); return; } finally { opening = false; delete ui.mic.dataset.open; }
      if (mine !== turn || !keep) { for (const t of got.getTracks()) t.stop(); return; }   // 麦克风还没开好就松手、关掉了
      stream = got; peekOn = true; floor = loud = 0;
      if (!waiting()) { segs = []; cutAt(); }   // 字接在光标处；上一次没转成的还在，接着它后面
      begin(); wave(); look();
      const t0 = Date.now(), tell = () => { const n = Math.floor((Date.now() - t0) / 1000); ui.time.textContent = `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
      tell(); timers = [setInterval(tell, 500), setInterval(hear, 60)];
      if (failed) void pump();
    }
    const cancel = () => { turn++; stop?.abort(); release(); segs = []; failed = false; need = []; opening = false; look(); };
    ui.mic.onclick = () => { if (rec) halt(); else if (!opening) void start(); };   // 上一段还在识别也能接着录，排在它后面
    ui.retry.onclick = () => { if (need.length) install(); void pump(); };
    ui.stop.onclick = cancel;   // 已经出来的字留着
    document.addEventListener('visibilitychange', () => { if (document.hidden) halt(); });
    window.addEventListener('pagehide', halt);
    // 按住说话：talk 开始听，hush 松手停下（麦克风还没开好的就不开了）
    return { busy, get failed() { return failed; }, talk: () => { if (!rec && !opening) void start(); }, hush: () => { keep = false; halt(); }, halt, cancel, async settle() { halt(); while (pumping || (!failed && waiting())) await (pumping || new Promise(r => setTimeout(r, 30))); return !failed && !waiting(); } };
  }

  // 批注的输入框：就是对话页那一个（同样的结构，样式是从 chat.css 抄来的 say.css）——上面一排附件，中间写字，底下 + 和麦克风、发送。
  // 最上面一行写在哪一秒、当时说的话，右边「删除」「取消」。+ 里能选已有素材，也能添加新素材（传进这条视频的素材库）。
  // opts：hint 框里的提示、phone、id()、variant()、base、tag、toast、changed、onSend、onClose、onDelete、addAsset(文件名)（默认直接加进素材表）；queue：发送时不等转字、传素材，onSend 里自己接 finish()
  const EXTRA = `.cue-wait{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--mute,var(--dim));white-space:nowrap}.cue-again{border:0;background:none;padding:6px 0;color:var(--rec,#d9534f);font:inherit;white-space:nowrap;cursor:pointer}.ink-hint{position:absolute;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:10px;padding-bottom:16px;box-sizing:border-box;pointer-events:none;text-align:center}.ink-hint[hidden]{display:none}.ink-hint.show{justify-content:center;padding:0}.ink-hint span{max-width:calc(100% - 32px);padding:8px 16px;border-radius:99px;background:rgb(0 0 0/.72);color:#fff;font-size:15px;font-weight:600;line-height:1.35}.ink-hint svg{width:min(46%,190px);fill:none;stroke-linecap:round}.ink-hint path{stroke:#ff3b30;stroke-width:4;stroke-dasharray:100;animation:ink-hint 2.4s ease-in-out infinite}.ink-hint path.w{stroke:rgb(255 255 255/.92);stroke-width:7.5}@keyframes ink-hint{0%{stroke-dashoffset:100}55%,88%{stroke-dashoffset:0;opacity:1}100%{stroke-dashoffset:0;opacity:0}}@media (prefers-reduced-motion:reduce){.ink-hint path{animation:none;stroke-dashoffset:0}}.say .runbar.cue-when{cursor:default;padding:0 2px 0 10px}.say .runbar.cue-when button{flex:none;padding:6px 8px;border:0;background:none;color:var(--ink);font:inherit;white-space:nowrap;cursor:pointer}.say .runbar.cue-when button[hidden]{display:none}.say .runbar.cue-when button:disabled{opacity:.5;cursor:default}.say .sendbtn:disabled{opacity:.35;cursor:default}.say.cue .toolsbar .tleft{display:flex!important;flex:0 0 auto}.say.cue .toolsbar .tright{flex:1;justify-content:flex-end}.menu.pick{container-type:inline-size;max-width:none;width:min(460px,calc(100vw - 16px));display:flex;flex-direction:column;overflow:hidden}.menu.pick[hidden]{display:none}:root[data-phone] .menu.pick{width:auto;height:84dvh;max-height:84dvh!important;padding-left:0;padding-right:0}.pk-top{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:2px 6px 4px;color:var(--mute);font-size:13px;font-weight:600;white-space:nowrap}:root[data-phone] .pk-top{padding:0 16px 4px}.pk-new{padding:6px 0;border:0;background:none;color:var(--ink);font:inherit;white-space:nowrap;cursor:pointer}.pk-new:active{opacity:.6}.menu.pick .menu-grip{flex:none}.pk-box{flex:1;min-height:0;overflow-y:auto}.pk-head{display:flex;gap:6px;margin:0;padding:10px 6px 6px;color:var(--ink);font-size:13px;font-weight:600;white-space:nowrap}.pk-head b{color:var(--mute);font-weight:400}:root[data-phone] .pk-head{padding-left:16px}.pk-grid{display:grid;grid-template-columns:repeat(4,1fr);grid-auto-rows:calc((100cqw - 9px)/4);gap:3px;align-content:start}:root[data-phone] .pk-grid{grid-template-columns:repeat(3,1fr);grid-auto-rows:calc((100cqw - 6px)/3)}.pk{position:relative;display:block;min-width:0;padding:0;border:0;background:var(--wash);color:var(--mute);font:inherit;overflow:hidden;cursor:pointer}.pk img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.pk-kind{position:absolute;inset:0;display:grid;place-items:center;font-style:normal;font-size:14px}.pk-name{position:absolute;left:0;right:0;bottom:0;padding:14px 6px 4px;background:linear-gradient(transparent,rgb(0 0 0/.6));color:#fff;font-size:11px;text-align:left;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere;line-height:1.3}.pk-long{position:absolute;left:6px;top:5px;color:#fff;font-size:12px;font-weight:600;text-shadow:0 0 3px #000,0 1px 2px #000}.pk-see{position:absolute;inset:0;width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer}.pk-see:active{background:rgb(0 0 0/.25)}.pk-tick{position:absolute;right:0;top:0;z-index:2;width:44px;height:44px;padding:0;border:0;background:none;cursor:pointer}.pk-tick::after{content:"";position:absolute;right:6px;top:6px;width:22px;height:22px;border:2px solid #fff;border-radius:50%;box-shadow:0 0 3px rgb(0 0 0/.5)}.pk.on .pk-tick::after{border-color:var(--honey);background:var(--honey) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%232b1f00' stroke-width='3.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 12.5l4 4 8-9'/%3E%3C/svg%3E") center/16px no-repeat}.pk.on img{opacity:.75}.pk.on::before{content:"";position:absolute;inset:0;z-index:1;border:3px solid var(--honey);pointer-events:none}.pk-top[hidden],.pk-box[hidden]{display:none}.pk-view{flex:1;min-height:0;display:flex;flex-direction:column}:root:not([data-phone]) .pk-view{flex:none;height:min(440px,56vh)}.pk-vtop,.pk-vnav{flex:none;display:flex;align-items:center;gap:8px;padding:2px 6px}:root[data-phone] .pk-vtop,:root[data-phone] .pk-vnav{padding:0 12px}.pk-vtop button,.pk-vnav button{flex:none;min-width:44px;height:44px;padding:0 10px;border:0;background:none;color:var(--ink);font:inherit;font-size:14px;font-weight:600;white-space:nowrap;cursor:pointer}.pk-vtop button:active,.pk-vnav button:active{opacity:.5}.pk-vnav button:disabled{opacity:.25;cursor:default}.pk-vtop span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute);font-size:13px}.pk-vtop b{flex:none;color:var(--mute);font-size:13px;font-weight:400}.pk-stage{position:relative;flex:1;min-height:0;display:grid;place-items:center;background:#000;color:#fff;overflow:hidden;touch-action:pan-y}.pk-stage video,.pk-stage img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}.pk-stage audio{width:calc(100% - 32px)}.pk-stage p{margin:0;padding:16px;font-size:14px;text-align:center}.pk-vnav{justify-content:space-between;margin-top:8px}.pk-vnav button:not(.pk-vpick){font-size:28px;line-height:1}.pk-vnav .pk-vpick{flex:1;border-radius:99px;box-shadow:inset 0 0 0 1.5px var(--honey)}.pk-vnav .pk-vpick[aria-pressed=true]{background:var(--wash)}.pk-done{flex:none;height:42px;margin:10px 14px 0;border:0;border-radius:99px;background:var(--honey);color:#2b1f00;font:inherit;font-size:14px;font-weight:700;white-space:nowrap;cursor:pointer}.menu .none{margin:0;padding:10px;color:var(--mute);font-size:13.5px}`;
  const KIND = { video: '视频', audio: '音频', image: '图片', other: '文件' };
  const kindOf = f => (/^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|heic|bmp)$/i.test(f.name) ? 'image' : /^audio\//.test(f.type) || /\.(mp3|m4a|wav|aac|ogg|opus|flac)$/i.test(f.name) ? 'audio' : 'video');
  function say(opts) {
    const { phone = false, id, variant = () => '', base = '', toast, changed = () => {}, onSend, onClose, onDelete } = opts, H = { 'X-Cupcat': '1' };
    if (!document.getElementById('cue-kit-css')) document.head.append(el('style', '', EXTRA, { id: 'cue-kit-css' }));
    const root = el('form', 'say cue'), when = el('div', 'runbar cue-when'), mark = el('span', 'barlabel'), said = el('span', 'barwhat'), box = el('div', 'box'), pics = el('div', 'pics'), field = el('textarea', '', null, { rows: '1', maxlength: '2000', autocomplete: 'off', 'aria-label': '这里要怎么改', placeholder: opts.hint || '这里要怎么改？也可以在画面上直接圈' });
    const del = button('', '删除', () => onDelete()), shut = button('', '取消', () => onClose());
    const bar = el('div', 'toolsbar'), left = el('div', 'tleft'), right = el('div', 'tright'), add = button('tbtn add', null, () => menu(), { 'aria-label': '添加素材', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }), pick = el('input', '', null, { type: 'file', multiple: '', accept: 'image/*,video/*' });
    const ui = { wave: el('canvas', 'recwave', null, { id: 'recwave', 'aria-hidden': 'true' }), busy: el('span', 'recbusy', null, { id: 'recbusy', role: 'status' }), say: el('span', '', '识别中', { id: 'recsay' }), retry: button('', '重试', null), stop: button('', '取消', null), time: el('span', 'rectime', '0:00', { id: 'rectime' }), mic: button('tbtn mic', null, null, { 'aria-label': '语音输入' }) };
    const go = el('button', 'sendbtn', null, { type: 'submit', 'aria-label': '发送' });
    pick.hidden = pics.hidden = ui.wave.hidden = ui.busy.hidden = ui.time.hidden = true;
    ui.busy.append(el('i', 'cb-loading inline'), ui.say, ui.retry, ui.stop);
    when.append(mark, said, del, shut); left.append(add, pick); right.append(ui.wave, ui.busy, ui.time, ui.mic, go); bar.append(left, right); box.append(pics, field, bar); root.append(...(opts.bare ? [] : [when]), box);   // bare：不要上面写着时间的那一行
    const pop = el('div', 'menu pick', null, { role: 'dialog', 'data-overlay': '' }), back = el('div', 'popback'); pop.hidden = back.hidden = true; document.body.append(back, pop);
    let files = [], lock = false, sending = false, session = 0;   // files：附着的素材 { name, kind, url } 或正在传的 { src, up, bad, job }
    const uploading = () => files.some(f => f.src && !f.bad), bad = () => files.some(f => f.bad);
    const mic = voice({ field, ui, url: () => `${base}/edit/cut/voice`, headers: H, toast, changed: () => sync() });
    const ready = () => !!field.value.trim() || files.some(f => !f.bad) || mic.busy();
    function sync() {
      go.disabled = lock || sending || !ready(); go.classList.toggle('pending', lock || sending); del.disabled = lock;
      changed();
    }
    const grow = () => { field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight, 200)}px`; };
    const thumb = m => (!m?.url || !['image', 'video'].includes(m.kind) ? '' : `${base}${m.kind === 'video' ? `${m.url}${m.url.includes('?') ? '&' : '?'}thumb=1` : m.url}`);
    function draw() {
      pics.replaceChildren(...files.map(f => {
        const src = f.local || thumb(f), p = el('div', src ? 'pic' : 'pic doc', null, { title: nameOf(f) });
        const badge = () => [el('span', 'badge', KIND[f.kind] || '文件'), el('span', 'fname', nameOf(f), { translate: 'no' })];
        p.setAttribute('translate', 'no');
        if (f.src && !f.bad) { p.dataset.wait = '1'; f.tell = el('span', 'up', f.up ? `${f.up}%` : ''); if (!f.up) f.tell.append(el('i', 'cb-loading inline')); p.append(f.tell); }
        if (f.bad) { p.dataset.bad = p.dataset.retry = '1'; p.onclick = e => { if (!e.target.closest('button')) void send(f); }; }
        if (src) { const img = el('img', '', null, { alt: '' }); img.onerror = () => { p.className = 'pic doc'; img.replaceWith(...badge()); }; img.src = src; p.append(img); } else p.append(...badge());
        p.append(button('x', null, () => { f.job?.cancel(); files = files.filter(x => x !== f); if (f.local) URL.revokeObjectURL(f.local); draw(); }, { 'aria-label': '不用这个素材' }));
        return p;
      }));
      pics.hidden = !files.length; sync();
    }
    // 新素材：传进这条视频的 sources/，再加进素材表（跟「素材」页导入同一条路），加好了就是一个已有素材
    async function send(f) {
      f.bad = false; f.up = 0; draw();
      f.job = window.sendFile({ id: id(), file: f.src, name: f.name, base, tag: opts.tag, onProgress: p => { f.up = Math.round(p * 100); if (f.tell) f.tell.textContent = `${f.up}%`; } });
      const got = await f.job.done;
      if (!files.includes(f)) return;
      if (!got.ok) { f.bad = true; toast(got.error || '素材没传上，点它重试'); return draw(); }
      const ok = got.at || await (opts.addAsset || (n => fetch(`${base}/edit/cut/assets`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id(), names: [n] }) }).then(r => r.ok || r.status === 404, () => false)))(got.name);
      if (!files.includes(f)) return;
      if (!ok) { f.bad = true; toast('传好了，没加进素材'); return draw(); }
      Object.assign(f, { src: null, job: null, name: got.name, url: `/edit/cut/file/${encodeURIComponent(id())}/${(got.at || `sources/${got.name}`).split('/').map(encodeURIComponent).join('/')}` });
      draw();
    }
    async function attach(list) {
      const fresh = [...list].map(src => ({ src, name: window.sendFile.niceName(src), kind: kindOf(src), local: /^image\/(png|jpeg|gif|webp)$/.test(src.type) ? URL.createObjectURL(src) : '' }));
      files.push(...fresh); draw();
      for (const f of fresh) if (files.includes(f)) await send(f);
    }
    pick.onchange = () => { const list = [...pick.files]; pick.value = ''; if (list.length) void attach(list); };
    // + 点开直接是已有素材的网格（手机上从底下升起来，电脑上贴着 +），右上角能添加新的
    let shutView = null;   // 正在看的那条：收起来、停掉
    const closeMenu = () => { shutView?.(); pop.hidden = back.hidden = true; add.setAttribute('aria-expanded', 'false'); };
    function show(title, items) {
      const top = el('div', 'pk-top');
      top.append(el('span', '', title), button('pk-new', '添加新素材', () => { closeMenu(); pick.click(); }));
      pop.setAttribute('aria-label', title);
      pop.replaceChildren(...(phone ? [el('div', 'menu-grip')] : []), top, ...items);
      if (phone) back.hidden = false;
      else { const r = add.getBoundingClientRect(); Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 480))}px`, bottom: `${innerHeight - r.top + 6}px`, maxHeight: `${Math.max(120, r.top - 14)}px`, minWidth: 'min(460px, calc(100vw - 16px))' }); }
      pop.hidden = false; add.setAttribute('aria-expanded', 'true');
    }
    const item = (text, onClick) => { const b = button('item', null, onClick); b.append(el('span', 'iname', text)); return b; };
    function menu() { if (!pop.hidden) closeMenu(); else void choose(); }
    // 选已有素材：像相册那样一格一格的大图，视频标着多长，能一次选几个。点画面在原地看（左右划换一条，当场能选），点角上的圈直接选
    let asked = 0;   // 只认最后一次打开的：收起又马上打开，前一次的清单晚到了不能重画，把刚选的冲掉
    async function choose() {
      const mine = ++asked;
      const plain = u => String(u || '').split('?')[0], title = '选已有素材';
      const grid = list => {
        // 刚传的那个用文件名、素材表里的名字可能不带后缀：有地址的按地址认
        const same = (f, m) => !f.src && (f.url && m.url ? plain(f.url) === plain(m.url) : f.name === m.name), on = new Set(list.filter(m => files.some(f => same(f, m))));
        const box = el('div', 'pk-box'), done = button('pk-done', '', () => {
          files = files.filter(f => f.src || !list.some(m => same(f, m)) || [...on].some(m => same(f, m)));
          for (const m of on) if (!files.some(f => same(f, m))) files.push({ name: m.name, ...(m.title ? { title: nameOf(m) } : {}), kind: m.kind, ...(m.url ? { url: m.url } : {}) });
          closeMenu(); draw();
        });
        const count = () => { done.textContent = on.size ? `用这 ${on.size} 个` : '完成'; };
        const cells = new Map(), order = [];   // order：格子的先后，看的时候照这个换上一条、下一条
        const choose1 = m => { if (on.has(m)) on.delete(m); else on.add(m); mark(m); };
        const mark = m => { const { b, tick } = cells.get(m); b.classList.toggle('on', on.has(m)); tick.setAttribute('aria-pressed', String(on.has(m))); count(); };
        const canSee = m => !!m.url && ['image', 'video', 'audio'].includes(m.kind), whole = m => `${base}${m.url}`;
        const cell = m => {
          const b = el('div', 'pk', null, { title: nameOf(m) }), see = button('pk-see', null, () => (canSee(m) ? look(m) : choose1(m)), { 'aria-label': canSee(m) ? '先看看' : '选这个' }), tick = button('pk-tick', null, () => choose1(m), { 'aria-label': '选这个' });
          const word = () => el('i', 'pk-kind', KIND[m.kind] || '文件');
          if (thumb(m)) { const img = el('img', '', null, { alt: '', loading: 'lazy', decoding: 'async' }); img.onerror = () => img.replaceWith(word()); img.src = `${base}${m.url}${m.url.includes('?') ? '&' : '?'}thumb=1`; b.append(img); } else b.append(word());
          b.append(el('span', 'pk-name', nameOf(m), { translate: 'no' }));
          if (m.duration > 0) b.append(el('span', 'pk-long', `${Math.floor(m.duration / 60)}:${String(Math.floor(m.duration % 60)).padStart(2, '0')}`));
          b.append(see, tick); cells.set(m, { b, tick }); if (canSee(m)) order.push(m); mark(m);
          return b;
        };
        // 原地看一条：格子先收着（回去还在原来的地方），「用这几个」一直在底下
        function look(first) {
          const top = pop.querySelector('.pk-top'), at = box.scrollTop, view = el('div', 'pk-view'), head = el('div', 'pk-vtop'), name = el('span', '', '', { translate: 'no' }), nth = el('b'), stage = el('div', 'pk-stage'), nav = el('div', 'pk-vnav');
          let now = null, film = null;
          const go = by => { const next = order[order.indexOf(now) + by]; if (next) put(next); };
          const prev = button('', '‹', () => go(-1), { 'aria-label': '上一条' }), next = button('', '›', () => go(1), { 'aria-label': '下一条' }), take = button('pk-vpick', '', () => { choose1(now); paint(); });
          const paint = () => { take.textContent = on.has(now) ? '已选上' : '选这个'; take.setAttribute('aria-pressed', String(on.has(now))); };
          const stop = () => { if (film) { film.onerror = null; film.pause(); film.removeAttribute('src'); film.load(); film = null; } };
          function put(m) {
            stop(); now = m; name.textContent = nameOf(m); nth.textContent = `${order.indexOf(m) + 1} / ${order.length}`; prev.disabled = m === order[0]; next.disabled = m === order.at(-1); paint();
            const wait = el('div', 'cb-loading cb-cover'), bad = () => { if (now === m) stage.replaceChildren(el('p', '', { video: '这个视频放不了', audio: '这段声音放不了' }[m.kind] || '这张图打不开')); };
            if (m.kind === 'image') { const img = el('img', '', null, { alt: '' }); img.onload = () => wait.remove(); img.onerror = bad; img.src = whole(m); stage.replaceChildren(img, wait); return; }
            film = el(m.kind, '', null, { controls: '', playsinline: '', preload: 'auto' });
            if (m.kind === 'video') film.poster = thumb(m);
            film.onplaying = film.oncanplay = film.onseeked = () => { wait.hidden = true; }; film.onwaiting = film.onseeking = () => { wait.hidden = false; }; film.onerror = bad;
            film.src = whole(m); stage.replaceChildren(film, wait); film.play().catch(() => {});
          }
          shutView = () => { shutView = null; stop(); view.remove(); top.hidden = box.hidden = false; box.scrollTop = at; cells.get(now).b.scrollIntoView({ block: 'nearest' }); };
          // 左右划换一条；底下播放条那一截留给拖进度
          let from = null;
          stage.addEventListener('touchstart', e => { const t = e.touches[0]; from = e.touches.length === 1 && t.clientY < stage.getBoundingClientRect().bottom - 70 ? [t.clientX, t.clientY] : null; }, { passive: true });
          stage.addEventListener('touchend', e => { if (!from) return; const t = e.changedTouches[0], x = t.clientX - from[0], y = t.clientY - from[1]; from = null; if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 1.5) { e.preventDefault(); go(x < 0 ? 1 : -1); } });
          head.append(button('pk-vback', '返回', () => shutView()), name, nth); nav.append(prev, take, next); view.append(head, stage, nav);
          top.hidden = box.hidden = true; done.before(view); put(first);
        }
        // 片子里没用上的排前面，用上的在后面：各一组，写着几个
        for (const [name, some] of [['没用上', list.filter(m => !m.used)], ['已用上', list.filter(m => m.used)]]) {
          if (!some.length) continue;
          const head = el('p', 'pk-head'), part = el('div', 'pk-grid');
          head.append(el('span', '', name), el('b', '', String(some.length))); part.append(...some.map(cell)); box.append(head, part);
        }
        count();
        return [box, done];
      };
      show(title, [el('div', 'cb-loading')]);
      const r = await fetch(`${base}/edit/cut/assets?${new URLSearchParams({ id: id(), variant: variant() })}`).then(async x => ({ status: x.status, j: await x.json().catch(() => ({})) }), () => null);
      if (mine !== asked || pop.hidden || pop.getAttribute('aria-label') !== title) return;
      const list = r?.status === 200 ? (r.j.media || []).filter(m => !m.missing) : r?.status === 404 ? [] : null, seen = m => (['image', 'video'].includes(m.kind) ? 0 : 1);
      if (!list) return show(title, [el('p', 'none', '素材列表没读出来'), item('重试', () => void choose())]);
      if (!list.length) return show(title, [el('p', 'none', '还没有素材，点「添加新素材」加进来')]);
      show(title, grid(list.sort((a, b) => seen(a) - seen(b))));
    }
    back.onclick = closeMenu;
    document.addEventListener('pointerdown', e => { if (!pop.hidden && !pop.contains(e.target) && !add.contains(e.target)) closeMenu(); });
    pop.addEventListener('catboxback', () => (shutView ? shutView() : closeMenu()));
    pop.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); if (shutView) shutView(); else { closeMenu(); add.focus(); } } });
    // 贴图、拖文件进来也行，跟对话页一样
    root.addEventListener('paste', e => { const list = [...(e.clipboardData?.files || [])]; if (list.length) { e.preventDefault(); void attach(list); } });
    root.addEventListener('dragover', e => { e.preventDefault(); root.classList.add('drop'); });
    root.addEventListener('dragleave', () => root.classList.remove('drop'));
    root.addEventListener('drop', e => { e.preventDefault(); root.classList.remove('drop'); if (e.dataTransfer?.files?.length) void attach(e.dataTransfer.files); });
    field.addEventListener('input', () => { grow(); sync(); });
    // 回车发送、⇧回车换行；手机上回车换行，跟对话页一样
    field.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && (!phone || e.metaKey || e.ctrlKey)) { e.preventDefault(); root.requestSubmit(); } });
    root.onsubmit = async e => {
      e.preventDefault();
      if (lock || sending || !ready()) return;
      // 页面收得下「还没好的」：马上交出去，话转成字、素材传完都在列表里等（finish）
      if (opts.queue) { mic.halt(); return onSend(); }
      // 话还没说完、素材还在传：等好了一起发；有一样没成就停下
      sending = true; sync();
      const mine = session, ok = await mic.settle();
      while (ok && mine === session && uploading()) await new Promise(r => setTimeout(r, 100));
      if (mine !== session) return;   // 等的时候取消了
      sending = false; sync();
      if (!ok) return;
      if (bad()) return toast('有素材没传上，点它重试或者拿掉');
      if (field.value.trim() || files.length) onSend(); else toast('没听到你说什么，再说一次或者写一句');
    };
    root.hidden = true;
    return {
      el: root, field, mic,
      get text() { return field.value.trim(); },
      get media() { return files.filter(f => !f.src).map(({ name, title, kind, url }) => ({ name, ...(title ? { title } : {}), kind, ...(url ? { url } : {}) })); },
      get empty() { return !field.value.trim() && !files.length && !mic.busy(); },
      get ready() { return ready(); },
      set lock(on) { lock = on; sync(); },
      open({ time, spoken: words = '', text = '', media = [], old = false }) {
        mark.textContent = time; said.textContent = words || '当前时间点'; if (words) said.setAttribute('translate', 'no'); else said.removeAttribute('translate');
        field.value = text; files = media.map(m => ({ ...m })); del.hidden = !old; root.hidden = false;
        draw(); grow(); if (!phone && !opts.bare) field.focus();
      },
      close() { session++; sending = false; closeMenu(); mic.cancel(); for (const f of files) f.job?.cancel(); files = []; root.hidden = true; field.value = ''; draw(); },
      menuOpen: () => !pop.hidden, closeMenu,
      // 收起来在后台接着弄完：话转成字、素材传好。回 { ok, text, media, why }；中途又打开（reopen）回 { off: true }
      get pending() { return mic.busy() || uploading() || bad(); },
      get doing() { return mic.busy() ? '识别中' : uploading() ? '素材在传' : ''; },
      async finish() {
        const mine = ++session; closeMenu();
        const heard = await mic.settle();
        while (mine === session && uploading()) await new Promise(r => setTimeout(r, 100));
        if (mine !== session) return { off: true };
        const text = field.value.trim(), why = !heard ? '没转成字' : bad() ? '素材没传上' : !text && !files.length ? '没听到你说什么' : '';
        return why ? { ok: false, why } : { ok: true, text, media: this.media };
      },
      reopen() { session++; root.hidden = false; draw(); grow(); },
      dispose() { pop.remove(); back.remove(); root.remove(); },
    };
  }
  // 「批注」按钮：点一下 tap；按住 hold（回 false 是现在开不了），松手 up。按住以后按钮可能收起来了，松手在整页上接
  function press(b, { tap, hold, up }) {
    let timer = 0, finger = null, on = false, held = false;
    const end = e => {
      if (finger === null || (e?.pointerId !== undefined && e.pointerId !== finger)) return;
      finger = null; clearTimeout(timer);
      if (on) { on = false; up(); }
    };
    b.addEventListener('pointerdown', e => {
      if (b.disabled || e.button || finger !== null) return;
      finger = e.pointerId; held = false;
      timer = setTimeout(() => { if (finger === null || b.disabled) return; held = true; on = hold() !== false; if (on) navigator.vibrate?.(15); }, 350);
    });
    for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, end, true);
    window.addEventListener('blur', () => end());
    document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });
    b.addEventListener('contextmenu', e => e.preventDefault());
    b.onclick = e => { if (held && e.detail) { held = false; return; } held = false; tap(); };   // 按住以后松手带出来的那一下不算点
    Object.assign(b.style, { touchAction: 'none', userSelect: 'none', webkitUserSelect: 'none', webkitTouchCallout: 'none' });
  }

  // 发出去的批注先进列表，在后台一条条存到电脑：没存上的自己重试，存在这台设备上，页面关了再开接着存。
  // 每次改动有自己的编号（op：哪个页面-第几次），电脑记着收过的（cue-store.mjs）：回话断了再交一次不会做两遍，别处已经执行、删掉的也不会又冒出来。
  // 转字、传素材到一半关了页面的：写好的字、圈的地方还在，列表里写明哪样没成，点开接着写。
  // 同一条视频开着几个页面时，这台设备上只有一份备份，各页只动自己经手的那几条；从备份里认来的跟着备份变。
  // post({ ops }) 回 { ok, status, j }；changed 是列表要重画了
  const BATCH = 2 << 20, SHOT_MAX = 5 << 20;   // 一次最多交这么多字，画面太大电脑也不收
  function outbox({ post, changed }) {
    const page = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, held = new Set();   // held：这一页经手过的改动
    let key = '', base = { cues: [], rev: '' }, known = false, ops = [], busy = null, tries = 0, timer = 0, count = 0;
    const merge = list => { const out = [...base.cues]; for (const o of list) { const i = out.findIndex(c => c.id === o.id); if (!o.cue) { if (i >= 0) out.splice(i, 1); } else if (i >= 0) out[i] = o.cue; else out.push(o.cue); } return out; };
    const going = () => ops.filter(o => o.state === 'wait' || o.state === 'stuck');
    // 更新前存下的没有编号：按内容给一个，几个页面认出来的是同一个
    const opOf = e => { if (e.op) return e.op; let h = 0; for (const c of JSON.stringify([e.id, e.cue])) h = (h * 31 + c.codePointAt(0)) >>> 0; return `old.${h.toString(36)}-0`; };
    const read = () => { try { const got = JSON.parse(localStorage.getItem(key) || '[]'); return (Array.isArray(got) ? got : []).filter(e => e?.id).map(e => ({ ...e, op: opOf(e) })); } catch { return []; } };
    const unfinished = o => (o.state === 'undone' ? o.why : o.state === 'making' && o.say ? (o.say.doing === '素材在传' ? '素材没传上' : '没转成字') : '');
    const kept = o => { const why = unfinished(o); return { op: o.op, id: o.id, cue: o.cue, ...(o.shot ? { shot: o.shot } : {}), ...(why ? { why } : {}) }; };
    function keep() {
      if (!key) return;
      // 认来的照备份里现在的写（原来那一页可能刚弄完、刚删掉），不拿手上的旧样子盖回去
      const now = read(), list = [...now.filter(e => !held.has(e.op)), ...ops.map(o => (o.adopted ? now.find(e => e.op === o.op) : kept(o))).filter(Boolean)];
      for (;;) {
        try { if (list.length) localStorage.setItem(key, JSON.stringify(list)); else localStorage.removeItem(key); return; } catch {
          const big = list.findIndex(e => e.shot); if (big < 0) return;   // 放不下：先舍画面，字和圈留着；还放不下就只在这一页里
          delete list[big].shot;
        }
      }
    }
    const tell = () => { keep(); changed(); };
    const adopt = e => ({ ...e, state: e.why ? 'undone' : 'wait', adopted: true, sent: !e.why });
    // 别的页面动了那份备份：存完的、删掉的放下，弄完的换成新的
    window.addEventListener('storage', e => {
      if (!key || (e.key !== key && e.key !== null) || !ops.some(o => o.adopted)) return;
      const now = new Map(read().map(x => [x.op, x])), was = ops.length;
      let moved = false;
      ops = ops.filter(o => !o.adopted || now.has(o.op)).map(o => { const x = o.adopted && now.get(o.op); if (!x || (x.why || '') === (o.why || '')) return o; moved = true; return adopt(x); });
      if (moved || ops.length !== was) { changed(); if (moved) kick(); }
    });
    // 这一趟还没试过的里取一批：装得下的一起交，老是没成的单独交，不连累别的
    function next(tried) {
      const left = going().filter(o => !tried.has(o)).sort((a, b) => (a.fails || 0) - (b.fails || 0)), out = [];
      let size = 0;
      for (const o of left) {
        const body = { op: o.op, id: o.id, cue: o.cue, ...(o.cue && o.shot && o.shot.length <= SHOT_MAX ? { shot: o.shot } : {}) }, n = JSON.stringify(body).length;
        if (out.length && ((o.fails || 0) >= 2 || (out[0][0].fails || 0) >= 2 || size + n > BATCH)) break;
        out.push([o, body]); size += n;
      }
      return out;
    }
    async function flush() {
      const tried = new Set(); let lost = 0, moved = false;
      for (let batch; (batch = next(tried)).length;) {
        for (const [o] of batch) { tried.add(o); o.sent = true; }
        const r = await post({ ops: batch.map(([, body]) => body) }).catch(() => null);
        if (r?.ok && Array.isArray(r.j?.done)) {
          const done = new Set(r.j.done), bad = new Map((r.j.bad || []).map(b => [b.op, b.error || '']));
          if (Array.isArray(r.j.cues)) base = { cues: r.j.cues, rev: r.j.rev || '' };
          ops = ops.filter(o => !done.has(o.op));
          for (const [o] of batch) if (ops.includes(o)) { o.state = 'stuck'; o.why = ''; o.no = bad.get(o.op) || ''; o.fails = (o.fails || 0) + 1; }
          for (const o of ops) if (o.net) { o.net = false; o.fails = 0; }   // 又连上了：断网攒下的次数不算
          lost = 0; moved ||= done.size > 0; tell(); continue;
        }
        for (const [o] of batch) if (ops.includes(o)) { o.state = 'stuck'; o.no = r && r.status >= 400 && r.status < 500 ? r.j?.error || '' : ''; o.net = !r; o.fails = (o.fails || 0) + 1; }
        tell();
        if (!r && ++lost >= 2) break;   // 连着两回没人应：断着，等会儿再来
      }
      if (moved) tries = 0;
      clearTimeout(timer); if (going().length) timer = setTimeout(kick, Math.min(30000, 1000 * 2 ** ++tries));
    }
    function kick() { if (busy || !known) return; clearTimeout(timer); busy = flush().finally(() => { busy = null; if (ops.some(o => o.state === 'wait')) kick(); }); }
    const now = () => { if (!document.hidden) kick(); };
    window.addEventListener('online', now); document.addEventListener('visibilitychange', now);
    const put = op => { op.op = `${page}-${++count}`; held.add(op.op); ops = [...ops.filter(o => o.id !== op.id), op]; tell(); kick(); return op; };
    return {
      // 换一条视频：把那条没存完的、没弄完的认回来
      open(k) { if (k === key) return; key = k; known = false; clearTimeout(timer); ops = read().map(adopt); for (const o of ops) held.add(o.op); },
      take(cues, rev) { base = { cues, rev: rev || '' }; known = true; kick(); },
      get list() { return merge(ops); }, get rev() { return base.rev; }, get saved() { return base.cues; },
      of: id => ops.find(o => o.id === id) || null,
      // later：还没弄完的（话在转字、素材在传、画面没到），好了回 { ok, text?, media?, shot?, why? }；say 是那个输入框，没成时点开接着弄
      put(cue, { shot = '', later = null, say = null } = {}) {
        const op = put({ id: cue.id, cue, shot, say, state: later ? 'making' : 'wait' });
        void later?.then(got => {
          if (!ops.includes(op) || got.off) return;
          if (!got.ok) { op.state = 'undone'; op.why = got.why; return tell(); }
          const { note, media, ...rest } = op.cue;
          op.cue = { ...rest, ...((got.media ?? media)?.length ? { media: got.media ?? media } : {}), ...((got.text ?? note) ? { note: got.text ?? note } : {}) };
          op.shot = got.shot ?? op.shot; op.state = 'wait'; op.say = null; tell(); kick();
        });
      },
      // 从没交过的直接放下；交过的（哪怕没等到回话，电脑上可能已经有了）要叫电脑也删
      drop(id) { if (base.cues.some(c => c.id === id) || ops.some(o => o.id === id && o.sent)) put({ id, cue: null, state: 'wait' }); else { ops = ops.filter(o => o.id !== id); tell(); } },
      // 没弄完的拿回来接着写；页面重开过的没有原来那个框，回 null，照存着的字和圈打开
      back(id) { const o = ops.find(x => x.id === id); if (!o?.say) return null; ops = ops.filter(x => x !== o); tell(); return o.say; },
      retry() { for (const o of ops) if (o.state === 'stuck') o.state = 'wait'; tries = 0; tell(); kick(); },
      // 都存好了回 true；有没存上、没弄完的回 false
      async settle() { for (;;) { if (!ops.length) return true; if (ops.some(o => o.state === 'undone')) return false; if (!busy && ops.every(o => o.state === 'stuck')) return false; await (busy || new Promise(r => setTimeout(r, 60))); } },
    };
  }
  // 列表上一条还没存好时右边写什么：转圈，或者没成的点一下
  function wait(op, { retry, open }) {
    if (!op || !op.cue) return null;
    const box = el('span', 'cue-wait');
    if (op.state === 'stuck') box.append(button('cue-again', op.no || '没存上，点这里再试', retry));
    else if (op.state === 'undone') box.append(button('cue-again', `${op.why}，点开再试`, open));
    else { box.setAttribute('role', 'status'); box.setAttribute('aria-label', '正在存到电脑'); box.append(el('i', 'cb-loading inline')); if (op.say?.doing) box.append(el('span', '', op.say.doing)); }
    return box;
  }
  // 素材叫什么：后台看过画面起的名字，照界面语言给；还没起好的先用文件名。写进批注的（只存了一句）直接用
  const nameOf = m => (typeof m?.title === 'string' ? m.title : m?.title?.[document.documentElement.lang === 'en' ? 'en' : 'zh']) || m?.name || '';
  return { ink, say, shot, paint, press, outbox, wait, nameOf };
})();
