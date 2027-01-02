// 直播台：自己的直播界面，左中右三栏——左边是直播画面、各平台、摄像头开关和 OBS，预览画面上的三行字移上鼠标就能改；中间是自己配图，右边是几个平台汇在一起的观众发言和礼物。OBS 在后台出画面。
const $ = id => document.getElementById(id);
// 白色 / 深色、顶栏那排切换、「桌面 / 手机」都在 topbar.js（三个页面共用）
const NAMES = { douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书', weixin: '视频号', youtube: 'YouTube', tiktok: 'TikTok' };
// 不播的平台直播台上不露：推流那几行、直播间标签、信息流的平台筛选都不列；读法、推流的程序还在。
// 只显示设置「平台」里直播开着的（/platforms.js 先给好）；临时看一眼全部，地址带 ?all=1
const ON_PLATFORMS = window.CUPCAT_PLATFORMS?.live || ['douyin', 'bilibili', 'xiaohongshu', 'weixin'];
const HIDDEN = new URLSearchParams(location.search).get('all') === '1' ? [] : ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok'].filter(p => !ON_PLATFORMS.includes(p)), aired = list => list.filter(p => !HIDDEN.includes(p));
let ordersSeen = [];
// fed：信息流读到过一次；feedFailed：头一次就没读到
let fed = false, feedFailed = false;
const spinner = (inline = false) => { const d = el(inline ? 'span' : 'div', inline ? 'cb-loading inline' : 'cb-loading'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
let boot = 0, obs = null, previewOn = false, data = { records: [], givers: [], counts: {} }, tab = 'all', person = null, drawn = '', onStack = '', problem = '', onAired = new Set(), airedSeen = '';
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
// 连不上（服务在重启、断网）时 fetch 抛 TypeError：换成一句「没连上」，不露浏览器的原始报错
const why = error => (error instanceof TypeError ? '没连上' : error.message);
const post = body => fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) })
  .then(async res => { const answer = await res.json().catch(() => ({})); if (!res.ok) throw new Error(answer.error || '没成功'); $('error').textContent = ''; return true; })
  .catch(error => { $('error').textContent = why(error); return false; });

// 滤镜格子上的截图：图没有（还没截过）就把它拿掉，露出下面的图标。写在这里而不是 HTML 的 onerror 里——页面的安全策略不许内联事件，写在 HTML 里不会跑。
for (const img of document.querySelectorAll('.lookshot')) { if (img.complete && !img.naturalWidth) img.remove(); else img.addEventListener('error', () => img.remove()); }
// 换页面时应用先来问这一句：正在直播就弹确认（见 topbar.js、mac/Studio.swift）
window.cupcatLive = () => onAirNow;

