// 侧边面板（平板）只看：屏幕上现在的话题（主播自己写的、或从信息流挑上屏的），右上角一个可选的「镜像」。所有内容来自本机服务的推送。
const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);   // 弹幕和昵称一律按纯文字放进页面
  return node;
};

let state = null, connected = false, boot = 0;
// 出了问题才有的一行小字；一切正常时什么都不显示。
function trouble(s) {
  if (!connected) return '和本机服务断开了，正在重连…';
  if (s.notice) return s.notice;
  if (!s.room) return '打开一个直播间，就开始读弹幕';
  if (!s.onScreen) return '只读你正在看的直播间，回到直播间接着读';
  if (!s.source || s.source.reader === 'none') return '页面上还没找到弹幕';
  if (s.config.speech === false) return '没有本地语音模型，听不到主播说话，只读弹幕';
  if (['no-video', 'no-audio', 'error'].includes(s.source.audio)) return '没取到直播间的声音，只读弹幕';
  // 该听得到却很久没听到主播说话：悄悄断了的时候要让主播知道，不然可能断很久都没人发现。
  const quiet = s.source.audio === 'on' && s.cupcat.running && s.ears ? Math.floor((Date.now() - Math.max(s.ears.lastHeardAt, s.ears.since, s.startedAt || 0)) / 60000) : 0;
  if (quiet >= 5) return `已经 ${quiet} 分钟没听到主播说话了，现在只看弹幕。刷新一下直播间页面试试`;
  return '';
}

function render() {
  const s = state;
  if (!s) return;
  const stage = $('stage'), nodes = [];
  const text = s.pin?.text || '';
  if (text) {
    const topic = el('div', 'topic', text);
    topic.translate = false;
    nodes.push(topic);
  } else nodes.push(el('div', 'topic idle', '屏幕上现在没有话题'));
  const note = trouble(s);
  if (note) nodes.push(el('div', 'note', note));
  stage.replaceChildren(...nodes);
  // 刚收到的礼物交给鸣谢层（剪纸人出来致谢）；直播间不在屏幕上时不播。
  window.CupcatGift?.offer(s.onScreen ? s.thanks || [] : []);
  fit();
}

// 话题的字能多大就多大：在话题区放得下（不用滚动）的前提下取最大的字号。面板越宽、话越短，字越大。
function fit() {
  const stage = $('stage'), topic = stage.querySelector('.topic');
  if (!topic) return;
  const style = getComputedStyle(stage), gap = parseFloat(style.rowGap) || 0;
  let room = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  for (const node of stage.children) if (node !== topic) room -= node.offsetHeight + gap;
  // 上限：一行至少放得下三个字；提示语不用那么大。
  let lo = 24, hi = Math.max(lo, Math.min(topic.classList.contains('idle') ? 96 : 280, Math.floor(stage.clientWidth / 3.2)));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    topic.style.fontSize = `${mid}px`;
    if (topic.offsetHeight <= room) lo = mid; else hi = mid - 1;
  }
  topic.style.fontSize = `${lo}px`;
}
new ResizeObserver(fit).observe($('stage'));
addEventListener('cupcatlang', fit);

// 镜像是可选的：点一下左右反过来，再点一下恢复。只记在这个浏览器里，下次打开还是上次的选择。
let mirrored = false;
try { mirrored = localStorage.getItem('cupcat.mirror') === '1'; } catch { /* 记不住就每次从不镜像开始 */ }
function applyMirror() { document.body.classList.toggle('mirrored', mirrored); $('mirror').setAttribute('aria-pressed', String(mirrored)); }
$('mirror').onclick = () => { mirrored = !mirrored; try { localStorage.setItem('cupcat.mirror', mirrored ? '1' : '0'); } catch { /* 同上 */ } applyMirror(); };
applyMirror();

function connect() {
  const events = new EventSource('/api/events');
  events.addEventListener('state', e => {
    connected = true; state = JSON.parse(e.data);
    // 服务重启过（界面可能更新了）：自己刷新一次，不用主播去重开侧边栏。
    if (boot && state.boot && state.boot !== boot) return location.reload();
    boot = state.boot || boot;
    render();
  });
  events.onerror = () => { connected = false; render(); };   // EventSource 会自己重连
}
connect();
