// 手机端纯录音页（/edit/cut/recorder 手机访问时）：只录音频、不申请摄像头，录完自动上传到本项目的 sources/ 并登记进剪辑素材（弹 toast 提示），提词稿占满中间、能看能改（停手自动存回这个视频的文案），录音与浮窗提词在最下面一条。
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
    deckLabel: '录制控件',
    meterLabel: '音量',
    ready: '',
    uploading: '正在上传…',
    saved: '已保存',
    savedToAssets: '已存到剪辑素材里',
    uploadFailed: '上传失败',
    uploadCancelled: '已取消上传',
    uploadAgain: '重新上传',
    cancel: '取消',
    uploadStalled: '一直没有进度，停下了',
    uploadStatus: code => `上传失败（${code}）`,
    offlineUpload: '连不上电脑，没传上去',
    micLabel: '麦克风',
    micAsk: '选择麦克风',
    micOwn: '手机自带',
    micBlue: '蓝牙耳机',
    micWire: '外接麦克风',
    micBlocked: name => `${name}（拔掉外接的才能用）`,
    micUse: name => `换成「${name}」收音`,
    micNumber: n => `麦克风 ${n}`,
    micUnsupported: '当前页面无法使用麦克风录音，请在猫窝应用或支持录音的浏览器里打开。',
    micDenied: '麦克风权限被拒绝，请在手机系统或浏览器里允许麦克风。',
    micOpenFail: '打不开麦克风，请确认麦克风可用后再试。',
    recInterrupted: '录音中断，正在保存已录部分',
    startRec: '开始录音',
    stopSave: '结束并保存',
    recording: '正在录音',
    pause: '暂停',
    resume: '继续',
    paused: '已暂停',
    noAudio: '没录到声音',
    takeNotKept: '这段没存进这台设备，录完传好之前别关这一页',
    noProject: '没打开哪个视频，录了存不下，请从视频项目里进来',
    scriptTab: '提词稿',
    fontLabel: '字号',
    fontAria: '提词字号',
    scriptPlaceholder: '输入或粘贴文案',
    scriptSave: '保存',
    scriptLoading: '正在读取…',
    scriptSaving: '正在保存…',
    scriptSaved: '已保存到电脑',
    scriptHeld: '已存在这台设备上，连上自动交',
    scriptMerge: '电脑上也改过，到「合稿」里合成一份',
    scriptDirty: '有未保存更改',
    scriptDraft: '文案尚未保存',
    scriptEmpty: '还没有文案',
    scriptSaveFail: '保存失败，可再试',
    scriptPartial: '稿子太长，只能看',
    scriptFail: '没连上',
    scriptRetry: '重试',
    scriptClash: '这份稿子刚在别处改过',
    scriptTheirs: '用改过的',
    scriptMine: '留我写的',
    offline: '连不上电脑',
  },
  en: {
    pageTitle: 'Record',
    floatBtn: 'Float prompter',
    deckLabel: 'Recording controls',
    meterLabel: 'Volume',
    ready: '',
    uploading: 'Uploading…',
    saved: 'Saved',
    savedToAssets: 'Saved to edit media',
    uploadFailed: 'Upload failed',
    uploadCancelled: 'Upload cancelled',
    uploadAgain: 'Upload again',
    cancel: 'Cancel',
    uploadStalled: 'No progress, so the upload stopped.',
    uploadStatus: code => `Upload failed (${code})`,
    offlineUpload: 'Cannot reach computer. Upload failed.',
    micLabel: 'Microphone',
    micAsk: 'Choose microphone',
    micOwn: 'Phone microphone',
    micBlue: 'Bluetooth headset',
    micWire: 'External microphone',
    micBlocked: name => `${name} (unplug the external mic to use)`,
    micUse: name => `Switched to ${name}`,
    micNumber: n => `Microphone ${n}`,
    micUnsupported: 'Recording is unavailable on this page. Open it in CatBox or a browser that supports recording.',
    micDenied: 'Microphone permission denied. Allow microphone access in system or browser settings.',
    micOpenFail: 'Could not open the microphone. Check that it is available and try again.',
    recInterrupted: 'Recording interrupted; saving recorded part.',
    startRec: 'Start recording',
    stopSave: 'Stop & save',
    recording: 'Recording',
    pause: 'Pause',
    resume: 'Resume',
    paused: 'Paused',
    takeNotKept: 'Not saved on this device. Keep this page open until it uploads.',
    noAudio: 'No audio recorded',
    noProject: 'No video is open, so a recording can’t be saved. Open this from a video project.',
    scriptTab: 'Script',
    fontLabel: 'Size',
    fontAria: 'Script font size',
    scriptPlaceholder: 'Write or paste a script',
    scriptSave: 'Save',
    scriptLoading: 'Loading…',
    scriptSaving: 'Saving…',
    scriptSaved: 'Saved to computer',
    scriptHeld: 'Saved on this device; sends when connected',
    scriptMerge: 'Also changed on the computer. Combine them in Merge',
    scriptDirty: 'Unsaved changes',
    scriptDraft: 'Script not saved',
    scriptEmpty: 'No script yet',
    scriptSaveFail: 'Save failed. Try again.',
    scriptPartial: 'Too long to edit; read only',
    scriptFail: 'Not connected',
    scriptRetry: 'Retry',
    scriptClash: 'This script was just changed elsewhere',
    scriptTheirs: 'Use that version',
    scriptMine: 'Keep mine',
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

const pad = n => String(n).padStart(2, '0');
const fmtClock = sec => {
  const s = Math.max(0, Math.floor(sec || 0)), m = Math.floor(s / 60);
  return `${pad(m)}:${pad(s % 60)}`;
};
const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

let rec = null, stream = null, ctx = null, analyser = null, raf = 0, timer = 0;
let activeAt = 0, elapsed = 0, chunks = [], uploading = false;
let statusKey = 'ready';
let toastTimer = 0, toastKey = '', toastArgs = [];

function showToast(key, ...args) {
  const box = $('toast');
  if (!box) return;
  toastKey = key; toastArgs = args;
  box.textContent = t(key, ...args);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; toastKey = ''; }, 3000);
}

