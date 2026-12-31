const $ = id => document.getElementById(id);
const players = new Set();
let recorder, stream, context, analyser, timer, animation, activeAt = 0, elapsed = 0;
let activeSession = null, nextIndex = 0, writes = Promise.resolve(), writeFailed = null, pendingFinish = false;
const pumping = new Map();
let projectIdentity = '';
const store = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const embedQuery = new URLSearchParams(location.search);
let embedParent = null;
try {
  const parentURL = new URL(embedQuery.get('parent'));
  if (window.parent !== window && embedQuery.get('embed') === '1' && parentURL.protocol === 'http:' && parentURL.hostname === '127.0.0.1' && parentURL.origin === embedQuery.get('parent')) embedParent = parentURL.origin;
} catch {}
if (embedParent) document.body.classList.add('embedded');

// 界面语言：按 ?lang=zh|en > postMessage({ catbox: 'lang', lang }) > localStorage（catbox.lang） > 浏览器语言 > 兜底 en
const LANG_KEY = 'catbox.lang';
const I18N = {
  zh: {
    pageTitle: '录像',
    studioAria: '录制',
    shapeAria: '画幅',
    wide: '横版',
    tall: '竖版',
    cam: '摄像头',
    rotate: '旋转',
    rotateDeg: d => `旋转 ${d}°`,
    rotateTitle: '旋转画面 90°',
    zoomLabel: '画面',
    zoomAria: '画面缩放',
    frameReset: '重置画面',
    micAria: '麦克风',
    fontLabel: '字号',
    fontAria: '提词字号',
    finderOff: '摄像头关着',
    meterAria: '麦克风音量',
    start: '开始',
    startVideo: '开始录像',
    startAudio: '开始录音',
    stop: '结束并保存',
    pause: '暂停',
    resume: '继续',
    scriptAria: '文稿',
    scriptPlaceholder: '文稿：在这里写或贴上要念的稿子，录的时候照着念；自动存进这个视频的文案',
    retry: '重试保存',
    draftsHeading: '没存完的',
    takesHeading: '录好的',
    count: n => `${n} 条`,
    errLoad: '没连上录像服务',
    trashSummary: '最近删除',
    statusReady: '准备好了',
    statusSaving: '正在保存…',
    statusSaved: '已保存',
    statusWaitingSave: '等待保存',
    statusPrepVideo: '准备录像…',
    statusPrepAudio: '准备录音…',
    statusRecVideo: '正在录像',
    statusRecAudio: '正在录音',
    statusNotStarted: '还没有开始',
    statusPaused: '已暂停',
    storageContinuous: '已录内容持续保存在电脑',
    storageCached: '暂时保存在页面缓存，正在等待补存',
    cacheWriteFail: '录音缓存写入失败',
    actionFail: '操作未完成',
    camFallback: i => `摄像头 ${i}`,
    micFallback: i => `麦克风 ${i}`,
    errNoCam: '没找到摄像头。',
    errNoMic: '没找到麦克风。',
    errPerm: '摄像头或麦克风没给权限。',
    errInUse: '摄像头或麦克风被别的程序占着，关掉它再试。',
    errOpenCamMic: '打不开摄像头和麦克风，换个浏览器或检查设备再试。',
    errOpenMic: '打不开麦克风，换个浏览器或检查设备再试。',
    errScriptSave: '稿子没存上',
    scriptFail: '没连上',
    scriptRetry: '重试',
    scriptClash: '这份稿子刚在别处改过',
    scriptTheirs: '用改过的',
    scriptMine: '留我写的',
    errCamLost: '摄像头断开了，声音还在录。',
    del: '删除',
    delAria: n => `删除 ${n}`,
    deleting: '删除中…',
    waveformAria: n => `${n} 的音频波形`,
    progressAria: n => `${n} 播放进度`,
    progressValue: (pos, dur) => `${pos}，共 ${dur}`,
    play: '播放',
    playAria: n => `播放 ${n}`,
    pauseAria: n => `暂停 ${n}`,
    download: '下载',
    errPlay: '播放未能开始，请重试或下载录音试听。',
    noticeDeleted: '已删除，可在「最近删除」中恢复。',
    errDelete: msg => `删除未完成：${msg}`,
    restore: '恢复',
    noticeRestored: '已恢复录音。',
    saveDraft: '保存已录部分',
    deleteDraft: '删除草稿',
    errSavedListFail: msg => `录音已保存，但列表暂时未加载：${msg}`,
    errSaveIncomplete: msg => `保存还未完成：${msg}。已录内容保留在缓存中，请点击重试。`,
    errNoRecorder: '这个窗口不支持录制',
    errNoMime: '这个窗口不支持可保存的格式',
    errChunkSave: msg => `保存遇到问题：${msg}。结束后可重试。`,
    errRecInterrupted: '录制中断，正在保存已录部分。',
  },
  en: {
    pageTitle: 'Record',
    studioAria: 'Recording',
    shapeAria: 'Aspect ratio',
    wide: 'Landscape',
    tall: 'Portrait',
    cam: 'Camera',
    rotate: 'Rotate',
    rotateDeg: d => `Rotate ${d}°`,
    rotateTitle: 'Rotate 90°',
    zoomLabel: 'Zoom',
    zoomAria: 'Camera zoom',
    frameReset: 'Reset framing',
    micAria: 'Microphone',
    fontLabel: 'Size',
    fontAria: 'Script font size',
    finderOff: 'Camera is off',
    meterAria: 'Microphone level',
    start: 'Start',
    startVideo: 'Start video',
    startAudio: 'Start audio',
    stop: 'Stop & save',
    pause: 'Pause',
    resume: 'Resume',
    scriptAria: 'Script',
    scriptPlaceholder: "Script: write or paste your lines here to read while recording; auto-saved to this video's script",
    retry: 'Retry save',
    draftsHeading: 'Unsaved',
    takesHeading: 'Recordings',
    count: n => (n === 1 ? '1 take' : `${n} takes`),
    errLoad: 'Could not reach the recorder',
    trashSummary: 'Recently deleted',
    statusReady: 'Ready',
    statusSaving: 'Saving…',
    statusSaved: 'Saved',
    statusWaitingSave: 'Waiting to save',
    statusPrepVideo: 'Preparing video…',
    statusPrepAudio: 'Preparing audio…',
    statusRecVideo: 'Recording video',
    statusRecAudio: 'Recording audio',
    statusNotStarted: 'Not started',
    statusPaused: 'Paused',
    storageContinuous: 'Recording is being saved continuously',
    storageCached: 'Temporarily cached in page, waiting to save',
    cacheWriteFail: 'Failed to write recording cache',
    actionFail: 'Action failed',
    camFallback: i => `Camera ${i}`,
    micFallback: i => `Microphone ${i}`,
    errNoCam: 'No camera found.',
    errNoMic: 'No microphone found.',
    errPerm: 'Camera or microphone permission denied.',
    errInUse: 'Camera or microphone is in use by another app. Close it and try again.',
    errOpenCamMic: 'Could not open camera and microphone. Check your device or try another browser.',
    errOpenMic: 'Could not open microphone. Check your device or try another browser.',
    errScriptSave: 'Failed to save script',
    scriptFail: 'Not connected',
    scriptRetry: 'Retry',
    scriptClash: 'This script was just changed elsewhere',
    scriptTheirs: 'Use that version',
    scriptMine: 'Keep mine',
    errCamLost: 'The camera disconnected. Sound is still recording.',
    del: 'Delete',
    delAria: n => `Delete ${n}`,
    deleting: 'Deleting…',
    waveformAria: n => `Audio waveform for ${n}`,
    progressAria: n => `Playback progress for ${n}`,
    progressValue: (pos, dur) => `${pos} of ${dur}`,
    play: 'Play',
    playAria: n => `Play ${n}`,
    pauseAria: n => `Pause ${n}`,
    download: 'Download',
    errPlay: 'Could not start playback. Try again or download the recording.',
    noticeDeleted: 'Deleted. You can restore it from Recently deleted.',
    errDelete: msg => `Delete failed: ${msg}`,
    restore: 'Restore',
    noticeRestored: 'Recording restored.',
    saveDraft: 'Save recorded part',
    deleteDraft: 'Delete draft',
    errSavedListFail: msg => `Recording saved, but failed to load list: ${msg}`,
    errSaveIncomplete: msg => `Save incomplete: ${msg}. Recorded data is cached; click Retry.`,
    errNoRecorder: 'Recording is not supported in this window',
    errNoMime: 'No supported recording format in this window',
    errChunkSave: msg => `Save error: ${msg}. You can retry after stopping.`,
    errRecInterrupted: 'Recording interrupted; saving recorded part.',
  },
};

