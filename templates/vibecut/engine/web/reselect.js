// 剪辑的重选时段窗口（右键片段 → 重选时段，跟剪映一样弹出来）：上面放原素材，下面整条素材的缩略图（音频是波形）上一个跟这段一样长的框，拖框选用素材哪一段；
// 播放键（空格）只放框里那一段。确认才改工程（done(入点帧)），取消、Esc 不改。框的长短不能改：片段在时间轴上的位置和长度不动。
import { mediaSrc } from './preview.js';
import { ICONS } from './icons.js';
import { wave, peaksOf, paintWhole } from './wave.js';

const h = (tag, cls, attrs = {}) => { const el = document.createElement(tag); if (cls) el.className = cls; for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v); return el; };
const THUMBS = 12;

// p 工程，c 片段，tc(帧) 时间码的写法，done(入点) 按确认时调
export function openReselect(p, c, tc, done) {
  const m = p.media[c.media], len = m.duration, used = c.freeze ? 1 : Math.max(1, Math.round(c.duration * c.speed)), last = Math.max(0, len - used);
  let at = Math.min(last, c.in), grab = null, playing = false;
  const dialog = h('dialog', '', { id: 'reselect-dialog', 'aria-label': '重选时段' });
  const title = Object.assign(h('h2'), { textContent: '重选时段' });
  const screen = h('div', 'rs-screen'), video = h('video', 'rs-video', { playsinline: '' });
  video.crossOrigin = 'anonymous'; video.preload = 'auto'; video.src = mediaSrc(m);
  screen.style.aspectRatio = m.width && m.height ? `${m.width} / ${m.height}` : `${p.width} / ${p.height}`;
  screen.append(video);
  const playBtn = h('button', 'rs-play', { type: 'button', 'aria-label': '播放' }), time = h('span', 'rs-time');
  const bar = h('div', 'rs-bar');
  bar.append(playBtn, time);
  const strip = h('div', 'rs-strip'), thumbs = h('canvas', 'rs-thumbs'), win = h('div', 'rs-window');
  // 框外面两边压暗；放的时候一条线走到素材放到的位置
  const shadeL = h('div', 'rs-shade'), shadeR = h('div', 'rs-shade'), cursor = h('div', 'rs-cursor');
  strip.append(thumbs, shadeL, shadeR, win, cursor);
  // 纯音频没有画面：不放黑框，波形条高一点
  if (!m.video) dialog.classList.add('audio');
  const cancel = Object.assign(h('button', 'rs-cancel', { type: 'button' }), { textContent: '取消' });
  const ok = Object.assign(h('button', 'rs-done', { type: 'button' }), { textContent: '确认' });
  const foot = h('div', 'rs-foot');
  foot.append(cancel, ok);
  dialog.append(title, screen, bar, strip, foot);

  const seconds = f => f / p.fps;
  // 素材第 f 帧：多跳半帧，跟预览、导出取同一帧
  const show = f => { if (video.readyState >= 1) video.currentTime = Math.min(seconds(f) + 0.5 / p.fps, Math.max(0, video.duration - 1e-3)); };
  function draw() {
    win.style.left = `${at / len * 100}%`; win.style.width = `${Math.max(used / len * 100, .5)}%`;
    shadeL.style.left = '0'; shadeL.style.width = `${at / len * 100}%`;
    shadeR.style.left = `${(at + used) / len * 100}%`; shadeR.style.right = '0';
    cursor.hidden = !playing;
    time.textContent = `${tc(at)} – ${tc(at + used)}`;
    playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
    playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
  }
  function stop() { playing = false; video.pause(); draw(); }
  function toggle() {
    if (playing) return stop();
    playing = true; video.playbackRate = Math.min(16, Math.max(.0625, c.speed)); show(at); video.play().catch(() => {}); draw();
  }
  // 放到框尾停下、回到框头
  video.addEventListener('timeupdate', () => { if (playing && video.currentTime >= seconds(at + used)) { stop(); show(at); } });
  const follow = () => {
    if (!playing || !dialog.isConnected) return;
    cursor.style.left = `${Math.min(100, video.currentTime * p.fps / len * 100)}%`;
    requestAnimationFrame(follow);
  };
  video.addEventListener('playing', follow);
  video.addEventListener('loadedmetadata', () => show(at), { once: true });

  strip.addEventListener('pointerdown', e => {
    e.preventDefault(); strip.setPointerCapture(e.pointerId);
    const r = strip.getBoundingClientRect(), f = (e.clientX - r.left) / r.width * len;
    // 按在框上就按着那一处拖；按在框外，框的中间跳过去
    grab = e.target === win ? f - at : used / 2;
    move(e.clientX);
  });
  const move = x => {
    const r = strip.getBoundingClientRect(), next = Math.min(last, Math.max(0, Math.round((x - r.left) / r.width * len - grab)));
    if (next === at) return;
    at = next; if (playing) stop(); show(at); draw();
  };
  strip.addEventListener('pointermove', e => { if (grab != null) move(e.clientX); });
  for (const t of ['pointerup', 'pointercancel']) strip.addEventListener(t, () => { grab = null; });
  playBtn.addEventListener('click', toggle);

  // 音频素材画整条波形
  function sound() {
    const url = wave(m), peaks = url && peaksOf(url, sound);
    if (!peaks || !dialog.isConnected) return;
    const box = strip.getBoundingClientRect();
    thumbs.width = Math.max(1, Math.round(box.width)); thumbs.height = Math.max(1, Math.round(box.height));
    thumbs.classList.add('wave');
    paintWhole(thumbs, peaks, len / p.fps);
  }
  // 缩略图：另开一个不出声的 <video> 依次跳到各处画下来
  let filmVideo = null;
  const dropFilm = () => { filmVideo?.removeAttribute('src'); filmVideo?.load(); filmVideo = null; };
  async function film() {
    if (!m.video) return sound();
    const v = filmVideo = h('video'); v.muted = true; v.crossOrigin = 'anonymous'; v.preload = 'auto'; v.src = mediaSrc(m);
    await new Promise(r => { v.onloadeddata = r; v.onerror = r; });
    if (v.error || !dialog.isConnected) return dropFilm();
    const box = strip.getBoundingClientRect(), w = Math.max(1, Math.round(box.width)), hh = Math.max(1, Math.round(box.height));
    thumbs.width = w; thumbs.height = hh;
    const g = thumbs.getContext('2d'), cell = w / THUMBS;
    for (let i = 0; i < THUMBS && dialog.isConnected; i++) {
      await new Promise(r => { v.onseeked = r; v.currentTime = Math.min(v.duration - 1e-3, (i + .5) / THUMBS * v.duration); });
      const scale = Math.max(cell / v.videoWidth, hh / v.videoHeight), dw = v.videoWidth * scale, dh = v.videoHeight * scale;
      g.save(); g.beginPath(); g.rect(i * cell, 0, cell, hh); g.clip();
      g.drawImage(v, i * cell + (cell - dw) / 2, (hh - dh) / 2, dw, dh);
      g.restore();
    }
    dropFilm();
  }

  // 窗口开着时自己接按键：空格放、停，回车确认，Esc 取消，别的不给时间轴
  const onKey = e => {
    e.stopPropagation();
    // 别的键也不交给浏览器（Tab 留着换焦点）
    if (e.code !== 'Tab') e.preventDefault();
    if (e.code === 'Space') toggle();
    else if (e.code === 'Enter') finish(document.activeElement !== cancel);
    else if (e.code === 'Escape') finish(false);
  };
  document.addEventListener('keydown', onKey, true);
  // 关掉就拿走（close 事件是过一会儿才来的，这里当场收拾）
  function finish(confirm) {
    document.removeEventListener('keydown', onKey, true);
    video.pause(); video.removeAttribute('src'); video.load();
    dropFilm();
    dialog.close(); dialog.remove();
    if (confirm && at !== c.in) done(at);
  }
  dialog.addEventListener('cancel', e => { e.preventDefault(); finish(false); });
  // 自媒体右栏切走这一页时当作取消（app.js 的 cupcatSleep）
  dialog.cupcatCancel = () => finish(false);
  cancel.addEventListener('click', () => finish(false));
  ok.addEventListener('click', () => finish(true));
  document.body.append(dialog);
  dialog.showModal();
  draw();
  film();
  return dialog;
}
