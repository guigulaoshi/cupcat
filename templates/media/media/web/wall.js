// 直播画面上的字：OBS 的浏览器来源和直播台的预览用（垫在人身后当背景，地址加 ?backdrop=1；叠在人前面，地址加 ?front=1；叠在直播画面上，地址加 ?overlay=1）显示现在的话题。
// 话题只有上屏的：主播从信息流里挑了一句观众发言上屏时，显示用户名和那句话；礼物上屏也在这里；主播自己在直播台上写的字也这样顶上来，只是不带出处。
// 撤下就空着。
// 上屏的是一摞（服务的 stack）：提问、回答不分两块，一条一条往后叠，每条单独撤下；新叠上来的那条放换字动画，别的不动。
// 直播用的两层：背景层是数字雨加话题，前景层是脸下面那一行、贴图、名牌、画笔和特效。
const topic = document.getElementById('topic');
let text = null, boot = 0, reading = false;
const query = new URLSearchParams(location.search), overlay = query.get('overlay') === '1', backdrop = query.get('backdrop') === '1', front = query.get('front') === '1';
if (query.get('lang') === 'en') { document.documentElement.lang = 'en'; document.title = 'CupCat · Wall'; }
// 只给人看（?look=1）：OBS 没开时直播台预览框里垫的那两层，不开直播也能上屏试效果。不放 YouTube、不往服务报东西（场景补光、YouTube 进度），免得和 OBS 里那两层重了；问题朗读由这一层念（OBS 没开，不进直播），主播听得见
const look = query.get('look') === '1', preview = look;
// 是不是在 Mac 应用里（直播台这一页有应用给的 shell 通道；预览那两层是它里面的框）
const inApp = (() => { try { return !!window.top.webkit?.messageHandlers?.shell; } catch { return false; } })();
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (query.get('mirror') === '1') document.body.classList.add('mirrored');
if (overlay) document.body.classList.add('overlay');   // 叠在直播画面上用：透明底，字贴着画面下沿
if (front) document.body.classList.add('front');   // 叠在人前面的那一层：透明底，没有话题
if (backdrop) document.body.classList.add('backdrop', 'matrix');   // 垫在抠出来的人身后当背景：数字雨（或黑板那套），话题在顶上一条
// 特效有好几套（LOOKS）：服务的 settings.theme 说用哪套，settings.board 是黑板多高（画面高的比例）。
// 场景那几套（SCENES）的背景是生图做的写实场景、生视频做成首尾相接的循环（见 showScene）。
const LOOKS = ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv', 'clear'];
// 透明背景：不抠像、摄像头整幅画面铺满，背景层被整个挡住，所以话题、回答都改写在人前面这一层（白字黑影，在画面上方）。
const words = () => backdrop || (front && theme === 'clear');
let theme = 'matrix', boardTop = .35, rainGain = 2;   // 数字雨默认 200%（服务的 settings.rain，0.3–4）
function setTheme(next, board, rain) {
  if (Number.isFinite(rain)) rainGain = rain;
  const b = Number.isFinite(board) ? board : boardTop, changed = next !== theme || b !== boardTop;
  theme = LOOKS.includes(next) ? next : 'matrix'; boardTop = b;
  for (const t of LOOKS) document.body.classList.toggle(t, theme === t);
  showScene(theme);
  document.documentElement.style.setProperty('--board', String(boardTop));
  if (changed && !reading) { const was = text; text = null; fit(); text = was; }
}

// 场景那几套的素材（服务的 /scene/<特效>-<tall|wide>…，放在 assets/scenes/ 里）：背景层放循环视频（静音、首尾相接），视频还没有或放不了就用同一张静图垫底；
// 竖屏、横屏各一套，画面一转就换。场景里没有桌子（桌子连不到画面底边、人腿露不出来很怪）：背景是空地面铺到底，前景层不放东西。
// 场景素材的地址带版本（服务的 sceneStamp，文件改动时间）：换了图地址就变，不会拿缓存里的旧图；版本变了就重新放一遍
let sceneStamp = {};
const sceneUrl = name => `/scene/${name}${sceneStamp[name] ? `?v=${sceneStamp[name]}` : ''}`;
function useStamps(next) {
  if (!next || JSON.stringify(next) === JSON.stringify(sceneStamp)) return;
  sceneStamp = next;
  const was = sceneKey.split('-')[0]; if (was) { sceneKey = ''; showScene(was); }
  // 素材没有的不去要（不然一直 404）：电视机图没有就空着
  for (const img of document.querySelectorAll('#tvset img')) { if (sceneStamp['tv.png']) img.src = sceneUrl('tv.png'); else img.removeAttribute('src'); }
  for (const [v, f] of [['--testcard', 'testcard.jpg'], ['--newsroom', 'newsroom.jpg']]) {
    if (sceneStamp[f]) document.documentElement.style.setProperty(v, `url("${sceneUrl(f)}")`); else document.documentElement.style.removeProperty(v);
  }
}
const SCENES = ['mirror', 'night', 'noir', 'paper', 'retro', 'tv'];
let sceneKey = '';
function showScene(look) {
  const key = SCENES.includes(look) ? `${look}-${isWide() ? 'wide' : 'tall'}` : '';
  if (key === sceneKey) return;
  sceneKey = key;
  const video = document.getElementById('scene-video'), box = document.getElementById('scene');
  if (backdrop) {
    box.style.backgroundImage = key && sceneStamp[`${key}.jpg`] ? `url("${sceneUrl(`${key}.jpg`)}")` : '';
    if (!key || !sceneStamp[`${key}.mp4`]) { video.classList.remove('on'); video.removeAttribute('src'); video.load(); return; }
    video.classList.remove('on'); video.src = sceneUrl(`${key}.mp4`);
    video.oncanplay = () => { video.classList.add('on'); video.play().catch(() => {}); };
    video.onerror = () => video.classList.remove('on');
  }
}
addEventListener('resize', () => { const was = sceneKey.split('-')[0]; sceneKey = ''; if (was) showScene(was); });
// 场景补光：人脸上的光跟着背景的灯光变色。LIT 里那几套场景，背景这一页每十分之一秒把正在放的视频
// 缩成一张 32×18 的小图，量左边三分之一、右边三分之一的光是什么颜色（越亮的像素算得越重，光束、灯笼、月亮这些光源占大头），再量整体多亮；平滑一下（不一闪一闪），
// 交给服务写进 OBS 摄像头上的“场景补光”那一层（obs/scene-light.shader）。
const LIT = ['mirror', 'night'];
const lightBox = document.createElement('canvas'); lightBox.width = 32; lightBox.height = 18;
let lightNow = null, lightSent = '';
setInterval(() => {
  if (!backdrop || look || !LIT.includes(theme)) { lightNow = null; return; }
  const video = document.getElementById('scene-video');
  if (!video.classList.contains('on') || video.readyState < 2) return;
  let data; try { const c = lightBox.getContext('2d', { willReadFrequently: true }); c.drawImage(video, 0, 0, 32, 18); data = c.getImageData(0, 0, 32, 18).data; } catch { return; }
  const sum = () => ({ r: 0, g: 0, b: 0, w: 0 }), L = sum(), R = sum(); let all = 0;
  for (let y = 0; y < 18; y++) for (let x = 0; x < 32; x++) {
    const i = (y * 32 + x) * 4, r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255, l = .299 * r + .587 * g + .114 * b, w = l * l + .002;
    all += l; const side = x < 11 ? L : x > 20 ? R : null;
    if (side) { side.r += r * w; side.g += g * w; side.b += b * w; side.w += w; }
  }
  const raw = { lr: L.r / L.w, lg: L.g / L.w, lb: L.b / L.w, rr: R.r / R.w, rg: R.g / R.w, rb: R.b / R.w, amb: all / (32 * 18) };
  const k = .35; lightNow = lightNow ? Object.fromEntries(Object.entries(raw).map(([key, v]) => [key, lightNow[key] + (v - lightNow[key]) * k])) : raw;
  const out = Object.fromEntries(Object.entries(lightNow).map(([key, v]) => [key, Math.round(v * 1000) / 1000]));
  const said = JSON.stringify(out); if (said === lightSent) return; lightSent = said;
  fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'light', ...out }) }).catch(() => {});
}, 100);

