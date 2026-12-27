// 直播页面里的插件脚本：收页面交来的新弹幕，每秒向本机服务报到一次；服务让听声音时，从直播视频里取声音切成句子送去本机转写。
(() => {
  if (window.__cupcatContent) return;
  window.__cupcatContent = true;
  // 分类页、首页里直接放着的直播间，地址里没有房间号：用“页面路径 + 主播名”区分，换了主播就是另一个直播间。
  const roomId = () => (location.pathname.match(/^\/(\d{5,})/) || [])[1] || `${location.pathname}#${roomTitle()}`.slice(0, 80);
  const roomTitle = () => document.title.replace(/\s*[-–—|]\s*抖音直播.*$/, '').replace(/的抖音直播间$/, '').trim();
  let stats = null, queue = [], reader = 'none', audioState = 'off', orders = { active: false, listen: false, mute: false }, offlineUntil = 0;

  const send = (path, body) => new Promise(resolve => {
    try { chrome.runtime.sendMessage({ path, body }, answer => resolve(chrome.runtime.lastError ? { offline: true } : answer || {})); }
    catch { resolve({ gone: true }); }   // 插件被重新加载，旧页面里的脚本作废
  });

  window.addEventListener('message', event => {
    if (event.source !== window || !event.data || event.data.__cupcat !== 'messages') return;
    reader = event.data.reader; if (event.data.stats && typeof event.data.stats === 'object') stats = event.data.stats;   // 读到的各种消息各几条（page.js，查礼物漏抓用）
    if (Array.isArray(event.data.items)) queue.push(...event.data.items);
    if (queue.length > 1000) queue = queue.slice(-1000);
  });

  // —— 声音 ——
  let stopListening = null, video = null, track = null, lastVoicePost = 0, mutedByUs = new WeakSet();
  const liveVideo = () => [...document.querySelectorAll('video')].find(v => !v.paused && v.readyState >= 2 && v.videoWidth > 0);
  function stopAudio() {
    if (stopListening) stopListening();
    stopListening = video = track = null; audioState = 'off';
  }
  function startAudio() {
    const v = liveVideo();
    if (!v) { audioState = 'no-video'; return; }
    try {
      const t = v.captureStream().getAudioTracks()[0];   // 视频静音时也取得到
      if (!t) { audioState = 'no-audio'; return; }
      video = v; track = t;
      stopListening = self.CupcatSegmenter.listen(t, {
        onSegment: audio => { void send('speech', { audio, source: 'tab' }); },
        onVoice: speaking => { const now = Date.now(); if (now - lastVoicePost > 300) { lastVoicePost = now; void send('voice', { speaking, source: 'tab' }); } },
        onEnd: () => { if (track === t) stopAudio(); }
      });
      audioState = 'on';
    } catch { stopAudio(); audioState = 'error'; }
  }
  self.cupcatKeepVideo = () => !!(orders.active && orders.listen);   // 在听主播声音时，直播间的视频不停（stage.js 的 cupcatQuiet）
  function syncAudio() {
    const want = orders.active && orders.listen;
    if (!want) { if (stopListening) stopAudio(); return; }
    // 直播流重连时视频或音轨会换掉，要重新接上。
    if (stopListening && (!video.isConnected || video.paused || track.readyState !== 'live')) stopAudio();
    if (!stopListening) startAudio();
  }
  // 静音只听用户在面板上手选的那个开关，而且不和用户抢：勾上时把当前的直播视频静音一次（之后新出现的视频也静一次），
  // 用户自己在直播间里点开声音就由他；取消勾选时，把我们静掉的恢复出声。从不自己决定静音。
  let muteOn = false;
  function syncMute() {
    const want = orders.active && orders.mute;
    if (want) {
      for (const v of document.querySelectorAll('video')) if (!mutedByUs.has(v)) { mutedByUs.add(v); v.muted = true; }
    } else if (muteOn) {
      for (const v of document.querySelectorAll('video')) if (mutedByUs.has(v)) v.muted = false;
      mutedByUs = new WeakSet();
    }
    muteOn = want;
  }

  // 在线人数：网页版直播间右边观众榜的标题写着“在线观众 · 63”，取那个数。
  // 实测网页上这个数和直播伴侣里的不一样（同一刻网页 63、伴侣 45），两边都是抖音自己给的，这里只能读到网页的。
  function onlineCount() {
    const label = [...document.querySelectorAll('div, span')].find(n => !n.children.length && n.textContent.trim() === '在线观众');
    const m = /在线观众\s*·\s*([\d.,]+)\s*(万?)/.exec(label?.parentElement?.textContent || '');
    return m ? Math.round(parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 10000 : 1)) : null;
  }
  // 抖音网页开着不动一阵子会弹“长时间无操作，已暂停播放”，视频和弹幕一起停，之后的弹幕就都抓不到了（实测如此）。
  // 看到这个提示就替主播点它自己的「继续播放」；原来是静音的，接着播以后照样静音。
  function keepPlaying() {
    const note = [...document.querySelectorAll('div, span')].find(n => !n.children.length && n.textContent.includes('长时间无操作'));
    if (!note) return;
    let resume = null;
    for (let box = note.parentElement, i = 0; box && !resume && i < 4; box = box.parentElement, i++) resume = [...box.querySelectorAll('div, span, button')].find(n => !n.children.length && n.textContent.trim() === '继续播放');
    if (!resume) return;
    const wasMuted = [...document.querySelectorAll('video')].every(v => v.muted);
    resume.click();
    if (wasMuted) for (const delay of [300, 1500]) setTimeout(() => { for (const v of document.querySelectorAll('video')) v.muted = true; }, delay);
  }
  let beating = false, reportedLive = null, reportedAt = 0, manageDone = [];   // manageDone：主播在直播台上点的禁言、踢出，做完的结果
  async function beat() {
    const now = Date.now(), live = !!document.querySelector('.webcast-chatroom');
    // 告诉插件后台这个页面里有没有直播间，工具栏图标和侧边栏跟着开关（变了马上说，平时每 5 秒补一次，防止状态被页面跳转清掉）。
    if (live !== reportedLive || (live && now - reportedAt > 5000)) { reportedLive = live; reportedAt = now; void send('tab', { live }); }
    if (live) keepPlaying();
    if (beating || now < offlineUntil) return;
    if (!live) return;   // 不是直播间页面
    beating = true;
    const messages = queue.splice(0, 400);
    const report = manageDone.splice(0), count = onlineCount();
    const answer = await send('source', { room: { id: roomId(), title: roomTitle() }, reader, visible: !document.hidden, ...(self.webkit?.messageHandlers?.cupcat ? { app: true } : {}), audio: audioState, ...(count != null ? { online: count } : {}), stage: self.cupcatStage?.(), messages, ...(stats ? { stats } : {}), ...(report.length ? { done: report } : {}) });   // stage：直播间页面上看得到的平台那边的情况（stage.js）；done：做完的禁言、踢出
    for (const order of answer.orders || []) void self.cupcatAct?.(order, { chat: '.webcast-chatroom' }).then(r => manageDone.push({ id: order.id, ...r }), e => manageDone.push({ id: order.id, ok: false, reason: String(e?.message || e) }));
    if (answer.gone) { clearInterval(timer); document.removeEventListener('visibilitychange', beat); stopAudio(); window.__cupcatContent = false; return; }
    if (answer.offline || answer.error) { manageDone.unshift(...report); queue = messages.concat(queue).slice(-1000); offlineUntil = now + 3000; orders = { active: false, listen: false, mute: false }; }
    else orders = { active: !!answer.active, listen: !!answer.listen, mute: !!answer.mute };
    beating = false;
    syncAudio(); syncMute();
  }
  const timer = setInterval(beat, 1000);
  // 用户切走或切回这个标签页时马上报到：自媒体只读正在看的页面。
  document.addEventListener('visibilitychange', beat);
})();
