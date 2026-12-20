// 手机端「剪辑」极简低清预览页（/edit/cut/film?id=…&variant=…）：没有视频时整页只有一行「还没有视频，视频还没有生成」（body.empty），有了自动换成预览；先显示封面，点播放再加载；向电脑要 720p 预览流（iOS / 原生 HLS 边出边放，安卓 WebView 播零重编码封装好的 preview.mp4）；工程为空时回退看已导出的成片/待审视频。
const v = document.getElementById('v');
const note = document.getElementById('note');
const vtabs = document.getElementById('vtabs');
const reload = document.getElementById('reload');
const BASE = (/^\/svc\/\d+/.exec(location.pathname) || [''])[0];
const here = new URLSearchParams(location.search);
const id = here.get('id') || '';
let variant = here.get('variant') || '';
let key = '', timer = 0, fallbackLoaded = false, lastMp4 = '', preferMp4 = false;

const canHls = Boolean(v.canPlayType('application/vnd.apple.mpegurl') || v.canPlayType('application/x-mpegURL'));
v.addEventListener('error', () => {
  if (!preferMp4 && lastMp4 && key.endsWith(':hls')) {
    preferMp4 = true;
    key = key.replace(/:hls$/, ':mp4');
    v.src = lastMp4;
  }
});
const spinner = () => { const s = document.createElement('span'); s.className = 'cb-loading inline'; s.setAttribute('aria-label', '正在读'); return s; };
const withBase = u => (typeof u === 'string' && u.startsWith('/') && !u.startsWith('/svc/') ? BASE + u : u);
const fmtDur = sec => {
  const n = Math.round(sec || 0);
  return n >= 60 ? `${Math.floor(n / 60)} 分 ${n % 60} 秒` : `${n} 秒`;
};

window.cupcatPause = () => v.pause();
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
      b.onclick = () => {
        if (x.id === variant) return;
        variant = x.id; key = ''; fallbackLoaded = false;
        v.pause(); v.removeAttribute('src'); v.load();
        for (const btn of vtabs.querySelectorAll('button')) btn.setAttribute('aria-selected', String(btn === b));
        note.replaceChildren(spinner()); note.classList.remove('click'); note.onclick = null;   // 等电脑回话：转小圈，不写字
        tick(false);
      };
      return b;
    }));
    vtabs.hidden = false;
  } catch { /* 单版本或服务忙 */ }
}

async function tryDeliverFallback() {
  if (fallbackLoaded || !id) return false;
  try {
    const r = await fetch(withBase(`/edit/cut/deliver?id=${encodeURIComponent(id)}`));
    if (!r.ok) return false;
    const j = await r.json();
    const first = (j.videos || [])[0];
    if (!first?.url) return false;
    fallbackLoaded = true;
    v.hidden = false; document.body.classList.remove('empty');
    v.src = withBase(first.url);
    note.textContent = `已导出的视频：${first.name}`;
    return true;
  } catch { return false; }
}

reload.onclick = () => { key = ''; reload.hidden = true; tick(true); };

async function tick(retry) {
  clearTimeout(timer);
  const ask = new URLSearchParams({ id, variant });
  let s;
  try {
    const r = await fetch(withBase(`/edit/cut/stream?${ask}${retry ? '&retry=1' : ''}`), { headers: { 'X-Cupcat': '1' } });
    s = await r.json();
  } catch {
    note.textContent = '连不上电脑，稍后重试…';
    note.classList.remove('click'); note.onclick = null;
    schedule(4000);
    return;
  }
  note.classList.remove('click'); note.onclick = null; reload.hidden = true;
  if (s.status === 'none') {
    if (await tryDeliverFallback()) { schedule(10000); return; }
    note.textContent = '还没有视频，视频还没有生成';
    document.body.classList.add('empty');
    schedule(6000);
    return;
  }
  if (s.status === 'failed') {
    note.textContent = `预览没出来：${s.message || '请重试'}`;
    note.classList.add('click');
    note.onclick = () => tick(true);
    reload.hidden = false;
    return;
  }
  v.hidden = false; document.body.classList.remove('empty');
  lastMp4 = s.mp4 && s.mp4Url ? withBase(s.mp4Url) : '';
  // 优先：原生支持 HLS 且已有分片时边出边放；否则等 preview.mp4 封装完后播通用 MP4（兼容所有安卓 WebView / Chrome）
  const pick = (!preferMp4 && canHls && s.available && s.url)
    ? { src: withBase(s.url), tag: `${s.key}:hls` }
    : lastMp4
      ? { src: lastMp4, tag: `${s.key}:mp4` }
      : (s.status === 'complete' && s.url)
        ? { src: withBase(s.url), tag: `${s.key}:hls` }
        : null;
  if (pick && pick.tag !== key && (v.paused || !v.currentSrc)) {
    key = pick.tag;
    v.src = pick.src;
  }
  if (s.status === 'complete') {
    const res = s.width && s.height ? ` · ${Math.min(s.width, s.height)}p 预览` : '';
    note.textContent = `${fmtDur(s.duration)}${res}`;
  } else {
    const seg = s.segments ? ` · 已出 ${s.segments * 2} 秒` : '';
    note.textContent = `电脑正在生成预览 · ${s.message || '排队中'}${seg}`;
  }
  schedule(s.status === 'complete' ? 6000 : 2000);
}

void loadVariants();
void tick(false);