// 稿子：读到了没有、读没读成、在别处改过的那份（等用户选）
let scriptReady = false, scriptFailed = false, clash = null;
let lang = (() => {
  const q = embedQuery.get('lang');
  if (q === 'en' || q === 'zh') { store(LANG_KEY, q); return q; }
  try { const s = localStorage.getItem(LANG_KEY); if (s === 'en' || s === 'zh') return s; } catch {}
  return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
})();
const t = (key, ...args) => {
  const v = I18N[lang]?.[key] ?? I18N.zh[key];
  return typeof v === 'function' ? v(...args) : v;
};
let statusKey = 'statusReady';
let storageKey = '';
let noticeKey = '';
let errorSay = null;   // 报错记的是「怎么说」不是说好的字：正亮着时切换语言也跟着换
let savedCount = 0, libraryLoaded = false;

function setStatus(key) {
  statusKey = key;
  $('status').textContent = t(key);
}
function setStorage(key) {
  storageKey = key;
  $('storage').textContent = key ? t(key) : '';
}
function setNotice(key) {
  noticeKey = key;
  $('notice').textContent = key ? t(key) : '';
}
function applyLangText() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = t('pageTitle');
  $('studio')?.setAttribute('aria-label', t('studioAria'));
  $('shape-group')?.setAttribute('aria-label', t('shapeAria'));
  $('shape-wide').textContent = t('wide');
  $('shape-tall').textContent = t('tall');
  $('cam').textContent = t('cam');
  $('camera').setAttribute('aria-label', t('cam'));
  $('rotate').title = t('rotateTitle');
  if ($('zoom-label')) $('zoom-label').textContent = t('zoomLabel');
  $('cam-zoom').setAttribute('aria-label', t('zoomAria'));
  $('frame-reset').textContent = t('frameReset');
  $('mic').setAttribute('aria-label', t('micAria'));
  if ($('font-label')) $('font-label').textContent = t('fontLabel');
  $('prompt-size').setAttribute('aria-label', t('fontAria'));
  $('finder-off').textContent = t('finderOff');
  $('status').textContent = t(statusKey);
  $('meter').setAttribute('aria-label', t('meterAria'));
  $('stop').textContent = t('stop');
  $('pause').textContent = recorder?.state === 'paused' ? t('resume') : t('pause');
  $('prompt-text').setAttribute('aria-label', t('scriptAria'));
  scriptBar();
  $('prompt-text').placeholder = t('scriptPlaceholder');
  $('retry').textContent = t('retry');
  if ($('drafts-heading')) $('drafts-heading').textContent = t('draftsHeading');
  if ($('takes-heading')) $('takes-heading').textContent = t('takesHeading');
  $('count').textContent = libraryLoaded ? t('count', savedCount) : '';
  if ($('trash-summary')) $('trash-summary').textContent = t('trashSummary');
  if (storageKey) $('storage').textContent = t(storageKey);
  if (noticeKey) $('notice').textContent = t(noticeKey);
  paintError();
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const k = el.dataset.i18n;
    if (k) el.textContent = t(k);
  }
  for (const p of players) p.refreshLang?.();
}

// 白色还是深色跟着宿主/自媒体走：剪辑页带 tone 或 CatBox 外壳发 postMessage({ catbox: 'tone' })
const applyRecorderTone = mode => {
  if (mode === 'dark') document.documentElement.dataset.mode = 'dark';
  else if (mode === 'light') document.documentElement.dataset.mode = 'light';
  else delete document.documentElement.dataset.mode;
};
{ const asked = embedQuery.get('tone'); if (asked === 'dark' || asked === 'light') store('recorder-tone', asked); let mode = ''; try { mode = localStorage.getItem('recorder-tone') || ''; } catch {} if (mode) applyRecorderTone(mode); }
let recorderReady = false;
window.addEventListener('message', e => {
  if (e.source !== window.parent) return;
  if (embedParent && e.origin !== embedParent && e.origin !== location.origin) return;
  if (e.data?.catbox === 'tone') applyRecorderTone(e.data.tone);
  // 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
  if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
  if (e.data?.catbox === 'lang' && (e.data.lang === 'en' || e.data.lang === 'zh')) {
    lang = e.data.lang;
    store(LANG_KEY, lang);
    applyLangText();
    if (recorderReady) paint();
  }
  if (e.data?.catbox === 'shown' && typeof e.data.on === 'boolean') {
    window.__cupcatAsleep = !e.data.on;
    if (e.data.on) window.cupcatWake?.();
    else void window.cupcatSleep?.();
  }
});
applyLangText();
const color = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function notifyStudio() {
  if (!embedParent || !recorderReady) return;
  const height = Math.ceil(document.querySelector('main').getBoundingClientRect().height);
  window.parent.postMessage({ type: 'vibecut-recorder-state', busy: !!activeSession || pendingFinish, height }, embedParent);
}
window.addEventListener('message', event => {
  if (!embedParent || event.origin !== embedParent || event.source !== window.parent) return;
  if (event.data?.type === 'vibecut-recorder-pause-playback') for (const p of players) p.audio.pause();
  if (event.data?.type === 'vibecut-recorder-visible') notifyStudio();
  if (event.data?.type === 'vibecut-recorder-sleep') { window.__cupcatAsleep = true; void window.cupcatSleep?.(); }
  if (event.data?.type === 'vibecut-recorder-wake') { window.__cupcatAsleep = false; window.cupcatWake?.(); }
});
// 自媒体剪辑页右栏的「录像机」标签（app/review.mjs）：切走时睡下（cupcatSleep：先存稿子，没在录就关摄像头和麦克风），切回来醒（cupcatWake：开摄像头，没在改稿就重读提词稿）；
// 关标签、挤掉旧框、退出前问在不在录（cupcatBusy），在录的不关；浏览器里套在剪辑页框里时睡下叫醒走消息（vibecut-recorder-sleep / wake）。窗口回到前面、没在录又没在改稿也重读提词稿（Agent 可能刚改过）
window.cupcatBusy = () => !!activeSession || pendingFinish;
window.addEventListener('focus', () => { if (!activeSession && !pendingFinish && document.activeElement !== $('prompt-text')) loadScript(); });
// State and height only; parent messages cannot request the microphone or mutate takes.
if (embedParent) {
  new ResizeObserver(notifyStudio).observe(document.querySelector('main'));
  new MutationObserver(notifyStudio).observe($('start'), { attributes: true, attributeFilter: ['disabled'] });
}

