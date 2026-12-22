// 手机端纯录音页（/edit/cut/recorder 手机访问时）：只录音频、不申请摄像头，录完上传到本项目的 sources/（服务端自动转为 m4a），提词稿占满中间、能看能改（停手自动存回这个视频的文案），录音的几样在最下面一条，录好的在「已录音频」页签里试听。
const $ = i => document.getElementById(i);
const BASE = (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
const here = new URLSearchParams(location.search);
const id = here.get('id') || '';
const projectName = id.startsWith('p:') ? id.slice(2) : id;
const withBase = u => (typeof u === 'string' && u.startsWith('/') && !u.startsWith('/svc/') ? BASE + u : u);

const LANG_KEY = 'catbox.lang';
const I18N = {
  zh: {
    pageTitle: '录音',
    floatBtn: '浮窗提词',
    titleProject: n => `${n} · 录音`,
    deckLabel: '纯录音',
    meterLabel: '音量',
    ready: '准备好了',
    uploading: '正在上传…',
    saved: '已保存',
    uploadFailed: '上传失败',
    uploadCancelled: '已取消上传',
    uploadAgain: '重新上传',
    cancel: '取消',
    uploadStalled: '一直没有进度，停下了',
    uploadStatus: code => `上传失败（${code}）`,
    offlineUpload: '连不上电脑，没传上去',
    micDenied: '麦克风权限被拒绝，请在手机系统或浏览器里允许麦克风，或点「选音频文件」。',
    micOpenFail: '打不开麦克风，可点「选音频文件」上传。',
    recInterrupted: '录音中断，正在保存已录部分',
    startRec: '开始录音',
    stopSave: '结束并保存',
    recording: '正在录音',
    pause: '暂停',
    resume: '继续',
    paused: '已暂停',
    pickFile: '选音频文件',
    noAudio: '没录到声音',
    noProject: '没打开哪个视频，录了存不下，请从视频项目里进来',
    scriptLabel: '提词稿',
    fontLabel: '字号',
    fontAria: '提词字号',
    scriptPlaceholder: '在这里写或贴上要念的稿子，自动存进这个视频的文案',
    scriptSaving: '正在存…',
    scriptSaved: '已存',
    scriptSaveFail: '没存上，改一下会再试',
    scriptLocked: '录音时不能改',
    scriptPartial: '稿子太长，只能看',
    scriptFail: '没连上',
    scriptRetry: '重试',
    scriptClash: '这份稿子刚在别处改过',
    scriptTheirs: '用改过的',
    scriptMine: '留我写的',
    takesHeading: '已录音频',
    listLoadFail: '暂时读不到音频列表',
    noTakes: '还没有录音',
    offline: '连不上电脑',
  },
  en: {
    pageTitle: 'Record',
    floatBtn: 'Float prompter',
    titleProject: n => `${n} · Record`,
    deckLabel: 'Audio recording',
    meterLabel: 'Volume',
    ready: 'Ready',
    uploading: 'Uploading…',
    saved: 'Saved',
    uploadFailed: 'Upload failed',
    uploadCancelled: 'Upload cancelled',
    uploadAgain: 'Upload again',
    cancel: 'Cancel',
    uploadStalled: 'No progress, so the upload stopped.',
    uploadStatus: code => `Upload failed (${code})`,
    offlineUpload: 'Cannot reach computer. Upload failed.',
    micDenied: 'Microphone permission denied. Allow microphone access in system or browser settings, or tap "Choose audio file".',
    micOpenFail: 'Could not open microphone. Tap "Choose audio file" to upload.',
    recInterrupted: 'Recording interrupted; saving recorded part.',
    startRec: 'Start recording',
    stopSave: 'Stop & save',
    recording: 'Recording',
    pause: 'Pause',
    resume: 'Resume',
    paused: 'Paused',
    pickFile: 'Choose audio file',
    noAudio: 'No audio recorded',
    noProject: 'No video is open, so a recording can’t be saved. Open this from a video project.',
    scriptLabel: 'Script',
    fontLabel: 'Size',
    fontAria: 'Script font size',
    scriptPlaceholder: 'Write or paste the script here; it saves to this video automatically',
    scriptSaving: 'Saving…',
    scriptSaved: 'Saved',
    scriptSaveFail: 'Not saved; edit again to retry',
    scriptLocked: 'Locked while recording',
    scriptPartial: 'Too long to edit; read only',
    scriptFail: 'Not connected',
    scriptRetry: 'Retry',
    scriptClash: 'This script was just changed elsewhere',
    scriptTheirs: 'Use that version',
    scriptMine: 'Keep mine',
    takesHeading: 'Recordings',
    listLoadFail: 'Unable to load recordings',
    noTakes: 'No recordings yet',
    offline: 'Cannot reach computer',
  },
};

let lang = (() => {
  const q = here.get('lang');
  if (q === 'en' || q === 'zh') { try { localStorage.setItem(LANG_KEY, q); } catch {} return q; }
  try { const s = localStorage.getItem(LANG_KEY); if (s === 'en' || s === 'zh') return s; } catch {}
  return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
})();
const t = (key, ...args) => {
  const v = I18N[lang]?.[key] ?? I18N.zh[key];
  return typeof v === 'function' ? v(...args) : v;
};

const AUDIO_EXT = /\.(m4a|mp3|wav|aac|ogg|opus|webm)$/i;
const pad = n => String(n).padStart(2, '0');
const fmtClock = sec => {
  const s = Math.max(0, Math.floor(sec || 0)), m = Math.floor(s / 60);
  return `${pad(m)}:${pad(s % 60)}`;
};
const fmtSize = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1e3))} KB`;
const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

let rec = null, stream = null, ctx = null, analyser = null, raf = 0, timer = 0;
let activeAt = 0, elapsed = 0, chunks = [], uploading = false;
let statusKey = 'ready';
let listStateKey = '';
let takeCount = 0;   // 已录几条：写在「已录音频」页签上
// 提词稿：读出来的是哪个文件（from，存回同一个）、太长只给了一段（partial，不让改）、改了没存（dirty）、第几次存（seq，旧的晚到不盖新的）
let scriptFrom = '', scriptPartial = false, scriptDirty = false, scriptSeq = 0, scriptTimer = 0, scriptNoteKey = '';   // 还在读：列表位置是页面里先放好的转圈

function setStatus(key, isRec = false) {
  statusKey = key;
  $('status').textContent = t(key);
  document.body.classList.toggle('recording', isRec);
  lockScript();
}
function setError(msg) {
  $('error').textContent = msg || '';
  $('error').hidden = !msg;
}
function applyLang() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = t('pageTitle');
  const titleEl = $('title');
  if (projectName) {
    titleEl.textContent = '';
    const nameSpan = document.createElement('span');
    nameSpan.setAttribute('translate', 'no');
    nameSpan.textContent = projectName;
    titleEl.append(nameSpan, ` · ${t('pageTitle')}`);
  } else {
    titleEl.textContent = t('pageTitle');
  }
  $('deck')?.setAttribute('aria-label', t('deckLabel'));
  $('meter')?.setAttribute('aria-label', t('meterLabel'));
  $('status').textContent = t(statusKey);
  const toggleLabel = rec ? t('stopSave') : t('startRec');
  $('toggle').setAttribute('aria-label', toggleLabel);
  $('toggle').textContent = toggleLabel;
  $('pause').textContent = rec?.state === 'paused' ? t('resume') : t('pause');
  $('pick').textContent = t('pickFile');
  $('up-retry').textContent = t('uploadAgain');
  $('up-cancel').textContent = t('cancel');
  $('float').textContent = t('floatBtn');
  $('script-body')?.setAttribute('placeholder', t('scriptPlaceholder'));
  $('script-body')?.setAttribute('aria-label', t('scriptLabel'));
  if ($('script-note')) noteScript(scriptNoteKey);
  if ($('font-label')) $('font-label').textContent = t('fontLabel');
  $('font')?.setAttribute('aria-label', t('fontAria'));
  $('tab-script').textContent = t('scriptLabel');
  $('tab-takes').textContent = takeCount ? `${t('takesHeading')} ${takeCount}` : t('takesHeading');
  if (listStateKey) {
    const empty = $('list').querySelector('p.empty');
    if (empty) empty.textContent = t(listStateKey);
  }
}
const TONE_VARS = {
  light: { '--bg': '#fff', '--ink': '#14151a', '--mute': '#7b7f8c', '--line': '#e7e8ec', '--wash': '#f4f5f7', '--honey': '#f5b92e', '--honey-ink': '#8a5600', '--rec': '#e5342b' },
  dark: { '--bg': '#16171c', '--ink': '#eceef3', '--mute': '#9a9cab', '--line': '#2a2c35', '--wash': '#22242c', '--honey': '#f5b92e', '--honey-ink': '#f5b92e', '--rec': '#ef4444' },
};
function applyTone(t) {
  const vars = TONE_VARS[t];
  if (!vars) return;
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(vars)) s.setProperty(k, v);
  s.colorScheme = t;
}
window.addEventListener('message', e => {
  if (e.data?.catbox === 'tone' && (e.data.tone === 'dark' || e.data.tone === 'light')) applyTone(e.data.tone);
  const l = e.data?.catbox === 'lang' && e.data.lang;
  if (l === 'en' || l === 'zh') {
    lang = l;
    try { localStorage.setItem(LANG_KEY, l); } catch {}
    applyLang();
  }
});
applyLang();

function tickClock() {
  $('time').textContent = fmtClock((elapsed + (activeAt ? performance.now() - activeAt : 0)) / 1000);
}
function clearMeter() {
  const c = $('meter'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
}
function drawMeter() {
  if (!analyser) return;
  const c = $('meter'), g = c.getContext('2d'), buf = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) sum += ((v - 128) / 128) ** 2;
  const level = Math.min(1, Math.sqrt(sum / buf.length) * 4.5);
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = rec?.state === 'recording' ? '#e5342b' : '#f5b92e';
  g.fillRect(0, 0, c.width * level, c.height);
  raf = requestAnimationFrame(drawMeter);
}
function stopAudioGraph() {
  cancelAnimationFrame(raf); raf = 0;
  clearMeter();
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
  if (ctx) { ctx.close().catch(() => {}); ctx = null; analyser = null; }
  clearInterval(timer); timer = 0;
}

// 录好的一段传上去：能取消，没动静自己停；没存上的这一段留着，点「重新上传」接着传，直到开始录下一段
let kept = null, sending = null;
const keep = one => { kept = one; $('up-retry').hidden = !one; };
async function uploadAudio(blob, filename) {
  // 存不了（没打开哪个视频、没录到东西）也要把按钮和状态放回来，不卡在「正在录音」
  if (!id || !blob?.size) {
    uploading = false;
    $('toggle').disabled = false; $('pick').disabled = false; $('progress').hidden = true;
    setStatus('ready', false); setError(t(id ? 'noAudio' : 'noProject'));
    return;
  }
  uploading = true;
  keep(null);
  $('toggle').disabled = true; $('pick').hidden = true; $('pause').hidden = true; $('up-cancel').hidden = false;
  $('progress').hidden = false; $('progress').value = 0;
  setStatus('uploading', false); setError('');
  sending = window.sendFile({ id, file: blob, name: filename, audio: true, base: BASE, onProgress: p => { $('progress').value = p; } });
  const got = await sending.done;
  sending = null; uploading = false;
  $('toggle').disabled = false; $('pick').hidden = false; $('up-cancel').hidden = true; $('progress').hidden = true;
  if (got.ok) {
    setStatus('saved', false);
    $('time').textContent = '00:00'; elapsed = 0; activeAt = 0;
    void loadFiles();
    return;
  }
  keep({ blob, filename });
  if (got.why === 'cancel') { setStatus('uploadCancelled', false); return; }
  setStatus('uploadFailed', false);
  // 电脑回的原因是中文的，英文界面只报状态码
  if (got.why === 'status') setError(got.error && (lang === 'zh' || !/[\u4e00-\u9fff]/.test(got.error)) ? got.error : t('uploadStatus', got.status));
  else setError(t(got.why === 'stall' ? 'uploadStalled' : 'offlineUpload'));
}
$('up-cancel').onclick = () => sending?.cancel();
$('up-retry').onclick = () => { if (kept && !uploading && !rec) void uploadAudio(kept.blob, kept.filename); };

let opening = false;   // 正在问麦克风：再点不再开一路
async function startRecording() {
  if (uploading || rec || opening) return;
  if (!id) { setError(t('noProject')); return; }   // 录了也存不下，不让开始
  setError('');
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    $('file').click();
    return;
  }
  opening = true;
  try {
    // 只申请麦克风，绝不请求摄像头
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) {
    setError(e?.name === 'NotAllowedError' ? t('micDenied') : t('micOpenFail'));
    return;
  } finally { opening = false; }
  const kinds = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  const mime = kinds.find(k => MediaRecorder.isTypeSupported(k)) || '';
  chunks = []; elapsed = 0; activeAt = performance.now();
  try {
    ctx = new AudioContext();
    analyser = ctx.createAnalyser(); analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    void ctx.resume(); drawMeter();
  } catch { /* 音量条失败不影响录音 */ }
  rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 160000 } : {});
  rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
  rec.onerror = () => setError(t('recInterrupted'));
  rec.onstop = () => {
    if (activeAt) { elapsed += performance.now() - activeAt; activeAt = 0; }
    tickClock();
    const type = rec?.mimeType || mime || 'audio/webm';
    const blob = new Blob(chunks, { type });
    rec = null; chunks = [];
    stopAudioGraph();
    $('toggle').setAttribute('aria-label', t('startRec'));
    $('toggle').textContent = t('startRec');
    $('pause').hidden = true; $('pick').hidden = false;
    if (!blob.size) { $('toggle').disabled = false; setStatus('ready', false); setError(t('noAudio')); return; }
    const ext = /mp4|m4a/i.test(type) ? 'm4a' : /ogg/i.test(type) ? 'ogg' : 'webm';
    uploadAudio(blob, `配音-${stamp()}.${ext}`);
  };
  keep(null);
  rec.start(1000);
  timer = setInterval(tickClock, 250); tickClock();
  setStatus('recording', true);
  $('toggle').setAttribute('aria-label', t('stopSave'));
  $('toggle').textContent = t('stopSave');
  $('pause').textContent = t('pause'); $('pause').hidden = false; $('pick').hidden = true;
}

$('toggle').onclick = () => {
  if (uploading) return;
  if (rec) { $('toggle').disabled = true; rec.stop(); }
  else void startRecording();
};
$('pause').onclick = () => {
  if (!rec) return;
  if (rec.state === 'recording') {
    rec.pause(); elapsed += performance.now() - activeAt; activeAt = 0; tickClock();
    $('pause').textContent = t('resume'); setStatus('paused', false);
  } else if (rec.state === 'paused') {
    rec.resume(); activeAt = performance.now(); tickClock();
    $('pause').textContent = t('pause'); setStatus('recording', true);
  }
};
$('pick').onclick = () => { if (!uploading && !rec) $('file').click(); };
$('file').onchange = e => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  const ext = (f.name.match(/\.\w+$/) || ['.m4a'])[0];
  uploadAudio(f, `配音-${stamp()}${ext}`);
};

// 提词稿字号记忆
const fontInput = $('font');
const setFont = px => {
  const n = Math.max(16, Math.min(56, Math.round(Number(px) || 26)));
  fontInput.value = String(n);
  $('script-body').style.fontSize = `${n}px`;
  try { localStorage.setItem('mobile-audio-font', String(n)); } catch {}
};
fontInput.addEventListener('input', e => setFont(e.target.value));
setFont((() => { try { return localStorage.getItem('mobile-audio-font') || '26'; } catch { return '26'; } })());

// 稿子没读到之前不让写（一写就把原稿盖掉）；clash 是在别处改过的那份，等用户选
let scriptReady = false, clash = null, scriptBase = '';
const scriptBy = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
function noteScript(key) {
  scriptNoteKey = key; $('script-note').textContent = key ? t(key) : '';
  const acts = key === 'scriptFail' ? [['scriptRetry', () => { noteScript(''); $('script-loading').hidden = false; $('script-body').hidden = true; void loadScript(); }]]
    : key === 'scriptClash' ? [
      ['scriptTheirs', () => { const got = clash; clash = null; scriptDirty = false; $('script-body').value = got.text; scriptBase = got.rev; scriptFrom = got.from; noteScript(''); }],
      ['scriptMine', () => { scriptBase = clash.rev; clash = null; scriptDirty = true; void saveScript(); }],
    ] : [];
  for (const [i, id] of ['script-a', 'script-b'].entries()) { const b = $(id), act = acts[i]; b.hidden = !act; b.textContent = act ? t(act[0]) : ''; b.onclick = act ? act[1] : null; }
}
function lockScript() {
  const box = $('script-body'); if (!box) return;
  box.readOnly = !!rec || scriptPartial || !scriptReady;
  if (rec) box.blur();
  if (scriptPartial) noteScript('scriptPartial');
  else if (rec) noteScript('scriptLocked');
  else if (clash) noteScript('scriptClash');
  else if (scriptNoteKey === 'scriptLocked') noteScript('');
}

async function loadScript() {
  if (!id || scriptDirty || clash) return;
  let ok = false;
  try {
    const r = await fetch(withBase(`/edit/cut/script?id=${encodeURIComponent(id)}`));
    if (r.ok) {
      const j = await r.json();
      ok = scriptReady = true;
      if (scriptNoteKey === 'scriptFail') noteScript('');
      // 读的时候又改了：不拿读到的盖掉
      if (!scriptDirty && document.activeElement !== $('script-body')) {
        $('script-body').value = String(j.text || '');
        scriptFrom = String(j.from || ''); scriptBase = String(j.rev || ''); scriptPartial = !!j.partial;
      }
    }
  } catch { /* 下面一起说 */ }
  $('script-loading').hidden = true; $('script-body').hidden = false;
  lockScript();
  if (!ok && !scriptReady) noteScript('scriptFail');
}

async function saveScript(keepalive = false) {
  clearTimeout(scriptTimer);
  if (!scriptDirty || scriptPartial || !scriptReady || clash || !id) return;
  scriptDirty = false;
  scriptSeq++;
  noteScript('scriptSaving');
  try {
    const r = await fetch(withBase('/edit/cut/script'), { method: 'POST', keepalive, headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, text: $('script-body').value, from: scriptFrom, base: scriptBase, by: scriptBy, seq: scriptSeq }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.conflict) { clash = j; scriptDirty = true; noteScript('scriptClash'); return; }
    if (!r.ok) throw new Error(j.error || String(r.status));
    if (j.from) scriptFrom = j.from;
    scriptBase = j.rev || '';
    if (!scriptDirty) noteScript('scriptSaved');
  } catch { scriptDirty = true; noteScript('scriptSaveFail'); }
}
$('script-body').addEventListener('input', () => {
  scriptDirty = true; if (!clash) noteScript('');
  clearTimeout(scriptTimer); scriptTimer = setTimeout(saveScript, 600);
});
$('script-body').addEventListener('blur', () => { void saveScript(); });
// 切走、锁屏、关页：没存的先存；切回来没在改就重读（电脑上可能刚改过）
document.addEventListener('visibilitychange', () => { if (document.hidden) void saveScript(true); else void loadScript(); });
window.addEventListener('pagehide', () => { void saveScript(true); });

function showEmptyList(key) {
  listStateKey = key;
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = t(key);
  $('list').replaceChildren(p);
}

async function loadFiles() {
  if (!id) return;
  const box = $('list');
  try {
    const r = await fetch(withBase(`/api/edit/files?id=${encodeURIComponent(id)}`));
    if (!r.ok) { showEmptyList('listLoadFail'); return; }
    const j = await r.json();
    const takes = (j.files || [])
      .filter(f => f.path.startsWith('sources/') && AUDIO_EXT.test(f.path))
      .sort((a, b) => (b.at || 0) - (a.at || 0));
    takeCount = takes.length; applyLang();
    if (!takes.length) { showEmptyList('noTakes'); return; }
    listStateKey = '';
    box.replaceChildren(...takes.map(f => {
      const row = document.createElement('div'); row.className = 'take';
      const top = document.createElement('div'); top.className = 'take-top';
      const b = document.createElement('b'); b.setAttribute('translate', 'no'); b.textContent = f.path.slice('sources/'.length);
      const s = document.createElement('span'); s.textContent = fmtSize(f.size);
      top.append(b, s);
      const a = document.createElement('audio');
      a.controls = true; a.preload = 'metadata';
      a.src = withBase(`/edit/cut/file/${encodeURIComponent(id)}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
      row.append(top, a);
      return row;
    }));
  } catch {
    showEmptyList('offline');
  }
}