function setStatus(key, isRec = false) {
  statusKey = key;
  $('status').textContent = t(key);
  document.body.classList.toggle('recording', isRec);
  renderScript();
}
// 没存进这台设备、也还没传到电脑上的录音：关了页就没了，传好之前一直提醒，别的提示不盖掉它
const unkept = new Set(), sent = new Set();   // sent：已经传到电脑上的，晚到的存储出错不再算它
// 记的是「怎么说」不是说好的字：正亮着时切换语言也跟着换
let errorSay = null;
function setError(say) {
  errorSay = say || null;
  const lines = [errorSay?.(), unkept.size ? t('takeNotKept') : ''].filter(Boolean);
  $('error').textContent = lines.join('\n');
  $('error').hidden = !lines.length;
}
function applyLang() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = t('pageTitle');
  const titleEl = $('title');
  titleEl.textContent = projectName || t('pageTitle');
  if (projectName) titleEl.setAttribute('translate', 'no');
  $('deck')?.setAttribute('aria-label', t('deckLabel'));
  $('meter')?.setAttribute('aria-label', t('meterLabel'));
  $('status').textContent = t(statusKey);
  const toggleLabel = rec ? t('stopSave') : t('startRec');
  $('toggle').setAttribute('aria-label', toggleLabel);
  $('toggle').textContent = toggleLabel;
  $('pause').textContent = rec?.state === 'paused' ? t('resume') : t('pause');
  $('up-retry').textContent = t('uploadAgain');
  $('up-cancel').textContent = t('cancel');
  $('float').textContent = t('floatBtn');
  $('script-box')?.setAttribute('aria-label', t('scriptTab'));
  $('script-body')?.setAttribute('placeholder', t('scriptPlaceholder'));
  if ($('font-label')) $('font-label').textContent = t('fontLabel');
  $('font')?.setAttribute('aria-label', t('fontAria'));
  $('script-save').textContent = t('scriptSave');
  if (toastKey && $('toast') && !$('toast').hidden) $('toast').textContent = t(toastKey, ...toastArgs);
  setError(errorSay); renderMic();
  renderScript();
}
const TONE_VARS = {
  light: { '--bg': '#fff', '--ink': '#14151a', '--mute': '#7b7f8c', '--line': '#e7e8ec', '--wash': '#f4f5f7', '--honey': '#f5b92e', '--honey-ink': '#8a5600', '--rec': '#e5342b', '--saved': '#24724e' },
  dark: { '--bg': '#16171c', '--ink': '#eceef3', '--mute': '#9a9cab', '--line': '#2a2c35', '--wash': '#22242c', '--honey': '#f5b92e', '--honey-ink': '#f5b92e', '--rec': '#ef4444', '--saved': '#81c9a3' },
};
function applyTone(t) {
  const vars = TONE_VARS[t];
  if (!vars) return;
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(vars)) s.setProperty(k, v);
  s.colorScheme = t;
}
window.addEventListener('message', e => {
  if (window.parent !== window && e.source !== window.parent) return;
  if (e.data?.catbox === 'tone' && (e.data.tone === 'dark' || e.data.tone === 'light')) applyTone(e.data.tone);
  // 外壳全屏铺进屏幕挖孔区时发 { catbox: 'safe', top, right, bottom, left, exit }（像素，不全屏时全是 0；exit 是右上角退出钮占的宽）：写成 --safe-*，样式照着让开
  if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
  const l = e.data?.catbox === 'lang' && e.data.lang;
  if (l === 'en' || l === 'zh') {
    lang = l;
    try { localStorage.setItem(LANG_KEY, l); } catch {}
    applyLang();
  }
});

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

