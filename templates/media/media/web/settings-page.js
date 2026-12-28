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
  let sending = Promise.resolve(), sends = 0, platsFailed = false, sure = null;   // sure：服务里确实存着的样子
  const store = patch => {
    sure ||= plats;
    plats = { ...plats, ...patch, liveMode: { ...plats.liveMode, ...patch.liveMode } }; platsFailed = false;
    const mine = ++sends;
    draw();
    return (sending = sending.then(async () => {
      try { sure = await api('/api/platforms', patch); try { localStorage.setItem('cupcat-platforms', String(Date.now())); } catch { /* 忽略 */ } }
      catch { platsFailed = true; sure = await api('/api/platforms').catch(() => sure); }
      if (mine === sends) { plats = sure; sure = null; draw(); }
    }));
  };

  async function loadAll() {
    const [b, p, c, bo] = await Promise.all([
      LIVE ? null : api('/api/backup').catch(() => null),
      api('/api/platforms').catch(() => null),
      api('/api/connections').catch(() => null),
      LIVE ? api('/api/bili-open').catch(() => null) : null,
    ]);
    backup = b; plats = p; connections = c; biliOpen = bo; loaded = true;
    draw();
  }
  // 另一段对话的设置页改了平台：这一页跟着重取
  addEventListener('storage', e => { if (e.key === 'cupcat-platforms') void api('/api/platforms').then(d => { plats = d; draw(); }).catch(() => {}); });
  // 去别的窗口贴完钥匙回来：连没连上重新问
  addEventListener('focus', () => { if (!LIVE && loaded && !sure) void api('/api/platforms').then(d => { if (!sure) { plats = d; draw(); } }).catch(() => {}); });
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
      let img = el('i');
      if (p.logo) { img = el('img'); img.src = `/logo/${p.id}.png`; img.alt = ''; img.onerror = () => img.replaceWith(el('i')); }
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
