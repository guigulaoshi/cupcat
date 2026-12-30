// 选版和版本树：手机预览页（media/cut/film.js）和电脑剪辑页（cues.js）共用，挂在 window.cutTree。
// 选版：Agent 做好几版，弹出来一排，点哪个上面的画面当场换着放，「就用这版」或者写一句「用 B，字再大一点」；
// 版本树：点「版本」从按钮上冒出一个泡泡窗；执行一批批注、选一次版、退回一次各是一个点，像 Git 历史那样分支；点一个先看，再决定要不要从那里接着剪。
window.cutTree = (() => {
  const el = (tag, cls = '', text = null, attrs = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const btn = (cls, text, onClick, attrs = {}) => { const b = el('button', cls, text, { type: 'button', ...attrs }); b.onclick = onClick; return b; };
  const NS = 'http://www.w3.org/2000/svg', svg = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const CSS = `.vt{position:fixed;z-index:30;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);font-size:14px}.vt[hidden]{display:none}
:root[data-phone] .vt{left:0;right:0;bottom:0;max-height:min(66dvh,620px);border-radius:18px 18px 0 0;box-shadow:0 -8px 30px rgb(0 0 0/.25);padding:0 14px max(12px,env(safe-area-inset-bottom,0px),var(--safe-bottom,0px))}
:root:not([data-phone]) .vt{right:16px;top:56px;width:min(420px,calc(100vw - 32px));max-height:calc(100vh - 80px);border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 40px rgb(0 0 0/.28);padding:4px 14px 12px}
.vt-veil{position:fixed;inset:0;z-index:29}.vt-veil[hidden]{display:none}
:root .vt.pop{right:auto;bottom:auto;width:min(300px,calc(100vw - 24px));border:1px solid var(--line);border-radius:14px;padding:6px 12px 8px;box-shadow:0 8px 30px rgb(0 0 0/.3)}.vt.pop:has(.vt-diff){padding-top:0}
.vt.pop::before{content:"";position:absolute;left:var(--tail,50%);width:12px;height:12px;margin-left:-6px;background:var(--paper);border:solid var(--line);border-width:1px 0 0 1px;top:-7px;transform:rotate(45deg)}.vt.pop.up::before{top:auto;bottom:-7px;transform:rotate(225deg)}.vt.pop.loose::before{display:none}
.vt.pop .vt-row{height:44px}.vt.pop .vt-head{padding:4px 0 2px}.vt-foot{flex:none;display:flex;align-items:center;gap:6px;padding-bottom:4px}.vt-foot .vt-use{flex:1;min-width:0;height:38px;margin:0;padding:0 10px;font-size:13px}.vt-foot .vt-back{padding:0 10px}
.vt-head{flex:none;display:flex;align-items:center;gap:8px;padding:10px 0 8px}.vt-head b{flex:1;min-width:0;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.vt-x{flex:none;width:34px;height:34px;border:0;background:none;color:var(--mute);font-size:22px;line-height:1;cursor:pointer}
.vt-opts{flex:none;display:flex;gap:10px;overflow-x:auto;padding:3px 3px 6px}.vt-o{display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;flex:1 0 100px;min-width:0;max-width:200px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.vt-pic{position:relative;display:block;width:100%;aspect-ratio:1;background:#000;overflow:hidden;outline:1px solid var(--line)}.vt-o[aria-pressed=true] .vt-pic{outline:3px solid var(--honey)}.vt-pic video{position:absolute;inset:0;width:100%;height:100%;max-height:none;object-fit:contain;object-position:center}.vt-pic .vt-live{position:absolute;overflow:hidden;isolation:isolate;pointer-events:none}.vt-pic .cb-loading{position:absolute;inset:0;min-height:0}
.vt-rec{font-style:normal;position:absolute;left:0;top:0;z-index:3;padding:2px 6px;background:var(--honey);color:#2b1f00;font-size:11px;font-weight:700}.vt-o span,.vt-o small{display:block;overflow:hidden;text-overflow:ellipsis}.vt-o span{margin-top:6px;font-size:13px;font-weight:600;white-space:nowrap}.vt-o small{color:var(--mute);font-size:12px;line-height:1.35}
.vt-use{flex:none;height:42px;margin-top:8px;border:0;border-radius:99px;background:var(--honey);color:#2b1f00;font:inherit;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}.vt-use:disabled{opacity:.5;cursor:default}.vt-back{flex:none;height:38px;border:0;background:none;color:var(--mute);font:inherit;white-space:nowrap;cursor:pointer}
.vt .say{padding:10px 0 0;border:0}.vt-list{flex:1;min-height:0;overflow-y:auto;position:relative}.vt-list svg{position:absolute;left:0;top:0;pointer-events:none}
.vt-row{position:relative;display:flex;align-items:center;gap:8px;width:100%;height:50px;padding:0 2px 0 var(--in);border:0;background:none;color:var(--mute);font:inherit;text-align:left;cursor:pointer}.vt-row.way{color:var(--ink);font-weight:600}.vt-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.vt-row time{flex:none;color:var(--mute);font-size:12px;font-weight:400}
.vt-diff{margin:0 0 4px;padding:0;list-style:none;overflow-y:auto;color:var(--mute);font-size:13.5px}.vt-diff li{padding:3px 0}.vt-diff b{margin-right:8px;color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}.vt button:active:not(:disabled){opacity:.65}`;
  const clock = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const when = t => { const d = new Date(t), n = new Date(), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`; };

  // host：phone、base、id()、variant()、toast(字)、view(点 | null, { from, to, name })（把上面的画面换成那一版，给了 from、to 就来回放那一段；null 换回现在的）、went()（已经换过去了）、
  // graphic(地址)（不给就从 /edit/cut/graphic 取；电脑剪辑页的框只许打开它自己送动画的地址）、busy()（正在写批注，先别弹）、asking(有没有等着选的)、anchor()（「版本」按钮，泡泡窗贴着它）、say（对话页那个输入框，cue-kit.js）
  return function mount(host) {
    if (!document.getElementById('cut-tree-css')) document.head.append(el('style', '', CSS, { id: 'cut-tree-css' }));
    const box = el('section', 'vt', null, { role: 'dialog', 'data-overlay': '' }); box.hidden = true;
    const veil = el('div', 'vt-veil', null, { 'aria-hidden': 'true' }); veil.hidden = true; veil.onclick = () => shut(); document.body.append(veil, box);   // 开着树时点别处就收起来，不会顺手点到底下的
    // 外壳的返回：看着一个点时回到树，别的等于点 ×
    box.addEventListener('catboxback', () => { const b = box.querySelector('.vt-back') || box.querySelector('.vt-x'); if (b) b.click(); else shut(); });
    let tree = null, mode = '', picked = '', working = false, put = '', cards = [];   // mode：choice 选版、tree 树、node 看一个点；put 是这次选版点 × 收起过的
    const api = async (path, body) => { const r = await fetch(`${host.base}/edit/cut/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) } : { cache: 'no-store', headers: { 'X-Cupcat': '1' } }); return { status: r.status, ok: r.ok, j: await r.json().catch(() => ({})) }; };
    const q = more => new URLSearchParams({ id: host.id(), variant: host.variant(), ...more }), node = id => tree?.nodes.find(n => n.id === id);
    async function load() {
      const r = await api(`tree?${q({})}`).catch(() => null);
      if (r?.ok) { tree = r.j; host.asking(!!tree.ask); if (mode === 'choice' && !tree.ask) shut(); }
      return !!r?.ok;
    }
    const say = window.cueKit.say({ phone: host.phone, id: host.id, variant: host.variant, base: host.base, tag: host.tag, toast: host.toast, hint: '也可以说：用这版，字再大一点', bare: true, onSend: () => void go(picked, { pick: true, note: say.text }), onClose: () => {}, onDelete: () => {} });
    // 泡泡窗贴着「版本」按钮：下面放得下就在下面，不够就往上冒；按钮挪了位置跟着走，按钮没露着的放在原来的角上
    function place() {
      if (box.hidden || !box.classList.contains('pop')) return;
      const r = host.anchor?.()?.getBoundingClientRect(), seen = !!r?.width, w = box.offsetWidth, css = getComputedStyle(document.documentElement), pad = n => parseFloat(css.getPropertyValue(n)) || 0;
      box.classList.toggle('loose', !seen);
      const at = seen ? r : { left: innerWidth - 16, width: 0, top: 44, bottom: 44 }, below = innerHeight - pad('--safe-bottom') - at.bottom - 22, above = at.top - pad('--safe-top') - 22;
      const list = box.querySelector('.vt-list,.vt-diff'), tall = box.offsetHeight + (list ? list.scrollHeight - list.clientHeight : 0), up = tall > below && above > below, mid = at.left + at.width / 2, left = Math.max(12, Math.min(mid - w / 2, innerWidth - w - 12));
      box.classList.toggle('up', up);
      Object.assign(box.style, { left: `${left}px`, maxHeight: `${Math.max(120, Math.min(420, up ? above : below))}px`, top: up ? 'auto' : `${at.bottom + 10}px`, bottom: up ? `${innerHeight - at.top + 10}px` : 'auto' });
      box.style.setProperty('--tail', `${Math.max(20, Math.min(mid - left, w - 20))}px`);
    }
    const follow = () => { if (box.hidden || !box.classList.contains('pop')) return; place(); requestAnimationFrame(follow); };
    function open(what, title, ...rest) {
      for (const c of cards) c.close?.(); cards = [];
      mode = what; box.setAttribute('aria-label', title);
      const head = el('div', 'vt-head'), b = el('b', '', title); if (what !== 'tree') b.setAttribute('translate', 'no');
      const pop = what !== 'choice', was = pop && !box.hidden && box.classList.contains('pop');
      head.append(b, btn('vt-x', '×', () => { if (mode === 'choice') put = tree.ask?.id || ''; shut(); }, { 'aria-label': '关掉' }));
      box.replaceChildren(...(what === 'tree' ? [] : [head]), ...rest); box.hidden = false; veil.hidden = what !== 'tree';
      box.classList.toggle('pop', pop); if (!pop) { box.removeAttribute('style'); box.classList.remove('up', 'loose'); } else if (was) place(); else follow();
    }
    function shut() { if (!mode) return; const was = mode; for (const c of cards) c.close?.(); cards = []; mode = ''; picked = ''; box.hidden = veil.hidden = true; say.close(); if (was !== 'tree') host.view(null); }

    // —— 选版 ——
    async function openChoice() {
      if (!tree?.ask) return;
      const a = tree.ask, use = btn('vt-use', '', () => void go(picked, { pick: true })), row = el('div', 'vt-opts');
      const opts = a.options.map(node).filter(Boolean);
      const choose = n => {
        picked = n.id;
        for (const c of row.children) c.setAttribute('aria-pressed', String(c.dataset.node === n.id));
        use.replaceChildren(el('span', '', '就用 '), el('span', '', n.label, { translate: 'no' }));
        host.view(n.id, { from: a.from, to: a.to, name: n.label });
      };
      open('choice', a.text, row, use);
      row.append(...opts.map(n => {
        const b = btn('vt-o', null, () => choose(n), { 'data-node': n.id, 'aria-pressed': 'false' }), pic = el('span', 'vt-pic'), name = el('span', '', n.label, { translate: 'no' });
        pic.append(el('span', 'cb-loading')); if (n.id === a.rec) pic.append(el('i', 'vt-rec', '推荐'));
        b.append(pic, name); if (n.note) b.append(el('small', '', n.note, { translate: 'no' }));
        cards.push(card(pic, n, a));
        return b;
      }));
      say.open({ time: '' }); box.append(say.el);
      choose(opts.find(n => n.id === a.rec) || opts[0]);
    }
    // 一版的小画面：底下是这一版视频流里那一刻，HTML 动画现画在上面（几版只差动画的，视频流是同一条，马上就有）
    function card(pic, n, a) {
      let over = null, gone = false, timer = 0, raf = 0;
      const variant = `${host.variant()}~${n.id}`;
      const tick = async () => {
        const s = await api(`stream?${new URLSearchParams({ id: host.id(), variant })}`).then(r => (r.ok ? r.j : null), () => null);
        if (gone) return;
        if (!s || !['complete', 'failed', 'none'].includes(s.status)) { timer = setTimeout(tick, 2000); return; }
        pic.querySelector('.cb-loading')?.remove();
        if (!s.mp4Url) return;
        if (s.width && s.height) pic.style.aspectRatio = String(Math.max(0.7, s.width / s.height));
        const at = a.from + (Math.max(a.to, a.from + 1) - a.from) * 0.6, v = el('video', '', null, { muted: '', playsinline: '', preload: 'metadata' });
        v.muted = true; v.src = `${host.base}${s.mp4Url}#t=${at}`; pic.prepend(v);
        if (!s.live) return;
        try {
          const [{ createOverlay }, { frameTexts }, r] = await Promise.all([import(`${host.base}/vibecut/web/overlay.js`), import(`${host.base}/vibecut/core/render.mjs`), api(`live?${new URLSearchParams({ id: host.id(), variant })}`)]);
          if (gone || !r.ok) return;
          const p = r.j.project, lay = el('div', 'vt-live'), w = pic.clientWidth, h = pic.clientHeight, k = Math.min(w / p.width, h / p.height), imgs = new Map();
          Object.assign(lay.style, { width: `${p.width * k}px`, height: `${p.height * k}px`, left: `${(w - p.width * k) / 2}px`, top: `${(h - p.height * k) / 2}px` }); pic.append(lay);
          const f = Math.round(at * p.fps);
          over = createOverlay(lay, { srcOf: x => host.graphic?.(x) || `${host.base}/edit/cut/graphic?${new URLSearchParams({ id: host.id(), variant, at: x })}`, text: (ctx, pr, c) => { const i = imgs.get(c.id); if (i?.complete && i.naturalWidth) ctx.drawImage(i, 0, 0, pr.width, pr.height); } });
          await Promise.all(frameTexts(p, f).filter(c => r.j.texts[c.id]).map(c => new Promise(ok => { const i = new Image(); i.onload = i.onerror = ok; i.src = `${host.base}/edit/cut/text?${new URLSearchParams({ id: host.id(), variant, name: r.j.texts[c.id] })}`; imgs.set(c.id, i); })));
          await over.prepare(p, f, true);
          if (!gone) over.place(p, f);
        } catch { /* 这台手机画不了：小画面上只有底下那层，点开看大的 */ }
      };
      void tick();
      return { close() { gone = true; clearTimeout(timer); cancelAnimationFrame(raf); over?.close(); } };
    }

    // —— 树：黄的是走到现在这一版的路，灰的是没走的分支，跟 Git 一样线在左、字在右 ——
    function lanes() {
      const way = new Set(); for (let n = node(tree.head); n; n = node(n.parent)) way.add(n.id);
      const kids = id => tree.nodes.filter(n => n.parent === id), rows = [];
      let wide = 0;
      const walk = (n, lane, from) => {
        rows.push({ n, lane, from, way: way.has(n.id) });
        const list = kids(n.id), main = list.find(k => way.has(k.id)) || (way.has(n.id) ? null : list[0]);
        list.filter(k => k !== main).forEach((k, i) => { const at = lane + 1 + (i % 3); wide = Math.max(wide, at); walk(k, at, n.id); });
        if (main) walk(main, lane, n.id);
      };
      for (const r of kids(null)) walk(r, 0, null);
      return { rows, wide };
    }
    function openTree() {
      if (!tree) return;
      const { rows, wide } = lanes(), H = 44, X = l => 14 + l * 20, inset = X(wide) + 18, y = i => i * H + H / 2;
      const list = el('div', 'vt-list'), art = svg('svg', { width: inset, height: rows.length * H, fill: 'none', 'aria-hidden': 'true' }), at = new Map(rows.map((r, i) => [r.n.id, i]));
      list.style.setProperty('--in', `${inset}px`);
      const line = r => { const i = at.get(r.n.id), j = at.get(r.from), a = X(rows[j].lane), b = X(r.lane), on = r.way; art.append(svg('path', { d: a === b ? `M${a} ${y(j)}V${y(i)}` : `M${a} ${y(j)}C${a} ${y(j) + 26} ${b} ${y(j) + 14} ${b} ${y(j) + 40}V${y(i)}`, stroke: on ? 'var(--honey)' : 'color-mix(in srgb, var(--mute) 50%, transparent)', 'stroke-width': 3, 'stroke-linecap': 'round' })); };
      rows.filter(r => r.from && !r.way).forEach(line); rows.filter(r => r.from && r.way).forEach(line);
      rows.forEach((r, i) => art.append(svg('circle', { cx: X(r.lane), cy: y(i), r: r.n.id === tree.head ? 8 : 6, fill: r.way ? 'var(--honey)' : 'var(--paper)', stroke: r.n.id === tree.head ? 'var(--ink)' : r.way ? 'var(--honey)' : 'var(--mute)', 'stroke-width': r.n.id === tree.head ? 3 : 2 })));
      list.append(art, ...rows.map(r => { const b = btn(`vt-row${r.way ? ' way' : ''}`, null, () => (r.n.id === tree.head ? shut() : void openNode(r.n)), { 'data-node': r.n.id }), t = el('time', '', when(r.n.at), { translate: 'no' }); b.append(el('span', '', r.n.label), r.n.id === tree.head ? el('time', '', '现在') : t); return b; }));
      open('tree', '版本', ...(tree.ask ? [btn('vt-use', '有几版等你选', () => void openChoice())] : []), list);
      list.querySelector(`[data-node="${tree.head}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    async function openNode(n) {
      const diff = el('ul', 'vt-diff'); diff.append(el('li', 'cb-loading'));
      const use = btn('vt-use', '回到这一版，从这里接着剪', () => void go(n.id));
      const foot = el('div', 'vt-foot'); foot.append(btn('vt-back', '返回', () => { host.view(null); openTree(); }), use);
      open('node', n.label, diff, foot);
      host.view(n.id, { name: n.label, tree: true });
      const r = await api(`changes?${q({ from: 'now', to: `node:${n.id}`, lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}`).catch(() => null), list = r?.j.changes;
      if (mode !== 'node') return;
      diff.replaceChildren(...(!list ? [el('li', '', '这一版没留下来')] : !list.length ? [el('li', '', '画面和声音跟现在一样')] : list.slice(0, 6).map(c => { const li = el('li', '', null, { translate: 'no' }); li.append(el('b', '', clock(c.from)), c.text); return li; })), ...(list?.length > 6 ? [el('li', '', `还有 ${list.length - 6} 处`)] : []));
      use.disabled = !list;
    }
    async function go(id, { pick = false, note = '' } = {}) {
      if (working || !id) return;
      working = true; say.lock = true; for (const b of box.querySelectorAll('.vt-use')) { b.disabled = true; b.textContent = '正在换…'; }
      const label = node(id)?.label || '';
      const r = await api('tree/go', { id: host.id(), variant: host.variant(), node: id, ...(pick ? { pick } : {}), ...(note ? { note } : {}) }).catch(() => null);
      working = false; say.lock = false;
      if (!r?.ok) { host.toast(r?.j.error || '没连上，再试一次'); if (mode === 'choice') void openChoice(); else if (mode === 'node') void openNode(node(id)); return; }
      host.toast(r.j.told === false ? '已经换过去了，没通知到 Agent' : pick ? (note ? '选好了，Agent 接着改' : '选好了') : '回到这一版了');
      mode = ''; for (const c of cards) c.close?.(); cards = []; box.hidden = veil.hidden = true; say.close();
      host.went(label); await load();
    }
    return {
      load, get mode() { return mode; }, get tree() { return tree; }, get picked() { return picked; }, shut,
      async open() { if (mode === 'tree') return shut(); if (await load()) openTree(); else host.toast('没连上，再试一次'); },
      // Agent 端出几版来：没在写批注、没点 × 收起过就弹
      async ask(id) { if (!id || id === put || mode || host.busy()) return; if (await load() && tree.ask && !mode && !host.busy()) await openChoice(); },
      choose: () => openChoice(),
    };
  };
})();