// 字能多大就多大：整个画面放得下（不出界）的前提下取最大的字号。
// 横屏（人在左边、话题在右边）：OBS 把这一页换成 1920×1080 时 body 加 wide，话题写在右边一栏（wall.css 的 body.wide），
// 左边留给人；名牌、脸下面那一行在左半边人的下面；贴图在右半边。
const isWide = () => innerWidth > innerHeight;
function setWide() { document.body.classList.toggle('wide', isWide()); }
setWide();
addEventListener('resize', () => { setWide(); fit(); fitPlate(); if (crowdBoard) showCrowd(crowdBoard); });
document.fonts?.addEventListener?.('loadingdone', () => { fit(); fitPlate(); });   // 字体（比如像素字体）到了以后字宽变了：重新定字号
// 话题下面那一句（服务的 reply，一问一答）：字小一号，上面一行“[平台的标]用户名：”，紧贴在话题下面，和话题一样宽；放不下就缩小字。
// 它在的时候话题让出三成高度，免得两句加起来压到人脸。
const replyBox = document.getElementById('reply');
// 横屏、竖屏、各套特效都一样：
// 竖屏回答最多占画面高 12%，博主小讲堂只能写在黑板上（黑板下沿是 boardTop）；横屏最多 22%，话题和回答当一组上下居中（给话题加一个和回答一样高的下边距）。
function placeReply() {
  if (!words()) return;
  if (!replyBox.classList.contains('on')) { topic.style.marginBottom = ''; return; }
  const wide = isWide(), H = innerHeight, base = parseFloat(topic.style.fontSize) || 40, gap = base * .35;
  let t = topic.getBoundingClientRect();
  Object.assign(replyBox.style, { left: `${t.left}px`, width: `${t.width}px` });
  const room = wide ? H * .22 : theme === 'board' ? Math.max(H * .05, H * (boardTop - .025) - (t.bottom + gap)) : H * .12;
  let size = Math.max(16, base * .56); replyBox.style.fontSize = `${size}px`;
  while (replyBox.offsetHeight > room && size > 12) { size *= .92; replyBox.style.fontSize = `${size}px`; }
  topic.style.marginBottom = wide ? `${replyBox.offsetHeight + gap}px` : '';
  t = topic.getBoundingClientRect();
  Object.assign(replyBox.style, { left: `${t.left}px`, width: `${t.width}px`, top: `${t.bottom + gap}px` });
}
// 每次排好字，把屏上每一条的上下边（占画面高的比例）报给服务：直播台拖发言时照这个判断是替换哪一条、还是接在后面新添
function fit() { const done = fitText(); requestAnimationFrame(reportBoxes); return done; }
// 定好的字号：一行正好放下这么多个汉字
const PER_LINE = 12;
// 量一下：在话题那一块里放一排汉字，100px 时多宽，按这一块的宽折算成字号（字间距、字体都算进去了）
function perLine(n) {
  const probe = document.createElement('span');
  probe.textContent = '汉'.repeat(n);
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:100px';
  topic.append(probe);
  const w = probe.getBoundingClientRect().width;
  probe.remove();
  return w ? Math.floor(100 * topic.clientWidth / w) : 0;
}
let boxesSent = '';
function reportBoxes() {
  const tall = innerHeight, wide = innerWidth;
  // 只有写话题的那一层报（别的层藏着话题，报了会把这一层报的盖掉）
  if (!tall || !wide || !words() || (backdrop && (tvNow || theme === 'clear'))) return;
  const boxes = blocks.filter(b => !b.node.hidden && b.node.offsetHeight).map(b => { const r = b.node.getBoundingClientRect(); return { key: b.key, top: +(r.top / tall).toFixed(4), bottom: +(r.bottom / tall).toFixed(4) }; });
  // free：最后一条下面到画面底还剩多少；need：再叠一条至少要多少（名字一行、话一行、中间的空）。都是占画面高的比例
  const box = topic.getBoundingClientRect(), css = getComputedStyle(topic), em = parseFloat(css.fontSize) || 0;
  const end = boxes.length ? Math.max(...boxes.map(b => b.bottom)) : box.top / tall;
  const free = +Math.max(0, 1 - end).toFixed(4), need = +(em * 2.4 / tall).toFixed(4);
  // type：这一层的字是怎么排的（位置、宽、字号、行高、字体……都按画面的比例），直播台照着它画拖动时的虚线框，
  // 框里的字和上屏以后一模一样大、一样折行，所见即所得
  const probe = fromLine('douyin'); probe.style.visibility = 'hidden'; topic.append(probe);
  const fcss = getComputedStyle(probe), fromSize = parseFloat(fcss.fontSize) || 0, fromFamily = fcss.fontFamily, fromWeight = fcss.fontWeight, fromGap = parseFloat(fcss.marginBottom) || 0;
  probe.remove();
  const lh = parseFloat(css.lineHeight);
  const type = { left: +(box.left / wide).toFixed(4), width: +(box.width / wide).toFixed(4), top: +(box.top / tall).toFixed(4), font: +(em / tall).toFixed(5), line: +(Number.isFinite(lh) && em ? lh / em : 1.3).toFixed(3),
    spacing: +((parseFloat(css.letterSpacing) || 0) / (em || 1)).toFixed(4), family: css.fontFamily, weight: css.fontWeight, gap: +(em * .45 / tall).toFixed(5),
    from: +(fromSize / tall).toFixed(5), fromGap: +(fromGap / tall).toFixed(5), fromFamily, fromWeight };
  const sig = JSON.stringify([boxes, free, need, type]);
  if (sig === boxesSent) return;
  boxesSent = sig;
  fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'stackboxes', boxes, free, need, type }) }).catch(() => {});
}
function fitText() {
  if (reading) return placeReply();   // 读取提示沿用上一句的字号，不重新撑满
  const style = getComputedStyle(document.body), wide = isWide();
  let room = overlay ? document.body.clientHeight * .34 : words() ? document.body.clientHeight * (wide ? (theme === 'board' ? .56 : .62) : theme === 'board' ? Math.max(.08, boardTop - .125) : .225) : document.body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);   // 叠加时只占画面下面三分之一，上面留给人
  // 当直播背景时话题写在顶上那块黑板上（黑板占画面高 5%–35%，见 wall.css）：最多占画面高的 22.5%（字最大时三行）、字最大到画面宽的 9.6%，字多了自己缩小。
  const tvScreen = backdrop && tvNow ? tvNow[wide ? 'wide' : 'tall'].top.screen : words() ? layoutOf()?.topic || null : null;   // 上电视：话题只在上面那台电视的屏幕里；版面给了话题一块（旧报纸的头条）也照那一块
  if (tvScreen) room = document.body.clientHeight * tvScreen.h * (tvNow ? .76 : .96);
  else if (words() && replyBox.classList.contains('on')) room *= theme === 'board' && !wide ? .62 : .7;   // 下面有回答：话题让出三成高度（竖屏小讲堂黑板矮，让得多一点）
  // 透明背景：话题字最大只到画面宽的 6.6%（横屏 3.6%），字多了照样往下缩；网友名字那一行是固定大小（wall.css），不跟着话题变。
  const clearMost = front && theme === 'clear' ? Math.floor(document.body.clientWidth * (wide ? .036 : .066)) : 0;
  const least = words() ? 14 : 24, most = Math.max(least, clearMost ? clearMost : tvScreen ? Math.floor(document.body.clientWidth * tvScreen.w * (tvNow ? .2 : .16)) : words() ? Math.floor(document.body.clientWidth * (wide ? .05 : .096)) : Math.min(600, Math.floor(topic.clientWidth / 3.2)));   // 上墙和叠加时一行至少放得下三个字
  const size = () => {
    let lo = least, hi = most;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      topic.style.fontSize = `${mid}px`;
      if (topic.offsetHeight <= room && topic.scrollWidth <= topic.clientWidth) lo = mid; else hi = mid - 1;   // 一个字比一行还宽时也算放不下
    }
    topic.style.fontSize = `${lo}px`;
  };
  const items = [...topic.children];
  for (const n of items) n.hidden = false;
  // 直播画面上的话题：字是定好的大小，不再跟着字多字少缩；一条条往下叠，区域跟着往下长，长到画面底为止。
  // 到底了服务就不让再叠（见 reportBoxes 报的 free、need）。只有上电视（电视屏幕就那么大）、叠加那一页照旧按地方缩字。
  // 版面给话题划了一块的特效（透明背景、魔镜、旧报纸）也一样：那一块只定位置和宽，高度跟着往下长，不缩字、不藏前面的条。
  if (words() && !(backdrop && tvNow)) { topic.style.fontSize = `${Math.max(least, perLine(PER_LINE))}px`; placeReply(); return; }
  // 叠得太多、字缩到最小还放不下：最早的几条先不显示（还在屏上那一摞里，撤下别的以后会再露出来）
  size();
  for (let k = 0; k < items.length - 1 && topic.offsetHeight > room; k++) { items[k].hidden = true; size(); }
  placeReply();
}
const span = (name, value) => { const node = document.createElement('span'); node.className = name; node.textContent = value; return node; };

