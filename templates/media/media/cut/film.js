// 手机端「剪辑」页（/edit/cut/film?id=…&variant=…）：「预览」「素材」两张卡片（素材见文件后半）。预览：没有视频时整页只有一行「还没有视频，视频还没有生成」（body.empty），有了自动换成预览；先显示封面，点播放再加载；
// 等数据（还没出片、网络或电脑没跟上）时画面上压一层转圈和进度；每换上一个新视频都从头放；页面不在前台（外壳说切走、手机划到别的栏、App 退到后台、滚出屏幕）就暂停。
// 向电脑要 720p 预览：苹果的浏览器用 HLS 边出边放，别的（安卓、Chrome）等封装好的 preview.mp4 再放；工程为空时回退看已导出的成片/待审视频。
// 放着放着断了（断网、电脑服务重启、解码出错）：自己重新接上，从断的地方接着放。
const v = document.getElementById('v');
const note = document.getElementById('note');
const vtabs = document.getElementById('vtabs');
const reload = document.getElementById('reload');
const buf = document.getElementById('buf'), bufText = document.getElementById('buf-text');
const bufBar = document.getElementById('buf-bar'), bufFill = bufBar?.firstElementChild;
const vBuf = document.getElementById('v-buf'), vBufFill = vBuf?.firstElementChild;
const dlBox = document.getElementById('dl-box'), dlText = document.getElementById('dl-text'), dlBar = document.getElementById('dl-bar'), dlFill = dlBar?.firstElementChild, dlCancel = document.getElementById('dl-cancel');
const BASE = (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
const here = new URLSearchParams(location.search);
const id = here.get('id') || '';
let variant = here.get('variant') || '';
// turn：换一次版本加一；回话晚到、已经换了版本的不要
let turn = 0, exportState = null, audioHint = '', audioCheckedKey = '';
let key = '', timer = 0, fallbackLoaded = false, preferMp4 = false, streamDuration = 0;
// want：用户按了播放、还想看（暂停或切走就不想了）；stalled：播放器在等数据；rewind：刚换上新视频，开播前回到开头；making：电脑正在生成时的进度那句
let want = false, stalled = false, rewind = false, making = '';

// Chrome 系内核也说自己能放 HLS，但片单还在变长时放一会儿就报解析出错、整个停住：只有苹果的才用
const anyHls = Boolean(v.canPlayType('application/vnd.apple.mpegurl') || v.canPlayType('application/x-mpegURL'));
const canHls = anyHls && !/Chrome|Chromium|Android/.test(navigator.userAgent);
// 断了重接：back 是断在第几秒，tries 是接连几次没接上（过了断的地方几秒才清零：老在同一处坏的不会没完没了地重接）
let back = 0, tries = 0, brokeAt = 0, mending = false;
const TRIES = 6;
// 换上一个新视频：记着回到开头（at 是断了重接的，回到那里）；用户已经按过播放就接着放
function setSrc(src, at = 0) {
  rewind = !at; back = at; stalled = want;
  // 还没有视频时不给控件：安卓会把播放键画成坏图；MP4 只预读元数据即可拿到真实时长和首帧
  v.preload = /\.m3u8(?:$|\?)/i.test(src) ? 'none' : 'metadata';
  v.controls = true;
  v.src = src;
  if (want) v.play().catch(() => {});
  showBuf();
}
v.addEventListener('error', () => {
  if (!v.getAttribute('src')) return;
  const at = v.currentTime || back;
  if (key.endsWith(':hls')) preferMp4 = true;
  key = ''; fallbackLoaded = false; back = brokeAt = at;
  if (++tries > TRIES) {
    clearTimeout(timer); mending = false; want = false; stalled = false; showBuf();
    note.textContent = '预览放不出来，点这里再试一次'; note.classList.add('click');
    note.onclick = () => { tries = 0; want = true; void tick(false); };
    return;
  }
  mending = true; stalled = want; showBuf();
  schedule(Math.min(8000, 500 * 2 ** (tries - 1)));
});
v.addEventListener('timeupdate', () => { if (tries && v.currentTime > brokeAt + 3) tries = 0; });
// 读取视频已缓冲比例（0–100，量不出时返回 -1）
function bufferedPct() {
  const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : streamDuration;
  if (!dur || !v.buffered?.length) return -1;
  const cur = v.currentTime || 0;
  let end = 0;
  for (let i = 0; i < v.buffered.length; i++) {
    const s = v.buffered.start(i), e = v.buffered.end(i);
    if (cur >= s - 0.5 && cur <= e + 0.5) { end = Math.max(end, e); }
    else if (e > end) end = e;
  }
  return Math.max(0, Math.min(100, Math.round((end / dur) * 100)));
}
function paintBufBar() {
  const pct = v.getAttribute('src') ? bufferedPct() : -1;
  if (vBuf && vBufFill) {
    const showThin = pct >= 0 && pct < 100 && !!v.getAttribute('src') && !document.body.classList.contains('empty');
    vBuf.hidden = !showThin;
    if (showThin) vBufFill.style.width = `${pct}%`;
  }
  if (!buf.hidden && bufBar && bufFill) {
    const none = !v.getAttribute('src');
    if (pct >= 0 && !none) {
      bufBar.hidden = false; bufBar.classList.remove('indet'); bufFill.style.width = `${pct}%`;
    } else {
      bufBar.hidden = false; bufBar.classList.add('indet'); bufFill.style.width = '';
    }
  }
  return pct;
}
// 缓冲遮罩：想看但画面还没动起来时显示（还没有视频、在等数据、在跳），并展示已缓冲进度条
function showBuf() {
  const none = !v.getAttribute('src');
  const on = want && (none || stalled || v.seeking || !!v.error);
  buf.hidden = !on;
  const pct = paintBufBar();
  if (on) {
    const head = !none && pct >= 0 ? `正在缓冲 ${pct}%` : '正在缓冲…';
    bufText.textContent = !making ? head : none ? making : pct >= 0 ? `正在缓冲 ${pct}% · ${making}` : `正在缓冲 · ${making}`;
  }
}
// 边出边放的片单播放器会从最新那段开始：换了新视频以后一律回到开头再放
const toStart = () => { if (back && v.readyState >= 1) { const at = back; back = 0; if (Math.abs(v.currentTime - at) > 0.5) v.currentTime = Math.min(at, v.duration || at); } if (rewind && v.readyState >= 1) { rewind = false; if (v.currentTime > 0.2) v.currentTime = 0; } };
v.addEventListener('loadedmetadata', () => { toStart(); showBuf(); });
v.addEventListener('progress', () => { showBuf(); });
v.addEventListener('emptied', () => { paintBufBar(); });
v.addEventListener('play', () => { want = true; toStart(); if (!v.currentSrc) { stalled = true; void tick(false); } showBuf(); });
// 出错时播放器自己会停：不算用户按的暂停，重接上还要接着放
v.addEventListener('pause', () => { if (!v.currentSrc || v.ended || v.error || mending) return showBuf(); want = false; stalled = false; showBuf(); });
// 还没有视频时播放键按不动：点画面就记着想看，出好了自己放
v.addEventListener('click', () => { if (!v.getAttribute('src') && making) { want = true; showBuf(); } });
v.addEventListener('ended', () => { want = false; stalled = false; showBuf(); });
// 只有 waiting 才是画面停下来等数据；stalled 只说下载暂时没动静（缓存够了、安卓 WebView 暂停拉流都会发），画面照放，不能当缓冲
v.addEventListener('waiting', () => { if (!v.paused) { stalled = true; showBuf(); } });
// 画面在走就一定不在缓冲：有的播放器等完数据不补发 playing，靠时间往前走收起遮罩
let lastT = -1;
v.addEventListener('timeupdate', () => { const t = v.currentTime; if (stalled && !v.paused && !v.seeking && lastT >= 0 && t > lastT) { stalled = false; showBuf(); } lastT = t; });
v.addEventListener('playing', () => { mending = false; });
for (const t of ['playing', 'seeked', 'canplay']) v.addEventListener(t, () => { toStart(); if (t !== 'canplay' || !v.paused) stalled = false; showBuf(); });
v.addEventListener('seeking', showBuf);

// 不在前台就暂停：外壳发 { catbox: 'shown', on: false }（切到别的页、手机划到别的栏），App 退到后台、页面滚出屏幕也算
const away = () => { want = false; mending = false; stalled = false; if (!v.paused) v.pause(); showBuf(); };
window.addEventListener('message', e => { if (e.data?.catbox === 'tone' && ['dark', 'light'].includes(e.data.tone)) document.documentElement.dataset.tone = e.data.tone; });
window.addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on === false) away(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) away(); });
window.addEventListener('pagehide', away);
window.addEventListener('blur', () => { if (document.hidden) away(); });
if ('IntersectionObserver' in window) new IntersectionObserver(es => { if (!es.some(e => e.isIntersecting)) away(); }).observe(v);
const spinner = () => { const s = document.createElement('span'); s.className = 'cb-loading inline'; s.setAttribute('aria-label', '正在读'); return s; };
const withBase = u => (typeof u === 'string' && u.startsWith('/') && !u.startsWith('/svc/') ? BASE + u : u);
const fmtDur = sec => {
  const n = Math.round(sec || 0);
  return n >= 60 ? `${Math.floor(n / 60)} 分 ${n % 60} 秒` : `${n} 秒`;
};

