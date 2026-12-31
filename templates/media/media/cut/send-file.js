// 手机往电脑传一个文件（剪辑页「导入素材」cut/film.js、手机剪辑网页 web/m-edit.js、纯录音页 cut/mobile-audio.js 共用）：
// sendFile({ id, file, name, audio, base, tag, onProgress }) → { done, cancel }。
// done 一定会有结果：{ ok: true, name }（项目里本来就有一模一样的带 same: true，没有重复导入；它不在 sources/ 里的，at 是它的路径）或 { ok: false, why, error }，why 是 cancel（用户取消）、stall（没动静，自己停下）、offline（断了）、status（电脑没收，原因在 error）。
// 每次传带一个一次性的编号：取消、没动静、断了都拿它告诉电脑别留（半截的删掉，刚好传完、手机没收到回话的也删掉），重传就不会多出一份。
// 在 CatBox 安卓 App 里、文件是刚从选择器挑的：交给 App 的原生后台上传（切后台、锁屏照样传完，见 platform/android/UPLOAD_BRIDGE.md），
// 页面关了再开也能用 sendFile.pending(tag) 认回还在传的和传完的；别的情况（浏览器、电脑、录好的音频）照旧用 XHR。
(() => {
  const TICK = 500;
  // 页面在跑、却这么久没有新进度就算没动静；全发出去以后等电脑回话另算（录音要转格式，等得久）
  const LIMITS = { stall: 30000, answer: 60000, audio: 660000 };
  const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  const native = () => { try { return window.top.catboxNativeHas?.('upload.start') ? window.top.catboxNative : null; } catch { return null; } };

  // —— 原生后台上传 ——
  // 原生任务 → sendFile 的结果
  const NATIVE_WHY = { network: 'offline', stalled: 'stall', file: 'offline', expired: 'stall' };
  const resultOf = t => {
    if (t.state === 'done') { try { const got = JSON.parse(t.response || ''); if (got?.name) return { ok: true, name: got.name, ...(got.same ? { same: true } : {}) }; } catch { /* 下面当没收 */ } return { ok: false, why: 'status', status: t.status, error: '' }; }
    if (t.state === 'cancelled') return { ok: false, why: 'cancel' };
    if (t.state === 'failed') {
      if (t.error === 'http' || t.error === 'auth') { let error = ''; try { error = JSON.parse(t.response || '').error || ''; } catch { /* 没写原因 */ } return { ok: false, why: 'status', status: t.status, error }; }
      return { ok: false, why: NATIVE_WHY[t.error] || 'offline' };
    }
    return null;
  };
  // 这一页自己交出去的（data 里的 k）和已经在盯着的任务：pending 不再当没认领的给一遍
  const mine = new Set(), claimed = new Set();
  // 盯着一个原生任务：进度回 onProgress，结束了回结果；页面回到前面时对一遍（事件只在页面在时发）
  function track(nat, task, onProgress) {
    claimed.add(task.id);
    let finish, over = false;
    const done = new Promise(r => { finish = r; });
    const end = r => { over = true; removeEventListener('catbox-upload', onEvent); document.removeEventListener('visibilitychange', recheck); finish(r); };
    const see = t => {
      if (over || t.id !== task.id) return;
      if (t.size > 0) onProgress(Math.min(1, t.loaded / t.size));
      const r = resultOf(t);
      if (r) { void nat('upload.remove', { id: t.id }).catch(() => {}); end(r); }
    };
    const onEvent = e => see(e.detail || {});
    const pull = () => nat('upload.list', { tag: task.tag }).then(({ tasks }) => { const t = tasks.find(x => x.id === task.id); if (t) see(t); else if (!over) end({ ok: false, why: 'offline' }); }).catch(() => {});
    const recheck = () => { if (!document.hidden) void pull(); };
    addEventListener('catbox-upload', onEvent);
    document.addEventListener('visibilitychange', recheck);
    see(task);
    // 小文件可能在挂上监听之前就传完了、事件已经发过：对一遍
    if (!over) void pull();
    return { done, cancel: () => { if (!over) void nat('upload.cancel', { id: task.id }).catch(() => {}); } };
  }
  // 文件刚从选择器挑出来：按名字和大小找 App 给的编号
  // 同一个文件重传时用回原来的编号
  const used = new Set(), refs = new WeakMap();
  async function refOf(nat, file) {
    if (refs.has(file)) return refs.get(file);
    const { items } = await nat('upload.picked');
    const hit = [...(items || [])].reverse().find(x => !used.has(x.ref) && x.name === file.name && x.size === file.size);
    if (hit) { used.add(hit.ref); refs.set(file, hit.ref); }
    return hit?.ref || '';
  }
  function sendNative(nat, { id, file, name, audio, base, tag, onProgress }) {
    let inner = null, cancelled = false, finish;
    const done = new Promise(r => { finish = r; });
    (async () => {
      const ref = await refOf(nat, file);
      if (!ref) return null;
      const at = `${location.origin}${base}/api/edit/upload`, k = token();
      mine.add(k);
      const { tasks } = await nat('upload.start', { items: [{
        ref, tag, data: JSON.stringify({ id, name, k }),
        url: `${at}?${new URLSearchParams({ id, name, ...(audio ? { audio: '1' } : {}) })}&up={nonce}`,
        headers: { 'X-Cupcat': '1', 'Content-Type': 'application/octet-stream' },
        abort: { url: `${at}?drop={nonce}`, headers: { 'X-Cupcat': '1' } },
        ...(audio ? { replySeconds: 660 } : {}),
      }] });
      return tasks?.[0] || null;
    })().then(task => {
      if (!task) { inner = sendXhr({ id, file, name, audio, base, onProgress }); }
      else inner = track(nat, task, onProgress);
      if (cancelled) inner.cancel();
      return inner.done;
    }, () => { inner = sendXhr({ id, file, name, audio, base, onProgress }); if (cancelled) inner.cancel(); return inner.done; }).then(finish);
    return { done, cancel: () => { cancelled = true; inner?.cancel(); } };
  }

  // —— 网页自己传（XHR） ——
  function sendXhr({ id, file, name, audio = false, base = '', onProgress = () => {} }) {
    const up = token(), x = new XMLHttpRequest();
    let finish, over = false, loaded = 0, sent = false, idle = 0, last = Date.now();
    const done = new Promise(r => { finish = r; });
    const drop = () => { void fetch(`${base}/api/edit/upload?${new URLSearchParams({ drop: up })}`, { method: 'POST', keepalive: true, headers: { 'X-Cupcat': '1' } }).catch(() => {}); };
    const end = result => {
      if (over) return;
      over = true;
      clearInterval(timer);
      if (!result.ok) { x.abort(); if (result.why !== 'status') drop(); }
      finish(result);
    };
    // 只累计页面真在跑的时间：锁屏、切到后台时页面停着不算，回来接着等
    const timer = setInterval(() => {
      const now = Date.now();
      idle += Math.min(now - last, TICK * 2);
      last = now;
      if (idle >= (sent ? (audio ? LIMITS.audio : LIMITS.answer) : LIMITS.stall)) end({ ok: false, why: 'stall' });
    }, TICK);
    x.open('POST', `${base}/api/edit/upload?${new URLSearchParams({ id, name, up, ...(audio ? { audio: '1' } : {}) })}`);
    x.setRequestHeader('X-Cupcat', '1');
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = e => {
      if (e.loaded > loaded) { loaded = e.loaded; idle = 0; }
      if (!over && e.lengthComputable && e.total) onProgress(e.loaded / e.total);
    };
    x.upload.onload = () => { sent = true; idle = 0; };
    x.onload = () => {
      let got = null;
      try { got = JSON.parse(x.responseText); } catch { /* 不是电脑回的话 */ }
      if (x.status === 200 && got?.name) end({ ok: true, name: got.name, ...(got.same ? { same: true } : {}) });
      else end({ ok: false, why: 'status', status: x.status, error: got?.error || '' });
    };
    x.onerror = () => end({ ok: false, why: 'offline' });
    x.send(file);
    return { done, cancel: () => end({ ok: false, why: 'cancel' }) };
  }

  // —— 传之前先看有没有重复的 ——
  // 大小加开头、正中、末尾各 1 MB 的摘要（小文件是整个），电脑那边 edit/same.mjs 是同一个算法
  const PART = 1 << 20, SLICE = 8 << 20, hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''), sha = b => crypto.subtle.digest('SHA-256', b);
  async function signOf(file) {
    const n = file.size, cuts = n <= PART * 3 ? [file] : [0, Math.floor((n - PART) / 2), n - PART].map(at => file.slice(at, at + PART));
    return hex(await sha(await new Blob(cuts).arrayBuffer()));
  }
  // 大文件的摘要只看三处，对上了只算「像」：把整个文件算一遍再比，一次只读 8 MB。算过的留着
  const wholes = new WeakMap();
  const wholeOf = (file, stop = () => false) => {
    if (!wholes.has(file)) {
      const job = (async () => { const all = []; for (let at = 0; at < file.size; at += SLICE) { if (stop()) throw new Error('不要了'); all.push(await sha(await file.slice(at, at + SLICE).arrayBuffer())); } return hex(await sha(await new Blob(all).arrayBuffer())); })();
      wholes.set(file, job); job.catch(() => wholes.delete(file));
    }
    return wholes.get(file);
  };
  const lines = new Map();   // 还没了结的：项目 + 大小 → 按选的先后排着的 { file, sign, done }。真一样的，后选的等先选的，跟谁先算完摘要无关
  // 录音、算不出摘要的（不是 https）、问不到电脑的照常传：电脑收下时还会再比一次
  function sendFile(opts) {
    if (opts.audio || !opts.file?.size || !crypto.subtle) return sendNow(opts);
    let inner = null, off = false, stop;
    const stopped = new Promise(r => { stop = () => r({ ok: false, why: 'cancel' }); });
    const run = async sign => {
      const ask = (more, ms) => fetch(`${opts.base || ''}/edit/cut/assets/same`, { method: 'POST', headers: { 'X-Cupcat': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: opts.id, size: opts.file.size, sign, ...more }), signal: AbortSignal.timeout(ms) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      let got = !sign || off ? null : await ask({}, 8000);
      if (got?.check && !off) { const whole = await wholeOf(opts.file, () => off).catch(() => ''); got = whole && !off ? await ask({ whole }, 60000) : null; }
      if (got?.same?.name) return { ok: true, same: true, name: got.same.name, ...(got.same.at === `sources/${got.same.name}` ? {} : { at: got.same.at }) };
      if (off) return { ok: false, why: 'cancel' };
      inner = sendNow(opts);
      return inner.done;
    };
    const key = `${opts.id}\n${opts.file.size}`, line = lines.get(key) || [], before = [...line], big = opts.file.size > PART * 3;
    const sign = Promise.race([signOf(opts.file).catch(() => ''), stopped.then(() => '')]);
    const work = (async () => {
      const mine = await sign;
      if (mine) for (const x of before) {
        if (await x.sign !== mine) continue;
        // 摘要一样、中间不同的是两个文件：各传各的
        if (big && x.file !== opts.file && !await Promise.all([wholeOf(opts.file, () => off), wholeOf(x.file)]).then(([a, b]) => a === b, () => false)) continue;
        const got = await x.done; if (got.ok) return { ...got, same: true };
      }
      return off ? { ok: false, why: 'cancel' } : run(mine);
    })().catch(() => ({ ok: false, why: 'offline' }));
    const done = Promise.race([work, stopped]), me = { file: opts.file, sign, done };
    line.push(me); lines.set(key, line);
    void done.then(() => { line.splice(line.indexOf(me), 1); if (!line.length && lines.get(key) === line) lines.delete(key); });
    return { done, cancel: () => { off = true; if (inner) inner.cancel(); else stop(); } };
  }
  function sendNow(opts) {
    const nat = opts.tag && opts.file instanceof File ? native() : null;
    return nat ? sendNative(nat, { base: '', audio: false, onProgress: () => {}, ...opts }) : sendXhr(opts);
  }
  // 页面重新打开：App 里这一组还没认领的任务（还在传的、传完了的、没传成的）。每条给 { name, data, size, state, track(onProgress) → { done, cancel }, forget() }
  sendFile.pending = async tag => {
    const nat = native();
    if (!nat || !tag) return [];
    const { tasks } = await nat('upload.list', { tag }).catch(() => ({ tasks: [] }));
    return (tasks || []).flatMap(t => {
      let data = {};
      try { data = JSON.parse(t.data || '{}'); } catch { /* 不是我们写的 */ }
      if (claimed.has(t.id) || mine.has(data.k)) return [];
      return { name: data.name || t.name, data, size: t.size, state: t.state, track: onProgress => track(nat, t, onProgress || (() => {})), forget: () => nat('upload.remove', { id: t.id }).catch(() => {}) };
    });
  };
  // 这个文件会不会交给 App 传：是的话可以一次全交出去（App 自己排队），页面关了也一个不丢
  sendFile.native = file => file instanceof File && !!native();
  // 选择器给的名字是一串数字（照片选择器只给系统编号）时，按拍摄（修改）时间起一个好认的
  sendFile.niceName = file => {
    const m = /^(\d+)(\.[A-Za-z0-9]+)?$/.exec(file.name || '');
    if (!m) return file.name;
    const d = new Date(file.lastModified || Date.now()), p = n => String(n).padStart(2, '0');
    const kind = /^video\//.test(file.type) ? '视频' : /^image\//.test(file.type) ? '照片' : '文件';
    return `手机${kind}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${m[2] || ''}`;
  };
  sendFile.limits = LIMITS;
  window.sendFile = sendFile;
})();
