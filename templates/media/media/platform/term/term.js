// 终端页（剪辑页中间那一栏）：把左栏选中那一条的会话显示出来，按键送回去。会话在终端服务里跑（term-server.mjs），这一页只是窗口。
const params = new URLSearchParams(location.search), q = `?id=${encodeURIComponent(params.get('id') ?? '')}`;
const dark = window.catboxGetTone() === 'dark', phone = params.get('phone') === '1';
if (phone) document.documentElement.dataset.phone = '1';
// 地址都写相对的：电脑上这一页在终端服务的根下面，手机上在局域网入口的 /term/ 下面
const post = (path, body, type) => fetch(path + q, { method: 'POST', body, headers: type ? { 'Content-Type': type } : {} });

// 两套颜色：白色主题下终端自带的那套亮色（黄、白）在白底上看不清，换成深一些的
const THEMES = {
  light: { background: '#ffffff', foreground: '#14151a', cursor: '#14151a', cursorAccent: '#ffffff', selectionBackground: '#fde9b0', black: '#14151a', red: '#c4261d', green: '#12803f', yellow: '#946200', blue: '#1f5fd0', magenta: '#a02c9c', cyan: '#0b7a8a', white: '#6b6f7b', brightBlack: '#7b7f8c', brightRed: '#e5342b', brightGreen: '#12a150', brightYellow: '#b97a00', brightBlue: '#2f73ea', brightMagenta: '#c044bb', brightCyan: '#0f96a8', brightWhite: '#14151a' },
  dark: { background: '#16171c', foreground: '#eceef3', cursor: '#eceef3', cursorAccent: '#16171c', selectionBackground: '#5b4a1c' },
};
const term = new Terminal({ fontFamily: 'Menlo, "PingFang SC", monospace', fontSize: phone ? 12 : 14, cursorBlink: !phone, scrollback: 8000, allowProposedApi: true, macOptionIsMeta: true, theme: dark ? THEMES.dark : THEMES.light });
addEventListener('catboxtone', e => { term.options.theme = THEMES[e.detail]; });
const box = document.getElementById('screen');
term.open(box); term.element.translate = false;   // 终端里的内容不跟着界面语言换
// 补屏的时候不往回送：重放的内容里有程序当时问终端的话，终端会再答一遍，送回去就成了多打出来的字
let replaying = false;
// 按键、滚轮、终端的应答攒几毫秒一起送，上一批送到了再送下一批：原来一个键一个请求，滚轮一滚几十个请求挤在一起，又慢又可能乱序
const enc = new TextEncoder();
let queue = [], sending = false, timer = 0;
async function flush() {
  if (sending || !queue.length) return;
  sending = true;
  const total = queue.reduce((n, b) => n + b.length, 0), all = new Uint8Array(total); let at = 0;
  for (const b of queue) { all.set(b, at); at += b.length; }
  queue = [];
  try { await post('api/in', all); } catch { /* 服务在重启：这一批丢了，页面会重新接上 */ }
  sending = false;
  if (queue.length) flush();
}
const send = bytes => { if (replaying || !connected) return; queue.push(bytes); clearTimeout(timer); timer = setTimeout(flush, 4); };
// 另一个窗口（手机、电脑）把会话改成了它的大小：这边有人打字时再要回来
let stale = false;
term.onData(d => { if (stale) { stale = false; redraw = true; fit(); } send(enc.encode(d)); });
term.onBinary(d => send(Uint8Array.from(d, c => c.charCodeAt(0))));