window.cupcatPause = away;
// 一打开先放封面（和剪辑清单同一张小图：竖版封面 → 成片一帧 → 原片缩略图），点播放才开始拉视频
if (id) v.poster = withBase(`/api/edit/thumb?id=${encodeURIComponent(id)}&size=big`);

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => tick(false), ms);
}

async function loadVariants() {
  if (!id) return;
  try {
    const r = await fetch(withBase(`/edit/cut/api/variants?id=${encodeURIComponent(id)}`));
    if (!r.ok) return;
    const j = await r.json();
    const list = Array.isArray(j.variants) ? j.variants : [];
    if (list.length <= 1) { vtabs.hidden = true; return; }
    if (!list.some(x => x.id === variant)) variant = j.default || list[0].id;
    vtabs.replaceChildren(...list.map(x => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(x.id === variant));
      b.textContent = x.label || x.id || '默认';
      if (x.label || x.id) b.setAttribute('translate', 'no');
      b.onclick = () => {
        if (x.id === variant) return;
        turn++; exportState = null; audioHint = ''; audioCheckedKey = ''; exportBtn.hidden = true; streamDuration = 0;
        variant = x.id; key = ''; fallbackLoaded = false; preferMp4 = false; back = 0; tries = 0; making = '';
        away(); cancelDownload(); v.removeAttribute('src'); v.controls = false; v.style.aspectRatio = '';
        if (id) v.poster = withBase(`/api/edit/thumb?id=${encodeURIComponent(id)}&size=big`); else v.removeAttribute('poster');
        v.load();
        for (const btn of vtabs.querySelectorAll('button')) btn.setAttribute('aria-selected', String(btn === b));
        note.replaceChildren(spinner()); note.classList.remove('click'); note.onclick = null;   // 等电脑回话：转小圈，不写字
        tick(false);
        void exportCheck(); if (document.body.classList.contains('assets')) void loadAssets();
      };
      return b;
    }));
    vtabs.hidden = false;
  } catch { /* 单版本或服务忙 */ }
}

async function tryDeliverFallback() {
  if (fallbackLoaded) return true;
  if (!id) return false;
  const at = turn;
  try {
    const r = await fetch(withBase(`/edit/cut/deliver?id=${encodeURIComponent(id)}`));
    if (!r.ok) return false;
    const j = await r.json();
    const first = (j.videos || [])[0];
    if (!first?.url || at !== turn) return false;
    fallbackLoaded = true;
    v.hidden = false; document.body.classList.remove('empty');
    setSrc(withBase(first.url), back);
    note.textContent = `已导出的视频：${first.name}`;
    return true;
  } catch { return false; }
}

reload.onclick = () => { key = ''; tries = 0; reload.hidden = true; tick(true); };

async function tick(retry) {
  clearTimeout(timer);
  const ask = new URLSearchParams({ id, variant }), at = turn;
  let s;
  try {
    const r = await fetch(withBase(`/edit/cut/stream?${ask}${retry ? '&retry=1' : ''}`), { headers: { 'X-Cupcat': '1' } });
    if (!r.ok) throw new Error(String(r.status));
    s = await r.json();
  } catch {
    if (at !== turn) return;
    note.textContent = '连不上电脑，稍后重试…';
    note.classList.remove('click'); note.onclick = null;
    schedule(4000);
    return;
  }
  if (at !== turn) return;
  note.classList.remove('click'); note.onclick = null; reload.hidden = true;
  if (s.status === 'none') {
    if (await tryDeliverFallback()) { schedule(10000); return; }
    if (at !== turn) return;
    note.textContent = '还没有视频，视频还没有生成';
    document.body.classList.add('empty');
    schedule(6000);
    return;
  }
  if (s.status === 'failed') {
    note.textContent = s.why === 'doc' ? '剪辑工程读不懂，预览出不来' : '预览没出来，点这里再试一次';
    note.classList.add('click');
    note.onclick = () => tick(true);
    reload.hidden = false;
    return;
  }
  v.hidden = false; document.body.classList.remove('empty');
  if (s.duration > 0) { streamDuration = s.duration; syncTimeline?.(); renderTimelinePins?.(); }
  if (s.width && s.height) v.style.aspectRatio = `${s.width} / ${s.height}`;
  if (s.posterUrl) {
    const nextPoster = withBase(s.posterUrl);
    if (v.getAttribute('poster') !== nextPoster) v.poster = nextPoster;
  }
  // 出好了一律放 MP4（能随便拖）；还在出的只有苹果的浏览器先用 HLS 边出边放，正放着的不中途换
  const pick = s.mp4 && s.mp4Url && key !== `${s.key}:hls` ? { src: withBase(s.mp4Url), tag: `${s.key}:mp4` }
    : (canHls || (anyHls && s.status === 'complete')) && !preferMp4 && s.available && s.url ? { src: withBase(s.url), tag: `${s.key}:hls` } : null;
  if (pick && pick.tag !== key && tries <= TRIES && (v.paused || v.error || !v.currentSrc)) {
    key = pick.tag;
    setSrc(pick.src, v.error ? back : 0);
  }
  making = s.status === 'complete' ? '' : canHls ? `电脑正在生成预览${s.segments ? `，已出 ${s.segments * 2} 秒` : ''}` : `电脑正在生成预览 · ${s.message || '排队中'}`;
  showBuf();
  if (s.status === 'complete') {
    const res = s.width && s.height ? ` · ${Math.min(s.width, s.height)}p 预览` : '';
    note.textContent = `${fmtDur(s.duration)}${res}`;
    if (s.key && s.key !== audioCheckedKey) void runAudioCheck(s.key);
  } else {
    const seg = canHls && s.segments ? ` · 已出 ${s.segments * 2} 秒` : '';
    note.textContent = `电脑正在生成预览 · ${s.message || '排队中'}${seg}`;
  }
  schedule(s.status === 'complete' ? 6000 : 2000);
}

// —— 三张卡片：预览、素材、发布 ——
const cards = document.getElementById('cards');
function showCard(which) {
  document.body.classList.toggle('assets', which === 'assets');
  document.body.classList.toggle('publish', which === 'publish');
  for (const b of cards.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.card === which));
  if (which === 'assets') { away(); void loadAssets(); }
  if (which === 'publish') { away(); void loadPublish(); }
}
for (const b of cards.querySelectorAll('button')) b.onclick = () => showCard(b.dataset.card);