$('setup').onclick = () => post({ action: 'obs', target: 'show' });
// 重开 OBS：虚拟摄像头的扩展这次没加载上时才出（obs.mjs 的 extensionFailed）。连点两下才重开（三秒内），防手滑。
let reopenArmed = 0;
$('reopen').onclick = () => {
  if (Date.now() - reopenArmed < 3000) { reopenArmed = 0; $('reopen').textContent = '正在重开…'; $('reopen').disabled = true; return post({ action: 'obs', target: 'restart' }).finally(() => { $('reopen').disabled = false; $('reopen').textContent = '重开 OBS'; }); }
  reopenArmed = Date.now(); $('reopen').textContent = '再点一次重开'; setTimeout(() => { if (!$('reopen').disabled) $('reopen').textContent = '重开 OBS'; }, 3100);
};
$('unpin').onclick = () => post({ action: 'stack', op: 'clear' });
// 关 / 开摄像头：关了以后画面里没有人，话题和背景图照常出去。只是把摄像头挪到画布外面，摄像头本身不停（停了它会从 USB 上掉线，见 obs.mjs）。
// OBS 没连上的时候，这个按钮就是「打开 OBS」。点了以后 OBS 要起一会儿：
// 按钮写“正在打开 OBS…”、按不动，连上了自己变回摄像头开关；等了 LAUNCH_WAIT 还没连上，又变回「打开 OBS」可以再点。
const LAUNCH_WAIT = 20000;
let launching = 0;
$('camera').onclick = async () => {
  if (obs?.connected) return post({ action: 'obs', target: 'camera', on: obs?.camera !== 'on' });
  launching = Date.now(); paintCamera(); setTimeout(paintCamera, LAUNCH_WAIT + 50);
  if (!await post({ action: 'obs', target: 'show' })) { launching = 0; paintCamera(); }
};
// 选摄像头：下拉一直在，只有一个摄像头也在，列的是接着的摄像头（不算 OBS 自己的虚拟摄像头），
// 选了就让 OBS 换那个摄像头。OBS 没连上、场景里没有摄像头时它也在，只是灰着选不了。
$('lens').onchange = () => post({ action: 'obs', target: 'device', device: $('lens').value });
// 重接摄像头：画面冻住时点一下，服务让 OBS 把这台断开再接上（obs.mjs 的 reopen）。
// 接的时候按钮转着、点不了；没接上的话照服务回的话提示。
$('relens').onclick = async () => {
  const btn = $('relens'); if (btn.classList.contains('busy')) return;
  btn.classList.add('busy'); btn.disabled = true; btn.title = '正在重接摄像头…';
  try { await post({ action: 'obs', target: 'reopen' }); } finally { btn.classList.remove('busy'); btn.disabled = $('lensbtn').disabled; btn.title = '重接摄像头：画面卡住时点一下，断开再接上（人会消失两三秒）'; }
};
// 选麦克风：和选摄像头一样一直在，列的是 OBS 麦克风来源能选的设备（“系统默认”就是跟着系统设置走），选了 OBS 推出去的声音就换成那个。
$('mic').onchange = () => post({ action: 'obs', target: 'mic', device: $('mic').value });
// 下拉窄，名字里“Webcam”“Camera”这类词去掉（“Logitech Webcam C925e”写成“Logitech C925e”），全名放在鼠标提示里。
const shortCam = name => name.replace(/\b(web ?cam|camera|cam)\b/gi, '').replace(/\s+/g, ' ').trim() || name;
// 麦克风名字里单独的“Microphone”“麦克风”去掉（“Wireless Mic Rx”这种原样留着），全名放在鼠标提示里
const shortMic = name => name.replace(/\bmicrophone\b/gi, '').replace(/麦克风/g, '').replace(/\s+/g, ' ').trim() || name;
// 麦克风开关：既管静音，也显示连接状态。点一下静音，再点打开（OBS 里麦克风来源的静音）。
// 连没连上只能知道两件事：接收器插没插着（选的设备在不在 OBS 的列表里），有没有声音进来（麦克风接着时哪怕不说话也有一点底噪；
// 几秒一点声音都没有，多半是发射器没连上）。所以按钮三种颜色：绿——开着、有声音；灰——开着、没声音（或接收器拔了）；红、划一道——静音。
const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>';
$('micbtn').onclick = () => post({ action: 'obs', target: 'micmute', on: !obs?.micMuted });
// 竖屏 / 横屏（横屏时人在左边、话题在右边）：换的是 OBS 的画布（见 obs.mjs 的 layout）；直播中服务不让换。
// 没开 OBS 也能选，并记住上一次的选择：选的存在服务的设置里（settings.wide），OBS 一连上服务就照它换；
// 连着 OBS 时按钮照 OBS 现在的画布，没连上时照存着的选择。
let orientWant = null, onAirNow = false;   // onAirNow：服务说现在在直播（在推流，或者哪个平台的直播间里画面在播）——这时不能换横竖屏
const wideNow = () => obs?.connected ? !!obs.wide : !!orientWant;
$('tall').onclick = () => wideNow() && post({ action: 'obs', target: 'wide', on: false });
$('wide').onclick = () => !wideNow() && post({ action: 'obs', target: 'wide', on: true });
// 预览上几块热区的位置（照 wall.css）：竖屏话题在上、名牌和脸下面那一行在下；横屏话题在右边一栏，名牌和那一行在左半边下面。
const ZONES = {
  tall: { topic: { top: 3.5, height: 27, left: 4, right: 4 }, line: { top: 76.2, height: 6, left: 4, right: 4 }, plate: { top: 78.1, height: 10.2, left: 4, right: 4 } },
  wide: { topic: { top: 12, height: 76, left: 52, right: 3 }, line: { top: 75, height: 7, left: 3, right: 52 }, plate: { top: 78, height: 13, left: 3, right: 52 } },
};
// 横屏时直播台的排法：
// 预览从左栏挪到 #widebox（第一行，横跨左栏和中栏），下面一行还是左栏（摄像头、麦克风、特效）和中栏（推流、人数图、DJ 台）；右边信息流从上到下。竖屏时挪回左栏最上面。
function placePreview(wide) {
  const screen = document.querySelector('.screen'), box = $('widebox'), stage = document.querySelector('.stage');
  if (wide && screen.parentElement !== box) box.append(screen);
  else if (!wide && screen.parentElement !== stage) stage.prepend(screen);
  else return;
  box.hidden = !wide; document.body.classList.toggle('wide-studio', wide);
  requestAnimationFrame(() => { drawHeat(); placeInkBar(); placeRoom(); });   // 各块大小变了：曲线、画笔那一条、直播间窗口跟着重摆
}
function placeZones(wide) {
  for (const zone of document.querySelectorAll('.zone:not(.item):not(.below)')) { const z = ZONES[wide ? 'wide' : 'tall'][zone.dataset.where]; if (!z) continue; for (const k of ['top', 'height', 'left', 'right']) zone.style[k] = `${z[k]}%`; }
}
function paintMicBtn() {
  const b = $('micbtn'), have = !!obs?.connected && !!obs?.mics?.length, muted = have && !!obs.micMuted, gone = have && obs.micHere === false, heard = Date.now() - wave.heard < 3000;
  // 开着（在收音）就一直是绿的，不看这几秒有没有声音，免得说话一停顿就闪。
  // 灰只剩一种：选的那个设备不在了。几秒没声音只写在鼠标提示里。
  const say = !have ? '麦克风' : muted ? '打开麦克风（现在静音）' : gone ? '麦克风没接上：选的那个设备不在了' : heard ? '静音（现在有声音进来）' : '静音（几秒没有声音进来）';
  const icon = MIC_ICON + (muted ? '<path d="M3.5 3.5l17 17"/>' : '') + '</svg>';
  if (b.dataset.icon !== icon) { b.innerHTML = icon; b.dataset.icon = icon; }
  b.title = say; b.setAttribute('aria-label', say); b.disabled = !have;
  b.classList.toggle('active', muted); b.classList.toggle('on-air', have && !muted && !gone); b.classList.toggle('quiet-mic', have && !muted && gone);
}
setInterval(paintMicBtn, 500);
function paintMic() {
  const list = obs?.connected ? obs.mics || [] : [], box = $('mic');
  box.disabled = !list.length;
  if (document.activeElement === box) return;   // 正在选的时候不重画
  const key = JSON.stringify([list, obs?.mic]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...list.map(d => { const o = document.createElement('option'); o.value = d.id; o.textContent = shortMic(d.name); o.title = d.name; return o; }));
  if (!list.some(d => d.id === obs?.mic)) { const o = document.createElement('option'); o.value = ''; o.textContent = '选麦克风'; o.disabled = true; box.prepend(o); }
  box.value = list.some(d => d.id === obs?.mic) ? obs.mic : '';
  box.title = list.find(d => d.id === box.value)?.name || '';
}
// 麦克风实时波形：服务转来的 OBS 麦克风音量（/api/meter，一秒二十来个 0–1 的峰值），
// 每个画成一根上下对称的竖条，新的从右边进来往左走；按分贝换算（-60 dB 以下算没声音），说话看得出起伏。断了就自己重连；OBS 没连上就是一条平线。
const wave = { levels: [], last: 0, heard: 0 };   // heard：最近一次有一点声音（哪怕是底噪）的时候
(function meter() {
  const src = new EventSource('/api/meter');
  src.onmessage = e => { const v = Number(e.data); if (Number.isFinite(v)) { if (v > 0) wave.heard = Date.now(); wave.levels.push(v); if (wave.levels.length > 400) wave.levels.splice(0, wave.levels.length - 400); wave.last = Date.now(); } };
  src.onerror = () => { src.close(); setTimeout(meter, 3000); };
})();
(function drawWave() {
  const c = $('micwave'), ctx = c.getContext('2d'), k = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (w && h) {
    if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
    ctx.setTransform(k, 0, 0, k, 0, 0); ctx.clearRect(0, 0, w, h);
    const step = 3, n = Math.floor(w / step), live = obs?.connected && Date.now() - wave.last < 1500, from = wave.levels.length - n;
    ctx.fillStyle = live ? getComputedStyle(document.documentElement).getPropertyValue('--go').trim() || '#12a150' : '#c9ccd4';
    for (let i = 0; i < n; i++) {
      const v = live ? wave.levels[from + i] ?? 0 : 0, db = v > 0 ? 20 * Math.log10(v) : -100, a = Math.max(0, Math.min(1, (db + 60) / 60));
      const bar = Math.max(1.5, a * (h - 6));
      ctx.fillRect(i * step, (h - bar) / 2, 2, bar);
    }
  }
  requestAnimationFrame(drawWave);
})();
function paintLens() {
  const list = obs?.connected ? obs.cameras || [] : [], box = $('lens');
  box.disabled = !list.length;
  if (document.activeElement === box) return;   // 正在选的时候不重画
  const key = JSON.stringify([list, obs?.device]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...list.map(d => { const o = document.createElement('option'); o.value = d.id; o.textContent = shortCam(d.name); o.title = d.name; return o; }));
  if (!list.some(d => d.id === obs?.device)) { const o = document.createElement('option'); o.value = ''; o.textContent = '选摄像头'; o.disabled = true; box.prepend(o); }
  box.value = list.some(d => d.id === obs?.device) ? obs.device : '';
  box.title = list.find(d => d.id === box.value)?.name || '';
}
const CAM_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h9A1.5 1.5 0 0 1 15 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 16.5z"/><path d="M15 10.5l5.5-3.2v9.4L15 13.5"/>';
$('turn').onclick = () => post({ action: 'obs', target: 'rotate' });
// 摄像头色调：在摄像头控制台里，调了马上加到摄像头上。
// 一根冷暖滑杆：-100 最冷（淡蓝 COOL）、0 原色、100 最暖（WARM）；中间按比例混。
// 默认暖黄 #ffe3a8 正好在 60（WARM 就是照这个定的）。
const COOL = [207, 224, 255], WARM = [255, 208, 110], hex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const tintColor = v => { const t = Math.abs(v) / 100, end = v < 0 ? COOL : WARM; return hex(end.map(e => 255 + (e - 255) * t)); };
const tintValue = color => { const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)); return r < 255 ? -Math.round((255 - r) / (255 - COOL[0]) * 100) : Math.round((255 - b) / (255 - WARM[2]) * 100); };
let tintTimer = 0;
const tint = color => { document.documentElement.style.setProperty('--tint', color); clearTimeout(tintTimer); tintTimer = setTimeout(() => post({ action: 'obs', target: 'warm', color }), 120); };
$('tintpick').oninput = () => tint(tintColor(Number($('tintpick').value)));
$('tintpick').ondblclick = () => { $('tintpick').value = 0; tint('#ffffff'); };   // 双击回到原色
// 摄像头控制台：开着的时候每 0.7 秒换一张取景小图。
let shotTimer = 0;
const refreshShot = () => { clearTimeout(shotTimer); if ($('console').hidden) return; $('lensshot').src = `/api/studio/lens.jpg?t=${Date.now()}`; shotTimer = setTimeout(refreshShot, 700); };
// 上面放不下就往下弹（横屏的预览矮，摄像头那一行离左栏顶上近，往上弹会被切掉）
const toggleConsole = open => {
  $('console').hidden = !open; if (!open) return clearTimeout(shotTimer);
  paintView(true); refreshShot();
  const c = $('console'); c.classList.remove('below');
  const room = c.parentElement.getBoundingClientRect().top - c.closest('.stage').getBoundingClientRect().top;
  if (room < c.offsetHeight + 12) c.classList.add('below');
};
$('lensbtn').onclick = event => { event.stopPropagation(); toggleConsole($('console').hidden); };
document.addEventListener('click', event => { if (!$('console').hidden && !$('console').contains(event.target) && event.target !== $('lensbtn')) toggleConsole(false); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') toggleConsole(false); });
// 取景：view 是服务给的（转了几度、放大几倍、看的中心、镜像、原画面大小）；拖的时候先在页面上动，停一下再告诉 OBS。
// 取景框（可以拖、可以画、可以改大小，变焦滑块也留着）：
// 小图上一个和直播画面一样比例（竖屏 9:16）的框，框里那一块正好铺满直播画面（服务那边见 obs.mjs 的 framePlacement）。框里按住拖是挪；四个角拖是改大小（对角不动）；
// 框外面按住拖是重新画一个。变焦滑块就是框的大小：1.0× 是能框的最大那一块，往右框变小、放大。view.box 是 1.0× 时框占小图多宽多高（按转过以后的方向）。
// 框可以比原画面大：zoom 最小 ZOOM_MIN（和 obs.mjs 一样），那时摄像头在直播画面上缩小。
// 框比小图大时，小图跟着缩小、挪到让整个框都放得下的地方（fit），拖和画都按小图本身算位置（看 raw 的方框，不看 framer）。
const ZOOM_MIN = .3;
let view = { rotation: 0, zoom: 1, x: .5, y: .5, mirror: false, width: 16, height: 9, box: [1, 1] }, framingTimer = 0, dragging = null, touchedAt = 0;
const sendFraming = () => { touchedAt = Date.now(); clearTimeout(framingTimer); framingTimer = setTimeout(() => post({ action: 'obs', target: 'framing', zoom: view.zoom, x: view.x, y: view.y }), 120); };
const turnedNow = () => Math.round(view.rotation / 90) % 2 !== 0;
// 框在原画面（没转之前）上占多宽多高（0–1）
const boxSrc = () => { const [w1, h1] = view.box || [1, 1]; return turnedNow() ? [h1 / view.zoom, w1 / view.zoom] : [w1 / view.zoom, h1 / view.zoom]; };
// sync：照服务推来的取景重画（刚拖过、刚改过的 1.5 秒内不照，免得把手上的改动盖回去）；不 sync 就只按页面上现在的画。
function paintView(sync) {
  const v = obs?.view;
  if (sync && v && v.width > 0 && !dragging && Date.now() - touchedAt > 1500) view = { ...view, ...v };
  const turned = turnedNow(), W = view.width || 16, H = view.height || 9;
  // 小图的框：按转过以后的画面比例，放得下这张卡片的宽、又不超过 190 像素高（竖着的摄像头就是一个窄高的框）。
  const ratio = turned ? H / W : W / H, room = $('console').clientWidth - 20, fw = Math.max(40, Math.min(room, 190 * ratio)), fh = fw / ratio;
  Object.assign($('framer').style, { width: `${fw}px`, height: `${fh}px` });
  const [bw, bh] = boxSrc();
  // 小图和框合起来占原画面的哪一块（原画面单位）；放不下就把小图缩小 f 倍，并挪到让这一块正好在中间
  const ux0 = Math.min(0, view.x - bw / 2), ux1 = Math.max(1, view.x + bw / 2), uy0 = Math.min(0, view.y - bh / 2), uy1 = Math.max(1, view.y + bh / 2);
  const f = 1 / Math.max(ux1 - ux0, uy1 - uy0);
  const w = (turned ? fh : fw) * f, h = (turned ? fw : fh) * f;
  let ox = ((ux0 + ux1) / 2 - .5) * w, oy = ((uy0 + uy1) / 2 - .5) * h; if (view.mirror) ox = -ox;
  const th = view.rotation * Math.PI / 180, c = Math.round(Math.cos(th)), s = Math.round(Math.sin(th)), X = ox * c - oy * s, Y = ox * s + oy * c;
  Object.assign($('raw').style, { width: `${w}px`, height: `${h}px`, transform: `translate(calc(-50% - ${X}px), calc(-50% - ${Y}px)) rotate(${view.rotation}deg) scaleX(${view.mirror ? -1 : 1})` });
  Object.assign($('frame').style, { width: `${bw * 100}%`, height: `${bh * 100}%`, left: `${(view.x - bw / 2) * 100}%`, top: `${(view.y - bh / 2) * 100}%` });
  $('zoom').value = Math.round(view.zoom * 100); $('zoomval').textContent = `${view.zoom.toFixed(1)}×`;
}
// 框比原画面小：框不出原画面；框比原画面大：原画面不出框（和 obs.mjs 的 framePlacement 一样）
const clampView = () => { view.zoom = Math.min(4, Math.max(ZOOM_MIN, view.zoom)); const [bw, bh] = boxSrc(), lo = (v, b) => Math.min(b / 2, 1 - b / 2), hi = (v, b) => Math.max(b / 2, 1 - b / 2); view.x = Math.min(hi(view.x, bw), Math.max(lo(view.x, bw), view.x)); view.y = Math.min(hi(view.y, bh), Math.max(lo(view.y, bh), view.y)); };
$('zoom').oninput = () => { view.zoom = Number($('zoom').value) / 100; clampView(); sendFraming(); paintView(false); };
$('reframe').onclick = () => { view = { ...view, zoom: 1, x: .5, y: .5 }; touchedAt = Date.now(); paintView(false); post({ action: 'obs', target: 'framing', zoom: 1, x: .5, y: .5 }); };
// 小图上看到的位置（0–1，按转过、镜像过以后的样子）换成原画面上的位置：先倒着转，再去掉镜像。
function toSource(u, v) {
  const th = view.rotation * Math.PI / 180, c = Math.round(Math.cos(th)), s = Math.round(Math.sin(th)), dx = u - .5, dy = v - .5;
  let x = dx * c + dy * s; const y = -dx * s + dy * c; if (view.mirror) x = -x;
  return [x + .5, y + .5];
}
const seen = event => { const r = $('raw').getBoundingClientRect(); return [(event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height]; };   // 按小图本身（转过、镜像过以后看到的样子）的 0–1，出了小图也照算
const middle = el => { const r = $('raw').getBoundingClientRect(), b = el.getBoundingClientRect(); return [(b.left + b.width / 2 - r.left) / r.width, (b.top + b.height / 2 - r.top) / r.height]; };
// 从 anchor（对角，或开始画的那一点）拉到 at：框的宽取横竖两个方向里拉得多的那个（比例锁住），不小于最大的 1/4。
function sizeTo(anchor, at) {
  const [w1, h1] = view.box || [1, 1];
  const w = Math.min(w1 / ZOOM_MIN, Math.max(w1 / 4, Math.abs(at[0] - anchor[0]), Math.abs(at[1] - anchor[1]) * w1 / h1)), h = w * h1 / w1;
  [view.x, view.y] = toSource(anchor[0] + (at[0] >= anchor[0] ? 1 : -1) * w / 2, anchor[1] + (at[1] >= anchor[1] ? 1 : -1) * h / 2);
  view.zoom = w1 / w; clampView(); sendFraming(); paintView(false);
}
$('raw').ondragstart = event => event.preventDefault();
$('raw').onpointerdown = event => {
  event.preventDefault(); $('raw').setPointerCapture(event.pointerId); $('raw').classList.add('dragging');
  const grip = event.target.closest?.('.grip'), inside = event.target.closest?.('#frame');
  if (grip) { const c = middle($('frame')), g = middle(grip); dragging = { kind: 'size', anchor: [2 * c[0] - g[0], 2 * c[1] - g[1]] }; }   // 拉的是这个角，对角不动
  else if (inside) dragging = { kind: 'move', x: event.clientX, y: event.clientY };
  else dragging = { kind: 'draw', anchor: seen(event), x: event.clientX, y: event.clientY };   // 框外面：从这一点重新画
};
$('raw').onpointermove = event => {
  if (!dragging) return;
  if (dragging.kind === 'size') return sizeTo(dragging.anchor, seen(event));
  if (dragging.kind === 'draw') { if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) > 5) sizeTo(dragging.anchor, seen(event)); return; }   // 动了才算画（点一下不缩成最小）
  // 挪：屏幕上挪了多少，先转回原画面的方向（先倒着转，再去掉镜像），再按原画面的大小折成 0–1
  const dx = event.clientX - dragging.x, dy = event.clientY - dragging.y, a = -view.rotation * Math.PI / 180;
  let rx = dx * Math.cos(a) - dy * Math.sin(a); const ry = dx * Math.sin(a) + dy * Math.cos(a);
  if (view.mirror) rx = -rx;
  view.x += rx / $('raw').offsetWidth; view.y += ry / $('raw').offsetHeight; clampView();
  dragging = { ...dragging, x: event.clientX, y: event.clientY }; sendFraming(); paintView(false);
};
$('raw').onpointerup = $('raw').onpointercancel = () => { dragging = null; $('raw').classList.remove('dragging'); };
// —— 特效：选一个特效，特效自己的设置可以微调，但只摆几项，不堆选项 ——
// 一行一个特效：点这一行换成它（服务存在 settings.theme）；行尾齿轮展开 / 收起这个特效的设置，一次只开一个。设置只留几项：
// 黑客帝国：数字雨多亮（settings.rain）、人物边缘（乱码 / 像素 / 关）、边缘多厚、字多密、边缘多明显、人物调色多浓——边缘和调色是 OBS 里着色器的数，
// 范围和现在的值是服务从着色器里读出来的（obs.knobs），这里按 LOOK_KNOBS 挑几项摆出来，要多摆一项改这里就行。黑板：黑板多高（settings.board）。
const LOOK_KNOBS = { code: [['band_px', '边缘多厚'], ['density', '字多密'], ['strength', '多明显']], pixel: [['band_px', '边缘多厚'], ['density', '方块多密'], ['strength', '多明显']], grade: [['strength', '人物调色']] };
let lookOpen = '', tuneTimer = 0;
// 滤镜按钮：点开浮出格子，贴着按钮往下开，下面放不下就往上开；点一格换上、收起；点别处、按 Esc 收起。
function placeLooks() {
  const pop = $('looks'), btn = $('lookbtn').getBoundingClientRect(), r = pop.getBoundingClientRect(), M = 8;
  const below = innerHeight - btn.bottom - M, above = btn.top - M, up = r.height > below && above > below;
  pop.style.left = `${Math.max(M, Math.min(innerWidth - r.width - M, btn.left))}px`;
  pop.style.top = `${up ? Math.max(M, btn.top - 6 - r.height) : Math.min(btn.bottom + 6, innerHeight - r.height - M)}px`;
}
function openLooks(open) {
  $('looks').hidden = !open; $('lookbtn').setAttribute('aria-expanded', String(open));
  if (open) { placeLooks(); ($('looks').querySelector('.look.on .lookpick') || $('looks').querySelector('.lookpick')).focus({ preventScroll: true }); }
}
$('lookbtn').onclick = () => openLooks($('looks').hidden);
document.addEventListener('pointerdown', event => { if (!$('looks').hidden && !event.target.closest('#looks, #lookbtn')) openLooks(false); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('looks').hidden) { openLooks(false); $('lookbtn').focus(); } });
addEventListener('resize', () => { if (!$('looks').hidden) placeLooks(); });
new ResizeObserver(() => { if (!$('looks').hidden) placeLooks(); }).observe($('looks'));   // 展开设置、格子变高了：重新贴好
for (const row of document.querySelectorAll('.look')) {
  row.querySelector('.lookpick').onclick = () => {
    const theme = row.dataset.theme;
    if (theme === 'clear' && last?.settings?.theme !== 'clear') { openLooks(false); askClear(true); return; }   // 透明背景会露出身后的房间：先问
    post({ action: 'look', op: 'theme', value: theme }); if (!lookOpen) openLooks(false);
  };
  row.querySelector('.lookgear').onclick = () => { lookOpen = lookOpen === row.dataset.theme ? '' : row.dataset.theme; paintLooks(); };
}
// 透明背景的确认框：「露出背景」才真的换（服务那头不带 sure 不让换），「先不换」、Esc、点框外都算不换
function askClear(open) {
  $('clearbox').hidden = !open;
  if (open) $('clearno').focus(); else $('lookbtn').focus();
}
$('clearno').onclick = () => askClear(false);
$('clearyes').onclick = () => { askClear(false); post({ action: 'look', op: 'theme', value: 'clear', sure: true }); };
$('clearbox').addEventListener('pointerdown', event => { if (event.target === $('clearbox')) askClear(false); });
$('clearbox').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.stopPropagation(); askClear(false); }
  if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === $('clearno') ? $('clearyes') : $('clearno')).focus(); }   // 焦点只在两个按钮之间
});
function knobRow(label, min, max, step, value, show, send) {
  const row = el('label', 'knob'), input = el('input'), out = el('output', '', show(value));
  input.type = 'range'; input.min = min; input.max = max; input.step = step; input.value = value;
  input.oninput = () => { out.textContent = show(Number(input.value)); clearTimeout(tuneTimer); tuneTimer = setTimeout(() => send(Number(input.value)), 120); };
  row.append(el('span', '', label), input, out); row._set = v => { if (document.activeElement !== input) { input.value = v; out.textContent = show(v); } };
  return row;
}
const fmt = k => v => k.step >= 1 ? String(Math.round(v)) : k.max <= 1 ? `${Math.round(v * 100)}%` : v.toFixed(1);
const pct = v => `${Math.round(v * 100)}%`;
const lookKeys = {};
function lookRows(theme, edge, ready, knobs) {
  if (theme === 'board') return [Object.assign(knobRow('黑板多高', .2, .6, .01, last?.settings?.board ?? .35, pct, v => post({ action: 'look', op: 'board', value: v })), { _setting: 'board' })];
  const rows = [Object.assign(knobRow('数字雨多亮', .3, 4, .05, last?.settings?.rain ?? 2, pct, v => post({ action: 'look', op: 'rain', value: v })), { _setting: 'rain' })];
  if (!ready) return rows;
  const edges = el('div', 'edges'), pick = el('div', 'segmented');
  for (const [mode, label] of [['code', '乱码'], ['pixel', '像素'], ['off', '关']]) { const b = el('button', '', label); b.type = 'button'; b.dataset.edge = mode; b.onclick = () => post({ action: 'obs', target: 'edge', mode }); pick.append(b); }
  edges.append(el('span', '', '人物边缘'), pick); rows.push(edges);
  for (const which of [edge, 'grade']) for (const [key, label] of LOOK_KNOBS[which] || []) {
    const k = knobs[which]?.find(x => x.key === key); if (!k) continue;
    rows.push(Object.assign(knobRow(label, k.min, k.max, k.step, k.value, fmt(k), v => post({ action: 'obs', target: 'tune', which, key, value: v })), { _which: which, _key: key }));
  }
  return rows;
}
// 场景那几套要 assets/scenes/ 里的素材（服务报的 sceneStamp 列着有哪些文件）：上电视要电视机图 tv.png，别的要竖屏或横屏的静图
const SCENE_LOOKS = ['mirror', 'night', 'noir', 'paper', 'retro', 'tv'];
function sceneReady(theme, stamp) {
  if (!SCENE_LOOKS.includes(theme)) return true;
  return theme === 'tv' ? !!stamp['tv.png'] : !!(stamp[`${theme}-tall.jpg`] || stamp[`${theme}-wide.jpg`]);
}
function paintLooks() {
  const theme = last?.settings?.theme || 'matrix', edge = obs?.edge, ready = !!edge && edge !== 'none', knobs = obs?.knobs || {};
  $('lookname').textContent = document.querySelector(`.look[data-theme="${theme}"] .lookpick span`)?.textContent || '';
  const stamp = last?.sceneStamp || {};
  for (const row of document.querySelectorAll('.look')) {
    const on = row.dataset.theme === theme, open = row.dataset.theme === lookOpen;
    row.hidden = !on && !sceneReady(row.dataset.theme, stamp);   // 场景素材（assets/scenes/）没有的特效不列出来；正用着的照列
    row.classList.toggle('on', on); row.querySelector('.lookpick').setAttribute('aria-checked', String(on));
    row.querySelector('.lookgear').setAttribute('aria-expanded', String(open));
  }
  for (const set of document.querySelectorAll('.lookset')) {
    const which = set.dataset.theme; set.hidden = which !== lookOpen;
    const key = JSON.stringify([ready, which === 'matrix' ? edge : '', Object.keys(knobs).sort()]);
    if (key !== lookKeys[which]) { lookKeys[which] = key; set.replaceChildren(...lookRows(which, edge, ready, knobs)); }   // 换了边缘才重摆；平时只更新数（正拖着的那根不动）
    for (const row of set.children) {
      if (row._get) row._set(row._get());
      else if (row._setting) row._set(last?.settings?.[row._setting] ?? { board: .35, rain: 2 }[row._setting]);
      else if (row._key) { const k = knobs[row._which]?.find(x => x.key === row._key); if (k) row._set(k.value); }
      else if (row.classList.contains('edges')) for (const b of row.querySelectorAll('button')) { b.classList.toggle('on', b.dataset.edge === edge); b.setAttribute('aria-checked', String(b.dataset.edge === edge)); }
    }
  }
}
function paintTint() {
  const color = obs?.warm || '#ffffff', usable = !!obs?.connected && obs.camera !== 'none' && obs.camera !== 'missing';
  $('lensbtn').disabled = !usable; if (!$('relens').classList.contains('busy')) $('relens').disabled = !usable; if (!usable && !$('console').hidden) toggleConsole(false);
  if (!$('console').hidden) paintView(true);
  document.documentElement.style.setProperty('--tint', color);
  if (document.activeElement !== $('tintpick')) $('tintpick').value = Math.max(-100, Math.min(100, tintValue(color)));
}
// 抠像用哪个（见 server.mjs 的 settings.matte、matte.mjs）：选 RVM 时写它每秒几帧；抠像器没在送遮罩时 OBS 自动用着苹果那层，这里写原因。
function paintMatte() {
  const want = last?.settings?.matte || 'rvm', m = last?.matte, using = obs?.matte;
  for (const b of $('mattepick').children) { const on = b.dataset.v === want; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
  $('matteval').textContent = !m ? '' : want === 'apple' ? '用苹果插件' : using === 'rvm' ? `RVM 每秒 ${Math.round(m.fps)} 帧` : `先用苹果：${m.error || (m.healthy && !obs?.maskOk ? 'OBS 还没收到遮罩' : m.running ? 'RVM 正在启动…' : 'RVM 没在跑')}`;
}
for (const b of $('mattepick').children) b.onclick = () => post({ action: 'look', op: 'matte', value: b.dataset.v });
function paintCamera() {
  paintMatte(); paintLens(); paintMic(); paintMicBtn(); paintTint(); paintLooks();
  const lens = obs?.camera, wait = !obs?.connected && Date.now() - launching < LAUNCH_WAIT;
  // 连着 OBS 时开关是个图标：开着是摄像头，关着是划了一道的摄像头（按钮发红）；字放在鼠标提示里。没连上时是「打开 OBS」这几个字。
  const say = !obs?.connected ? (wait ? '正在打开 OBS…' : '打开 OBS') : lens === 'off' ? '开摄像头' : lens === 'missing' ? '摄像头没接上' : lens === 'none' ? '场景里没有摄像头' : '关摄像头';
  const icon = obs?.connected ? CAM_ICON + (lens === 'on' ? '' : '<path d="M3.5 3.5l17 17"/>') + '</svg>' : '';
  $('camera').classList.toggle('icon', !!icon); $('camera').title = say; $('camera').setAttribute('aria-label', say);
  if (icon) { if ($('camera').dataset.icon !== icon) { $('camera').innerHTML = icon; $('camera').dataset.icon = icon; } } else { $('camera').textContent = say; $('camera').dataset.icon = ''; }
  $('camera').disabled = wait || lens === 'missing' && obs?.connected || lens === 'none' && obs?.connected;
  $('camera').classList.toggle('active', !!obs?.connected && lens === 'off'); $('camera').classList.toggle('on-air', !!obs?.connected && lens === 'on');   // 关着的时候按钮是红的：提醒自己现在不在画面里
  const wide = wideNow(); document.querySelector('.screen').classList.toggle('wide', wide); placeZones(wide); placePreview(wide);
  $('tall').setAttribute('aria-pressed', String(!wide)); $('wide').setAttribute('aria-pressed', String(wide));
  const locked = !!obs?.connected && onAirNow; $('tall').disabled = $('wide').disabled = locked;
  $('tall').title = $('wide').title = locked ? '直播中不能换横竖屏（要停推流、关一下虚拟摄像头）' : '';
  $('setup').hidden = !obs?.connected; $('reopen').hidden = !obs?.restart;   // 没连上时上面那个大按钮已经是「打开 OBS」，最下面这个就不重复了
}
// 预览画面上的三行字（顶上的标题、中间的话题、下面那一行）各有一块热区：鼠标移上去出按钮——话题可以自己改字、撤下，
// 标题和下面那一行可以改字。改字的小框开在预览上，回车上屏、Shift 或 ⌘ 加回车换行、Esc 取消。
const editor = $('editor'), edit = $('edit');
const HOLD = { title: '标题', line: '鸣谢、带货', plate: '名牌' }, LIMIT = { title: 40, line: 60, plate: 60 };
let last = null, editing = '';
const shown = where => where === 'title' ? last?.settings?.title || '' : where === 'line' ? last?.settings?.line || '' : last?.settings?.plate || '';
function openEditor(zone) {
  editing = zone.dataset.where; edit.value = shown(editing); edit.placeholder = HOLD[editing]; edit.maxLength = LIMIT[editing];
  // 小框开在热区下面；热区在画面下半截（脸下面那一行）就开在它上面，免得伸出预览。
  const top = parseFloat(zone.style.top), low = top > 55;
  editor.style.top = low ? 'auto' : `${top + parseFloat(zone.style.height) + 1}%`; editor.style.bottom = low ? `${100 - top + 1}%` : 'auto'; editor.hidden = false; edit.focus(); edit.select();
}
const closeEditor = () => { editor.hidden = true; editing = ''; };
// 屏上每一条各有一块热区：鼠标指到哪一条，虚线只框那一条，右上角一个「撤下」只管那一条。位置照写话题那一层报来的（boxesNow）。
// 改字、朗读不在这里：念不念在拖上屏时由落在左半边还是右半边定（startDrop）；自己写一句在中栏那个框里（DJ 台）。
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.8h5V7M7 7l.8 12h8.4L17 7M10.3 10.5v5M13.7 10.5v5"/></svg>';
const SPEAK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
const QUIET = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
function paintStack(stack = []) {
  const box = $('itemzones'), boxes = boxesNow(stack), T = last?.stackType?.width ? last.stackType : null;
  const key = JSON.stringify([boxes, T?.left, T?.width, stack.map(x => x.key)]);
  if (box.dataset.sig === key) return;
  box.dataset.sig = key;
  const open = document.activeElement?.closest?.('.zone.item')?.dataset.key;
  box.replaceChildren(...stack.map((it, i) => {
    const b = boxes[i], z = el('div', 'zone item'), tools = el('span', 'tools'), btn = el('button', 'ico');
    z.dataset.where = 'topic'; z.dataset.key = it.key; z.tabIndex = 0; z.setAttribute('aria-label', it.text);
    Object.assign(z.style, { top: `${b.top * 100}%`, height: `${(b.bottom - b.top) * 100}%` }, T ? { left: `${T.left * 100}%`, right: 'auto', width: `${T.width * 100}%` } : {});
    btn.type = 'button'; btn.dataset.do = 'drop'; btn.title = '撤下'; btn.setAttribute('aria-label', '撤下'); btn.innerHTML = TRASH;
    tools.append(btn); z.append(tools);
    return z;
  }));
  if (open) box.querySelector(`.zone.item[data-key="${CSS.escape(open)}"]`)?.focus();
}
$('zones').onclick = event => {
  const hit = event.target.closest?.('[data-do]'), act = hit?.dataset.do, zone = hit?.closest('.zone');
  if (!act || !zone) return;
  const key = zone.dataset.key || '';
  if (act === 'drop') { if (key) post({ action: 'stack', op: 'drop', key }); }
  else if (act === 'clear') post({ action: 'write', where: zone.dataset.where, text: '' });
  else openEditor(zone);
  hit.blur();
};
editor.onsubmit = async event => {
  event.preventDefault();
  const ok = await post({ action: 'write', where: editing, text: edit.value });
  if (ok) closeEditor();
};
// 改字的输入框里：回车直接上屏；Shift+回车、⌘+回车是换行；Esc 关掉。
// 用输入法选字时按的那一下回车不算（那是确认选的字）。
function typing(form, box, close) {
  form.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') return close();
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (event.shiftKey || event.metaKey || event.ctrlKey) { box.setRangeText('\n', box.selectionStart, box.selectionEnd, 'end'); box.dispatchEvent(new Event('input', { bubbles: true })); }
    else form.requestSubmit();
  };
}
typing(editor, edit, closeEditor);
// 改字的小框和其他对话框都不放按钮：回车提交，Esc 取消，见上面的 typing。
// 你说的话：声音转成的文字，一段一条，新的在下面；人没往上翻的时候自动跟到最新。
let saidKey = '';
function drawSaid(s) {
  const mine = (s.turns || []).filter(t => t.role === 'host').slice(-40), v = s.voice || {};
  const key = `${mine.length}|${mine.at(-1)?.id}|${mine.at(-1)?.text.length}`;
  if (key === saidKey) return;
  saidKey = key;
  const box = $('said').parentElement, follow = box.scrollTop < 40;   // 最新的在最上面：人没往下翻，就一直停在最上面
  $('said').replaceChildren(...[...mine].reverse().map(t => { const li = el('li'); li.append(el('time', '', new Date(t.at).toLocaleTimeString('zh-CN', { hour12: false })), el('p', '', t.text)); return li; }));
  if (follow) box.scrollTop = 0;
}
// 往画面上放图用 DJ 台（贴在人前面）。
// 各平台在线人数，画成叠加的面积图：
// 最近十分钟、每十秒一个点，各平台的在线人数一层一层往上叠，最上面那条边就是几个平台加起来的总人数。叠的次序固定（抖音在最下面），颜色跟着平台走，不跟着多少走。
// 读不到人数的平台（比如没开直播间页面、抖音的人数还没读）那一层就是 0。没有图例：每一层最右边旁边标平台的标和现在的人数，0 的不标；鼠标移上去有一条竖线和那一刻各平台、合计各是多少。
const HEAT_ORDER = self.cupcatCrowd.ORDER, people = self.cupcatCrowd.people;
let heat = null, heatAt = -1;
const color = p => getComputedStyle(document.querySelector('.heat')).getPropertyValue(`--p-${p}`).trim();
// 画法在 crowd.js（直播画面上那张也用它，两边长得一样）
function drawHeat() {
  const svg = $('heat-svg'), box = $('heat-plot').getBoundingClientRect();
  if (!heat || box.width < 60 || box.height < 60) return;
  svg._scale = self.cupcatCrowd.draw(svg, heat, Math.round(box.width), Math.round(box.height), { color, font: getComputedStyle(document.body).fontFamily, at: heatAt, sum: false });
  // 标题就写现在的总人数，0 就不写；图里右上角不再重复写合计
  const total = HEAT_ORDER.reduce((n, p) => n + (heat.series[p]?.at(-1) || 0), 0);
  $('heat-total').textContent = total > 0 ? `总人数 ${people(total)}` : '';
  paintCrowdBox();
}
$('heat-plot').onpointermove = event => {
  const scale = $('heat-svg')._scale; if (!scale || !heat) return;
  const box = $('heat-plot').getBoundingClientRect(), px = event.clientX - box.left;
  heatAt = Math.max(0, Math.min(scale.n - 1, Math.round((px - scale.pad.left) / (scale.W - scale.pad.left - scale.pad.right) * (scale.n - 1))));
  const ago = (scale.n - 1 - heatAt) * heat.step / 1000, tip = $('heat-tip'), total = HEAT_ORDER.reduce((sum, p) => sum + (heat.series[p][heatAt] || 0), 0);
  tip.replaceChildren(el('div', '', ago ? `${ago >= 60 ? `${Math.floor(ago / 60)} 分 ` : ''}${ago % 60 ? `${ago % 60} 秒` : ''}前`.replace(' 前', '前') : '现在'),
    // 只列正在播的平台；那一刻有人数的也列上，免得往回看时数对不上合计
    ...[...HEAT_ORDER].reverse().filter(p => onAir(joined[p]) || heat.series[p][heatAt] > 0).map(p => { const row = el('div'), swatch = el('i'); swatch.style.background = `var(--p-${p})`; row.append(swatch, `${NAMES[p]} `, el('b', '', people(heat.series[p][heatAt] || 0)), ' 人'); return row; }),
    (() => { const row = el('div', 'sum'); row.append('合计 ', el('b', '', people(total)), ' 人'); return row; })());
  tip.hidden = false; const at = scale.x(heatAt); tip.style.left = at > box.width / 2 ? 'auto' : `${at + 10}px`; tip.style.right = at > box.width / 2 ? `${box.width - at + 10}px` : 'auto';
  drawHeat();
};
$('heat-plot').onpointerleave = () => { heatAt = -1; $('heat-tip').hidden = true; drawHeat(); };
new ResizeObserver(drawHeat).observe($('heat-plot'));
// 预览上方那一行：现在在干什么。
// 同时在干几件事就都写上，用竖线隔开；什么都没干时说它是在听还是歇着。忙着的时候前面的小圆点会闪。
function agentDoing(s) {
  const doing = [], v = s.voice || {};
  if (v.pending) doing.push('正在把你说的话转成文字');
  if (doing.length) return { busy: true, text: doing.join('｜') };
  if (s.live === false) return { busy: false, text: '' };   // 没在直播：什么都不写，小圆点也不出
  if (v.active && v.speaking) return { busy: false, text: '在听你说话' };
  if (s.cupcat?.status === 'paused' || !s.cupcat?.running) return { busy: false, text: '歇着' };
  return { busy: false, text: '待命' };
}
function paintAgent(s) { const now = agentDoing(s); $('agent').classList.toggle('busy', now.busy); $('agent').classList.toggle('idle', !now.text); $('agent').lastElementChild.textContent = now.text; }
// 三栏的宽度能拖：栏和栏之间那条线按住左右拖，松手就记住（记在这台电脑的这个应用里），下次打开还是这么宽；双击回到默认；聚焦后左右方向键也能调。
const WIDTHS = 'cupcat.studio.columns', LIMITS = { left: [220, 760], mid: [240, 680] };
let widths = {}; try { widths = JSON.parse(localStorage.getItem(WIDTHS) || '{}') || {}; } catch { /* 存不了就每次用默认的 */ }
// 栏有多宽：左栏、中栏左右各伸出 8px 给阴影和焦点框（负的外边距），量的时候扣掉，才是这一栏在网格里的宽
const colW = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0); };
const setWidth = (name, px) => { if (px) document.documentElement.style.setProperty(`--${name}`, `${px}px`); else document.documentElement.style.removeProperty(`--${name}`); };
const keepWidths = () => { try { localStorage.setItem(WIDTHS, JSON.stringify(widths)); } catch { /* 同上 */ } };
for (const name of Object.keys(LIMITS)) if (widths[name] >= LIMITS[name][0] && widths[name] <= LIMITS[name][1]) setWidth(name, widths[name]); else delete widths[name];
for (const bar of document.querySelectorAll('.split')) {
  const name = bar.dataset.col, pane = bar.previousElementSibling, feed = document.querySelector('.feed');
  // 最宽到哪：这一栏自己的上限，并且右边的信息流至少留 280 像素。from、room：开始拖的那一刻这一栏和信息流各有多宽。
  const fit = (from, room, want) => Math.round(Math.max(LIMITS[name][0], Math.min(LIMITS[name][1], from + room - 280, want)));
  const apply = w => { widths[name] = w; setWidth(name, w); };
  // 横屏时下面两栏中间那条线只调两栏之间的比例：左栏宽多少中栏就窄多少，两栏加起来（预览的宽）不变。
  const share = (left0, mid0, want) => { const total = left0 + mid0, left = Math.round(Math.max(LIMITS.left[0], total - LIMITS.mid[1], Math.min(LIMITS.left[1], total - LIMITS.mid[0], want))); widths.left = left; widths.mid = total - left; setWidth('left', left); setWidth('mid', total - left); };
  // 左栏是画面、中栏是直播操作，两栏中间那条线是 mid（管直播操作那一栏），want 是直播操作那一栏想要的宽
  const shareMid = (mid0, left0, want) => { const total = left0 + mid0, mid = Math.round(Math.max(LIMITS.mid[0], total - LIMITS.left[1], Math.min(LIMITS.mid[1], total - LIMITS.left[0], want))); widths.mid = mid; widths.left = total - mid; setWidth('mid', mid); setWidth('left', total - mid); };
  const paired = () => name === 'mid' && document.body.classList.contains('wide-studio');
  // 横屏时右边那条线（预览加两栏和信息流之间）：改的是两栏加起来的宽，两栏按原来的比例一起变。信息流至少留 280。
  const scaled = () => name === 'left' && document.body.classList.contains('wide-studio');
  const scale = (left0, mid0, room, want) => {
    const ratio = left0 / (left0 + mid0), lo = Math.max(LIMITS.left[0] / ratio, LIMITS.mid[0] / (1 - ratio)), hi = Math.min(LIMITS.left[1] / ratio, LIMITS.mid[1] / (1 - ratio), left0 + mid0 + room - 280);
    const total = Math.max(lo, Math.min(hi, want)), left = Math.round(total * ratio);
    widths.left = left; widths.mid = Math.round(total) - left; setWidth('left', widths.left); setWidth('mid', widths.mid);
  };
  const leftNow = () => colW(document.querySelector('.stage'));
  const midNow = () => colW(document.querySelector('.ops'));
  bar.onpointerdown = event => {
    event.preventDefault(); bar.setPointerCapture(event.pointerId);
    const x0 = event.clientX, w0 = colW(pane), room = feed.getBoundingClientRect().width, m0 = midNow(), l0 = leftNow(), pair = paired(), both = scaled();
    bar.classList.add('dragging'); document.body.classList.add('resizing');
    bar.onpointermove = move => pair ? shareMid(w0, l0, w0 + move.clientX - x0) : both ? scale(l0, m0, room, l0 + m0 + move.clientX - x0) : apply(fit(w0, room, w0 + move.clientX - x0));
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null; bar.classList.remove('dragging'); document.body.classList.remove('resizing'); keepWidths(); };
  };
  bar.ondblclick = () => { delete widths[name]; setWidth(name, 0); keepWidths(); };
  bar.onkeydown = event => { const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0; if (!step) return; event.preventDefault(); const w0 = colW(pane); if (paired()) { shareMid(w0, leftNow(), w0 + step); keepWidths(); return; } if (scaled()) { const l0 = leftNow(), m0 = midNow(); scale(l0, m0, feed.getBoundingClientRect().width, l0 + m0 + step); keepWidths(); return; } apply(fit(w0, feed.getBoundingClientRect().width, w0 + step)); keepWidths(); };
}
// 中间栏上下两块之间那条线也能拖：按住上下拖，改曲线图占多高，剩下的给转写；一样记住、双击复位、聚焦后上下方向键也能调。
{
  const bar = document.querySelector('.hsplit'), pane = document.querySelector('.heat'), column = document.querySelector('.ops');
  const fitHeight = want => Math.round(Math.max(150, Math.min(column.getBoundingClientRect().height - 170, want)));
  const applyHeight = h => { widths.heat = h; setWidth('heat', h); };
  if (widths.heat >= 150 && widths.heat <= 3000) setWidth('heat', widths.heat); else delete widths.heat;
  bar.onpointerdown = event => {
    event.preventDefault(); bar.setPointerCapture(event.pointerId);
    const y0 = event.clientY, h0 = pane.getBoundingClientRect().height;
    bar.classList.add('dragging'); document.body.classList.add('resizing-rows');
    bar.onpointermove = move => applyHeight(fitHeight(h0 + move.clientY - y0));
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null; bar.classList.remove('dragging'); document.body.classList.remove('resizing-rows'); keepWidths(); };
  };
  bar.ondblclick = () => { delete widths.heat; setWidth('heat', 0); keepWidths(); };
  bar.onkeydown = event => { const step = event.key === 'ArrowUp' ? -16 : event.key === 'ArrowDown' ? 16 : 0; if (!step) return; event.preventDefault(); applyHeight(fitHeight(pane.getBoundingClientRect().height + step)); keepWidths(); };
}
// 平台用标志认，不写字；标志是本机存的各平台官网图标，没有这张图时退回写名字。
function logo(platform) { const img = el('img', 'logo'); img.src = `/logo/${platform}.png`; img.alt = img.title = NAMES[platform] || platform; img.onerror = () => img.replaceWith(el('span', '', img.alt)); return img; }

