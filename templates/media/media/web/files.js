// 剪辑页右栏的「文件」：左栏目录树（根是这一条的项目目录，点三角展开、点名字看这一层），右边是这一层的子目录和文件，图片、视频出小图。
// 右边双击目录进去；双击文件开查看：视频、音频直接放，图片放大（点一下看原始像素、再点回整张），右边是详情（大小、分辨率、时长、帧率、码率、编码……）和拷贝绝对路径；
// Esc 关，←／→ 看这一层的上一个、下一个（看原始像素时 ←／→ 是左右拨图）；视频先拿大图当封面，网页放不了的格式（ProRes 等）至少看得到画面。窗口回到前面就重读一遍当前这层和已经展开的目录（Agent 可能刚加了文件）。
(() => {
  const q = new URLSearchParams(location.search), id = q.get('id') || '';
  if (q.get('tone') === 'dark') document.documentElement.dataset.mode = 'dark';
  const tree = document.getElementById('tree'), grid = document.getElementById('grid');
  const api = (what, rel) => `/edit/files/${what}?${new URLSearchParams({ id, path: rel })}`;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const spin = () => { const d = el('div', 'cb-loading cb-pane'); d.setAttribute('role', 'status'); d.setAttribute('aria-label', '正在读'); return d; };
  const join = (a, b) => (a ? `${a}/${b}` : b);
  const GLYPH = { folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    audio: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
    text: '<path d="M6 3.5h8.5l3.5 3.5v13.5H6z"/><path d="M9 11.5h6M9 14.5h6M9 17.5h4"/>',
    video: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m10.5 9.5 4 2.5-4 2.5z"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 2.5-2.5L20 18"/>',
    other: '<path d="M6 3.5h8.5l3.5 3.5v13.5H6z"/><path d="M14.5 3.5V7H18"/>' };
  const glyph = kind => `<svg viewBox="0 0 24 24" aria-hidden="true">${GLYPH[kind] || GLYPH.other}</svg>`;
  const size = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
  // 目录不存在（404）是空的；只有连不上、服务出错才算读失败（null）
  async function list(rel) { try { const r = await fetch(api('list', rel)); return r.ok ? await r.json() : r.status === 404 ? { dirs: [], files: [] } : null; } catch { return null; } }
  // 读失败：一句「没连上」加「重试」（等的时候是页面里先放好的转圈）
  const failBox = retry => { const d = el('div', 'cb-fail'), b = el('button', '', '重试'); b.type = 'button'; b.onclick = retry; d.append(el('span', '', '没连上'), b); return d; };

  let current = '';
  const open = new Set(['']);
  // 左栏：一个目录一行，展开的往下列它的子目录
  // 先后几次重画（点了又回到前面）只认最后一次
  let treeRun = 0, gridRun = 0, treeDrawn = false;   // treeDrawn：目录树画出来过（之后再读失败就照旧留着）
  async function drawTree() {
    const run = ++treeRun, rows = []; let rootOk = true;
    async function walk(rel, name, depth) {
      const got = await list(rel);
      if (!rel && !got) rootOk = false;
      rows.push({ rel, name, depth, has: !!got?.dirs.length });
      if (got && open.has(rel)) for (const d of got.dirs) await walk(join(rel, d), d, depth + 1);
    }
    await walk('', id.replace(/^[^:]*:/, '') || '项目', 0);
    if (run !== treeRun) return;
    if (!rootOk) { if (!treeDrawn) tree.replaceChildren(failBox(() => { tree.replaceChildren(spin()); void drawTree(); })); return; }
    treeDrawn = true;
    tree.replaceChildren(...rows.map(r => {
      const row = el('div', 'node'); row.style.setProperty('--depth', r.depth); row.dataset.path = r.rel;
      if (r.rel === current) row.setAttribute('aria-current', 'true');
      const twist = el('button', 'twist'); twist.type = 'button'; twist.setAttribute('aria-label', open.has(r.rel) ? '收起' : '展开');
      if (r.has) { twist.dataset.open = open.has(r.rel) ? '1' : ''; twist.onclick = () => { if (open.has(r.rel)) open.delete(r.rel); else open.add(r.rel); void drawTree(); }; }
      else twist.disabled = true;
      const name = el('button', 'label', r.name); name.translate = !r.rel && !id; name.type = 'button'; name.onclick = () => go(r.rel);
      row.append(twist, name); return row;
    }));
  }
  // 右边：这一层的子目录和文件
  async function drawGrid() {
    const run = ++gridRun, got = await list(current);
    if (run !== gridRun) return;
    if (!got) { grid.replaceChildren(failBox(() => { grid.replaceChildren(spin()); void drawGrid(); })); return; }
    const cells = [];
    for (const d of got.dirs) {
      const c = el('button', 'cell dir'); c.translate = false; c.type = 'button'; c.dataset.name = d;
      const pic = el('span', 'pic'); pic.innerHTML = glyph('folder'); c.append(pic, el('span', 'fname', d));
      c.ondblclick = () => { open.add(current); go(join(current, d)); };
      cells.push(c);
    }
    for (const f of got.files) {
      const c = el('div', 'cell'); c.translate = false; c.dataset.name = f.name; c.dataset.kind = f.kind; c.title = `${f.name}\n${size(f.size)}`;
      const pic = el('span', 'pic');
      if (f.kind === 'image' || f.kind === 'video') {
        const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = `${api('thumb', join(current, f.name))}&at=${f.at}`;
        img.onerror = () => { pic.innerHTML = glyph(f.kind); };
        pic.append(img);
        if (f.kind === 'video') pic.append(el('span', 'play'));
      } else pic.innerHTML = glyph(f.kind);
      c.append(pic, el('span', 'fname', f.name));
      c.ondblclick = () => view(got.files, got.files.indexOf(f));
      cells.push(c);
    }
    grid.replaceChildren(...cells);
  }
  function go(rel) { current = rel; void drawTree(); void drawGrid(); }

  // 查看：整个窗口盖一层，左边是画面或播放器，右边是详情
  const CODEC = { h264: 'H.264', hevc: 'HEVC (H.265)', prores: 'ProRes', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', mjpeg: 'Motion JPEG', aac: 'AAC', mp3: 'MP3', opus: 'Opus', flac: 'FLAC', alac: 'ALAC', pcm_s16le: 'PCM 16 bit', pcm_s24le: 'PCM 24 bit', pcm_f32le: 'PCM 32 bit float' };
  const WEB_IMAGE = /\.(jpe?g|png|webp|gif|bmp)$/i;
  const clock = sec => { const t = Math.round(sec), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
  const when = ms => new Date(ms).toLocaleString('zh-CN', { hour12: false });
  function details(d) {
    const rows = [['大小', size(d.size)]];
    if (d.width && d.height) rows.push(['分辨率', `${d.width} × ${d.height}${d.kind === 'video' ? (d.height > d.width ? '（竖）' : '（横）') : ''}`]);
    if (d.duration) rows.push(['时长', clock(d.duration)]);
    if (d.fps) rows.push(['帧率', `${d.fps} fps`]);
    if (d.bitrate) rows.push(['码率', d.bitrate >= 1e6 ? `${(d.bitrate / 1e6).toFixed(1)} Mbps` : `${Math.round(d.bitrate / 1e3)} kbps`]);
    if (d.vcodec) rows.push(['视频编码', [CODEC[d.vcodec] || d.vcodec, d.vprofile].filter(Boolean).join(' · ')]);
    if (d.bits) rows.push(['色深', `${d.bits} bit${d.hdr ? ` · ${d.hdr}` : ''}`]);
    if (d.acodec) rows.push(['音频', [CODEC[d.acodec] || d.acodec, d.sampleRate && `${d.sampleRate / 1000} kHz`, d.channels && (d.channels === 1 ? '单声道' : d.channels === 2 ? '立体声' : `${d.channels} 声道`)].filter(Boolean).join(' · ')]);
    rows.push(['修改时间', when(d.at)]);
    return rows;
  }
  let viewing = null;
  function closeView() { viewing?.box.remove(); viewing = null; }
  async function view(list, i) {
    closeView();
    const f = list[i], rel = join(current, f.name), box = el('div', 'viewer'), stage = el('div', 'stage'), side = el('aside', 'side');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', f.name); box.tabIndex = -1;
    const shut = el('button', 'shut'); shut.type = 'button'; shut.setAttribute('aria-label', '关闭'); shut.onclick = closeView;
    if (f.kind === 'video') { const v = el('video'); v.controls = true; v.autoplay = true; v.poster = `${api('thumb', rel)}&size=big`; v.src = api('raw', rel); stage.append(v); }
    else if (f.kind === 'audio') { const a = el('audio'); a.controls = true; a.autoplay = true; a.src = api('raw', rel); stage.append(el('span', 'pic big'), a); stage.querySelector('.pic').innerHTML = glyph('audio'); }
    else if (f.kind === 'image') {
      const img = el('img'); img.alt = f.name; img.src = WEB_IMAGE.test(f.name) ? api('raw', rel) : `${api('thumb', rel)}&size=big`;
      img.onclick = () => stage.classList.toggle('actual');
      stage.classList.add('photo'); stage.append(img);
    } else { const p = el('span', 'pic big'); p.innerHTML = glyph(f.kind); stage.append(p); }
    const name = el('h2', 'vname', f.name), table = el('dl', 'facts'), copy = el('button', 'copy-path', '拷贝路径'), where = el('p', 'where');
    name.translate = false; where.translate = false;
    copy.type = 'button'; copy.disabled = true;
    side.append(name, table, where, copy);
    box.append(stage, side, shut);
    document.body.append(box);
    viewing = { box, list, i };
    // 焦点给播放器（空格就是播放、暂停），别的给整层（不落在关闭键上，免得空格、回车把它关了）
    (stage.querySelector('video, audio') || box).focus();
    const r = await fetch(api('info', rel)).catch(() => null), d = r?.ok ? await r.json() : null;
    if (viewing?.box !== box) return;
    for (const [k, v] of details(d || { size: f.size, at: f.at, kind: f.kind })) table.append(el('dt', '', k), el('dd', '', v));
    if (d?.path) {
      where.textContent = d.path; copy.disabled = false;
      copy.onclick = async () => { await navigator.clipboard.writeText(d.path).then(() => { copy.textContent = '已拷贝'; }, () => { copy.textContent = '没拷上'; }); setTimeout(() => { copy.textContent = '拷贝路径'; }, 1500); };
    }
  }
  // 先于播放器接住 ←／→（播放器自己会拿它快进快退）
  window.addEventListener('keydown', e => {
    if (!viewing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); closeView(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !viewing.box.querySelector('.stage.actual')) {
      const n = viewing.i + (e.key === 'ArrowRight' ? 1 : -1);
      if (n >= 0 && n < viewing.list.length) { e.preventDefault(); void view(viewing.list, n); }
    }
  }, true);
  window.addEventListener('focus', () => { void drawTree(); void drawGrid(); });
  go('');
})();