const db = await new Promise((resolve, reject) => {
  const request = indexedDB.open('vibecut-voice-recorder', 1);
  request.onupgradeneeded = () => { const storeObj = request.result.createObjectStore('chunks', { keyPath: 'key' }); storeObj.createIndex('session', 'session'); };
  request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
});
function stored(mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', mode), request = operation(tx.objectStore('chunks'));
    let result; if (request) request.onsuccess = () => { result = request.result; };
    tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error(t('cacheWriteFail')));
  });
}
async function firstChunk(id) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('chunks').objectStore('chunks').index('session').openCursor(IDBKeyRange.only(id));
    request.onsuccess = () => resolve(request.result?.value); request.onerror = () => reject(request.error);
  });
}
async function api(route, options = {}) {
  // 连不上、超时、回来的不是 JSON（反代的错误页）：都只说一句看得懂的，不露原始报错
  const target = typeof route === 'string' && route.startsWith('/') ? route.slice(1) : route;
  const response = await fetch(target, { ...options, headers: { ...(projectIdentity ? { 'X-Recorder-Project': projectIdentity } : {}), ...options.headers }, signal: AbortSignal.timeout(options.timeout || 30000) }).catch(() => { throw fail(() => t('errLoad')); });
  const data = await response.json().catch(() => ({}));
  // 服务端的话是中文，英文界面换成通用的一句；status、data 给调用的人看是哪种错
  if (!response.ok) throw fail(() => (data.error && (lang === 'zh' || !/[\u4e00-\u9fff]/.test(data.error)) ? data.error : t('actionFail')), { status: response.status, data });
  return data;
}
function error(say) { errorSay = say || null; paintError(); }
function paintError() { const text = errorSay ? errorSay() : ''; $('error').textContent = text; $('error').hidden = !text; }
const fail = (say, more = {}) => Object.assign(new Error(say()), { say }, more), said = e => (e.say ? e.say() : e.message);
function format(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? h + ':' : '') + String(h ? m : Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function clock() { $('time').textContent = format((elapsed + (activeAt ? performance.now() - activeAt : 0)) / 1000); }
// 取景框：横版 16:9 / 竖版 9:16（竖版从摄像头画面中间裁出来录）；摄像头开着录视频（口播-…），关着只录声音（配音-…）
// 页面看得见就按开关打开摄像头和麦克风（取景、看音量），切走又没在录就关掉，灯不一直亮着
let media = null, opening = null, tall = null;
let shape = localStorage.getItem('recorder-shape') === 'tall' ? 'tall' : 'wide';
let camOn = localStorage.getItem('recorder-cam') !== 'off';
const busy = () => !!activeSession || pendingFinish;
recorderReady = true;
// OBS 这类虚拟摄像头不要：这里直接读真摄像头
const VIRTUAL = /obs|virtual|虚拟/i;
const audioWanted = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
function listen(s) {
  context?.close().catch(() => {});
  context = new AudioContext(); analyser = context.createAnalyser(); analyser.fftSize = 1024; context.createMediaStreamSource(s).connect(analyser);
  cancelAnimationFrame(animation); drawMeter(); return context.resume();
}
function closeMedia() {
  if (busy() || !media) return;
  media.getTracks().forEach(tr => tr.stop()); context?.close().catch(() => {}); context = null; cancelAnimationFrame(animation);
  media = null; $('preview').srcObject = null; paint();
}
async function fill(kind, select, current, key) {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === kind && !(kind === 'videoinput' && VIRTUAL.test(d.label)));
  // 「默认」「通话」是系统给的别名：不列，用着它时写它指的那个真设备
  const alias = d => ['default', 'communications'].includes(d.deviceId), real = all.filter(d => !alias(d)), list = real.length ? real : all, on = all.find(d => d.deviceId === current);
  if (on && alias(on)) current = (list.find(d => d.label && on.label.endsWith(d.label)) || list.find(d => d.groupId && d.groupId === on.groupId))?.deviceId || current;
  select.replaceChildren(...list.map((d, i) => Object.assign(document.createElement('option'), { value: d.deviceId, textContent: d.label || (kind === 'videoinput' ? t('camFallback', i + 1) : t('micFallback', i + 1)), selected: d.deviceId === current })));
  select.hidden = !list.length;
}
// 插上、拔掉设备：正在用的没了就换到还接着的，上次选的又接上了就换回它，框里跟着变；录着的不动
navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  if (busy() || opening || !media) return;
  const ids = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).map(d => d.deviceId);
  if (busy() || opening || !media) return;
  const at = track => track?.getSettings().deviceId, [a] = media.getAudioTracks(), [v] = media.getVideoTracks(), back = (key, track) => { const want = localStorage.getItem(key); return want && ids.includes(want) && at(track) !== want; };
  if (media.getTracks().some(x => x.readyState === 'ended') || back('recorder-mic', a) || (v && back('recorder-camera', v))) return void reopenMedia();
  await fill('audioinput', $('mic'), at(a)); if (v) await fill('videoinput', $('camera'), at(v));
});
let camFailed = false;
async function openMedia() {
  if (busy() || document.hidden || window.__cupcatAsleep) return;
  if (opening) return opening;
  opening = (async () => {
    if (media) { media.getTracks().forEach(tr => tr.stop()); media = null; }
    const cam = localStorage.getItem('recorder-camera'), mic = localStorage.getItem('recorder-mic');
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { ...audioWanted, ...(mic ? { deviceId: { ideal: mic } } : {}) },
        video: camOn ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 }, ...(cam ? { deviceId: { ideal: cam } } : {}) } : false,
      });
      // 拿到的是虚拟摄像头（多半是排在第一个的 OBS），换成第一个真摄像头再开一次
      const got = media.getVideoTracks()[0];
      if (got && VIRTUAL.test(got.label)) {
        const real = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'videoinput' && d.label && !VIRTUAL.test(d.label));
        media.getTracks().forEach(tr => tr.stop()); media = null;
        if (!real) throw Object.assign(new Error(t('errNoCam')), { name: 'NotFoundError' });
        store('recorder-camera', real.deviceId);
        media = await navigator.mediaDevices.getUserMedia({ audio: { ...audioWanted, ...(mic ? { deviceId: { ideal: mic } } : {}) }, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 }, deviceId: { exact: real.deviceId } } });
      }
      camFailed = camOn && !media.getVideoTracks().length;
      $('preview').srcObject = camOn ? media : null; await listen(media); error(null);
      await fill('audioinput', $('mic'), media.getAudioTracks()[0]?.getSettings().deviceId, 'recorder-mic');
      if (camOn) {
        const vt = media.getVideoTracks()[0];
        await fill('videoinput', $('camera'), vt?.getSettings().deviceId, 'recorder-camera');
        loadFrame(vt?.label || vt?.getSettings().deviceId || 'default');
      }
    } catch (e) {
      if (media) { media.getTracks().forEach(tr => tr.stop()); media = null; }
      $('preview').srcObject = null;
      camFailed = camOn;
      let notFound = camOn ? 'errNoCam' : 'errNoMic';
      if (e.name === 'NotFoundError' && camOn) {
        const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const hasMic = devs.some(d => d.kind === 'audioinput');
        const hasCam = devs.some(d => d.kind === 'videoinput' && !VIRTUAL.test(d.label));
        if (!hasMic && hasCam) notFound = 'errNoMic';
      }
      const cam = camOn;
      error(() => (
        e.name === 'NotAllowedError' ? t('errPerm')
          : e.name === 'NotFoundError' ? t(notFound)
          : e.name === 'NotReadableError' ? t('errInUse')
          : (lang === 'zh' && /[\u4e00-\u9fff]/.test(e.message || '')) ? e.message
          : (cam ? t('errOpenCamMic') : t('errOpenMic'))
      ));
    }
    paint();
  })().finally(() => { opening = null; if (window.__cupcatAsleep || document.hidden) closeMedia(); });
  return opening;
}
// 摄像头旋转（0/90/180/270°）与构图（缩放、拖拽平移）：按摄像头名记住，预览与录制共用同一套几何计算（预览不镜像，框里看到的就是录下来的，拍屏幕、拍字都是正的）
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finder = $('stage').querySelector('.finder');
let camKey = 'default', frame = { rot: 0, zoom: 1, panX: 0, panY: 0 };
function readFrames() { try { const j = JSON.parse(localStorage.getItem('recorder-cam-frames') || '{}'); return j && typeof j === 'object' ? j : {}; } catch { return {}; } }
function normFrame(f) {
  const r = Number(f?.rot) || 0, rot = [0, 90, 180, 270].includes(r) ? r : 0;
  const zoom = clamp(Math.round((Number(f?.zoom) || 1) * 20) / 20, 1, 3);
  return { rot, zoom, panX: clamp(Number(f?.panX) || 0, -1, 1), panY: clamp(Number(f?.panY) || 0, -1, 1) };
}
function loadFrame(key) { camKey = key || 'default'; frame = normFrame(readFrames()[camKey]); applyFrame(); }
function saveFrame() { const map = readFrames(); map[camKey] = { ...frame }; store('recorder-cam-frames', JSON.stringify(map)); }
function frameLayout(vw, vh, W, H, f = frame) {
  const turn = f.rot % 180 !== 0, rw = turn ? vh : vw, rh = turn ? vw : vh;
  const scale = Math.max(W / rw, H / rh) * f.zoom;
  const maxX = Math.max(0, (rw * scale - W) / 2), maxY = Math.max(0, (rh * scale - H) / 2);
  return { w: vw * scale, h: vh * scale, dx: f.panX * maxX, dy: f.panY * maxY, maxX, maxY };
}
function applyFrame() {
  const v = $('preview'), vw = v.videoWidth, vh = v.videoHeight, r = finder.getBoundingClientRect(), W = r.width, H = r.height;
  $('rotate').textContent = frame.rot ? t('rotateDeg', frame.rot) : t('rotate');
  $('rotate').setAttribute('aria-pressed', String(frame.rot !== 0));
  $('cam-zoom').value = String(frame.zoom);
  $('cam-zoom-val').textContent = frame.zoom.toFixed(1) + '×';
  if (!camOn || !media || !vw || !vh || !W || !H) {
    const dirty = frame.rot !== 0 || frame.zoom !== 1 || Math.abs(frame.panX) > 0.001 || Math.abs(frame.panY) > 0.001;
    $('frame-reset').hidden = !camOn || !dirty;
    finder.classList.remove('framed', 'pannable');
    v.style.width = ''; v.style.height = ''; v.style.transform = '';
    return;
  }
  const L = frameLayout(vw, vh, W, H, frame);
  const dirty = frame.rot !== 0 || frame.zoom !== 1 || (L.maxX > 0.5 && Math.abs(frame.panX) > 0.001) || (L.maxY > 0.5 && Math.abs(frame.panY) > 0.001);
  $('frame-reset').hidden = !camOn || !dirty;
  finder.classList.add('framed');
  finder.classList.toggle('pannable', !busy() && (L.maxX > 0.5 || L.maxY > 0.5));
  v.style.width = L.w + 'px'; v.style.height = L.h + 'px';
  v.style.transform = `translate(-50%, -50%) translate(${L.dx}px, ${L.dy}px) rotate(${frame.rot}deg)`;
}
function paint() {
  const b = busy();
  // 摄像头关着、或者开不起来（没权限、没找到）：不留黑框，取景框缩成底下一条
  $('stage').className = 'stage ' + shape + (camOn && !camFailed ? '' : ' cam-off');
  $('shape-wide').setAttribute('aria-checked', String(shape === 'wide')); $('shape-tall').setAttribute('aria-checked', String(shape === 'tall'));
  $('cam').setAttribute('aria-pressed', String(camOn)); $('cam').textContent = t('cam');
  $('finder-off').hidden = camOn && !!media; $('camera').hidden = !camOn || !$('camera').options.length;
  $('rotate').hidden = !camOn; $('zoom-ctl').hidden = !camOn;
  for (const id of ['shape-wide', 'shape-tall', 'cam', 'camera', 'mic', 'rotate', 'cam-zoom', 'frame-reset']) $(id).disabled = b;
  if (!b) $('start').textContent = camOn ? t('startVideo') : t('startAudio');
  $('start').disabled = b || !media;
  applyFrame();
}
// 正在开着的时候又换了设备、开关：等这次开完，照新选的再开一次
const reopenMedia = () => (opening || Promise.resolve()).then(openMedia);
$('shape-wide').onclick = () => { if (busy()) return; shape = 'wide'; store('recorder-shape', shape); paint(); };
$('shape-tall').onclick = () => { if (busy()) return; shape = 'tall'; store('recorder-shape', shape); paint(); };
$('cam').onclick = () => { if (busy()) return; camOn = !camOn; store('recorder-cam', camOn ? 'on' : 'off'); void reopenMedia(); };
$('camera').onchange = () => { if (busy()) return; store('recorder-camera', $('camera').value); void reopenMedia(); };
$('mic').onchange = () => { if (busy()) return; store('recorder-mic', $('mic').value); void reopenMedia(); };
// 转完的画面是横是竖，取景框（也就是录出来的画幅）就是横是竖，整个画面都在框里，不被裁掉一大半
function fitShape() {
  const v = $('preview'), turned = frame.rot % 180 !== 0;
  if (v.videoWidth && v.videoHeight) { shape = (v.videoWidth >= v.videoHeight) !== turned ? 'wide' : 'tall'; store('recorder-shape', shape); }
}
$('rotate').onclick = () => { if (busy() || !camOn) return; frame.rot = (frame.rot + 90) % 360; frame.panX = 0; frame.panY = 0; saveFrame(); fitShape(); paint(); };
$('cam-zoom').addEventListener('input', e => { if (busy() || !camOn) return; frame.zoom = clamp(Number(e.target.value) || 1, 1, 3); saveFrame(); applyFrame(); });
$('frame-reset').onclick = () => { if (busy() || !camOn) return; const turned = frame.rot % 180 !== 0; frame = { rot: 0, zoom: 1, panX: 0, panY: 0 }; saveFrame(); if (turned) fitShape(); paint(); };
let drag = null;
finder.addEventListener('pointerdown', e => {
  if (busy() || !camOn || !media || e.button !== 0 || e.target.closest('button, input, select, a, .shutter')) return;
  const v = $('preview'), r = finder.getBoundingClientRect();
  if (!v.videoWidth || !v.videoHeight) return;
  const L = frameLayout(v.videoWidth, v.videoHeight, r.width, r.height, frame);
  if (L.maxX <= 0.5 && L.maxY <= 0.5) return;
  e.preventDefault();
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, panX: frame.panX, panY: frame.panY, maxX: L.maxX, maxY: L.maxY };
  finder.setPointerCapture(e.pointerId); finder.classList.add('panning');
});
finder.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  // 画面跟着手走：往右拖，画面往右挪
  if (drag.maxX > 0.5) frame.panX = clamp(drag.panX + (e.clientX - drag.x) / drag.maxX, -1, 1);
  if (drag.maxY > 0.5) frame.panY = clamp(drag.panY + (e.clientY - drag.y) / drag.maxY, -1, 1);
  applyFrame();
});
const endDrag = () => { if (!drag) return; drag = null; finder.classList.remove('panning'); saveFrame(); };
finder.addEventListener('pointerup', endDrag); finder.addEventListener('pointercancel', endDrag);
finder.addEventListener('dblclick', e => {
  if (busy() || !camOn || e.target.closest('button, input, select, a, .shutter')) return;
  frame.zoom = 1; frame.panX = 0; frame.panY = 0; saveFrame(); applyFrame();
});
let wheelZoom = 1;   // 没取整的缩放量：触控板一下只动一点，取整后攒不起来
finder.addEventListener('wheel', e => {
  if (!e.ctrlKey || busy() || !camOn) return;
  e.preventDefault();
  if (Math.abs(wheelZoom - frame.zoom) > .03) wheelZoom = frame.zoom;
  wheelZoom = clamp(wheelZoom * Math.exp(-e.deltaY / 100), 1, 3); frame.zoom = Math.round(wheelZoom * 20) / 20; saveFrame(); applyFrame();
}, { passive: false });
$('preview').addEventListener('loadedmetadata', applyFrame);
$('preview').addEventListener('resize', applyFrame);
new ResizeObserver(applyFrame).observe(finder);
document.addEventListener('visibilitychange', () => { if (document.hidden) closeMedia(); else void openMedia(); });

