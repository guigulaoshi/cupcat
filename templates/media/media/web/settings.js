// 设置（顶栏里齿轮那一格）：不是弹窗，是整页，顶栏下面全是设置；各页都用。左边一栏分类，右边是这一类，分三段：
// - 通用：页面白色 / 深色（调各页自己的 setTone，几页共用一份）、语言中文 / English（lang.js）、备份；
// - 平台：开着哪几个平台，各平台的账号、主页、直播间（服务的 /api/platforms，存在主播资料里，见 platforms.mjs）；改了以后别的页重新加载，这一页关上设置时重新加载；
// - Agent：只有生图的（对话用哪个在对话页自己选）；改了点「切换」才存（POST /api/agents）；
// - 各 Tab 自己的：照服务的设置清单画（/api/prefs，各部分登记表的 prefs，见 common/prefs.mjs），从哪个 Tab 打开设置就先落在它那一段。
// 下面一条线，是不用调、拿来看的：
// - 规范：仓库里的技能和规范，点开看原文排好版的样子（服务的 /api/skills，见 skills.mjs；只读）；
// - 数据库：表、字段、只读查询；文件：下载的工具、模型、缓存，以及数据库和本地数据各占多少地方（服务的 /api/tools，见 tools.mjs）；
// - 日志：app_logs 表最近的；服务：这个服务和旁边几样在不在（/api/services）。
// 剪辑那一段下面接着列剪辑的功能各用什么做的（/vibecut/web/functions.js，跟剪辑页的设置是同一份）。
// 在 Mac 应用里，开着设置时页面要盖在平台网页、剪辑右栏这些框上面：告诉应用（shell 通道的 settings）。
function cupcatPanel() {
  const gear = document.getElementById('gear');
  if (!gear) return;
  const shell = window.webkit?.messageHandlers?.shell;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const api = (path, body) => fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  // 各 Tab 自己的设置（服务的设置清单）；Tab 的名字照应用给的清单（window.__cupcatTabs），浏览器里用默认的
  // 清单页面一加载就先取，打开设置时多半已经有了；prefsKnown：清单到了（或等不到了），左栏后半截可以画了；prefsTurn：只认最后一次取的或存的
  let prefList = [], prefsKnown = false, prefsTurn = 0;
  const TAB_NAMES = { live: '直播', edit: '剪辑', manage: '管理' };
  const tabName = id => window.__cupcatTabs?.tabs?.find(t => t.id === id)?.label || TAB_NAMES[id] || id;
  const hereTab = window.__cupcatTabs?.tabs?.find(t => t.pages.some(p => p.id === window.__cupcatTabs.page))?.id || '';
  const BACK = [['skills', '规范'], ['db', '数据库'], ['tools', '文件'], ['logs', '日志'], ['services', '服务']];
  // 在 CatBox 里：Agent、文件（存储）、服务归 CatBox 的「平台」，这里不列
  const SHARED = new Set(['agent', 'tools', 'services']);
  const sections = () => [['general', '通用'], ['platforms', '平台'], ['agent', 'Agent'], ...[...new Set(prefList.map(p => p.part))].map(id => [`tab:${id}`, tabName(id)]), ...BACK].filter(s => !(window.inCupcat && SHARED.has(s[0])));
  const knownTab = k => sections().some(s => s[0] === k) || k.startsWith('tab:');
  const TAB_KEY = 'cupcat-settings-tab';
  let tab = (() => { try { return localStorage.getItem(TAB_KEY) || ''; } catch { return ''; } })();
  if (!knownTab(tab)) tab = sections()[0][0];

  const pageBox = el('section', 'setpage');
  pageBox.hidden = true; pageBox.setAttribute('aria-label', '设置');
  const nav = el('nav', 'setnav'), body = el('div', 'setbody');
  pageBox.append(nav, body); document.body.append(pageBox);
  let data = { agents: [] }, asked = false, tools = null, toolsBusy = false;

  // 设置页从顶栏下沿开始
  const place = () => { const bar = document.querySelector('.bar, header'); pageBox.style.top = `${Math.round(bar ? bar.getBoundingClientRect().bottom : 0)}px`; };
  // 刷新以后回到原样：设置开着就还开着，停在原来那个标签，不跳回别的页；
  // 记在这一页的 sessionStorage，只管这一页的重新加载
  const OPEN_KEY = 'cupcat-settings-open';
  // 在 CatBox 里不记开没开：几个页签是同一个网站，记了会让别的页签也开着设置
  const remember = on => { if (window.inCupcat) return; try { if (on) sessionStorage.setItem(OPEN_KEY, '1'); else sessionStorage.removeItem(OPEN_KEY); } catch { /* 记不住就算了 */ } };
  // restore：刷新以后照原样开回来，停在原来那一段，不跳到这个 Tab 那一段
  async function open(section, restore = false) {
    // 没点名哪一段：这个 Tab 有自己的设置就先落在它那一段
    const want = section || (!restore && prefList.some(p => p.part === hereTab) ? `tab:${hereTab}` : '');
    if (want && knownTab(want)) { tab = want; try { localStorage.setItem(TAB_KEY, tab); } catch { /* 记不住就算了 */ } }
    remember(true); touched = false;
    place();
    pageBox.hidden = false; gear.setAttribute('aria-expanded', 'true'); document.documentElement.classList.add('setting');
    shell?.postMessage({ op: 'settings', open: true });
    draw();
    loadPrefs(!section && !restore);
    if (!prefsKnown) setTimeout(() => { if (!prefsKnown) { prefsKnown = true; drawNav(); } }, 3000);   // 清单一直不来也不耽误看日志、服务这几类
    const was = pending, got = await api(Object.keys(was).length ? '/api/agents/preview' : '/api/agents', ...(Object.keys(was).length ? [was] : [])).catch(() => data);
    if (pending === was) data = got;   // 等的工夫里改了选的（或存过了）：这份是改之前的，不拿它盖掉
    asked = true;
    draw();
  }
  function close() {
    if (pageBox.hidden) return;
    pageBox.hidden = true; gear.setAttribute('aria-expanded', 'false'); document.documentElement.classList.remove('setting'); remember(false);
    shell?.postMessage({ op: 'settings', open: false });
    if (platformsChanged) location.reload();
  }
  // 设置的清单：画「各 Tab 自己的」那几段；land：刚打开、没点名哪一段时，拿到清单再落到这个 Tab 那一段
  // ahead：设置还没打开，先取着；没取到不算数，打开时再取
  async function loadPrefs(land, ahead) {
    const turn = ++prefsTurn, d = await api('/api/prefs').catch(() => null);
    if (turn !== prefsTurn) return;
    if (!d?.list) { if (!ahead && !prefsKnown) { prefsKnown = true; drawNav(); } return; }
    prefList = d.list; prefsKnown = true;
    if (land && prefList.some(p => p.part === hereTab) && tab !== `tab:${hereTab}` && !pageBox.hidden && !touched) { tab = `tab:${hereTab}`; try { localStorage.setItem(TAB_KEY, tab); } catch { /* 记不住就算了 */ } }
    if (!sections().some(s => s[0] === tab)) tab = 'general';
    if (!pageBox.hidden) draw();
  }
  let touched = false;
  gear.onclick = () => (pageBox.hidden ? open() : close());
  // CatBox 的「设置」页签（#settings）就是这一页的设置，不关
  const pinned = window.inCupcat && location.hash === '#settings';
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pageBox.hidden && !pinned) close(); });
  addEventListener('resize', () => { if (!pageBox.hidden) place(); });
  window.cupcatOpenSettings = open;
  // 换了语言（这一页或别的页）：设置开着就重画，选中格跟着走
  addEventListener('cupcatlang', () => { if (!pageBox.hidden) draw(); });
  {
    window.cupcatCloseSettings = close;
    // 页面刚加载（比如改了平台重新加载）：告诉应用设置是关着的，别让它一直把这页压在最上面
    const wasOpen = !window.inCupcat && (() => { try { return sessionStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } })();
    // 等这个脚本全部跑完再开（下面的 agent()、toolList() 用到的变量要先有）
    if (location.hash === '#settings' || wasOpen) setTimeout(() => open(undefined, wasOpen)); else { shell?.postMessage({ op: 'settings', open: false }); loadPrefs(false, true); }
  }
  // 顶栏最右边一个刷新按钮（不是人人都知道 ⌘R）：只重新加载这一页，设置、选的标签都留着
  const refresh = el('button', 'gear refresh'); refresh.type = 'button'; refresh.title = '刷新'; refresh.setAttribute('aria-label', '刷新');
  refresh.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  refresh.onclick = () => { refresh.classList.add('spin'); location.reload(); };
  (gear.closest('.bar, header') || gear.parentElement).append(refresh);

  // Agent 页的改动先攒着，点「切换」才存：
  // 攒着的时候照改动算出来的样子给看（/api/agents/preview），保存走 /api/agents
  let saved = null, pending = {}, saving = '', saveNote = '';
  const merge = (a, b) => { const out = { ...a }; for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && ['imageTune', 'imageOverrides'].includes(k) ? { ...(a[k] || {}), ...v } : v; return out; };
  const save = async patch => { pending = merge(pending, patch); saveNote = ''; saved ||= data; data = await api('/api/agents/preview', pending).catch(() => data); draw(); };
  async function commit() {
    if (saving || !Object.keys(pending).length) return;
    saving = '切换中…'; draw();
    const sent = pending;
    const r = await api('/api/agents', sent).catch(e => ({ error: '没连上' }));
    saving = '';
    if (r.error) saveNote = r.error;
    else if (pending === sent) { data = r; saved = null; pending = {}; }
    else {
      // 存的工夫里又改了别的：这些还没存，留着
      data = r; saved = r; const rest = pending; pending = {};
      for (const [k, v] of Object.entries(rest)) if (JSON.stringify(v) !== JSON.stringify(sent[k])) pending[k] = v;
      if (Object.keys(pending).length) data = await api('/api/agents/preview', pending).catch(() => r); else saved = null;
    }
    draw();
  }
  const seg = (items, on, pick) => { const box = el('div', 'setseg'); for (const [k, text] of items) { const b = el('button', '', text); b.type = 'button'; b.setAttribute('aria-pressed', String(k === on)); b.onclick = () => pick(k); box.append(b); } return box; };
  // 点了没存上：写一句，不当没发生
  const failNote = (text = '没存上') => { const p = el('p', 'tryerr', text); p.setAttribute('role', 'alert'); return p; };
  const row = (label, ...right) => { const r = el('div', 'setrow'); r.append(el('span', 'setlabel', label), ...right); return r; };
  // 这一页的东西还在读：转一个蜂蜜色的圈（/loading.css）；inline 是一行值的位置上的小圈。读失败写「没连上」，不画成「没有」
  // 参数 true 是一行里的小圈，'cb-pane' 是右边这一栏都在等
  const loading = kind => { const d = el(kind === true ? 'span' : 'div', kind === true ? 'cb-loading inline' : `cb-loading ${kind || ''}`.trim()); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };

  // 设置左栏分三段：通用的三样，一条线，各 Tab 自己的，一条线，拿来看的（规范、数据库……）。
  // 各 Tab 自己的有几栏要等清单：没到之前只画通用的三样、下面转圈，到了后两段一次画齐，画出来的按钮不再挪位置
  const navWait = el('div', 'navwait'); navWait.append(loading(true));
  function drawNav() {
    const all = sections(), group = k => (k.startsWith('tab:') ? 1 : BACK.some(x => x[0] === k) ? 2 : 0);
    const list = prefsKnown ? all : all.filter(s => !group(s[0]));
    nav.replaceChildren(...list.flatMap(([k, name], i) => {
      const b = el('button', '', name); b.type = 'button'; b.setAttribute('aria-current', String(k === tab));
      b.onclick = () => { touched = true; tab = k; try { localStorage.setItem(TAB_KEY, k); } catch { /* 记不住就算了 */ } draw(); };
      return i && group(k) !== group(list[i - 1][0]) ? [el('hr', 'setsep'), b] : [b];
    }), ...(prefsKnown ? [] : [navWait]));
  }
  function draw() {
    drawNav();
    const title = el('h2', '', sections().find(s => s[0] === tab)?.[1] || '');
    // 工具：一共多大写在标题后面
    if (tab === 'tools' && tools) title.append(el('span', 'h2sum', size((tools.groups || []).reduce((n, g) => n + g.items.reduce((m, i) => m + i.size, 0), 0))));
    if (tab !== 'platforms') { platsTried = false; if (plats === false) plats = null; }
    const parts = tab === 'general' ? general() : tab === 'platforms' ? platformList() : tab === 'agent' ? agent() : tab.startsWith('tab:') ? prefRows(tab.slice(4)) : tab === 'skills' ? skillList() : tab === 'db' ? dbPage() : tab === 'logs' ? logList() : tab === 'services' ? serviceList() : toolList();
    body.replaceChildren(title, ...parts);
  }

  function general() {
    const tone = window.cupcatChosenTone?.() || (document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light');
    const rows = [];
    // 颜色、语言、其他设备：在 CatBox 里归 CatBox 的「平台」设置，这里只在单独打开时有
    if (!window.inCupcat) rows.push(row('页面颜色', seg([['light', '白色'], ['dark', '深色']], tone, k => { window.setTone?.(k); draw(); })));
    // 语言：中文 / English（web/lang.js；当场换，不重新加载，设置页留着）
    if (window.cupcatSetLang && !window.inCupcat) rows.push(row('语言', seg([['zh', '中文'], ['en', 'English']], window.cupcatLang(), k => window.cupcatSetLang(k))));
    rows.push(...backupRows(), ...lanRows(), ...(window.inCupcat ? [] : deviceRows()));
    return rows;
  }
  // 局域网入口（https 4322）：默认关；要用手机剪辑、平板、配对的设备从局域网连进来时打开（/api/lan）。在 CatBox 里手机经 CatBox 连进来，一般用不着
  let lanState = null, lanFailed = '';
  let lanAsk = null;
  const loadLan = () => lanAsk ||= api('/api/lan').then(d => { lanState = d && !d.error ? d : false; if (tab === 'general') draw(); }).catch(() => { lanState = false; if (tab === 'general') draw(); }).finally(() => { lanAsk = null; });
  function lanRows() {
    if (lanState === false) return [row('局域网入口', el('span', 'setval', '没连上'))];
    if (lanState?.can === false) return [];
    if (!lanState) { void loadLan(); return [row('局域网入口', loading(true))]; }
    return [row('局域网入口', seg([['off', '关'], ['on', '开']], lanState.on ? 'on' : 'off', async v => {
      const d = await api('/api/lan', { on: v === 'on' }).catch(() => null);
      lanFailed = !d ? '没存上' : d.error || '';
      if (d && !d.error) lanState = d;
      draw();
    })), ...(lanFailed ? [failNote(lanFailed)] : [])];
  }
  // 其他设备：经 Tailscale 或局域网连进来的手机、平板、别的电脑（platform/devices.mjs），权限和本机一样。「配对」给一个十分钟内有效、用一次就作废的地址；只在本机管
  let devs = null, pairLinks = [], devFailed = '';
  let devAsk = null;
  const loadDevs = () => devAsk ||= api('/api/devices').then(d => { devs = Array.isArray(d.devices) ? d.devices : false; if (tab === 'general') draw(); }).catch(() => { devs = false; if (tab === 'general') draw(); }).finally(() => { devAsk = null; });
  function deviceRows() {
    if (devs === false) return [row('其他设备', el('span', 'setval', '没连上'))];
    if (!devs) { void loadDevs(); return [row('其他设备', loading(true))]; }
    const btn = (text, run) => { const b = el('button', '', text); b.type = 'button'; b.onclick = run; const t = el('div', 'atools'); t.append(b); return t; };
    const rows = [row('其他设备', el('span', 'setval', devs.length ? `${devs.length} 台` : '没有'), btn('配对', async () => { const r = await api('/api/devices/pair', {}).catch(() => null); devFailed = r?.links ? '' : '没连上'; pairLinks = r?.links || []; lanState = null; draw(); }))];
    if (pairLinks.length) rows.push(row('配对地址', el('span', 'setval setlinks', pairLinks.join('\n'))));
    for (const d of devs) rows.push(row(d.name, el('span', 'setval', `${when(d.at)} 配对`), btn('移除', async () => { const r = await api('/api/devices/remove', { id: d.id }).catch(() => null); devFailed = !r || r.error ? '没移除掉' : ''; devs = null; draw(); })));
    if (devFailed) rows.push(failNote(devFailed));
    return rows;
  }
  // 备份：自媒体数据库和对话资料随 CatBox 每小时快照走，这里不另备；视频原片归档时传 Google Photos，要连上谷歌
  let backup = null, backupBusy = '';
  let backupAsk = null;
  const loadBackup = () => backupAsk ||= api('/api/backup').then(d => { backup = d; }).catch(() => { backup = { failed: true }; }).finally(() => { backupAsk = null; if (tab === 'general') draw(); });
  const when = at => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  function backupRows() {
    if (!backup) { void loadBackup(); return [row('Google Photos', loading(true))]; }
    if (backup.failed) { backup = null; return [row('Google Photos', el('span', 'setval', '没连上'))]; }
    const d = backup.auth || {}, linked = d.authorized && !d.error;
    const connect = el('button', '', backupBusy === 'connect' ? '去浏览器里授权' : linked && d.photos ? '重新连接' : '连接 Google'); connect.type = 'button';
    connect.onclick = async () => { backupBusy = 'connect'; draw(); const r = await api('/api/backup/connect', {}).catch(() => null); if (!r?.ok) { backupBusy = 'fail'; draw(); } };
    const tools = (...b) => { const t = el('div', 'atools'); t.append(...b); return t; };
    return [
      row('Google Photos', el('span', 'setval', backupBusy === 'fail' ? '没连上' : !d.client ? '没有谷歌应用凭据' : linked && d.photos ? '已连接' : linked ? '没连接' : d.error || '没连接'), tools(connect)),
      row('数据库和资料', el('span', 'setval', backup.standalone ? '只在本机，请自己备份' : '随 CatBox 每小时快照')),
    ];
  }
  // 从浏览器授权回来：再看一眼连上没有
  addEventListener('focus', () => { if (backupBusy === 'connect') { backupBusy = ''; void loadBackup(); } });
  // 平台：一个平台一块。上面一行是标志、名字和直播、发布两个开关（这个平台做不了的那样不放开关）；
  // 下面是账号：显示名、账号、编号、主页，能直播的还有直播间地址。改完离开这一格就存（/api/platforms 的 accounts、rooms），存不进去的那一格标红
  // platsAsking：正在读；platsTried：进这一页后读过一回了（读完还是没有全量清单的，不再一遍遍重读，离开再进来再读）
  let plats = window.CUPCAT_PLATFORMS || null, platformsChanged = false, biliOpen = null, biliOpenBusy = false, platsAsking = false, platsTried = false;
  const loadBiliOpen = () => api('/api/bili-open').then(d => { biliOpen = d; if (tab === 'platforms') draw(); }).catch(() => { biliOpen = false; });
  // 开关点了当场照改后的样子画，下一次点接着这份改；存的排队一个个发，发完照服务里的画；没存上的写在表头上面
  let sending = Promise.resolve(), sends = 0, platsFailed = false, sure = null;   // sure：服务里确实存着的样子
  const store = patch => {
    sure ||= plats;
    plats = { ...plats, ...patch, liveMode: { ...plats.liveMode, ...patch.liveMode } }; platsFailed = false;
    const mine = ++sends;
    draw();
    return (sending = sending.then(async () => {
      let now = await api('/api/platforms', patch).catch(() => null);
      if (now?.all) { platformsChanged = true; try { localStorage.setItem('cupcat-platforms', String(Date.now())); } catch { /* 别的页就等下次打开 */ } }
      else { platsFailed = true; now = await api('/api/platforms').catch(() => null); }
      if (now?.all) sure = now;
      if (mine === sends) { plats = sure; sure = null; draw(); }
    }));
  };
  const FIELDS = [['name', '显示名'], ['handle', '账号'], ['uid', '编号']];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };
  const PLAT_BADGES = {
    weibo: { bg: '#e6162d', shapes: [
      ['ellipse', { cx: 11, cy: 14.5, rx: 6.2, ry: 4.3, fill: '#fff' }],
      ['circle', { cx: 10.6, cy: 14.8, r: 2.1, fill: '#e6162d' }],
      ['circle', { cx: 9.9, cy: 14.2, r: 0.75, fill: '#fff' }],
      ['path', { d: 'M14.2 8.2a4.6 4.6 0 0 1 4.2 4.2M14.2 5.4a7.4 7.4 0 0 1 6.8 6.8', fill: 'none', stroke: '#fff', 'stroke-width': 1.7, 'stroke-linecap': 'round' }],
    ] },
    x: { bg: '#14171a', ring: true, shapes: [
      ['path', { d: 'M6.2 6h3.3l3.1 4.4L16.5 6h2l-4.9 5.6L19 18h-3.3l-3.4-4.8L8 18H6l5.2-6L6.2 6z', fill: '#fff' }],
    ] },
    reddit: { bg: '#ff4500', shapes: [
      ['circle', { cx: 7.4, cy: 11.4, r: 1.7, fill: '#fff' }],
      ['circle', { cx: 16.6, cy: 11.4, r: 1.7, fill: '#fff' }],
      ['ellipse', { cx: 12, cy: 14, rx: 5.6, ry: 4.3, fill: '#fff' }],
      ['path', { d: 'M12 9.8l1.2-3.6 3.1.8', fill: 'none', stroke: '#fff', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }],
      ['circle', { cx: 16.8, cy: 7.1, r: 1.3, fill: '#fff' }],
      ['circle', { cx: 10, cy: 13.6, r: 1, fill: '#ff4500' }],
      ['circle', { cx: 14, cy: 13.6, r: 1, fill: '#ff4500' }],
      ['path', { d: 'M9.8 16.1c.7.6 1.4.8 2.2.8s1.5-.2 2.2-.8', fill: 'none', stroke: '#ff4500', 'stroke-width': 1.2, 'stroke-linecap': 'round' }],
    ] },
    itchio: { bg: '#fa5c5c', shapes: [
      ['path', { d: 'M6.2 9.6c0-1.4 1.1-2.4 2.5-2.4h6.6c1.4 0 2.5 1 2.5 2.4l.7 4.7c.2 1.4-.8 2.5-2.1 2.5-.8 0-1.5-.4-1.9-1.1l-.7-1.1h-3.6l-.7 1.1c-.4.7-1.1 1.1-1.9 1.1-1.3 0-2.3-1.1-2.1-2.5l.7-4.7z', fill: '#fff' }],
      ['path', { d: 'M9.4 10.2v2.8M8 11.6h2.8', stroke: '#fa5c5c', 'stroke-width': 1.4, 'stroke-linecap': 'round' }],
      ['circle', { cx: 15.2, cy: 10.9, r: 0.9, fill: '#fa5c5c' }],
      ['circle', { cx: 13.9, cy: 12.4, r: 0.9, fill: '#fa5c5c' }],
    ] },
    github: { bg: '#24292f', ring: true, shapes: [
      ['path', { d: 'M12 5.4a6.7 6.7 0 0 0-2.1 13.1c.3.1.5-.1.5-.3v-1.2c-1.9.4-2.3-.8-2.3-.8-.3-.8-.8-1-.8-1-.6-.4 0-.4 0-.4.7 0 1 .7 1 .7.6 1.1 1.6.8 2 .6.1-.4.2-.8.4-.9-1.5-.2-3.1-.8-3.1-3.4 0-.8.3-1.4.7-1.9-.1-.2-.3-.9.1-1.8 0 0 .6-.2 1.9.7a6.4 6.4 0 0 1 3.4 0c1.3-.9 1.9-.7 1.9-.7.4.9.1 1.6.1 1.8.4.5.7 1.1.7 1.9 0 2.6-1.6 3.2-3.1 3.4.2.2.5.6.5 1.3v1.9c0 .2.1.4.5.3A6.7 6.7 0 0 0 12 5.4z', fill: '#fff' }],
    ] },
    hackernews: { bg: '#ff6600', shapes: [
      ['path', { d: 'M7.2 6.5h2.5l2.3 4.8 2.3-4.8h2.5l-3.7 7v4h-2.2v-4l-3.7-7z', fill: '#fff' }],
    ] },
  };
  const platBadge = p => {
    const spec = PLAT_BADGES[p.id];
    const svg = svgEl('svg', { class: 'platbadge', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.append(svgEl('rect', { x: 0.5, y: 0.5, width: 23, height: 23, rx: 5.5, fill: spec?.bg || '#6b7280', ...(spec?.ring ? { stroke: 'rgba(255,255,255,0.18)', 'stroke-width': 1 } : {}) }));
    if (spec) for (const [tag, attrs] of spec.shapes) svg.append(svgEl(tag, attrs));
    else {
      const t = svgEl('text', { x: 12, y: 16.5, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 700, 'font-family': '-apple-system, sans-serif', translate: 'no' });
      t.textContent = (p.en || p.name || p.id || '?').slice(0, 1).toUpperCase();
      svg.append(t);
    }
    return svg;
  };
  function platformList() {
    if (!plats?.all) {
      // 还没读到平台清单：转圈；读失败写「没连上」，下次进这一页再读
      if (plats === false) return [el('div', 'cb-fail', '没连上')];
      const first = !plats?.known;
      if (!platsAsking && !platsTried) {
        platsAsking = true; platsTried = true;
        api('/api/platforms').then(d => { plats = d?.all ? d : first ? false : plats; }).catch(() => { if (first) plats = false; }).finally(() => { platsAsking = false; if (tab === 'platforms') draw(); });
      }
      if (first) return [loading('cb-pane')];
    }
    const head = el('div', 'setrow platrow plathead');
    head.append(el('span', 'platname'), el('span', 'platcol platlive', '直播'), el('span', 'platcol', '发布'));
    const out = [...(platsFailed ? [failNote()] : []), head];
    // 平台账号信息只读展示，不手工输入
    const ro = (value, wide = false) => {
      const s = el('span', wide ? 'setval platwide' : 'setval', value || '—');
      return s;
    };
    for (const p of plats?.all || plats?.known || []) {
      const name = el('span', 'platname');
      let img = platBadge(p);
      if (p.logo) { img = el('img'); img.src = `/logo/${p.id}.png`; img.alt = ''; img.onerror = () => img.replaceWith(platBadge(p)); }
      name.append(img, el('b', '', p.name));
      const r = el('div', 'setrow platrow'); r.append(name);
      // 直播这一格三选一：关、虚拟摄像头（OBS 虚拟摄像头进平台的直播伴侣，那边推、这边读评论）、推流码（贴码由这边推）
      const live = el('span', 'platcol platlive');
      if (p.live) live.append(seg([['off', '关'], ['cam', '虚拟摄像头'], ['key', '推流码']], plats.live.includes(p.id) ? plats.liveMode?.[p.id] || 'key' : 'off', k => {
        const on = plats.live.filter(x => x !== p.id);
        void store(k === 'off' ? { live: on } : { live: [...on, p.id], liveMode: { [p.id]: k } });
      }));
      const pub = el('span', 'platcol');
      if (p.publish) pub.append(seg([['on', '开'], ['off', '关']], plats.publish.includes(p.id) ? 'on' : 'off', k => void store({ publish: k === 'on' ? [...plats.publish, p.id] : plats.publish.filter(x => x !== p.id) })));
      r.append(live, pub);
      const a = plats?.accounts?.[p.id] || {}, grid = el('div', 'platfields');
      for (const [k, label] of FIELDS) grid.append(el('span', 'platlabel', label), ro(a[k]));
      grid.append(el('span', 'platlabel', '主页'), ro(a.home, true));
      if (p.live) grid.append(el('span', 'platlabel', '直播间'), ro(plats?.rooms?.[p.id], true));
      const block = el('div', 'platblock'); block.append(r, grid);
      if (p.id === 'bilibili') {
        if (biliOpen === null) void loadBiliOpen();
        if (biliOpen) {
          const connected = biliOpen.state === 'connected' || biliOpen.state === 'connecting';
          const st = biliOpen.state === 'connected' ? `已连接${biliOpen.roomId ? `（${biliOpen.roomId}）` : ''}` : biliOpen.state === 'connecting' ? '正在连接…' : biliOpen.error || (biliOpen.configured ? '未连接' : biliOpen.hasKey ? '已有密钥，未连接' : '未配置密钥');
          const tools = el('div', 'atools');
          if (biliOpen.configured || connected) {
            const btn = el('button', '', biliOpenBusy ? '处理中…' : connected ? '断开' : '连接'); btn.type = 'button'; btn.disabled = biliOpenBusy;
            btn.onclick = async () => {
              biliOpenBusy = true; draw();
              const d = await api('/api/bili-open', { op: connected ? 'stop' : 'start' }).catch(e => ({ ...biliOpen, state: 'error', error: '没连上' }));
              biliOpenBusy = false; biliOpen = d; draw();
            };
            tools.append(btn);
          }
          block.append(row('弹幕长连', el('span', 'setval', st), tools));
        }
      }
      out.push(block);
    }
    return out;
  }
  // 别的页改了平台：这一页重新加载；直播台在直播时不动，下次打开再换
  addEventListener('storage', async e => {
    if (e.key !== 'cupcat-platforms') return;
    if (location.pathname === '/studio') { const live = await fetch('/api/live').then(r => r.json()).then(d => d.live, () => true); if (live) return; }
    location.reload();
  });
  // Agent：一个下拉列表选用哪个；选了哪个，下面就是它的模型、强度、命令（命令可以改，改完点「试一下」）；列表最后一项是加一个新的
  let adding = false;
  // 生图一块：一行下拉——产品、模型强度，下面是这一个的指令；产品里可以加新的（part 也能画对话那块，现在不画）
  function agent() {
    if (!data.imageAgents) return [asked ? failNote('没连上') : loading('cb-pane')];   // 还没读到：先转圈，不画一个空的下拉框
    const go = el('button', 'agentsave', saving || '切换'); go.type = 'button';
    go.disabled = !!saving || !Object.keys(pending).length;
    go.onclick = commit;
    const foot = el('div', 'agentfoot'); foot.append(go);
    if (saveNote) foot.append(el('span', 'tryerr', saveNote));
    // 对话用哪个不在这里选：每段对话在对话页自己选
    return [...part(), foot];
  }
  function part() {
    const list = (data.imageAgents || []).map(id => data.agents.find(x => x.id === id)).filter(Boolean);
    const a = list.find(x => x.id === data.image);
    const pick = el('select', 'setselect'); pick.setAttribute('aria-label', '生图用的产品');
    // 生图默认跟对话用同一家（对话那家不会生图就是 Codex）
    const same = el('option', '', `跟对话一样（${a?.name || ''}）`); same.value = 'same'; same.selected = !adding && data.imageSame !== false; pick.append(same);
    for (const x of list) { const o = el('option', '', x.builtin ? x.name : `${x.name}（自己加的）`); o.value = x.id; o.selected = !adding && x.id === a?.id && data.imageSame === false; pick.append(o); }
    const addOpt = el('option', '', '加一个新的 Agent…'); addOpt.value = '__add'; addOpt.selected = adding; pick.append(addOpt);
    pick.onchange = () => { adding = pick.value === '__add'; if (adding) draw(); else save({ image: pick.value }); };
    const models = a && data.imageModels?.[a.id];
    const now = (a && data.imageTune?.[a.id]) || {}, put = patch => save({ imageTune: { [a.id]: { ...now, ...patch } } });
    let model, effort;
    if (!models || adding) {
      model = el('input', 'setinput'); model.value = now.model || ''; model.placeholder = '默认'; model.spellcheck = false; model.disabled = adding;
      model.setAttribute('aria-label', '生图的模型');
      model.onchange = () => put({ model: model.value.trim() });
      effort = el('select', 'setselect'); effort.setAttribute('aria-label', '生图的强度'); effort.disabled = true;
      const o = el('option', '', '默认'); o.value = ''; effort.append(o);
    }
    const three = el('div', 'agentrow'); three.append(el('h3', 'agenthead', '生图'), pick, ...(model ? [model, effort] : [imageTuneBox(a, models, now, put)]));
    const box = el('section', 'agentpart agent-image'); box.append(three, adding ? addForm() : command(a));
    return [box];
  }
  // 生图的模型强度：一个下拉。最好的那个模型（清单第一个）分高、中，别的只有高；默认最好的那个、高
  function imageTuneBox(a, models, now, put) {
    const box = el('select', 'setselect'); box.setAttribute('aria-label', '生图的模型和强度');
    const top = models[0], model = now.model || top, effort = model === top && now.effort === 'medium' ? 'medium' : 'high';
    const opts = [[top, 'high', `${top} · 高`], [top, 'medium', `${top} · 中`], ...models.slice(1).map(m => [m, 'high', m])];
    if (!models.includes(model)) opts.push([model, 'high', model]);
    for (const [m, e, text] of opts) { const o = el('option', '', text); o.value = `${m}|${e}`; o.selected = m === model && e === effort; box.append(o); }
    box.onchange = () => { const [m, e] = box.value.split('|'); put({ model: m, effort: e }); };
    return box;
  }
  // 这一个的指令：改了就存；试一下；内置的能恢复默认，自己加的能删
  function command(a) {
    const box = el('div', 'agentbox');
    if (!a) return box;
    const own = !a.builtin ? a : { ...a, ...(data.imageCommands?.[a.id] || {}) };
    const cmd = el('textarea', 'cmd'); cmd.value = own.command; cmd.rows = 2; cmd.spellcheck = false; cmd.setAttribute('aria-label', '生图的指令');
    cmd.onchange = () => a.builtin ? save({ imageOverrides: { [a.id]: cmd.value.trim() } }) : save({ custom: data.agents.filter(x => !x.builtin).map(x => x.id === a.id ? { ...x, command: cmd.value.trim() } : x) });
    const acts = el('div', 'atools'), test = el('button', '', '试一下'); test.type = 'button';
    test.onclick = () => tryDialog(a, cmd.value.trim());
    acts.append(test);
    if (a.builtin && own.command !== own.defaultCommand) { const back = el('button', '', '恢复默认'); back.type = 'button'; back.onclick = () => save({ imageOverrides: { [a.id]: null } }); acts.append(back); }
    if (!a.builtin) { const del = el('button', '', '删掉这个 Agent'); del.type = 'button'; del.onclick = () => save({ custom: data.agents.filter(x => !x.builtin && x.id !== a.id) }); acts.append(del); }
    box.append(cmd, acts);
    return box;
  }
  // 试一下：弹出对话框，上面写提示词，下面是返回的字或生成的图片
  function tryDialog(a, command) {
    const store = 'cupcat-try-image';
    const dlg = el('dialog', 'trydlg'), head = el('div', 'tryhead'), close = el('button', 'tryclose', '×');
    close.type = 'button'; close.setAttribute('aria-label', '关闭'); close.onclick = () => dlg.close();
    head.append(el('h3', '', `生图 · ${a.name}`), close);
    const box = el('textarea', 'tryprompt'); box.rows = 4; box.setAttribute('aria-label', '提示词');
    try { box.value = localStorage.getItem(store) || ''; } catch { /* 没记下就空着 */ }
    const go = el('button', 'trygo', '发送'); go.type = 'button';
    const stat = el('span', 'trystat'), bar = el('div', 'trybar'); bar.append(go, stat);
    const out = el('div', 'tryout');
    let timer = 0;
    const send = async () => {
      const prompt = box.value.trim(); if (!prompt || go.disabled) return;
      try { localStorage.setItem(store, prompt); } catch { /* 记不住就算了 */ }
      go.disabled = true; out.replaceChildren(); const t0 = Date.now();
      stat.textContent = '0 秒'; timer = setInterval(() => { stat.textContent = `${Math.round((Date.now() - t0) / 1000)} 秒`; }, 1000);
      const r = await api('/api/agents/try', { kind: 'image', id: a.id, command, prompt }).catch(e => ({ error: '没连上' }));
      clearInterval(timer); go.disabled = false;
      stat.textContent = `${Math.round((r.ms ?? Date.now() - t0) / 1000)} 秒`;
      if (r.error) out.append(el('p', 'tryerr', r.error));
      for (const img of r.images || []) { const i = el('img', 'tryimg'); i.src = img.src; i.alt = img.name; out.append(i); }
      if (r.reply && !(r.images || []).length) out.append(el('pre', 'tryreply', r.reply));
    };
    go.onclick = send;
    box.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } };
    dlg.onclose = () => { clearInterval(timer); dlg.remove(); };
    dlg.append(head, box, bar, out);
    document.body.append(dlg); dlg.showModal(); box.focus();
  }
  // 加一个新的：名字、指令，加上以后这一块就用它
  function addForm() {
    const add = el('form', 'agentbox addagent'), name = el('input'), cmd = el('textarea', 'cmd'), go = el('button', '', '加上并用它'), cancel = el('button', '', '算了');
    name.placeholder = '名字'; name.required = true; name.maxLength = 30; cmd.placeholder = 'my-agent --print {prompt}'; cmd.required = true; cmd.rows = 2; go.type = 'submit'; cancel.type = 'button';
    name.setAttribute('aria-label', '名字'); cmd.setAttribute('aria-label', '指令');
    cancel.onclick = () => { adding = false; draw(); };
    const acts = el('div', 'atools'); acts.append(go, cancel);
    add.append(name, cmd, acts);
    add.onsubmit = e => {
      e.preventDefault();
      const base = name.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
      let id = base.slice(0, 24), n = 2;
      while (data.agents.some(x => x.id === id)) id = `${base.slice(0, 20)}-${n++}`;
      adding = false;
      save({ custom: [...data.agents.filter(x => !x.builtin), { id, name: name.value.trim(), command: cmd.value.trim() }], image: id });
    };
    setTimeout(() => name.focus(), 0);
    return add;
  }

  // Skill：上面「技能」「规范」两个标签；左边一列点哪一篇，右边是这一篇排好版的原文，好看清规范到底怎么写的
  // 读过的规范存在这台电脑上（目录和看过的几篇）：打开就是上次读到的，后台再静默取一次（一分钟内不重取），有变化才换上；「刷新」当场重取
  const SKILL_CACHE = 'cupcat-skills-cache', DOCS_MAX = 40, FRESH_MS = 60e3;
  const cachedSkills = (() => { try { return JSON.parse(localStorage.getItem(SKILL_CACHE) || 'null'); } catch { return null; } })();
  let skillData = cachedSkills?.data || null, skillBusy = null, skillAt = 0;
  const docs = new Map(Object.entries(cachedSkills?.docs || {})), docAt = new Map();
  const saveSkills = () => { try { localStorage.setItem(SKILL_CACHE, JSON.stringify({ data: skillData, docs: Object.fromEntries([...docs].filter(([, d]) => d && !d.missing).slice(-DOCS_MAX)) })); } catch { /* 存不下就只在这一次用 */ } };
  const onSkills = () => tab === 'skills' && !pageBox.hidden;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const remembered = (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };
  const keep = (key, v) => { try { localStorage.setItem(key, v); } catch { /* 记不住就算了 */ } };
  let skillSide = remembered('cupcat-skill-side', 'skills'), skillPick = remembered('cupcat-skill-pick', '');
  let skillSeen = null;
  const skillOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('cupcat-skill-open') || '[]'); } catch { return []; } })());
  const saveOpen = () => keep('cupcat-skill-open', JSON.stringify([...skillOpen]));
  const known = () => new Set([...(skillData?.skills || []).flatMap(x => [x.path, ...x.docs.map(d => d.path), ...(x.scripts || []).map(d => d.path)]), ...(skillData?.norms || []).flatMap(g => g.items.map(i => i.path))]);
  // 取目录：变了才重画；取不到时有旧的就留着旧的
  function loadSkills(force = false) {
    if (skillBusy) return skillBusy;
    if (!force && skillData && Date.now() - skillAt < FRESH_MS) return Promise.resolve();
    skillAt = Date.now();
    skillBusy = api('/api/skills').then(d => { if (same(d, skillData)) return; skillData = d; saveSkills(); if (onSkills()) draw(); }, () => { if (skillData) return; skillData = { skills: [], norms: [] }; if (onSkills()) draw(); }).finally(() => { skillBusy = null; });
    return skillBusy;
  }
  // 取一篇：存着的先显示，后台再取，变了才重画
  function loadDoc(p, force = false) {
    if (!p || (!force && Date.now() - (docAt.get(p) || 0) < FRESH_MS)) return Promise.resolve();
    docAt.set(p, Date.now());
    if (!docs.has(p)) docs.set(p, null);
    return fetch(`/api/skills/doc?path=${encodeURIComponent(p)}`).then(r => r.ok ? r.json() : Promise.reject())
      .then(d => { if (same(d, docs.get(p))) return false; docs.set(p, d); saveSkills(); return true; }, () => { if (docs.get(p)) return false; docs.set(p, { path: p, text: '', missing: true }); return true; })
      .then(changed => { if (changed && onSkills() && skillPick === p) draw(); });
  }
  function pick(p, side) {
    skillPick = p; keep('cupcat-skill-pick', p);
    if (side) { skillSide = side; keep('cupcat-skill-side', side); }
    draw();
    body.querySelector('.skilldoc')?.scrollIntoView({ block: 'start' });
    body.scrollTop = 0;
  }
  function skillList() {
    void loadSkills();
    if (!skillData) return [loading('cb-pane')];
    // 总纲、一件事一篇、资料，照干活先后排
    const list = el('nav', 'skillnav'), all = known();
    // 重画以后左边那一列留在原来滚到的地方
    const was = body.querySelector('.skillnav')?.scrollTop || 0;
    queueMicrotask(() => { list.scrollTop = was; });
    // 一件事只有一篇的就是一行；带细则的技能、资料点开是下面的几篇。哪些点开了记在这个应用里；换到哪一篇，它上面那层自动点开。
    const leaf = (p, text, depth, cls = '') => { const b = el('button', `skillitem d${depth} ${cls}`.trim(), text); b.type = 'button'; b.setAttribute('aria-current', String(p === skillPick)); b.onclick = () => pick(p); return b; };
    const branch = (key, text, depth, cls, p) => {
      const b = el('button', `skillitem fold d${depth} ${cls}`.trim(), text); b.type = 'button'; b.dataset.key = key;
      b.setAttribute('aria-expanded', String(skillOpen.has(key)));
      if (p) b.setAttribute('aria-current', String(p === skillPick));
      // 技能那一行：没点开的点了打开它的说明并展开；已经在看它的再点一下收起
      b.onclick = () => { const was = skillOpen.has(key); if (p && p !== skillPick) { skillOpen.add(key); saveOpen(); pick(p); return; } if (was) skillOpen.delete(key); else skillOpen.add(key); saveOpen(); draw(); };
      return b;
    };
    const topics = skillData.topics || [];
    const up = p => { for (const t of topics) { const s = t.skills.find(x => x.path === p || x.docs.some(d => d.path === p)); if (s) return [`t:${t.name}`, ...(s.docs.length ? [`s:${s.id}`] : [])]; if (t.norms.some(n => n.path === p)) return [`t:${t.name}`]; } return []; };
    let first = '';
    for (const t of topics) first ||= t.skills[0]?.path || t.norms[0]?.path || '';
    if (!all.has(skillPick)) skillPick = first;
    if (skillSeen !== skillPick) { skillSeen = skillPick; for (const k of up(skillPick)) skillOpen.add(k); saveOpen(); }
    for (const t of topics) {
      const tk = `t:${t.name}`;
      // 一件事只有一篇的，这一行点了就是那一篇
      const only = t.skills.length + t.norms.length === 1 && !t.skills[0]?.docs?.length ? (t.skills[0] || t.norms[0]).path : '';
      if (only) { list.append(leaf(only, t.name, 0, 'topic')); continue; }
      // 一件事只有一个技能、技能带细则的：这一行就是技能说明，点开是它的细则
      if (t.skills.length === 1 && !t.norms.length) {
        list.append(branch(tk, t.name, 0, 'topic', t.skills[0].path));
        if (skillOpen.has(tk)) for (const d of t.skills[0].docs) list.append(leaf(d.path, d.title, 1, 'sub'));
        continue;
      }
      list.append(branch(tk, t.name, 0, 'topic'));
      if (!skillOpen.has(tk)) continue;
      for (const x of t.skills) {
        // 技能的名字跟着界面语言：中文显示说明的标题，英文显示技能名
        const name = window.cupcatLang?.() === 'en' ? x.id : x.title || x.id, sk = `s:${x.id}`;
        if (!x.docs.length) { list.append(leaf(x.path, name, 1, 'skill')); continue; }
        list.append(branch(sk, name, 1, 'skill', x.path));
        if (skillOpen.has(sk)) for (const d of x.docs) list.append(leaf(d.path, d.title, 2, 'sub'));
      }
      for (const i of t.norms) list.append(leaf(i.path, i.title, 1));
    }
    const view = el('article', 'skilldoc');
    if (skillPick) {
      loadDoc(skillPick);
      const d = docs.get(skillPick);
      const owner = (skillData.skills || []).find(x => x.path === skillPick || x.scripts?.some(s => s.path === skillPick));
      // 脚本：路径做标题，下面原样的源码，最上面一个回到技能说明的链接
      if (d && !d.missing && !skillPick.endsWith('.md')) {
        const back = el('a', 'doclink', `← ${owner?.title || '返回'}`); back.href = '#'; back.onclick = e => { e.preventDefault(); if (owner) pick(owner.path); };
        const pre = el('pre', 'source'); pre.append(el('code', '', d.text));
        view.append(back, el('h3', 'doch', skillPick), pre);
      } else if (!d) view.append(loading());
      else if (!d.missing) {
        view.append(markdown(d.text, skillPick, all, p => pick(p)));
        // 技能说明下面：它的脚本，一行一个，点名字看源码
        if (owner?.path === skillPick && owner.scripts?.length) {
          const table = el('table'), head = el('tr');
          head.append(el('th', '', '脚本'), el('th', '', '干什么的'));
          table.append(head);
          for (const x of owner.scripts) {
            const tr = el('tr'), a = el('a', 'doclink'), name = el('td');
            a.href = '#'; a.onclick = e => { e.preventDefault(); pick(x.path); }; a.append(el('code', '', x.title));
            name.append(a); tr.append(name, el('td', '', x.about || '')); table.append(tr);
          }
          const wrap = el('div', 'doctable scripts'); wrap.append(table);
          view.append(el('h4', 'doch', '脚本'), wrap);
        }
      }
    }
    const bar = el('div', 'toolsides'), again = el('button', 'quietbtn recount', '刷新'); again.type = 'button';
    again.onclick = () => { again.disabled = true; Promise.all([loadSkills(true), loadDoc(skillPick, true)]).finally(() => { if (onSkills()) draw(); }); };
    bar.append(again);
    const wrap = el('div', 'skillwrap'); wrap.append(list, view);
    return [bar, wrap];
  }

  // 把一篇 Markdown 排成页面：标题、段落、列表（可以套）、引用、代码、表格、分隔线；行内的代码、粗体、斜体、链接。
  // 全用 DOM 节点拼，不拼 HTML 字符串（原文里的尖括号原样显示）。链到仓库里另一篇 .md 的，点了在这里打开；外面的网址开新窗口。
  function markdown(text, here, all, open) {
    const lines = String(text).replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
    const root = document.createDocumentFragment();
    const resolve = href => {
      if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return '';
      let clean;
      try { clean = decodeURIComponent(href.split('#')[0]); } catch { return ''; }
      if (!clean.endsWith('.md')) return '';
      const parts = (clean.startsWith('/') ? clean.slice(1) : `${here.split('/').slice(0, -1).join('/')}/${clean}`).split('/'), out = [];
      for (const x of parts) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); }
      const p = out.join('/');
      return all.has(p) ? p : '';
    };
    function inline(str, into) {
      const re = /(`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(https?:\/\/[^\s<>()，。、）]+)|<br\s*\/?>|<(sup|sub|kbd|del|s|mark)>((?:(?!<\/?\8>|`)[\s\S])*?)<\/\8>/gi;   // HTML 只认 <br> 和这几个不带属性、关上了的（不跨同名嵌套与行内代码）
      let at = 0, m;
      while ((m = re.exec(str))) {
        if (m.index > at) into.append(str.slice(at, m.index));
        if (m[1]) into.append(el('code', '', m[2]));
        else if (m[3]) { const b = el('strong'); inline(m[3], b); into.append(b); }
        else if (m[4]) {
          const href = m[5], inside = resolve(href);
          if (inside) { const a = el('a', 'doclink'); a.href = '#'; a.onclick = e => { e.preventDefault(); open(inside); }; inline(m[4], a); into.append(a); }
          else if (/^https?:\/\//.test(href)) { const a = el('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; inline(m[4], a); into.append(a); }
          else { const sp = el('span', 'deadlink'); inline(m[4], sp); into.append(sp); }
        } else if (m[6]) { const i = el('em'); inline(m[6], i); into.append(i); }
        else if (m[7]) { const a = el('a', '', m[7]); a.href = m[7]; a.target = '_blank'; a.rel = 'noopener noreferrer'; into.append(a); }
        else if (m[8]) { const x = el(m[8].toLowerCase()); inline(m[9], x); into.append(x); }
        else into.append(el('br'));
        at = re.lastIndex;
      }
      if (at < str.length) into.append(str.slice(at));
      return into;
    }
    const isList = l => /^\s*([-*+]|\d+[.)])\s+/.test(l), indentOf = l => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
    const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    const startsBlock = (l, next) => /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || isList(l) || /^\s*>/.test(l) || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l) || (l.includes('|') && next != null && isTableSep(next));
    const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
    function blocks(ls, into) {
      for (let i = 0; i < ls.length;) {
        const l = ls[i];
        if (!l.trim()) { i++; continue; }
        const fence = /^\s*(```+|~~~+)/.exec(l);
        if (fence) {
          const body = []; i++;
          while (i < ls.length && !ls[i].trim().startsWith(fence[1])) body.push(ls[i++]);
          i++;
          const pre = el('pre'); pre.append(el('code', '', body.join('\n'))); into.append(pre); continue;
        }
        const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
        if (h) { into.append(inline(h[2], el(`h${Math.min(6, h[1].length + 2)}`, 'doch'))); i++; continue; }
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { into.append(el('hr')); i++; continue; }
        if (/^\s*>/.test(l)) {
          const inner = [];
          while (i < ls.length && /^\s*>/.test(ls[i])) inner.push(ls[i++].replace(/^\s*>\s?/, ''));
          into.append(blocks(inner, el('blockquote'))); continue;
        }
        if (l.includes('|') && isTableSep(ls[i + 1] || '')) {
          const table = el('table'), head = el('tr');
          for (const c of cells(l)) head.append(inline(c, el('th')));
          const thead = el('thead'); thead.append(head); table.append(thead);
          const tb = el('tbody'); i += 2;
          while (i < ls.length && ls[i].includes('|') && ls[i].trim()) { const tr = el('tr'); for (const c of cells(ls[i])) tr.append(inline(c, el('td'))); tb.append(tr); i++; }
          table.append(tb);
          const box = el('div', 'doctable'); box.append(table); into.append(box); continue;
        }
        if (isList(l)) {
          const base = indentOf(l), ordered = /^\s*\d/.test(l), list = el(ordered ? 'ol' : 'ul');
          while (i < ls.length) {
            const cur = ls[i];
            if (!cur.trim()) { if (i + 1 < ls.length && (isList(ls[i + 1]) && indentOf(ls[i + 1]) >= base || indentOf(ls[i + 1]) > base)) { i++; continue; } break; }
            if (!(isList(cur) && indentOf(cur) === base)) break;
            const li = el('li'), first = cur.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), sub = [];
            i++;
            // 这一项下面缩进更深的行（套着的列表、接着写的字）都归它
            while (i < ls.length && (ls[i].trim() ? indentOf(ls[i]) > base && !(isList(ls[i]) && indentOf(ls[i]) <= base) : (i + 1 < ls.length && indentOf(ls[i + 1]) > base))) sub.push(ls[i++]);
            const check = /^\[( |x|X)\]\s+/.exec(first);
            const lead = el('p'); if (check) lead.append(check[1].trim() ? '☑ ' : '☐ '); inline(check ? first.slice(check[0].length) : first, lead); li.append(lead);
            if (sub.length) blocks(sub.map(x => x.replace(new RegExp(`^\\s{0,${base + 2}}`), '')), li);
            list.append(li);
          }
          into.append(list); continue;
        }
        const para = [];
        while (i < ls.length && ls[i].trim() && !(para.length && startsBlock(ls[i], ls[i + 1]))) para.push(ls[i++].trim());
        into.append(inline(para.join('\n'), el('p'))); continue;
      }
      return into;
    }
    return blocks(lines, root);
  }

  // 数据库：自媒体数据库（一个 SQLite 文件）。左边是表和行数，点开列出字段；右边上面写 SQL（只读），下面是结果表格。
  // 一打开先是表的关系图（左边最上面那一项）
  const MAP = ':map';
  let dbData = null, dbPick = MAP, dbRes = null, dbBusy = false, dbSeq = 0;
  let dbSql = (() => { try { return localStorage.getItem('cupcat-db-sql') || ''; } catch { return ''; } })();
  const quote = n => `"${n.replace(/"/g, '""')}"`;
  async function dbRun(sql) {
    dbSql = sql; try { localStorage.setItem('cupcat-db-sql', sql); } catch { /* 记不住就算了 */ }
    dbBusy = true; draw();
    const seq = ++dbSeq;
    const got = await api('/api/db/query', { sql }).catch(() => ({ error: '没连上' }));
    if (seq !== dbSeq) return;   // 后面又发了一次：慢的那次不盖它
    dbRes = got; dbBusy = false; if (tab === 'db') draw();
  }
  // 默认按时间倒序：表里有哪几个时间字段就按它们（前面的为准，空的往后找）；没有时间字段按写入先后
  const TIME_COLS = ['occurred_at', 'published_at', 'first_observed_at', 'last_observed_at', 'updated_at', 'last_seen_at', 'first_seen_at', 'created_at'];
  const dbOrder = t => { const have = TIME_COLS.filter(c => t.columns.some(x => x.name === c)).map(quote); return have.length ? `${have.length > 1 ? `coalesce(${have.join(', ')})` : have[0]} DESC` : (t.type === 'view' ? '1' : 'rowid DESC'); };
  // 左边表和右边之间的分隔线可以拖，宽度记在这个应用里
  let dbNavW = (() => { try { return Number(localStorage.getItem('cupcat-db-nav')) || 230; } catch { return 230; } })();
  // 表的关系图：表之间靠编号字段连（[表, 字段, 对到的表, 字段]）；各表按列摆，连线都跨列，没列出的新表放最后一列
  const DB_LINKS = [
    ['work_log', 'work_id', 'works', 'id'],
    ['metrics', 'account_id', 'accounts', 'id'],
    ['platform_reads', 'account_id', 'accounts', 'id'],
    ['crawl_checkpoints', 'account_id', 'accounts', 'id'],
    ['posts', 'account_id', 'accounts', 'id'],
    ['posts', 'work_id', 'works', 'id'],
    ['conversations', 'account_id', 'accounts', 'id'],
    ['conversations', 'person_id', 'people', 'id'],
    ['comments', 'post_id', 'posts', 'id'],
    ['comments', 'author_id', 'people', 'id'],
    ['messages', 'conversation_id', 'conversations', 'id'],
    ['messages', 'sender_id', 'people', 'id'],
    ['live_events', 'live_id', 'lives', 'id'],
    ['live_events', 'author_id', 'people', 'id'],
  ];
  // 每张表是干什么的（SQLite 没有表注释，写在这里；加表时同一次改动加一句）
  const DB_NOTES = {
    accounts: '我在各平台的账号，一个平台一个。别的表用 account_id 指到这里。',
    works: '作品：一支视频（或游戏、应用），不管发了几个平台。name 是 videos/ 下的项目目录名，状态是正在剪、已预定、已发布。',
    posts: '发到某个平台上的一条：视频、帖子、小游戏。work_id 指它属于哪支作品。',
    work_log: '对一支作品做过的事：发布、备份、清理，一件事一行，只加不改。',
    app_records: '应用和游戏自己的记录：发版、搬目录，一件事一行，只加不改。',
    people: '平台上的人：评论、弹幕、私信的作者。有平台编号按编号认，没有按昵称认。',
    comments: '评论和回复，挂在 posts 下。parent_id 是回的哪一条，root_id 是所在那一楼。',
    conversations: '私信会话，一个联系人一个窗口。ocr_text 是截图识别出来的整屏原文。',
    messages: '私信里的一句话：in 是对方说的，out 是我说的，seq 是先后。',
    lives: '一场直播，自媒体开播时建的。',
    live_events: '直播里的事：chat 观众弹幕、gift 礼物、host 我说的话。',
    metrics: '数字读数：播放、点赞、粉丝、直播在线人数。数变了才加一行，所以就是历史。subject_id 指向是谁的数，self 是账号本身。',
    platform_reads: '每次去平台后台读数的结果：读到的粉丝数、登没登录、出了什么错。',
    crawl_checkpoints: '抓取进度：每个账号每种数据抓到了哪儿，下次从这里接着抓。',
    app_state: '自媒体自己的设置和状态，一样一行：settings/profile 是主播资料，settings/app 是应用设置。',
    app_logs: '服务、终端服务、手机版服务的程序日志，只留 14 天。',
    schema_meta: '库的版本号，读写的程序先看它对不对得上。',
  };
  const DB_COLS = [['work_log', 'metrics', 'platform_reads', 'crawl_checkpoints'], ['works', 'accounts'], ['posts', 'conversations'], ['comments', 'messages', 'live_events'], ['people', 'lives'], ['app_records', 'app_state', 'app_logs', 'schema_meta']];
  function dbMap() {
    const NS = 'http://www.w3.org/2000/svg', W = 236, GAP = 70, ROW = 19, VGAP = 26, NOTE = 16, PER = 17;
    // 说明按字数折行（一行大约 PER 个汉字），英文单词不拆开
    const fold = t => { const out = []; let line = '', n = 0; for (const word of (t || '').match(/[!-~]+|[^!-~]/gu) || []) { const w = [...word].reduce((sum, ch) => sum + (/[\x00-\x7f]/.test(ch) ? 0.55 : 1), 0); if (n + w > PER && line) { out.push(line.trimEnd()); line = ''; n = 0; if (word === ' ') continue; } line += word; n += w; } if (line) out.push(line); return out; };
    const svgEl = (tag, attrs = {}, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text != null) n.textContent = text; return n; };
    const byName = new Map((dbData.tables || []).filter(t => t.type === 'table').map(t => [t.name, t]));
    const cols = DB_COLS.map(c => c.filter(n => byName.has(n)));
    for (const n of byName.keys()) if (!cols.flat().includes(n)) cols[cols.length - 1].push(n);
    const keys = new Set(DB_LINKS.flatMap(([a, ac, b, bc]) => [`${a}.${ac}`, `${b}.${bc}`]));
    const box = new Map();
    let height = 0;
    cols.forEach((names, i) => { let y = 0; for (const n of names) { const note = fold(window.cupcatT?.(DB_NOTES[n]) ?? DB_NOTES[n]), head = 30 + note.length * NOTE + (note.length ? 6 : 0), h = head + byName.get(n).columns.length * ROW + 8; box.set(n, { x: i * (W + GAP), y, h, head, note }); y += h + VGAP; } height = Math.max(height, y); });
    const width = cols.length * (W + GAP) - GAP;
    const svg = svgEl('svg', { class: 'dbmap', viewBox: `-2 -2 ${width + 4} ${height + 4}`, width: width + 4, role: 'img', 'aria-label': '表的关系图' });
    const rowY = (n, c) => { const b = box.get(n), i = byName.get(n).columns.findIndex(x => x.name === c); return b.y + b.head + i * ROW + ROW / 2 + 2; };
    const lines = svgEl('g', { class: 'dblinks' });
    for (const [a, ac, b, bc] of DB_LINKS) {
      if (!box.has(a) || !box.has(b)) continue;
      const A = box.get(a), B = box.get(b), right = A.x < B.x;
      const x1 = right ? A.x + W : A.x, x2 = right ? B.x : B.x + W, y1 = rowY(a, ac), y2 = rowY(b, bc), d = (x2 - x1) / 2;
      lines.append(svgEl('path', { d: `M${x1} ${y1} C${x1 + d} ${y1} ${x2 - d} ${y2} ${x2} ${y2}`, 'data-a': a, 'data-b': b }));
      lines.append(svgEl('circle', { cx: x2, cy: y2, r: 3, 'data-a': a, 'data-b': b }));
    }
    svg.append(lines);
    for (const [n, b] of box) {
      const t = byName.get(n), g = svgEl('g', { class: 'dbnode', transform: `translate(${b.x} ${b.y})`, tabindex: 0, role: 'button', 'aria-label': n });
      g.append(svgEl('rect', { width: W, height: b.h, rx: 8 }), svgEl('path', { class: 'dbhead', d: `M0 ${b.head}V8a8 8 0 0 1 8-8h${W - 16}a8 8 0 0 1 8 8v${b.head - 8}z` }));
      g.append(svgEl('text', { x: 12, y: 20, class: 'dbtitle' }, n), svgEl('text', { x: W - 12, y: 20, class: 'dbn', 'text-anchor': 'end' }, t.rows.toLocaleString()));
      b.note.forEach((line, i) => g.append(svgEl('text', { x: 12, y: 30 + (i + 1) * NOTE - 2, class: 'dbnote' }, line)));
      t.columns.forEach((c, i) => {
        const y = b.head + i * ROW + ROW / 2 + 6;
        g.append(svgEl('text', { x: 12, y, class: keys.has(`${n}.${c.name}`) ? 'dbkey' : '' }, c.name), svgEl('text', { x: W - 12, y, class: 'dbt', 'text-anchor': 'end' }, `${c.type || ''}${c.pk ? ' PK' : ''}`));
      });
      const hot = on => lines.querySelectorAll(`[data-a="${n}"], [data-b="${n}"]`).forEach(x => x.classList.toggle('on', on));
      g.onmouseenter = () => hot(true); g.onmouseleave = () => hot(false);
      const open = () => { dbPick = n; void dbRun(`SELECT * FROM ${quote(n)} ORDER BY ${dbOrder(t)} LIMIT 200`); };
      g.onclick = open; g.onkeydown = e => { if (e.key === 'Enter') open(); };
      svg.append(g);
    }
    const wrap = el('div', 'dbmapwrap'); wrap.append(svg);
    return wrap;
  }
  function dbPage() {
    if (!dbData) { api('/api/db/tables').then(d => { dbData = d; if (tab === 'db') draw(); }).catch(e => { dbData = { error: '没连上' }; if (tab === 'db') draw(); }); return [loading('cb-pane')]; }
    const wrap = el('div', 'dbwrap'), nav = el('nav', 'dbnav');
    if (dbData.error) nav.append(el('p', 'dberr', dbData.error));
    const mapBtn = el('button', 'dbtable dbmapbtn', '表的关系图'); mapBtn.type = 'button'; mapBtn.setAttribute('aria-current', String(dbPick === MAP));
    mapBtn.onclick = () => { dbPick = MAP; draw(); };
    nav.append(mapBtn);
    for (const t of dbData.tables || []) {
      const b = el('button', 'dbtable'); b.type = 'button'; b.setAttribute('aria-current', String(t.name === dbPick));
      b.append(el('span', 'dbname', t.name), el('span', 'dbcount', t.rows.toLocaleString())); if (DB_NOTES[t.name]) b.title = DB_NOTES[t.name];
      b.onclick = () => { dbPick = t.name; void dbRun(`SELECT * FROM ${quote(t.name)} ORDER BY ${dbOrder(t)} LIMIT 200`); };
      nav.append(b);
      if (t.name === dbPick) { const cols = el('div', 'dbcols'); for (const c of t.columns) { const r = el('div', 'dbcol'); r.append(el('span', '', c.name), el('span', 'dbtype', `${c.type || ''}${c.pk ? ' PK' : ''}`)); cols.append(r); } nav.append(cols); }
    }
    const main = el('div', 'dbmain');
    if (dbPick === MAP) { main.append(dbMap()); wrap.style.gridTemplateColumns = `${dbNavW}px 10px minmax(0, 1fr)`; wrap.append(nav, dbSplit(wrap), main); return [wrap]; }
    if (DB_NOTES[dbPick]) main.append(el('p', 'dbabout', DB_NOTES[dbPick]));
    const box = el('textarea', 'dbsql'); box.value = dbSql; box.spellcheck = false; box.setAttribute('aria-label', 'SQL');
    const go = el('button', 'dbgo', dbBusy ? '正在查…' : '运行'); go.type = 'button'; go.disabled = dbBusy;
    go.onclick = () => void dbRun(box.value);
    box.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void dbRun(box.value); } };
    const bar = el('div', 'dbbar'); bar.append(go);
    if (dbRes && !dbRes.error) bar.append(el('span', 'dbstat', `${dbRes.rows.length.toLocaleString()}${dbRes.truncated ? '+' : ''} 行　${dbRes.ms} ms`));
    main.append(box, bar);
    if (dbRes?.error) main.append(el('p', 'dberr', dbRes.error));
    else if (dbRes) {
      const grid = el('div', 'dbgrid'), table = el('table'), head = el('tr');
      head.append(el('th', 'dbrow', '#'), ...dbRes.columns.map(c => el('th', '', c)));
      const thead = el('thead'); thead.append(head);
      const tbody = el('tbody');
      dbRes.rows.forEach((r, i) => { const tr = el('tr'); tr.append(el('td', 'dbrow', String(i + 1))); for (const v of r) { const td = el('td', v === null ? 'dbnull' : typeof v === 'number' ? 'dbnum' : '', v === null ? 'NULL' : String(v)); td.title = v === null ? '' : String(v); tr.append(td); } tbody.append(tr); });
      table.append(thead, tbody); grid.append(table); main.append(grid);
    }
    wrap.style.gridTemplateColumns = `${dbNavW}px 10px minmax(0, 1fr)`;
    wrap.append(nav, dbSplit(wrap), main);
    return [wrap];
  }
  function dbSplit(wrap) {
    const split = el('div', 'dbsplit'); split.setAttribute('role', 'separator'); split.setAttribute('aria-orientation', 'vertical');
    split.onpointerdown = e => {
      e.preventDefault(); split.setPointerCapture(e.pointerId); split.classList.add('on');
      const x0 = e.clientX, w0 = dbNavW;
      split.onpointermove = m => { dbNavW = Math.max(140, Math.min(600, w0 + m.clientX - x0)); wrap.style.gridTemplateColumns = `${dbNavW}px 10px minmax(0, 1fr)`; };
      split.onpointerup = () => { split.onpointermove = null; split.classList.remove('on'); try { localStorage.setItem('cupcat-db-nav', String(dbNavW)); } catch { /* 记不住就算了 */ } };
    };
    return split;
  }

  // 文件：五个标签（剪辑工具、其他工具、缓存、视频数据、自媒体数据），一组一张表，大的在上面，名字下面是放在哪
  const size = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} KB` : b ? `${b} B` : '0');
  const day = t => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  let toolSide = (() => { try { return localStorage.getItem('cupcat-tools-side') || ''; } catch { return ''; } })();
  // 服务那边事先数好存着；页面一加载就把存好的拿过来，打开「工具」直接显示。只有点「重新数」才显示“正在数…”
  async function loadTools(fresh) {
    if (toolsBusy) return;
    toolsBusy = fresh; if (fresh && tab === 'tools') draw();
    try { tools = await api(`/api/tools${fresh ? '?fresh=1' : ''}`); } catch { tools = tools || { groups: [] }; }
    toolsBusy = false;
    if (tab === 'tools' && !pageBox.hidden) draw();
  }
  // 地址放不下时截掉；鼠标停在这一行上，地址慢慢滚到头给你看全，移开回到开头
  function roll(rowEl, box) {
    let frame = 0, wait = 0;
    rowEl.addEventListener('mouseenter', () => {
      const far = box.scrollWidth - box.clientWidth;
      if (far <= 0) return;
      box.classList.add('rolling');
      wait = setTimeout(() => {
        const start = performance.now(), from = box.scrollLeft;
        const step = t => { const x = Math.min(far, from + (t - start) * 0.08); box.scrollLeft = x; if (x < far) frame = requestAnimationFrame(step); };
        frame = requestAnimationFrame(step);
      }, 350);
    });
    rowEl.addEventListener('mouseleave', () => { clearTimeout(wait); cancelAnimationFrame(frame); box.scrollLeft = 0; box.classList.remove('rolling'); });
  }
  function toolList() {
    if (!tools && !toolsBusy) loadTools(false);   // 一般页面加载时已经拿好了，这里只是兜底
    // 「重新数」放在标签那一排的最右边
    const again = el('button', 'quietbtn recount', toolsBusy ? '正在数…' : '重新数'); again.type = 'button'; again.disabled = toolsBusy; again.onclick = () => loadTools(true);
    if (!tools) return [loading('cb-pane')];
    const out = [];
    // 五个标签都在，没东西的写 0；选中的那一个下面分组，每项写上放在哪
    const home = /^\/Users\/[^/]+/, groups = tools?.groups || [];
    const sides = tools?.sides || [...new Set(groups.map(g => g.side))];
    if (!sides.includes(toolSide)) toolSide = sides[0] || '';
    const sum = list => list.reduce((n, x) => n + x.items.reduce((m, i) => m + i.size, 0), 0);
    if (sides.length) {
      const bar = el('div', 'toolsides');
      for (const side of sides) {
        const b = el('button', ''); b.type = 'button'; b.setAttribute('aria-pressed', String(side === toolSide));
        b.append(el('span', '', side), el('span', 'toolsum', size(sum(groups.filter(x => x.side === side)))));
        b.onclick = () => { toolSide = side; try { localStorage.setItem('cupcat-tools-side', side); } catch { /* 记不住就算了 */ } draw(); };
        bar.append(b);
      }
      bar.append(again);
      out.push(bar);
    } else out.push(again);
    for (const g of groups.filter(x => x.side === toolSide)) {
      const h = el('h4', 'toolgroup'); h.append(el('span', '', g.name), el('span', 'toolsum', size(sum([g]))));
      const table = el('div', g.items.some(i => i.keep) ? 'tooltable kept' : 'tooltable');
      for (const i of g.items) {
        const r = el('div', 'toolrow');
        const who = el('span', 'toolname');
        const where = el('code', 'toolpath', i.path.replace(home, '~'));
        roll(r, where);
        who.append(el('b', '', i.name), where);
        const use = el('span', 'tooluse', i.use || ''); roll(r, use);
        r.append(who, use);
        if (g.items.some(i => i.keep)) r.append(el('span', i.keep === '只在本机' && ['原本', '设置', '视频项目'].includes(g.name) ? 'toolkeep alone' : 'toolkeep', i.keep || ''));
        r.append(el('span', 'toolsize', i.size < 100e3 && g.name === '模型' ? '空的' : size(i.size)), el('span', 'tooldate', day(i.at)));
        table.append(r);
      }
      out.push(h, table);
    }
    return out;
  }

  // 各 Tab 自己的设置：清单里这个部分的每一项一行，几个选项一排，点了就存（/api/prefs）
  let prefsFailed = false;
  function prefRows(part) {
    return [...(prefsFailed ? [failNote()] : []), ...prefList.filter(p => p.part === part).map(p => row(p.label, seg(p.options, p.value, async v => {
      prefsTurn++;
      const d = await api('/api/prefs', { part, key: p.key, value: v }).catch(() => null);
      prefsFailed = !d?.list;
      if (d?.list) prefList = d.list;
      draw();
    }))), ...(part === 'edit' ? [functions()] : [])];
  }
  // 剪辑的功能：盒子只建一次，别的设置改了重画时接着用
  let fnBox = null;
  function functions() {
    if (fnBox) return fnBox;
    fnBox = el('div', 'setfns'); fnBox.append(loading('cb-pane'));
    const s = document.createElement('script'); s.src = '/edit/cut/web/functions.js';
    s.onload = () => window.cutFunctions.mount(fnBox, { keep: 'fn-at' });
    s.onerror = () => { const b = el('button', 'quietbtn', '重试'); b.type = 'button'; b.onclick = () => { fnBox = null; draw(); }; fnBox.replaceChildren(el('p', 'tryerr', '没连上'), b); };
    document.head.append(s);
    return fnBox;
  }

  // 日志：app_logs 表最近 300 条，新的在上面；可以只看出错的
  let logs = null, logErrors = false;
  const loadLogs = () => api('/api/db/query', { sql: 'SELECT logged_at, source, level, message FROM app_logs ORDER BY id DESC LIMIT 300' }).then(d => { logs = d.rows || []; }, () => { logs = []; }).finally(() => { if (tab === 'logs') draw(); });
  function logList() {
    if (!logs) { void loadLogs(); return [loading('cb-pane')]; }
    const bar = el('div', 'toolsides');
    const pick = seg([['all', '全部'], ['error', '只看出错']], logErrors ? 'error' : 'all', k => { logErrors = k === 'error'; draw(); });
    const again = el('button', 'quietbtn recount', '刷新'); again.type = 'button'; again.onclick = () => { logs = null; draw(); };
    bar.append(pick, again);
    const table = el('div', 'loglist');
    for (const [at, source, level, message] of logs.filter(r => !logErrors || r[2] === 'error')) {
      const r = el('div', level === 'error' ? 'logrow err' : 'logrow');
      r.append(el('span', 'logwhen', when(at)), el('span', 'logsrc', source), el('span', 'logmsg', message));
      table.append(r);
    }
    return [bar, table];
  }

  // 服务：这个服务起了多久、在哪个提交，旁边几样在不在
  let svc = null;
  const loadSvc = () => api('/api/services').then(d => { svc = d; }, () => { svc = { services: [] }; }).finally(() => { if (tab === 'services') draw(); });
  function serviceList() {
    if (!svc) { void loadSvc(); return [loading('cb-pane')]; }
    const again = el('button', 'quietbtn recount', '刷新'); again.type = 'button'; again.onclick = () => { svc = null; draw(); };
    const rows = [row('自媒体服务', el('span', 'setval', svc.started ? `在跑　端口 ${svc.port}　${when(svc.started)} 起的　进程 ${svc.pid}　Node ${svc.node}` : '…'), again)];
    if (svc.commit) rows.push(row('代码', el('span', 'setval', `${svc.commit.hash}　${svc.commit.at ? `${when(svc.commit.at)} 提交的` : ''}`)));
    for (const x of svc.services || []) rows.push(row(x.name, el('span', x.up || x.optional ? 'setval' : 'setval off', `${x.up ? '在' : x.optional ? '没开' : '不在'}${x.port ? `　端口 ${x.port}` : ''}`)));
    return rows;
  }
}
cupcatPanel();