// 在猫窝外壳里：对话的固定编号，对话挪了地方也找得回没传的录音
function chatUid() { try { return window.top.catboxUid?.(window.frameElement?.nodeId) || ''; } catch { return ''; } }
// 每段录音归一个页面管（锁跟着页面走，关了自动放）：同一条视频在两个窗口开着时，别的页面不会把正在录的当成没传完的拿去传、删掉
const mine = new Map();
function own(take) {
  if (mine.has(take)) return Promise.resolve(true);
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise(ok => { void navigator.locks.request(`catbox-take:${take}`, { ifAvailable: true }, lock => { if (!lock) return ok(false); return new Promise(free => { mine.set(take, free); ok(true); }); }).catch(() => ok(true)); });
}
const disown = take => { mine.get(take)?.(); mine.delete(take); };
// 录音边录边存进这台设备（一秒一块）：没网、录到一半 App 被收掉，再打开这一页都还在；传到电脑上才删
const takes = (() => {
  let db = null;
  const open = () => (db ||= new Promise((ok, no) => { const r = indexedDB.open('catbox-takes', 1); r.onupgradeneeded = () => { r.result.createObjectStore('takes', { keyPath: 'take' }); r.result.createObjectStore('chunks'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
  const run = async (mode, fn) => { const tx = (await open()).transaction(['takes', 'chunks'], mode), out = fn(tx.objectStore('takes'), tx.objectStore('chunks')); return new Promise((ok, no) => { tx.oncomplete = () => ok(out?.result); tx.onerror = tx.onabort = () => no(tx.error); }); };
  const range = take => IDBKeyRange.bound([take, 0], [take, Infinity]);
  return {
    begin: row => run('readwrite', t => t.put(row)),
    chunk: (take, n, blob) => run('readwrite', (t, c) => c.put(blob, [take, n])),
    drop: take => run('readwrite', (t, c) => { t.delete(take); c.delete(range(take)); }),
    // 取消上传的记一笔：以后不自己传，等人点「重新上传」
    hush: take => run('readwrite', t => { const q = t.get(take); q.onsuccess = () => { if (q.result) t.put({ ...q.result, cancelled: true }); }; }),
    async list(project) {
      const uid = chatUid(), rows = (await run('readonly', t => t.getAll())).filter(r => r.project === project || (uid && r.uid === uid)), out = [];
      for (const r of rows) { if (!await own(r.take)) continue; const parts = await run('readonly', (t, c) => c.getAll(range(r.take))); if (parts.length) out.push({ take: r.take, filename: r.filename, blob: new Blob(parts, { type: r.type }), cancelled: !!r.cancelled }); else await takes.drop(r.take); }
      return out;
    },
  };
})();
// 录好的一段传上去：能取消，没动静自己停；没存上的都留着，点「重新上传」或恢复联网时接着传
let left = [], sending = null;
const keep = one => { left = [...left.filter(x => x.take !== one.take), one]; $('up-retry').hidden = false; };
const unkeep = take => { left = left.filter(x => x.take !== take); $('up-retry').hidden = !left.length; };
async function uploadLeft({ all = false } = {}) { for (const one of left.filter(x => all || !x.cancelled)) { if (uploading || rec || opening) return; if (!await uploadAudio(one.blob, one.filename, one.take)) return; } }
async function uploadAudio(blob, filename, take) {
  // 存不了（没打开哪个视频、没录到东西）也要把按钮和状态放回来，不卡在「正在录音」
  if (!id || !blob?.size) {
    uploading = false;
    $('toggle').disabled = false; $('progress').hidden = true;
    setStatus('ready', false); setError(() => t(id ? 'noAudio' : 'noProject'));
    return false;
  }
  uploading = true;
  unkeep(take);
  $('toggle').disabled = true; $('pause').hidden = true; $('up-cancel').hidden = false;
  $('progress').hidden = false; $('progress').value = 0;
  setStatus('uploading', false); setError(null);
  sending = window.sendFile({ id, file: blob, name: filename, audio: true, base: BASE, onProgress: p => { $('progress').value = p; } });
  const got = await sending.done;
  sending = null; uploading = false;
  $('toggle').disabled = false; $('up-cancel').hidden = true; $('progress').hidden = true;
  if (got.ok) {
    sent.add(take); unkept.delete(take); setError(null);
    setStatus('saved', false);
    showToast('savedToAssets');
    $('time').textContent = '00:00'; elapsed = 0; activeAt = 0;
    void takes.drop(take).catch(() => {}).then(() => disown(take));
    // 同步登记进剪辑工程的素材表（尚未建工程的新项目也由服务端直接从 sources/ 列出）
    void fetch(withBase('/edit/cut/assets'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, names: [got.name] }),
      signal: AbortSignal.timeout(120000),
    }).catch(() => {});
    return true;
  }
  keep({ take, blob, filename, cancelled: got.why === 'cancel' });
  if (got.why === 'cancel') { void takes.hush(take).catch(() => {}); setStatus('uploadCancelled', false); return false; }
  setStatus('uploadFailed', false);
  // 电脑回的原因是中文的，英文界面只报状态码
  if (got.why === 'status') setError(() => got.error && (lang === 'zh' || !/[\u4e00-\u9fff]/.test(got.error)) ? got.error : t('uploadStatus', got.status));
  else setError(() => t(got.why === 'stall' ? 'uploadStalled' : 'offlineUpload'));
  return false;
}
$('up-cancel').onclick = () => sending?.cancel();
$('up-retry').onclick = () => { void uploadLeft({ all: true }); };
window.addEventListener('online', () => { void uploadLeft(); });
// 上次没传完的（含录到一半被收掉的）
if (id) void takes.list(id).then(list => { for (const one of list) keep(one); window.takesReady = true; return uploadLeft(); }).catch(() => {});

let opening = false;   // 正在问麦克风：再点不再开一路
// —— 用哪个麦克风 ——
// 框里显示的就是正在用、按下录音就会用的那个，没有「自动」这一项：插着 USB 麦克风（或插线的）就用它，不管上次用的是哪个；系统收音自己优先用插着的，指不到的几个选不了（blocked），写明要拔掉才能用；没插的默认上次用的，新接上一个就换成它，拔掉了换到还接着的。
// 上次用的记着编号和名字（编号换个地址打开会变，对不上就按名字找），by 是 user（自己选的）或 auto（自动换的）。浏览器要先准了麦克风才给看名字：没准过时先放一个「选择麦克风」，点了去问
const MIC_KEY = 'mobile-audio-mic', OWN = 'phone', HEADSET = 'headset';
const isBlue = d => /bluetooth|蓝牙/i.test(d?.label || ''), isOwn = d => /speakerphone|earpiece|built-?in|iphone|ipad|^phone mic|内置|自带/i.test(d.label);
// 安卓网页自己的列表只有能打电话的设备，USB 收音的接收器不在里面：App 里照外壳说的列（catboxMics 回 [{ kind: own|blue|wire, name }]），wire 是插线、USB 的；系统收音自己优先用插着的，不指定设备开就是它
// mics：手机自带的、蓝牙耳机以外接着的；head：连着的蓝牙耳机的名字，'' 是没连，null 是现在说不准（要开了麦克风才知道）；hot：刚接上的；inUse：正在录的
// chosen：这一页开着时自己选的，重开、又插上 USB 就不算了
// ids：浏览器列表里手机自带的、蓝牙耳机的编号，插着 USB 时要指着编号才开得到；App 里外壳不给编号（shellSays），插着就只能用插着的
let ids = {}, shellSays = false;
let mics = [], named = false, head = null, hot = null, chosen = null, inUse = null, micSeq = 0;
let micPick = (() => { try { const x = JSON.parse(localStorage.getItem(MIC_KEY)); return x?.id ? { by: 'user', ...x, ...(isBlue(x) ? { id: HEADSET } : {}) } : null; } catch { return null; } })();
const headName = () => head || (micPick?.id === HEADSET && micPick.label) || t('micBlue');
// 这个现在接着吗：接着的回列表上的那一项
function here1(x) {
  if (!x) return null;
  if (x.id === OWN) return { id: OWN, label: t('micOwn') };
  if (x.id === HEADSET) return head === '' ? null : { id: HEADSET, label: headName() };
  const d = mics.find(m => m.deviceId === x.id) || mics.find(m => m.label && m.label === x.label);
  return d ? { id: d.deviceId, label: d.label } : null;
}
const blocked = id => !isWire({ id }) && mics.some(isUsb) && (shellSays || ([OWN, HEADSET].includes(id) && !ids[id]));
// 按下录音会用哪个。上次是自动退回手机自带的，不算挑了它：接着别的就用别的
function micNow() {
  const last = micPick?.id === OWN && micPick.by !== 'user' ? null : micPick;
  const usb = mics.find(isUsb);
  return (chosen && !blocked(chosen.id) && here1(chosen)) || (usb ? here1({ id: usb.deviceId }) : null) || here1(hot) || here1(last) || (mics[0] ? here1({ id: mics[0].deviceId }) : null) || (head ? here1({ id: HEADSET }) : null) || here1({ id: OWN });
}
function setPick(x, by) {
  micPick = { id: x.id, label: x.id === OWN ? '' : x.label, by };
  try { localStorage.setItem(MIC_KEY, JSON.stringify(micPick)); } catch { /* 记不住就只管这一次 */ }
}
function renderMic() {
  const select = $('mic');
  $('mic-label').textContent = t('micLabel'); $('mic-ask').textContent = t('micAsk');
  select.hidden = !named; $('mic-ask').hidden = named;
  select.disabled = $('mic-ask').disabled = !!rec || opening || uploading;
  if (!named) return;
  const now = inUse || micNow(), rows = [[OWN, t('micOwn')], ...(head || now.id === HEADSET ? [[HEADSET, headName()]] : []), ...mics.map((d, i) => [d.deviceId, d.label || t('micNumber', i + 1)])];
  if (!rows.some(([v]) => v === now.id)) rows.push([now.id, now.label]);   // 录着的时候拔了，也还写着录的是哪个
  const sig = JSON.stringify([lang, rows.map(([v, text]) => [v, text, blocked(v)])]);
  if (select.dataset.sig !== sig) { select.dataset.sig = sig; select.replaceChildren(...rows.map(([value, text]) => Object.assign(document.createElement('option'), { value, textContent: blocked(value) ? t('micBlocked', text) : text, disabled: blocked(value) }))); }
  select.value = now.id;
}
const wireOf = d => ({ deviceId: `wire:${d.name || ''}`, label: d.name || t('micWire') }), isWire = x => String(x?.id).startsWith('wire:'), isUsb = d => String(d.deviceId).startsWith('wire:') || /usb/i.test(d.label);
const inApp = () => { try { return !!(window.catboxHeadset || window.parent.catboxHeadset || window.top.catboxHeadset); } catch { return false; } };
async function loadMics() {
  const seq = ++micSeq;
  let list = [], blue = null, told = null;
  // 「默认」「通话」是系统给的别名，不是单独一个麦克风
  try { list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId)); } catch { /* 当没有 */ }
  try { blue = await window.catboxHeadsetName?.() ?? null; } catch { /* 说不准 */ }
  try { told = await window.catboxMics?.() ?? null; } catch { /* 老的外壳说不出 */ }
  if (seq !== micSeq) return;
  const was = named ? { mics, head } : null;
  named = !!told || list.some(d => d.label); mics = told ? told.filter(d => d.kind === 'wire').map(wireOf) : list.filter(d => !isOwn(d) && !isBlue(d));
  if (told) { const b = told.find(d => d.kind === 'blue'); blue = b ? b.name || t('micBlue') : ''; }
  shellSays = !!told; ids = { [OWN]: list.find(d => d.label && isOwn(d))?.deviceId, [HEADSET]: list.find(isBlue)?.deviceId };
  head = blue ?? (list.find(isBlue)?.label || (inApp() ? head : named ? '' : null));   // App 里的耳机不在浏览器的列表上：没人告诉就照上回知道的
  // 开着这一页时新接上的：换成它
  if (was && named) {
    const fresh = head && was.head === '' ? { id: HEADSET, label: head } : mics.find(d => !was.mics.some(m => m.deviceId === d.deviceId || (m.label && m.label === d.label)));
    if (fresh) {
      hot = { id: fresh.id || fresh.deviceId, label: fresh.label };
      // 插着 USB 时又连上别的（蓝牙耳机）：不换
      if (fresh.deviceId && isUsb(fresh) || !mics.some(isUsb)) chosen = null;
      if (!rec && !opening && micNow().id === hot.id) showToast('micUse', hot.label || t('micNumber', 1));
    }
  }
  if (hot && !here1(hot)) hot = null;
  if (chosen && !here1(chosen)) chosen = null;
  renderMic();
}
$('mic').onchange = () => {
  const x = here1({ id: $('mic').value });
  if (x) { hot = null; chosen = { id: x.id, label: x.label }; setPick(x, 'user'); }
  renderMic();
};
// 真正在收音的是 got：框里照它写，也记成上次用的；跟按下时显示的 want 不一样就说一声
function nowUsing(got, want) {
  inUse = got;
  if (got.id !== want.id) { hot = chosen = null; showToast('micUse', got.label); }
  if (micPick?.id !== got.id || micPick.label !== (got.id === OWN ? '' : got.label)) setPick(got, micPick?.id === got.id ? micPick.by : 'auto');
}
// 录起来以后问外壳系统到底在用哪个收音（catboxMicNow 回 { kind, name }，说不出回 null）
async function checkMic(mine) {
  const d = await Promise.resolve(window.catboxMicNow?.()).catch(() => null);
  if (!d || rec !== mine || !inUse) return;
  if (d.kind === 'blue') head = d.name || headName();
  const x = d.kind === 'wire' ? wireOf(d) : null, got = x ? { id: x.deviceId, label: x.label } : here1({ id: d.kind === 'blue' ? HEADSET : OWN });
  if (got.id !== inUse.id) { nowUsing(got, inUse); renderMic(); }
}
const micError = e => setError(() => e?.name === 'NotAllowedError' ? t('micDenied') : t('micOpenFail'));
$('mic-ask').onclick = async () => {
  if (rec || opening || uploading) return;
  if (!navigator.mediaDevices?.getUserMedia) { setError(() => t('micUnsupported')); return; }
  opening = true; setError(null); renderScript();
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(x => x.stop()); await loadMics(); } catch (e) { micError(e); } finally { opening = false; renderScript(); }
};
navigator.mediaDevices?.addEventListener?.('devicechange', () => { void loadMics(); });
// 蓝牙耳机连上、断开，网页不一定收得到通知：看得见这一页、没在录时隔一会儿看一眼
document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadMics(); });
setInterval(() => { if ((window.catboxMics || window.catboxHeadsetName) && !document.hidden && !rec && !opening) void loadMics(); }, 3000);
void loadMics();
async function startRecording() {
  if (uploading || rec || opening || floating) return;
  if (!id) { setError(() => t('noProject')); return; }   // 录了也存不下，不让开始
  setError(null);
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    setError(() => t('micUnsupported'));
    return;
  }
  opening = true;
  renderScript();
  try {
    // 只申请麦克风，绝不请求摄像头
    const audio = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, open = more => navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...more } }), auto = () => (window.catboxListen ? window.catboxListen(audio) : open({}));
    await loadMics();   // 刚插上、刚拔掉的
    // 还没准过麦克风时列表没有名字，认不出接着哪些：先开一次系统默认的，有了名字再照显示的开
    if (!named && !(micPick?.id === OWN && micPick.by === 'user')) { const first = await open({}); await loadMics(); first.getTracks().forEach(x => x.stop()); }
    const want = micNow(), mine = want.id === OWN && micPick?.id === OWN && micPick.by === 'user' && !hot;   // 自己选了手机自带的：不去连蓝牙耳机
    let got = want;
    // 只用显示着的那一个；它打不开（刚拔掉、被占着）才换别的
    const at = mics.some(isUsb) && !shellSays && ids[want.id];   // 浏览器里插着 USB 却选了自带、耳机的：指着编号开，不然系统给的还是 USB
    try { stream = at ? await open({ deviceId: { exact: at } }) : mine || isWire(want) ? await open({}) : [OWN, HEADSET].includes(want.id) ? await auto() : await open({ deviceId: { exact: want.id } }); }
    catch (e) { if ([OWN, HEADSET].includes(want.id) || isWire(want) || e?.name === 'NotAllowedError') throw e; stream = await auto(); got = null; }
    if (at && want.id === HEADSET) stream.headset = want.label;
    // 真正开着的是哪个：框里照它写，也记成上次用的
    const same = stream.headset && mics.find(d => d.label === stream.headset);
    if (same) got = here1({ id: same.deviceId });
    else if (stream.headset) { head = stream.headset; got = here1({ id: HEADSET }); }
    else if (!got || got.id === HEADSET) { if (got) head = ''; const at = stream.getAudioTracks()[0]?.getSettings?.().deviceId; got = here1({ id: at }) || here1({ id: OWN }); }
    nowUsing(got, want);
  } catch (e) {
    micError(e);
    return;
  } finally { opening = false; renderScript(); }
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
  const kind = rec.mimeType || mime || 'audio/webm', ext = /mp4|m4a/i.test(kind) ? 'm4a' : /ogg/i.test(kind) ? 'ogg' : 'webm';
  const take = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, filename = `配音-${stamp()}.${ext}`;
  let count = 0;
  const notKept = () => { if (sent.has(take)) return; unkept.add(take); setError(errorSay); };   // 存不进设备：说清楚，录完传上去之前别关
  const begun = own(take).then(() => takes.begin({ take, project: id, uid: chatUid(), filename, type: kind, at: Date.now() })).catch(notKept);
  rec.ondataavailable = e => { if (e.data?.size) { chunks.push(e.data); void takes.chunk(take, count++, e.data).catch(notKept); } };
  rec.onerror = () => setError(() => t('recInterrupted'));
  rec.onstop = () => {
    if (activeAt) { elapsed += performance.now() - activeAt; activeAt = 0; }
    tickClock();
    const blob = new Blob(chunks, { type: kind });
    rec = null; chunks = []; inUse = null;
    stopAudioGraph();
    $('toggle').setAttribute('aria-label', t('startRec'));
    $('toggle').textContent = t('startRec');
    $('pause').hidden = true;
    if (!blob.size) { unkept.delete(take); void begun.then(() => takes.drop(take)).catch(() => {}).then(() => disown(take)); $('toggle').disabled = false; setStatus('ready', false); setError(() => t('noAudio')); return; }
    void uploadAudio(blob, filename, take);
  };
  rec.start(1000); void checkMic(rec);
  timer = setInterval(tickClock, 250); tickClock();
  setStatus('recording', true);
  $('toggle').setAttribute('aria-label', t('stopSave'));
  $('toggle').textContent = t('stopSave');
  $('pause').textContent = t('pause'); $('pause').hidden = false;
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