// 需要裁竖版、旋转或缩放构图时走画布流，把当前取景框里的画面原样画进目标画布（不镜像，和观众看到的一样）
const needsCanvas = () => shape === 'tall' || frame.rot !== 0 || frame.zoom !== 1 || Math.abs(frame.panX) > 0.001 || Math.abs(frame.panY) > 0.001;
function framedStream() {
  const v = $('preview'), c = document.createElement('canvas');
  c.width = shape === 'tall' ? 1080 : 1920; c.height = shape === 'tall' ? 1920 : 1080;
  const g = c.getContext('2d'), snap = { ...frame }; let on = true;
  const draw = () => {
    if (!on) return;
    const vw = v.videoWidth, vh = v.videoHeight;
    if (vw && vh) {
      const L = frameLayout(vw, vh, c.width, c.height, snap);
      g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
      g.save();
      g.translate(c.width / 2 + L.dx, c.height / 2 + L.dy);
      if (snap.rot) g.rotate(snap.rot * Math.PI / 180);
      g.drawImage(v, -L.w / 2, -L.h / 2, L.w, L.h);
      g.restore();
    }
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(draw); else setTimeout(draw, 33);
  };
  draw();
  const out = c.captureStream(30); for (const tr of media.getAudioTracks()) out.addTrack(tr);
  return { stream: out, stop: () => { on = false; out.getVideoTracks().forEach(tr => tr.stop()); } };
}
// 告诉外壳正在录：切走时别停画（竖版录像靠页面合成画面）
const working = on => { try { if (window.top !== window) window.top.postMessage({ catbox: 'working', on }, '*'); } catch { /* 不在外壳里 */ } };
function release({ keepWorking = false } = {}) {
  if (!keepWorking) working(false);
  clearInterval(timer); document.body.classList.remove('recording'); lockPrompt(false);
  tall?.stop(); tall = null; stream = null;
}

