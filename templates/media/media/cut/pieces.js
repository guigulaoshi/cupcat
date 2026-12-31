// 手机预览按小段放：电脑把每一版切成一小段一小段（内容一样文件名就一样，见 vibecut 的 tools/pieces.mjs），这里照片单取、存进手机（IndexedDB），用 MediaSource 拼着放。
// 先取现在要看的那段，再往后、往前补齐；存过的不再下，换一版只下改了的几段。补齐以后放和跳都不靠网络。
// window.cupcatPieces：ok 这台放不放得了；open(…) 开始放一版；warm(…) 把还没换上的那一版先存好。
window.cupcatPieces = (() => {
  const V = 'video/mp4; codecs="avc1.640028"', A = 'audio/mp4; codecs="mp4a.40.2"', MS = window.MediaSource;
  // 声音接缝要播放器按采样点裁：只有 Chrome 内核的裁得准，别的照旧放整条的
  const ok = /Chrom(e|ium)\//.test(navigator.userAgent) && !!MS && !!MS.isTypeSupported?.(V) && MS.isTypeSupported(A);
  // CAP：手机上一共存多少；ROOM：一次放进播放器多少（各家播放器的上限不到两百兆，自己先收着）；LINES：同时取几段
  const CAP = 250e6, ROOM = 90e6, LINES = 3, NEAR = 0.06;
  // 平台的离线页面跟这里用同一份地方，整站占到四百兆它就开始删自己的：别处占得多，这里就少存些，正在看的那版总留着
  const SITE = 380e6, LEAST = 80e6;
  const names = x => [[x.v, `${x.v}.mp4`, x.vb], [x.a, `${x.a}.m4a`, x.ab]].filter(y => y[0]).map(([, name, size]) => ({ name, size }));

  // —— 存在手机里的小段 ——
  const sizes = new Map(), used = new Map(), memory = new Map();   // memory：手机不让存时先放内存里
  const keeping = new Map();   // 谁要用哪些段：清旧的时候不动它们
  const ask = q => new Promise((done, no) => { q.onsuccess = () => done(q.result); q.onerror = () => no(q.error); });
  const opening = (async () => {
    try {
      const q = indexedDB.open('cupcat-pieces', 1);
      q.onupgradeneeded = () => { q.result.createObjectStore('data'); q.result.createObjectStore('meta'); };
      const db = await ask(q), meta = db.transaction('meta').objectStore('meta'), [keys, all] = await Promise.all([ask(meta.getAllKeys()), ask(meta.getAll())]);
      keys.forEach((k, i) => { sizes.set(k, all[i].size); used.set(k, all[i].at); });
      db.onversionchange = () => db.close();
      return db;
    } catch { return null; }
  })();
  const write = async fn => { const db = await opening; if (!db) throw new Error('存不了'); const tx = db.transaction(['data', 'meta'], 'readwrite', { durability: 'relaxed' }); fn(tx.objectStore('data'), tx.objectStore('meta')); await new Promise((done, no) => { tx.oncomplete = done; tx.onerror = tx.onabort = () => no(tx.error); }); };
  async function read(name) {
    if (memory.has(name)) return memory.get(name);
    try { const db = await opening, got = db && await ask(db.transaction('data').objectStore('data').get(name)); if (got?.byteLength === sizes.get(name)) return got; } catch { /* 当没存过 */ }
    sizes.delete(name); used.delete(name);
    return null;
  }
  async function save(name, data) {
    const at = Date.now();
    try { await write((d, m) => { d.put(data, name); m.put({ size: data.byteLength, at }, name); }); } catch { memory.set(name, data); }
    sizes.set(name, data.byteLength); used.set(name, at);
    await trim();
  }
  async function trim() {
    let sum = [...sizes.values()].reduce((a, b) => a + b, 0);
    const site = await navigator.storage?.estimate?.().catch(() => null), cap = Math.max(LEAST, Math.min(CAP, SITE - Math.max(0, (site?.usage || 0) - sum)));
    if (sum <= cap) return;
    const keep = new Set([...keeping.values()].flatMap(s => [...s])), gone = [];
    for (const [name] of [...used].sort((a, b) => a[1] - b[1])) { if (sum <= cap) break; if (keep.has(name)) continue; sum -= sizes.get(name) || 0; gone.push(name); }
    for (const name of gone) { sizes.delete(name); used.delete(name); memory.delete(name); }
    if (gone.length) await write((d, m) => { for (const name of gone) { d.delete(name); m.delete(name); } }).catch(() => {});
  }
  // 又用上了的算新的，清旧的时候排在后面
  const touch = list => { const at = Date.now(), had = list.filter(n => sizes.has(n)); for (const n of had) used.set(n, at); if (had.length) void write((_, m) => { for (const n of had) m.put({ size: sizes.get(n), at }, n); }).catch(() => {}); };

  // 取一段：长度不对的当没取到。没有这一段了（404）的抛 gone
  async function fetchPiece(base, { name, size }, signal) {
    const r = await fetch(base + name, { cache: 'no-store', signal });
    if (!r.ok) throw Object.assign(new Error(String(r.status)), { gone: r.status === 404 });
    const data = await r.arrayBuffer();
    if (data.byteLength !== size) throw new Error('没取全');
    await save(name, data);
  }
  const listOf = async (url, signal) => { const r = await fetch(url, { cache: 'no-store', signal }); if (!r.ok) throw Object.assign(new Error(String(r.status)), { gone: r.status === 404 }); return r.json(); };
  const pause = (ms, signal) => new Promise(done => { const t = setTimeout(done, ms); signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true }); });

  // —— 放一版 ——
  // at 从第几秒开始；changed() 存好了一段；broken() 这样放不了（改走整条的）
  function open({ v, url, base, at = 0, changed = () => {}, broken = () => {} }) {
    const me = {}, stop = new AbortController(), { signal } = stop, ms = new MS(), src = URL.createObjectURL(ms), flying = new Map(), seconds = x => x.to - x.from;
    let items = [], lead = 0, length = 0, room = ROOM, sb = null, bad = 0, waiting = 0, feeding = false, again = false, refused = 0, listing = null, ready = false;
    const fail = () => { if (signal.aborted) return; close(); broken(); };
    const pos = () => (v.getAttribute('src') === src && v.readyState >= 1 ? v.currentTime : at);
    const here = () => { const t = pos() + 0.001, i = items.findIndex(x => t < x.to); return i < 0 ? items.length - 1 : i; };
    const has = x => !!x.v && names(x).every(p => sizes.has(p.name));
    // 从现在这段往后，再从这段往前
    const order = () => { const i = here(); return items.length ? [...items.slice(i), ...items.slice(0, i).reverse()] : []; };
    const done = () => items.length > 0 && items.every(x => x.v);

    // 取：先要紧的。太长、存不下的只取前后一截
    function pump() {
      if (signal.aborted || waiting || !ready) return;
      const line = order(), total = items.reduce((n, x) => n + (x.vb || 0) + (x.ab || 0), 0), t = pos();
      for (const x of line) {
        if (flying.size >= LINES) return;
        if (!x.v || (total > CAP && (x.from > t + 120 || x.to < t - 30))) continue;
        for (const p of names(x)) if (!sizes.has(p.name) && !flying.has(p.name) && flying.size < LINES) void get(p);
      }
    }
    async function get(p) {
      const ctl = new AbortController();
      flying.set(p.name, ctl);
      try { await fetchPiece(base, p, AbortSignal.any([signal, ctl.signal])); bad = 0; if (!signal.aborted) { changed(); void feed(); } } catch (e) {
        if (signal.aborted) return;
        if (e.gone) return fail();
        if (!ctl.signal.aborted) { waiting = setTimeout(() => { waiting = 0; pump(); }, Math.min(5000, 500 * 2 ** bad++)); }
      } finally { flying.delete(p.name); }
      pump();
    }
    // 跳到别处：要看的那段还没有，别的先停下让路
    function jump() {
      const first = order().slice(0, 2).flatMap(names).map(p => p.name);
      if (first.some(n => !sizes.has(n))) { for (const [n, ctl] of flying) if (!first.includes(n)) ctl.abort(); if (waiting) { clearTimeout(waiting); waiting = 0; } }
      pump(); void feed();
    }

    // 放进播放器：以播放器自己说的为准（它会自己丢掉一些）
    const inside = (b, x) => { for (let i = 0; i < b.buffered.length; i++) if (b.buffered.start(i) <= x.from + NEAR && b.buffered.end(i) >= x.to - NEAR) return true; return false; };
    const settled = b => new Promise((done, no) => { const end = f => () => { b.removeEventListener('updateend', yes); b.removeEventListener('error', err); f(); }, yes = end(done), err = end(() => no(new Error('放不进去'))); b.addEventListener('updateend', yes); b.addEventListener('error', err); });
    const drop = async x => { for (const b of sb) if (b.buffered.length) { const w = settled(b); b.remove(x.from + 0.001, x.to - 0.001); await w; } };
    const weigh = () => items.filter(x => x.v && inside(sb[0], x)).reduce((n, x) => n + x.vb, 0);
    async function put(b, x, data) {
      if (b === sb[1]) { b.appendWindowStart = 0; b.appendWindowEnd = x.to; b.appendWindowStart = x.from; b.timestampOffset = x.from - lead; } else b.timestampOffset = x.from;
      const w = settled(b);
      try { b.appendBuffer(data); } catch (e) { w.catch(() => {}); throw e; }
      await w;
    }
    async function step() {
      const line = order();
      let sum = 0;
      for (const [n, x] of line.entries()) {
        if (!x.v) continue;
        sum += x.vb;
        if (sum > room && n > 1) break;
        for (const [k, p] of names(x).entries()) {
          if (!sizes.has(p.name) || inside(sb[k], x)) continue;
          const data = await read(p.name);
          if (signal.aborted) return false;
          if (!data) { pump(); return true; }
          // 放不下了：先拿走最远的
          const over = () => weigh() + x.vb > room && line.slice(n + 1).reverse().find(y => y.v && inside(sb[0], y));
          for (let y; !k && (y = over());) await drop(y);
          const had = weigh();
          try { await put(sb[k], x, data); refused = 0; } catch (e) {
            if (e.name !== 'QuotaExceededError' || ++refused > 6) throw e;
            room = Math.max(4e6, Math.min(room, weigh() || room) * 0.7);
            const far = line.slice(n + 1).reverse().find(y => y.v && (inside(sb[0], y) || inside(sb[1], y)));
            if (far) await drop(far);
            return true;
          }
          if (!k && weigh() <= had) room = Math.max(4e6, Math.min(room, had) * 0.9);   // 放进一段它就丢掉一段：到它的上限了
          return true;
        }
      }
      const last = items.at(-1);
      if (last?.v && ms.readyState === 'open' && sb.every(b => !b.updating && inside(b, last))) ms.endOfStream();
      return false;
    }
    async function feed() {
      if (!ready || signal.aborted) return;
      if (feeding) { again = true; return; }
      feeding = true;
      try { do { again = false; while (!signal.aborted && ms.readyState !== 'closed' && await step()); } while (again && !signal.aborted); } catch (e) { if (!signal.aborted) { console.error('预览：小段放不进去，改放整条的', e); fail(); } } finally { feeding = false; }
    }

    // 片单：还没出完的，出了新的几段再取一遍
    async function refresh() {
      if (signal.aborted || done()) return;
      await (listing ||= (async () => {
        try {
          const got = await listOf(url, signal);
          await opening;
          if (signal.aborted) return;
          items = got.list; lead = got.lead; length = got.seconds;
          const mine = items.flatMap(names).map(p => p.name);
          keeping.set(me, new Set(mine)); if (done()) touch(mine);
        } catch (e) { if (signal.aborted) return; if (e.gone) return fail(); await pause(1000, signal); listing = null; return refresh(); } finally { listing = null; }
      })());
      start(); pump(); void feed(); changed();
    }
    function start() {
      if (ready || !items.length || ms.readyState !== 'open') return;
      try { ms.duration = length; sb = [ms.addSourceBuffer(V), ms.addSourceBuffer(A)]; ready = true; } catch { fail(); }
    }
    let fedAt = 0;
    const move = () => { if (performance.now() - fedAt < 1000) return; fedAt = performance.now(); pump(); void feed(); };
    ms.addEventListener('sourceopen', () => { if (!ready) { start(); pump(); void feed(); } });
    v.addEventListener('seeking', jump, { signal }); v.addEventListener('timeupdate', move, { signal });
    window.addEventListener('online', () => { if (waiting) { clearTimeout(waiting); waiting = 0; } bad = 0; pump(); }, { signal });
    function close() { stop.abort(); clearTimeout(waiting); keeping.delete(me); URL.revokeObjectURL(src); }
    halt(); void refresh();
    return Object.assign(me, {
      src, refresh, close,
      full: () => done() && items.every(has),
      share: () => (length ? items.filter(has).reduce((n, x) => n + seconds(x), 0) / length : 0),
    });
  }

  // —— 还没换上的那一版：改了的几段先存好，点「看新版」马上能看。正在看的那版没存齐以前不抢 ——
  let warming = null;
  const halt = () => { warming?.ctl.abort(); warming = null; };
  async function warm({ url, base, clear }) {
    if (warming?.url === url) return;
    halt();
    const me = warming = { url, ctl: new AbortController() }, { signal } = me.ctl;
    try {
      const all = (await listOf(url, signal)).list.flatMap(names);
      await opening;
      if (all.reduce((n, p) => n + p.size, 0) > CAP / 2) return;
      keeping.set('warm', new Set(all.map(p => p.name)));
      for (const p of all) {
        while (!signal.aborted && !clear()) await pause(1000, signal);
        if (signal.aborted) return;
        if (!sizes.has(p.name)) await fetchPiece(base, p, signal);
      }
    } catch { if (warming === me) warming = null; }   // 没取成：下回问的时候再来
  }
  return { ok, open, warm };
})();