// —— 各平台：每个平台在左栏只有一行，一个标志、一句状态、一个操作，状态和推流码都在这一行里。
// 状态里合着两件事：推流（没贴码就没有开始、停止，只有推流码那个钥匙按钮是空心灰的）和弹幕读没读到（读到了写“多少人在看”）。
// B站、小红书、视频号贴一次推流地址和推流码，之后在这里开、停，不用进 OBS；推流码只送给本机服务存着，页面上不回显。抖音那一行见下。 ——
const PUSH = aired(['bilibili', 'xiaohongshu', 'weixin', 'douyin', 'youtube', 'tiktok']), rows = {};
// 每个平台直播怎么开，在设置「平台」里选（platforms.mjs 的 liveMode）：
// 虚拟摄像头——OBS 虚拟摄像头进平台的直播伴侣，那边推、这边只读评论，这一行没有推流码；推流码——贴了码由这边推。
const LIVE_MODE = window.CUPCAT_PLATFORMS?.liveMode || { douyin: 'cam', weixin: 'cam' };
const CAM_PLATFORMS = Object.keys(LIVE_MODE).filter(p => LIVE_MODE[p] === 'cam');
let outputs = null, joined = {};   // joined：各平台的直播间弹幕读没读到、在线多少人（服务推过来的）
const span = at => { const s = Math.max(0, Math.floor((Date.now() - at) / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
// 每个平台怎么开播：各平台开播方式不同，很多步骤手动更快，所以每一行放一个「?」，点开是步骤说明：
// 平时不显示，点那一行最后的「?」才弹出来；点别处或按 Esc 收起。步骤照实测过的写，没实测的地方写明。
// 按这个平台选的开法（cam / key）取；这个平台这种开法没写专门的，用 HOW_ANY 里通用的。
const HOW_ANY = {
  cam: name => ({ steps: [`打开${name}的直播伴侣，摄像头选「OBS Virtual Camera」（OBS 开着，虚拟摄像头会自己开）`, '直播伴侣里开始直播', `回到这里，${name}这一行点「开始」，弹幕和人数才接上`, '下播：在直播伴侣里结束直播'], note: '' }),
  key: name => ({ steps: [`在${name}的开播页面复制服务器地址和推流码，点这一行的钥匙贴进去`, `回到这里，${name}这一行点「开始」`, '下播：这里连点两下「停止」，再到平台那边关直播'], note: '' }),
};
const HOW = {
  douyin: { cam: { steps: ['打开「抖音直播伴侣」，摄像头选「OBS Virtual Camera」（OBS 开着，虚拟摄像头会自己开）', '直播伴侣里点「开始直播」', '回到这里，抖音这一行点「开始」，弹幕和人数才接上', '下播：直播伴侣里点「关播」'], note: '' } },
  bilibili: { key: { steps: ['Chrome 打开 link.bilibili.com →「我的直播间」→「开播设置」', '选分区，点「开始直播」（一点就公开开播了）', '把页面上的服务器地址和串流密钥复制下来，点这一行的钥匙贴进去；码每次开播可能会换', '回到这里，B站这一行点「开始」', '下播：这里连点两下「停止」，再到网页点「关闭直播」'], note: '没在网页上点「开始直播」就推，B站会把连接断掉。' } },
  xiaohongshu: { key: { steps: ['手机小红书：底下「+」→「Camera」→ 切到「Live」→ 类型选「电脑」→ 上面切到「OBS」，第 2 步有 6 位验证码', 'Chrome 打开 www.xiaohongshu.com/zhibo/obs，输验证码，点「串流秘钥」，复制下来点这一行的钥匙贴进去', '回到这里，小红书这一行点「开始」', '推上以后，手机那一页点「进入直播」，可以抽奖、发红包'], note: '小红书直播助手 Mac 版会把竖屏裁成横的，别用它。' }, cam: { steps: HOW_ANY.cam('小红书').steps, note: '小红书直播助手 Mac 版会把竖屏裁成横的，别用它。' } },
  weixin: { key: { steps: HOW_ANY.key('视频号').steps, note: '视频号的推流权限要单独申请，没批下来时用虚拟摄像头。' } },
  youtube: { key: { steps: ['Chrome 打开 YouTube 工作室 →「创建」→「开始直播」→「直播」那一页', '推流地址 rtmp://a.rtmp.youtube.com/live2，推流码在同一页，复制下来点这一行的钥匙贴进去', '回到这里，YouTube 这一行点「开始」', '工作室里看到画面后，没自动开播就点「开始直播」', '要读弹幕和人数：Chrome 开着这场直播的观看页（youtube.com/watch?v=…）'], note: 'YouTube 的推流码一般不变，存一次就行。隐私要设 Public，不然聊天读不到。' } },
  tiktok: { key: { steps: ['账号没有电脑直播资格（LIVE Producer 进不去）就拿不到推流码，只能手机开播', '有资格的账号：livecenter.tiktok.com/producer 里有服务器地址和推流码，复制下来点这一行的钥匙贴进去，再点「开始」'], note: '' } },
};
function helpFor(platform, head) {
  const mode = CAM_PLATFORMS.includes(platform) ? 'cam' : 'key', how = HOW[platform]?.[mode] || HOW_ANY[mode](NAMES[platform] || platform);
  const btn = el('button', 'helpbtn', '?'), pop = el('div', 'helppop'), title = el('b', '', `${NAMES[platform]}怎么开播`), list = el('ol');
  btn.type = 'button'; btn.title = `${NAMES[platform]}怎么开播`; btn.setAttribute('aria-label', btn.title); btn.setAttribute('aria-expanded', 'false');
  pop.hidden = true; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', btn.title);
  for (const s of how.steps) list.append(el('li', '', s));
  pop.append(title, list); if (how.note) pop.append(el('p', '', how.note));
  btn.onclick = event => { event.stopPropagation(); const open = pop.hidden; closePops(); pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); if (open) reveal(pop); };
  pop.onclick = event => event.stopPropagation();
  head.append(btn, pop);
}
// 泡泡浮在这一行下面，不占地方：最下面几行点开会落到看得见的范围外，把这一栏滚到露出整个泡泡
function reveal(pop) { const col = pop.closest('main'), over = col ? pop.getBoundingClientRect().bottom + 8 - col.getBoundingClientRect().bottom : 0; if (over > 0) col.scrollTop += over; }
function closePops() { for (const r of Object.values(rows)) r.fold?.(false); for (const m of document.querySelectorAll('.helppop')) m.hidden = true; for (const b of document.querySelectorAll('.helpbtn')) b.setAttribute('aria-expanded', 'false'); }
document.addEventListener('keydown', event => { if (event.key === 'Escape') closePops(); });
for (const platform of PUSH) {
  // 推流码那个钥匙按钮一直在，颜色和形状表示有没有码：有码——实心钥匙、绿；没码——空心钥匙、灰色虚线框。
  // 点一下在这一行下面弹出一个小窗（和「?」的泡泡一样浮着，不撑开这一行），填着现在的推流地址和推流码；再点一下、点别处、按 Esc 关上。
  // 没有「换推流码」「取消」之类的按钮：改了停一下就自己存，关上之前也先存；两格都删空就是清掉。推着的时候看得到、改不了。
  const li = el('li'), head = el('div', 'head'), status = el('span', 'status'), go = el('button', 'go'), edit = el('button', 'keybtn');
  const form = el('form', 'keys keypop'), server = el('input'), key = el('input'), note = el('span', 'keynote'), title = el('b', '', `${NAMES[platform]}的推流码`);
  form.hidden = true; edit.type = go.type = 'button'; edit.setAttribute('aria-expanded', 'false');
  server.placeholder = '推流地址'; server.autocomplete = 'off'; server.spellcheck = false; server.setAttribute('aria-label', `${NAMES[platform]}的推流地址`);
  key.placeholder = '推流码'; key.autocomplete = 'off'; key.spellcheck = false; key.setAttribute('aria-label', `${NAMES[platform]}的推流码`);
  // 一行从右往左：「?」、「开始」、推流码钥匙（走虚拟摄像头的没有钥匙）。
  // 走虚拟摄像头的平台不在这里推流：直播伴侣那边开播，这边不知道，所以点「开始」告诉它——
  // 应用把它里面的这个平台的直播间网页重新打开一遍，接上新开的直播。只在应用里有（浏览器里没有应用的直播间网页可刷）。
  if (CAM_PLATFORMS.includes(platform)) {
    go.textContent = '开始'; go.title = `${NAMES[platform]}那边开播了：让应用里的${NAMES[platform]}直播间重新打开，接上直播`;
    go.hidden = !window.webkit?.messageHandlers?.studio;
    go.onclick = () => { window.webkit?.messageHandlers?.studio?.postMessage({ op: 'reload', platform }); go.textContent = '已接上'; setTimeout(() => { go.textContent = '开始'; }, 2500); };
    head.append(logo(platform), status, go); helpFor(platform, head); li.append(head); $('push').append(li); rows[platform] = { li, status, go }; continue;
  }
  form.setAttribute('role', 'dialog'); form.setAttribute('aria-label', `${NAMES[platform]}的推流码`);
  form.append(title, server, key, note); head.append(logo(platform), status, edit, form, go); helpFor(platform, head); li.append(head); $('push').append(li);
  let stored = { server: '', key: '' }, saving = null;
  const fold = open => {
    if (!open) { if (form.hidden) return; void keep(); }   // 关上之前把改了还没存的存掉（keep 先把两格的字取走，再清空也不影响）
    form.hidden = !open; edit.setAttribute('aria-expanded', String(open));
    if (!open) { clearTimeout(saving); server.value = key.value = ''; note.textContent = ''; }
  };
  form.onclick = event => event.stopPropagation();
  edit.onclick = async event => {
    event.stopPropagation();
    if (!form.hidden) return fold(false);
    closePops();
    try {
      const res = await fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'push', op: 'reveal', platform }) });
      const answer = await res.json().catch(() => ({})); if (!res.ok) throw new Error(answer.error || '读不出推流码');
      stored = { server: answer.server || '', key: answer.key || '' }; server.value = stored.server; key.value = stored.key; note.textContent = '';
    } catch (error) {
      // 没读出来：两格空着，不能拿上回读到的比出「删空了」把存着的清掉
      stored = { server: '', key: '' }; note.textContent = why(error);
    }
    fold(true); if (!server.value) server.focus(); reveal(form);
  };
  // 改了停 0.8 秒就存（或者按回车、点到别处马上存）；两格都空了是清掉；只填了一格先不存，等另一格。
  async function keep() {
    clearTimeout(saving);
    if (form.hidden) return;   // 关上以后（两格已清空）失去焦点那一下不算“删空”
    const now = { server: server.value.trim(), key: key.value.trim() };
    if (now.server === stored.server && now.key === stored.key) return;
    if (!now.server && !now.key) { if (await post({ action: 'push', op: 'clear', platform })) { stored = now; note.textContent = '已清掉'; } return; }
    if (!now.server || (!now.key && !/^rtmps?:\/\/[^/]+\/.+\/[^/]+$/i.test(now.server))) { note.textContent = ''; return; }
    if (await post({ action: 'push', op: 'save', platform, server: now.server, key: now.key })) { stored = now; note.textContent = '已保存'; } else note.textContent = $('error').textContent;
  }
  for (const box of [server, key]) { box.oninput = () => { note.textContent = ''; clearTimeout(saving); saving = setTimeout(keep, 800); }; box.onblur = keep; }
  form.onkeydown = event => { if (event.isComposing || event.keyCode === 229) return; if (event.key === 'Escape') fold(false); else if (event.key === 'Enter') { event.preventDefault(); void keep(); } };
  form.onsubmit = event => { event.preventDefault(); void keep(); };
  // 停止要连点两下：直播中手滑点一下不会断流。还没有推流码时点「开始」先弹出填码的小窗。
  let armed = 0;
  go.onclick = event => {
    if (outputs && !outputs[platform]?.saved) return edit.onclick(event);
    const on = ['live', 'connecting'].includes(outputs?.[platform]?.state);
    if (!on) return post({ action: 'push', op: 'start', platform });
    if (Date.now() - armed < 3000) { armed = 0; return post({ action: 'push', op: 'stop', platform }); }
    armed = Date.now(); paintPush(); setTimeout(paintPush, 3100);
  };
  rows[platform] = { li, status, go, edit, form, server, key, note, fold, armed: () => Date.now() - armed < 3000 };
}
document.addEventListener('click', event => { if (!event.target.closest?.('.helppop, .keypop')) closePops(); });   // 点别处关上推流码小窗和「怎么开播」
const KEY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M21 12v2"/></svg><svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg>';   // 展开时小箭头朝上（studio.css）
// 直播间报警：盯着几个平台的直播间，比如有没有被封，实时反映在界面上。
// 看得到的几样——直播间页面上出现“违规”“封禁”“警告”之类的字；推稳了的流被平台断开；在推着可直播间页面显示已下播；推流连着几次都推不上。不看画面停没停。
// 有一样就把那个平台那一行写红，顶上那一条里也挂一块红牌子，写着是哪个平台、看到了什么。直播间页面要开在 Chrome 里（插件在读），不开就只看得到推流那一头。
// 在不在播只看网页元素，不读画面：读得到在线人数、页面上又没写已下播之类的字。
const onAir = p => !!p?.connected && p.kind !== 'off' && p.online != null;
function alarmOf(platform) {
  // 抖音、视频号走直播伴侣：直播台不知道直播伴侣有没有在往这个平台推。不能拿“现在有哪儿在直播”当它在推，
  // 不然别的平台在播时，没在播的视频号会被误报「在推，可直播间显示……」。
  // 所以这两个平台只看它自己的直播间页面：页面上在播才算在播（才查画面停没停），不报“在推却显示未开播”。
  const cam = CAM_PLATFORMS.includes(platform), o = outputs?.[platform], p = joined[platform], pushing = cam ? onAir(p) : ['live', 'connecting'].includes(o?.state);
  if (p?.connected && p.kind === 'alert') return `直播间显示“${p.notice}”`;
  if (o?.state === 'connecting' && o.droppedAt && Date.now() - o.droppedAt < 120000) return `平台断开了推流，正在重连${o.why ? `：${o.why}` : ''}`;
  if (o?.state === 'failed') return `推流停了：${o.error || '连不上平台'}`;
  if (!cam && pushing && p?.connected && p.kind === 'off') return `在推，可直播间显示“${p.notice}”`;
  return '';
}
let alarmKey = '';
function paintAlarm() {
  const list = PUSH.map(p => [p, alarmOf(p)]).filter(([, a]) => a), key = list.map(x => x.join(':')).join('|');
  if (key === alarmKey) return; alarmKey = key;
  const box = $('alarm'); box.hidden = !list.length;
  box.textContent = list.map(([p, a]) => `${NAMES[p]}：${a}`).join('；'); box.title = box.textContent;
  if (list.length) { box.classList.remove('fresh'); void box.offsetWidth; box.classList.add('fresh'); }   // 新出的报警闪几下
}
function paintPush() {
  paintAlarm();
  for (const platform of PUSH) {
    const r = rows[platform], o = outputs?.[platform], on = o && ['live', 'connecting'].includes(o.state), p = joined[platform];
    // 直播间页面接上了，不等于那边在播：
    // 页面上写着“已下播 / 未开播”（stage.kind 是 off）、读不到在线人数（没播的直播间页面上没有这个数，抖音实测过），都算没开播，写「未开播」。
    const offAir = p?.connected && !onAir(p);
    // 在线人数是 0 就不写：开着播、没人看，只写「在播」
    const viewers = !p?.connected ? '' : offAir ? '未开播' : p.online > 0 ? `${p.online.toLocaleString('zh-CN')} 人在看` : '';
    // 状态前一个小圆点、字也跟着变色，不同状态一眼分得出：
    // unset 未设置（浅灰）、off 未开播（琥珀）、wait 正在连（琥珀、闪）、live 开播了（绿、一跳一跳）、bad 出事了（红）。tone 见 studio.css 的 .status[data-tone]。
    const roomLive = p?.connected && !offAir;
    r.li.title = p?.connected ? p.title || '' : '';
    if (CAM_PLATFORMS.includes(platform)) {
      const alarm = alarmOf(platform);
      r.li.className = alarm ? 'alarm' : obs?.virtualcam ? 'cam' : 'off';
      r.status.textContent = alarm || (!obs?.connected ? 'OBS 没连上' : !obs.virtualcam ? '虚拟摄像头没开' : viewers || '虚拟摄像头开着');
      r.status.dataset.tone = alarm || !obs?.connected || !obs.virtualcam ? 'bad' : roomLive ? 'live' : 'off';
      continue;
    }
    const alarm = alarmOf(platform);
    r.li.className = alarm ? 'alarm' : o?.state || 'off';
    // 没贴推流码：直播间页面接上了就照直播间写（未开播 / 人数），没接上写「未设置」，这一行不留空
    const said = viewers || (roomLive ? '在播' : '');
    r.status.textContent = alarm ? alarm : !outputs ? said || '未连接' : !o?.saved ? said || '未设置'
      : o.state === 'live' ? `在推 ${span(o.since)}${viewers ? `｜${viewers}` : ''}` : o.state === 'connecting' ? '正在连…' : o.state === 'failed' ? `没推上：${o.error || '原因不明'}` : said || '未开播';
    r.status.dataset.tone = alarm || o?.state === 'failed' ? 'bad' : o?.state === 'live' || roomLive ? 'live' : o?.state === 'connecting' ? 'wait' : !outputs || !o?.saved ? (p?.connected ? 'off' : 'unset') : 'off';
    r.go.textContent = !on ? '开始' : r.armed() ? '再点一次停止' : '停止'; r.go.classList.toggle('active', !!on);
    r.go.disabled = !!o?.saved && !on && !obs?.connected;
    if (!r.edit.dataset.drawn) { r.edit.innerHTML = KEY_ICON; r.edit.dataset.drawn = '1'; }
    const say = !outputs ? '推流码' : on ? '推流码（推着的时候不能改）' : o?.saved ? '有推流码' : '还没有推流码';
    r.edit.title = say; r.edit.setAttribute('aria-label', say); r.edit.classList.toggle('has-key', !!o?.saved); r.edit.disabled = !outputs;
    r.server.readOnly = r.key.readOnly = !!on;   // 推着的时候看得到、改不了
  }
}
setInterval(paintPush, 1000);

