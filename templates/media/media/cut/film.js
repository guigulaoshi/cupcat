// 手机端「剪辑」页（/edit/cut/film?id=…&variant=…）：「预览」「素材」两张卡片（素材见文件后半）。预览：没有视频时整页只有一行「还没有视频，视频还没有生成」（body.empty），有了自动换成预览；先显示封面，点播放再加载；
// 等数据（还没出片、网络或电脑没跟上）时画面上压一层转圈和进度；每换上一个新视频都从头放；页面不在前台（外壳说切走、手机划到别的栏、App 退到后台、滚出屏幕）就暂停。
// 向电脑要 720p 预览：苹果的浏览器用 HLS 边出边放，别的（安卓、Chrome）等封装好的 preview.mp4 再放；工程为空时回退看已导出的成片/待审视频。
// 放着放着断了（断网、电脑服务重启、解码出错）：自己重新接上，从断的地方接着放。
const v = document.getElementById('v');
const note = document.getElementById('note');
const vtabs = document.getElementById('vtabs');
const reload = document.getElementById('reload');
const buf = document.getElementById('buf'), bufText = document.getElementById('buf-text');
const stage = v.closest('.stage'), tlBuf = document.getElementById('tl-buf'), playBtn = document.getElementById('v-play'), fullBtn = document.getElementById('v-full');
const dlBox = document.getElementById('dl-box'), dlText = document.getElementById('dl-text'), dlBar = document.getElementById('dl-bar'), dlFill = dlBar?.firstElementChild, dlCancel = document.getElementById('dl-cancel');
let noting = false;   // 正在写批注：画面冻在那一帧，不能放、不能拖，也不换新出好的预览
const BASE = (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
const here = new URLSearchParams(location.search);
const id = here.get('id') || '';
let variant = here.get('variant') || '';
// turn：换一次版本加一；回话晚到、已经换了版本的不要
let turn = 0, exportState = null;
let under = false;   // 现在放的这条视频流底下缺着动画和字，要跟现画的那层一起用
let whole = false, liveFails = 0;   // 要整条的视频流（这台手机画不了动画，或现画的那层老是取不到）；换一版、点重试时再试现画
// 改要整条的：正放着的先停在这里转圈（缺动画的画面不接着放），出好了换过去、从这里接着放
const toWhole = () => {
  whole = true; refreshing = true;
  if (!v.paused) { mending = stalled = true; v.pause(); showBuf(); }
  if (under && !window.cupcatLive.on()) { under = false; key = ''; back = v.currentTime; v.removeAttribute('src'); v.load(); }   // 一直没叠上的，不拿缺动画的那条充数
  void tick(false);
};
document.addEventListener('live-bad', () => { if (!whole) toWhole(); });
// 预览只在点「刷新」时换新的：Agent 改着、改完都不动正在看的这一版，批注的时间才对得上。shownKey、shownLive 是现在放的是哪一版；fresh 是有更新的、还没换；stale 是手上这版已经旧了（新的可能还在出），stuck 是新的那版没出来
let refreshing = false, fresh = false, stale = false, stuck = false, shownKey = '', shownLive, shownRev = '', asked = false;
// peek：正在看版本树上的哪个点（空的是现在这一版），span 是选版时来回放的那一段
let peek = '', span = null, tree = null;
let key = '', timer = 0, fallbackLoaded = false, preferMp4 = false, streamDuration = 0;
// want：用户按了播放、还想看（暂停或切走就不想了）；stalled：播放器在等数据；rewind：刚换上新视频，开播前回到开头；making：电脑正在生成时的进度那句
let want = false, stalled = false, rewind = false, making = '';

// Chrome 系内核也说自己能放 HLS，但片单还在变长时放一会儿就报解析出错、整个停住：只有苹果的才用
const anyHls = Boolean(v.canPlayType('application/vnd.apple.mpegurl') || v.canPlayType('application/x-mpegURL'));
const canHls = anyHls && !/Chrome|Chromium|Android/.test(navigator.userAgent);
// 断了重接：back 是断在第几秒，tries 是接连几次没接上（过了断的地方几秒才清零：老在同一处坏的不会没完没了地重接）
let back = 0, tries = 0, brokeAt = 0, mending = false;
const TRIES = 6;
// 播放器自己只往前存一小截：打开预览就把整条下到手机上，下完换成本地那份放，之后不再等网络。
// 一块一块地取，断了从断的那块接着取；正放着、播放器自己存得不多时先让它取，不抢带宽
let held = null;   // { src, got, total, url（下完了才有）, ctl }
const HOLD_PIECE = 2e6, HOLD_MAX = 3e8, HOLD_AHEAD = 10;
let fed = 0;   // 播放器自己上一次取到东西的时候：几秒没动静就不等它了
v.addEventListener('progress', () => { fed = performance.now(); });
// 电脑给了小段的（cut/pieces.js）按小段放、存进手机；badPieces 是小段放不了的那一版，改走整条的
// dead：小段放到一半放不下去了，手上这条不会再动，跟播放器报错一样要换掉
let pcs = null, badPieces = '', dead = false;
const broken = () => !!v.error || dead;
const local = () => (pcs ? pcs.full() : !!held?.url && v.getAttribute('src') === held.url);
function ahead() { const t = v.currentTime; for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) - 0.5 && t <= v.buffered.end(i)) return v.buffered.end(i) >= (v.duration || Infinity) - 0.5 ? Infinity : v.buffered.end(i) - t; return 0; }
let seekAt = 0;   // 正在跳：先让它取（卡住几秒没回来的不再等它）
const hungry = () => (v.seeking && !local() && performance.now() - seekAt < 4000) || performance.now() - fed < 3000 && (v.paused || v.error ? v.readyState < 1 && v.networkState !== 1 : ahead() < HOLD_AHEAD);
function drop() { pcs?.close(); pcs = null; if (!held) return; held.ctl.abort(); held.now?.abort(); if (held.url) URL.revokeObjectURL(held.url); held = null; }
async function hold(src) {
  drop();
  const me = held = { src, got: 0, total: 0, url: '', ctl: new AbortController() }, parts = [], rest = ms => new Promise(r => setTimeout(r, ms));
  let type = 'video/mp4', bad = 0;
  while (!me.total || me.got < me.total) {
    while (me === held && hungry()) await rest(300);
    if (me !== held) return;
    const piece1 = me.now = new AbortController();
    try {
      const r = await fetch(src, { headers: { Range: `bytes=${me.got}-${me.got + HOLD_PIECE - 1}` }, cache: 'no-store', signal: piece1.signal });
      if (r.status !== 206) { void r.body?.cancel(); if (r.status >= 500) throw new Error(String(r.status)); me.ctl.abort(); return; }   // 电脑一时没接上（服务在重启）的过会儿再取；不能一块一块取的，照旧边取边放
      const total = Number(/\/(\d+)$/.exec(r.headers.get('Content-Range') || '')?.[1]) || 0;
      if (!total || total > HOLD_MAX) { me.ctl.abort(); return; }
      const piece = await r.blob();
      if (me !== held) return;
      if (!piece.size) throw new Error('空的');
      type = r.headers.get('Content-Type') || type; parts.push(piece); me.got += piece.size; me.total = total; bad = 0;
      showBuf();
    } catch {
      if (me !== held || me.ctl.signal.aborted) return;
      if (piece1.signal.aborted) continue;   // 给跳转让路停下的：等画面到了从这一块接着取
      await rest(Math.min(5000, 500 * 2 ** bad++));
    }
  }
  me.url = URL.createObjectURL(new Blob(parts, { type }));
  settle();
}
// 换成本地那份：停着、正卡着的当场换；正放得好好的不打断，等它停或卡住再换。写批注时画面冻着，不换
function settle(now = false) {
  if (!held?.url || local() || noting || v.getAttribute('src') !== held.src || !(now || v.paused || stalled)) return;
  setSrc(held.src, rewind ? 0 : back || v.currentTime);
}
// 换上一个新视频：记着回到开头（at 是断了重接的，回到那里）；用户已经按过播放就接着放
function setSrc(src, at = 0, pieces = null) {
  rewind = !at && /\.m3u8(?:$|\?)/i.test(src); back = at; stalled = want; dead = false;   // 只有边出边放的片单会从最新那段开始，别的本来就从头放
  // 不用播放器自带的控件（它也有一条进度条）：播放键、时间、全屏自己画，还没有视频时不出；MP4 只预读元数据即可拿到真实时长和首帧
  v.preload = /\.m3u8(?:$|\?)/i.test(src) ? 'none' : 'metadata';
  stage.classList.add('ready');
  fed = performance.now();
  if (pieces) {
    drop(); v.preload = 'auto';
    pcs = window.cupcatPieces.open({ v, url: src, base: pieces, at, changed: () => showBuf(), broken: () => { badPieces = shownKey; key = ''; back = v.currentTime || at; dead = true; stalled = want; drop(); showBuf(); void tick(false); } });
    v.src = pcs.src;
  } else v.src = held?.src === src && held.url ? held.url : src;
  if (!pieces && !/\.m3u8(?:$|\?)/i.test(src) && held?.src !== src) void hold(src);
  if (want) v.play().catch(() => {});
  showBuf();
}
v.addEventListener('error', () => {
  if (!v.getAttribute('src')) return;
  const at = v.currentTime || back;
  if (pcs) { badPieces = shownKey; drop(); }
  else if (local()) { held.ctl.abort(); URL.revokeObjectURL(held.url); held.url = ''; }   // 本地那份放不了：改回边取边放
  if (key.endsWith(':hls')) preferMp4 = true;
  key = ''; fallbackLoaded = false; back = brokeAt = at;
  if (++tries > TRIES) {
    drop(); mending = false; want = false; stalled = false; showBuf();
    note.textContent = '预览放不出来，点这里再试一次'; note.classList.add('click');
    note.onclick = () => { tries = 0; want = true; void tick(false); };
    schedule(6000);
    return;
  }
  mending = true; stalled = want; showBuf();
  schedule(Math.min(8000, 500 * 2 ** (tries - 1)));
});
v.addEventListener('timeupdate', () => { if (tries && v.currentTime > brokeAt + 3) tries = 0; });
// 读取视频已缓冲比例（0–100，量不出时返回 -1）
function bufferedPct() {
  if (local()) return 100;
  const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : streamDuration;
  if (!dur || !v.buffered?.length) return -1;
  const cur = v.currentTime || 0;
  let end = 0;
  for (let i = 0; i < v.buffered.length; i++) {
    const s = v.buffered.start(i), e = v.buffered.end(i);
    if (cur >= s - 0.5 && cur <= e + 0.5) end = Math.max(end, e);   // 只算接着现在这一刻的：后面零星存着的放不到
  }
  return Math.max(0, Math.min(100, Math.round(Math.max(end / dur, pcs ? pcs.share() : held?.total ? held.got / held.total : 0) * 100)));
}
function paintBufBar() {
  const pct = v.getAttribute('src') ? bufferedPct() : -1;
  tlBuf.style.width = `${Math.max(0, pct)}%`; tlBuf.classList.toggle('full', pct >= 100);   // 进度条上颜色浅一点的那段是缓冲好的
  return pct;
}
// 缓冲遮罩：想看但画面还没动起来时显示（还没有视频、在等数据、在跳），写上缓冲了多少
// asking：刚打开、刚换版本，电脑还没回第一句话
let asking = true;
function showBuf() {
  const none = !v.getAttribute('src'), wait = none && !!id && !document.body.classList.contains('empty') && (asking || !!making);
  const on = wait || (slowSeek && !none) || want && (none || stalled || (v.seeking && !local()) || broken());
  buf.hidden = !on; document.getElementById('buf-stop').hidden = !(none && making);
  const pct = paintBufBar();
  if (on) {
    const head = !none && pct >= 0 && pct < 100 ? `正在缓冲 ${pct}%` : '正在缓冲…';
    bufText.textContent = wait && !making ? '' : !making ? head : none ? making : pct >= 0 ? `正在缓冲 ${pct}% · ${making}` : `正在缓冲 · ${making}`;
  }
}
// 跳到一刻：视频信息还没读到的先记着，读到了就从那里开始，不被「从头放」「从断的地方接着」盖掉
const jump = t => { if (v.readyState < 1) { rewind = false; back = t; } v.currentTime = t; };
// 边出边放的片单播放器会从最新那段开始：换了新视频以后一律回到开头再放
const toStart = () => { if (back && v.readyState >= 1) { const at = back; back = 0; if (Math.abs(v.currentTime - at) > 0.5) v.currentTime = Math.min(at, v.duration || at); } if (rewind && v.readyState >= 1) { rewind = false; if (v.currentTime > 0.2) v.currentTime = 0; } };
v.addEventListener('loadedmetadata', () => { toStart(); showBuf(); });
v.addEventListener('progress', () => { showBuf(); });
v.addEventListener('emptied', () => { if (!v.getAttribute('src')) drop(); paintBufBar(); });
v.addEventListener('play', () => { want = true; toStart(); if (!v.currentSrc) { stalled = true; void tick(false); } settle(true); showBuf(); });
// 出错时播放器自己会停：不算用户按的暂停，重接上还要接着放
v.addEventListener('pause', () => { if (!v.currentSrc || v.ended || v.error || mending) return showBuf(); want = false; stalled = false; settle(); showBuf(); });
// 还没有视频时播放键按不动：点画面就记着想看，出好了自己放
v.addEventListener('click', () => {
  if (v.controls || noting) return;   // 全屏时用播放器自带的
  if (v.getAttribute('src')) { if (v.paused) v.play().catch(() => {}); else v.pause(); }
  else if (making) { want = true; showBuf(); }
});
playBtn.onclick = () => v.play().catch(() => {});
for (const [t, on] of [['play', true], ['pause', false], ['ended', false], ['emptied', false]]) v.addEventListener(t, () => stage.classList.toggle('playing', on));
// 有现画的那层时连它一起全屏（只让视频全屏的话那层就看不见了）
fullBtn.onclick = () => { if (window.cupcatLive?.on() && stage.requestFullscreen) { if (document.fullscreenElement) document.exitFullscreen(); else stage.requestFullscreen().catch(() => {}); } else if (v.requestFullscreen) v.requestFullscreen().catch(() => {}); else v.webkitEnterFullscreen?.(); };
document.addEventListener('fullscreenchange', () => { v.controls = document.fullscreenElement === v; });
v.addEventListener('ended', () => { want = false; stalled = false; showBuf(); });
// 只有 waiting 才是画面停下来等数据；stalled 只说下载暂时没动静（缓存够了、安卓 WebView 暂停拉流都会发），画面照放，不能当缓冲
v.addEventListener('waiting', () => { if (!v.paused) { stalled = true; settle(); showBuf(); } });
// 画面在走就一定不在缓冲：有的播放器等完数据不补发 playing，靠时间往前走收起遮罩
let lastT = -1;
v.addEventListener('timeupdate', () => { const t = v.currentTime; if (stalled && !v.paused && !v.seeking && lastT >= 0 && t > lastT) { stalled = false; showBuf(); } lastT = t; });
v.addEventListener('playing', () => { mending = false; });
for (const t of ['playing', 'seeked', 'canplay']) v.addEventListener(t, () => { toStart(); if (t !== 'canplay' || !v.paused) stalled = false; showBuf(); });
// 跳到别处：后台下载让路，先把那一刻的画面取回来；0.3 秒还没到就转圈，不让人对着旧画面以为没点上
let slowSeek = false, seekTimer = 0;
v.addEventListener('seeking', () => { seekAt = performance.now(); if (!local()) held?.now?.abort(); clearTimeout(seekTimer); seekTimer = setTimeout(() => { slowSeek = v.seeking; showBuf(); }, 300); showBuf(); });
for (const t of ['seeked', 'emptied']) v.addEventListener(t, () => { clearTimeout(seekTimer); if (slowSeek) { slowSeek = false; showBuf(); } });

