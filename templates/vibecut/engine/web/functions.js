// 剪辑的功能清单：列出所有靠外部的库、模型、服务做的功能（降噪、抠像……），每个现在用的是哪种实现、装没装；点开看是怎么做的、还能换成哪几种。
// 「更改」不在这里改：变成用户自己的一句话发给这条视频的对话，由 Agent 来换（engine/tools/functions.mjs）。
// 电脑剪辑页（app.js）、手机预览页（media/cut/film.js）和自媒体的设置（media/web/settings.js）共用，挂在 window.cutFunctions：
//   open({ where }) 弹出整页的功能清单；mount(盒子, { where }) 放进别的页面里。where() 给 { file } 或 { id }，说的是哪条视频；没有就发给自媒体那段对话。
window.cutFunctions = (() => {
  const el = (tag, cls = '', text = null, attrs = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const btn = (cls, text, onClick, attrs = {}) => { const b = el('button', cls, text, { type: 'button', ...attrs }); b.onclick = onClick; return b; };
  const raw = (tag, cls, text) => el(tag, cls, text, { translate: 'no' });   // 功能表里的字自带中英文，不经语言表
  const CSS = `.fns{--f-bg:#fff;--f-ink:#14151a;--f-dim:#6d7180;--f-line:#e7e8ec;--f-wash:#f4f5f7;--f-bad:#b3261e;position:relative;min-height:220px;color:var(--f-ink);font-size:14px;line-height:1.55;user-select:text}
:root[data-mode=dark] .fns{--f-bg:#16171c;--f-ink:#eceef2;--f-dim:#9da1ad;--f-line:#2c2f37;--f-wash:#22242c;--f-bad:#ff8f86}
.fns button{font:inherit;color:inherit;cursor:pointer;white-space:nowrap}.fns button:active:not(:disabled){opacity:.6}.fns button:disabled{cursor:default}
.fns h3{margin:22px 0 4px;color:var(--f-dim);font-size:12.5px;font-weight:600}.fns h3:first-child{margin-top:0}
.fns .fn-row{display:flex;align-items:center;gap:14px;width:100%;min-height:54px;padding:9px 0;border:0;border-top:1px solid var(--f-line);border-radius:0;background:none;text-align:left;white-space:normal}.fns h3+.fn-row{border-top:0}
.fn-what{flex:1;min-width:0}.fn-what b,.fn-now b{display:block;font-weight:600}.fn-what span,.fn-now span{display:block;color:var(--f-dim);font-size:12.5px}
.fn-now{flex:0 1 38%;min-width:0;text-align:right;overflow-wrap:anywhere}.fn-now b{font-weight:400}.fns .bad{color:var(--f-bad)}
.fn-row::after{content:"";flex:none;margin-right:3px;width:7px;height:7px;border:solid var(--f-dim);border-width:1.5px 1.5px 0 0;transform:rotate(45deg)}
.fn-top{display:flex;align-items:center;gap:10px;margin-bottom:6px}.fns .fn-back{flex:none;width:36px;height:36px;margin-left:-10px;padding:0;border:0;background:none}.fn-back::before{content:"";display:block;width:9px;height:9px;margin:auto;border:solid currentColor;border-width:0 0 2px 2px;transform:translateX(2px) rotate(45deg)}
.fn-top h2{flex:1;min-width:0;margin:0;font-size:17px;font-weight:700}.fn-about{margin:0 0 4px;color:var(--f-dim)}
.fns .fn-go{flex:none;min-height:36px;padding:0 16px;border:0;border-radius:99px;background:#f5b92e;color:#2b1f00;font-weight:600}.fns .fn-alt{flex:none;min-height:34px;padding:0 14px;border:1px solid var(--f-line);border-radius:99px;background:var(--f-bg)}.fns .fn-go:disabled,.fns .fn-alt:disabled{opacity:.55}
.fn-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);margin:0}.fn-facts dt,.fn-facts dd{margin:0;padding:8px 0;border-top:1px solid var(--f-line)}.fn-facts dt{padding-right:20px;color:var(--f-dim);white-space:nowrap}.fn-facts>:nth-child(-n+2){border-top:0}.fn-facts dd{overflow-wrap:anywhere}
.fn-use+.fn-use{margin-top:4px}.fn-use span{color:var(--f-dim)}.fn-how{margin:0;padding-left:1.5em}.fn-how li{padding:3px 0}.fn-how li::marker{color:var(--f-dim);font-variant-numeric:tabular-nums}
.fn-impl{display:flex;align-items:center;gap:14px;padding:11px 0;border-top:1px solid var(--f-line)}h3+.fn-impl{border-top:0}
.fn-say{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:12px;margin:0 0 10px;padding:9px 12px;border-radius:8px;background:var(--f-wash);overflow-wrap:anywhere}.fn-say span{flex:1;min-width:0}.fn-say[hidden]{display:none}
.fn-fail{display:flex;flex-direction:column;align-items:center;gap:12px;padding:60px 16px;color:var(--f-dim);text-align:center}
#fn-dialog{box-sizing:border-box;width:min(760px,92vw);height:min(820px,88vh);max-width:none;max-height:none;padding:0;border:1px solid var(--line,#e7e8ec);border-radius:12px;background:#fff;overflow:hidden}:root[data-mode=dark] #fn-dialog{border-color:#2c2f37;background:#16171c}#fn-dialog[open]{display:flex;flex-direction:column}#fn-dialog::backdrop{background:rgb(0 0 0/.45)}
.fn-head{flex:none;display:flex;align-items:center;justify-content:space-between;padding:10px 12px 10px 22px;border-bottom:1px solid #e7e8ec;color:#14151a}:root[data-mode=dark] .fn-head{border-color:#2c2f37;color:#eceef2}.fn-head b{font-size:16px}.fn-x{width:38px;height:38px;padding:0;border:0;background:none;color:inherit;font-size:24px;line-height:1;cursor:pointer}.fn-x:active{opacity:.6}
#fn-dialog .fns{flex:1;min-height:0;overflow-y:auto;padding:16px 22px 28px;outline:0}
@media (max-width:640px){#fn-dialog{inset:0;width:100vw;height:100dvh;border:0;border-radius:0;padding:var(--safe-top,0px) var(--safe-right,0px) 0 var(--safe-left,0px)}#fn-dialog .fns{padding:14px 16px calc(24px + max(env(safe-area-inset-bottom,0px),var(--safe-bottom,0px)))}.fn-head{padding:6px 6px 6px 16px}.fn-head .fn-x{width:44px;height:44px}.fn-head{padding-right:calc(6px + var(--safe-exit,0px))}.fn-now{flex-basis:42%}.fns .fn-back{width:44px;height:44px;margin-left:-14px}.fns .fn-go,.fns .fn-alt{min-height:40px}}`;
  const en = () => window.cupcatLang?.() === 'en';
  const tr = (o, k) => (en() && (k === 'text' ? o.en : o.en?.[k])) || o[k] || '';
  const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n ? `${Math.max(1, Math.round(n / 1e3))} KB` : '');
  const state = x => (x.problem ? '用不了' : x.service ? '在线服务' : x.here === false ? '没装好' : x.here ? '已装' : '看不出装没装');
  const isBad = x => !!x.problem || x.here === false;

  function mount(root, { where = () => ({}), keep = '' } = {}) {
    if (!document.getElementById('fn-css')) document.head.append(el('style', '', CSS, { id: 'fn-css' }));
    root.classList.add('fns'); root.tabIndex = -1;
    let data = null, failed = false, at = (keep && window.catboxKeep?.get(keep)) || '', busy = '', said = null, turn = 0, sent = false, scroll = 0;
    const go = id => { if (!at) scroll = root.scrollTop; at = id; said = null; if (keep) window.catboxKeep?.set(keep, id); draw(); root.scrollTop = id ? 0 : scroll; root.focus({ preventScroll: true }); };
    async function load() {
      const mine = ++turn;
      const r = await fetch('/edit/cut/functions', { cache: 'no-store' }).then(x => (x.ok ? x.json() : null)).catch(() => null);
      if (mine !== turn) return;
      failed = !r?.functions;
      if (r?.functions) { const was = JSON.stringify(data); data = r; if (JSON.stringify(r) === was) return; } else if (data) return;   // 有旧的就留着旧的
      draw();
    }
    async function ask(f, to = '') {
      if (busy) return;
      busy = to || '*'; said = null; draw();
      const r = await fetch('/edit/cut/functions/ask', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify({ function: f.id, to, lang: en() ? 'en' : 'zh', ...where() }) }).catch(() => null), j = r ? await r.json().catch(() => ({})) : {};
      busy = ''; sent ||= !!r?.ok;
      said = !r ? { bad: true, text: '没连上，没发出去，连上了再点' } : r.ok ? { text: j.busy ? '已排进对话，等它忙完手上的就来改' : '已发给对话，到对话里接着说' }
        : j.words ? { text: '这里没有对应的对话，把这段话复制给你的 Agent', copy: j.words } : { bad: true, text: '没发出去，对话可能在等你回答，看一眼再试' };
      draw();
    }
    const sayRow = () => {
      if (!said) return null;
      const box = el('div', said.bad ? 'fn-say bad' : 'fn-say', null, { role: 'status' }), words = said.copy;
      box.append(el('span', '', said.text));
      if (words) { const b = btn('fn-alt', '复制', async () => { try { await navigator.clipboard.writeText(words); } catch { const t = el('textarea'); t.value = words; root.append(t); t.select(); document.execCommand('copy'); t.remove(); } b.textContent = '已复制'; }); box.append(b); }
      return box;
    };
    const nowOf = f => f.impls.find(x => x.id === f.chosen);
    function list() {
      const out = [];
      if (data.error) out.push(raw('p', 'bad', data.error));
      for (const c of data.categories) {
        const mine = data.functions.filter(f => f.category === c.id); if (!mine.length) continue;
        out.push(raw('h3', '', en() ? c.en : c.name));
        for (const f of mine) {
          const x = nowOf(f), row = btn('fn-row', null, () => go(f.id), { 'data-fn': f.id }), what = el('span', 'fn-what'), now = el('span', 'fn-now');
          what.append(raw('b', '', tr(f, 'name')), raw('span', '', tr(f, 'about')));
          now.append(raw('b', '', x ? tr(x, 'by') : f.chosen), el('span', !x || isBad(x) ? 'bad' : '', x ? state(x) : '不在了'));
          row.append(what, now); out.push(row);
        }
      }
      if (data.broken.length) { out.push(el('h3', '', '放错了、用不了的')); for (const b of data.broken) { const r = el('div', 'fn-impl'), w = el('span', 'fn-what'); w.append(raw('b', '', b.dir.split(/[\\/]/).pop()), raw('span', '', b.errors.join('；'))); r.append(w); out.push(r); } }
      return out;
    }
    function facts(x) {
      const dl = el('dl', 'fn-facts'), add = (k, ...v) => { const d = el('dd'); d.append(...v); dl.append(el('dt', '', k), d); };
      const st = el('span', isBad(x) ? 'bad' : '', state(x)), here = [st]; if (x.problem) here.push(raw('div', 'bad', x.problem));
      add('状态', ...here);
      if (x.uses.length) add('用了什么', ...x.uses.map(u => { const d = el('div', 'fn-use'), bits = [(en() && u.licenseEn) || u.license, size(u.size)].filter(Boolean).join(' · '); d.append(raw('b', '', tr({ ...u, text: u.name }, 'text'))); d.firstChild.style.fontWeight = 400; if (bits) d.append(' ', raw('span', '', bits)); if (u.here === false) d.append(' ', el('span', 'bad', '没装')); return d; }));
      if (x.size) add('占地方', raw('span', '', size(x.size)));
      if (x.speed) add('快慢', raw('span', '', tr(x, 'speed')));
      if (!x.service) add('商用', el('span', x.commercial ? '' : 'bad', x.commercial ? '能商用' : '不能商用'));
      return dl;
    }
    function one(f) {
      const x = nowOf(f), top = el('div', 'fn-top'), others = f.impls.filter(y => y !== x);
      top.append(btn('fn-back', null, () => go(''), { 'aria-label': '返回' }), raw('h2', '', tr(f, 'name')), btn('fn-go', '更改', () => ask(f), { 'aria-busy': String(busy === '*'), ...(busy ? { disabled: '' } : {}) }));
      const out = [top, raw('p', 'fn-about', tr(f, 'about'))];
      out.push(el('h3', '', '现在用的'));
      const main = el('div', 'fn-impl'), w = el('span', 'fn-what');
      if (x) { w.append(raw('b', '', tr(x, 'by')), raw('span', '', tr(x, 'about'))); main.append(w); if (x.id === f.default) main.append(el('span', '', '默认')); else if (x.own) main.append(el('span', '', '自己做的')); } else { w.append(raw('b', '', f.chosen), raw('span', 'bad', f.problem)); main.append(w); }
      out.push(main);
      if (x) {
        if (x.how.length) { const ol = raw('ol', 'fn-how'); for (const t of (en() && x.en.how) || x.how) ol.append(el('li', '', t)); out.push(el('h3', '', '怎么做的'), ol); }
        out.push(el('h3', '', '详情'), facts(x));
      }
      if (others.length) {
        out.push(el('h3', '', '还能换成'));
        for (const y of others) {
          const r = el('div', 'fn-impl', null, { 'data-impl': y.id }), t = el('span', 'fn-what'), more = el('span');
          t.append(raw('b', '', tr(y, 'by')), raw('span', '', tr(y, 'about')));
          const bits = [[state(y), isBad(y)], ...(y.size ? [[size(y.size), false]] : []), ...(y.commercial ? [] : [['不能商用', true]]), ...(y.own ? [['自己做的', false]] : []), ...(y.id === f.default ? [['默认', false]] : [])];
          bits.forEach(([k, bad], i) => { if (i) more.append(' · '); const s = el('span', bad ? 'bad' : '', k); s.style.display = 'inline'; more.append(s); });
          t.append(more); if (y.problem) t.append(raw('span', 'bad', y.problem));
          r.append(t); if (!y.problem) r.append(btn('fn-alt', '换成它', () => ask(f, y.id), { 'aria-busy': String(busy === y.id), ...(busy ? { disabled: '' } : {}) }));
          out.push(r);
        }
      }
      return out;
    }
    function draw() {
      if (!data) {
        if (!failed) { root.replaceChildren(el('div', 'cb-loading cb-pane', null, { role: 'status', 'aria-label': '正在读' })); return; }
        const box = el('div', 'fn-fail', null, { role: 'alert' }); box.append(el('span', '', '没连上，功能没读出来'), btn('fn-alt', '重试', () => { failed = false; draw(); void load(); }));
        root.replaceChildren(box); return;
      }
      const f = at && data.functions.find(y => y.id === at); if (!f) at = '';
      const top = root.scrollTop, say = sayRow();
      root.replaceChildren(...(say ? [say] : []), ...(f ? one(f) : list())); root.scrollTop = top;
    }
    // Agent 在对话里换了：回到这一页、鼠标移进来时再看一眼
    const again = () => { if (root.isConnected && document.visibilityState === 'visible') void load(); }, hover = () => { if (sent) again(); }, relang = () => draw();
    addEventListener('focus', again); document.addEventListener('visibilitychange', again); root.addEventListener('pointerenter', hover); addEventListener('cupcatlang', relang);
    draw(); void load();
    return { back: () => { if (!at) return false; go(''); return true; }, close: () => { removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); removeEventListener('cupcatlang', relang); } };
  }

  function open({ where } = {}) {
    if (document.getElementById('fn-dialog')) return;
    const dialog = el('dialog', '', null, { id: 'fn-dialog', 'aria-label': '功能', 'data-overlay': '' }), head = el('div', 'fn-head'), box = el('div');
    head.append(el('b', '', '功能'), btn('fn-x', '×', () => dialog.close(), { 'aria-label': '关闭' }));
    dialog.append(head, box); document.body.append(dialog);
    const page = mount(box, { where, keep: 'fn-at' });
    window.catboxKeep?.set('fn-open', true);
    // Esc、外壳的返回：在详情里先退回列表
    dialog.addEventListener('cancel', e => { if (page.back()) e.preventDefault(); });
    dialog.addEventListener('catboxback', () => { if (!page.back()) dialog.close(); });
    dialog.addEventListener('close', () => { page.close(); dialog.remove(); window.catboxKeep?.set('fn-open', false); window.catboxKeep?.set('fn-at', ''); });
    // 页面自己的快捷键（空格播放这些）不跟着动
    dialog.addEventListener('keydown', e => e.stopPropagation());
    dialog.showModal(); box.focus({ preventScroll: true });
  }
  // 刷新前开着的接着开
  const reopen = opts => { if (window.catboxKeep?.get('fn-open')) open(opts); };
  return { open, mount, reopen };
})();