// 预览是服务端从 OBS 一张张取来的画面。OBS 没开时垫上直播画面那两层自己的页面（/wall 的背景层、人前面那层，?look=1 不出声），
// 上屏、回答、贴图照样看得见，不开播也能试；OBS 连上了就撤掉，换回 OBS 的画面。
function preview(connected) {
  $('nosignal').hidden = true;
  for (const [id, layer] of [['lookback', 'backdrop'], ['lookfront', 'front']]) {
    const f = $(id);
    if (connected) { if (!f.hidden) { f.hidden = true; f.removeAttribute('src'); } }
    else if (f.hidden) { f.hidden = false; f.src = `/wall?${layer}=1&look=1`; }
  }
  if (!connected) { if (previewOn) { $('preview').removeAttribute('src'); previewOn = false; } return; }
  if (!previewOn) { $('preview').src = `/api/studio/preview.mjpg?t=${Date.now()}`; previewOn = true; }
}
$('preview').onerror = () => { previewOn = false; setTimeout(() => preview(!!obs?.connected), 1500); };

// 顶上的平台指示灯：接上的亮绿点。读得到在线人数就写“多少人在看”；读不到就只写接上了，不拿别的数冒充。

// —— 观众：发言和礼物 ——
const clock = at => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const money = yuan => yuan ? `约 ¥${yuan % 1 ? yuan.toFixed(1) : yuan}` : '';
const same = (a, b) => a && b && a.platform === b.platform && a.author === b.author;
// 信息流里这一条是不是在屏上那一摞里
const stacked = (kind, id) => onStack.split('\n').includes(`${kind}:${id}`);
// 拖一条发言到直播画面上：鼠标边上跟着一张小条。松在屏上已有的那一条上是「替换」它（位置不变），松在最后一条下面是「新添」接在后面；松在别处就是不放
// 每一条在画面上的上下边是写话题的那一层报来的（stackBoxes）。
// 监听挂在整页上，不挂在把手上：拖出信息流以后列表会重画，把手那个按钮可能已经不在了。
const GRIP = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.4"/><circle cx="10.5" cy="3.5" r="1.4"/><circle cx="5.5" cy="8" r="1.4"/><circle cx="10.5" cy="8" r="1.4"/><circle cx="5.5" cy="12.5" r="1.4"/><circle cx="10.5" cy="12.5" r="1.4"/></svg>';
// 屏上每一条在画面上的上下边：写话题的那一层报来的最准；它没报（很旧的页面、还没画完）就照字数估，一条接一条往下排
function boxesNow(stackNow = last?.stack || []) {
  const em = (last?.stackRoom?.need || .1) / 2.4;
  const tallOf = (text, first) => em * (.62 * 1.3 + .62 * .3 + Math.max(1, Math.ceil([...String(text || '')].length / 12)) * 1.3) + (first ? 0 : em * .45);
  const told = new Map((last?.stackBoxes || []).filter(b => b.bottom > b.top).map(b => [b.key, b]));
  let cursor = last?.stackType?.top || .08;
  return stackNow.map((x, i) => { const b = told.get(x.key) || { key: x.key, top: cursor, bottom: Math.min(1, cursor + tallOf(x.text, i === 0)) }; cursor = b.bottom; return b; });
}
function startDrop(event, r) {
  if (event.button !== 0 || document.body.classList.contains('dropping')) return;
  event.preventDefault();
  const ghost = el('div', 'dropghost');
  const boxes = boxesNow(), em = (last?.stackRoom?.need || .1) / 2.4;
  const tallOf = (text, first) => em * (.62 * 1.3 + .62 * .3 + Math.max(1, Math.ceil([...String(text || '')].length / 12)) * 1.3) + (first ? 0 : em * .45);
  // 新添：从最后一条下边到画面底都算落点；里面一个虚线框，是这一条放上去大概占多大
  // 屏幕上没位置了就不能再往下添（见下面的 full）
  const tall = tallOf(r.text, !boxes.length);
  const lowest = boxes.length ? Math.max(...boxes.map(b => b.bottom)) : .08;
  // 所见即所得：虚线框里的字照画面那一层报来的排法写（位置、宽、字号、行高、字体都按画面比例换算到预览上），
  // 上屏以后就是这个位置、这么大、这么折行；框正好贴着字，上下左右不留空
  const T = last?.stackType?.font ? last.stackType : null, H = $('drops').parentElement.getBoundingClientRect().height || 1;
  const add = el('div', 'add'); add.dataset.to = 'add'; add.style.top = `${lowest * 100}%`; add.style.height = `${(1 - lowest) * 100}%`;
  const shape = el('div', 'shape'), who = el('p', 'shape-who', `${$('anon')?.checked ? '网友' : r.author || '网友'}：`), said = el('p', 'shape-said', String(r.text || ''));
  let inner = null;
  if (T) {
    // 照 1920 高的画面原大排好，再整个缩到预览那么大：预览很小，直接用小字号排会被浏览器的最小字号顶大，折行和高度就不准了
    const W = $('drops').parentElement.getBoundingClientRect().width || 1, BIG = 1920, k = H / BIG;
    inner = el('div', 'shape-in'); inner.append(who, said); shape.append(inner); shape.classList.add('exact');
    add.style.left = add.style.right = '0';
    Object.assign(inner.style, { width: `${T.width * W / k}px`, transform: `scale(${k})` });
    Object.assign(shape.style, { left: `${T.left * 100}%`, width: `${T.width * 100}%`, top: `${(boxes.length ? T.gap : Math.max(0, T.top - lowest)) * H}px` });
    Object.assign(said.style, { fontSize: `${T.font * BIG}px`, lineHeight: String(T.line), letterSpacing: `${T.spacing}em`, fontFamily: T.family, fontWeight: T.weight });
    Object.assign(who.style, { fontSize: `${T.from * BIG}px`, lineHeight: String(T.line), marginBottom: `${T.fromGap * BIG}px`, fontFamily: T.fromFamily, fontWeight: T.fromWeight });
    shape.dataset.k = k;
  } else shape.append(who, said);
  add.append(shape);
  const swaps = boxes.map(b => { const d = el('div', 'swap', '替换'); d.dataset.to = 'replace'; d.dataset.key = b.key; d.style.top = `${b.top * 100}%`; d.style.height = `${(b.bottom - b.top) * 100}%`; if (T) { d.style.left = `${T.left * 100}%`; d.style.right = 'auto'; d.style.width = `${T.width * 100}%`; } return d; });
  // 屏幕写满了（服务的 stackFull）：没有新添，只能替换
  const full = !!last?.stackFull || (boxes.length > 0 && lowest + tall > 1);
  // 画面从中间分左右：松在左半边只上屏，松在右半边上屏并且马上念。两半各一个标记，鼠标在哪一半哪一半亮
  const sides = ['quiet', 'loud'].map(k => { const i = el('i', `side ${k}`); i.innerHTML = `${k === 'loud' ? SPEAK : QUIET}<b>${k === 'loud' ? '朗读' : '不朗读'}</b>`; return i; });
  const loudAt = e => { const b = $('drops').getBoundingClientRect(); return e.clientX >= b.left + b.width / 2; };
  $('drops').replaceChildren(...sides, ...(full ? [] : [add]), ...swaps);
  // 先认替换（盖在上面的那几块），再认新添
  let zones = full ? swaps : [...swaps, add];
  // 拖着的小条大一点：上面一行平台和名字，下面整句话
  const head = el('p', 'ghost-who'); head.append(logo(r.platform), el('b', '', r.author || '网友'));
  ghost.append(head, el('p', 'ghost-said', String(r.text || '').slice(0, 200)));
  document.body.append(ghost); document.body.classList.add('dropping'); $('drops').hidden = false;
  // 虚线框真排出来比剩下的地方还高：放不下，也算写满
  // 缩小以后占多高，框就多高
  if (inner) shape.style.height = `${inner.offsetHeight * Number(shape.dataset.k)}px`;
  if (!full && shape.getBoundingClientRect().bottom > add.getBoundingClientRect().bottom + 1) { add.remove(); zones = swaps; }
  const at = e => zones.find(z => { const b = z.getBoundingClientRect(); return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom; });
  const move = e => { ghost.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 14}px)`; const z = at(e); for (const c of zones) c.classList.toggle('over', c === z); const loud = loudAt(e); sides[0].classList.toggle('on', !!z && !loud); sides[1].classList.toggle('on', !!z && loud); };
  const end = e => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('keydown', esc);
    // 先看松在哪一块，再把落点收起来（收起来以后就量不到位置了）
    const z = e.type === 'pointerup' ? at(e) : null, read = !!z && loudAt(e);
    ghost.remove(); document.body.classList.remove('dropping'); $('drops').hidden = true; for (const c of zones) c.classList.remove('over');
    if (z?.dataset.to === 'replace') post({ action: 'stack', op: 'replace', key: z.dataset.key, id: r.id, read });
    else if (z) post({ action: 'stack', op: 'add', id: r.id, read });
  };
  const esc = e => { if (e.key === 'Escape') end(e); };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('keydown', esc);
  move(event);
}
function nameButton(r, gave) {
  const who = el('p', 'who'), button = el('button', gave ? 'gave' : '', r.author || '（没有昵称）');
  // 上过屏的人名字高亮（服务记着这一场谁上过屏，aired）
  if (onAired.has(`${r.platform}|${r.author}`)) button.classList.add('aired');
  button.onclick = () => { person = { platform: r.platform, author: r.author }; draw(true); };
  who.append(logo(r.platform), button);
  return who;
}
// 信息流停住（鼠标在上面时）：停住那一刻有哪些条；顶上的“↑ N 条新的”
let frozen = null;
const moreBtn = el('button', 'newmore'); moreBtn.type = 'button'; moreBtn.hidden = true;
function freeze() { const list = $('stream-list'); frozen = new Set([...list.children].map(li => li.dataset.key)); frozen.view = JSON.stringify([tab, $('where').value, $('find').value.trim().toLowerCase(), person]); }
function showMore(n) { moreBtn.hidden = !n; if (n) { moreBtn.textContent = `↑ ${n} 条新的`; moreBtn.style.top = `${$('stream-list').offsetTop + 10}px`; } }   // 浮在列表最上面
function thaw() { frozen = null; draw(true); }
function draw(force) {
  // 直播间窗口的那一页：只有地址栏和应用盖上来的网页窗口。
  const room = tab.startsWith('room:') ? tab.slice(5) : '';
  $('roombox').hidden = !room; placeRoom();
  if (room) { document.querySelector('.filters').hidden = $('stream-list').hidden = $('saidbox').hidden = true; $('empty').textContent = ''; $('roomurl').value = roomUrls[room] || ''; $('roomplaces').cupcatPaint?.(); return; }
  // 「我说的」那一页只有转写，没有筛选和观众的列表。
  const saying = tab === 'said';
  document.querySelector('.filters').hidden = $('stream-list').hidden = saying; $('saidbox').hidden = !saying; if (saying) { $('empty').textContent = ''; return; }
  // 信息流还没读到过：转圈；头一次没读到写「没连上」（不当成没有人说话）
  if (!fed) { const list = $('stream-list'), want = feedFailed ? 'cb-fail' : 'cb-loading'; if (!list.querySelector(`:scope > .${want}`)) { const li = el('li', feedFailed ? want : 'cb-loading cb-pane', feedFailed ? '没连上' : null); if (!feedFailed) { li.setAttribute('role', 'status'); li.setAttribute('aria-label', '正在读'); } list.replaceChildren(li); } $('empty').textContent = ''; return; }
  const where = $('where').value, find = $('find').value.trim().toLowerCase();
  const sug = new Set(last?.suggest?.ids || []), why = last?.suggest?.why || {};
  const key = JSON.stringify([tab, where, find, person, onStack, data.records.length, data.records.at(-1)?.id, data.records.at(-1)?.count, data.givers.length, data.givers[0]?.yuan, modOpen, modArmed, last?.orders, [...sug], frozen?.size]);
  if (!force && key === drawn) return;
  drawn = key;
  $('person').hidden = !person; if (person) $('person').textContent = `只看 ${person.author} ✕`;
  const givers = new Set(data.givers.map(g => `${g.platform}|${g.author}`));
  const hit = (platform, text) => (!where || platform === where) && (!find || text.toLowerCase().includes(find));
  let items;
  if (tab === 'givers') {
    items = data.givers.filter(g => hit(g.platform, `${g.author} ${g.said.map(s => s.text).join(' ')}`) && (!person || same(g, person))).map(g => {
      const li = el('li', 'giver'), words = el('ul', 'words'); li.dataset.key = `${g.platform}|${g.author}`;
      li.append(el('span', 'sum', money(g.yuan) || '礼物'), nameButton(g, true), el('p', 'say', g.gifts.map(x => `${x.gift}${x.count > 1 ? ` ×${x.count}` : ''}`).join('、')));
      for (const s of g.said.slice(-8)) words.append(el('li', '', `“${s.text}”`));
      if (!g.said.length) words.append(el('li', '', '还没说过话'));
      li.append(words); return li;
    });
  } else {
    items = data.records.filter(r => (tab === 'all' || r.kind === tab) && (!person || same(r, person)) && hit(r.platform, `${r.author} ${r.text || r.gift}`)).slice(-300).reverse().map(r => {
      const li = el('li', r.kind), say = el('p', 'say'); li.dataset.key = r.id;
      const time = el('time', '', clock(r.at));
      if (r.kind === 'gift') { say.append(`送了 ${r.gift}${r.count > 1 ? ` ×${r.count}` : ''}　`); say.append(el('span', '', money(r.yuan))); } else say.textContent = r.text;
      li.append(time, nameButton(r, givers.has(`${r.platform}|${r.author}`)), say);
      // 发言左边的按钮：点一下把这句话打到直播画面上，上面一行是“[平台的标]用户名：”；已经在屏幕上的那句，再点是撤下。
      // 礼物也有：点一下把“感谢 谁 送的 什么”放到话题那里（话题是唯一上屏的地方，鸣谢是点名感谢，带昵称）；已经在上面的那条，再点是撤下。
      if (r.kind === 'gift') {
        const on = stacked('gift', r.id), put = el('button', on ? 'put on' : 'put', on ? '撤下' : '上屏');
        put.onclick = () => post({ action: 'stack', op: on ? 'drop' : 'add', gift: r.id });
        li.classList.toggle('pinned', on); li.append(put);
      }
      if (r.kind === 'chat') {
        // 发言左边一个把手（不分问和答）：按住拖到直播画面上，松手就接在屏上那一摞后面。
        // 已经在屏上的那条是「撤下」，只撤它自己。
        const on = stacked('chat', r.id);
        if (on) { const off = el('button', 'put on', '撤下'); off.title = '从屏上撤下'; off.onclick = () => post({ action: 'stack', op: 'drop', id: r.id }); li.append(off); }
        else { const grip = el('button', 'put drag'); grip.type = 'button'; grip.title = '拖到画面上'; grip.setAttribute('aria-label', '拖到画面上'); grip.innerHTML = GRIP; grip.onpointerdown = event => startDrop(event, r); li.append(grip); }
        li.classList.toggle('pinned', on);
        // Agent 打分够高、值得上屏的：名字前一个蜂蜜色小点，慢慢一闪一闪，不加底色，提示一下就够，不抢眼；鼠标放上去看分数和理由
        if (sug.has(r.id) && !on) { li.classList.add('suggest'); const dot = el('i', 'sugdot'); dot.title = `值得上屏：${why[r.id] || ''}`; li.querySelector('.who').prepend(dot); }
        li.querySelector('.who').append(...modTools(r));
      }
      return li;
    });
  }
  // 鼠标在信息流上（哪儿都算）就停住：列表不动、不往里插新的，免得要点的那条跑掉。
  // 停住时只画停住那一刻就有的那些条（按钮状态照样更新），新来的数一下，顶上浮一个“↑ N 条新的”；点它或者鼠标离开信息流，就把新的放进来、回到最上面。
  const list = $('stream-list'), view = JSON.stringify([tab, where, find, person]);
  if (frozen && frozen.view !== view) frozen = null;   // 换了标签、筛选：重新开始
  if (frozen) {
    const keep = list.scrollTop, shown = items.filter(li => frozen.has(li.dataset.key)), fresh = items.length - shown.length;
    list.replaceChildren(...shown); list.scrollTop = keep; showMore(fresh);
  } else {
    list.replaceChildren(...items); list.scrollTop = 0; showMore(0);
    if (list.matches(':hover')) freeze();
  }
  $('empty').textContent = items.length ? '' : data.records.length ? '没有符合条件的' : '';
}
// —— 直播间窗口：不靠 Chrome，在应用里开看得见的网页窗口读弹幕，每个窗口是信息流的一个标签 ——
// 只在 Mac 应用里有（应用给页面开了 studio 这个口子）。应用给每个平台开一个网页窗口，开着主播的直播间，插件的读弹幕脚本注在里面；
// 这里一个平台一个标签（平台的标，接上了有个绿点），点开时把下面那一块的位置报给应用，应用把那个平台的网页窗口盖上来；切走就收到后面去（照样在读）。
// ROOMS：开哪几个直播间；每个平台默认开哪个地址写在主播资料 config/profile.json 的 rooms（服务的 /api/profile 给，改那里不用重新编译应用）。
// 小红书网页看直播要登录、每场地址不一样，一般开主播主页；视频号网页看直播要微信扫码，开的是主播自己的视频号助手，
// 在那个窗口里扫码登录一次。
const shell = window.webkit?.messageHandlers?.studio, ROOMS = aired(['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok']), roomUrls = {};
// 某个平台开始推流了，告诉应用一声（只在从没推变成在推的那一下说）：小红书每场直播间号都不一样，应用这时才去找这一场的直播间（mac/Studio.swift 的 findRoom）。
const airing = {};
// 下播：在播过、又连着一分钟没在播，告诉外壳收摊（关直播间网页、放开防休眠）；一时断一下不算
const OFF_AFTER = 60000;
let airedOnce = false, offTimer = 0;
function noteOff() {
  if (onAirNow) { airedOnce = true; clearTimeout(offTimer); offTimer = 0; return; }
  if (!airedOnce || offTimer) return;
  offTimer = setTimeout(() => { offTimer = 0; if (onAirNow) return; airedOnce = false; window.webkit?.messageHandlers?.studio?.postMessage({ op: 'offair' }); }, OFF_AFTER);
}
function noteAir() { for (const p of ROOMS) { const on = outputs?.[p]?.state === 'live'; if (on && !airing[p]) shell?.postMessage({ op: 'onair', platform: p }); airing[p] = on; } }
let roomSent = '';
function placeRoom() {
  if (!shell) return;
  const room = tab.startsWith('room:') ? tab.slice(5) : '', r = $('roomslot').getBoundingClientRect();
  const msg = room && r.width > 0 ? { op: 'room', platform: room, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } } : { op: 'room', platform: '' };
  const key = JSON.stringify(msg); if (key === roomSent) return; roomSent = key; shell.postMessage(msg);
}
if (shell) {
  $('roomtabs').hidden = false;
  const openRooms = () => fetch('/api/profile').then(r => r.ok ? r.json() : Promise.reject()).then(({ rooms }) => shell.postMessage({ op: 'rooms', rooms: ROOMS.map(platform => ({ platform, url: rooms?.[platform] || '' })) })).catch(() => setTimeout(openRooms, 2000));   // 服务在重启：过一会再要
  openRooms();
  for (const p of ROOMS) { const b = el('button'); b.type = 'button'; b.dataset.tab = `room:${p}`; b.title = `${NAMES[p] || p}直播间`; b.setAttribute('aria-label', b.title); b.append(logo(p)); $('roomtabs').append(b); }
  new ResizeObserver(placeRoom).observe($('roomslot')); addEventListener('resize', placeRoom);
  window.cupcatRoomUrl = (p, url) => { roomUrls[p] = url; if (tab === `room:${p}` && document.activeElement !== $('roomurl')) $('roomurl').value = url; };
  $('roomurl').addEventListener('keydown', event => { if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return; event.preventDefault(); const room = tab.slice(5); if (room) { shell.postMessage({ op: 'go', platform: room, url: $('roomurl').value }); $('roomurl').blur(); } });
  // 地址栏旁边的三个按钮：后退、回这个平台的直播间、刷新
  // 直播间常去的地方：直播数据、推流码（web/places.js）
  CupcatPlaces.mount($('roomplaces'), { kind: 'room', platform: () => tab.startsWith('room:') ? tab.slice(5) : '', go: url => { const room = tab.slice(5); if (room) shell.postMessage({ op: 'go', platform: room, url }); }, current: () => roomUrls[tab.slice(5)] || '' });
  for (const op of ['back', 'home', 'reload']) $(`room${op}`).onclick = () => { if (tab.startsWith('room:')) shell.postMessage({ op, platform: tab.slice(5) }); };
}
function paintRooms() { for (const b of $('roomtabs').children) b.classList.toggle('live', !!joined[b.dataset.tab.slice(5)]?.connected); }
for (const button of document.querySelectorAll('#tabs button[data-tab]')) button.onclick = () => { tab = button.dataset.tab; window.catboxKeep?.set('tab', tab); for (const b of document.querySelectorAll('#tabs button[data-tab]')) b.classList.toggle('on', b === button); draw(true); };
{ const was = window.catboxKeep?.get('tab'); if (was && was !== tab) [...document.querySelectorAll('#tabs button[data-tab]')].find(b => b.dataset.tab === was)?.click(); }   // 刷新前看的那一栏
$('where').onchange = $('find').oninput = () => draw(true);
// 上屏不写用户名：记在服务的设置里，直播画面（wall.js）照它只写“网友：”。点了就发，没成功就退回服务说的样子。
// 总音量（朗读、DJ 视频、特效声，不含麦克风）：拖着改，隔 150 毫秒送一次，松手再送一次
// 平时只有一个喇叭按钮，点开出拖条，再点收起；音量是 0 时喇叭打叉
const volMuted = v => $('volbtn').classList.toggle('muted', Number(v) === 0);
{ const k = $('ttsvol'), n = $('ttsvolnum'); let at = 0;
  const go = () => { at = Date.now(); post({ action: 'settings', mediaVolume: Number(k.value) }); };
  k.oninput = () => { k.dataset.drag = '1'; n.textContent = k.value; volMuted(k.value); if (Date.now() - at > 150) go(); };
  k.onchange = () => { delete k.dataset.drag; go(); };
  $('volbtn').onclick = () => { const open = $('volpop').hidden; $('volpop').hidden = !open; $('volbtn').setAttribute('aria-pressed', String(open)); }; }
$('anon').onchange = async () => { const want = $('anon').checked; if (!await post({ action: 'settings', anon: want })) $('anon').checked = !want; };
$('person').onclick = () => { person = null; draw(true); };
let pullSent = 0, pullSeen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
async function pull() {
  const n = ++pullSent;
  try { const res = await fetch('/api/feed'); if (res.ok) { const got = await res.json(); if (n < pullSeen) return; pullSeen = n; data = got; heat = data.crowd || null; fed = true; draw(); drawHeat(); return; } } catch { /* 服务在重启：下一轮再取 */ }
  if (!fed) { feedFailed = true; draw(); }   // 头一次就没读到：信息流写「没连上」（一秒半后自己再取），不画成空的
}
setInterval(pull, 1500); pull();

const events = new EventSource('/api/events');
events.addEventListener('state', e => {
  const s = JSON.parse(e.data);
  if (boot && s.boot && s.boot !== boot) return location.reload();
  boot = s.boot || boot; obs = s.obs; last = s; orientWant = s.settings?.wide ?? null; onAirNow = !!s.live; noteOff(); drawSaid(s);
  paintStack(s.stack || []); document.querySelector('.zone[data-where="plate"] [data-do="clear"]').hidden = !s.settings?.plate;
  $('notice').textContent = s.notice || '';
  $('anon').checked = s.settings?.anon === true;
  if (!$('ttsvol').dataset.drag) { const v = Number.isFinite(s.settings?.mediaVolume) ? s.settings.mediaVolume : 100; $('ttsvol').value = v; $('ttsvolnum').textContent = String(v); volMuted(v); }
  paintAgent(s);
  $('obs').classList.toggle('on', !!obs?.connected); $('obs').lastElementChild.textContent = obs?.connected ? 'OBS 已连上' : 'OBS 没连上';
  outputs = s.outputs || null; paintPush();
  noteAir();
  if ((obs?.problem || '') !== problem) { problem = obs?.problem || ''; $('error').textContent = problem; }   // 比如相机扩展没批准，自动开虚拟摄像头没开成
  const nowOn = (s.stack || []).filter(it => it.id != null).map(it => `${it.kind}:${it.id}`).join('\n');
  if (nowOn !== onStack) { onStack = nowOn; draw(true); }
  if ((s.aired || []).join('\n') !== airedSeen) { airedSeen = (s.aired || []).join('\n'); onAired = new Set(s.aired || []); draw(true); }   // 这一场上过屏的人
  if (JSON.stringify(s.orders || []) !== JSON.stringify(ordersSeen)) { ordersSeen = s.orders || []; draw(true); }   // 禁言、踢出的进展
  $('unpin').hidden = !(s.stack || []).length;
  if (obs?.connected) launching = 0;
  paintCamera();
  joined = s.platforms || {}; paintPush(); paintRooms();
  preview(!!obs?.connected);
  djNow = s.dj || null; paintDj();
  stickSaved = s.settings?.sticker || null; paintStick(); crowdSaved = s.settings?.crowdBoard || {}; paintCrowdBox(); cdSaved = s.settings?.timer || null; paintCountdown(); danOn = !!s.settings?.danmaku?.on; paintDan();
});

// —— DJ 台：一个框，打字、贴图片、贴链接都在这里 ——
// 框是可以直接看到内容的（贴进图片，框里就是那张图）。放进来的东西照下面的正则认是哪一种：
// - 图片（复制的图、截图、从访达拖进来的图片文件、data:image）：框里显示这张图，直接贴到直播画面上人的前面。
// - 图片链接（地址以 png / jpg / gif / webp / avif 结尾）：服务把图取回来，框下面显示这张图，直接上屏。
// - YouTube 链接（watch?v=、youtu.be/、shorts/、live/）：框下面出封面和播放控制，直接上屏播放。
// - 别的字：回车上屏，叠在话题那一摞最后；Shift 或 ⌘ 加回车换行。别的链接、视频和音频文件不收。
// 预览上贴图 / 视频那个虚线框右上角有「撤下」，和屏上每条字的是同一个图标；框下面是正贴着的那一行：小图、名字、撤下。服务那边见 dj.mjs。
let djNow = null, djPick = null;
const ICONS = { sound: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" fill="currentColor" stroke="none"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor" stroke="none"/>', eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>', unseen: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>', pause: '<rect x="7" y="5.5" width="3.6" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.4" y="5.5" width="3.6" height="13" rx="1" fill="currentColor" stroke="none"/>' };
function icon(name, label) { const b = el('button', 'icon'); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`; return b; }
const djPost = body => post({ action: 'dj', ...body });
const SHOWABLE = /^image\//, ONLY = '只收图片、图片链接和 YouTube 链接';
const TUBE = /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch\?|shorts\/|live\/|embed\/)|youtu\.be\/)\S+$/i;
const IMG_LINK = /^https?:\/\/[^\s/]+\/\S*\.(png|jpe?g|gif|webp|avif)(\?\S*)?$/i, ANY_LINK = /^https?:\/\/\S+$/i;
const kindOf = text => TUBE.test(text) ? 'tube' : IMG_LINK.test(text) ? 'image' : ANY_LINK.test(text) ? 'link' : text ? 'text' : '';
const djq = $('djq');
// 框里现在的字；放进过图片、链接以后标一下（done），再往里打字、贴东西时先清掉上一样
const djText = () => djq.innerText.replace(/\u00a0/g, ' ').trim();
const djFill = (node, done = true) => { djq.replaceChildren(...(node ? [node] : [])); if (done && node) djq.dataset.done = '1'; else delete djq.dataset.done; };
const vclock = sec => { sec = Math.max(0, Math.floor(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, x = String(sec % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
// text 为 true：在等数据，写字的位置转一个小圈（不写「正在读……」）
const busy = text => { if (text === true) $('djnote').replaceChildren(spinner(true)); else $('djnote').textContent = text; $('dj').classList.toggle('working', !!text); };
// 预览：贴进来的那一张
function djShow(item) {
  busy(''); djPick = item;
  const img = el('img'); img.alt = ''; img.src = item.kind === 'youtube' ? item.thumb : item.url;
  $('djview').replaceChildren(img, ...(item.kind === 'youtube' ? [el('span', 'tube-mark')] : []));
  $('djpick').hidden = false; paintPick();
}
function paintPick() {
  if (!djPick) return;
  const onAir = djNow?.visual?.id === djPick.id;
  $('djpick').querySelector('.meta b').textContent = djPick.title; $('djpick').querySelector('.meta span').textContent = djPick.author || '';
  $('djgo').textContent = onAir ? (djPick.kind === 'youtube' ? '停止' : '撤下') : '上屏'; $('djgo').classList.toggle('on-air', onAir);
}
async function goLive(id) {
  $('djgo').disabled = true; busy('正在上屏…');
  try {
    const res = await fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'dj', op: 'play', id }) });
    const answer = await res.json().catch(() => ({})); busy(''); if (!res.ok) $('djnote').textContent = answer.error || '没上屏';
  } catch (error) { busy(''); $('djnote').textContent = why(error); } finally { $('djgo').disabled = false; }
}
$('djgo').onclick = () => { if (!djPick) return; if (djNow?.visual?.id === djPick.id) return djPost({ op: 'stop' }); return goLive(djPick.id); };
async function djUpload(file) {
  if (!SHOWABLE.test(file.type)) { $('djnote').textContent = ONLY; return; }
  busy('正在贴…');
  try {
    const res = await fetch('/api/dj/upload', { method: 'POST', headers: { 'Content-Type': file.type, 'X-Cupcat': '1', 'X-Name': encodeURIComponent(file.name) }, body: file });
    const answer = await res.json().catch(() => ({})); if (!res.ok) throw new Error(answer.error || '没贴上');
    // 图已经在框里了，下面不再放一遍；贴进来就直接上屏
    djPick = null; $('djpick').hidden = true; await goLive(answer.item.id);
  } catch (error) { busy(''); $('djnote').textContent = why(error); }
}
// 链接：YouTube 或者图片链接，服务认出来、取回来，框下面显示，直接上屏
async function djLinkIn(url) {
  busy(true);
  try {
    const res = await fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'dj', op: 'link', url }) });
    const answer = await res.json().catch(() => ({})); if (!res.ok) throw new Error(answer.error || '读不了这个链接');
    djShow(answer.item); await goLive(answer.item.id);
  } catch (error) { busy(''); $('djnote').textContent = why(error); }
}
// 框里的图：贴进来的那一张，照原样显示
function djImage(file) { const img = el('img'); img.alt = ''; img.src = URL.createObjectURL(file); img.onload = () => URL.revokeObjectURL(img.src); djFill(img); return djUpload(file); }
// 自己写的一句：上屏，叠在话题那一摞最后
async function djSay(text) { if (await post({ action: 'write', where: 'topic', text })) { djFill(null); $('djnote').textContent = ''; } }
// 一段字是什么就怎么办：链接交给服务，字上屏，别的链接不收
function djRoute(text) {
  const kind = kindOf(text);
  if (kind === 'tube' || kind === 'image') { djFill(document.createTextNode(text)); return djLinkIn(text); }
  if (kind === 'link') { $('djnote').textContent = ONLY; return; }
  if (kind === 'text') return djSay(text);
}
// 粘贴、拖进来的东西：图片文件、复制来的 data:image 图（谷歌图片的小图常常是这样，页面的安全策略不许 fetch 它，自己拆成文件）、链接。
// 认出来就回一个“去办”的函数；是普通的字回 'text'（粘贴时照常插进框里，回车才上屏）；什么都没有回 null
function djTake(data) {
  const file = [...(data.files || [])].find(f => SHOWABLE.test(f.type));
  if (file) return () => djImage(file);
  const html = data.getData('text/html'), text = (data.getData('text/plain') || data.getData('text/uri-list') || '').trim(), raw = /^data:image\//i.test(text) ? text : (html && /<img[^>]+src=["'](data:image\/[^"']+)/i.exec(html)?.[1]) || '';
  const inline = /^data:(image\/[\w+.-]+);base64,(.*)$/is.exec(raw);
  if (inline) return () => { try { return djImage(new File([Uint8Array.from(atob(inline[2]), c => c.charCodeAt(0))], '贴进来的图片', { type: inline[1] })); } catch { $('djnote').textContent = '这张图读不出来'; } };
  if ([...(data.files || [])].length) return () => { $('djnote').textContent = ONLY; };
  const kind = kindOf(text);
  if (kind === 'text') return 'text';
  if (kind) return () => djRoute(text);
  return null;
}
// 框里放着上一样（图片、链接）时再打字、再贴：先清掉
const djFresh = () => { if (djq.dataset.done) djFill(null); };
djq.addEventListener('beforeinput', event => { if (/^insert/.test(event.inputType)) djFresh(); });
djq.addEventListener('compositionstart', djFresh);
djq.addEventListener('paste', event => {
  event.preventDefault();
  const go = djTake(event.clipboardData); $('djnote').textContent = '';
  if (go === 'text') { djFresh(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); }
  else if (go) void go();
});
// 回车：框里的字是什么就怎么办；Shift、⌘ 加回车换行；用输入法选字时按的那一下不算
djq.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey || event.metaKey) { if (event.metaKey) { event.preventDefault(); document.execCommand('insertLineBreak'); } return; }
  event.preventDefault();
  if (djq.dataset.done) return;
  const text = djText(); $('djnote').textContent = '';
  if (text) void djRoute(text);
});
// 删空以后不留看不见的换行，占位字才回得来
djq.addEventListener('input', () => { if (!djq.textContent && !djq.querySelector('img')) djFill(null); });
$('dj').ondragover = event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); $('dj').classList.add('drop'); } };
$('dj').ondragleave = event => { if (!$('dj').contains(event.relatedTarget)) $('dj').classList.remove('drop'); };
$('dj').ondrop = event => { $('dj').classList.remove('drop'); const go = djTake(event.dataTransfer); if (!go) return; event.preventDefault(); if (go === 'text') { djFill(document.createTextNode(event.dataTransfer.getData('text/plain').trim()), false); djq.focus(); } else void go(); };
// 正贴着的那一行。视频多一条：播放 / 暂停、可以拖的进度条、播到几分几秒 / 一共多长。
// 进度条拖动时只改显示，松手才叫前景页面跳过去；没在拖时照服务记的播到哪儿（加上过去的时间）一直往前走。
function laneRow(t) {
  const row = el('div', 'lane'), meta = el('div', 'meta'), tools = el('div', 'tools');
  const img = el('img'); img.alt = ''; img.src = t.kind === 'youtube' ? t.thumb : t.url; row.append(img);
  meta.append(el('b', '', t.title)); row.append(meta);
  if (t.kind === 'youtube') {
    const toggle = icon(t.paused ? 'play' : 'pause', t.paused ? '接着放' : '暂停'); toggle.classList.add('tube-toggle'); toggle.onclick = () => djPost({ op: djNow?.visual?.paused ? 'resume' : 'pause' }); tools.append(toggle);
    // 后台播放：画面上藏起来、视频照放、声音照进直播；再点一下回到画面上
    const ghost = icon(t.hidden ? 'unseen' : 'eye', t.hidden ? '后台播放中：点一下回到画面上' : '后台播放：画面上藏起来，声音照放'); ghost.classList.add('tube-ghost'); ghost.setAttribute('aria-pressed', String(!!t.hidden)); ghost.onclick = () => djPost({ op: djNow?.visual?.hidden ? 'show' : 'hide' }); tools.append(ghost);
    const bar = el('div', 'tube-bar'), seek = el('input'), time = el('span', 'tube-time');
    seek.type = 'range'; seek.min = 0; seek.max = 1; seek.step = 1; seek.value = 0; seek.setAttribute('aria-label', '进度');
    seek.oninput = () => { seek.dataset.drag = '1'; time.textContent = `${vclock(seek.value)} / ${vclock(seek.max)}`; };
    seek.onchange = () => { delete seek.dataset.drag; djPost({ op: 'seek', t: Number(seek.value) }); };
    bar.append(seek, time); meta.append(bar);
    // 音量（放的歌别盖住说话）：拖着改，直播画面里的播放器跟着调；松手才记住。数字是 0～100。
    const vol = el('div', 'tube-vol'), knob = el('input'), num = el('span', 'tube-volnum', String(t.volume ?? ''));
    knob.type = 'range'; knob.min = 0; knob.max = 100; knob.step = 1; knob.value = t.volume ?? 0; knob.setAttribute('aria-label', '音量');
    let sentAt = 0;
    const send = () => { sentAt = Date.now(); djPost({ op: 'volume', volume: Number(knob.value) }); };
    knob.oninput = () => { knob.dataset.drag = '1'; num.textContent = knob.value; if (Date.now() - sentAt > 150) send(); };
    knob.onchange = () => { delete knob.dataset.drag; send(); };
    vol.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.sound}</svg>`; vol.append(knob, num); meta.append(vol);
  }
  // 停止写成字、单独一个红钮，不和暂停、后台播放挤在一起，直播里一眼找得到
  const stop = el('button', 'stop', t.kind === 'youtube' ? '停止' : '撤下'); stop.type = 'button'; stop.onclick = () => djPost({ op: 'stop' }); tools.append(stop); row.append(tools);
  return row;
}
// 视频的进度条一秒走四次（不重摆整行）
setInterval(() => {
  const v = djNow?.visual, seek = $('djnow').querySelector('.tube-bar input'), time = $('djnow').querySelector('.tube-time');
  if (!seek || v?.kind !== 'youtube' || seek.dataset.drag) return;
  const dur = Math.max(1, Math.round(v.dur || 0)), at = Math.min(dur, v.paused || v.playing === false ? v.pos : v.pos + (Date.now() - v.posAt) / 1000);
  seek.max = dur; seek.value = Math.round(at); seek.disabled = !v.dur;
  if (!v.dur && obs?.connected) { if (!time.querySelector('.cb-loading')) time.replaceChildren(spinner(true)); }   // 视频还在载：转小圈（已经在转就不重建，免得动画从头来）
  else time.textContent = v.dur ? `${vclock(at)} / ${vclock(v.dur)}` : 'OBS 没开';
  const knob = $('djnow').querySelector('.tube-vol input');
  if (knob && !knob.dataset.drag && Number.isFinite(v.volume)) { knob.value = v.volume; $('djnow').querySelector('.tube-volnum').textContent = String(v.volume); }
}, 250);
// 上屏的图、视频那一块在画面上的位置和大小，可以拖着挪、拖着缩放：
// 上屏着的时候，预览上照它在画面上的地方出一个虚线框：拖框里面挪位置，拖四个角改大小，双击回到默认的地方。拖的时候每 0.12 秒报一次，直播画面跟着动；松手再报一次。
// 位置是画面的几分之几（x、y 左上角，w、h 宽高），竖屏、横屏各记一份，存在设置里（server.mjs 的 sticker）。默认的地方和 wall.css 里 #sticker 一样。
const STICK_HOME = { tall: { x: .05, y: .16, w: .9, h: .6 }, wide: { x: .52, y: .1, w: .45, h: .8 } };
let stickSaved = null, stickDrag = null, stickSentAt = 0;
const stickWhich = () => obs?.wide ? 'wide' : 'tall';
const stickBox = () => stickDrag?.box || stickSaved?.[stickWhich()] || STICK_HOME[stickWhich()];
// 框照上屏那张图（视频是 16:9）的长宽比收紧，预览上的框和画面上的图一样大：
// 框就是图在画面上实际占的那一块（按比例放进拖出来的那块里、居中）。
let stickAspect = 0, stickAspectFor = '';
function mediaAspect() {
  const v = djNow?.visual; if (!v) return 0;
  if (v.kind === 'youtube') return 16 / 9;
  if (v.url && v.url !== stickAspectFor) { stickAspectFor = v.url; stickAspect = 0; const img = new Image(); img.onload = () => { if (stickAspectFor === v.url && img.naturalHeight) { stickAspect = img.naturalWidth / img.naturalHeight; paintStick(); } }; img.src = v.url; }
  return stickAspect;
}
function fitStick(b) {
  const a = mediaAspect(), r = $('stickbox').parentElement.getBoundingClientRect(); if (!a || !r.height) return b;
  const ratio = r.width / r.height, boxA = b.w / b.h * ratio;   // 框在画面上的像素长宽比
  return boxA > a ? { ...b, x: b.x + (b.w - b.h * a / ratio) / 2, w: b.h * a / ratio } : { ...b, y: b.y + (b.h - b.w * ratio / a) / 2, h: b.w * ratio / a };
}
function paintStick() {
  const box = $('stickbox'), show = !!djNow?.visual && !!obs?.connected;
  box.hidden = !show; if (!show) return;
  const b = stickDrag ? stickBox() : fitStick(stickBox());
  Object.assign(box.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
}
// 拖的途中也报位置：一个接一个发（前一个回了再发下一个），不然先发的晚到，会把松手那一次的位置盖掉
let stickChain = Promise.resolve();
function sendStick(box, final) {
  const now = Date.now(); if (!final && now - stickSentAt < 120) return; stickSentAt = now;
  const wide = !!obs?.wide;
  stickChain = stickChain.catch(() => {}).then(() => post({ action: 'sticker', wide, box }));
}
$('stickbox').onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  const screen = $('stickbox').parentElement.getBoundingClientRect(), corner = event.target.dataset.corner || '', from = fitStick(stickBox());
  stickDrag = { corner, x0: event.clientX, y0: event.clientY, from: { ...from }, box: { ...from }, W: screen.width, H: screen.height };
  $('stickbox').setPointerCapture(event.pointerId); $('stickbox').classList.add('dragging');
};
$('stickbox').onpointermove = event => {
  if (!stickDrag) return;
  const d = stickDrag, dx = (event.clientX - d.x0) / d.W, dy = (event.clientY - d.y0) / d.H, f = d.from, MIN = .1;
  let { x, y, w, h } = f;
  if (!d.corner) { x = Math.min(1 - w, Math.max(0, f.x + dx)); y = Math.min(1 - h, Math.max(0, f.y + dy)); }
  else {
    if (d.corner.includes('w')) { x = Math.min(f.x + f.w - MIN, Math.max(0, f.x + dx)); w = f.x + f.w - x; }
    if (d.corner.includes('e')) w = Math.min(1 - f.x, Math.max(MIN, f.w + dx));
    if (d.corner.includes('n')) { y = Math.min(f.y + f.h - MIN, Math.max(0, f.y + dy)); h = f.y + f.h - y; }
    if (d.corner.includes('s')) h = Math.min(1 - f.y, Math.max(MIN, f.h + dy));
  }
  d.box = { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) }; paintStick(); sendStick(d.box, false);
};
$('stickbox').onpointerup = $('stickbox').onpointercancel = () => {
  if (!stickDrag) return;
  const f = fitStick(stickDrag.box), box = { x: +f.x.toFixed(4), y: +f.y.toFixed(4), w: +f.w.toFixed(4), h: +f.h.toFixed(4) };
  stickSaved = { ...stickSaved, [stickWhich()]: box }; stickDrag = null; // 存的是图实际占的那一块
  $('stickbox').classList.remove('dragging'); paintStick(); sendStick(box, true);
};
$('stickbox').ondblclick = () => { stickSaved = { ...stickSaved, [stickWhich()]: null }; paintStick(); post({ action: 'sticker', wide: !!obs?.wide, box: null }); };
let djKey = '';
function paintDj() {
  const d = djNow, v = d?.visual, key = JSON.stringify([v && { id: v.id, title: v.title, kind: v.kind, hidden: !!v.hidden }, d?.error]);   // 视频的进度不算（一秒一报，进度条自己走）
  const toggle = $('djnow').querySelector('.tube-toggle');
  if (toggle && v?.kind === 'youtube') { const want = v.paused ? 'play' : 'pause', label = v.paused ? '接着放' : '暂停'; if (toggle.title !== label) { toggle.title = label; toggle.setAttribute('aria-label', label); toggle.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[want]}</svg>`; } }
  if (key === djKey) return; djKey = key;
  $('djnow').replaceChildren(...(d?.visual ? [laneRow(d.visual)] : [])); $('djnow').hidden = !d?.visual;
  if (d?.error) $('djnote').textContent = d.error;
  paintPick();
}
$('unsticker').innerHTML = TRASH;
$('unsticker').onpointerdown = event => event.stopPropagation();
$('unsticker').ondblclick = event => event.stopPropagation();
$('unsticker').onclick = () => djPost({ op: 'stop' });
// 人数图上屏（各平台实时在线人数的变化放到直播画面上）：中栏人数图标题旁「上屏」一点就放上去、再点撤下。
// 上屏着的时候预览上出一个蓝色虚线框，就是它在直播画面上的那一块：拖框里面挪，拖四个角改大小，双击回默认。
// 框的长宽比固定（CROWD_RATIO，按画面上的像素算），图正好铺满这个框——预览上的框多大，直播画面上的图就多大（同上：“打到屏幕上的那个框跟它实际那个框的大小不一样……Fit inside”）。
const CROWD_RATIO = 1.6, CROWD_HOME = { tall: { x: .05, y: .6, w: .5 }, wide: { x: .52, y: .6, w: .3 } };
let crowdSaved = {}, crowdDrag = null, crowdSentAt = 0, crowdChain = Promise.resolve();
const screenRatio = () => { const r = $('crowdbox').parentElement.getBoundingClientRect(); return r.height ? r.width / r.height : (obs?.wide ? 16 / 9 : 9 / 16); };
const crowdH = w => w * screenRatio() / CROWD_RATIO;   // 宽是画面宽的几分之几 → 高是画面高的几分之几（保持长宽比）
function crowdBox() { const b = crowdDrag?.box || crowdSaved?.[stickWhich()] || CROWD_HOME[stickWhich()]; return { x: b.x, y: b.y, w: b.w, h: crowdH(b.w) }; }
function paintCrowdBox() {
  const on = !!crowdSaved?.on, box = $('crowdbox'), btn = $('crowdcast');
  btn.setAttribute('aria-pressed', String(on)); btn.textContent = on ? '撤下' : '上屏';
  box.hidden = !on || !obs?.connected; if (box.hidden) return;
  const b = crowdBox();
  Object.assign(box.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
}
$('crowdcast').onclick = () => { crowdSaved = { ...crowdSaved, on: !crowdSaved?.on }; paintCrowdBox(); post({ action: 'crowdboard', on: crowdSaved.on }); };
function sendCrowd(box, final) {
  const now = Date.now(); if (!final && now - crowdSentAt < 120) return; crowdSentAt = now;
  // 一个接一个发：松手的最终位置不被晚到的中途位置盖掉
  const body = { action: 'crowdboard', wide: !!obs?.wide, box: box && { ...box, h: +crowdH(box.w).toFixed(4) } };
  crowdChain = crowdChain.catch(() => {}).then(() => post(body));
}
$('crowdbox').onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  const screen = $('crowdbox').parentElement.getBoundingClientRect(), b = crowdBox();
  crowdDrag = { corner: event.target.dataset.corner || '', x0: event.clientX, y0: event.clientY, from: b, box: { x: b.x, y: b.y, w: b.w }, W: screen.width, H: screen.height };
  $('crowdbox').setPointerCapture(event.pointerId); $('crowdbox').classList.add('dragging');
};
$('crowdbox').onpointermove = event => {
  if (!crowdDrag) return;
  const d = crowdDrag, f = d.from, dx = (event.clientX - d.x0) / d.W, dy = (event.clientY - d.y0) / d.H, MIN = .12;
  let { x, y, w } = f;
  if (!d.corner) { x = Math.min(1 - f.w, Math.max(0, f.x + dx)); y = Math.min(1 - f.h, Math.max(0, f.y + dy)); }
  else {
    // 拖角：长宽比不变，对角不动；宽按横着拖的量和竖着拖的量（换算成宽）里大的那个算，放不下就缩到放得下
    const sx = d.corner.includes('w') ? -1 : 1, sy = d.corner.includes('n') ? -1 : 1, perW = crowdH(1);
    let nw = Math.max(MIN, f.w + Math.max(sx * dx, sy * dy / perW));
    const ax = sx > 0 ? f.x : f.x + f.w, ay = sy > 0 ? f.y : f.y + f.h;   // 对角那个点
    nw = Math.min(nw, sx > 0 ? 1 - ax : ax, (sy > 0 ? 1 - ay : ay) / perW);
    w = nw; x = sx > 0 ? ax : ax - nw; y = sy > 0 ? ay : ay - crowdH(nw);
  }
  d.box = { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4) }; paintCrowdBox(); sendCrowd(d.box, false);
};
$('crowdbox').onpointerup = $('crowdbox').onpointercancel = () => {
  if (!crowdDrag) return;
  const box = crowdDrag.box; crowdSaved = { ...crowdSaved, [stickWhich()]: { ...box, h: +crowdH(box.w).toFixed(4) } }; crowdDrag = null; $('crowdbox').classList.remove('dragging'); paintCrowdBox(); sendCrowd(box, true);
};
$('crowdbox').ondblclick = () => { crowdSaved = { ...crowdSaved, [stickWhich()]: null }; paintCrowdBox(); post({ action: 'crowdboard', wide: !!obs?.wide, box: null }); };