// 提词：作品里的 文案.txt / 口播稿.txt，放在取景框旁边（横版在下面、竖版在右边）。没在录时就在这里写稿、改稿，停手就存回那个文件；
// 开录后锁住不让改。从不自己滚，只用滚轮、触控板手动拨。字号：顶部滑杆、触控板捏合，或 ⌘＋／⌘－（⌘0 回默认），记在本机。
const FONT_DEFAULT = 30;
let fontPx = Math.max(16, Math.min(96, Number(localStorage.getItem('recorder-prompt-size')) || FONT_DEFAULT));
function promptSize(px) {
  const box = $('prompter'), at = box.scrollHeight > box.clientHeight ? box.scrollTop / (box.scrollHeight - box.clientHeight) : 0;
  fontPx = Math.round(Math.max(16, Math.min(96, px))); $('prompt-text').style.fontSize = fontPx + 'px'; store('recorder-prompt-size', String(fontPx));
  const slider = $('prompt-size'), val = $('prompt-size-val');
  if (slider) slider.value = String(fontPx);
  if (val) val.textContent = String(fontPx);
  fitPrompt(); box.scrollTop = at * (box.scrollHeight - box.clientHeight);
}
$('prompt-size')?.addEventListener('input', e => promptSize(Number(e.target.value)));
$('prompter').addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); promptSize(fontPx * Math.exp(-e.deltaY / 100)); }, { passive: false });
window.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const d = e.key === '=' || e.key === '+' ? 2 : e.key === '-' || e.key === '_' ? -2 : e.key === '0' ? 0 : null;
  if (d === null) return;
  e.preventDefault(); promptSize(d ? fontPx + d : FONT_DEFAULT);
});
// 文本框跟着字长高，滚的是外面那一层
function fitPrompt() { const ta = $('prompt-text'), box = $('prompter'), top = box.scrollTop; ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; box.scrollTop = top; }
let scriptPartial = false;
function lockPrompt(on) { $('prompt-text').readOnly = on || scriptPartial || !scriptReady; if (on) $('prompt-text').blur(); }
let scriptFrom = '', scriptSaved = '', scriptEdits = 0, scriptTimer = 0, scriptSeq = 0, scriptSends = 0, scriptBase = '', scriptSaving = Promise.resolve();
const scriptBy = crypto.randomUUID();
const scriptDirty = () => $('prompt-text').value !== scriptSaved;
// 稿子框上面那一条：没读到（给重试，读到之前不让写，免得一写就把原稿盖掉）、在别处改过（选用哪份）
function scriptBar() {
  const bar = $('script-bar'), button = (key, on) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'text-button'; b.textContent = t(key); b.onclick = on; return b; };
  bar.hidden = !scriptFailed && !clash;
  if (bar.hidden) return bar.replaceChildren();
  const say = document.createElement('span'); say.textContent = t(clash ? 'scriptClash' : 'scriptFail');
  bar.replaceChildren(say, ...(clash ? [
    button('scriptTheirs', () => { const got = clash; clash = null; takeScript(got.text, got.rev, got.from); scriptBar(); }),
    button('scriptMine', () => { scriptBase = clash.rev; clash = null; scriptBar(); void saveScript(); }),
  ] : [button('scriptRetry', () => { scriptFailed = false; scriptBar(); $('prompter').classList.add('loading'); void loadScript(); })]));
}
function takeScript(text, rev, from) { scriptSaved = text; scriptBase = rev; scriptFrom = from; $('prompt-text').value = text; fitPrompt(); }
async function loadScript() {
  const edits = scriptEdits, sends = scriptSends, got = await api('/api/script').catch(() => null);
  $('prompter').classList.remove('loading');
  // 读的时候有人在改、在存，读回来的可能是旧的，不要
  scriptFailed = !got && !scriptReady;
  if (!got) { scriptBar(); lockPrompt(!!activeSession); return; }
  if (clash || edits !== scriptEdits || sends !== scriptSends || scriptDirty()) return;
  scriptReady = true; scriptBar();
  takeScript(got.text || '', got.rev || '', got.from || ''); scriptPartial = !!got.partial; lockPrompt(!!activeSession); fitPrompt(); $('prompter').scrollTop = 0;
}
// 发一次；稿子在别处改过的服务不收，留着自己写的让用户选
async function sendScript(text, keepalive = false) {
  scriptSends++;
  try {
    return await api('/api/script', { method: 'POST', keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, from: scriptFrom, base: scriptBase, by: scriptBy, seq: ++scriptSeq }) });
  } catch (e) {
    if (e.status !== 409 || !e.data?.conflict) throw e;
    clash = e.data; scriptBar();
    return null;
  }
}
// 排着存：轮到时跟上次存的一样就不发
function saveScript(keepalive = false) {
  clearTimeout(scriptTimer);
  scriptSaving = scriptSaving.then(async () => {
    const text = $('prompt-text').value; if (text === scriptSaved || !scriptReady || clash) return;
    const got = await sendScript(text, keepalive).catch(() => null);
    if (got) { scriptSaved = text; scriptBase = got.rev; scriptFrom = got.from; error(null); } else if (!clash) error(() => t('errScriptSave'));
  });
  return scriptSaving;
}
$('prompt-text').addEventListener('input', () => { scriptEdits++; fitPrompt(); clearTimeout(scriptTimer); scriptTimer = setTimeout(saveScript, 600); });
// 页面要关了：不排队，直接发（带 keepalive，浏览器只许 64KB 以内；更长的靠停手就存和关窗口前的存）
window.addEventListener('pagehide', () => { working(false); const text = $('prompt-text').value; if (scriptReady && !clash && scriptDirty() && new Blob([text]).size < 60000) void sendScript(text, true).catch(() => {}); });
// 回 false＝稿子没存上，自媒体就不关这个标签（红字留在上面）
window.cupcatSleep = () => { closeMedia(); return saveScript().then(() => { closeMedia(); return !scriptDirty(); }); };
window.cupcatWake = () => { void openMedia(); if (!activeSession && !pendingFinish && document.activeElement !== $('prompt-text')) loadScript(); };
new ResizeObserver(fitPrompt).observe($('prompter'));
promptSize(fontPx);
function pump(id) {
  if (pumping.has(id)) return pumping.get(id);
  const work = (async () => {
    let chunk;
    while ((chunk = await firstChunk(id))) {
      await api('/api/sessions/' + id + '/chunks/' + chunk.index, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: chunk.blob });
      await stored('readwrite', storeObj => storeObj.delete(chunk.key));
      if (id === activeSession?.id) setStorage('storageContinuous');
    }
  })();
  pumping.set(id, work);
  work.finally(() => { if (pumping.get(id) === work) pumping.delete(id); }).catch(() => {}); return work;
}
// 一块写进浏览器缓存：写不进（配额满）就先把前面的传走腾地方、隔一会儿再写，这一块留在内存里不丢；
// 一直不行就停下录音，后面的块也不再存——中间缺一块，前后都接不上、整条都存不了
async function keepChunk(id, index, blob) {
  if (writeFailed) return;
  for (let n = 0; ; n++) {
    try { await stored('readwrite', storeObj => storeObj.put({ key: id + ':' + String(index).padStart(10, '0'), session: id, index, blob })); return; } catch (e) {
      setStorage('storageCached');
      if (n >= (recorder?.state === 'inactive' ? 5 : 60)) {
        writeFailed = e;
        error(() => t('errChunkSave', said(e)));
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        return;
      }
      await pump(id).catch(() => {});
      await new Promise(r => setTimeout(r, 500));
    }
  }
}
function drawMeter() {
  const canvas = $('meter'), c = canvas.getContext('2d'), values = new Uint8Array(analyser.fftSize);
  // 一根音量条：麦克风有多响就亮多长（录着的时候是红的），不录也亮，开录前能先试麦
  analyser.getByteTimeDomainData(values); c.clearRect(0, 0, canvas.width, canvas.height);
  let sum = 0; for (const v of values) sum += ((v - 128) / 128) ** 2;
  const level = Math.min(1, Math.sqrt(sum / values.length) * 4);
  c.fillStyle = 'rgba(255,255,255,.28)'; c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = recorder?.state === 'recording' ? color('--rec') : color('--honey'); c.fillRect(0, 0, canvas.width * level, canvas.height);
  animation = requestAnimationFrame(drawMeter);
}
function waveform(canvas, peaks, fraction) {
  const box = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
  const c = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  const max = Math.max(.02, ...peaks.filter((_, i) => i % Math.max(1, Math.floor(peaks.length / 10000)) === 0));
  const bars = Math.max(1, Math.floor(box.width / 3)), cursor = Math.max(0, Math.min(1, fraction)) * w;
  for (let i = 0; i < bars; i++) {
    const from = Math.floor(i / bars * peaks.length), to = Math.max(from + 1, Math.floor((i + 1) / bars * peaks.length));
    let value = 0; for (let j = from; j < to; j++) value = Math.max(value, peaks[j] || 0);
    const height = Math.max(2 * dpr, value / max * h * .82), x = i / bars * w;
    c.fillStyle = x <= cursor && fraction > 0 ? color('--honey') : color('--edge'); c.fillRect(x, (h - height) / 2, Math.max(dpr, w / bars - dpr), height);
  }
  c.fillStyle = color('--ink'); c.fillRect(Math.min(w - 2 * dpr, cursor), 0, 2 * dpr, h);
}
function player(take) {
  const item = document.createElement('article'); item.className = 'take'; item.dataset.id = take.id;
  const heading = document.createElement('div'); heading.className = 'take-heading';
  const title = document.createElement('h3'); title.setAttribute('translate', 'no'); title.textContent = take.name; title.title = take.name;
  const remove = document.createElement('button'); remove.textContent = t('del'); remove.className = 'text-button danger'; remove.setAttribute('aria-label', t('delAria', take.name));
  const rowError = document.createElement('p'); rowError.className = 'row-error'; rowError.setAttribute('role', 'alert'); rowError.hidden = true; let rowSay = null;
  heading.append(title, remove);
  const audio = document.createElement(take.video ? 'video' : 'audio'); audio.preload = 'metadata'; if (take.video) { audio.className = 'take-video'; audio.playsInline = true; } audio.src = 'audio/' + take.id;
  const canvas = document.createElement('canvas'); canvas.className = 'waveform'; canvas.setAttribute('aria-label', t('waveformAria', take.name));
  const seek = document.createElement('input'); seek.type = 'range'; seek.min = '0'; seek.max = String(take.duration); seek.step = '.01'; seek.value = '0'; seek.setAttribute('aria-label', t('progressAria', take.name));
  const controls = document.createElement('div'); controls.className = 'play-controls';
  const play = document.createElement('button'); play.textContent = t('play'); play.className = 'play'; play.setAttribute('aria-label', t('playAria', take.name));
  const time = document.createElement('span'); time.className = 'play-time';
  const download = document.createElement('a'); download.dataset.i18n = 'download'; download.textContent = t('download'); download.href = 'audio/' + take.id + '?download'; download.download = take.name;
  controls.append(play, time, download); item.append(heading, rowError, ...(take.video ? [audio] : []), canvas, seek, controls, ...(take.video ? [] : [audio]));
  let frameId, dragging = false, pendingSeek = null, deleting = false;
  const update = () => {
    if (!dragging) seek.value = String(Math.min(take.duration, audio.currentTime));
    const position = Number(seek.value); time.textContent = format(position) + ' / ' + format(take.duration);
    seek.setAttribute('aria-valuetext', t('progressValue', format(position), format(take.duration)));
    waveform(canvas, take.peaks, position / take.duration);
  };
  const refreshLang = () => {
    if (rowSay) rowError.textContent = rowSay();
    remove.textContent = deleting ? t('deleting') : t('del');
    remove.setAttribute('aria-label', t('delAria', take.name));
    canvas.setAttribute('aria-label', t('waveformAria', take.name));
    seek.setAttribute('aria-label', t('progressAria', take.name));
    const playing = !audio.paused;
    play.textContent = playing ? t('pause') : t('play');
    play.setAttribute('aria-label', playing ? t('pauseAria', take.name) : t('playAria', take.name));
    download.textContent = t('download');
    update();
  };
  const animate = () => { update(); if (!audio.paused) frameId = requestAnimationFrame(animate); };
  const seekTo = position => { const value = Math.max(0, Math.min(take.duration, position)); if (audio.readyState) audio.currentTime = value; else pendingSeek = value; seek.value = String(value); update(); };
  play.onclick = async () => {
    try { if (audio.paused) { for (const other of players) if (other.audio !== audio) other.audio.pause(); await audio.play(); } else audio.pause(); }
    catch { error(() => t('errPlay')); }
  };
  audio.onplay = () => { play.textContent = t('pause'); play.setAttribute('aria-label', t('pauseAria', take.name)); cancelAnimationFrame(frameId); animate(); };
  audio.onpause = () => { play.textContent = t('play'); play.setAttribute('aria-label', t('playAria', take.name)); cancelAnimationFrame(frameId); update(); };
  audio.ontimeupdate = update; audio.onended = () => { play.textContent = t('play'); cancelAnimationFrame(frameId); update(); };
  audio.onloadedmetadata = () => { if (pendingSeek !== null) { audio.currentTime = pendingSeek; pendingSeek = null; } update(); };
  seek.oninput = () => seekTo(Number(seek.value));
  canvas.onpointerdown = event => { dragging = true; canvas.setPointerCapture(event.pointerId); const rect = canvas.getBoundingClientRect(); seekTo((event.clientX - rect.left) / rect.width * take.duration); };
  canvas.onpointermove = event => { if (dragging) { const rect = canvas.getBoundingClientRect(); seekTo((event.clientX - rect.left) / rect.width * take.duration); } };
  canvas.onpointerup = canvas.onpointercancel = () => { dragging = false; update(); };
  const observer = new ResizeObserver(update); observer.observe(canvas);
  const handle = { audio, refreshLang, dispose: () => { audio.pause(); audio.src = ''; cancelAnimationFrame(frameId); observer.disconnect(); } }; players.add(handle);
  remove.onclick = async () => {
    deleting = true; remove.disabled = true; remove.textContent = t('deleting'); rowError.hidden = true; audio.pause();
    try { await api('/api/recordings/' + take.id, { method: 'DELETE' }); await loadLibrary(); setNotice('noticeDeleted'); }
    catch (e) { deleting = false; rowSay = () => t('errDelete', said(e)); rowError.textContent = rowSay(); rowError.hidden = false; remove.disabled = false; remove.textContent = t('del'); }
  };
  window.swipeDelete?.(item, remove, t('del'));   // 录音室进程还是旧的时取不到 swipe.js，列表照常显示
  requestAnimationFrame(update); return item;
}
async function loadLibrary() {
  const [saved, trash] = await Promise.all([api('/api/recordings', { timeout: 300000 }), api('/api/trash')]);
  for (const p of players) p.dispose(); players.clear(); $('list').replaceChildren(); $('trash-list').replaceChildren();
  savedCount = saved.recordings.length; libraryLoaded = true;
  $('empty').hidden = savedCount > 0; $('count').textContent = t('count', savedCount);
  for (const take of saved.recordings) $('list').append(player(take));
  $('trash').hidden = !trash.recordings.length;
  for (const take of trash.recordings) {
    const row = document.createElement('div'); row.className = 'deleted-row';
    const name = document.createElement('span'); name.setAttribute('translate', 'no'); name.textContent = take.name;
    const restore = document.createElement('button'); restore.dataset.i18n = 'restore'; restore.textContent = t('restore'); restore.className = 'text-button';
    restore.onclick = async () => { restore.disabled = true; try { await api('/api/trash/' + take.id + '/restore', { method: 'POST' }); await loadLibrary(); await loadDrafts(); setNotice('noticeRestored'); } catch (e) { error(() => said(e)); restore.disabled = false; } };
    row.append(name, restore); $('trash-list').append(row);
  }
}
async function loadDrafts() {
  const { sessions } = await api('/api/sessions'); $('draft-list').replaceChildren();
  const list = sessions.filter(s => s.id !== activeSession?.id); $('drafts').hidden = !list.length;
  for (const s of list) {
    const row = document.createElement('div'); row.className = 'draft-row';
    const title = document.createElement('p'); title.setAttribute('translate', 'no'); title.textContent = s.name;
    const save = document.createElement('button'); save.dataset.i18n = 'saveDraft'; save.textContent = t('saveDraft');
    const remove = document.createElement('button'); remove.dataset.i18n = 'deleteDraft'; remove.textContent = t('deleteDraft'); remove.className = 'text-button danger';
    save.onclick = async () => { save.disabled = true; try { await pump(s.id); await api('/api/sessions/' + s.id + '/finish', { method: 'POST', timeout: 300000 }); await loadLibrary(); await loadDrafts(); } catch (e) { error(() => said(e)); save.disabled = false; } };
    remove.onclick = async () => { remove.disabled = true; try { await api('/api/sessions/' + s.id, { method: 'DELETE' }); await loadDrafts(); await loadLibrary(); } catch (e) { error(() => said(e)); remove.disabled = false; } };
    row.append(title, save, remove); $('draft-list').append(row);
  }
}
async function finish() {
  $('retry').hidden = true; setStatus('statusSaving');
  try {
    await writes;
    if (writeFailed) throw Object.assign(new Error(t('errChunkSave', writeFailed.message)), { status: 422 });
    await pump(activeSession.id); await api('/api/sessions/' + activeSession.id + '/finish', { method: 'POST', timeout: 300000 });
    activeSession = null; pendingFinish = false; $('start').disabled = false; setStatus('statusSaved'); setStorage(''); error(null); paint();
    try { await loadLibrary(); await loadDrafts(); } catch (e) { error(() => t('errSavedListFail', said(e))); }
  } catch (e) {
    // 这一条本身存不了（没录到能放的声音这类），重试也没用：放回「没存完的」里能删能再存，接着能录下一条
    if (e.status === 422) {
      activeSession = null; pendingFinish = false; setStatus('statusReady'); setStorage(''); error(() => said(e)); paint();
      await loadDrafts().catch(() => {});
      return;
    }
    error(() => t('errSaveIncomplete', said(e))); setStatus('statusWaitingSave'); $('retry').hidden = false;
  }
}
$('start').onclick = async () => {
  if (busy() || !media) return;
  error(null); setNotice('');
  const video = camOn && media.getVideoTracks().length > 0;
  $('start').disabled = true; setStatus(video ? 'statusPrepVideo' : 'statusPrepAudio');
  try {
    if (!window.MediaRecorder) throw fail(() => t('errNoRecorder'));
    if (video && needsCanvas()) { tall = framedStream(); stream = tall.stream; }
    else stream = video ? media : new MediaStream(media.getAudioTracks());
    const kinds = video ? ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'] : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mime = kinds.find(k => MediaRecorder.isTypeSupported(k));
    if (!mime) throw fail(() => t('errNoMime'));
    activeSession = await api('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mime }) });
    recorder = new MediaRecorder(stream, video ? { mimeType: mime, audioBitsPerSecond: 192000, videoBitsPerSecond: 8000000 } : { mimeType: mime, audioBitsPerSecond: 192000 });
    nextIndex = 0; writes = Promise.resolve(); writeFailed = null; elapsed = 0;
    for (const p of players) p.audio.pause();
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      const id = activeSession.id;
      for (let offset = 0; offset < event.data.size; offset += 8 * 1024 * 1024) {
        const blob = event.data.slice(offset, offset + 8 * 1024 * 1024), index = nextIndex++;
        writes = writes.then(() => keepChunk(id, index, blob));
      }
      writes.then(() => pump(id)).catch(e => { setStorage('storageCached'); error(() => t('errChunkSave', said(e))); });
    };
    let stopped = false;
    const handleStop = async () => {
      if (stopped) return;
      stopped = true;
      if (activeAt) { elapsed += performance.now() - activeAt; activeAt = 0; }
      clock();
      release({ keepWorking: true });
      $('pause').disabled = true; $('stop').disabled = true; pendingFinish = true;
      try {
        await finish();
      } finally {
        working(false);
        paint();
        if (document.hidden) closeMedia();
      }
    };
    recorder.onstop = handleStop;
    recorder.onerror = () => {
      error(() => t('errRecInterrupted'));
      if (recorder?.state === 'inactive') void handleStop();
      else setTimeout(() => { if (!stopped && (!recorder || recorder.state === 'inactive')) void handleStop(); }, 500);
    };
    const audioTrack = media.getAudioTracks()[0];
    if (audioTrack) audioTrack.onended = () => { if (recorder && recorder.state !== 'inactive') recorder.stop(); };
    const videoTrack = video ? media.getVideoTracks()[0] : null;
    if (videoTrack) videoTrack.onended = () => { if (recorder && recorder.state !== 'inactive') error(() => t('errCamLost')); };
    recorder.start(1000); activeAt = performance.now();
    timer = setInterval(() => { clock(); if (activeSession) pump(activeSession.id).catch(() => {}); }, 500);
    paint(); lockPrompt(true);
    setStatus(video ? 'statusRecVideo' : 'statusRecAudio'); setStorage(''); $('pause').textContent = t('pause'); $('pause').disabled = false; $('stop').disabled = false; document.body.classList.add('recording'); working(true);
  } catch (e) {
    release(); setStatus('statusNotStarted'); error(() => said(e));
    if (activeSession) { await api('/api/sessions/' + activeSession.id, { method: 'DELETE' }).catch(() => {}); activeSession = null; }
    paint();
  }
};
$('pause').onclick = () => {
  if (!recorder || recorder.state === 'inactive') return;
  if (recorder.state === 'recording') { recorder.pause(); elapsed += performance.now() - activeAt; activeAt = 0; $('pause').textContent = t('resume'); setStatus('statusPaused'); document.body.classList.remove('recording'); working(false); }
  else if (recorder.state === 'paused') { recorder.resume(); activeAt = performance.now(); $('pause').textContent = t('pause'); setStatus(recorder.stream.getVideoTracks().length ? 'statusRecVideo' : 'statusRecAudio'); document.body.classList.add('recording'); working(true); } clock();
};
$('stop').onclick = () => { if (!recorder || recorder.state === 'inactive') return; $('stop').disabled = true; $('pause').disabled = true; recorder.stop(); };
$('retry').onclick = finish;
window.addEventListener('beforeunload', event => { if (activeSession || pendingFinish) { event.preventDefault(); event.returnValue = ''; } });
applyLangText();
try { const projectContext = await api('/api/context'); projectIdentity = encodeURIComponent(projectContext.projectDir); $('project').textContent = projectContext.project; await Promise.all([loadLibrary(), loadDrafts(), loadScript()]); }
catch {
  // 读失败不画成「0 条」：收掉转圈，说一句没连上
  error(() => t('errLoad')); $('prompter').classList.remove('loading');
  if (!scriptReady) { scriptFailed = true; scriptBar(); lockPrompt(false); }
  if (!libraryLoaded) $('list').replaceChildren();
}
history.replaceState(null, '', location.pathname);
paint(); void openMedia();
notifyStudio();