// 这一栏多大，终端就开多少行、多少列：一个字的宽高从已经画出来的屏幕上量
// 不靠 requestAnimationFrame 排时间：窗口不在眼前（别的桌面、垫在底下）时它不跑，终端就一直停在默认的 80 列 24 行
let redraw = true, waiting = 0;
const soon = () => { clearTimeout(waiting); waiting = setTimeout(fit, 40); };
function fit() {
  const screen = box.querySelector('.xterm-screen');
  // 屏幕还没画出尺寸：过一会儿再量
  if (!screen || !screen.clientWidth || !box.clientWidth) { waiting = setTimeout(fit, 200); return; }
  const w = screen.clientWidth / term.cols, h = screen.clientHeight / term.rows, style = getComputedStyle(box);
  const cols = Math.max(20, Math.floor((box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 14) / w));
  const rows = Math.max(5, Math.floor((box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / h));
  if (cols === term.cols && rows === term.rows && !redraw) return;
  term.resize(cols, rows);
  post('api/resize', JSON.stringify({ cols, rows, redraw }));
  redraw = false;
}
new ResizeObserver(soon).observe(box);
// 点进这个终端、窗口回到眼前时，把这边的大小再报一次：别的窗口（手机、另一个页面）可能把会话改成了它的大小，
// 这边自己的大小没变就不会再报，终端就一直是那边的行数、底下空一截、占不满高度。大小一样时服务那边什么也不变。
const claim = () => { if (connected && term.cols && term.rows) post('api/resize', JSON.stringify({ cols: term.cols, rows: term.rows, redraw: false })).catch(() => {}); };
window.addEventListener('focus', claim);
box.addEventListener('pointerdown', claim);

// 接上会话：没有就开一个；断了（服务重启、会话结束）过一会儿重新接。每次重新接上，服务会把最近的屏幕内容再发一遍，所以先清屏。
// 断开到重新接上之间不往服务送任何东西，而且一断就先把终端复位：不然终端服务重启后，页面上的终端还开着旧 Claude 要的“鼠标上报”，
// 鼠标一动，位置码（64;35;28M）就会打进新开的会话，把命令搅乱。
let stream = null, joined = 0, connected = false;
// 盖在终端上的一层（断了自动恢复，恢复时显示“正在恢复”，恢复后就是原来那个）：
// 打开、断了重接的时候盖着，接上以后输出停了一会儿（Agent 把对话画完了）再揭开；起不来、Claude 应用里正聊着的时候盖着，给一个按钮。
const cover = document.getElementById('cover'), coverText = cover.querySelector('p'), coverBtn = cover.querySelector('button');
let settle = 0, longest = 0;
function veil(text, button, act) {
  clearTimeout(settle); clearTimeout(longest);
  coverText.textContent = text; cover.hidden = false; cover.classList.toggle('wait', !button && !!text);
  coverBtn.hidden = !button; coverBtn.textContent = button || ''; coverBtn.onclick = act || null;
}
// 输出停了 700 毫秒就揭开；一直在出字（Agent 正在干活）最多盖 8 秒
const lift = () => { cover.hidden = true; clearTimeout(settle); clearTimeout(longest); };
const quiet = () => { if (cover.hidden || !cover.classList.contains('wait') || !connected) return; clearTimeout(settle); settle = setTimeout(lift, 700); };
async function join(extra = {}) {
  stream?.close();
  if (connected || joined) { connected = false; term.reset(); }
  if (!extra.quiet) veil(joined ? '正在恢复' : '正在打开');
  let r;
  try { r = await post('api/open', JSON.stringify({ cols: term.cols, rows: term.rows, page: 'term', ...extra })); } catch { return setTimeout(join, 2000); }
  if (r.status === 503) return veil('没能恢复', '再试一次', () => join({ retry: true }));
  if (r.status === 409) { const j = await r.json().catch(() => ({})); if (j.chat) return location.replace(`chat${location.search}`); return j.busy ? veil('这段对话正在 Claude 应用里', '接过来', () => join({ take: true })) : veil('', ''); }
  if (!r.ok) return setTimeout(join, 2000);
  stream = new EventSource('api/out' + q);
  stream.onopen = () => { if (joined++) term.reset(); connected = true; redraw = true; soon(); quiet(); longest = setTimeout(lift, 8000); };
  const bytes = e => Uint8Array.from(atob(e.data), c => c.charCodeAt(0));
  stream.onmessage = e => { quiet(); term.write(bytes(e)); };
  stream.addEventListener('replay', e => { quiet(); replaying = true; term.write(bytes(e), () => { replaying = false; }); });
  stream.addEventListener('size', e => { const [c, r] = e.data.split(',').map(Number); stale = c !== term.cols || r !== term.rows; });
  stream.addEventListener('gone', () => { connected = false; stream.close(); setTimeout(join, 1200); });
  stream.onerror = () => { connected = false; stream.close(); setTimeout(join, 2000); };
}
join();

// 直接在终端里打字（Chrome 内核里豆包语音也能直接打进来）；按 Esc 打断 Agent，不另设停止键。
// 藏着的终端（中栏用的是对话）加载完不抢焦点
const hidden = () => { try { return !!window.frameElement?.hasAttribute('data-off'); } catch { return false; } };
if (!phone) { if (!hidden()) term.focus(); window.addEventListener('focus', () => { if (!hidden()) term.focus(); }); }

// 手机上（剪辑的手机版 m-edit，phone=1）：终端本身不好打字，底下放一个输入框（手机输入法的语音输入也打在这里）和一排常用键。
// 回车或「发送」整段送给 Agent（多行的按粘贴送）；框里没字时「发送」就是回车（选选项用）。
if (phone) {
  const KEYS = [['Esc', '\x1b', '停'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['回车', '\r']];
  const bar = document.createElement('form'); bar.className = 'say';
  const row = document.createElement('div'); row.className = 'keys';
  for (const [label, code, title] of KEYS) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (title) b.title = title;
    // 按下去不抢输入框的焦点（键盘不收起）
    b.onpointerdown = e => e.preventDefault();
    b.onclick = () => { if (stale) { stale = false; redraw = true; fit(); } send(enc.encode(code)); };
    row.append(b);
  }
  const text = document.createElement('textarea'); text.rows = 1; text.setAttribute('aria-label', '说'); text.enterKeyHint = 'send'; text.autocomplete = 'off';
  const go = document.createElement('button'); go.type = 'submit'; go.className = 'go'; go.textContent = '发送';
  go.onpointerdown = e => e.preventDefault();
  const line = document.createElement('div'); line.className = 'line'; line.append(text, go);
  bar.append(row, line);
  document.body.append(bar);
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 140)}px`; soon(); };
  text.addEventListener('input', grow);
  const submit = () => {
    if (stale) { stale = false; redraw = true; fit(); }
    if (replaying || !connected) return;   // 断着、在补屏：字留在框里，发不出去不清掉
    const said = text.value; text.value = ''; grow();
    if (!said.trim()) return send(enc.encode('\r'));
    send(enc.encode(said.includes('\n') ? `\x1b[200~${said}\x1b[201~` : said));
    // 字先到、隔一下再回车：一起到的话 Agent 会当成粘贴里的换行
    setTimeout(() => send(enc.encode('\r')), 120);
  };
  bar.onsubmit = e => { e.preventDefault(); submit(); };
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } });
  // 键盘弹出来时可见区域变小：终端跟着缩，输入框留在键盘上面
  window.visualViewport?.addEventListener('resize', () => { document.body.style.height = `${window.visualViewport.height}px`; soon(); });
}

// 贴图、拖文件进来：交给服务存进项目的 drafts/，服务把路径打进终端（命令行 Agent 不收附件，认路径）
const upload = files => { for (const f of files) if (/^image\/(png|jpeg|gif|webp)$|^application\/pdf$/.test(f.type)) post('api/file', f, f.type); };
// 截图贴进来时有的只在 items 里、files 是空的，两处都看
document.addEventListener('paste', e => {
  const cd = e.clipboardData; let files = [...(cd?.files || [])];
  if (!files.length) files = [...(cd?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (!files.length) return; e.preventDefault(); e.stopPropagation(); upload(files);
}, true);
box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drop'); });
box.addEventListener('dragleave', () => box.classList.remove('drop'));
box.addEventListener('drop', e => { e.preventDefault(); box.classList.remove('drop'); upload([...(e.dataTransfer?.files || [])]); term.focus(); });

// 右上角换成对话：记下这一条用对话，跳过去（对话里接着同一段）
document.getElementById('mode').onclick = async () => { await post('api/mode', JSON.stringify({ mode: 'chat' }), 'application/json').catch(() => {}); location.replace(`chat${location.search}`); };