// 单一版本提词稿状态。
const script = { text: '', savedText: '', from: '', rev: '', loaded: false, partial: false, loading: false,
  loadFailed: false, saveFailed: false, saving: null, timer: 0, clash: null };
let scriptSeq = 0;
const scriptBy = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const floatOk = (() => {
  try {
    const b = window.CatboxAndroid || window.top?.CatboxAndroid;
    if (typeof b?.capabilities !== 'function') return false;
    const c = JSON.parse(b.capabilities() || 'null');
    return Array.isArray(c?.methods) && c.methods.includes('overlay.show');
  } catch { return false; }
})();
let floating = false;
const isDirty = () => script.text !== script.savedText;
const canSave = () => script.loaded && !script.partial && !script.clash && (isDirty() || (!script.from && !!script.text.trim()));

function scriptStatus() {
  if (!script.loaded) return script.loadFailed ? 'scriptFail' : 'scriptLoading';
  if (script.clash) return 'scriptClash';
  if (script.partial) return 'scriptPartial';
  if (script.saving) return 'scriptSaving';
  if (script.saveFailed) return 'scriptSaveFail';
  if (isDirty()) return 'scriptDirty';
  const d = heldDoc();
  if (d?.conflict) return 'scriptMerge';
  if (d?.dirty) return 'scriptHeld';
  if (script.from) return 'scriptSaved';
  return script.text.trim() ? 'scriptDraft' : 'scriptEmpty';
}

