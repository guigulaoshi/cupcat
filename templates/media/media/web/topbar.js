// 顶栏：直播管理、发布记录、直播记录三个页面共用（各页在自己的脚本前面引它）。
// - 页面白色 / 深色：三个页面和手机版共用一份。在 Mac 应用里由应用记着——点了告诉应用，换页面、重开时应用在页面一开始就把
//   window.__cupcatTone 设好（mac/Studio.swift 的 tone），不会先闪一下另一种颜色；浏览器里记在 localStorage。设置弹窗（settings.js）调 setTone。
// - Tab 和 Tab 里的页两排切换（Tab 在顶栏，页在页面左栏最上面）：只在 Mac 应用里有，点了让应用换页面（应用的 shell 通道）。
//   页面在应用里开了就一直留着，换页只是把那一页叠到最上面（换页不卡），底下的照常运行；
//   换下去时应用叫 window.cupcatCovered()，换上来时叫 window.cupcatShown()，页面要在这两个时候做事就定义它们。
// - 嵌在 CatBox 里（自媒体项目右栏的页签）：不要齿轮。颜色、语言、存储、服务、Agent 归 CatBox 的「平台」管，自媒体自己的设置是右栏顶上的「设置」页签（地址带 #settings）
window.inCupcat = (() => {
  try {
    // 父页面是猫窝：这一套的主服务口和对外口（服务发这个脚本时写进 __catboxPorts，换了端口另装的一套或试用版认自己的）
    const ports = (window.__catboxPorts || [4500, 4502]).map(String);
    if ([...(location.ancestorOrigins || [])].some(o => ports.includes(/^https?:\/\/[^/]+:(\d+)$/.exec(o)?.[1]))) return true;
    return window.parent !== window && /^\/svc\/\d+\//.test(location.pathname);
  } catch { return false; }
})();
if (window.inCupcat) document.documentElement.dataset.cupcat = '1';
const appShell = window.webkit?.messageHandlers?.shell;
const TONE_KEY = 'cupcat-studio-mode';
const darkMQ = window.matchMedia?.('(prefers-color-scheme: dark)');

// 读取宿主的显式主题（同源 /svc/ 下可直接看父窗口 /theme.css 的 color-scheme，支持强制深色/浅色与跟随系统）
function hostTone() {
  if (window.__catboxTone === 'dark' || window.__catboxTone === 'light') return window.__catboxTone;
  if (window.__cupcatTone === 'dark' || window.__cupcatTone === 'light') return window.__cupcatTone;
  if (window.parent && window.parent !== window) {
    try {
      const cs = window.parent.getComputedStyle(window.parent.document.documentElement).colorScheme || '';
      if (cs === 'dark' || cs === 'light') return cs;
    } catch { /* 跨域 iframe 退回 prefers-color-scheme */ }
  }
  return '';
}
function savedTone() {
  if (window.inCupcat) return '';
  try {
    const v = localStorage.getItem(TONE_KEY) || localStorage.getItem('cupcat-studio-mode') || '';
    return v === 'dark' || v === 'light' ? v : '';
  } catch { return ''; }
}
const autoTone = () => hostTone() || savedTone() || (darkMQ?.matches ? 'dark' : 'light');

// 直播台、数据页等统一跟随宿主/系统深浅色；只有用户显式切换（tell=true）才写 localStorage，避免手机端被旧值锁死在浅色
let chosenTone = 'light';
function paintTone() {
  if (chosenTone === 'dark') document.documentElement.dataset.mode = 'dark'; else delete document.documentElement.dataset.mode;
}
function setTone(tone, tell = true) {
  chosenTone = tone === 'dark' ? 'dark' : 'light';
  if (window.__cupcatTone) window.__cupcatTone = chosenTone;   // 应用开页时给的值跟着换，系统深浅色一变不至于改回去
  paintTone();
  if (tell) {
    try { localStorage.setItem(TONE_KEY, chosenTone); } catch { /* 存不了就只管这一次 */ }
    appShell?.postMessage({ op: 'tone', tone: chosenTone });
  }
}
window.catboxTone = window.cupcatTone = tone => setTone(tone, false);
// CatBox 外壳跨域嵌着这一页（普通浏览器里打开 CatBox）：换深浅色时发 { catbox: 'tone' }，照着换
window.addEventListener('message', e => {
  const d = e.data;
  if (d?.catbox === 'tone' && (d.tone === 'dark' || d.tone === 'light')) { window.__catboxTone = d.tone; setTone(d.tone, false); }
});
// 设置里看的是选的颜色
window.cupcatChosenTone = () => chosenTone;
// 在别的页面的设置里换了颜色：这一页跟着变
window.addEventListener('storage', e => { if (!window.inCupcat && (e.key === TONE_KEY || e.key === 'cupcat-studio-mode') && e.newValue) { chosenTone = e.newValue === 'dark' ? 'dark' : 'light'; paintTone(); } });
darkMQ?.addEventListener?.('change', () => setTone(autoTone(), false));
try {
  new BroadcastChannel('catbox-theme').onmessage = () => setTimeout(() => setTone(autoTone(), false), 80);
} catch { /* 浏览器不支持 BroadcastChannel */ }
setTone(autoTone(), false);