// —— 乱跳的字：数字雨和话题换句时都用 ——
// 片假名（半角）、数字和几个符号是雨的底子；再掺进现在这句话题里的汉字，雨里落的就有屏幕上这句话的字。
const BASE = [...'ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:.=*+-<>¦|'];
const LATIN = [...'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'];
// 默认掺的汉字是主播资料里的 glyphs（config/profile.json，跟着状态送来，见 showGlyphs）
let hanzi = [...'直播间观众弹幕互动频道'], glyphsNow = '';
function showGlyphs(g) { if (typeof g !== 'string' || !g || g === glyphsNow) return; glyphsNow = g; hanzi = [...g]; }
const pick = list => list[Math.floor(Math.random() * list.length)];
const isHan = ch => /[㐀-鿿豈-﫿]/.test(ch);
const rainGlyph = () => Math.random() < .22 ? pick(hanzi) : pick(BASE);
// 和最终的字一样宽的乱字：汉字换汉字，字母数字换字母数字，标点、空格不动——乱跳的时候一行不会忽长忽短、折行不变。
const twin = ch => isHan(ch) ? pick(hanzi) : /[A-Za-z0-9]/.test(ch) ? pick(LATIN) : ch;
function learn(said) { const own = [...new Set([...said].filter(isHan))]; if (own.length) hanzi = own.length > 6 ? own : [...own, ...hanzi].slice(0, 24); }