function renderScript() {
  renderMic();
  const box = $('script-body');
  box.hidden = !script.loaded;
  box.readOnly = !!rec || script.partial || !script.loaded;
  box.setAttribute('aria-label', t('scriptTab'));
  if (box.value !== script.text) box.value = script.text;
  if (rec && document.activeElement === box) box.blur();
  $('script-loading').hidden = script.loaded || script.loadFailed;
  const status = scriptStatus(), note = $('script-note');
  note.dataset.state = status;
  const label = t(status);
  if (note.textContent !== label) note.textContent = label;
  $('script-save').disabled = !canSave() || !!script.saving;
  const retryRead = !script.loaded && script.loadFailed, clash = !!script.clash;
  $('script-actions').hidden = !retryRead && !clash;
  $('script-a').hidden = !retryRead && !clash;
  $('script-a').textContent = t(clash ? 'scriptTheirs' : 'scriptRetry');
  $('script-b').hidden = !clash;
  $('script-b').textContent = t('scriptMine');
  $('float').hidden = !floatOk || !!rec || uploading;
  $('float').disabled = floating || opening || !script.loaded || script.partial || !!script.clash || !script.text.trim();
}

// 在猫窝外壳里打开、这段对话的稿子能离线改时：稿子先存进设备的待交箱，由它交给电脑（platform/web/outbox.js），这一页不自己存
const SCRIPT_PATH = 'project/文案.txt';
function outbox() {
  try {
    const box = window.top.catboxOutbox, chat = window.frameElement?.nodeId, uid = box && chat ? box.uidOf(chat) : '';
    return uid ? { box, chat, uid } : null;
  } catch { return null; }
}
const heldDoc = () => { const o = outbox(), path = script.from || (o && o.box.docs(o.uid)[0]?.path); return o && path ? o.box.doc(o.uid, path) : null; };
const takeHeld = d => { Object.assign(script, { loaded: true, loadFailed: false, text: d.text, savedText: d.text, from: d.path, rev: '', partial: false, saveFailed: false }); };
window.addEventListener('message', e => {
  if (e.source !== window.parent || !['outbox', 'offline'].includes(e.data?.catbox)) return;
  const d = heldDoc();
  if (d && script.loaded && !isDirty() && !script.saving && !rec && document.activeElement !== $('script-body')) takeHeld(d);
  renderScript();
});
async function loadScript() {
  if (!id || script.loading || isDirty() || script.saving || script.clash || rec) return;
  const { text: had, rev: hadRev } = script;
  const held = heldDoc(), box = outbox()?.box;
  // 有没交的、等合并的，或正没网：用设备上这份，不拿旧缓存盖它
  if (held && (held.dirty || held.conflict || box.offline)) { takeHeld(held); renderScript(); return; }
  script.loading = true;
  script.loadFailed = false;
  renderScript();
  try {
    const r = await fetch(withBase('/edit/cut/script?' + new URLSearchParams({ id })));
    if (!r.ok) throw new Error();
    const j = await r.json();
    if (typeof j.text !== 'string' || typeof j.from !== 'string' || (!j.partial && typeof j.rev !== 'string')) throw new Error();
    // 读的工夫里改过、存过、撞上冲突的，或者正在写、已经开录：读回来的是旧的，不要
    if (isDirty() || script.saving || script.clash || script.text !== had || script.rev !== hadRev) return;
    if (script.loaded && (rec || document.activeElement === $('script-body'))) return;
    const o = outbox();
    if (o && j.from && !j.partial) await o.box.adopt({ uid: o.uid, id: o.chat, path: j.from, name: '文案' }, j.text).catch(() => {});
    Object.assign(script, { loaded: true, text: j.text, savedText: j.text, from: j.from, rev: j.rev || '', partial: !!j.partial, saveFailed: false });
  } catch {
    if (!script.loaded) script.loadFailed = true;
  } finally {
    script.loading = false;
    renderScript();
  }
}