// —— 画笔：用鼠标在直播画面上画，能选颜色、粗细 ——
// 摄像头那一行有个笔的按钮：按下去进画画的状态——预览上按住拖就是画（改字那些热区先收起来），笔迹一笔一笔送给服务，服务转给 OBS 里叠在人前面那一层画出来；
// 贴着画笔浮一条：六个颜色、三种粗细、撤一笔。再按一下笔、或者按 Esc，退出画画，退出时直播画面上的笔迹全擦掉。
// 预览上也画着同样的笔迹（服务推来的），自己正在画的那一笔先画在本地，不等服务回来。
const INK_COLORS = ['#f6d36b', '#ffffff', '#ff5a4f', '#4fb3ff', '#5ad17a', '#14151a'], INK_SIZES = [.006, .012, .024];
const pad = self.cupcatInk($('inkpad'));
let inking = false, inkColor = INK_COLORS[0], inkSize = INK_SIZES[1], inkLine = null, inkQueue = [], inkTimer = 0;
const mineInk = new Set();   // 自己画的那几笔：服务转回来的同一笔不再接一遍
for (const c of INK_COLORS) { const b = el('button', 'swatch'); b.type = 'button'; b.style.background = c; b.title = b.ariaLabel = c; b.setAttribute('role', 'radio'); b.onclick = () => { inkColor = c; paintInkBar(); }; $('inkcolors').append(b); }
for (const z of INK_SIZES) { const b = el('button', 'size'); b.type = 'button'; b.setAttribute('role', 'radio'); b.title = b.ariaLabel = z === INK_SIZES[0] ? '细' : z === INK_SIZES[1] ? '中' : '粗'; const dot = el('i'); dot.style.width = dot.style.height = `${Math.round(z * 500)}px`; b.append(dot); b.onclick = () => { inkSize = z; paintInkBar(); }; $('inksizes').append(b); }
function paintInkBar() {
  [...$('inkcolors').children].forEach((b, i) => { const on = INK_COLORS[i] === inkColor; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  [...$('inksizes').children].forEach((b, i) => { const on = INK_SIZES[i] === inkSize; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); b.querySelector('i').style.background = inkColor; });
  $('inkundo').disabled = !pad.strokes.length;
}
// 颜色、粗细那一条贴着画笔往右打开（画笔在左栏音量旁边，这一条浮在整页上，位置照画笔算，右边不够就往左收）
function placeInkBar() {
  if ($('inkbar').hidden) return;
  const r = $('pen').getBoundingClientRect(), bar = $('inkbar'), w = bar.offsetWidth;
  bar.style.left = `${Math.max(8, Math.min(r.right + 8, innerWidth - w - 8))}px`; bar.style.top = `${r.top + (r.height - bar.offsetHeight) / 2}px`;
}
addEventListener('resize', placeInkBar);
// 关上调色板就是全擦掉，没有单独的删除按钮
function setInking(on) {
  if (!on) { clearTimeout(inkTimer); inkTimer = 0; inkLine = null; inkQueue = []; }   // 画到一半退出：排着没发的点不再发
  if (!on && inking && pad.strokes.length) post({ action: 'ink', op: 'clear' });
  inking = on; document.body.classList.toggle('inking', on); $('pen').classList.toggle('on-air', on); $('pen').setAttribute('aria-pressed', String(on));
  $('inkbar').hidden = !on; if (on) { closeEditor(); paintInkBar(); placeInkBar(); }
}
$('pen').onclick = () => setInking(!inking);
document.addEventListener('keydown', event => { if (inking && event.key === 'Escape') setInking(false); });
const inkSend = () => { inkTimer = 0; if (!inkQueue.length || !inkLine) return; const points = inkQueue.splice(0); void post({ action: 'ink', op: 'draw', id: inkLine.id, color: inkLine.color, size: inkLine.size, points }); };
const spot = event => { const r = $('inkpad').getBoundingClientRect(); return [Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))]; };
$('inkpad').onpointerdown = event => {
  if (!inking || event.button !== 0) return;
  event.preventDefault(); $('inkpad').setPointerCapture(event.pointerId);
  inkLine = { id: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, color: inkColor, size: inkSize }; mineInk.add(inkLine.id);
  const p = spot(event); inkQueue = [p]; pad.apply({ op: 'draw', ...inkLine, points: [p] }); inkSend();
};
$('inkpad').onpointermove = event => {
  if (!inkLine) return;
  const p = spot(event), last = pad.strokes.find(s => s.id === inkLine.id)?.points.at(-1);
  if (last && Math.hypot(p[0] - last[0], (p[1] - last[1]) * 16 / 9) < .002) return;   // 挪得太少的点不要
  inkQueue.push(p); pad.apply({ op: 'draw', ...inkLine, points: [p] });
  inkTimer ||= setTimeout(inkSend, 40);   // 攒四十毫秒送一次
};
$('inkpad').onpointerup = $('inkpad').onpointercancel = () => { if (!inkLine) return; clearTimeout(inkTimer); inkSend(); inkLine = null; paintInkBar(); };
$('inkundo').onclick = () => post({ action: 'ink', op: 'undo' });
events.addEventListener('ink', e => { const m = JSON.parse(e.data); if (m.op === 'draw' && mineInk.has(m.id)) return; pad.apply(m); if (inking) paintInkBar(); });