// 换一句时（只在背景层）：先排好最终的字、定好字号，然后字先乱跳，从左到右一个一个定下来，一秒多一点放完，是数字雨的样子。
let decoding = 0;
function decode(node, final) {
  const id = ++decoding;
  if (calm || !final) { node.textContent = final; return; }
  const chars = [...final], n = chars.length, total = Math.min(1500, 380 + n * 30), start = performance.now();
  const at = chars.map((_, i) => 120 + (i / Math.max(1, n)) * (total - 220) + Math.random() * 100);
  let last = 0;
  const step = now => {
    if (id !== decoding) return;
    const t = now - start;
    if (t >= total) { node.replaceChildren(final); return; }
    if (now - last > 55) {   // 乱字一秒换十几次，不是每一帧都换
      last = now;
      const done = chars.filter((_, i) => at[i] <= t).length;   // 定下来的是前面一截
      const head = chars.slice(0, done).join(''), rest = chars.slice(done).map(twin).join('');
      node.replaceChildren(head, ...(rest ? [span('glitch', rest)] : []));
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// 一律按纯文字放进页面。platform：观众发言上屏时是哪个平台的，上面一行小字写“用户名：”，字是那个平台的颜色（wall.css）。
// 不放平台的标，用户名的颜色就说明是哪个平台。
// 直播台勾了「上屏不写用户名」（settings.anon）就只写“网友：”，颜色照旧是平台的。主播自己写的没有这一行。
function fromLine(platform, word = '网友：') {
  const line = span('from', word);
  line.dataset.platform = platform;
  return line;
}
let anon = false;   // 直播台的「上屏不写用户名」
const nameWord = author => !anon && author ? `${author}：` : '网友：';
// 屏上那一摞：每条一个 div（data-key），上面一行“用户名：”（主播自己写的没有），下面是那句话
let blocks = [], anim = null;
const sayOf = it => anon && it.anonText ? it.anonText : String(it.text || '');
const placeOf = it => it.platform === 'host' ? '' : it.platform || 'douyin';
const wordOf = it => it.kind === 'gift' ? '网友打赏：' : nameWord(it.author);   // 礼物上屏“网友打赏：”，勾了不写用户名时“感谢 这位朋友 送的……”
const sigOf = it => `${placeOf(it)}\n${wordOf(it)}\n${sayOf(it)}`;
// 上一条的换字动画还没放完就又叠上来一条：上一条直接定成最终的字（动画是按全局的 decoding 号停的，停了会留下乱字）
function finishAnim() { if (!anim) return; const a = anim; anim = null; decoding++; a.body.replaceChildren(a.final); }
function showStack(items) {
  items = Array.isArray(items) ? items.filter(it => it && it.key) : [];
  const key = items.map(it => `${it.key}\n${sigOf(it)}`).join('\n\n');
  if (key === text && !reading) return;
  if (text === null) blocks = [];   // 要求整个重写（刚换成透明背景之类）
  text = key; reading = false; stopFlicker(); topic.classList.remove('reading');
  document.body.classList.toggle('notopic', !items.length);   // 上电视：没话题时上面那台放测试卡
  if (!items.length) { finishAnim(); decoding++; blocks = []; topic.replaceChildren(); return; }   // 没有上屏的：什么都不写，连光标也没有
  const was = new Map(blocks.map(b => [b.key, b])), added = [];
  blocks = items.map(it => {
    const sig = sigOf(it), old = was.get(it.key);
    if (old && old.sig === sig) return old;
    const node = document.createElement('div'), body = span('said', sayOf(it)), platform = placeOf(it);
    node.className = 'item'; node.dataset.key = it.key;
    node.replaceChildren(...(platform ? [fromLine(platform, wordOf(it))] : []), body);
    const b = { key: it.key, sig, node, body, final: sayOf(it) };
    added.push(b);
    return b;
  });
  if (anim && !blocks.some(b => b.body === anim.body)) { anim = null; decoding++; }   // 停掉：星空是画在另一张画布上的，不停还会把撤下的话拼出来
  topic.replaceChildren(...blocks.map(b => b.node));
  fit();   // 照最终的字定字号，乱跳的字和它一样宽
  if (!backdrop || !added.length) return;
  for (const b of added) learn(b.final);
  finishAnim();
  const b = added.at(-1);
  anim = { body: b.body, final: b.final };
  ({ board: chalkIn, mirror: mirrorIn, night: starForm, noir: pressIn, paper: pressIn, retro: tapeIn, tv: (n, f) => { n.textContent = f; }, clear: (n, f) => { n.textContent = f; } }[theme] || decode)(b.body, b.final);
}
// 只放一条、顶掉屏上那一摞（测试、调试时在控制台用）；word 是上面那行“用户名：”
function show(next, platform = '', word) { showStack(next || platform ? [{ key: `one\n${platform}\n${word}\n${next}`, platform: platform || 'host', text: next, ...(word && word !== '网友：' ? { author: word.replace(/：$/, '') } : {}) }] : []); }
// 换话题的样子每套特效各有各的特色，不都学黑客帝国：
// 黑客帝国是上面的 decode（字先乱跳再定下来）；博主小讲堂是粉笔一个字一个字写出来（chalkIn）。
// 两种都是先把每个字包成一小块，各自按顺序播一段 CSS 动画（wall.css 的 chalk-write 之类），放完换回纯文字（折行不变）。
function letters(node, final, cls, gap, extra) {
  const id = ++decoding;
  if (calm || !final) { node.textContent = final; return; }
  const chars = [...final], n = chars.length, step = Math.max(28, Math.min(gap, 1500 / Math.max(1, n)));
  let k = 0;
  node.replaceChildren(...chars.map(ch => {
    if (/\s/.test(ch)) return ch;   // 空格、换行照原样，不动画
    const c = span(cls, ch); c.style.animationDelay = `${k++ * step}ms`; extra?.(c); return c;
  }));
  setTimeout(() => { if (id === decoding) node.replaceChildren(final); }, k * step + 900);
}
// 粉笔：一个字一个字从左往右“写”出来（每个字从左边露到右边，带一点粉笔灰），一个字一百来毫秒，像老师在黑板上写
const chalkIn = (node, final) => letters(node, final, 'ck', 120);
// 黑白、旧报纸：老报纸排字——一个字一个字像铅字一样“啪”地压下来，稍微歪一点再摆正。
// 90年代：像录像带放出来的字——一个字一个字带着红蓝重影、上下抖一下才稳住。
const tapeIn = (node, final) => letters(node, final, 'tp', 65);
// 魔镜：每个字从一团紫光里亮起来，像被咒语点燃的霓虹。
const mirrorIn = (node, final) => letters(node, final, 'mg', 80);
const pressIn = (node, final) => letters(node, final, 'nr', 70, c => c.style.setProperty('--tilt', `${(Math.random() * 10 - 5).toFixed(1)}deg`));
// 星空：许多散乱的白点汇聚成话题的字。
// 一开始满画面随机散着许多白点（星星，各自闪），然后一起飞过来，每个点落到字的笔画上，整句话先由白点拼出来（光看点就认得出字）；停一下，真正的字淡进来、白点淡掉。
// 做法：先把字照最终的样子排好（藏着），量出每个字在哪、多大，在小画布上照字形写一遍，按网格取笔画上的点（点距跟字号走，字越大点越多），每个点配一个随机的出发位置。
const fx = document.createElement('canvas'); fx.id = 'starfx'; fx.setAttribute('aria-hidden', 'true');
let fxRun = 0;
function starForm(node, final) {
  const id = ++decoding;
  if (calm || !final || !fx.getContext) { node.textContent = final; return; }
  if (!fx.isConnected) document.body.append(fx);
  node.replaceChildren(...[...final].map(ch => /\s/.test(ch) ? ch : span('sf', ch)));
  const spans = [...node.querySelectorAll('.sf')], dpr = Math.min(2, devicePixelRatio || 1);
  fx.width = Math.round(innerWidth * dpr); fx.height = Math.round(innerHeight * dpr);
  const ctx = fx.getContext('2d'), glyph = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const dots = [];
  let dotSize = 2;
  for (const sp of spans) {
    const r = sp.getBoundingClientRect(), st = getComputedStyle(sp), size = parseFloat(st.fontSize);
    const W = Math.ceil(r.width) + 4, H = Math.ceil(r.height) + 4; if (W < 4 || H < 4) continue;
    glyph.canvas.width = W; glyph.canvas.height = H;
    glyph.font = `${st.fontWeight} ${size}px ${st.fontFamily}`; glyph.textAlign = 'center'; glyph.textBaseline = 'middle'; glyph.fillStyle = '#fff';
    glyph.fillText(sp.textContent, W / 2, H / 2 + size * .04);
    const data = glyph.getImageData(0, 0, W, H).data, step = Math.max(2, size / 13);   // 点距：字号的十三分之一，笔画里够密、认得出字
    dotSize = Math.max(1.6, step * .62);
    for (let y = step / 2; y < H; y += step) for (let x = step / 2; x < W; x += step) {
      const jx = x + (Math.random() - .5) * step * .35, jy = y + (Math.random() - .5) * step * .35;
      if (data[(Math.floor(jy) * W + Math.floor(jx)) * 4 + 3] > 110) dots.push({ x1: r.left - 2 + jx, y1: r.top - 2 + jy, x0: Math.random() * innerWidth, y0: Math.random() * innerHeight, d: Math.random() * 500, s: .55 + Math.random() * .7, tw: Math.random() * 6.28 });
    }
  }
  // 再撒一些不进字的白点，飞的时候也在，最后跟着淡掉——满天都是星，不只是拼字的那些
  for (let i = 0, n = Math.round(dots.length * .25); i < n; i++) dots.push({ x0: Math.random() * innerWidth, y0: Math.random() * innerHeight, stray: true, s: .4 + Math.random() * .6, tw: Math.random() * 6.28 });
  const hold = 500, fly = 1700, settle = 600, fade = 700, t0 = performance.now(), run = ++fxRun;
  for (const sp of spans) sp.style.opacity = '0';
  const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  function frame(now) {
    if (run !== fxRun || id !== decoding) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, fx.width, fx.height); return; }
    const t = now - t0; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, innerWidth, innerHeight);
    const end = hold + 500 + fly, out = Math.max(0, Math.min(1, (t - end - settle) / fade));   // 聚齐后停一下，再淡出
    ctx.shadowColor = 'rgba(190, 210, 255, .9)'; ctx.shadowBlur = dotSize * 2.2; ctx.fillStyle = '#fff';
    for (const p of dots) {
      const tw = .6 + .4 * Math.sin(t / 160 + p.tw);
      let x = p.x0, y = p.y0, a, z;
      if (p.stray) { a = Math.min(1, t / 300) * tw * (1 - Math.max(0, Math.min(1, (t - hold - fly * .6) / 900))); z = dotSize * p.s; }
      else {
        const u = ease(Math.max(0, Math.min(1, (t - hold - p.d) / fly)));
        x += (p.x1 - p.x0) * u; y += (p.y1 - p.y0) * u;
        a = Math.min(1, t / 300) * (u >= 1 ? 1 : tw) * (1 - out); z = dotSize * (u >= 1 ? 1 : p.s);
      }
      if (a <= .01) continue;
      ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x, y, z / 2, 0, 6.2832); ctx.fill();
    }
    const show = Math.max(0, Math.min(1, (t - end - settle * .3) / (fade + settle * .5)));
    for (const sp of spans) sp.style.opacity = String(show);
    if (out < 1) requestAnimationFrame(frame);
    else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, fx.width, fx.height); if (id === decoding) node.replaceChildren(final); }
  }
  requestAnimationFrame(frame);
}
let flicker = 0;
function stopFlicker() { clearInterval(flicker); flicker = 0; }
new ResizeObserver(() => fit()).observe(document.body);