// 一排切换按钮：选中的那个用 selectedAttr 标着，点别的就让应用换过去
function wireSwitch(id, selectedAttr) {
  const box = document.getElementById(id);
  if (!box) return;
  box.hidden = !appShell;
  box.addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]');
    if (!b) return;
    // 设置开着时点哪一格都先收起设置；点的就是这一页，收起就到了
    window.cupcatCloseSettings?.();
    window.cupcatCloseWarn?.();
    if (b.getAttribute(selectedAttr) !== 'true') appShell?.postMessage({ op: 'mode', mode: b.dataset.mode });
  });
}
// 顶栏里是三个 Tab（直播 / 剪辑 / 管理）；这一页所在的 Tab 里的几页（只有一页的不画）放在页面里：页面留了 #pageslot 就放那儿（左栏最上面），没留就跟在齿轮后面。清单由应用给（window.__cupcatTabs，app/tabs.mjs），
// 点 Tab 应用换到这个 Tab 上次看的那一页，点页就去那一页。浏览器里没有清单，两层都不显示。
(() => {
  const info = window.__cupcatTabs, box = document.getElementById('modes'), gear = document.getElementById('gear');
  const here = info?.tabs?.find(t => t.pages.some(p => p.id === info.page));
  if (!box || !here) return;
  const button = (mode, label, attr, on) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.mode = mode; b.textContent = label; b.setAttribute(attr, String(on)); if (attr === 'aria-selected') b.setAttribute('role', 'tab'); return b; };
  box.replaceChildren(...info.tabs.map(t => button(t.id, t.label, 'aria-selected', t === here)));
  if (here.pages.length < 2 || !gear) return;
  const sw = document.createElement('span');
  sw.id = 'pageswitch'; sw.className = 'pageswitch'; sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', here.label);
  sw.append(...here.pages.map(p => button(p.id, p.label, 'aria-pressed', p.id === info.page)));
  const slot = document.getElementById('pageslot');
  if (slot) { slot.hidden = false; slot.append(sw); } else gear.after(sw);
})();
wireSwitch('modes', 'aria-selected');
wireSwitch('pageswitch', 'aria-pressed');

// 齿轮那一格和文字标签一样高：量一格文字标签的高，交给 CSS 的 --tabh
(() => {
  const modes = document.getElementById('modes');
  if (!modes) return;
  const fit = () => { const b = modes.querySelector('button'); if (b?.offsetHeight) document.documentElement.style.setProperty('--tabh', `${b.offsetHeight}px`); };
  fit();
  document.fonts?.ready.then(fit);
  new ResizeObserver(fit).observe(modes);
})();