// 两个页签：提词稿（默认）、已录音频；字号只管提词稿，切到录音列表就收起来
function showTab(which) {
  const script = which !== 'takes';
  $('tab-script').setAttribute('aria-selected', String(script));
  $('tab-takes').setAttribute('aria-selected', String(!script));
  $('script-box').hidden = !script; $('takes-box').hidden = script; $('font-wrap').hidden = !script;
  if (!script) void saveScript();
}
$('tab-script').onclick = () => showTab('script');
// 浮窗提词（只在猫窝安卓 App 里有）：先把稿子存好，交给外壳，App 把稿子浮在相机上、打开相机进前置录像；App 回到前台时浮窗自己收起
const floatOk = (() => { try { return !!window.CatboxAndroid?.prompterReady?.(); } catch { return false; } })();
$('float').hidden = !floatOk;
$('float').onclick = async () => {
  markShoot();   // 马上要拍这一条：开拍前最后看的就是它
  await saveScript();
  try { window.top.postMessage({ catbox: 'prompter', text: $('script-body').value, title: projectName }, location.origin); } catch { /* 外壳不在同源就没有浮窗 */ }
};
$('tab-takes').onclick = () => showTab('takes');

// 记「看过」：这一页真显示到屏幕上时（切到这一页、从相机等别的 App 切回来）报给电脑一次，按「浮窗提词」去拍时也报；App 里切走但没关、藏在后面的不报。
// 藏没藏：外壳会发 { catbox: 'shown', on }（切走的页面只是 visibility 藏起来，页面里自己看不出）；不在外壳里就看能不能看见、在不在屏幕上。
// 手机插着电脑时，相机里新录好的视频归开拍前最后显示过的那条视频（edit/phone-shoot.mjs）
let shown = false, shell = null;
function markShoot() {
  if (!id) return;
  fetch(withBase('/edit/cut/shoot'), { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id }) }).catch(() => {});
}
function setShown(on) { if (on && !shown) markShoot(); shown = on; }
let onScreen = true;
const framed = window !== window.top;
let waited = !framed;   // 套在外壳里：先等外壳说露没露出来，一秒半还没说（老外壳）再自己判断
const judge = () => { if (shell === null && !waited) return; setShown((shell ?? true) && onScreen && !document.hidden); };
if (framed) setTimeout(() => { waited = true; judge(); }, 1500);
window.addEventListener('message', e => { if (e.data?.catbox === 'shown') { shell = !!e.data.on; judge(); } });
if ('IntersectionObserver' in window) new IntersectionObserver(es => { onScreen = es.some(e => e.isIntersecting); judge(); }).observe(document.body);
else judge();
document.addEventListener('visibilitychange', judge);

window.cupcatPause = () => {
  for (const a of document.querySelectorAll('audio')) a.pause();
};
window.addEventListener('beforeunload', e => {
  if (rec || uploading || kept) { e.preventDefault(); e.returnValue = ''; }
});

void loadScript();
void loadFiles();