// —— 数字雨：黑客帝国那样不断变幻、往下落的字 ——
// 每一列是一道往下落的字：最下面那个字（打头的）白里透绿最亮，往上越来越暗；落的时候字一直在变。远近两层：近的字大、亮、快，远的字小、暗、慢。
// 落出画面就从顶上重新起一道。只在背景层画；页面藏起来时浏览器自己停掉动画。
function rain(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, drops = [];
  const LAYERS = [{ size: 1, speed: [7, 15], alpha: .95, share: .85 }, { size: .6, speed: [4, 8], alpha: .5, share: .6 }];   // 调得够亮，往下落的字要明显
  const fresh = (layer, x, size, spread) => ({ layer, x, size, y: spread ? Math.random() * (H / size + 20) - 20 : -Math.random() * 24, speed: layer.speed[0] + Math.random() * (layer.speed[1] - layer.speed[0]), len: 8 + Math.floor(Math.random() * 22), glyphs: [rainGlyph()], row: 0 });
  function setup() {
    const k = devicePixelRatio || 1;
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * k); canvas.height = Math.round(H * k); ctx.setTransform(k, 0, 0, k, 0, 0);
    const base = Math.max(12, Math.round(W / 34));
    drops = LAYERS.flatMap(layer => {
      const size = Math.round(base * layer.size), n = Math.ceil(W / size);
      return Array.from({ length: n }, (_, i) => i).filter(() => Math.random() < layer.share).map(i => fresh(layer, i * size, size, true));
    });
    drops.sort((a, b) => a.layer.size - b.layer.size);   // 远的先画，近的压在上面
  }
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(.1, (now - last) / 1000); last = now;
    if (theme !== 'matrix') { requestAnimationFrame(frame); return; }   // 黑板那套没有雨：不画
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    let font = '';
    for (const d of drops) {
      d.y += d.speed * dt;
      const head = Math.floor(d.y);
      while (d.row < head) { d.row++; d.glyphs.unshift(rainGlyph()); if (d.glyphs.length > d.len) d.glyphs.pop(); }
      for (let k = 1; k < d.glyphs.length; k++) if (Math.random() < .03) d.glyphs[k] = rainGlyph();   // 落着的字一直在变
      if (Math.random() < .3) d.glyphs[0] = rainGlyph();
      const want = `${d.size}px "Hiragino Sans", "PingFang SC", Menlo, monospace`;
      if (want !== font) { ctx.font = font = want; }
      for (let k = 0; k < d.glyphs.length; k++) {
        const row = d.row - k; if (row < 0) break;
        const y = row * d.size; if (y > H) continue;
        const fade = Math.min(1, Math.pow(1 - k / d.len, 1.2) * d.layer.alpha * rainGain);   // rainGain：直播台“数字雨多亮”
        ctx.fillStyle = k === 0 ? `rgba(225,255,235,${Math.min(1, (d.layer.alpha + .2) * rainGain)})` : `rgba(60,${205 + Math.round(50 * fade)},120,${fade})`;
        ctx.fillText(d.glyphs[k], d.x + d.size / 2, y);
      }
      if ((d.row - d.len) * d.size > H) Object.assign(d, fresh(d.layer, d.x, d.size, false));
    }
    requestAnimationFrame(frame);
  }
  setup(); new ResizeObserver(setup).observe(canvas);
  requestAnimationFrame(frame);
}
if (backdrop) rain(document.getElementById('rain'));


const events = new EventSource(backdrop ? '/api/events?page=backdrop' : front ? '/api/events?page=front' : '/api/events');   // 断了会自己重连，重连前墙上的字不动
// 画笔的笔迹画在人前面那一层（不被人挡住）。
const ink = front ? self.cupcatInk(document.getElementById('ink')) : null;
events.addEventListener('ink', e => ink?.apply(JSON.parse(e.data)));
events.addEventListener('danmaku', e => { if (front) self.cupcatDanmaku.add(JSON.parse(e.data).items); });
events.addEventListener('state', e => {
  const s = JSON.parse(e.data);
  if (boot && s.boot && s.boot !== boot) return location.reload();   // 服务重启过：自己刷新一次
  boot = s.boot || boot;
  useStamps(s.sceneStamp); showGlyphs(s.glyphs);
  anon = s.settings?.anon === true;
  // 脸下面那一行（settings.line）不显示，直播台上也没有改它的地方
  // 念上屏的问题：声音只在背景这一层放——它的声音只进直播，不从这台电脑放出来（观众要听得见；主播这边放出来会被麦克风再收进去，有回声）。
  // 前景层是“监听并输出”的（特效掌声主播要听见），所以不放在那儿。别的层不放，免得重音。
  // 没连 OBS 时直播台预览里那份（look）来念，主播自己听得见、好试；音量照「音量」条
  // 预览里那份只在 Mac 应用里的直播台念：同一台电脑上别的浏览器也开着直播台时会各念一遍，前后差一点，听起来像回声
  if (backdrop) aloud(look && !inApp ? null : speaking(s)?.tts, look ? (s.settings?.mediaVolume ?? 100) / 100 : 1);
  if (front) {   // 前景也跟着特效换名牌的样子（各套的样子在 wall.css 的 body.front.<特效>）
    const look = LOOKS.includes(s.settings?.theme) ? s.settings.theme : 'matrix';
    const was = theme; theme = look;
    for (const t of LOOKS) document.body.classList.toggle(t, look === t);
    showScene(look);
    showPlate(s.settings?.plate || ''); fitPlate(); placeSticker(s.settings?.sticker); showSticker(s.dj?.visual); showCrowd(s.settings?.crowdBoard); showTv(s.tv); showLayout(s.layout);
    // 闹钟的声音和朗读一样：预览里那份只在 Mac 应用里的直播台响，别处开着的不响，免得重音
    self.cupcatTimer.show(s.settings?.timer, { quiet: preview && !inApp, level: preview ? (s.settings?.mediaVolume ?? 100) / 100 : 1 }); self.cupcatDanmaku.show(s.settings?.danmaku);
    if (look !== 'clear') return;   // 透明背景：话题、回答也在这一层写（下面和背景层同一套）
    if (was !== 'clear') { text = null; reading = false; }   // 刚换过来：照现在的话题重新写一遍
    topicOf(s); return;
  }
  if (backdrop) setTheme(s.settings?.theme, s.settings?.board, s.settings?.rain);
  if (backdrop) { showTv(s.tv); showLayout(s.layout); }   // 先摆好版面（话题写在哪一块），再写话题
  topicOf(s);
  // 屏上一条都没有时也报一次这一层的字是怎么排的：第一条拖上来之前直播台就要知道
  requestAnimationFrame(reportBoxes);
});
// 提问、回答都在一摞里，话题下面那块回答（#reply）不用
function topicOf(s) {
  showStack(s.stack || (s.pin ? [{ key: 'pin', ...s.pin }] : []));
  along(speaking(s));
}
// 屏上正在念的那条（同一时间只念一条）
const speaking = s => (s.stack || []).find(it => it.tts) || null;

