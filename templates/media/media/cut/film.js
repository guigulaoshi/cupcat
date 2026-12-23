// 手机端「剪辑」页（/edit/cut/film?id=…&variant=…）：「预览」「素材」两张卡片（素材见文件后半）。预览：没有视频时整页只有一行「还没有视频，视频还没有生成」（body.empty），有了自动换成预览；先显示封面，点播放再加载；
// 等数据（还没出片、网络或电脑没跟上）时画面上压一层转圈和进度；每换上一个新视频都从头放；页面不在前台（外壳说切走、手机划到别的栏、App 退到后台、滚出屏幕）就暂停。
// 向电脑要 720p 预览：苹果的浏览器用 HLS 边出边放，别的（安卓、Chrome）等封装好的 preview.mp4 再放；工程为空时回退看已导出的成片/待审视频。
// 放着放着断了（断网、电脑服务重启、解码出错）：自己重新接上，从断的地方接着放。
const v = document.getElementById('v');
const note = document.getElementById('note');
const vtabs = document.getElementById('vtabs');
const reload = document.getElementById('reload');
const buf = document.getElementById('buf'), bufText = document.getElementById('buf-text');
const BASE = (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
const here = new URLSearchParams(location.search);
const id = here.get('id') || '';
let variant = here.get('variant') || '';
// turn：换一次版本加一；回话晚到、已经换了版本的不要
let turn = 0, exportState = null;
let key = '', timer = 0, fallbackLoaded = false, preferMp4 = false;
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
  // 还没有视频时不给控件：安卓会把播放键画成坏图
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
// 缓冲遮罩：想看但画面还没动起来时显示（还没有视频、在等数据、在跳）
function showBuf() {
  const none = !v.getAttribute('src');
  const on = want && (none || stalled || v.seeking || !!v.error);
  buf.hidden = !on;
  if (on) bufText.textContent = !making ? '正在缓冲…' : none ? making : `正在缓冲 · ${making}`;
}
// 边出边放的片单播放器会从最新那段开始：换了新视频以后一律回到开头再放
const toStart = () => { if (back && v.readyState >= 1) { const at = back; back = 0; if (Math.abs(v.currentTime - at) > 0.5) v.currentTime = Math.min(at, v.duration || at); } if (rewind && v.readyState >= 1) { rewind = false; if (v.currentTime > 0.2) v.currentTime = 0; } };
v.addEventListener('loadedmetadata', toStart);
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
        turn++; exportState = null; exportBtn.hidden = true;
        variant = x.id; key = ''; fallbackLoaded = false; preferMp4 = false; back = 0; tries = 0; making = '';
        away(); v.removeAttribute('src'); v.controls = false; v.load();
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
  } else {
    const seg = canHls && s.segments ? ` · 已出 ${s.segments * 2} 秒` : '';
    note.textContent = `电脑正在生成预览 · ${s.message || '排队中'}${seg}`;
  }
  schedule(s.status === 'complete' ? 6000 : 2000);
}

// —— 两张卡片：预览、素材 ——
const cards = document.getElementById('cards');
function showCard(which) {
  document.body.classList.toggle('assets', which === 'assets');
  for (const b of cards.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.card === which));
  if (which === 'assets') { away(); void loadAssets(); }
}
for (const b of cards.querySelectorAll('button')) b.onclick = () => showCard(b.dataset.card);

