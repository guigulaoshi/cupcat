// 每条视频的「资料」页：文稿、资料清单（网址点了在浏览器里开，项目里的在页里开）、文档与附件（Markdown 和纯文本排好版读，PDF 页内预览，别的下载），
// 最下面图片按目录分组出小图（点了看大图，←／→ 换上一张下一张，Esc 或点一下关）。窗口回到前面就重读一遍（Agent 可能刚收了新资料）。
(() => {
  const q = new URLSearchParams(location.search);
  const project = q.has('dir') ? { dir: q.get('dir') } : { id: q.get('id') || '' };
  let id = project.id || '';
  const tone = t => { document.documentElement.dataset.mode = t === 'dark' ? 'dark' : 'light'; };
  tone(q.get('tone') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  addEventListener('message', e => { if (e.data?.catbox === 'tone') tone(e.data.tone); });
  const $ = s => document.getElementById(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const files = (what, rel, extra = {}) => `/edit/files/${what}?${new URLSearchParams({ id, path: rel, ...extra })}`;
  // 浏览器自己画不了的图（苹果手机的 HEIC、TIFF）看服务端转好的大图
  const big = rel => (/\.(heic|heif|tiff?)$/i.test(rel) ? files('thumb', rel, { size: 'big' }) : files('raw', rel));
  const docUrl = rel => `/edit/materials/doc?${new URLSearchParams({ ...project, path: rel })}`;
  const fileUrl = (rel, download = false) => `/edit/materials/file?${new URLSearchParams({ ...project, path: rel, ...(download ? { download: '1' } : {}) })}`;

  // —— Markdown 排版用共用的 md.js；文档里的图（![说明](相对路径)）按文档所在目录找，从项目里取；跳不出项目 ——
  const esc = window.cupcatEsc;
  let base = '';
  const under = rel => { const out = []; for (const p of `${base}/${rel}`.split('/')) { if (p === '..') { if (!out.pop()) return ''; } else if (p && p !== '.') out.push(p); } return out.join('/'); };
  const img = (alt, src) => {
    if (/^https?:\/\//.test(src)) return `<a href="${esc(window.cupcatUnesc(src))}" target="_blank" rel="noopener">${alt || src}</a>`;
    const rel = under(window.cupcatUnesc(src));
    return rel ? `<img class="mat-img" src="${esc(big(rel))}" alt="${alt}" data-path="${esc(rel)}" loading="lazy">` : alt;
  };
  const markdown = text => window.cupcatMarkdown(text, { img });

  // —— 读文档 / 预览 PDF ——
  let docSeq = 0;
  const IS_MD = /\.(md|markdown)$/i;
  async function openDoc(rel, name) {
    const seq = ++docSeq;
    // 先翻到阅读区转着圈，读到了再换成文档
    $('reader').classList.remove('pdf');
    $('doc-name').textContent = name || rel;
    if ($('doc-open')) $('doc-open').hidden = true;
    $('doc').replaceChildren(spinner());
    $('list').hidden = true; $('reader').hidden = false; scrollTo(0, 0); $('reader').scrollTop = 0;
    const r = await fetch(docUrl(rel), { cache: 'no-store' }).catch(() => null);
    const text = r?.ok ? await r.text().catch(() => null) : null;
    if (seq !== docSeq) return;   // 等的时候换了一篇或点了返回
    base = rel.split('/').slice(0, -1).join('/');
    if (text == null) cant();
    else {
      // 只有文档正文不翻；页面自己的提示放在它外面，英文界面跟着换
      const body = el('div'); body.translate = false;
      body.innerHTML = IS_MD.test(rel) ? markdown(text) : `<pre class="mat-plain">${esc(text)}</pre>`;
      $('doc').replaceChildren(body);
    }
    $('list').hidden = true; $('reader').hidden = false; scrollTo(0, 0); $('reader').scrollTop = 0;
  }
  // 先问一声还在不在：'ok' 在，'gone' 服务说没有，'off' 没问到（断网、电脑没开）。不在就说打不开，不让浏览器把服务的报错原样画出来
  const there = (rel, signal) => fetch(fileUrl(rel, true), { method: 'HEAD', cache: 'no-store', signal }).then(r => (r.ok ? 'ok' : 'gone'), () => 'off');
  // 手机、平板上有离线缓存（platform/web/sw.js）：没问到也能拿存着的那份，没存过的由它给说明页
  const hasKept = () => !!navigator.serviceWorker?.controller;
  const cant = () => $('doc').replaceChildren(el('p', 'mat-none', '这篇文档打不开了'));
  // 安卓的网页组件画不了 PDF
  const noPdf = /Android/i.test(navigator.userAgent);
  async function download(rel, name) {
    const got = await there(rel, hasKept() ? AbortSignal.timeout(5000) : undefined);
    if (got === 'ok' || (got === 'off' && hasKept())) { const a = el('a'); a.href = fileUrl(rel, true); a.target = '_blank'; a.rel = 'noopener'; a.click(); return; }
    docSeq++; $('reader').classList.remove('pdf'); $('doc-name').textContent = name || rel; $('doc-open').hidden = true;
    cant(); $('list').hidden = true; $('reader').hidden = false;
  }
  async function openPdf(rel, name) {
    const seq = ++docSeq, src = fileUrl(rel);
    $('reader').classList.add('pdf');
    $('doc-name').textContent = name || rel;
    $('doc-open').hidden = true;
    $('doc').replaceChildren(spinner());
    $('list').hidden = true; $('reader').hidden = false; scrollTo(0, 0); $('reader').scrollTop = 0;
    const got = await there(rel, hasKept() ? AbortSignal.timeout(5000) : undefined);
    if (seq !== docSeq) return;
    if (got === 'gone' || (got === 'off' && !hasKept())) { $('reader').classList.remove('pdf'); return cant(); }
    if (noPdf) {
      $('reader').classList.remove('pdf');
      const b = el('button', 'mat-back', '下载'); b.type = 'button'; b.onclick = () => void download(rel, name);
      $('doc').replaceChildren(el('p', 'mat-none', '这台设备不能在页里看 PDF，下载后用别的应用打开。'), b);
      return;
    }
    $('doc-open').href = src; $('doc-open').hidden = false;
    const frame = document.createElement('iframe');
    frame.className = 'mat-pdf';
    frame.src = src;
    frame.title = name || rel;
    $('doc').replaceChildren(frame);
  }
  function openEntry(item) {
    const kind = item.kind || (/\.pdf$/i.test(item.path) ? 'pdf' : /\.(md|markdown|txt|srt|vtt|csv|tsv|json)$/i.test(item.path) ? 'doc' : 'file');
    if (kind === 'doc') openDoc(item.path, item.name);
    else if (kind === 'pdf') openPdf(item.path, item.name);
    else void download(item.path, item.name);
  }
  $('doc').onclick = e => {
    const t = e.target.closest('img.mat-img'); if (!t) return;
    const list = [...$('doc').querySelectorAll('img.mat-img')];
    zoom(list.map(n => ({ path: n.dataset.path, name: n.dataset.path.split('/').pop() })), list.indexOf(t));
  };
  $('back').onclick = () => { docSeq++; $('reader').classList.remove('pdf'); $('doc').replaceChildren(); $('reader').hidden = true; $('list').hidden = false; };

  // —— 看大图 ——
  let shown = [], at = -1;
  function zoom(list, i) {
    shown = list; at = i;
    const f = list[i];
    $('zoom-img').src = big(f.path); $('zoom-img').alt = f.name; $('zoom-name').textContent = f.path;
    if (!$('zoom').open) $('zoom').showModal();
  }
  const unzoom = () => $('zoom').close();
  $('zoom').addEventListener('close', () => $('zoom-img').removeAttribute('src'));
  $('zoom').onclick = unzoom;
  addEventListener('keydown', e => {
    if ($('zoom').open) {
      if (e.key === 'ArrowRight' && at < shown.length - 1) zoom(shown, at + 1);
      else if (e.key === 'ArrowLeft' && at > 0) zoom(shown, at - 1);
      return;
    }
    if (e.key === 'Escape' && !$('reader').hidden) $('back').click();
  });

  // —— 等数据：蜂蜜色转圈；头一次就读失败写「没连上」加「重试」，不画成「还没有收集资料」 ——
  const spinner = () => { const d = el('div', 'cb-loading cb-page'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
  let listed = false;

  // —— 列表 ——
  const dateLocale = () => {
    const l = window.cupcatLang?.() || q.get('lang') || (() => { try { return localStorage.getItem('catbox.lang'); } catch { return ''; } })() || (/^zh/i.test(navigator.language || '') ? 'zh' : 'en');
    return l === 'en' ? 'en-US' : 'zh-CN';
  };
  const fmtDate = at => new Date(at).toLocaleDateString(dateLocale(), { month: 'numeric', day: 'numeric' });
  const section = (title, count) => { const s = el('section', 'mat-sec'), h = el('h2', null, title); if (count != null) h.append(el('span', 'mat-count', String(count))); s.append(h); return s; };
  let sent = 0, seen = 0;   // 问的先后：后问的已经画上了，先问的晚到就不用
  async function draw() {
    const n = ++sent; let d;
    if (!project.dir && !project.id) {
      d = { scripts: [], links: [], docs: [], images: [] };
    } else {
      const r = await fetch(`/edit/materials/data?${new URLSearchParams(project)}`, { cache: 'no-store' }).catch(() => null);
      // 没有这条视频（404）是空的；只有连不上、服务出错才算读失败
      d = r?.ok ? await r.json().catch(() => null) : r?.status === 404 ? { links: [], docs: [], images: [] } : null;
    }
    const list = $('list'), out = [];
    if (!d) {
      if (!listed) { const f = el('div', 'cb-fail'), b = el('button', null, '重试'); b.type = 'button'; b.onclick = () => { list.replaceChildren(spinner()); draw(); }; f.append(el('span', null, '没连上'), b); list.replaceChildren(f); }
      return;
    }
    if (n < seen) return;
    seen = n; id = d.id || id;
    listed = true;
    if (!d.scripts?.length && !d.links.length && !d.docs.length && !d.images.length) {
      const empty = el('div', 'mat-empty');
      empty.append(el('p', 'mat-empty-title', '还没有收集资料'), el('p', null, '这条视频目录里的文稿、文档、PDF、截图、配图等资料（音视频除外）和上下文的「资料」清单都会自动列在这里。'));
      list.replaceChildren(empty);
      return;
    }
    if (d.scripts?.length) {
      const s = section('文稿', d.scripts.length), box = el('div', 'mat-docs');
      for (const f of d.scripts) {
        const b = el('button', 'mat-docrow'); b.type = 'button';
        const dir = f.path.includes('/') ? f.path.replace(/\/[^/]+$/, '') + '/' : '';
        const n = el('b', null, f.name), p = el('span', 'mat-where', dir);
        n.translate = false; p.translate = false;
        b.append(n, p, el('span', 'mat-when', fmtDate(f.at)));
        b.onclick = () => openEntry(f);
        box.append(b);
      }
      s.append(box); out.push(s);
    }
    if (d.links.length) {
      const s = section('资料清单'), box = el('div', 'mat-links');
      for (const l of d.links) {
        const card = el(l.url || l.path ? 'button' : 'div', 'mat-link');
        if (card.tagName === 'BUTTON') card.type = 'button';
        const name = el('b', null, l.name); name.translate = false;
        const where = el('span', 'mat-where', l.url ? l.url.replace(/^https?:\/\//, '') : l.where); where.translate = false;
        card.append(name, where);
        if (l.when) { const w = el('span', 'mat-when', l.when); w.translate = false; card.append(w); }
        if (l.url) card.onclick = () => { if (/^https?:\/\//i.test(l.url)) window.open(l.url, '_blank', 'noopener'); };
        else if (l.kind === 'doc') card.onclick = () => openDoc(l.path, l.name);
        else if (l.kind === 'pdf') card.onclick = () => openPdf(l.path, l.name);
        else if (l.kind === 'image') card.onclick = () => zoom([{ path: l.path, name: l.name }], 0);
        else if (l.path) card.onclick = () => void download(l.path, l.name);
        box.append(card);
      }
      s.append(box); out.push(s);
    }
    if (d.docs.length) {
      const s = section('文档与附件', d.docs.length), box = el('div', 'mat-docs');
      for (const f of d.docs) {
        const b = el('button', 'mat-docrow'); b.type = 'button';
        const dir = f.path.includes('/') ? f.path.replace(/\/[^/]+$/, '') + '/' : '';
        const n = el('b', null, f.name), p = el('span', 'mat-where', dir);
        n.translate = false; p.translate = false;
        b.append(n, p, el('span', 'mat-when', fmtDate(f.at)));
        b.onclick = () => openEntry(f);
        box.append(b);
      }
      s.append(box); out.push(s);
    }
    if (d.images.length) {
      const total = d.images.reduce((n, g) => n + g.items.length, 0), s = section('图片', total);
      for (const g of d.images) {
        const h = el('h3', 'mat-dir', g.dir === '/' ? './' : g.dir + '/'); h.translate = false;
        const grid = el('div', 'mat-grid');
        g.items.forEach((f, i) => {
          const b = el('button', 'mat-pic'); b.type = 'button'; b.title = f.name;
          const img = el('img'); img.loading = 'lazy'; img.alt = f.name; img.src = files('thumb', f.path);
          b.append(img); b.onclick = () => zoom(g.items, i);
          grid.append(b);
        });
        s.append(h, grid);
      }
      out.push(s);
    }
    if (d.cut) out.push(el('p', 'mat-none', '文件太多或放得太深，只列了一部分。'));
    list.replaceChildren(...out);
  }
  addEventListener('cupcatlang', () => { if (!$('list').hidden && listed) void draw(); });
  addEventListener('focus', () => { if (!$('list').hidden) void draw(); });
  addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on && !$('list').hidden) void draw(); });   // 猫窝右栏里切回这一页不会有 focus
  void draw();
})();