// —— 念上屏的问题：每条上屏时念出来，字上跟着显示念到哪 ——
// 服务念好了在话题上挂 tts：{ url, at（几点开始，本机时间）, dur（秒）}。背景层到点放声音；写话题的那一层到点把字拆成一个个，
// 没念到的淡着、念过的亮起来，念完换回纯文字。说不出每个字念到哪一秒，按字数估：标点停顿算两个半字、英文字母和数字算半个字。
let voice = { key: '', audio: null, timer: 0 };
function aloud(tts, volume = 1) {
  const key = tts ? `${tts.url}\n${tts.at}` : '';
  if (key === voice.key) return;
  clearTimeout(voice.timer); voice.audio?.pause();
  voice = { key, audio: null, timer: 0 };
  if (!tts || Date.now() > tts.at + tts.dur * 1000) return;
  const a = new Audio(tts.url); a.preload = 'auto'; a.volume = Math.max(0, Math.min(1, volume)); voice.audio = a;
  voice.timer = setTimeout(() => {
    if (voice.audio !== a) return;
    // 页面晚收到了（重连之类）：从该念到的地方接着念
    const late = (Date.now() - tts.at) / 1000;
    if (late > .3) a.currentTime = late;
    a.play().catch(() => {});
  }, Math.max(0, tts.at - Date.now()));
}
let reader = { key: '', raf: 0, timer: 0 };
const weightOf = ch => (/[，。！？、；：,.!?;:…—]/.test(ch) ? 2.5 : /\s/.test(ch) ? .3 : /[a-zA-Z0-9]/.test(ch) ? .45 : 1);
function along(item) {
  const tts = item?.tts, key = tts ? `${item.key}\n${text}\n${tts.url}\n${tts.at}` : '';
  if (key === reader.key) return;
  cancelAnimationFrame(reader.raf); clearTimeout(reader.timer);
  if (reader.body?.isConnected && reader.full != null) reader.body.replaceChildren(reader.full);
  reader = { key, raf: 0, timer: 0 };
  topic.classList.remove('aloud');
  if (!tts || Date.now() > tts.at + tts.dur * 1000) return;
  reader.timer = setTimeout(() => {
    const body = blocks.find(b => b.key === item.key)?.body;
    if (reader.key !== key || !body) return;
    if (anim?.body === body) finishAnim();   // 这条换字的动画要是还没放完，先定下来
    const full = body.textContent, chars = [...full], marks = [];
    reader.body = body; reader.full = full;
    let total = 0;
    for (const ch of chars) { total += weightOf(ch); marks.push(total); }
    const nodes = chars.map(ch => span('ch', ch));
    body.replaceChildren(...nodes);
    topic.classList.add('aloud');
    const tick = () => {
      if (reader.key !== key) return;
      const f = (Date.now() - tts.at) / (tts.dur * 1000), upto = f * total;
      nodes.forEach((n, i) => n.classList.toggle('done', marks[i] - weightOf(chars[i]) / 2 <= upto));
      if (f < 1) reader.raf = requestAnimationFrame(tick);
      else { topic.classList.remove('aloud'); body.replaceChildren(full); reader.full = null; }
    };
    tick();
  }, Math.max(0, tts.at - Date.now()));
}