// —— 素材：工程素材表里的，用上的在前；能从手机挑文件传进这条视频的 sources/，再加进素材表 ——
const aList = document.getElementById('a-list'), aSum = document.getElementById('a-sum'), aUp = document.getElementById('a-up');
const pickInput = document.getElementById('pick'), importBtn = document.getElementById('import');
const KIND = { video: '视频', audio: '音频', image: '图片', other: '文件' };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let currentAssets = [];
function refreshAssetSum() {
  const used = currentAssets.filter(m => m.used).length;
  aSum.textContent = currentAssets.length ? `${currentAssets.length} 个素材 · 时间轴上用了 ${used} 个` : '素材';
  if (!currentAssets.length) aList.replaceChildren(el('div', 'a-empty', '还没有素材，点「从手机导入」加进来'));
}
async function deleteAsset(m, row, delBtn) {
  if (!id || delBtn.disabled) return;
  delBtn.disabled = true;
  delBtn.textContent = '删除中…';
  try {
    const r = await fetch(withBase('/edit/cut/assets/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, mediaId: m.id }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      showCueToast(r.status === 409 ? '时间轴上正在用这个素材，不能直接删' : (j.error || '没删掉'));
      delBtn.disabled = false; delBtn.textContent = '删除';
      return;
    }
    row.remove();
    currentAssets = currentAssets.filter(x => x.id !== m.id);
    cueAssets = null;
    refreshAssetSum();
    showCueToast('已移到电脑的废纸篓');
  } catch {
    showCueToast('没删掉');
    delBtn.disabled = false; delBtn.textContent = '删除';
  }
}
async function loadAssets() {
  if (!id) return;
  if (!aList.childElementCount) aList.replaceChildren(spinner());
  const at = turn;
  let list = null, gone = false;
  try { const r = await fetch(withBase(`/edit/cut/assets?${new URLSearchParams({ id, variant })}`)); gone = r.status === 404; if (r.ok) list = (await r.json()).media; } catch { /* 连不上 */ }
  if (at !== turn) return;
  if (!list && !gone) {
    const again = el('button', 'a-act', '重试'), box = el('div', 'a-empty', '没连上');
    again.type = 'button'; again.onclick = () => { aList.replaceChildren(spinner()); void loadAssets(); };
    box.append(again); aList.replaceChildren(box); aSum.textContent = '素材';
    return;
  }
  if (!list) { aList.replaceChildren(el('div', 'a-empty', '这条视频还没有剪辑工程，导入的素材会先放进素材文件夹')); aSum.textContent = '素材'; return; }
  currentAssets = list;
  refreshAssetSum();
  if (!list.length) return;
  aList.replaceChildren(...list.map(m => {
    const row = el('div', 'a-row'), delBtn = el('button', 'a-act a-del', '删除');
    delBtn.type = 'button';
    delBtn.onclick = () => { void deleteAsset(m, row, delBtn); };
    const ico = el('div', 'a-ico', KIND[m.kind] || '文件');
    ico.setAttribute('aria-hidden', 'true');
    if (m.url && (m.kind === 'image' || m.kind === 'video')) {
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => img.remove();
      img.src = withBase(m.kind === 'video' ? `${m.url}${m.url.includes('?') ? '&' : '?'}thumb=1` : m.url);
      ico.append(img);
    }
    const text = el('div', 'a-text'), name = el('div', 'a-name', m.name);
    name.setAttribute('translate', 'no');
    text.append(name, el('div', 'a-meta', [KIND[m.kind] || '文件', m.duration ? fmtDur(m.duration) : ''].filter(Boolean).join(' · ')));
    const badge = el('span', `a-badge${m.used ? ' on' : ''}`, m.missing ? '文件不在了' : m.used ? '已用上' : '没用上');
    row.append(ico, text, badge, delBtn);
    window.swipeDelete(row, delBtn, '删除');
    return row;
  }));
}
// 从手机导入：一个文件一行（小图、大小、进度、剩余时间），排队一个一个传（App 里一次全交给它排队，页面关了一个不丢），传好一个就加进素材表。每行都能取消；没传上的说明原因、留着能重试。
// 列表上面一行写总进度：传到第几个、一共传了多少、还要多久
const WHY = { stall: '一直没有进度，停下了', offline: '跟电脑断开了，没传上' };
const queue = [], jobs = new Set();
const sent = { n: 0, bytes: 0 };   // 这一批里传完、已经从列表上撤掉的：总进度还要算上它们
let running = false;
const fmtSize = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const fmtLeft = sec => (sec >= 90 ? `剩余约 ${Math.round(sec / 60)} 分钟` : `剩余约 ${Math.max(1, Math.round(sec))} 秒`);
const upSum = el('div', 'a-upsum'), upSumText = el('span', '', ''), upSumBar = el('div', 'a-bar'), upSumFill = el('i');
upSum.setAttribute('role', 'status'); upSumBar.append(upSumFill); upSum.append(upSumText, upSumBar); upSum.hidden = true;
aUp.before(upSum);
// 剩余时间按最近一段的速度估：开头几秒不准，先不写
function leftOf(job) {
  const t = (Date.now() - job.started) / 1000;
  if (!job.started || t < 3 || !job.sentBytes || job.size <= 0) return '';
  return fmtLeft((job.size - job.sentBytes) / (job.sentBytes / t));
}
function paintSum() {
  const all = [...jobs], live = all.filter(j => !j.failed);
  if (!live.length) { upSum.hidden = true; sent.n = sent.bytes = 0; return; }
  const total = sent.bytes + live.reduce((n, j) => n + Math.max(0, j.size), 0), done = sent.bytes + live.reduce((n, j) => n + (j.saved ? Math.max(0, j.size) : j.sentBytes || 0), 0);
  const k = total ? Math.round(done / total * 100) : 0;
  const cur = live.find(j => j.sending && j.sentBytes > 0) || live.find(j => j.sending), speed = cur && cur.started ? (cur.sentBytes || 0) / Math.max(1, (Date.now() - cur.started) / 1000) : 0;
  const at = sent.n + (cur ? live.indexOf(cur) + 1 : live.filter(j => j.saved).length);
  const left = speed && (Date.now() - cur.started) > 3000 ? ` · ${fmtLeft((total - done) / speed)}` : '';
  upSumText.textContent = `第 ${Math.max(1, at)}/${sent.n + live.length} 个 · 共 ${k}%${left}`;
  upSumFill.style.width = `${k}%`;
  upSum.hidden = false;
}
// 小图：图片直接显示；视频拿开头一帧
function thumbOf(file, ico) {
  if (!/^(image|video)\//.test(file.type)) return null;
  const url = URL.createObjectURL(file);
  if (file.type.startsWith('image/')) { const img = el('img'); img.alt = ''; img.decoding = 'async'; img.onerror = () => img.remove(); img.src = url; ico.append(img); }
  else { const v = el('video'); v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.onloadedmetadata = () => { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch { /* 读不了就留字 */ } }; v.onerror = () => v.remove(); v.src = url; ico.append(v); }
  return url;
}
// 在安卓 App 里交给 App 后台传（锁屏、切走照样传完），按这条视频分组；页面重开时认回（resumeUploads）
const UP_TAG = `film:${id}`;
// resume：页面重开时 App 里认回的任务（没有 File，只有名字、大小）
function addJob(file, resume = null) {
  const label = resume ? resume.name : window.sendFile.niceName(file), size = resume ? resume.size : file.size;
  const row = el('div', 'a-row'), text = el('div', 'a-text'), name = el('div', 'a-name', label), meta = el('div', 'a-meta'), state = el('span', '', '等着上传'), detail = el('span', 'a-detail', size > 0 ? fmtSize(size) : ''), bar = el('div', 'a-bar'), fill = el('i');
  const retry = el('button', 'a-act', '重试'), cancel = el('button', 'a-act', '取消'), ico = el('div', 'a-ico', '上传');
  retry.type = cancel.type = 'button'; retry.hidden = true;
  meta.setAttribute('role', 'status'); meta.append(state, detail);
  name.setAttribute('translate', 'no'); bar.append(fill); text.append(name, meta, bar); row.append(ico, text, retry, cancel); aUp.append(row);
  const native = !!resume || window.sendFile.native(file);
  const job = { file, label, size, resume, native, row, state, detail, fill, retry, cancel, saved: '', sending: null, sentBytes: 0, started: 0, failed: false, thumb: file ? thumbOf(file, ico) : null };
  const gone = () => { jobs.delete(job); if (job.thumb) URL.revokeObjectURL(job.thumb); row.remove(); paintSum(); };
  job.gone = gone;
  // 已经传到电脑上的（saved）只差加进素材表：重试不再传一遍
  retry.onclick = () => { retry.hidden = true; job.failed = false; state.textContent = '等着上传'; detail.textContent = size > 0 ? fmtSize(size) : ''; start(job); paintSum(); };
  cancel.onclick = () => {
    const at = queue.indexOf(job);
    if (at >= 0) queue.splice(at, 1);
    job.sending?.cancel();
    gone();
  };
  jobs.add(job); start(job);
}
// App 传的直接开始（它自己一个一个来）；网页自己传的排队
function start(job) {
  if (job.native) void runJob(job);
  else { queue.push(job); void runQueue(); }
}
function failJob(job, why) { job.failed = true; job.state.textContent = why; job.detail.textContent = ''; job.fill.style.width = '0'; job.retry.hidden = !job.file && !job.saved; job.cancel.hidden = false; paintSum(); }
async function runJob(job) {
  if (!job.saved) {
    job.state.textContent = job.native ? '等着上传' : '正在上传 0%'; job.sentBytes = 0; job.started = job.native ? 0 : Date.now();
    const onProgress = p => {
      // App 里排着队的还没轮到
      if (job.native && !job.started) { if (!p) return; job.started = Date.now(); }
      const k = Math.round(p * 100), left = leftOf(job);
      job.sentBytes = p * Math.max(0, job.size);
      job.state.textContent = `正在上传 ${k}%`;
      job.detail.textContent = job.size > 0 ? `${fmtSize(job.sentBytes)} / ${fmtSize(job.size)}${left ? ` · ${left}` : ''}` : '';
      job.fill.style.width = `${k}%`;
      paintSum();
    };
    // 认回的任务只能接着看；没传成要重传得重新选文件
    if (job.resume) { const r = job.resume; job.resume = null; job.sending = r.track(onProgress); }
    else if (!job.file) { failJob(job, '没传上，请重新选这个文件'); job.retry.hidden = true; return; }
    else job.sending = window.sendFile({ id, file: job.file, name: job.label, base: BASE, tag: UP_TAG, onProgress });
    paintSum();
    const got = await job.sending.done;
    job.sending = null;
    if (got.why === 'cancel') return;
    if (!got.ok) return failJob(job, WHY[got.why] || got.error || '没传上');
    job.saved = got.name;
  }
  // 已经在电脑上了，只差加进素材表：这一步很快，不给取消；还没有剪辑工程的（404）文件先放在素材文件夹里
  job.cancel.hidden = true; job.fill.style.width = '100%'; job.state.textContent = '正在加进素材'; job.detail.textContent = ''; paintSum();
  // 几个一起传完时一个一个加：同时改素材表会互相盖掉
  const added = adding.then(() => fetch(withBase('/edit/cut/assets'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, names: [job.saved] }), signal: AbortSignal.timeout(120000) }).catch(() => null));
  adding = added;
  const r = await added;
  if (!r || (!r.ok && r.status !== 404)) return failJob(job, '传好了，没加进素材');
  sent.n++; sent.bytes += Math.max(0, job.size);
  job.gone();
  await loadAssets();
}
let adding = Promise.resolve();
async function runQueue() {
  if (running) return;
  running = true;
  try { while (queue.length) await runJob(queue.shift()); } finally { running = false; paintSum(); }
}
// 页面重开（App 在后台传着时页面被收掉过）：认回这条视频在 App 里的上传——传完的直接加进素材表，还在传的接着显示
let resuming = false;
async function resumeUploads() {
  if (resuming || !id) return;
  resuming = true;
  try {
    for (const p of await window.sendFile.pending(UP_TAG)) {
      // 没传成的照样列出来写明原因（页面关着时失败的，不能悄悄没了）
      if (p.state === 'cancelled') { await p.forget(); continue; }
      addJob(null, p);
    }
    paintSum();
  } finally { resuming = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) void resumeUploads(); });
