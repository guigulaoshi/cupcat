// 视频合集的「合集」总览页：展示本合集下各分集的封面、状态、定时/发布时间与各平台进度，点击直达对应分集对话。
(() => {
  const q = new URLSearchParams(location.search);
  const query = q.has('dir') ? { dir: q.get('dir') } : { id: q.get('id') || '' };
  const $ = s => document.getElementById(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const spinner = () => { const d = el('div', 'cb-loading cb-page'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };

  const STATUS_LABEL = { draft: '草稿', scheduled: '定时', publishing: '发布中', published: '已发布' };
  const PLAT_LABEL = { douyin: '抖音', wechat: '视频号', xiaohongshu: '小红书', bilibili: 'B站', weibo: '微博', youtube: 'YouTube', tiktok: 'TikTok', x: 'X' };
  const PLAT_STATE = { published: '已发', scheduled: '定时', submitted: '待核', pending: '待发', planned: '计划' };

  const fmtTime = ms => {
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  function makePlaceholder() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<rect x="5" y="7" width="26" height="22" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><polygon points="15,13 15,23 23,18" fill="currentColor"/>';
    return svg;
  }

  function jump(chatId) {
    if (!chatId || window.parent === window) return;
    window.parent.postMessage({ catbox: 'go', id: chatId }, '*');
  }

  // 在本合集下新建一集：外壳弹新建框，上级和剪辑模板都选好；不在猫窝里（单独打开）没有这个按钮
  function addButton(text) {
    if (window.parent === window) return [];
    const b = el('button', 'ser-new', text);
    b.type = 'button';
    b.onclick = () => window.parent.postMessage({ catbox: 'new-chat', template: 'vibecut', child: true }, '*');
    return [b];
  }

  let seq = 0, seen = 0, listed = false, drawn = '';
  // again：数据没变也重画（换语言）。平时没变就不动：重画会换掉正按着的卡片，那一下就点空了
  async function draw(again = false) {
    const n = ++seq;
    const url = `/edit/series/data?${new URLSearchParams(query)}`;
    const r = await fetch(url, { cache: 'no-store' }).catch(() => null);
    const d = r?.ok ? await r.json().catch(() => null) : null;
    if (n < seen) return;
    const list = $('list');
    if (!d) {
      if (!listed) {
        const f = el('div', 'cb-fail'), b = el('button', null, '重试');
        b.type = 'button';
        b.onclick = () => { list.replaceChildren(spinner()); void draw(); };
        f.append(el('span', null, '没连上'), b);
        list.replaceChildren(f);
      }
      return;
    }
    seen = n;
    const now = JSON.stringify(d);
    if (listed && !again && now === drawn) return;
    listed = true; drawn = now;

    const head = el('header', 'ser-head');
    const title = el('h1', 'ser-title', d.name || '');
    title.translate = false;
    head.append(title);

    const stats = el('div', 'ser-stats');
    stats.append(el('span', 'ser-pill total', `共 ${d.counts?.total || 0} 集`));
    for (const k of ['draft', 'scheduled', 'publishing', 'published']) {
      const c = d.counts?.[k] || 0;
      if (c > 0) stats.append(el('span', `ser-pill st-${k}`, `${STATUS_LABEL[k]} ${c}`));
    }
    if (d.episodes?.length) stats.append(...addButton('新建一集'));
    head.append(stats);

    if (!d.episodes?.length) {
      const empty = el('div', 'mat-empty');
      empty.append(
        el('p', 'mat-empty-title', '还没有分集'),
        el('p', null, '每集是一段自己的剪辑对话，独立剪辑、排期和记录发布状态。'),
        ...addButton('新建第一集')
      );
      list.replaceChildren(head, empty);
      return;
    }

    const grid = el('div', 'ser-grid');
    for (const ep of d.episodes) {
      const card = el(ep.chatId ? 'button' : 'article', 'ser-card');
      if (card.tagName === 'BUTTON') {
        card.type = 'button';
        card.onclick = () => jump(ep.chatId);
      }

      const thumb = el('div', 'ser-thumb');
      if (ep.cover) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = ep.name;
        img.src = ep.cover;
        img.onerror = () => { thumb.replaceChildren(makePlaceholder()); };
        thumb.append(img);
      } else {
        thumb.append(makePlaceholder());
      }

      const body = el('div', 'ser-body');
      const top = el('div', 'ser-top');
      const name = el('b', 'ser-name', ep.name);
      name.translate = false;
      const badge = el('span', `ser-badge st-${ep.status || 'draft'}`, STATUS_LABEL[ep.status] || '草稿');
      top.append(name, badge);
      body.append(top);

      if (ep.title) {
        const sub = el('p', 'ser-sub', ep.title);
        sub.translate = false;
        body.append(sub);
      }
      if (ep.when) {
        const label = ep.status === 'scheduled' ? '定时于' : '发布于';
        const time = el('p', 'ser-time');
        time.append(el('span', null, label), ' ', el('span', 'ser-ts', fmtTime(ep.when)));
        body.append(time);
      }

      if (ep.platforms?.length) {
        const plats = el('div', 'ser-plats');
        for (const p of ep.platforms) {
          const chip = el('span', `ser-plat p-${p.status || 'planned'}`);
          const pname = el('span', null, PLAT_LABEL[p.id] || p.id);
          if (!PLAT_LABEL[p.id]) pname.translate = false;
          chip.append(el('i', 'ser-dot'), pname);
          chip.title = `${PLAT_LABEL[p.id] || p.id}：${PLAT_STATE[p.status] || p.status}`;
          plats.append(chip);
        }
        body.append(plats);
      }

      card.append(thumb, body);
      grid.append(card);
    }

    list.replaceChildren(head, grid);
  }

  addEventListener('cupcatlang', () => { if (listed) void draw(true); });
  addEventListener('focus', () => void draw());
  addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on) void draw(); });
  void draw();
})();