// —— 贴图（见 dj.mjs）：服务说现在贴的是哪张图，前景层照着放；换图、撤下都是旧的淡出 0.45 秒、新的淡入。——
const stickerBox = document.getElementById('sticker-media');
let stickerKey = '';
addEventListener('resize', () => { for (const img of stickerBox.querySelectorAll('img')) img.fit?.(); });
const credit = t => [t.by, t.license].filter(Boolean).join(' · ');
// 图放大或缩小到正好放进那一块（整张放下、不裁；小图也放大，免得一张缩略图在画面上只有指甲盖大），画面一变重新算。
function fill(img) {
  const size = () => { const box = img.parentElement?.getBoundingClientRect(); if (!box || !img.naturalWidth) return; const k = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight); img.style.width = `${img.naturalWidth * k}px`; img.style.height = `${img.naturalHeight * k}px`; };
  img.fit = size;
  if (img.complete) size(); img.addEventListener('load', size);
  return img;
}
// YouTube 视频（能放、能拖进度）：贴图那一块里放 YouTube 官方的嵌入播放器（youtube-nocookie，不下载视频），
// 16:9 撑满那一块的宽、上下居中，没有 YouTube 自己的控制条。页面的安全策略不许加载 YouTube 的脚本，所以不用它的 API 库，直接按嵌入播放器的消息约定跟它说话：
// 先说一声 listening，它就一直把播到第几秒、一共多长、在不在放报过来；服务给的 seq 变了就照着跳到 at 秒、暂停或接着放。播到哪儿每秒报给服务一次（直播台的进度条跟着走）。
// 音量（满音量放歌会把说话盖住）：播放器先静音着开（地址里 mute=1），等它说准备好了，先把音量调到服务给的数（默认很小，见 dj.mjs 的 VOLUME）再出声；
// 主播在直播台上拖音量，服务给的 volume 变了就再调一次（不跳进度）。播放器实际的音量跟着进度一起报回去。
let tube = null;   // { vid, frame, seq, ready, t, dur, state, sentAt, volume, loud, muted }
const tubeSay = (func, args = []) => tube?.frame.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
function tubeApply(v) {
  if (!tube || !tube.ready || v.seq === tube.seq) return;
  tube.seq = v.seq;
  tubeSay('seekTo', [v.at || 0, true]);
  tubeSay(v.paused ? 'pauseVideo' : 'playVideo');
}
function tubeVolume(v) {
  if (!tube || !tube.ready) return;
  const want = Number.isFinite(v?.volume) ? Math.min(100, Math.max(0, Math.round(v.volume))) : 15;
  if (want !== tube.volume) { tube.volume = want; tubeSay('setVolume', [want]); }
  // 出声以后再说一遍音量：播放器取消静音时会自己改音量（音量设成 0 再取消静音，它报回来是 5）
  if (!tube.loud) { tube.loud = true; tubeSay('unMute'); tubeSay('setVolume', [want]); }
}
addEventListener('message', e => {
  if (!tube || e.source !== tube.frame.contentWindow) return;
  let m; try { m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
  if (m?.event === 'onReady' || m?.event === 'initialDelivery') { tube.ready = true; if (tube.want) { tubeVolume(tube.want); tubeApply(tube.want); } }
  const info = m?.info; if (!info || typeof info !== 'object') return;
  if (Number.isFinite(info.currentTime)) tube.t = info.currentTime;
  if (Number.isFinite(info.duration)) tube.dur = info.duration;
  if (Number.isFinite(info.playerState)) tube.state = info.playerState;   // 1 在放，2 暂停，0 放完了
  if (Number.isFinite(info.volume)) tube.real = info.volume;
  if (typeof info.muted === 'boolean') tube.muted = info.muted;
  if (Date.now() - tube.sentAt > 1000) {
    tube.sentAt = Date.now();
    fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ action: 'dj', op: 'tick', vid: tube.vid, t: tube.t, dur: tube.dur, paused: tube.state !== 1, volume: tube.real, muted: tube.muted }) }).catch(() => {});
  }
});
// 主播在直播台预览上拖过、缩放过的位置：画面的几分之几；没拖过就用 wall.css 里默认的地方。
function placeSticker(sticker) {
  const b = sticker?.[isWide() ? 'wide' : 'tall'], box = document.getElementById('sticker').style;
  if (b) Object.assign(box, { left: `${b.x * 100}vw`, top: `${b.y * 100}vh`, width: `${b.w * 100}vw`, height: `${b.h * 100}vh`, right: 'auto', bottom: 'auto' });
  else for (const k of ['left', 'top', 'width', 'height', 'right', 'bottom']) box[k] = '';
}
function showSticker(v) {
  document.getElementById('sticker').classList.toggle('ghost', v?.kind === 'youtube' && !!v.hidden);   // 后台播放：看不见，照放照响（dj.mjs 的 hide）
  const key = v?.kind === 'youtube' ? `${v.id}|yt` : v?.url ? `${v.id}|${v.url}` : '';
  if (v?.kind === 'youtube' && tube && key === stickerKey) { tube.want = v; tubeVolume(v); tubeApply(v); return; }
  if (key === stickerKey) return;
  stickerKey = key; tube = null;
  for (const old of [...stickerBox.children]) { old.classList.add('leaving'); setTimeout(() => old.remove(), 450); }
  if (v?.kind === 'youtube' && !look) {
    document.getElementById('sticker').classList.add('on');
    const frame = document.createElement('iframe');
    frame.className = 'tube'; frame.allow = 'autoplay; encrypted-media'; frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.vid)}?autoplay=1&mute=1&controls=0&enablejsapi=1&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&origin=${encodeURIComponent(location.origin)}`;
    tube = { vid: v.vid, frame, seq: v.seq, ready: false, t: 0, dur: 0, state: -1, sentAt: 0, want: v, volume: -1, loud: false };
    frame.addEventListener('load', () => { const say = () => frame.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*'); say(); setTimeout(say, 500); setTimeout(say, 1500); });
    stickerBox.append(frame);
  } else if (key) { document.getElementById('sticker').classList.add('on'); const img = document.createElement('img'); img.alt = ''; stickerBox.append(img); img.src = v.url; fill(img); }
  else setTimeout(() => { if (!stickerKey) document.getElementById('sticker').classList.remove('on'); }, 450);   // 撤下：等旧图淡出完
  document.getElementById('sticker-cap').textContent = v && !v.local && v.title ? [`《${v.title}》`, v.author || (typeof credit === 'function' ? credit(v) : '')].filter(Boolean).join(' ') : '';
}

// —— 上电视：上下两台老式显像管电视，下面那台里是主播，上面那台里是问题 ——
// 服务给每台电视在画面上的那一块（box）和屏幕那一块（screen），竖屏、横屏各一份（layouts.mjs 的 tvRects）。人前面那一层摆两台电视机，背景层在屏幕后面垫黑玻璃、
// 把话题写进上面那台的屏幕（fit 按屏幕的大小定字号）；下面那台屏幕里是人（OBS 里摄像头缩进那一块、带显像管效果，见 obs/crt-tv.shader）。
let tvNow = null;
const pct = (el, r) => Object.assign(el.style, { left: `${r.x * 100}vw`, top: `${r.y * 100}vh`, width: `${r.w * 100}vw`, height: `${r.h * 100}vh` });
function showTv(tv) {
  const key = JSON.stringify(tv || null); if (key === JSON.stringify(tvNow || null) && document.body.classList.contains('tv') === !!tv) { if (tv) placeTv(); return; }
  tvNow = tv || null; document.body.classList.toggle('tv', !!tv);
  if (!tv) { for (const k of ['left', 'top', 'width', 'height', 'maxWidth', 'position']) topic.style[k] = ''; fit(); return; }
  placeTv(); fit();
}
function placeTv() {
  if (!tvNow) return;
  const L = tvNow[isWide() ? 'wide' : 'tall'];
  if (front) {
    pct(document.querySelector('#tvset .top'), L.top.box); pct(document.querySelector('#tvset .bottom'), L.bottom.box); pct(document.querySelector('#tvset .scan'), L.top.screen); pct(document.querySelector('#tvset .scan.low'), L.bottom.screen);
  }
  if (backdrop) {
    pct(document.querySelector('#tvglass .top'), L.top.screen); pct(document.querySelector('#tvglass .bottom'), L.bottom.screen);
    const s = L.top.screen, padX = s.w * .1, padY = s.h * .12;   // 话题在上面那块屏幕里，四周留一点（屏幕是鼓的，边上看不清）
    Object.assign(topic.style, { position: 'fixed', left: `${(s.x + padX) * 100}vw`, top: `${(s.y + padY) * 100}vh`, width: `${(s.w - 2 * padX) * 100}vw`, maxWidth: 'none', height: 'auto' });
  }
}
addEventListener('resize', () => { if (tvNow) { placeTv(); fit(); } });

// —— 每套特效的版面（服务的 THEME_LAYOUT）：每套特效里各样东西的位置、大小都不一样 ——
// topic：话题写进这一块（fit 按这一块定字号）；plate：名牌放进这一块（fitPlate 按这一块定字号）；slot：人在这一块（OBS 那头摆，这里只画照片框、图注之类）。
// head：旧报纸的报名写进这一块（字在主播资料 config/profile.json 的 paper.head）。
let layoutNow = null;
const layoutOf = () => layoutNow?.[isWide() ? 'wide' : 'tall'] || null;
function showLayout(layout) {
  const key = JSON.stringify(layout || null); if (key === JSON.stringify(layoutNow || null)) { placeLayout(); return; }
  layoutNow = layout || null; placeLayout(); fit(); fitPlate();
}
function placeLayout() {
  const L = layoutOf();
  if (backdrop && !tvNow) {
    if (L?.topic) Object.assign(topic.style, { position: 'fixed', left: `${L.topic.x * 100}vw`, top: `${L.topic.y * 100}vh`, width: `${L.topic.w * 100}vw`, maxWidth: 'none', height: 'auto' });
    else for (const k of ['left', 'top', 'width', 'height', 'maxWidth', 'position']) topic.style[k] = '';
    // 报头（版面里的 head，旧报纸的报名，写在主播资料 config/profile.json 的 paper.head）：大号粗宋体，字照这一块撑满
    let head = document.getElementById('paperhead');
    if (L?.head) {
      if (!head) { head = document.createElement('div'); head.id = 'paperhead'; head.setAttribute('aria-hidden', 'true'); document.body.append(head); }
      head.textContent = L.head.text || '';
      Object.assign(head.style, { left: `${L.head.x * 100}vw`, top: `${L.head.y * 100}vh`, width: `${L.head.w * 100}vw`, height: `${L.head.h * 100}vh` });
      let size = L.head.h * innerHeight * .9; head.style.fontSize = `${size}px`;
      while ((head.scrollWidth > L.head.w * innerWidth || head.scrollHeight > L.head.h * innerHeight * 1.05) && size > 10) { size *= .95; head.style.fontSize = `${size}px`; }
    } else head?.remove();   // 版面里没有报头就拿掉；不在空白底纸上自己排整版，用现成的场景图
  }
  if (front) {
    if (theme === 'clear' && L?.topic) Object.assign(topic.style, { position: 'fixed', left: `${L.topic.x * 100}vw`, top: `${L.topic.y * 100}vh`, width: `${L.topic.w * 100}vw`, maxWidth: 'none', height: 'auto' });
    else for (const k of ['left', 'top', 'width', 'height', 'maxWidth', 'position']) topic.style[k] = '';
    const plate = document.getElementById('plate');
    if (L?.plate) Object.assign(plate.style, { position: 'fixed', left: `${L.plate.x * 100}vw`, top: `${L.plate.y * 100}vh`, width: `${L.plate.w * 100}vw`, height: `${L.plate.h * 100}vh`, bottom: 'auto', transform: 'none' });
    else for (const k of ['position', 'left', 'top', 'width', 'height', 'bottom', 'transform']) plate.style[k] = '';
  }
}
addEventListener('resize', () => { if (layoutNow) { placeLayout(); fit(); fitPlate(); } });
// —— 在线人数图：各平台实时在线人数的变化放到画面上 ——
// 直播台上点了「上屏」才放；位置、大小是直播台预览上拖好的那个框（画面的几分之几，竖屏、横屏各一份），没拖过就用默认的地方（和 studio.js 的 CROWD_HOME 一样）。
// 图的长宽比固定 1.6（按画面像素），直播台拖框时也保持这个比例，所以图正好铺满框：预览上的框多大，画面上的图就多大。
// 画法和直播台中栏那张一样（crowd.js），画布固定 480×300，跟着框整张缩放（字和线一起变大）。每两秒取一次最新的人数。
const CROWD_HOME = { tall: { x: .05, y: .6, w: .5 }, wide: { x: .52, y: .6, w: .3 } }, CROWD_RATIO = 1.6;
let crowdTimer = 0, crowdBoard = null, crowdSent = 0, crowdSeen = 0;   // crowdSent、crowdSeen：问的先后，后问的已经画上了，先问的晚到就不用
function showCrowd(board) {
  crowdBoard = board;
  const box = document.getElementById('crowd'), on = !!board?.on && front;
  box.classList.toggle('on', on);
  if (!on) { clearInterval(crowdTimer); crowdTimer = 0; return; }
  const b = board[isWide() ? 'wide' : 'tall'] || CROWD_HOME[isWide() ? 'wide' : 'tall'];
  const h = b.w * innerWidth / innerHeight / CROWD_RATIO;   // 按长宽比算高（存下来的 h 是直播台照同一个比例算的，用这里算的更准）
  Object.assign(box.style, { left: `${b.x * 100}vw`, top: `${b.y * 100}vh`, width: `${b.w * 100}vw`, height: `${h * 100}vh` });
  if (!crowdTimer) { pullCrowd(); crowdTimer = setInterval(pullCrowd, 2000); }
}
async function pullCrowd() {
  const n = ++crowdSent;
  try { const res = await fetch('/api/crowd'), got = res.ok ? await res.json() : null; if (got && n > crowdSeen) crowdSeen = n; if (got && n === crowdSeen) self.cupcatCrowd.draw(document.getElementById('crowd-svg'), got.crowd, 480, 300, { panel: true, font: '"PingFang SC", sans-serif' }); } catch { /* 服务在重启：下一轮再取 */ }
}

// —— 前景名牌：字和话题一样可以改 ——
let plateText = null;
function showPlate(said) {
  if (said === plateText) return;
  plateText = said;
  const ink = document.getElementById('plate-text');
  ink.textContent = said; ink.dataset.text = said;  // data-text：透明背景那道闪过的光照着同样的字叠一层（wall.css）
  document.getElementById('plate').classList.toggle('on', !!said);
  fitPlate();
}
// 名牌最宽占画面宽的 92%（博主小讲堂 80%）：字从最大（画面宽的 6.4%）往下试，放得下为止。
function fitPlate() {
  const plate = document.getElementById('plate'), el = document.getElementById('plate-text');
  if (!plate.classList.contains('on')) return;
  const box = layoutOf()?.plate;
  if (box) {   // 版面给了名牌一块（旧报纸的报头）：字从这一块的高往下试，宽、高都放得下为止
    const tall = theme !== 'clear';   // 透明背景的名牌高度不限：按回车分的几行都照原样摆、往上长，只按宽缩
    let size = box.h * innerHeight * .82; el.style.fontSize = `${size}px`;
    while ((el.scrollWidth > box.w * innerWidth * .96 || (tall && el.offsetHeight > box.h * innerHeight)) && size > 10) { size *= .95; el.style.fontSize = `${size}px`; }
    return;
  }
  const short = Math.min(innerWidth, innerHeight);   // 竖屏、横屏字一样大：按短的那条边算
  let size = short * .064; el.style.fontSize = `${size}px`;
  const most = (document.body.classList.contains('board') ? .8 : .92) * (isWide() ? .5 : 1);   // 博主小讲堂的金属铭牌最宽 80%，别的 92%；横屏只在左半边
  while (plate.offsetWidth > innerWidth * most && size > short * .016) { size *= .95; el.style.fontSize = `${size}px`; }
}
addEventListener('resize', fitPlate);
document.fonts?.addEventListener('loadingdone', () => { fitPlate(); if (words()) fit(); });   // 透明背景的名牌、话题字体可能是服务给的字体文件，下完了字宽会变，再按新字宽撑一遍