// 浏览器给 keepalive 的请求限了 64 KB，超了直接发不出去：长稿照普通请求发
const KEEPALIVE_MAX = 60000;
async function writeScript(keepalive) {
  try {
    do {
      const text = script.text, o = script.partial ? null : outbox();
      if (o) {
        const path = script.from || SCRIPT_PATH;
        await o.box.edit({ uid: o.uid, id: o.chat, path, name: '文案' }, text, script.savedText);
        Object.assign(script, { savedText: text, from: path });
        continue;
      }
      const body = JSON.stringify({ id, text, from: script.from, base: script.rev, by: scriptBy, seq: ++scriptSeq });
      const r = await fetch(withBase('/edit/cut/script'), {
        method: 'POST', keepalive: keepalive && new Blob([body]).size <= KEEPALIVE_MAX, headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
        body,
      });
      const j = await r.json();
      if (r.status === 409 && j.conflict) {
        script.clash = j;
        return false;
      }
      if (!r.ok || j.ok !== true || j.stale || typeof j.rev !== 'string' || !j.from) throw new Error();
      Object.assign(script, { savedText: text, from: j.from, rev: j.rev });
    } while (isDirty());
    return true;
  } catch {
    script.saveFailed = true;
    return false;
  }
}

function saveScript(keepalive = false) {
  clearTimeout(script.timer);
  if (script.saving) return script.saving;
  if (!id || !canSave()) return Promise.resolve(script.loaded && !script.clash && !isDirty());
  script.saveFailed = false;
  script.saving = writeScript(keepalive).finally(() => {
    script.saving = null;
    renderScript();
  });
  renderScript();
  return script.saving;
}