// 警告：读数出了问题（哪个平台登录失效了、授权失效了、连着读不到）时，齿轮右边亮一个警告；点开一张卡片，一条一条写出了什么事、该怎么做。
// 问题由服务汇总（/api/problems，见 accounts.mjs 的 problems）；没有问题时按钮不在。几页共用，一分钟问一次，数据页读完数当场再问（window.cupcatProblems）。
// 卡片开着时和设置一样叫应用把这一页盖到平台网页上面（shell 通道的 settings），关上再放回去。
(() => {
  const gear = document.getElementById('gear');
  if (!gear || !document.getElementById('modes')) return;
  const OPEN_KEY = 'cupcat-open-account';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = el('button', 'warn'); btn.id = 'warn'; btn.type = 'button'; btn.hidden = true; btn.title = '警告'; btn.setAttribute('aria-label', '警告'); btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.6 19.8h18.8z"/><path d="M12 10v4.6"/><path d="M12 17.3v.2"/></svg><b></b>';
  const panel = el('div', 'warnpanel'); panel.id = 'warnpanel'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', '警告');
  gear.after(btn); document.body.append(panel);
  let list = [], sig = '', sent = 0, seen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用

  function place() {
    const r = btn.getBoundingClientRect(), w = panel.offsetWidth;
    panel.style.top = `${Math.round(r.bottom + 8)}px`;
    panel.style.left = `${Math.round(Math.max(12, Math.min(r.left, innerWidth - w - 12)))}px`;
  }
  function close(quiet = false) {
    if (panel.hidden) return;
    panel.hidden = true; btn.setAttribute('aria-expanded', 'false');
    if (!quiet) appShell?.postMessage({ op: 'settings', open: false });
  }
  function open() {
    if (!list.length) return;
    window.cupcatCloseSettings?.();
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); place();
    appShell?.postMessage({ op: 'settings', open: true });
  }
  // 去这个平台的后台：在数据页就直接换标签；在别的页先记下要开哪个，再让应用换到数据页（数据页一直开着，听 storage 事件）
  function goAccount(p) {
    close();
    try { localStorage.setItem('cupcat-accounts-tab', p); localStorage.setItem(OPEN_KEY, `${p}|${Date.now()}`); } catch { /* 记不住就只换页 */ }
    if (window.cupcatAccountsTab) return window.cupcatAccountsTab(p);
    if (appShell) appShell.postMessage({ op: 'mode', mode: 'accounts' }); else location.href = '/accounts';
  }
  function paint() {
    btn.hidden = !list.length;
    btn.querySelector('b').textContent = list.length > 1 ? String(list.length) : '';
    if (!list.length) return close();
    panel.replaceChildren(...list.map(x => {
      const item = el('section', 'warnitem'); item.dataset.id = x.id;
      item.append(el('h3', '', x.title), el('p', '', x.what), el('p', 'fix', x.fix));
      if (x.url) { const u = el('code', '', x.url); u.dataset.notr = ''; item.append(u); }
      if (x.action === 'open') { const b = el('button', '', x.kind === 'login' ? '去登录' : '去看看'); b.type = 'button'; b.onclick = () => goAccount(x.platform); item.append(b); }
      const done = el('button', 'done', '已解决'); done.type = 'button';
      done.onclick = async () => {
        done.disabled = true;
        try { const r = await fetch('/api/problems/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ id: x.id, at: x.at || 0 }) }); if (!r.ok) throw new Error(); } catch { done.disabled = false; return; }
        seen = sent;   // 点之前问的那几次还带着这一条，晚到了不算
        list = list.filter(y => y.id !== x.id); sig = JSON.stringify(list); paint();
      };
      if (x.action === 'copy' && x.url) {
        const b = el('button', '', '复制地址'); b.type = 'button';
        b.onclick = async () => { try { await navigator.clipboard.writeText(x.url); b.textContent = '已复制'; setTimeout(() => { b.textContent = '复制地址'; }, 1500); } catch { /* 复制不了：地址就在上面，可以手选 */ } };
        item.append(b);
      }
      item.append(done);
      return item;
    }));
    if (!panel.hidden) place();
  }
  async function load() {
    const n = ++sent; let got = null;
    try { const r = await fetch('/api/problems'); if (r.ok) got = await r.json(); } catch { /* 服务在重启：照旧显示上一次的 */ }
    if (!got || n <= seen) return;
    seen = n;
    const next = Array.isArray(got.problems) ? got.problems : [], s = JSON.stringify(next);
    // 网站后台需要登录/重新授权属于项目设置问题，交给 CatBox 统一记入「设置」日志类型。
    if (window.inCupcat && window.parent !== window) {
      let told = [];
      try { told = JSON.parse(localStorage.getItem('catbox.reportedLoginProblems') || '[]'); } catch { /* 损坏时重新建立 */ }
      const keys = new Set(Array.isArray(told) ? told : []);
      for (const x of next) {
        if (!['login', 'auth'].includes(x?.kind)) continue;
        const key = `${x.id}:${x.at || 0}`;
        if (keys.has(key)) continue;
        keys.add(key);
        window.parent.postMessage({ catbox: 'log', level: 'settings', source: '自媒体账号', message: x.title || '平台登录需要处理', detail: `${x.what || ''}${x.fix ? ` 建议：${x.fix}` : ''}`.trim() }, '*');
      }
      try { localStorage.setItem('catbox.reportedLoginProblems', JSON.stringify([...keys].slice(-200))); } catch { /* 日志上报优先于本地去重 */ }
    }
    if (s === sig) return;
    sig = s; list = next; paint();
  }
  btn.onclick = () => (panel.hidden ? open() : close());
  // 点齿轮开设置：卡片收起，盖不盖在上面交给设置自己说
  gear.addEventListener('click', () => close(true), true);
  document.addEventListener('pointerdown', e => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });
  addEventListener('resize', () => { if (!panel.hidden) place(); });
  addEventListener('focus', load);
  window.cupcatProblems = load;
  window.cupcatCloseWarn = () => close();
  setInterval(load, 60e3);
  load();
})();
// 经平台转发打开时（地址是 /svc/<端口>/…）图片地址也要带上这一段
window.svcUrl = u => (u.startsWith('/svc/') ? '' : (/^\/svc\/\d+/.exec(location.pathname) || [''])[0]) + u;
