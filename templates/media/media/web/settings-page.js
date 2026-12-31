// 单页设置（/settings）：自媒体对话的是备份 + 平台（只读账号信息、发布开关）；带 ?scope=live 的是「直播」对话的：能直播的平台各自的直播方式、直播间、B站弹幕长连。
(() => {
  const TONE_KEY = 'cupcat-studio-mode';
  const applyTone = t => {
    if (t === 'dark') document.documentElement.dataset.mode = 'dark';
    else if (t === 'light') document.documentElement.dataset.mode = 'light';
    else delete document.documentElement.dataset.mode;
  };
  window.cupcatTone = window.catboxTone = t => applyTone(t);
  addEventListener('message', e => { if (e.data?.catbox === 'tone') applyTone(e.data.tone); });
  try { const saved = localStorage.getItem(TONE_KEY); if (saved) applyTone(saved); } catch { /* 忽略 */ }
  addEventListener('storage', e => { if (e.key === TONE_KEY && e.newValue) applyTone(e.newValue); });

  const LIVE = new URLSearchParams(location.search).get('scope') === 'live';
  if (LIVE) document.title = window.cupcatT ? window.cupcatT('直播 · 设置') : '直播 · 设置';
  const root = document.getElementById('root');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };
  const BADGES = {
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
    const spec = BADGES[p.id];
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
  const api = (url, body) => fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) } : {}).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `状态 ${r.status}`); return d; });
  const seg = (items, on, pick) => {
    const box = el('div', 'seg');
    for (const [k, text] of items) {
      const b = el('button', '', text); b.type = 'button'; b.setAttribute('aria-pressed', String(k === on));
      b.onclick = () => pick(k);
      box.append(b);
    }
    return box;
  };
  const row = (label, val, right) => {
    const r = el('div', 'row');
    const v = el('span', 'val'); v.append(val); r.append(el('span', 'label', label), v);
    if (right) r.append(right);
    return r;
  };

  // 还在读（loaded 前）值的位置转圈；读完还是没有就写「没连上」，不一直挂着「…」
  let loaded = false;
  const waiting = () => { if (loaded) return '没连上'; const d = el('span', 'cb-loading inline'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
  let backup = null, backupBusy = '', plats = null, connections = null, biliOpen = null, biliBusy = false;
  // 平台开关：点了当场照改后的样子画，下一次点接着这份改；存的排队一个个发，发完照服务里的画；没存上的写在表头上面
  let asked = 0, seen = 0;   // 问平台设置的先后：后问的已经画上了、或者又存过了，先问的晚到就不用
  const askPlats = () => { const n = ++asked; return api('/api/platforms').then(d => { if (sure || n <= seen) return false; seen = n; plats = d; return true; }); };
  let sending = Promise.resolve(), sends = 0, platsFailed = false, sure = null;   // sure：服务里确实存着的样子
  const store = patch => {
    sure ||= plats;
    plats = { ...plats, ...patch, liveMode: { ...plats.liveMode, ...patch.liveMode } }; platsFailed = false;
    const mine = ++sends;
    draw();
    return (sending = sending.then(async () => {
      try { sure = await api('/api/platforms', patch); try { localStorage.setItem('cupcat-platforms', String(Date.now())); } catch { /* 忽略 */ } }
      catch { platsFailed = true; sure = await api('/api/platforms').catch(() => sure); }
      if (mine === sends) { seen = asked; plats = sure; sure = null; draw(); }
    }));
  };

  async function loadAll() {
    const [b, , c, bo] = await Promise.all([
      LIVE ? null : api('/api/backup').catch(() => null),
      askPlats().catch(() => null),
      api('/api/connections').catch(() => null),
      LIVE ? api('/api/bili-open').catch(() => null) : null,
    ]);
    backup = b; connections = c; biliOpen = bo; loaded = true;
    draw();
  }
  // 另一段对话的设置页改了平台：这一页跟着重取
  addEventListener('storage', e => { if (e.key === 'cupcat-platforms') void askPlats().then(ok => { if (ok) draw(); }).catch(() => {}); });
  // 去别的窗口贴完钥匙回来：连没连上重新问
  addEventListener('focus', () => { if (!LIVE && loaded && !sure) void askPlats().then(ok => { if (ok) draw(); }).catch(() => {}); });
  addEventListener('focus', () => { if (backupBusy === 'connect') { backupBusy = ''; void api('/api/backup').then(d => { backup = d; draw(); }).catch(() => {}); } });

  function backupSection() {
    const sec = el('section');
    sec.append(el('h2', '', '备份'));
    if (!backup) { sec.append(row('Google Photos', waiting())); return sec; }
    // 平台连接：Google 一个范围一行（google:drive / google:photos），也认老格式（id === 'google' 带 scopes）
    const scopeOf = sc => { const l = connections?.list || []; const one = l.find(x => x.id === `google:${sc}` || (x.kind === 'google' && x.scope === sc)); if (one) return one; const old = l.find(x => x.id === 'google'); return old ? { ...old, connected: !!old.connected && !!old.scopes?.includes(sc) } : null; };
    // 视频原片归档时传 Google Photos；自媒体数据库和对话资料随 CatBox 每小时快照走，这里不另备
    const d = backup.auth || {}, gDrive = scopeOf('drive'), gPhotos = scopeOf('photos'), google = gDrive || gPhotos;
    const linked = google ? !!gPhotos?.connected && !gPhotos.error : d.authorized && !d.error;
    const connect = el('button', 'btn', backupBusy === 'connect' ? '去浏览器里授权' : linked && (gPhotos ? gPhotos.connected : d.photos) ? '重新连接' : '连接 Google');
    connect.type = 'button';
    connect.onclick = async () => { backupBusy = 'connect'; draw(); try { await api('/api/backup/connect', {}); } catch { backupBusy = 'fail'; draw(); } };
    sec.append(
      row('Google Photos', backupBusy === 'fail' ? '没连上' : google ? linked ? '已连接' : gPhotos?.error || '没连接' : !d.client ? '没有谷歌应用凭据' : linked && d.photos ? '已连接' : linked ? '没连接' : d.error || '没连接', connect),
      row('数据库和资料', backup.standalone ? '只在本机，请自己备份' : '随 CatBox 每小时快照'),
    );
    return sec;
  }

  function platformsSection() {
    const sec = el('section');
    sec.append(el('h2', '', LIVE ? '直播平台' : '平台'));
    if (!plats?.all) { sec.append(row('平台', waiting())); return sec; }
    const head = el('div', 'plathead');
    head.append(el('span', 'pname', ''), LIVE ? el('span', 'pcol plive', '直播') : el('span', 'pcol ppub', '发布'));
    if (platsFailed) { const p = el('p', 'fail', '没存上'); p.setAttribute('role', 'alert'); sec.append(p); }
    sec.append(head);

    for (const p of plats.all) {
      if (LIVE && !p.live) continue;
      const box = el('div', 'plat');
      const top = el('div', 'plat-top');
      const name = el('span', 'pname');
      let img = platBadge(p);
      if (p.logo) { img = el('img'); img.src = `/logo/${p.id}.png`; img.alt = ''; img.onerror = () => img.replaceWith(platBadge(p)); }
      name.append(img, el('b', '', p.name));
      const connectionId = p.id === 'youtube' ? 'youtube-studio' : p.id;
      const conn = connections?.list?.find(x => x.id === connectionId);
      if (conn && p.id !== 'instagram') name.append(el('span', 'conn-state', conn.connected ? '已登录' : '未登录'));
      // Instagram 只走官方接口：没有登录这回事，CatBox 里去「设置 › 连接」粘贴钥匙，独立运行时去本机的贴钥匙页面（都从 /api/instagram/auth 进）
      if (!LIVE && p.id === 'instagram') {
        const linked = conn ? !!conn.connected : !!plats.api?.includes(p.id), go = el('a', 'conn-go', linked ? '换钥匙' : '贴钥匙');
        go.href = `/api/instagram/auth?lang=${window.cupcatLang?.() || 'zh'}`; go.target = '_blank'; go.rel = 'noopener';
        name.append(el('span', 'conn-state', linked ? '已连接' : '没连接'), go);
      }
      const live = el('span', 'pcol plive');
      if (p.live) live.append(seg([['off', '关'], ['cam', '虚拟摄像头'], ['key', '推流码']], plats.live.includes(p.id) ? plats.liveMode?.[p.id] || 'key' : 'off', k => {
        const on = plats.live.filter(x => x !== p.id);
        void store(k === 'off' ? { live: on } : { live: [...on, p.id], liveMode: { [p.id]: k } });
      }));
      const pub = el('span', 'pcol ppub');
      if (p.publish) pub.append(seg([['on', '开'], ['off', '关']], plats.publish.includes(p.id) ? 'on' : 'off', k => void store({ publish: k === 'on' ? [...plats.publish, p.id] : plats.publish.filter(x => x !== p.id) })));
      top.append(name, LIVE ? live : pub);
      box.append(top);

      // 平台账号信息只读展示在一行：主页和直播间只显示超链接和复制按钮，不铺长链接
      const a = plats.accounts?.[p.id] || {}, room = plats.rooms?.[p.id] || '';
      const meta = el('div', 'meta');
      const copyText = async (text, btn) => {
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
          else { const ta = el('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
          btn.textContent = '已复制';
          btn.classList.add('done');
          clearTimeout(btn._t);
          btn._t = setTimeout(() => { btn.textContent = '复制'; btn.classList.remove('done'); }, 1500);
        } catch { /* 忽略 */ }
      };
      const addText = (k, v) => {
        if (!v) return;
        const item = el('span', 'mitem');
        const value = el('span', 'v', v); value.setAttribute('translate', 'no');
        item.append(el('span', 'k', k), value);
        meta.append(item);
      };
      const addLink = (k, v) => {
        if (!v) return;
        const item = el('span', 'mitem mlink');
        if (/^https?:\/\//.test(v)) {
          const anchor = el('a', '', k); anchor.href = v; anchor.title = v; anchor.target = '_blank'; anchor.rel = 'noopener';
          item.append(anchor);
        } else {
          item.append(el('span', 'k', k), el('span', 'v', v));
        }
        const cp = el('button', 'cpbtn', '复制'); cp.type = 'button'; cp.title = `复制${k}链接`; cp.setAttribute('aria-label', `复制${p.name}${k}链接`);
        cp.onclick = () => void copyText(v, cp);
        item.append(cp);
        meta.append(item);
      };
      if (LIVE) addLink('直播间', room);
      else { addText('显示名', a.name); addText('账号', a.handle); addText('编号', a.uid); addLink('主页', a.home); }
      if (meta.childElementCount) box.append(meta);

      if (LIVE && p.id === 'bilibili' && biliOpen) {
        const openRow = el('div', 'openrow');
        const connected = biliOpen.state === 'connected' || biliOpen.state === 'connecting';
        const st = biliOpen.state === 'connected' ? `弹幕长连：已连接${biliOpen.roomId ? `（${biliOpen.roomId}）` : ''}` : biliOpen.state === 'connecting' ? '弹幕长连：正在连接…' : `弹幕长连：${biliOpen.error || (biliOpen.configured ? '未连接' : biliOpen.hasKey ? '已有密钥，未连接' : '未配置密钥')}`;
        openRow.append(el('span', 'val', st));
        if (biliOpen.configured || connected) {
          const btn = el('button', 'btn', biliBusy ? '处理中…' : connected ? '断开' : '连接');
          btn.type = 'button'; btn.disabled = biliBusy;
          btn.onclick = async () => {
            biliBusy = true; draw();
            biliOpen = await api('/api/bili-open', { op: connected ? 'stop' : 'start' }).catch(e => ({ ...biliOpen, state: 'error', error: e.message }));
            biliBusy = false; draw();
          };
          openRow.append(btn);
        }
        box.append(openRow);
      }
      sec.append(box);
    }
    return sec;
  }

  function draw() {
    root.replaceChildren(...(LIVE ? [platformsSection()] : [backupSection(), platformsSection()]));
  }

  draw();
  void loadAll();
})();