function chooseScript(useMine) {
  if (!script.clash) { void loadScript(); return; }
  const { text, rev, from } = script.clash;
  Object.assign(script, { clash: null, savedText: text, rev, from });
  if (useMine) void saveScript();
  else {
    script.text = text;
    script.saveFailed = false;
    renderScript();
  }
}

$('script-a').onclick = () => chooseScript(false);
$('script-b').onclick = () => chooseScript(true);
$('script-save').onclick = () => { void saveScript(); };
$('script-body').addEventListener('input', e => {
  script.text = e.target.value;
  script.saveFailed = false;
  clearTimeout(script.timer);
  if (isDirty() && !script.clash) script.timer = setTimeout(() => { void saveScript(); }, 600);
  renderScript();
});
function flushScripts() {
  if (isDirty()) void saveScript(true);
}
// 回到页面、恢复联网：切走时发的那次可能断在半路，等它有了结果，还有没存上的就再存一次；有冲突的等人选
async function resaveScript() {
  if (script.saving) await script.saving;
  if (isDirty() && !script.clash) await saveScript();
}
window.addEventListener('online', () => { void resaveScript(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushScripts();
  else if (isDirty()) void resaveScript();
  else void loadScript();
});
window.addEventListener('pagehide', flushScripts);

// 交给安卓浮窗的是已确认保存的文案。
$('float').onclick = async () => {
  if ($('float').disabled || rec || opening || uploading) return;
  floating = true;
  renderScript();
  try {
    if (!await saveScript() || rec || opening) return;
    markShoot();
    window.top.postMessage({ catbox: 'prompter', text: script.savedText, title: projectName }, location.origin);
  } finally {
    floating = false;
    renderScript();
  }
};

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
window.addEventListener('message', e => { if (window.parent !== window && e.source !== window.parent) return; if (e.data?.catbox === 'shown') { shell = !!e.data.on; judge(); } });
if ('IntersectionObserver' in window) new IntersectionObserver(es => { onScreen = es.some(e => e.isIntersecting); judge(); }).observe(document.body);
else judge();
document.addEventListener('visibilitychange', judge);

window.cupcatPause = () => {
  for (const a of document.querySelectorAll('audio')) a.pause();
};
window.addEventListener('beforeunload', e => {
  if (rec || uploading || left.length || isDirty() || script.saving) { e.preventDefault(); e.returnValue = ''; }
});

applyLang();
void loadScript();
