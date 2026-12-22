// 手机往电脑传一个文件（剪辑页「从手机导入」cut/film.js、手机剪辑网页 web/m-edit.js、纯录音页 cut/mobile-audio.js 共用）：
// sendFile({ id, file, name, audio, base, onProgress }) → { done, cancel }。
// done 一定会有结果：{ ok: true, name } 或 { ok: false, why, error }，why 是 cancel（用户取消）、stall（没动静，自己停下）、offline（断了）、status（电脑没收，原因在 error）。
// 每次传带一个一次性的编号：取消、没动静、断了都拿它告诉电脑别留（半截的删掉，刚好传完、手机没收到回话的也删掉），重传就不会多出一份。
(() => {
  const TICK = 500;
  // 页面在跑、却这么久没有新进度就算没动静；全发出去以后等电脑回话另算（录音要转格式，等得久）
  const LIMITS = { stall: 30000, answer: 60000, audio: 660000 };
  const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

  function sendFile({ id, file, name, audio = false, base = '', onProgress = () => {} }) {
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
      if (x.status === 200 && got?.name) end({ ok: true, name: got.name });
      else end({ ok: false, why: 'status', status: x.status, error: got?.error || '' });
    };
    x.onerror = () => end({ ok: false, why: 'offline' });
    x.send(file);
    return { done, cancel: () => end({ ok: false, why: 'cancel' }) };
  }
  sendFile.limits = LIMITS;
  window.sendFile = sendFile;
})();