// —— 房间管理：禁言、踢出 ——
// 每条观众发言的名字后面，鼠标移上去有个「管理」：点开是「禁言」「踢出」，再点一次才真的去做（三秒内，防手滑）。
// 服务把这条交给那个平台的直播间页面（Chrome 里插件开着的那一页），插件在页面上替你点平台自己的按钮，成没成写在这个人名字后面。
let modOpen = null, modArmed = null;   // modOpen：哪一条发言的管理菜单开着；modArmed：{ id, act, at } 点了一次、等确认
const ACT_NAME = { mute: '禁言', kick: '踢出' };
function modTools(r) {
  const out = [], order = (last?.orders || []).filter(o => o.platform === r.platform && o.author === r.author).at(-1);
  if (order && Date.now() - order.at < 120000) {
    const word = order.state === 'done' ? `已${ACT_NAME[order.act]}` : order.state === 'failed' ? `${ACT_NAME[order.act]}没成：${order.reason}` : `正在${ACT_NAME[order.act]}…`;
    out.push(el('span', `mod-state ${order.state}`, word));
  }
  const open = modOpen === r.id, toggle = el('button', `mod${open ? ' on' : ''}`, '管理'); toggle.type = 'button';
  toggle.onclick = event => { event.stopPropagation(); modOpen = open ? null : r.id; modArmed = null; draw(true); };
  out.push(toggle);
  if (open) for (const act of ['mute', 'kick']) {
    const armed = modArmed?.id === r.id && modArmed.act === act && Date.now() - modArmed.at < 3000, b = el('button', `mod-act ${act}${armed ? ' armed' : ''}`, armed ? `确认${ACT_NAME[act]}` : ACT_NAME[act]); b.type = 'button';
    b.onclick = async event => {
      event.stopPropagation();
      if (!armed) { modArmed = { id: r.id, act, at: Date.now() }; draw(true); setTimeout(() => { if (modArmed?.id === r.id && modArmed.act === act) { modArmed = null; draw(true); } }, 3100); return; }
      modArmed = null; modOpen = null; draw(true);
      await post({ action: 'manage', act, id: r.id });
    };
    out.push(b);
  }
  return out;
}