// 不在前台就暂停：外壳发 { catbox: 'shown', on: false }（切到别的页、手机划到别的栏），App 退到后台、页面滚出屏幕也算
const away = () => { want = false; mending = false; stalled = false; if (!v.paused) v.pause(); showBuf(); };
window.addEventListener('message', e => { if (e.data?.catbox === 'tone' && ['dark', 'light'].includes(e.data.tone)) document.documentElement.dataset.tone = e.data.tone; });
window.addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on === false) away(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) away(); });
window.addEventListener('pagehide', away);
window.addEventListener('blur', () => { if (document.hidden) away(); });
if ('IntersectionObserver' in window) new IntersectionObserver(es => { if (!es.some(e => e.isIntersecting)) away(); }).observe(v);
// 转圈：一整块在等用 spinner()，一行字旁边的小圈用 dot()；大小和样子都是 /loading.css 的
const ring = (tag, cls) => { const s = document.createElement(tag); s.className = cls; s.setAttribute('role', 'status'); s.setAttribute('aria-label', '正在读'); return s; };
const spinner = () => ring('div', 'cb-loading'), dot = () => ring('span', 'cb-loading inline');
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
// 切回来、连上网：马上问一次有没有新的一版，不等下一轮
const wake = () => { if (!document.hidden && id && timer) { void tick(false); exportAgain(); } };
document.addEventListener('visibilitychange', wake);
window.addEventListener('pageshow', wake); window.addEventListener('online', wake);
window.addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on) wake(); });

async function loadVariants() {
  if (!id) return;
  try {
    const r = await fetch(withBase(`/edit/cut/api/variants?id=${encodeURIComponent(id)}`));
    if (!r.ok) return;
    const j = await r.json();
    const list = Array.isArray(j.variants) ? j.variants : [];
    if (list.length && !list.some(x => x.id === variant)) { variant = j.default || list[0].id; renderCuesList(); void loadCaptionsForCues(); }
    if (list.length <= 1) { vtabs.hidden = true; return; }
    vtabs.replaceChildren(...list.map(x => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(x.id === variant));
      b.textContent = x.label || x.id || '默认';
      if (x.label || x.id) b.setAttribute('translate', 'no');
      b.onclick = () => {
        if (x.id === variant || noting) return;
        turn++; saveAfter = false; exportState = null; exportBtn.hidden = true; streamDuration = 0;
        whole = false; liveFails = 0; refreshing = asked = fresh = stale = stuck = stopping = exportBar = false; shownKey = shownRev = ''; shownLive = undefined; peek = ''; span = null; tree?.shut(); drawShots(); hideChanges(); lane.reset(); syncReload();
        variant = x.id; key = ''; fallbackLoaded = false; preferMp4 = false; back = 0; tries = 0; making = '';
        away(); cancelDownload(); v.removeAttribute('src'); stage.classList.remove('ready'); v.style.aspectRatio = '';
        if (id) v.poster = withBase(`/api/edit/thumb?id=${encodeURIComponent(id)}&size=big`); else v.removeAttribute('poster');
        v.load();
        for (const btn of vtabs.querySelectorAll('button')) btn.setAttribute('aria-selected', String(btn === b));
        note.textContent = ''; note.classList.remove('click'); note.onclick = null; asking = true; showBuf();   // 等电脑回话：画面正中转圈
        tick(false);
        renderCuesList(); void loadCaptionsForCues();   // 批注、字幕、素材都跟着版本走
        void syncDetails(); void exportCheck(); if (document.body.classList.contains('assets')) void loadAssets();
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
    // 成片不是工程的哪一版：工程有了预览要换得回来，这时提的批注也不记版本
    key = shownKey = shownRev = ''; shownLive = undefined; under = false; window.cupcatLive?.off();
    v.hidden = false; document.body.classList.remove('empty');
    setSrc(withBase(first.url), back);
    note.textContent = `已导出的视频：${first.name}`;
    return true;
  } catch { return false; }
}

let halted = false;   // 用户自己停下的（不是没出来）
let coming = '';   // 新的一版出到百分之几
// 预览正在生成：不想等了随时能停，以前出好的照看
const stopBtns = [document.getElementById('buf-stop'), document.getElementById('v-stop')];
let ending = false, working = false;
for (const b of stopBtns) b.onclick = async e => {
  e.stopPropagation(); if (ending) return;
  ending = true; for (const x of stopBtns) { x.disabled = true; x.textContent = '正在停下…'; }
  const r = await fetch(withBase('/edit/cut/stream/cancel'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant: peek ? `${variant}~${peek}` : variant }) }).then(x => x.ok, () => false);
  ending = false; for (const x of stopBtns) { x.disabled = false; x.textContent = '取消'; }
  if (!r) return showCueToast('没停下来，再试一次');
  refreshing = asked = false; void tick(false);
};
function syncReload() { document.getElementById('v-stop').hidden = !stale || fresh || stuck || working; reload.querySelector('.r-t').textContent = refreshing ? '刷新中…' : fresh ? '有新的预览，点此刷新' : '刷新'; reload.classList.toggle('on', refreshing); reload.disabled = refreshing; reload.toggleAttribute('data-new', fresh && !refreshing); newer.hidden = !stale; newer.disabled = !(fresh || stuck) || refreshing; newer.querySelector('b').textContent = refreshing && fresh ? '正在换…' : fresh ? '看新版' : halted && stuck ? '新版停下了，点此接着' : working ? 'Agent 正在改' : stuck ? '新版没出来，点此再试' : `新版正在生成${coming ? ` ${coming}%` : ''}`; }
// 手上这版旧了：画面上一直写着，免得对着旧的那版看、白提批注
const newer = document.getElementById('v-new'); newer.onclick = () => reload.click();
reload.onclick = () => { whole = false; liveFails = 0; tries = 0; refreshing = asked = true; syncReload(); void tick(true); };