void resumeUploads();
// 「从手机导入」只要图片和视频，手机直接打开照片选择器；「导入其他文件」不限类型，手机打开文件管理器
// （写上音频这些类型，安卓 App 会先弹一个框问从哪选），选回来的再看能不能用
const pickOther = document.getElementById('pick-other');
const USABLE = /\.(mp4|mov|m4v|webm|mkv|m4a|mp3|wav|aac|ogg|opus|flac|png|jpe?g|webp|gif|bmp|heic)$/i;
function importFrom(input) {
  const files = [...input.files];
  input.value = '';
  if (!id) return;
  const ok = files.filter(f => /^(image|video|audio)\//.test(f.type) || USABLE.test(f.name));
  if (ok.length < files.length) showCueToast(`${files.length - ok.length} 个文件没导入：只能用视频、图片和音频`);
  for (const f of ok) addJob(f);
  paintSum();
}
importBtn.onclick = () => pickInput.click();
document.getElementById('import-other').onclick = () => pickOther.click();
for (const input of [pickInput, pickOther]) input.onchange = () => importFrom(input);

// —— 导出：这一版导成发布用的高清成片，导好了「存到手机」（App 存进相册，浏览器流式下载并展示实时进度条） ——
const exportBtn = document.getElementById('export');
let exportTimer = 0, savingExport = false, dlAbort = null, dlHideTimer = 0, dlUrl = '';
const isAndroidApp = () => { try { return !!(window.CatboxAndroid || window.top?.CatboxAndroid); } catch { return false; } };
function setDlProgress({ text = '', pct = -1, indet = false, cancelable = false, autoHideMs = 0 } = {}) {
  clearTimeout(dlHideTimer);
  if (!dlBox) return;
  if (!text) { dlBox.hidden = true; dlCancel.hidden = true; return; }
  dlBox.hidden = false;
  dlText.textContent = text;
  dlCancel.hidden = !cancelable;
  dlBar.classList.toggle('indet', !!indet);
  dlFill.style.width = indet ? '' : `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  if (autoHideMs > 0) dlHideTimer = setTimeout(() => { if (!savingExport) dlBox.hidden = true; }, autoHideMs);
}
function cancelDownload() {
  if (dlAbort) { dlAbort.abort(); dlAbort = null; }
  savingExport = false;
  dlUrl = '';
  setDlProgress({});
}
if (dlCancel) dlCancel.onclick = () => { cancelDownload(); if (exportState) paintExport(exportState); };
function onNativeDownload(d) {
  if (!d || !dlUrl) return;
  if (d.url && !d.url.includes(dlUrl)) return;
  const loaded = Number(d.loaded) || 0, total = Number(d.total) || Number(exportState?.size) || 0;
  if (d.state === 'done') {
    savingExport = false; dlUrl = '';
    setDlProgress({ text: '已存到手机', pct: 100, autoHideMs: 3000 });
    if (exportState) paintExport(exportState);
  } else if (d.state === 'failed' || d.state === 'cancelled') {
    savingExport = false; dlUrl = '';
    setDlProgress(d.state === 'failed' ? { text: '下载没成，再试一次', pct: 0, autoHideMs: 4000 } : {});
    if (exportState) paintExport(exportState);
  } else if (total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    setDlProgress({ text: `正在下载 ${pct}% · ${fmtSize(loaded)} / ${fmtSize(total)}`, pct });
  } else if (loaded > 0) {
    setDlProgress({ text: `正在下载 · ${fmtSize(loaded)}`, indet: true });
  }
}
window.addEventListener('catbox-download', e => onNativeDownload(e.detail));
window.addEventListener('message', e => { if (e.data?.catbox === 'download') onNativeDownload(e.data); });
async function startDownload(s) {
  if (savingExport || !s?.url) return;
  savingExport = true;
  exportBtn.disabled = true;
  const rawUrl = withBase(`${s.url}?download=1`), name = s.name || 'video.mp4', expectedSize = Number(s.size) || 0;
  dlUrl = s.url;
  markSavedExport(s);
  paintExport(s);
  // 安卓 App 内：WebView DownloadListener 只认 HTTP URL（Saver.save 存进相册），保持直链触发并展示下载中进度条；若新版 App 回传 catbox-download 事件会自动切换精确进度
  if (isAndroidApp() || typeof ReadableStream === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    setDlProgress({ text: expectedSize > 0 ? `正在存到手机（${fmtSize(expectedSize)}）…` : '正在存到手机…', indet: true });
    const a = el('a'); a.href = rawUrl; a.download = name; document.body.append(a); a.click(); a.remove();
    dlHideTimer = setTimeout(() => { savingExport = false; if (exportState) paintExport(exportState); setDlProgress({ text: '已存到手机', pct: 100, autoHideMs: 2500 }); }, 3500);
    return;
  }
  const ctrl = new AbortController();
  dlAbort = ctrl;
  setDlProgress({ text: expectedSize > 0 ? `正在下载 0% · 0 KB / ${fmtSize(expectedSize)}` : '正在下载 0%', pct: 0, cancelable: true });
  try {
    const r = await fetch(rawUrl, { signal: ctrl.signal });
    if (!r.ok) throw new Error(String(r.status));
    const total = Number(r.headers.get('content-length')) || expectedSize;
    let blob;
    if (r.body?.getReader) {
      const reader = r.body.getReader(), parts = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.byteLength;
        if (total > 0) {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          setDlProgress({ text: `正在下载 ${pct}% · ${fmtSize(loaded)} / ${fmtSize(total)}`, pct, cancelable: true });
        } else {
          setDlProgress({ text: `正在下载 · ${fmtSize(loaded)}`, indet: true, cancelable: true });
        }
      }
      blob = new Blob(parts, { type: r.headers.get('content-type') || 'video/mp4' });
    } else {
      blob = await r.blob();
    }
    if (ctrl.signal.aborted) return;
    const objUrl = URL.createObjectURL(blob);
    const a = el('a'); a.href = objUrl; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
    dlAbort = null; savingExport = false; dlUrl = '';
    setDlProgress({ text: '已存到手机', pct: 100, autoHideMs: 3000 });
    if (exportState) paintExport(exportState);
  } catch (err) {
    dlAbort = null; savingExport = false; dlUrl = '';
    if (err?.name === 'AbortError') { setDlProgress({}); }
    else { setDlProgress({ text: '下载没成，再试一次', pct: 0, autoHideMs: 4000 }); }
    if (exportState) paintExport(exportState);
  }
}
const EXPORT_SAVED_KEY = 'cupcat.savedExports';
const exportSig = s => (s?.url ? `${s.url}|${s.size || 0}|${s.mtime || 0}` : '');
const readSavedExports = () => { try { const j = JSON.parse(localStorage.getItem(EXPORT_SAVED_KEY) || '{}'); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
const isSavedExport = s => { const k = exportSig(s); return !!k && readSavedExports()[s.url] === k; };
const markSavedExport = s => {
  const k = exportSig(s);
  if (!k) return;
  try {
    const map = readSavedExports();
    map[s.url] = k;
    const keys = Object.keys(map);
    if (keys.length > 60) delete map[keys[0]];
    localStorage.setItem(EXPORT_SAVED_KEY, JSON.stringify(map));
  } catch { /* 隐私模式忽略 */ }
};
// 导出没成的原因（cut-tools.mjs 给的编号）写在底下那行
const EXPORT_WHY = {
  loudness: '还没做响度，先让 Agent 在工程里做好响度再导', loud: '响度没达到目标，让 Agent 调好再导',
  changed: '导出的时候工程改了，重新导一次', interrupted: '上次导到一半断了，重新导一次', failed: '导出没成，再试一次；还不行就让 Agent 看看', offline: '没连上电脑',
};
const exportNote = document.getElementById('export-why');
function setExportNote(text, mode = '') {
  exportNote.textContent = text || '';
  exportNote.classList.toggle('fixing', mode === 'fixing');
  exportNote.classList.toggle('warn', mode === 'warn');
  exportNote.hidden = !text;
}
function sayExport(why, s = null) {
  if (!why) {
    if (audioHint && (!s || s.status === 'idle' || s.status === 'stale')) setExportNote(audioHint, 'warn');
    else setExportNote('');
    return;
  }
  if (s?.status === 'fixing') {
    const label = why === 'loudness' ? '工程尚未做好响度' : '响度未达标';
    const d = s.detail ? `（${s.detail}）` : '';
    const times = s.attempt && s.maxAttempts ? `（第 ${s.attempt}/${s.maxAttempts} 次）` : '';
    setExportNote(`${label}${d}，已自动交给 Agent 调整并重导${times}`, 'fixing');
    return;
  }
  if (s?.exhausted) {
    const d = s.detail ? `（${s.detail}）` : '';
    setExportNote(`已自动请 Agent 调整 ${s.attempt || s.maxAttempts || 2} 次仍未达标${d}，请到对话里查看`, '');
    return;
  }
  const base = EXPORT_WHY[why] || EXPORT_WHY.failed;
  setExportNote(s?.detail && (why === 'loud' || why === 'loudness') ? `${base}（${s.detail}）` : base, '');
}
function paintExport(s) {
  exportState = s;
  exportBtn.hidden = !s || s.status === 'none';
  exportBtn.disabled = savingExport || s?.status === 'running' || s?.status === 'fixing';
  exportBtn.textContent = s?.status === 'running' ? `导出中 ${s.progress || 0}%`
    : s?.status === 'fixing' ? 'Agent 调整响度中…'
    : s?.status === 'done' ? (isSavedExport(s) ? '再存一次' : '存到手机')
    : s?.status === 'failed' ? '导出没成，重试'
    : s?.status === 'stale' ? '重新导出高清版'
    : '导出高清版';
  if (s?.status === 'done') audioHint = '';
  sayExport(s?.status === 'fixing' ? (s.why || 'loud') : s?.status === 'failed' ? (s.why || 'failed') : '', s);
}
async function runAudioCheck(streamKey) {
  if (!id) return;
  audioCheckedKey = streamKey;
  const at = turn;
  let got = null;
  try { const r = await fetch(withBase(`/edit/cut/audio-check?${new URLSearchParams({ id, variant })}`)); if (r.ok) got = await r.json(); } catch { /* 预检失败不打扰预览 */ }
  if (at !== turn || !got || got.status === 'none') return;
  if (got.ok) { audioHint = ''; if (exportState && (exportState.status === 'idle' || exportState.status === 'stale')) setExportNote(''); return; }
  const head = got.why === 'loudness' ? '音频预检：工程尚未做好响度' : `音频预检未达标（${got.detail || '响度或真峰值超限'}）`;
  audioHint = `${head}，点「导出高清版」将自动请 Agent 调整并导出`;
  if (exportState && (exportState.status === 'idle' || exportState.status === 'stale')) setExportNote(audioHint, 'warn');
}
async function exportCheck() {
  clearTimeout(exportTimer);
  if (!id) return;
  const at = turn;
  let got = null;
  try { const r = await fetch(withBase(`/edit/cut/export?${new URLSearchParams({ id, variant })}`)); if (r.ok) got = await r.json(); } catch { /* 下次再看 */ }
  if (at !== turn) return;
  clearTimeout(exportTimer);
  if (got) paintExport(got);
  if (exportState?.status === 'running' || exportState?.status === 'fixing') exportTimer = setTimeout(exportCheck, 2000);
}
exportBtn.onclick = async () => {
  if (exportState?.status === 'done' && exportState.url) {
    void startDownload(exportState);
    return;
  }
  exportBtn.disabled = true;
  clearTimeout(exportTimer);
  const at = turn;
  let got = null;
  try { const r = await fetch(withBase('/edit/cut/export'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant }) }); if (r.ok) got = await r.json(); } catch { /* 下面说 */ }
  if (at !== turn) return;
  if (!got) { exportBtn.disabled = false; sayExport('offline'); return; }
  paintExport(got);
  exportTimer = setTimeout(exportCheck, 1500);
};

void loadVariants();
void tick(false);
void exportCheck();

// —— 预览页可视化时间轴与待改批注（project/cues.json = 本次待执行 delta，AI 改完后自动删掉） ——
const tlCur = document.getElementById('tl-cur');
const tlDur = document.getElementById('tl-dur');
const tlTrack = document.getElementById('tl-track');
const tlProg = document.getElementById('tl-prog');
const tlHead = document.getElementById('tl-head');
const tlPins = document.getElementById('tl-pins');
const cuesTitle = document.getElementById('cues-title');
const cuesList = document.getElementById('cues-list');
const cueMarkBtn = document.getElementById('cue-mark');
const cueSendBtn = document.getElementById('cue-send');
const cueBackdrop = document.getElementById('cue-backdrop');
const cueCtx = document.getElementById('cue-ctx');
const cueAssetsGrid = document.getElementById('cue-assets');
const cueNoteIn = document.getElementById('cue-note-in');
const cueDelBtn = document.getElementById('cue-del');
const cueOkBtn = document.getElementById('cue-ok');
const cueCloseBtn = document.getElementById('cue-close');
const cueCancelBtn = document.getElementById('cue-cancel');
const cueToast = document.getElementById('cue-toast');

let cues = [], cuesRev = '', cuesState = id ? 'loading' : 'error', cuesSaving = false, cuesSending = false;
let captionSegs = [], cueAssets = null, cueAssetsLoading = false, cueAssetsFailed = false;
let editingCue = null, draftMedia = null, cueToastTimer = 0, scrubbing = false;

const totalDur = () => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : streamDuration);
const fmtMark = sec => {
  const s = Math.max(0, Math.floor(Number(sec) || 0)), m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const cueThumbUrl = m => {
  if (!m?.url) return '';
  const u = withBase(m.url);
  return m.kind === 'video' ? `${u}${u.includes('?') ? '&' : '?'}thumb=1` : u;
};
const captionAt = sec => {
  if (!captionSegs.length) return '';
  const hit = captionSegs.find(s => sec >= s.start - 0.3 && sec <= Math.max(s.end, s.start + 0.5) + 0.3);
  if (hit) return hit.text;
  let best = null, bestDiff = Infinity;
  for (const s of captionSegs) { const d = Math.abs(s.start - sec); if (d < bestDiff && d <= 2.5) { bestDiff = d; best = s; } }
  return best ? best.text : '';
};
function showCueToast(text) {
  if (!cueToast) return;
  cueToast.textContent = text;
  cueToast.hidden = false;
  clearTimeout(cueToastTimer);
  cueToastTimer = setTimeout(() => { cueToast.hidden = true; }, 3000);
}
function syncTimeline() {
  const dur = totalDur(), cur = Math.max(0, v.currentTime || 0);
  const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
  if (tlCur) tlCur.textContent = fmtMark(cur);
  if (tlDur) tlDur.textContent = fmtMark(dur);
  if (tlProg) tlProg.style.width = `${pct}%`;
  if (tlHead) tlHead.style.left = `${pct}%`;
  if (tlTrack) {
    tlTrack.setAttribute('aria-valuemax', String(Math.round(dur)));
    tlTrack.setAttribute('aria-valuenow', String(Math.round(cur)));
  }
}
function renderTimelinePins() {
  if (!tlPins) return;
  const dur = totalDur();
  if (!dur || !cues.length) { tlPins.replaceChildren(); return; }
  tlPins.replaceChildren(...cues.filter(c => typeof c.time === 'number').map(cue => {
    const b = el('button', 'tl-pin');
    b.type = 'button';
    b.dataset.cueId = cue.id;
    const pct = Math.max(2, Math.min(98, (cue.time / dur) * 100));
    b.style.left = `${pct}%`;
    b.setAttribute('aria-label', '跳到这个时间点');
    b.onclick = e => {
      e.stopPropagation();
      v.currentTime = cue.time;
      syncMarkBtn(); syncTimeline(); highlightActiveCue();
      cuesList?.querySelector(`.cue-row[data-cue-id="${cue.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    return b;
  }));
}
function syncMarkBtn() {
  if (!cueMarkBtn) return;
  if (cuesState === 'error' && id) {
    cueMarkBtn.disabled = false;
    cueMarkBtn.textContent = '重试批注';
    if (cueSendBtn) cueSendBtn.hidden = true;
    return;
  }
  cueMarkBtn.disabled = !id || cuesState !== 'ready';
  cueMarkBtn.textContent = `＋ 标记 ${fmtMark(v.currentTime || 0)}`;
  if (cueSendBtn) {
    cueSendBtn.hidden = cuesState !== 'ready' || !cues.length;
    cueSendBtn.disabled = cuesSending || cuesSaving;
    cueSendBtn.textContent = cuesSending ? '正在发给 AI…' : '交给 AI 改';
  }
}
function highlightActiveCue() {
  if (!cuesList || !cues.length) return;
  const cur = v.currentTime || 0;
  let activeId = '';
  for (const c of cues) {
    const t = typeof c.time === 'number' ? c.time : -1;
    if (t >= 0 && t <= cur + 0.5) activeId = c.id;
  }
  for (const row of cuesList.querySelectorAll('.cue-row')) row.classList.toggle('active', row.dataset.cueId === activeId);
  if (tlPins) for (const pin of tlPins.querySelectorAll('.tl-pin')) pin.classList.toggle('active', pin.dataset.cueId === activeId);
}
function renderCuesList() {
  if (!cuesList) return;
  if (cuesTitle) cuesTitle.textContent = cues.length ? `待改批注（${cues.length}）` : '待改批注';
  syncMarkBtn();
  syncTimeline();
  renderTimelinePins();
  if (cuesState === 'loading') { cuesList.replaceChildren(spinner()); return; }
  if (cuesState === 'error') { cuesList.replaceChildren(el('p', 'cues-empty', '待改批注没读出来，点右上角重试')); return; }
  const sorted = [...cues].sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9) || (a.offset ?? 0) - (b.offset ?? 0));
  if (!sorted.length) {
    cuesList.replaceChildren(el('p', 'cues-empty', '看预览时点上方按钮，记下这一秒要改的地方'));
    return;
  }
  cuesList.replaceChildren(...sorted.map(cue => {
    const row = el('div', 'cue-row');
    row.dataset.cueId = cue.id;
    const tBtn = el('button', 'cue-time', typeof cue.time === 'number' ? fmtMark(cue.time) : '--:--');
    tBtn.type = 'button';
    tBtn.setAttribute('aria-label', '跳到这个时间点');
    tBtn.onclick = () => {
      if (typeof cue.time === 'number' && Number.isFinite(cue.time)) {
        v.currentTime = cue.time;
        syncMarkBtn();
        syncTimeline();
        highlightActiveCue();
      }
    };
    const main = el('button', 'cue-main');
    main.type = 'button';
    if (cue.media?.name) {
      const thumb = el('div', 'cue-thumb');
      const src = cueThumbUrl(cue.media);
      if (src) {
        const img = el('img'); img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        img.onerror = () => { img.remove(); thumb.textContent = cue.media.kind === 'video' ? '视频' : '图片'; };
        thumb.append(img);
      } else thumb.textContent = cue.media.kind === 'video' ? '视频' : '图片';
      main.append(thumb);
    }
    const info = el('div', 'cue-info');
    const primary = el('div', 'cue-note', cue.note || cue.media?.name || '');
    primary.setAttribute('translate', 'no');
    info.append(primary);
    const subText = (cue.note && cue.media?.name) ? cue.media.name : (cue.after || '');
    if (subText) {
      const sub = el('div', 'cue-sub', subText);
      sub.setAttribute('translate', 'no');
      info.append(sub);
    }
    main.append(info);
    main.onclick = () => openCueSheet(cue);
    row.append(tBtn, main);
    return row;
  }));
  highlightActiveCue();
}