// —— 素材：工程素材表里的，用上的在前；能从手机挑文件传进这条视频的 sources/，再加进素材表 ——
const aList = document.getElementById('a-list'), aSum = document.getElementById('a-sum'), aUp = document.getElementById('a-up');
const pickInput = document.getElementById('pick'), importBtn = document.getElementById('import');
const KIND = { video: '视频', audio: '音频', image: '图片', other: '文件' };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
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
  const used = list.filter(m => m.used).length;
  aSum.textContent = list.length ? `${list.length} 个素材 · 时间轴上用了 ${used} 个` : '素材';
  if (!list.length) { aList.replaceChildren(el('div', 'a-empty', '还没有素材，点「从手机导入」加进来')); return; }
  aList.replaceChildren(...list.map(m => {
    const row = el('div', 'a-row');
    const ico = el('div', 'a-ico', KIND[m.kind] || '文件');
    ico.setAttribute('aria-hidden', 'true');
    if (m.url && (m.kind === 'image' || m.kind === 'video')) {
      const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => img.remove();
      img.src = withBase(m.kind === 'video' ? `${m.url}?thumb=1` : m.url);
      ico.append(img);
    }
    const text = el('div', 'a-text'), name = el('div', 'a-name', m.name);
    name.setAttribute('translate', 'no');
    text.append(name, el('div', 'a-meta', [KIND[m.kind] || '文件', m.duration ? fmtDur(m.duration) : ''].filter(Boolean).join(' · ')));
    const badge = el('span', `a-badge${m.used ? ' on' : ''}`, m.missing ? '文件不在了' : m.used ? '已用上' : '没用上');
    row.append(ico, text, badge);
    return row;
  }));
}
// 从手机导入：一个文件一行，排队一个一个传，传好一个就加进素材表。每行都能取消；没传上的说明原因、留着能重试
const WHY = { stall: '一直没有进度，停下了', offline: '跟电脑断开了，没传上' };
const queue = [];
let running = false;
function addJob(file) {
  const row = el('div', 'a-row'), text = el('div', 'a-text'), name = el('div', 'a-name', file.name), meta = el('div', 'a-meta', '等着上传'), bar = el('div', 'a-bar'), fill = el('i');
  const retry = el('button', 'a-act', '重试'), cancel = el('button', 'a-act', '取消');
  retry.type = cancel.type = 'button'; retry.hidden = true;
  meta.setAttribute('role', 'status');
  name.setAttribute('translate', 'no'); bar.append(fill); text.append(name, meta, bar); row.append(el('div', 'a-ico', '上传'), text, retry, cancel); aUp.append(row);
  const job = { file, row, meta, fill, retry, cancel, saved: '', sending: null };
  retry.onclick = () => { retry.hidden = true; meta.textContent = '等着上传'; queue.push(job); void runQueue(); };
  cancel.onclick = () => {
    const at = queue.indexOf(job);
    if (at >= 0) queue.splice(at, 1);
    job.sending?.cancel();
    row.remove();
  };
  queue.push(job);
}
function failJob(job, why) { job.meta.textContent = why; job.fill.style.width = '0'; job.retry.hidden = false; job.cancel.hidden = false; }
async function runJob(job) {
  if (!job.saved) {
    job.meta.textContent = '正在上传 0%';
    job.sending = window.sendFile({ id, file: job.file, name: job.file.name, base: BASE, onProgress: p => { const k = Math.round(p * 100); job.meta.textContent = `正在上传 ${k}%`; job.fill.style.width = `${k}%`; } });
    const got = await job.sending.done;
    job.sending = null;
    if (got.why === 'cancel') return;
    if (!got.ok) return failJob(job, WHY[got.why] || got.error || '没传上');
    job.saved = got.name;
  }
  // 已经在电脑上了，只差加进素材表：这一步很快，不给取消；还没有剪辑工程的（404）文件先放在素材文件夹里
  job.cancel.hidden = true; job.fill.style.width = '100%'; job.meta.textContent = '正在加进素材';
  const r = await fetch(withBase('/edit/cut/assets'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, names: [job.saved] }), signal: AbortSignal.timeout(120000) }).catch(() => null);
  if (!r || (!r.ok && r.status !== 404)) return failJob(job, '传好了，没加进素材');
  job.row.remove();
  await loadAssets();
}
async function runQueue() {
  if (running) return;
  running = true;
  try { while (queue.length) await runJob(queue.shift()); } finally { running = false; }
}
importBtn.onclick = () => pickInput.click();
pickInput.onchange = () => {
  const files = [...pickInput.files];
  pickInput.value = '';
  if (!id) return;
  for (const f of files) addJob(f);
  void runQueue();
};

// —— 导出：这一版导成发布用的高清成片，导好了「存到手机」（App 存进相册，浏览器下载） ——
const exportBtn = document.getElementById('export');
let exportTimer = 0;
// 导出没成的原因（cut-tools.mjs 给的编号）写在底下那行
const EXPORT_WHY = {
  loudness: '还没做响度，先让 Agent 在工程里做好响度再导', loud: '响度没达到目标，让 Agent 调好再导',
  changed: '导出的时候工程改了，重新导一次', interrupted: '上次导到一半断了，重新导一次', failed: '导出没成，再试一次；还不行就让 Agent 看看', offline: '没连上电脑',
};
const exportNote = document.getElementById('export-why');
function sayExport(why) { exportNote.textContent = why ? EXPORT_WHY[why] || EXPORT_WHY.failed : ''; exportNote.hidden = !why; }
function paintExport(s) {
  exportState = s;
  exportBtn.hidden = !s || s.status === 'none';
  exportBtn.disabled = s?.status === 'running';
  exportBtn.textContent = s?.status === 'running' ? `导出中 ${s.progress || 0}%` : s?.status === 'done' ? '存到手机' : s?.status === 'failed' ? '导出没成，重试' : s?.status === 'stale' ? '重新导出高清版' : '导出高清版';
  sayExport(s?.status === 'failed' ? s.why || 'failed' : '');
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
  if (exportState?.status === 'running') exportTimer = setTimeout(exportCheck, 2000);
}
exportBtn.onclick = async () => {
  if (exportState?.status === 'done' && exportState.url) {
    const a = el('a'); a.href = withBase(`${exportState.url}?download=1`); a.download = exportState.name || ''; document.body.append(a); a.click(); a.remove();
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