// 一直问下去：不管这一轮回什么、有没有出错，都排好下一轮，不然电脑出了新的一版手机永远不知道
async function tick(retry) {
  clearTimeout(timer); timer = 0;
  try { await ask(retry); } catch (e) { console.error('预览：这一轮没问成', e); }
  if (!timer) schedule(6000);
}
// 电脑回的话：现在这一版还没出好、手上又什么都没有，先放以前出好的那一份（s.old），再照现在这一版的情况说
async function ask(retry) {
  const seen = peek ? `${variant}~${peek}` : variant, query = new URLSearchParams({ id, variant: seen, ...(whole ? { whole: '1' } : {}) }), at = turn, was = peek;
  let s;
  try {
    const r = await fetch(withBase(`/edit/cut/stream?${query}${retry ? '&retry=1' : ''}`), { headers: { 'X-Cupcat': '1' } });
    if (!r.ok) throw new Error(String(r.status));
    s = await r.json();
  } catch {
    if (at !== turn || was !== peek) return;
    note.textContent = '连不上电脑，稍后重试…';
    note.classList.remove('click'); note.onclick = null;
    asking = false; showBuf(); schedule(4000);
    return;
  }
  if (at !== turn || was !== peek) return;
  asking = false;
  if (!peek && (s.rev || s.status) !== exportRev) { if (exportRev) exportAgain(); exportRev = s.rev || s.status; }
  if (s.old && !peek && !v.getAttribute('src')) await take({ ...s.old, busy: s.busy, ask: s.ask }, at, seen, s.old.key);
  if (at === turn && was === peek) await take(s, at, seen);
}
async function take(s, at, seen, old = '') {
  note.classList.remove('click'); note.onclick = null; stuck = false;
  if (!peek && s.ask !== undefined) void tree?.ask(s.ask);
  const has = !!v.getAttribute('src');
  // Agent 还在剪：先不出预览。已经放着一版的照看；点了刷新的，按现在剪到的样子出一版
  working = s.status === 'working'; document.body.classList.toggle('working', working && !has);
  if (s.status === 'working') {
    making = ''; stale = has && !!shownKey && s.old?.key === shownKey;   // 工程已经改过了，放着的是以前出好的那版
    note.textContent = has ? '' : 'Agent 正在改，改完自动出预览';
    if (!has) document.body.classList.add('empty');
    syncReload(); showBuf(); clearTimeout(timer); timer = setTimeout(() => tick(refreshing && has), refreshing && has ? 1500 : 4000);
    return;
  }
  if (s.status === 'none') {
    // 工程一时是空的、没找着：手上有这一版的预览就照看，不拿成片顶替
    if (has && !fallbackLoaded && !broken()) { note.textContent = ''; making = ''; if (asked) showCueToast('现在没有新的预览'); refreshing = asked = false; syncReload(); showBuf(); schedule(6000); return; }
    if (await tryDeliverFallback()) { schedule(10000); return; }
    if (at !== turn) return;
    note.textContent = '还没有视频，视频还没有生成';
    refreshing = asked = false; syncReload();
    document.body.classList.add('empty');
    schedule(6000);
    return;
  }
  if (s.status === 'failed') {
    if (s.key) stale = has && !!shownKey && s.key !== shownKey;
    // 改到一半的样子出不来是常事（挡脸还没补完这类）：Agent 还在改、手上又有一版能看，就不说，接着等它改完
    if (s.busy && has) { note.textContent = ''; making = ''; if (refreshing && asked) showCueToast('Agent 还在改，改完再刷新'); refreshing = asked = false; syncReload(); schedule(4000); return; }
    stuck = true; fresh = false;
    halted = s.why === 'stopped'; making = '';
    note.textContent = halted ? (has ? '' : '预览停下了，点这里接着生成') : s.why === 'doc' ? '剪辑工程读不懂，预览出不来' : s.why === 'cover' ? '有几段还没找过脸，怕露出来先不出预览。让 Agent 找一遍脸就好' : '预览没出来，点这里再试一次';
    note.classList.add('click');
    note.onclick = () => tick(true);
    refreshing = asked = false; syncReload(); showBuf();
    return;
  }
  halted = false;
  v.hidden = false; document.body.classList.remove('empty');
  // 试了几次放不出来的：不再重接它，等用户点；出了新的一版就重新来过
  if (tries > TRIES) { if (s.key === shownKey && !refreshing) { note.textContent = '预览放不出来，点这里再试一次'; note.classList.add('click'); note.onclick = () => { tries = 0; want = true; void tick(false); }; schedule(6000); return; } tries = 0; }
  // 有更新的一版：不换，等点「刷新」
  const same = s.key === shownKey && (s.live || '') === shownLive;
  if (same) fresh = false;
  stale = has && !!shownKey && shownLive !== undefined && !same;
  if (has && shownKey && shownLive !== undefined && !same && !refreshing && !broken()) {
    fresh = s.status === 'complete'; making = ''; coming = /(\d+)%/.exec(s.message || '')?.[1] || '';
    if (fresh && s.piecesUrl && window.cupcatPieces?.ok) void window.cupcatPieces.warm({ url: withBase(s.piecesUrl), base: withBase(s.pieceBase), clear: () => !pcs || pcs.full() }); note.textContent = '';
    syncReload(); showBuf(); schedule(fresh ? 6000 : 3000);
    return;
  }
  if (same && refreshing && s.status === 'complete') { if (asked) showCueToast('已经是最新的'); refreshing = asked = false; }
  syncReload();
  if (s.duration > 0) { streamDuration = s.duration; syncTimeline?.(); renderTimelinePins?.(); }
  if (s.width && s.height && !noting) v.style.aspectRatio = `${s.width} / ${s.height}`;
  // 动画和字由手机现画；这台手机画不了的、画的时候出错的（live-bad），改要整条的视频流
  // 视频流和现画的那层一起换：缺动画的那条在放，要换的整条没出好以前那层先留着；整条的在放，先不叠，停下来换了再叠
  const swap = under && !s.live && has;
  if (s.posterUrl) {
    const nextPoster = withBase(s.posterUrl);
    if (v.getAttribute('poster') !== nextPoster) v.poster = nextPoster;
  }
  // 出好了一律放 MP4（能随便拖）；还在出的只有苹果的浏览器先用 HLS 边出边放，正放着的不中途换
  // 有小段的先用小段：没出完也能放，出一段看一段；手上已经有一版在看的，等新的出完再换
  const pick = s.piecesUrl && window.cupcatPieces?.ok && s.key !== badPieces && (s.status === 'complete' || !has || key === `${s.key}:pieces`) ? { src: withBase(s.piecesUrl), tag: `${s.key}:pieces`, pieces: withBase(s.pieceBase) }
    : s.mp4 && s.mp4Url && key !== `${s.key}:hls` ? { src: withBase(s.mp4Url), tag: `${s.key}:mp4` }
    : (canHls || (anyHls && s.status === 'complete')) && !preferMp4 && s.available && s.url ? { src: withBase(s.url), tag: `${s.key}:hls` } : null;
  const change = !!pick && pick.tag !== key && !(noting && has && !v.error) && tries <= TRIES && (swap ? s.status === 'complete' : refreshing || v.paused || broken() || !v.currentSrc);
  if (change) {
    const newer = has && !!shownKey && s.key !== shownKey;
    key = pick.tag; under = !!s.live; shownKey = s.key; fallbackLoaded = false;
    if (swap) window.cupcatLive?.off();
    setSrc(pick.src, broken() || !has ? back : swap || newer ? v.currentTime : 0, pick.pieces);   // 刷新换的从看到的地方接着
    if (newer) { if (!peek) void loadCaptionsForCues(); fresh = false; }
    if (s.key === shownKey) stale = false;
  }
  // 现画的那层跟着视频流一起换：新的还没换上，先不动它
  if (!(noting && has) && (change || !shownKey || s.key === shownKey) && (change || !(s.live && !under && has && !v.paused)) && (change || !swap)) {
    const want = s.live || '';
    shownLive = want;
    void window.cupcatLive?.sync(s.live, { id, variant: seen, seconds: s.duration, key: old }).then(ok => { liveFails = 0; return ok; }, () => { shownLive = undefined; return ++liveFails < 3; }).then(ok => {
      if (!ok && at === turn) toWhole();
    });
  }
  if (s.key === shownKey && (s.live || '') === shownLive) { refreshing = asked = stale = fresh = false; syncReload(); }
  if (s.key === shownKey) void pcs?.refresh();
  if (s.key === shownKey && !peek && s.rev) shownRev = s.rev;
  if (s.key === shownKey) { drawShots(s.shots, s.duration); void loadChanges(s.duration, s.rev, s.busy); }
  making = s.status === 'complete' ? '' : canHls ? `电脑正在生成预览${s.segments ? `，已出 ${s.segments * 2} 秒` : ''}` : `电脑正在生成预览 · ${s.message || '排队中'}`;
  showBuf();
  if (peek && s.status === 'complete' && s.key === shownKey && span && !span.on) { span.on = true; v.currentTime = span.from; want = true; v.play().catch(() => { want = false; if (span) v.currentTime = span.from + (span.to - span.from) * 0.6; }); }   // 自己弹出来的浏览器不让自动放：停在这一段中间，看得出是什么
  if (s.status === 'complete') {
    note.textContent = '';   // 出好了不用说什么（时长在画面上），这一行收起来
  } else {
    const seg = canHls && s.segments ? ` · 已出 ${s.segments * 2} 秒` : '';
    note.textContent = v.getAttribute('src') ? `电脑正在生成预览 · ${s.message || '排队中'}${seg}` : '';   // 还没有画面的，画面正中写着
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
  if (!currentAssets.length) aList.replaceChildren(el('div', 'a-empty', '还没有素材，点「导入素材」加进来'));
}
// 一条素材的「详情」：上面放原片，紧挨着一条能拖的进度条，绿的几秒适合剪进片子、红的不适合；再往下是 AI 看过写下的、对剪辑有用的话
const clockOf = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
// 每条素材的详情先同步到手机上：打开页面就取一份（存在本机，下回打开先用着），开着的时候隔一阵对一遍，没变的只回一句；点「详情」当场出
const details = { of: '', rev: '', map: new Map(), list: null }, detailsKey = () => `cupcat.details.${id}|${variant}`;
function useDetails(got, save = false) {
  details.of = detailsKey(); details.rev = got?.rev || ''; details.list = Array.isArray(got?.media) ? got.media : null; details.map = new Map((details.list || []).map(d => [d.id, d]));
  if (save) try { localStorage.setItem(details.of, JSON.stringify(got)); } catch { /* 存不下就只放内存里 */ }
}
function readDetails() { if (details.of === detailsKey()) return; let had = null; try { had = JSON.parse(localStorage.getItem(detailsKey()) || 'null'); } catch { /* 坏了当没有 */ } useDetails(had); }
let detailsTimer = 0;
async function syncDetails() {
  clearTimeout(detailsTimer);
  if (!id) return;
  readDetails();
  const of = detailsKey(), got = document.hidden ? null : await fetch(withBase(`/edit/cut/assets/detail?${new URLSearchParams({ id, variant, have: details.rev })}`)).then(r => (r.ok ? r.json() : null), () => null);
  if (of === detailsKey() && Array.isArray(got?.media)) useDetails(got, true);   // 等的时候换了版本的不算数，下一轮取新的
  clearTimeout(detailsTimer); detailsTimer = setTimeout(() => void syncDetails(), details.list?.some(d => d.looking || d.reviewing) ? 5000 : 30000);
}
async function openDetail(m) {
  document.getElementById('a-detail')?.close();
  const box = el('dialog'), head = el('div', 'pv-head'), h3 = el('h3', '', m.name), shut = el('button', 'pv-close', '×'), body = el('div', 'ad-body'), inVariant = variant;
  box.id = 'a-detail'; box.setAttribute('aria-label', '素材详情'); h3.setAttribute('translate', 'no'); shut.type = 'button'; shut.setAttribute('aria-label', '关掉');
  head.append(h3, shut); body.append(spinner()); box.append(head, body);
  shut.onclick = () => box.close(); box.onclick = e => { if (e.target === box) box.close(); };
  let timer = 0, film = null, bar = null, asked = false, last = '';
  box.addEventListener('close', () => { clearTimeout(timer); film?.pause?.(); film?.removeAttribute('src'); film?.load?.(); if (box.contains(toast)) document.body.append(toast); box.remove(); });
  // 弹窗盖在最上面：提示也搬进来，不然看不见
  const toast = document.getElementById('cue-toast');
  const top = el('div', 'ad-top'), words = el('div', 'ad-words');
  document.body.append(box); if (toast) box.append(toast); box.showModal(); shut.blur();
  const read = () => fetch(withBase(`/edit/cut/assets/detail?${new URLSearchParams({ id, variant: inVariant, media: m.id })}`)).then(r => (r.ok ? r.json() : null), () => null);
  const seek = (t, play = false) => { if (!film || m.kind !== 'video') return; film.currentTime = t; if (play) film.play().catch(() => {}); };
  // 原片和它底下那条进度条：点画面放、停，进度条点哪看哪、能拖
  function player(d) {
    if (m.kind !== 'video') { film = el('img'); film.alt = ''; film.src = withBase(d.url || m.url || ''); return [film]; }
    const view = el('div', 'ad-view'), go = el('button', 'v-play'), time = el('span', 'ad-time'), row = el('div', 'ad-row'), head = el('span', 'ad-head'), total = () => film.duration || bar.total || 0;
    film = el('video'); film.playsInline = true; film.preload = 'metadata'; film.poster = withBase(`${m.url}${m.url.includes('?') ? '&' : '?'}thumb=1`); if (d.url) film.src = withBase(d.url);
    go.type = 'button'; go.setAttribute('aria-label', '播放视频'); go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>';
    bar = el('div', 'ad-bar'); bar.segs = el('div', 'ad-segs'); bar.append(bar.segs, head); bar.setAttribute('role', 'slider'); bar.setAttribute('aria-label', '播放位置'); bar.tabIndex = 0; time.setAttribute('translate', 'no');
    const tell = () => { const t = film.currentTime || 0; head.style.left = `${total() ? Math.min(100, t / total() * 100) : 0}%`; time.textContent = `${clockOf(t)} / ${clockOf(total())}`; bar.setAttribute('aria-valuenow', String(Math.round(t))); bar.setAttribute('aria-valuemax', String(Math.round(total()))); };
    bar.tell = tell;
    const toggle = () => { if (film.paused) film.play().catch(() => {}); else film.pause(); };
    view.onclick = toggle; for (const t of ['play', 'pause', 'ended']) film.addEventListener(t, () => view.classList.toggle('playing', !film.paused && !film.ended));
    for (const t of ['timeupdate', 'seeking', 'loadedmetadata']) film.addEventListener(t, tell);
    // 放着的时候每一帧都挪，不一顿一顿
    film.addEventListener('play', () => { const step = () => { if (film.paused || !box.isConnected) return; tell(); requestAnimationFrame(step); }; step(); });
    film.addEventListener('error', () => { if (film.getAttribute('src')) showCueToast('这台手机放不了这条原片，分析照样能看'); });
    let resume = false;
    const drag = e => { const b = bar.getBoundingClientRect(); film.currentTime = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * total(); tell(); };
    bar.onpointerdown = e => { bar.setPointerCapture?.(e.pointerId); resume = !film.paused; film.pause(); drag(e); };
    bar.onpointermove = e => { if (e.buttons) drag(e); };
    bar.onpointerup = bar.onpointercancel = () => { if (resume) film.play().catch(() => {}); resume = false; };
    bar.onkeydown = e => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); film.currentTime = Math.max(0, Math.min(total(), film.currentTime + by)); } };
    view.append(film, go); row.append(time, el('span', 'ad-key ok', '适合用'), el('span', 'ad-key no', '不适合'), el('span', 'ad-key in', '用进片子了'));
    return [view, bar, row];
  }
  function paintBar(d) {
    if (!bar) return;
    bar.total = d.seconds || d.duration || 0; bar.classList.toggle('none', !d.fit); bar.parentElement?.classList.toggle('nofit', !d.fit);
    bar.segs.replaceChildren(...(d.fit || []).map(p => { const i = el('i', p.ok ? 'ok' : 'no'); i.style.left = `${p.from / bar.total * 100}%`; i.style.width = `${(p.to - p.from) / bar.total * 100}%`; return i; }), ...d.used.filter(u => u.to > u.from).map(u => { const i = el('i', 'in'); i.style.left = `${Math.max(0, u.from / bar.total * 100)}%`; i.style.width = `${(u.to - u.from) / bar.total * 100}%`; return i; })); bar.parentElement?.classList.toggle('noin', !bar.segs.querySelector('.in')); bar.tell();
  }
  const part = (from, to, words, good, mine = false) => { const b = el('button', 'ad-part'), t = el('span', '', words); b.type = 'button'; if (mine) t.setAttribute('translate', 'no'); const time = el('b', '', `${clockOf(from)}–${clockOf(to)}`); time.setAttribute('translate', 'no'); b.append(time, t, ...(good == null ? [] : [el('i', good ? 'good' : 'bad')])); b.onclick = () => seek(from, true); return b; };
  function paint(d) {
    if (asked && d.note && !d.note.old) asked = false;
    const key = JSON.stringify([d.fit, d.used, d.note, d.looking, d.reviewing, d.unsent, asked]);
    if (key === last) return;
    last = key;
    if (!film) { top.append(...player(d)); body.replaceChildren(top, words); }
    paintBar(d);
    const rest = [], line = (name, text) => { const p = el('p', 'ad-say'), t = el('span', '', text); t.setAttribute('translate', 'no'); p.append(el('b', '', name), t); return p; };
    // 换过文件的，以前写的话不一定对了：当还没看过，旧的照列
    if (asked || d.reviewing) { const w = el('p', 'ad-say'); w.append(dot(), d.reviewing === 'wait' && !asked ? '排着，等会儿让 AI 看' : 'AI 正在看，看完自己出现在这里'); rest.push(w); }
    else if (d.unsent) rest.push(el('p', 'ad-say', '没交给 Agent，点下面再试一次'));
    if (d.note) {
      const say = el('p', 'ad-say', d.note.summary); say.setAttribute('translate', 'no'); rest.push(say);
      if (d.note.old) rest.push(el('p', 'ad-say', '这条素材后来换过，上面是以前看的'));
      for (const [k, name] of [['use', '适合用在'], ['warn', '注意'], ['sound', '声音'], ['who', '有谁']]) if (d.note[k]) rest.push(line(name, d.note[k]));
      if (d.note.parts.length) rest.push(el('h4', '', '每一段'), ...d.note.parts.map(p => part(p.from, p.to, p.text, p.good, true)));
    }
    if ((!d.note || d.note.old) && !asked && !d.reviewing) {
      if (!d.note && !d.unsent) rest.push(el('p', 'ad-say', 'AI 还没看过这条拍了什么'));
      const ask = el('button', 'ad-ask', '让 AI 看一遍'); ask.type = 'button'; ask.onclick = async () => {
        ask.disabled = true; ask.textContent = '正在交给 Agent…';
        const r = await fetch(withBase('/edit/cut/assets/detail'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant: inVariant, media: m.id }) }).then(async x => ({ ok: x.ok, j: await x.json().catch(() => ({})) }), () => null);
        if (!r?.ok) { ask.disabled = false; ask.textContent = '让 AI 看一遍'; showCueToast(r?.j.error || '没连上，再试一次'); return; }
        asked = true; paint(d); watch(d);
      }; rest.push(ask);
    }
    if (d.used.length) rest.push(el('h4', '', '片子里用在哪'), ...d.used.map(u => { const b = part(u.at, u.at + u.long, '点这里去看', null); b.onclick = () => { box.close(); showCard('film'); jump(u.at); lane.follow(u.at, true); }; return b; }));
    words.replaceChildren(...rest);
  }
  function watch(d) { clearTimeout(timer); if ((d.looking || d.reviewing || asked) && box.isConnected) timer = setTimeout(async () => { const next = await read(); if (!box.isConnected) return; if (next) paint(next); watch(next || d); }, 4000); }
  // 手机上有的先画出来，再悄悄对一遍有没有新的
  readDetails();
  const had = details.map.get(m.id);
  if (had) paint(had);
  const d = await read();
  if (!box.isConnected) return;
  if (!d && had) return watch(had);
  if (!d) { body.replaceChildren(el('p', 'ad-say', '没连上，再试一次')); return; }
  paint(d); watch(d);
}
// 素材列表里每条视频底下一条细线：绿的几秒适合用，红的不适合；AI 正在看的写着，看好了自己换上
function steadyBox(m) {
  if (!m.fit?.length && !m.looking && !m.reviewing && !m.unsent) return null;
  const box = el('div', 'a-steady'); box.dataset.steady = m.id;
  if (m.fit?.length) {
    const total = m.fit.at(-1).to, bar = el('div', 'a-sbar'), good = m.fit.reduce((n, p) => n + (p.ok ? p.to - p.from : 0), 0);
    for (const p of m.fit) { const i = el('i', p.ok ? 'ok' : 'no'); i.style.flexGrow = String((p.to - p.from) / total); bar.append(i); }
    bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `适合用的有 ${Math.round(good)} 秒`); box.append(bar);
  }
  if (m.reviewing || (m.looking && !m.fit)) { const s = dot(); s.removeAttribute('aria-label'); s.removeAttribute('role'); box.append(s, el('span', '', m.reviewing === 'wait' ? '等 AI 看' : 'AI 正在看')); } else if (m.unsent) box.append(el('span', '', '没交给 AI 看'));
  return box;
}
// 还有没量好的：隔几秒问一次，只换那一条的标注，列表不重画
let steadyTimer = 0;
function watchSteady() {
  clearTimeout(steadyTimer);
  if (!currentAssets.some(m => m.looking || m.reviewing) || !document.body.classList.contains('assets')) return;
  const at = turn;
  steadyTimer = setTimeout(async () => {
    const r = await fetch(withBase(`/edit/cut/assets?${new URLSearchParams({ id, variant })}`)).then(x => (x.ok ? x.json() : null), () => null);
    if (at !== turn) return;
    for (const m of r?.media || []) {
      const mine = currentAssets.find(x => x.id === m.id);
      if (!mine || JSON.stringify([mine.fit, mine.looking, mine.reviewing, mine.unsent]) === JSON.stringify([m.fit, m.looking, m.reviewing, m.unsent])) continue;
      Object.assign(mine, { fit: m.fit, looking: m.looking, reviewing: m.reviewing, unsent: m.unsent });
      const old = [...aList.querySelectorAll('.a-steady')].find(x => x.dataset.steady === m.id), next = steadyBox(mine);
      if (next && !old) [...aList.children].find(x => x.dataset.asset === m.id)?.querySelector('.a-text')?.append(next); else if (next) old.replaceWith(next); else old?.remove();
    }
    void syncDetails();
    watchSteady();
  }, 3000);
}
async function deleteAsset(m, row, delBtn, inVariant) {
  if (!id || delBtn.disabled) return;
  delBtn.disabled = true;
  delBtn.textContent = '删除中…';
  try {
    const r = await fetch(withBase('/edit/cut/assets/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, variant: inVariant, mediaId: m.id }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      showCueToast(j.error || '没删掉');
      delBtn.disabled = false; delBtn.textContent = '删除';
      return;
    }
    row.remove();
    currentAssets = currentAssets.filter(x => x.id !== m.id);
    refreshAssetSum();
    showCueToast(j.trashed ? '已移到电脑的废纸篓' : '已从素材表去掉，原文件没动');
  } catch {
    showCueToast('没删掉');
    delBtn.disabled = false; delBtn.textContent = '删除';
  }
}
async function loadAssets() {
  if (!id) return;
  readDetails();
  if (!aList.childElementCount && details.list?.length) drawAssets(details.list.map(d => ({ ...d, used: d.inUse ?? d.used?.length > 0 })), variant);   // 手机上有的先列出来
  if (!aList.childElementCount) aList.replaceChildren(spinner());
  const at = turn, inVariant = variant;
  let list = null, gone = false;
  try { const r = await fetch(withBase(`/edit/cut/assets?${new URLSearchParams({ id, variant })}`)); gone = r.status === 404; if (r.ok) list = (await r.json()).media; } catch { /* 连不上 */ }
  if (at !== turn) return;
  if (!list && !gone) {
    const again = el('button', 'a-act', '重试'), box = el('div', 'a-empty', '没连上');
    again.type = 'button'; again.onclick = () => { aList.replaceChildren(spinner()); void loadAssets(); };
    box.append(again); aList.replaceChildren(box); aSum.textContent = '素材';
    return;
  }
  void syncDetails();
  if (!list) { aList.replaceChildren(el('div', 'a-empty', '这条视频还没有剪辑工程，导入的素材会先放进素材文件夹')); aSum.textContent = '素材'; return; }
  drawAssets(list, inVariant);
}
let assetsDrawn = '';
function drawAssets(list, inVariant) {
  const sign = JSON.stringify([inVariant, list.map(m => [m.id, m.name, m.kind, m.duration, m.used, m.missing, m.url, m.fit, m.looking, m.reviewing, m.unsent])]);
  if (sign === assetsDrawn && aList.querySelector('.a-row')) return watchSteady();   // 跟列着的一样，不重画
  assetsDrawn = sign; currentAssets = list;
  refreshAssetSum();
  if (!list.length) return;
  aList.replaceChildren(...list.map(m => {
    const row = el('div', 'a-row'), delBtn = el('button', 'a-act a-del', '删除'); row.dataset.asset = m.id;
    delBtn.type = 'button';
    delBtn.onclick = () => { void deleteAsset(m, row, delBtn, inVariant); };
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
    const steady = steadyBox(m); if (steady) text.append(steady);
    // 片子里用没用上只画记号：用上的是实心勾，没用上的是空圈
    const badge = el('span', `a-badge${m.used ? ' on' : ''}`, m.missing ? '文件不在了' : null);
    if (!m.missing) { badge.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/>${m.used ? '<path d="M8 12.4l2.8 2.8L16 9.6"/>' : ''}</svg>`; badge.setAttribute('role', 'img'); badge.setAttribute('aria-label', m.used ? '已用上' : '没用上'); }
    const more = ['video', 'image'].includes(m.kind) && m.url && !m.missing ? el('button', 'a-act', '详情') : null;
    if (more) { more.type = 'button'; more.onclick = () => void openDetail(m); }
    row.append(ico, text, badge, ...(more ? [more] : []), delBtn);
    window.swipeDelete(row, delBtn, '删除');
    return row;
  }));
  watchSteady();
}
// 导入素材：一个文件一行（小图、大小、进度、剩余时间），排队一个一个传（App 里一次全交给它排队，页面关了一个不丢），传好一个就加进素材表。每行都能取消；没传上的说明原因、留着能重试。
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
// 「导入素材」只要图片和视频，手机直接打开照片选择器；「导入其他文件」不限类型，手机打开文件管理器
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

// —— 导出：这一版导成发布用的高清成片，导好了接着存进手机（App 存进相册，浏览器流式下载并展示实时进度条）；这一版已经导好的，按下直接存。按钮一直叫「导出」 ——
const exportBtn = document.getElementById('export');
const setLabel = (btn, text) => { const t = btn.querySelector('span') || btn; if (t.textContent !== text) t.textContent = text; };
let exportTimer = 0, savingExport = false, dlAbort = null, dlHideTimer = 0, dlUrl = '';
const isAndroidApp = () => { try { return !!(window.CatboxAndroid || window.top?.CatboxAndroid); } catch { return false; } };
function setDlProgress({ text = '', pct = -1, indet = false, cancelable = false, autoHideMs = 0 } = {}) {
  clearTimeout(dlHideTimer);
  if (!dlBox) return;
  if (!text) { dlBox.hidden = true; dlCancel.hidden = true; return; }
  dlBox.hidden = false;
  dlText.textContent = text;
  dlCancel.hidden = !cancelable;
  dlBar.hidden = pct < 0 && !indet;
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
// 正在导出的：底下一条进度，旁边能取消；停下来要一会儿，先写正在停
let exportBar = false, stopping = false;
function paintExportBar(s) {
  const on = s?.status === 'running' || s?.status === 'fixing';
  if (on && !savingExport) { exportBar = true; setDlProgress(stopping ? { text: '正在停下…', indet: true } : s.status === 'fixing' ? { text: '正在调响度，调好接着导', indet: true, cancelable: true } : { text: '正在导出', pct: s.progress || 0, cancelable: true }); } else if (exportBar) { exportBar = false; if (!savingExport) setDlProgress({}); }
}
async function cancelExport() {
  if (stopping) return;
  const at = turn; stopping = true; saveAfter = false; clearTimeout(exportTimer); paintExportBar(exportState);
  const got = await fetch(withBase('/edit/cut/export/cancel'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant }) }).then(r => (r.ok ? r.json() : null), () => null);
  if (at !== turn) return;   // 换了版本：那边已经重新起头问了
  stopping = false;
  if (got) paintExport(got); else { paintExportBar(exportState); showCueToast('没停下来，再试一次'); }
  if (exportState?.status === 'running' || exportState?.status === 'fixing') exportTimer = setTimeout(exportCheck, 1500);
}
if (dlCancel) dlCancel.onclick = () => { if (exportBar) return void cancelExport(); if (native) { window.top.postMessage({ catbox: 'save-cancel', url: native }, location.origin); setDlProgress({ text: '正在停下…', indet: true }); clearTimeout(nativeTimer); nativeTimer = setTimeout(() => onNativeDownload({ state: 'cancelled' }), 5000); return; } cancelDownload(); if (exportState) paintExport(exportState); };
function onNativeDownload(d) {
  if (!d || !dlUrl) return;
  if (d.url && !d.url.includes(dlUrl)) return;
  if (nativeTimer) { clearTimeout(nativeTimer); if (!['done', 'failed', 'cancelled'].includes(d.state) && exportState) waitNative(exportState); }
  const loaded = Number(d.loaded) || 0, total = Number(d.total) || Number(exportState?.size) || 0;
  if (['done', 'failed', 'cancelled'].includes(d.state)) native = '';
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
    setDlProgress({ text: `正在下载 ${pct}% · ${fmtSize(loaded)} / ${fmtSize(total)}`, pct, cancelable: !!native });
  } else if (loaded > 0) {
    setDlProgress({ text: `正在下载 · ${fmtSize(loaded)}`, indet: true });
  }
}
window.addEventListener('catbox-download', e => onNativeDownload(e.detail));
window.addEventListener('message', e => { if (e.data?.catbox === 'download') onNativeDownload(e.data); });
// 问外壳能不能把这个地址的进度交给这一页：{ catbox: 'save-here', url } → { catbox: 'save-here', url, ok }；半秒没回当不能
function saveHere(rawUrl) {
  const url = new URL(rawUrl, location.href).href;
  if (window.top === window) return Promise.resolve(false);
  return new Promise(done => {
    const end = ok => { clearTimeout(timer); window.removeEventListener('message', heard); done(ok); }, timer = setTimeout(() => end(false), 500);
    const heard = e => { if (e.data?.catbox === 'save-here' && e.data.url === url && 'ok' in e.data) end(!!e.data.ok); };
    window.addEventListener('message', heard); window.top.postMessage({ catbox: 'save-here', url }, location.origin);
  });
}
// 外壳答应了却一直没动静：不让按钮一直按不了
let nativeTimer = 0, native = '';   // native：正由 App 存着、进度报回这一页的地址
function waitNative(s) { clearTimeout(nativeTimer); nativeTimer = setTimeout(() => { if (dlUrl === s.url) onNativeDownload({ state: 'failed' }); }, 60000); }
async function startDownload(s) {
  if (savingExport || !s?.url) return;
  savingExport = true;
  exportBtn.disabled = true;
  const rawUrl = withBase(`${s.url}?download=1`), name = s.name || 'video.mp4', expectedSize = Number(s.size) || 0;
  dlUrl = s.url;
  paintExport(s);
  // 安卓 App 内：WebView DownloadListener 只认 HTTP URL（Saver.save 存进相册），直链交给它。先跟外壳说进度由这一页显示（saveHere）：答应了的不在整个 App 上弹进度，一路报回来（onNativeDownload）；没答应的（旧的 App）它自己弹，这里只说交出去了
  if (isAndroidApp() || typeof ReadableStream === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    const here = isAndroidApp() && await saveHere(rawUrl), a = el('a'); a.href = rawUrl; a.download = name; document.body.append(a); a.click(); a.remove();
    if (here) { native = new URL(rawUrl, location.href).href; setDlProgress({ text: '正在存到手机', indet: true, cancelable: true }); waitNative(s); return; }
    setDlProgress({ text: '已交给手机下载，进度看手机上的提示', autoHideMs: 6000 });
    setTimeout(() => { savingExport = false; if (exportState) paintExport(exportState); }, 1500);   // 防连点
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
// 导出没成的原因（cut-tools.mjs 给的编号）写在底下那行
const EXPORT_WHY = {
  loudness: '还没做响度，先让 Agent 在工程里做好响度再导', loud: '响度没达到目标，让 Agent 调好再导',
  changed: '导出的时候工程改了，重新导一次', interrupted: '上次导到一半断了，重新导一次', failed: '导出没成，再试一次；还不行就让 Agent 看看', offline: '没连上电脑',
  captions: '有几句字幕在声音里对不上，让 Agent 对一遍再导',
};
const exportNote = document.getElementById('export-why');
function setExportNote(text) {
  exportNote.textContent = text || '';
  exportNote.hidden = !text;
}
function sayExport(why, s = null) {
  // 能自己处理的（正在自动调响度）不写，按钮上有进度；要用户动手的才写
  if (!why || s?.status === 'fixing') return setExportNote('');
  if (s?.exhausted) {
    const d = s.detail ? `（${s.detail}）` : '';
    setExportNote(`已自动请 Agent 调整 ${s.attempt || s.maxAttempts || 2} 次仍未达标${d}，请到对话里查看`);
    return;
  }
  const base = EXPORT_WHY[why] || EXPORT_WHY.failed;
  setExportNote(s?.detail && (why === 'loud' || why === 'loudness') ? `${base}（${s.detail}）` : base);
}
let saveAfter = false;   // 在这一页按过「导出」：导好了接着存，不用再按一次
function paintExport(s) {
  exportState = s; paintExportBar(s);
  exportBtn.hidden = !s || s.status === 'none';
  exportBtn.disabled = savingExport || s?.status === 'running' || s?.status === 'fixing';
  setLabel(exportBtn, s?.status === 'running' ? `导出中 ${s.progress || 0}%`
    : s?.status === 'fixing' ? '调响度中…'
    : '导出');
  sayExport(s?.status === 'fixing' ? (s.why || 'loud') : s?.status === 'failed' ? (s.why || 'failed') : '', s);
}
function finishExport() {
  if (!saveAfter || !exportState || ['running', 'fixing'].includes(exportState.status)) return;
  saveAfter = false;
  if (exportState.status === 'done' && exportState.url) void startDownload(exportState);
}
// 工程改过、换了一版、切回来：导出好的可能已经旧了，补问一次
let exportRev = '';
const exportAgain = () => { if (exportState?.status !== 'running' && exportState?.status !== 'fixing' && !savingExport && !stopping) void exportCheck(); };
async function exportCheck() {
  clearTimeout(exportTimer);
  if (!id) return;
  const at = turn;
  let got = null;
  try { const r = await fetch(withBase(`/edit/cut/export?${new URLSearchParams({ id, variant })}`)); if (r.ok) got = await r.json(); } catch { /* 下次再看 */ }
  if (at !== turn || stopping) return;
  clearTimeout(exportTimer);
  if (got) paintExport(got);
  finishExport();
  if (!got && !exportState) exportTimer = setTimeout(exportCheck, 4000);   // 头一次就没问到：接着问，不然按钮一直不出来
  if (exportState?.status === 'running' || exportState?.status === 'fixing') exportTimer = setTimeout(exportCheck, 2000);
}
exportBtn.onclick = async () => {
  exportBtn.disabled = true;
  clearTimeout(exportTimer);
  const at = turn;
  let got = null;
  // 先问现在是不是导好了：页面开着的工夫工程可能又改过，手上记着的地址是旧成片
  try { const r = await fetch(withBase(`/edit/cut/export?${new URLSearchParams({ id, variant })}`)); if (r.ok) got = await r.json(); } catch { /* 下面说 */ }
  if (at !== turn) return;
  if (!got) { exportBtn.disabled = false; sayExport('offline'); return; }
  if (got.status === 'done' && got.url) { paintExport(got); void startDownload(got); return; }
  got = null;
  try { const r = await fetch(withBase('/edit/cut/export'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, variant }) }); if (r.ok) got = await r.json(); } catch { /* 下面说 */ }
  if (at !== turn) return;
  if (!got) { exportBtn.disabled = false; sayExport('offline'); return; }
  saveAfter = true; paintExport(got); finishExport();
  exportTimer = setTimeout(exportCheck, 1500);
};

void loadVariants();
showBuf();
readDetails(); detailsTimer = setTimeout(() => void syncDetails(), 1500);   // 让画面先取
void tick(false);
void exportCheck();

// —— 预览页时间轴与批注（project/cues.json：还没交给 Agent 的；一执行就撤掉，所以 Agent 在改的时候照样能提新的） ——
const tlCur = document.getElementById('tl-cur');
const tlDur = document.getElementById('tl-dur');
const tlTrack = document.getElementById('tl-track');
const tlProg = document.getElementById('tl-prog');
const tlHead = document.getElementById('tl-head');
const tlPins = document.getElementById('tl-pins');
const cuesList = document.getElementById('cues-list');
const cueMarkBtn = document.getElementById('cue-mark');
const cueSendBtn = document.getElementById('cue-send');
const cueN = document.getElementById('cue-n');
const inkCanvas = document.getElementById('ink');
const cueToast = document.getElementById('cue-toast');

let cues = [], cuesRev = '', cuesState = id ? 'loading' : 'error', cuesSaving = false, cuesSending = false;
let captionSegs = [];
const ofVariant = c => (c.variant || '') === variant;   // 批注记在打点的那一版上，只列现在看的这一版的
let editingCue = null, cueToastTimer = 0, scrubbing = false;

const totalDur = () => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : streamDuration);
// 放大、左右看、拖播放位置（tl-zoom.js）
const lane = window.tlZoom({ track: tlTrack, wide: document.getElementById('tl-wide'), view: document.getElementById('tl-view'), total: () => totalDur(), can: () => !noting, at: () => v.currentTime || 0,
  seek: t => { jump(Math.round(t * 100) / 100); syncMarkBtn(); syncTimeline(); highlightActiveCue(); },
  scrub: on => { scrubbing = on; stage.classList.toggle('scrub', on); syncTip(); } });
const fmtMark = sec => {
  const s = Math.max(0, Math.floor(Number(sec) || 0)), m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const cueThumbUrl = m => {
  if (!m?.url || !['image', 'video'].includes(m.kind)) return '';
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
let shotAt = [];   // 每个镜头从第几秒到第几秒
function syncTimeline() {
  const dur = totalDur(), cur = Math.max(0, v.currentTime || 0);
  const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
  if (tlCur) tlCur.textContent = fmtMark(cur);
  if (tlDur) tlDur.textContent = fmtMark(dur);
  if (tlProg) tlProg.style.width = `${pct}%`;
  markShot(cur);
  if (tlHead) tlHead.style.left = shotAt.length ? `${pct}%` : `clamp(7px, ${pct}%, calc(100% - 7px))`;
  lane.follow(cur); syncTip();
  if (tlTrack) {
    tlTrack.setAttribute('aria-valuemax', String(Math.round(dur)));
    tlTrack.setAttribute('aria-valuenow', String(Math.round(cur)));
  }
}
function renderTimelinePins() {
  if (!tlPins) return;
  const dur = totalDur();
  tlPins.replaceChildren(...(dur ? cues : []).filter(c => ofVariant(c) && typeof c.time === 'number').map(cue => {
    const b = el('button', 'tl-pin');
    b.type = 'button';
    b.dataset.cueId = cue.id;
    const pct = Math.max(2, Math.min(98, (cue.time / dur) * 100));
    b.style.left = `${pct}%`;
    b.setAttribute('aria-label', '跳到这个时间点');
    b.onclick = e => {
      e.stopPropagation();
      if (noting) return;
      jump(cue.time); lane.follow(cue.time, true);
      syncMarkBtn(); syncTimeline(); highlightActiveCue();
      cuesList?.querySelector(`.cue-row[data-cue-id="${cue.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    return b;
  }));
}
function syncMarkBtn() {
  const n = cuesState === 'ready' ? cues.filter(ofVariant).length : 0;
  cueMarkBtn.disabled = !id || cuesState !== 'ready' || !v.getAttribute('src');
  cueSendBtn.hidden = !n;
  cueSendBtn.disabled = cuesSending || cuesSaving;
  setLabel(cueSendBtn, cuesSending ? '正在交给 Agent…' : '执行');
  cueN.textContent = String(n);
}
function highlightActiveCue() {
  if (!cuesList) return;
  const cur = v.currentTime || 0;
  let activeId = '';
  for (const c of cues.filter(ofVariant)) {
    const t = typeof c.time === 'number' ? c.time : -1;
    if (t >= 0 && t <= cur + 0.5) activeId = c.id;
  }
  for (const row of cuesList.querySelectorAll('.cue-row')) row.classList.toggle('active', row.dataset.cueId === activeId);
  if (tlPins) for (const pin of tlPins.querySelectorAll('.tl-pin')) pin.classList.toggle('active', pin.dataset.cueId === activeId);
  // 停在某条批注那一秒：它圈的地方也画出来
  if (!noting) ink.show(v.paused ? cues.find(c => ofVariant(c) && c.marks && Math.abs((c.time ?? -9) - cur) < 0.06)?.marks : null);
}
function renderCuesList() {
  if (!cuesList) return;
  const mine = cues.filter(ofVariant);
  syncMarkBtn();
  syncTimeline();
  renderTimelinePins();
  if (cuesState === 'loading') { cuesList.replaceChildren(spinner()); return; }
  if (cuesState === 'error') { const again = el('button', 'c-btn', '重试'); again.type = 'button'; again.onclick = () => { void loadCues(); };
    const box = el('div', 'cues-empty', '批注没读出来'); if (id) box.append(again); cuesList.replaceChildren(box); return; }
  const sorted = mine.sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9) || (a.offset ?? 0) - (b.offset ?? 0));
  if (!sorted.length) {
    cuesList.replaceChildren(el('p', 'cues-empty', '看到要改的地方点「批注」，按住能直接说；攒够了一起执行'));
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
        jump(cue.time); lane.follow(cue.time, true);
        syncMarkBtn();
        syncTimeline();
        highlightActiveCue();
      }
    };
    const main = el('button', 'cue-main');
    main.type = 'button';
    const media = cue.media || [], first = media[0];
    if (first || cue.shot) {
      const thumb = el('div', 'cue-thumb'), src = cue.shot ? withBase(`/edit/cut/file/${encodeURIComponent(id)}/${cue.shot.split('/').map(encodeURIComponent).join('/')}?r=${cuesRev}`) : cueThumbUrl(first);
      if (src) {
        const img = el('img'); img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        img.onerror = () => { thumb.textContent = KIND[first?.kind] || '图片'; };
        thumb.append(img);
      } else thumb.textContent = KIND[first?.kind] || '图片';
      main.append(thumb);
    }
    const info = el('div', 'cue-info'), names = media.map(m => m.name).join('、');
    const primary = el('div', 'cue-note', cue.note || names);
    primary.setAttribute('translate', 'no');
    info.append(primary);
    const subText = (cue.note && names) || cue.after || '';
    if (subText) {
      const sub = el('div', 'cue-sub', subText);
      sub.setAttribute('translate', 'no');
      info.append(sub);
    }
    main.append(info);
    main.onclick = () => openNote(cue);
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
  } catch { if (!silent) cuesState = 'error'; renderCuesList(); return false; }
  renderCuesList();
  return true;
}
async function loadCaptionsForCues() {
  if (!id) return;
  const at = variant;
  captionSegs = [];
  try {
    const r = await fetch(withBase(`/edit/cut/transcript?${new URLSearchParams({ id, variant })}`));
    if (!r.ok) return;
    const j = await r.json();
    if (at === variant && Array.isArray(j.segments)) captionSegs = j.segments;
  } catch { /* 可选上下文，读不到静默忽略 */ }
}
async function persistCues(next, okText, shots) {
  if (!id || cuesState !== 'ready' || cuesSaving) return false;
  cuesSaving = true; syncNote();
  try {
    const r = await fetch(withBase('/edit/cut/cues'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, base: cuesRev, cues: next, ...(shots ? { shots } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.conflict && Array.isArray(j.cues)) {
      cues = j.cues; cuesRev = typeof j.rev === 'string' ? j.rev : '';
      renderCuesList(); showCueToast('别处刚改过批注，已刷新，请再点发送');
      return false;
    }
    if (!r.ok || !Array.isArray(j.cues)) throw new Error();
    cues = j.cues; cuesRev = typeof j.rev === 'string' ? j.rev : '';
    renderCuesList();
    if (okText) showCueToast(okText);
    return true;
  } catch {
    showCueToast('批注没存上，请重试');
    return false;
  } finally {
    cuesSaving = false; syncNote(); syncMarkBtn();
  }
}
function syncNote() {
  if (say) say.lock = cuesSaving;
}
// 圈画盖在视频实际画面上：视频在它的框里按比例居中（竖着靠上），跟 live.js 摆动画那层一样
const ink = window.cueKit.ink(inkCanvas, () => syncNote());
let say = null;
function fitInk() {
  const s = stage.getBoundingClientRect(), r = v.getBoundingClientRect(), vw = v.videoWidth || r.width, vh = v.videoHeight || r.height, k = Math.min(r.width / vw, r.height / vh);
  if (!(k > 0)) return;
  const w = vw * k, h = vh * k, top = document.fullscreenElement ? (r.height - h) / 2 : 0;
  Object.assign(inkCanvas.style, { left: `${r.left - s.left + (r.width - w) / 2}px`, top: `${r.top - s.top + top}px`, width: `${w}px`, height: `${h}px` });
}
new ResizeObserver(fitInk).observe(v);
v.addEventListener('loadedmetadata', fitInk);
// 对话框跟对话页是同一个（cue-kit.js 的 say）：打字、说话、+ 里选已有素材或者添加新素材
say = window.cueKit.say({ phone: true, id: () => id, variant: () => variant, base: BASE, tag: UP_TAG, toast: showCueToast, onSend: () => void sendNote(), onClose: closeNote, onDelete: () => void dropNote(),
  // 跟「素材」页的导入排一个队：同时改素材表会互相盖掉
  addAsset: name => (adding = adding.then(() => fetch(withBase('/edit/cut/assets'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id, names: [name] }) }).catch(() => null))).then(r => !!r && (r.ok || r.status === 404)) });