async function loadCues({ silent = false } = {}) {
  if (!id) { cuesState = 'error'; renderCuesList(); return; }
  if (!silent) { cuesState = 'loading'; renderCuesList(); }
  try {
    const r = await fetch(withBase(`/edit/cut/cues?${new URLSearchParams({ id })}`));
    if (!r.ok) throw new Error();
    const j = await r.json();
    if (!Array.isArray(j.cues)) throw new Error();
    cues = j.cues; cuesRev = typeof j.rev === 'string' ? j.rev : ''; cuesState = 'ready';
  } catch { if (!silent) cuesState = 'error'; }
  renderCuesList();
}
async function loadCaptionsForCues() {
  if (!id) return;
  try {
    const r = await fetch(withBase(`/edit/cut/transcript?${new URLSearchParams({ id })}`));
    if (!r.ok) return;
    const j = await r.json();
    if (Array.isArray(j.segments)) captionSegs = j.segments;
  } catch { /* 可选上下文，读不到静默忽略 */ }
}
async function persistCues(next, okText) {
  if (!id || cuesState !== 'ready' || cuesSaving) return false;
  cuesSaving = true; syncCueOk(); if (cueDelBtn) cueDelBtn.disabled = true;
  try {
    const r = await fetch(withBase('/edit/cut/cues'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, base: cuesRev, cues: next }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.conflict && Array.isArray(j.cues)) {
      cues = j.cues; cuesRev = typeof j.rev === 'string' ? j.rev : '';
      renderCuesList(); showCueToast('别处刚改过标记，已刷新，请再点确定');
      return false;
    }
    if (!r.ok || !Array.isArray(j.cues)) throw new Error();
    cues = j.cues; cuesRev = typeof j.rev === 'string' ? j.rev : '';
    renderCuesList();
    if (okText) showCueToast(okText);
    return true;
  } catch {
    showCueToast('标记没存上，请重试');
    return false;
  } finally {
    cuesSaving = false; syncCueOk(); if (cueDelBtn) cueDelBtn.disabled = false;
  }
}
async function loadCueAssets() {
  if (!id || cueAssetsLoading) return;
  cueAssetsLoading = true; cueAssetsFailed = false; renderCueAssets();
  try {
    const r = await fetch(withBase(`/edit/cut/assets?${new URLSearchParams({ id, variant })}`));
    if (r.ok) { const j = await r.json(); cueAssets = Array.isArray(j.media) ? j.media.filter(m => m.kind === 'image' || m.kind === 'video') : []; }
    else if (r.status === 404) cueAssets = [];
    else cueAssetsFailed = true;
  } catch { cueAssetsFailed = true; }
  finally { cueAssetsLoading = false; renderCueAssets(); }
}
function syncCueOk() {
  if (!cueOkBtn) return;
  const noteVal = (cueNoteIn?.value || '').trim();
  cueOkBtn.textContent = cuesSaving ? '正在保存…' : '确定';
  cueOkBtn.disabled = cuesSaving || (!draftMedia?.name && !noteVal);
}
function renderCueAssets() {
  if (!cueAssetsGrid) return;
  if (cueAssetsLoading && !cueAssets) {
    const w = el('div', 'cue-empty'); w.append(spinner()); cueAssetsGrid.replaceChildren(w); return;
  }
  if (cueAssetsFailed && !cueAssets) {
    const w = el('div', 'cue-empty', '素材列表没读出来');
    const retry = el('button', 'c-btn', '重试'); retry.type = 'button'; retry.onclick = () => { void loadCueAssets(); };
    w.append(retry); cueAssetsGrid.replaceChildren(w); return;
  }
  const list = cueAssets || [];
  if (!list.length) { cueAssetsGrid.replaceChildren(el('p', 'cue-empty', '还没有素材，可直接写剪辑指令或先去「素材」导入')); return; }
  cueAssetsGrid.replaceChildren(...list.map(m => {
    const b = el('button', 'cue-pick'); b.type = 'button';
    b.setAttribute('aria-pressed', String(draftMedia?.name === m.name));
    const box = el('div', 'cue-pick-img');
    const src = cueThumbUrl(m);
    if (src) {
      const img = el('img'); img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => { img.remove(); box.textContent = m.kind === 'video' ? '视频' : '图片'; };
      box.append(img);
    } else box.textContent = m.kind === 'video' ? '视频' : '图片';
    const nm = el('div', 'cue-pick-name', m.name); nm.setAttribute('translate', 'no');
    b.append(box, nm);
    b.onclick = () => {
      draftMedia = draftMedia?.name === m.name ? null : { name: m.name, kind: m.kind, ...(m.url ? { url: m.url } : {}) };
      renderCueAssets(); syncCueOk();
    };
    return b;
  }));
}
function openCueSheet(existing = null) {
  if (!cueBackdrop || cuesState !== 'ready') return;
  if (!v.paused) v.pause();
  const time = existing && typeof existing.time === 'number' ? existing.time : Math.round((v.currentTime || 0) * 100) / 100;
  const spoken = existing ? (existing.after || captionAt(time)) : captionAt(time);
  editingCue = existing
    ? { ...existing, time, spoken }
    : { id: `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, time, spoken, isNew: true };
  draftMedia = existing?.media ? { ...existing.media } : null;
  cueCtx.replaceChildren(el('b', '', fmtMark(time)));
  if (spoken) {
    const sp = el('span', '', spoken); sp.setAttribute('translate', 'no');
    cueCtx.append(sp);
  } else {
    cueCtx.append(el('span', '', '当前时间点'));
  }
  cueNoteIn.value = existing?.note || '';
  cueDelBtn.hidden = !existing;
  cueBackdrop.hidden = false;
  syncCueOk(); renderCueAssets(); void loadCueAssets();
}
function closeCueSheet() {
  if (cuesSaving) return;
  if (cueBackdrop) cueBackdrop.hidden = true;
  editingCue = null; draftMedia = null;
}

v.addEventListener('timeupdate', () => { syncMarkBtn(); syncTimeline(); highlightActiveCue(); });
v.addEventListener('seeked', () => { syncMarkBtn(); syncTimeline(); highlightActiveCue(); });
v.addEventListener('loadedmetadata', () => { syncTimeline(); renderTimelinePins(); });
if (tlTrack) {
  const seekAt = e => {
    const dur = totalDur();
    if (!dur) return;
    const rect = tlTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    v.currentTime = Math.round(ratio * dur * 100) / 100;
    syncMarkBtn(); syncTimeline(); highlightActiveCue();
  };
  tlTrack.addEventListener('pointerdown', e => {
    if (e.target.closest('.tl-pin')) return;
    scrubbing = true; tlTrack.setPointerCapture?.(e.pointerId); seekAt(e);
  });
  tlTrack.addEventListener('pointermove', e => { if (scrubbing) seekAt(e); });
  tlTrack.addEventListener('pointerup', () => { scrubbing = false; });
  tlTrack.addEventListener('pointercancel', () => { scrubbing = false; });
}
if (cueMarkBtn) cueMarkBtn.onclick = () => { if (cuesState === 'error' && id) { void loadCues(); return; } openCueSheet(null); };
if (cueSendBtn) cueSendBtn.onclick = async () => {
  if (!id || cuesSending || !cues.length) return;
  cuesSending = true; syncMarkBtn();
  try {
    const r = await fetch(withBase('/edit/cut/cues/apply'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id }),
    });
    if (!r.ok) throw new Error();
    showCueToast('已交给 AI 修改，改完会自动清空');
  } catch {
    showCueToast('没发给对话，请稍后再试');
  } finally {
    cuesSending = false; syncMarkBtn();
  }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && !editingCue) void loadCues({ silent: true }); });
if (cueCloseBtn) cueCloseBtn.onclick = closeCueSheet;
if (cueCancelBtn) cueCancelBtn.onclick = closeCueSheet;
if (cueBackdrop) cueBackdrop.onclick = e => { if (e.target === cueBackdrop) closeCueSheet(); };
window.addEventListener('keydown', e => { if (e.key === 'Escape' && cueBackdrop && !cueBackdrop.hidden) closeCueSheet(); });
if (cueNoteIn) cueNoteIn.addEventListener('input', syncCueOk);
if (cueDelBtn) cueDelBtn.onclick = async () => {
  if (!editingCue || editingCue.isNew || cuesSaving) return;
  if (await persistCues(cues.filter(c => c.id !== editingCue.id), '已取消关联')) closeCueSheet();
};
if (cueOkBtn) cueOkBtn.onclick = async () => {
  if (!editingCue || cuesSaving) return;
  const note = (cueNoteIn.value || '').trim();
  if (!draftMedia?.name && !note) return;
  const cue = {
    id: editingCue.id,
    offset: editingCue.offset || 0,
    time: editingCue.time,
    source: 'timeline',
    before: '',
    after: String(editingCue.spoken || '').slice(0, 24),
    ...(draftMedia?.name ? { media: draftMedia } : {}),
    ...(note ? { note } : {}),
  };
  const next = editingCue.isNew ? [...cues, cue] : cues.map(c => (c.id === cue.id ? cue : c));
  if (await persistCues(next, '已加入待改批注')) closeCueSheet();
};

void loadCues();
void loadCaptionsForCues();

// —— 发布：封面、标题/英文标题/其他文案、标签、排期与各平台发布状态（读写 project/deliverables.json，与电脑端「发布」一致） ——
const publishPane = document.getElementById('publish');
const PLAN_NAMES = [['douyin', '抖音'], ['wechat', '视频号'], ['xiaohongshu', '小红书'], ['bilibili', 'B站'], ['youtube', 'YouTube'], ['x', 'X'], ['tiktok', 'TikTok']];
const STATUS_NAMES = { douyin: '抖音', weixin: '视频号', wechat: '视频号', xiaohongshu: '小红书', bilibili: 'B站', youtube: 'YouTube', tiktok: 'TikTok', weibo: '微博', x: 'X' };
const localStamp = iso => {
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return iso && Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}` : '';
};
const foreignOn = platforms => platforms.includes('tiktok') || platforms.includes('x');
let pubQueue = Promise.resolve(), pubTurn = 0;

function makeCopyBtn(getText, label = '复制') {
  const b = el('button', 'p-cp', label);
  b.type = 'button';
  b.onclick = () => {
    const val = typeof getText === 'function' ? getText() : getText;
    if (!val) return;
    const done = () => {
      b.dataset.done = '1'; b.textContent = '已复制';
      clearTimeout(b._t);
      b._t = setTimeout(() => { delete b.dataset.done; b.textContent = label; }, 1500);
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(val).then(done, () => {});
    else {
      // 局域网 http 打开的页面没有 clipboard 接口：用老办法复制，没复制上不说「已复制」
      const box = document.createElement('textarea'); box.value = val; box.style.cssText = 'position:fixed;opacity:0';
      (b.closest('dialog') || document.body).append(box); box.select();
      const ok = document.execCommand('copy'); box.remove();
      if (ok) done();
    }
  };
  return b;
}

function openCoverViewer(src, name) {
  document.getElementById('pub-viewer')?.close();
  const dialog = el('dialog');
  dialog.id = 'pub-viewer';
  dialog.setAttribute('aria-label', '封面');
  const head = el('div', 'pv-head'), h3 = el('h3', '', name || '');
  if (name) h3.setAttribute('translate', 'no');
  const close = el('button', 'pv-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', '关掉');
  head.append(h3, close);
  const body = el('div', 'pv-body'), img = el('img');
  img.src = src; img.alt = name || '';
  body.append(img);
  dialog.append(head, body);
  close.onclick = () => dialog.close();
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  close.blur();
}

async function loadPublishStatus(box) {
  if (!id) return;
  const projectName = id.startsWith('p:') ? id.slice(2).split('/').pop() || '' : '';
  const get = u => fetch(withBase(u), { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
  const [sr, cr] = await Promise.all([get('/api/edit/sessions?offset=0&limit=200'), get('/api/calendar')]);
  if (!box.isConnected) return;
  // 先按编号认；清单里没有这个编号才按名字认，重名的不猜
  const all = sr?.sessions || [], exact = all.find(x => x.id === id), named = projectName ? all.filter(x => x.title === projectName) : [];
  const s = exact || (named.length === 1 ? named[0] : null);
  if (!s?.scheduled) {
    box.hidden = true;
    return;
  }
  const cal = cr?.videos || [];
  const sameTitle = v => !!(v.title && s.title && (v.title === s.title || v.title.includes(s.title) || s.title.includes(v.title)));
  const byTime = cal.filter(v => v.at === s.when);
  const hit = byTime.filter(sameTitle);
  const got = hit.length ? hit : byTime.length === 1 ? byTime : cal.filter(v => v.scheduled && sameTitle(v));
  const seen = new Map();
  for (const v of got) for (const p of v.platforms || []) if (!seen.has(p.p) || p.at > seen.get(p.p).at) seen.set(p.p, { p: p.p, at: p.at || 0, on: !!p.scheduled });
  const at = Number(s.when) || Math.max(0, ...[...seen.values()].map(x => x.at));
  if (!at && !seen.size) { box.hidden = true; return; }
  const clock = d => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const ms = at - Date.now(), hours = Math.round(ms / 36e5);
  const left = el('p', 'p-left');
  const d0 = new Date(at), year = d0.getFullYear() !== new Date().getFullYear() ? `${d0.getFullYear()} 年 ` : '';
  const togo = ms <= 0 ? '已经到点' : hours < 48 ? `还有 ${Math.max(1, hours)} 小时` : `还有 ${Math.round(ms / 864e5)} 天`;
  if (at) left.textContent = `定在 ${year}${d0.getMonth() + 1} 月 ${d0.getDate()} 日 周${'日一二三四五六'[d0.getDay()]} ${clock(d0)} · ${togo}`;
  const rows = [...seen.values()].map(({ p, at: t, on }) => {
    const row = el('div', 'p-st-row'), d = new Date(t), out = !on && t && t <= Date.now();
    const st = el('span', `p-st${out ? ' out' : ''}`, out ? '已发出' : '已定时');
    const timeEl = el('time', '', t ? (t === at ? clock(d) : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${clock(d)}`) : '');
    row.append(el('b', '', STATUS_NAMES[p] || p), timeEl, st);
    return row;
  });
  box.replaceChildren(...(at ? [left] : []), ...rows);
  box.hidden = false;
}

async function loadPublish() {
  if (!id || !publishPane) return;
  const at = ++pubTurn;
  publishPane.replaceChildren(el('div', 'cb-loading'));
  await pubQueue;
  let m = null;
  try {
    const r = await fetch(withBase(`/edit/cut/deliver?id=${encodeURIComponent(id)}`), { cache: 'no-store' });
    if (r.ok) m = await r.json();
  } catch { /* 连不上 */ }
  if (at !== pubTurn) return;
  if (!m) {
    const box = el('div', 'a-empty', '读不到发布信息');
    const again = el('button', 'a-act', '重试');
    again.type = 'button'; again.onclick = () => void loadPublish();
    box.append(again);
    publishPane.replaceChildren(box);
    return;
  }

  const stateRow = el('div', 'p-state');
  stateRow.setAttribute('role', 'status');
  stateRow.setAttribute('aria-live', 'polite');
  let savedTimer = 0;
  const setState = (text, kind = '') => {
    clearTimeout(savedTimer);
    stateRow.textContent = text;
    if (kind) stateRow.dataset.kind = kind; else delete stateRow.dataset.kind;
    if (kind === 'saved') savedTimer = setTimeout(() => { if (stateRow.dataset.kind === 'saved') { stateRow.textContent = ''; delete stateRow.dataset.kind; } }, 2000);
  };

  const covers = Array.isArray(m.covers) ? m.covers : [];
  const copy = Array.isArray(m.copy) ? m.copy : [];
  const tags = [...(Array.isArray(m.tags) ? m.tags : [])];
  let title = copy.find(c => c.name === '标题')?.text || '';
  let titleEn = copy.find(c => c.name === '英文标题')?.text || '';
  const extraCopy = copy.filter(c => c.name !== '标题' && c.name !== '英文标题');
  const plan = {
    at: m.plan?.at || '',
    platforms: [...(Array.isArray(m.plan?.platforms) ? m.plan.platforms : PLAN_NAMES.map(([p]) => p).filter(p => p !== 'tiktok' && p !== 'x'))],
  };

  const saveDeliver = patch => {
    setState('正在保存…');
    pubQueue = pubQueue.then(async () => {
      const r = await fetch(withBase('/edit/cut/deliver'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
        body: JSON.stringify({ id, ...patch }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setState('已保存', 'saved');
    }).catch(() => setState('没存上', 'err'));
    return pubQueue;
  };

  // 1. 封面
  const secCovers = el('section', 'p-sec');
  const headCovers = el('div', 'p-head');
  headCovers.append(el('h2', '', '封面'));
  secCovers.append(headCovers);
  if (covers.length) {
    const grid = el('div', 'p-covers');
    for (const c of covers) {
      const fig = el('figure', 'p-cover');
      const img = el('img');
      const src = withBase(c.url);
      img.src = src; img.alt = c.name || ''; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => fig.remove();
      const cap = el('figcaption', '', c.name || '');
      cap.setAttribute('translate', 'no');
      fig.append(img, cap);
      fig.onclick = () => openCoverViewer(src, c.name || '');
      grid.append(fig);
    }
    secCovers.append(grid);
  } else {
    secCovers.append(el('p', 'p-none', '还没有封面'));
  }

  // 2. 发布文案（标题、外语平台英文标题、其余配文、标签）
  const secCopy = el('section', 'p-sec');
  const headCopy = el('div', 'p-head');
  headCopy.append(el('h2', '', '发布文案'));
  secCopy.append(headCopy);

  const titleRow = el('div', 'p-field');
  const titleInput = el('input', 'p-input p-input-title');
  titleInput.type = 'text'; titleInput.placeholder = '标题'; titleInput.setAttribute('aria-label', '标题');
  titleInput.setAttribute('translate', 'no'); titleInput.value = title;
  titleInput.addEventListener('change', () => {
    const val = titleInput.value.replace(/\s+/g, ' ').trim();
    titleInput.value = val;
    if (val !== title) { title = val; void saveDeliver({ title }); }
  });
  titleInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); titleInput.blur(); } });
  titleRow.append(titleInput, makeCopyBtn(() => titleInput.value.trim()));
  secCopy.append(titleRow);

  const enRow = el('div', 'p-field');
  const enInput = el('input', 'p-input');
  enInput.type = 'text'; enInput.placeholder = 'English title'; enInput.setAttribute('aria-label', '英文标题');
  enInput.lang = 'en'; enInput.setAttribute('translate', 'no'); enInput.value = titleEn;
  const syncEnVisible = () => { enRow.hidden = !foreignOn(plan.platforms) && !titleEn; };
  syncEnVisible();
  enInput.addEventListener('change', () => {
    const val = enInput.value.replace(/\s+/g, ' ').trim();
    enInput.value = val;
    if (val !== titleEn) { titleEn = val; syncEnVisible(); void saveDeliver({ titleEn }); }
  });
  enInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); enInput.blur(); } });
  enRow.append(enInput, makeCopyBtn(() => enInput.value.trim()));
  secCopy.append(enRow);

  for (const item of extraCopy) {
    const block = el('div', 'p-block');
    const h3 = el('h3', '', item.name || '');
    h3.setAttribute('translate', 'no');
    const bodyP = el('p', '', item.text || '');
    bodyP.setAttribute('translate', 'no');
    block.append(h3, bodyP, makeCopyBtn(item.text || ''));
    secCopy.append(block);
  }

  const tagHead = el('div', 'p-head');
  tagHead.style.marginTop = '12px';
  tagHead.append(el('h2', '', '标签'), makeCopyBtn(() => tags.join(' '), '复制标签'));
  secCopy.append(tagHead);

  const tagRow = el('div', 'p-tags');
  const drawTags = () => {
    const add = el('button', 'p-tag-add', '+');
    add.type = 'button'; add.title = '加标签'; add.setAttribute('aria-label', '加标签');
    add.onclick = () => {
      const box = el('input', 'p-tag-input');
      box.type = 'text'; box.setAttribute('aria-label', '新标签');
      let done = false;
      const finish = keep => {
        if (done) return;
        done = true;
        const val = box.value.replace(/^#/, '').replace(/\s+/g, ' ').trim();
        if (keep && val && !tags.includes(val)) { tags.push(val); void saveDeliver({ tags }); }
        drawTags();
      };
      box.addEventListener('keydown', e => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); finish(true); tagRow.querySelector('.p-tag-add')?.click(); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      box.addEventListener('blur', () => finish(true));
      add.replaceWith(box);
      box.focus();
    };
    tagRow.replaceChildren(...tags.map(t => {
      const chip = el('span', 'p-tag');
      const txt = el('span', 'p-tag-text', t);
      txt.setAttribute('translate', 'no');
      const x = el('button', 'p-tag-x', '×');
      x.type = 'button'; x.title = '删掉这个标签'; x.setAttribute('aria-label', '删掉这个标签');
      x.onclick = () => { tags.splice(tags.indexOf(t), 1); void saveDeliver({ tags }); drawTags(); };
      chip.append(txt, x);
      return chip;
    }), add);
  };
  drawTags();
  secCopy.append(tagRow);

  // 3. 排期与各平台发布状态
  const secPlan = el('section', 'p-sec');
  const headPlan = el('div', 'p-head');
  headPlan.append(el('h2', '', '排期'));
  secPlan.append(headPlan);

  const atRow = el('div', 'p-at-row');
  const when = el('input', 'p-at');
  when.type = 'datetime-local'; when.setAttribute('aria-label', '定时');
  when.value = localStamp(plan.at);
  const clearAt = el('button', 'p-cp', '清空');
  clearAt.type = 'button'; clearAt.hidden = !plan.at;
  when.addEventListener('change', () => {
    const t = when.value ? new Date(when.value) : null;
    const nextAt = t && Number.isFinite(t.getTime()) ? t.toISOString() : '';
    clearAt.hidden = !nextAt;
    if (nextAt !== plan.at) { plan.at = nextAt; void saveDeliver({ plan }); }
  });
  clearAt.onclick = () => {
    when.value = ''; clearAt.hidden = true;
    if (plan.at) { plan.at = ''; void saveDeliver({ plan }); }
  };
  atRow.append(when, clearAt);

  const picks = el('div', 'p-platforms');
  picks.setAttribute('role', 'group'); picks.setAttribute('aria-label', '发到哪些平台');
  for (const [p, name] of PLAN_NAMES) {
    const b = el('button', 'p-plat', name);
    b.type = 'button'; b.dataset.p = p;
    b.setAttribute('aria-pressed', String(plan.platforms.includes(p)));
    b.onclick = () => {
      const on = !plan.platforms.includes(p);
      plan.platforms = PLAN_NAMES.map(([x]) => x).filter(x => (x === p ? on : plan.platforms.includes(x)));
      b.setAttribute('aria-pressed', String(on));
      syncEnVisible();
      void saveDeliver({ plan });
    };
    picks.append(b);
  }
  const statusBox = el('div', 'p-status');
  statusBox.hidden = true;
  secPlan.append(atRow, picks, statusBox);

  publishPane.replaceChildren(stateRow, secCovers, secCopy, secPlan);
  void loadPublishStatus(statusBox);
}