// 信息流停住 / 放开（鼠标进出）、“↑ N 条新的”点了就放进来
{ const list = $('stream-list'); list.parentElement.append(moreBtn);
  list.addEventListener('mouseenter', () => { if (!frozen) freeze(); });
  list.addEventListener('mouseleave', e => { if (e.relatedTarget === moreBtn) return; thaw(); });
  moreBtn.onclick = () => { thaw(); if (list.matches(':hover') || moreBtn.matches(':hover')) freeze(); };
  moreBtn.addEventListener('mouseleave', e => { if (!list.contains(e.relatedTarget)) thaw(); }); }

// —— 倒计时闹钟和弹幕：都是可选的，开了才出现在直播画面上 ——
// 倒计时：点闹钟按钮，填多少分钟、点「开始」；数着的时候同一块地方显示还剩多久和「停」。到点画面上的闹钟响，按钮和「停」变红，按「停」就停下并撤掉。
let cdSaved = null, cdTick = 0, cdWasDue = false;
const cdLeft = () => (cdSaved?.on && Number.isFinite(cdSaved.endsAt) ? cdSaved.endsAt - Date.now() : null);
const cdText = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), two = n => String(n).padStart(2, '0'); return h ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`; };
function paintCountdown() {
  const left = cdLeft(), running = left != null, due = running && left <= 0;
  $('cdbtn').classList.toggle('on-air', running && !due); $('cdbtn').classList.toggle('due', due);
  $('cdmin').hidden = $('cdunit').hidden = running; $('cdleft').hidden = !running;
  $('cdleft').textContent = running ? cdText(left) : '';
  $('cdgo').textContent = running ? '停' : '开始';
  $('cdpop').classList.toggle('due', due);
  if (!running && cdSaved?.minutes && document.activeElement !== $('cdmin')) $('cdmin').value = cdSaved.minutes;
  // 到点那一下把这一块自己打开，「停」就在手边
  if (due && !cdWasDue) openCountdown(true);
  cdWasDue = due;
  if (running && !cdTick) cdTick = setInterval(paintCountdown, 500);
  if (!running && cdTick) { clearInterval(cdTick); cdTick = 0; }
}
function openCountdown(open) {
  $('cdpop').hidden = !open; $('cdbtn').setAttribute('aria-pressed', String(open));
  if (open && !$('volpop').hidden) { $('volpop').hidden = true; $('volbtn').setAttribute('aria-pressed', 'false'); }
}
$('cdbtn').onclick = () => openCountdown($('cdpop').hidden);
$('volbtn').addEventListener('click', () => { if (!$('volpop').hidden) openCountdown(false); });
$('cdgo').onclick = async () => {
  if (cdLeft() != null) { cdSaved = { on: false, minutes: cdSaved?.minutes }; paintCountdown(); openCountdown(false); return post({ action: 'timer', op: 'stop' }); }
  const minutes = Number($('cdmin').value);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) { $('cdmin').focus(); return; }
  cdSaved = { on: true, minutes, endsAt: Date.now() + minutes * 60000 }; paintCountdown();
  return post({ action: 'timer', op: 'start', minutes });
};
$('cdmin').addEventListener('keydown', event => { if (event.key === 'Enter' && !(event.isComposing || event.keyCode === 229)) { event.preventDefault(); $('cdgo').click(); } });
// 弹幕：开着时每条观众发言在直播画面上横着飞一遍
let danOn = false;
function paintDan() { $('danbtn').classList.toggle('on-air', danOn); $('danbtn').setAttribute('aria-pressed', String(danOn)); }
$('danbtn').onclick = () => { danOn = !danOn; paintDan(); post({ action: 'danmaku', on: danOn }); };