document.getElementById('cues-panel').append(say.el);
window.addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on === false) say.mic.halt(); });
// 写批注：停在这一帧，底下出对话框，手指在画面上就是圈
function openNote(existing = null) {
  if (noting || cuesState !== 'ready' || !v.getAttribute('src')) return;
  if (!v.paused) v.pause();
  const time = existing && typeof existing.time === 'number' ? existing.time : Math.round((v.currentTime || 0) * 100) / 100;
  // 停在开头时看到的可能还是封面：跳一下，露出真的那一帧
  if (existing ? Math.abs(v.currentTime - time) > 0.01 : !v.currentTime) v.currentTime = time || 0.001;
  const spoken = existing?.after || captionAt(time);
  editingCue = existing
    ? { ...existing, time, spoken }
    : { id: `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, time, spoken, variant, rev: shownRev };
  noting = true; document.body.classList.add('noting');
  say.open({ time: fmtMark(time), spoken, text: existing?.note || '', media: existing?.media || [], old: !!existing });
  fitInk(); ink.show(existing?.marks, true);
  syncTimeline(); syncNote();
}
function closeNote() {
  if (cuesSaving || !noting) return;
  noting = false; document.body.classList.remove('noting');
  editingCue = null; say.close(); ink.show(null); settle();
  highlightActiveCue(); void tick(false);
}
// 这一刻的画面（圈过的连圈一起）压成一张图：工程后来改过，也对得上说的是哪里；画面还在跳的等它到
async function frameShot() {
  if (v.seeking) await new Promise(r => { const t = setTimeout(r, 3000); v.addEventListener('seeked', () => { clearTimeout(t); r(); }, { once: true }); });
  return v.readyState >= 2 && v.videoWidth ? window.cueKit.shot([v], v.videoWidth, v.videoHeight, ink.marks) : '';
}

v.addEventListener('timeupdate', () => { syncMarkBtn(); syncTimeline(); highlightActiveCue(); });
for (const t of ['seeked', 'play', 'pause', 'loadstart', 'emptied']) v.addEventListener(t, () => { syncMarkBtn(); syncTimeline(); highlightActiveCue(); });
v.addEventListener('play', () => { if (noting) v.pause(); });   // 耳机、锁屏上的播放键也不让动
v.addEventListener('loadedmetadata', () => { syncTimeline(); renderTimelinePins(); });
if (tlTrack) {
  tlTrack.addEventListener('keydown', e => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key], dur = totalDur();
    if (!step || !dur || noting || e.target !== tlTrack) return;
    e.preventDefault(); v.currentTime = Math.max(0, Math.min(dur, v.currentTime + step));
  });
}
// 点一下打开对话框，按住直接说、松手停
window.cueKit.press(cueMarkBtn, { tap: () => openNote(null), hold: () => { openNote(null); if (!noting) return false; say.mic.talk(); }, up: () => say.mic.hush() });
cueSendBtn.onclick = async () => {
  if (!id || cuesSending || !cues.some(ofVariant)) return;
  const mine = cues.filter(ofVariant).map(c => c.id), sent = () => showCueToast('已交给 Agent，改好了点「刷新」看');
  cuesSending = true; syncMarkBtn();
  try {
    const r = await fetch(withBase('/edit/cut/cues/apply'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
      body: JSON.stringify({ id, variant }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error();
    // 交出去的从列表里撤掉，接着提新的
    if (Array.isArray(j.cues)) { cues = j.cues; cuesRev = j.rev || ''; } else await loadCues({ silent: true });
    sent(); renderCuesList();
  } catch {
    // 交出去了、回话断在路上的，电脑上已经撤掉：重读一遍再说
    if (await loadCues({ silent: true }) && !cues.some(c => mine.includes(c.id))) sent(); else showCueToast('没交出去，对话可能在等你回答，看一眼再试');
  } finally {
    cuesSending = false; syncMarkBtn();
  }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && !editingCue) void loadCues({ silent: true }); });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing && noting && !say.menuOpen() && say.empty && !ink.marks.length) closeNote(); });
async function dropNote() {
  if (!editingCue || cuesSaving) return;
  if (await persistCues(cues.filter(c => c.id !== editingCue.id), '批注已删除')) closeNote();
}
async function sendNote() {
  if (!editingCue || cuesSaving) return;
  const note = say.text, media = say.media, marks = ink.marks, mine = editingCue;
  // 没重新圈的、原来就有画面的，不再存一遍
  const same = !!mine.shot && JSON.stringify(marks) === JSON.stringify(mine.marks || []), shot = same ? '' : await frameShot();
  if (editingCue !== mine || cuesSaving) return;
  const cue = {
    id: mine.id,
    ...(mine.variant ? { variant: mine.variant } : {}),
    ...(mine.rev ? { rev: mine.rev } : {}),   // 对着哪个版本提的
    offset: mine.offset || 0,
    time: mine.time,
    source: 'timeline',
    before: '',
    after: String(mine.spoken || '').slice(0, 24),
    ...(media.length ? { media } : {}),
    ...(note ? { note } : {}),
    ...(marks.length ? { marks } : {}),
    ...(same ? { shot: mine.shot } : {}),
  };
  // 正改着的那条可能刚在别处交出去了：找不到就当新的一条加上，不丢写好的话
  const next = cues.some(c => c.id === cue.id) ? cues.map(c => (c.id === cue.id ? cue : c)) : [...cues, cue];
  if (await persistCues(next, '已加入待改批注', shot ? { [cue.id]: shot } : null)) closeNote();
}

// —— 镜头：进度条上一段颜色是一个镜头，占多长就画多长，只看不能点 ——
const shotLane = document.getElementById('tl-shots');
let shotsDrawn = '';
function drawShots(list, dur) {
  const key = dur > 0 && list?.length ? JSON.stringify([list, dur]) : '';
  if (key === shotsDrawn) return;
  shotsDrawn = key; tlTrack.classList.toggle('shots', !!key);
  shotLane.replaceChildren(...(key ? list : []).map(([from, to], n) => { const m = el('i'); m.style.left = `${from / dur * 100}%`; m.style.width = `${(Math.min(dur, to) - from) / dur * 100}%`; m.style.setProperty('--c', `var(--shot${n % 7})`); m.append(el('u', '', `${(to - from).toFixed(1).replace(/\.0$/, '')} 秒`)); return m; }));
  shotAt = key ? list : []; markShot(v.currentTime || 0); lane.refit();
}
// 放过的几段深、没放到的淡，正放着的那段放到哪深到哪
function markShot(t) {
  shotAt.forEach(([from, to], n) => { const m = shotLane.children[n], on = t >= from && t < to; if (!m) return; m.className = on ? 'on' : t >= to ? 'past' : ''; if (on) m.style.setProperty('--done', `${(t - from) / (to - from) * 100}%`); });
}

// —— 上一版到这一版改了哪：时间轴最上面一行蓝的。说了几条批注就标几处，写着你说的那句；在对话里说的，写着改了什么。换上新的一版才重比；在看以前的一版时不标 ——
const chgLane = document.getElementById('tl-chg');
let chgFor = '';
let chgs = [];
function hideChanges() { chgFor = ''; chgs = []; chgLane.replaceChildren(); tlTrack.classList.remove('has-chg'); syncTip(); }
// 手指拖到改过的地方：冒出一句改了什么，松手收起
const tip = document.getElementById('tl-tip');
function syncTip() {
  const t = v.currentTime || 0, near = totalDur() / lane.zoom / 60, hit = scrubbing && chgs.find(c => t >= c.from - near && t <= c.to + near);
  const words = hit ? (hit.notes && hit.text ? `${hit.say} → ${hit.text}` : hit.say) : '';
  tip.hidden = !hit; if (hit && tip.textContent !== words) { tip.textContent = words; tip.setAttribute('translate', 'no'); }
}
// 比的是这台手机上次看到的那一版：记在本机，关了页面再开还在。Agent 还在改时看到的是半成品，不算一版。看得见的没变（k 一样）的还比着原来那版
const seenKey = () => `cupcat.seen.${id}|${variant}`;
const readSeen = () => { try { return JSON.parse(localStorage.getItem(seenKey()) || '{}') || {}; } catch { return {}; } };
async function loadChanges(dur, rev, busy) {
  if (peek) return hideChanges();
  if (!rev || !(dur > 0)) return;
  const at = turn, k = `${shownKey}|${shownLive}`, was = readSeen(), base = was.k === k ? was.base || '' : was.rev || '', older = (was.k === k ? was.older : was.base) || '';   // older：再上一版，比完以前也记着，比到一半关了页面再开还接得上
  if (!busy && was.rev !== rev) try { localStorage.setItem(seenKey(), JSON.stringify({ rev, k, base, older })); } catch { /* 隐私模式忽略 */ }
  const key = `${k}|${base}`;
  if (key === chgFor) return;
  const prev = chgFor, first = !prev; chgFor = key;
  let list = null;
  // 跟刚看过的那版比不出改动的（Agent 又存了一次，画面声音没变），那就还不算新的一版：接着跟再上一版比，标记不丢
  for (const seen of new Set([base, older])) {
    list = null; let got = false;
    try { const r = await fetch(withBase(`/edit/cut/changes?${new URLSearchParams({ id, variant, from: 'last', seen, to: 'now', lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}`)); if (r.ok) { list = (await r.json()).changes; got = true; } } catch { /* 下面 */ }
    if (at !== turn || key !== chgFor) return;
    if (!got) { chgFor = prev; return; }   // 没问到：下一轮再比，不当成没有改动去跟再上一版比
    if (!list?.length) continue;
    if (seen !== base && !busy) try { localStorage.setItem(seenKey(), JSON.stringify({ rev, k, base: seen })); } catch { /* 隐私模式忽略 */ }
    break;
  }
  // 有批注的写你说的那句，别的写改了什么
  chgs = (list || []).map(c => ({ ...c, say: c.notes ? c.notes.join('；') : c.text }));
  tlTrack.classList.toggle('has-chg', !!chgs.length);
  chgLane.replaceChildren(...chgs.map(c => { const m = el('i'), t = el('u', '', c.say); t.setAttribute('translate', 'no'); m.style.left = `${Math.min(99.5, c.from / dur * 100)}%`; m.style.width = `${Math.max(0, Math.min(dur, c.to) - c.from) / dur * 100}%`; m.append(t); return m; }));
  const n = chgs.reduce((x, c) => x + (c.notes?.length || 0), 0);
  if (!first && chgs.length) showCueToast(n ? `你说的 ${n} 条，时间轴上蓝的就是` : `改了 ${chgs.length} 处，时间轴上蓝的就是`);
}

// —— 选版和版本树（cut-tree.js） ——
const seenBox = document.getElementById('v-seen'), seenName = document.getElementById('v-seen-name'), versionsBtn = document.getElementById('versions');
let homeAt = 0;
// 把上面的画面换成版本树上的一个点；null 换回现在这一版，停在原来看的地方。只差 HTML 动画的几版视频流是同一条，当场就换
function viewNode(node, opt = {}) {
  if (!peek && node) homeAt = v.currentTime || 0;
  if ((node || '') === peek) return;
  peek = node || ''; span = node && opt.to > opt.from ? { from: opt.from, to: opt.to, on: false } : null;
  document.body.classList.toggle('peek', !!peek); document.body.classList.toggle('peek-tree', !!peek && !!opt.tree); seenBox.hidden = !peek; seenName.textContent = opt.name || '';
  if (!peek) { v.pause(); want = false; jump(homeAt); }
  whole = false; refreshing = true; asked = false; syncReload(); ink.show(null);
  void tick(true);
}
v.addEventListener('timeupdate', () => { if (span?.on && v.currentTime >= Math.min(span.to, totalDur() - 0.1)) v.currentTime = span.from; });
tree = window.cutTree({ phone: true, base: BASE, tag: UP_TAG, id: () => id, variant: () => variant, toast: showCueToast, view: viewNode, busy: () => noting, asking: on => versionsBtn.toggleAttribute('data-new', on),
  anchor: () => versionsBtn, went: () => { peek = ''; span = null; document.body.classList.remove('peek', 'peek-tree'); seenBox.hidden = true; refreshing = true; asked = false; syncReload(); void tick(true); } });
versionsBtn.onclick = () => void tree.open();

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
// 没存上的改动（unsaved）留在这里：切走再回来还在，连着下一处一起存、连上网自己补存。只记动过的，别处改过的不盖掉
let pubQueue = Promise.resolve(), pubTurn = 0, unsaved = {}, saveAgain = null;
const mergeChange = (was, now) => {
  const out = { ...was, ...now };
  if (was.plan && now.plan) out.plan = { ...was.plan, ...now.plan };
  if (was.tags && now.tags) { const [a, b] = [was.tags, now.tags].map(x => ({ add: x.add || [], drop: x.drop || [] })); out.tags = { add: [...a.add.filter(t => !b.drop.includes(t)), ...b.add], drop: [...a.drop.filter(t => !b.add.includes(t)), ...b.drop] }; }
  return out;
};
window.addEventListener('online', () => { if (Object.keys(unsaved).length) void saveAgain?.(); });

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
  saveAgain = null; publishPane.replaceChildren(el('div', 'cb-loading'));
  await pubQueue;
  let m = null;
  try {
    const r = await fetch(withBase(`/edit/cut/deliver?id=${encodeURIComponent(id)}`), { cache: 'no-store', signal: AbortSignal.timeout(20000) });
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
  const tags = [...new Set([...(Array.isArray(m.tags) ? m.tags : []).filter(t => !unsaved.tags?.drop?.includes(t)), ...(unsaved.tags?.add || [])])];
  let title = unsaved.title ?? (copy.find(c => c.name === '标题')?.text || '');
  let titleEn = unsaved.titleEn ?? (copy.find(c => c.name === '英文标题')?.text || '');
  const extraCopy = copy.filter(c => c.name !== '标题' && c.name !== '英文标题');
  const plan = {
    at: unsaved.plan?.at ?? (m.plan?.at || ''),
    platforms: [...(unsaved.plan?.platforms || (Array.isArray(m.plan?.platforms) ? m.plan.platforms : PLAN_NAMES.map(([p]) => p).filter(p => p !== 'tiktok' && p !== 'x')))],
  };

  // 连着改几处：排队一个个存，全存好了才写「已保存」；没存上的留着，下回连它一起存
  let waiting = 0;
  const saveDeliver = patch => {
    waiting++; setState('正在保存…');
    pubQueue = pubQueue.then(async () => {
      const all = mergeChange(unsaved, patch);
      const r = await fetch(withBase('/edit/cut/deliver'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' },
        body: JSON.stringify({ id, ...all }),
        signal: AbortSignal.timeout(20000),   // 断在半路的不一直等着，后面的才存得上
      }).catch(() => null);
      unsaved = r?.ok ? {} : all;
      if (!--waiting) { if (r?.ok) setState('已保存', 'saved'); else setState('没存上', 'err'); }
    });
    return pubQueue;
  };
  const savePlan = what => saveDeliver({ plan: { [what]: what === 'platforms' ? [...plan.platforms] : plan[what] } });
  saveAgain = () => saveDeliver({});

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
        if (keep && val && !tags.includes(val)) { tags.push(val); void saveDeliver({ tags: { add: [val] } }); }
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
      x.onclick = () => { tags.splice(tags.indexOf(t), 1); void saveDeliver({ tags: { drop: [t] } }); drawTags(); };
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
    if (nextAt !== plan.at) { plan.at = nextAt; void savePlan('at'); }
  });
  clearAt.onclick = () => {
    when.value = ''; clearAt.hidden = true;
    if (plan.at) { plan.at = ''; void savePlan('at'); }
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
      void savePlan('platforms');
    };
    picks.append(b);
  }
  const statusBox = el('div', 'p-status');
  statusBox.hidden = true;
  secPlan.append(atRow, picks, statusBox);

  publishPane.replaceChildren(stateRow, secCovers, secCopy, secPlan);
  void loadPublishStatus(statusBox);
  if (Object.keys(unsaved).length) void saveAgain();
}
