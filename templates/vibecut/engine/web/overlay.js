// 把 HTML 动画（engine/GRAPHICS.md）叠进播放画面：每段动画一个隔离的 iframe，跟画布按工程里的先后一层层叠（画布画不了 iframe，动画上面还有画面、字时另开一张画布垫在它上面）。
// 电脑的播放器（preview.js）和手机的预览都用这一个。box 是铺满画面的定位容器，画幅比例跟工程一样。
import { frameLayers, frameTexts } from '../core/render.mjs';
import { filesIn, graphicProblem, graphicSpec, isGraphic, swapFiles, timestampAt } from '../core/graphics.mjs';
import { characteristicsOf } from '../core/graphic-host.mjs';
import { drawText } from './text.js';

// 停着时最多等一帧多久（头一次载入要准备，等得久些）；提前几秒载入
const READY_MS = 45000, DRAWN_MS = 5000, AHEAD_S = 2;
// 框里那一页载完了却一直没打招呼（断网、服务重启：框里是错误页）：等这么久就算没载成，重新载。眼前要用的隔一会儿再载，越隔越久；提前载的先放下，过一阵再来
const HELLO_MS = 3000, AGAIN_MS = 500, AGAIN_MAX = 8000, LATER_MS = 15000;
// 用过的框留着，跳回来马上有（隔离的框里浏览器不留缓存，拆了就要全部重新下）：一共最多 most 个，最久没用的先拆；提前载入时最近看过的这么几个不许挤掉
const RECENT = 3;

const asData = async src => { const r = await fetch(src); if (!r.ok) throw Object.assign(new Error('参数里的图片读不到'), { gone: r.status < 500 }); const b = await r.blob(); return new Promise((go, no) => { const f = new FileReader(); f.onload = () => go(f.result); f.onerror = no; f.readAsDataURL(b); }); };

// srcOf(工程里的地址) 是送动画、送参数图片的地址；base 是最底下那张画布（没有就全用自己开的透明画布）；onBad(片段编号, 说明) 动画出错时叫一次；
// 提前载的时候就出错的先不叫，放到那一段才叫，也不再提前载它。
// text(ctx, 工程, 片段) 画一条字，不给就用 drawText；onReady() 有一段刚画出来时叫
export function createOverlay(box, { srcOf, base = null, onBad = () => {}, text = drawText, most = 10, onReady = () => {} }) {
  // broken：出过错的（按 key），不再提前载；later：没载成的几点以后再提前载
  const frames = new Map(), sheets = [], broken = new Set(), later = new Map();
  let seq = 0, uses = 0;
  // 动画不能把自己的框跳到别处去：这一页只许框里打开送动画的地址
  if (!document.querySelector('meta[data-graphics]')) {
    const m = document.createElement('meta'), u = new URL(srcOf('graphics/x'), location.href);
    m.httpEquiv = 'Content-Security-Policy'; m.content = `frame-src ${u.origin}${u.pathname} ${u.href.split('/vibecut/')[0].split('/edit/')[0]}/vibecut/graphic/`; m.dataset.graphics = '';
    document.head.append(m);
  }
  const post = (x, m) => x.el.contentWindow?.postMessage({ vibecutGraphic: 1, ...m }, '*');
  const done = (x, upTo = Infinity) => { x.waits = x.waits.filter(w => { if (w.n > upTo) return true; clearTimeout(w.timer); w.go(); return false; }); };
  const loaded = x => { x.loaded?.(); x.loaded = null; };
  const tell = x => { if (!x.told) { x.told = true; onBad(x.id, x.bad); } };
  const fail = (x, why) => { if (x.bad) return; clearTimeout(x.watch); x.bad = why; done(x); loaded(x); broken.add(x.key); if (x.seen) tell(x); };
  // 不管停着放着、有没有人在等，每一步都限时。页面在后台时浏览器不给它画，不算它慢
  const limit = (x, ms, over) => { clearTimeout(x.watch); x.watch = setTimeout(() => { if (frames.get(x.id) !== x || x.bad) return; if (document.hidden) limit(x, ms, over); else over(); }, ms); };
  const load = x => { x.hello = x.ready = false; limit(x, READY_MS, () => lose(x)); x.el.src = x.src; };
  // 没载成（不是动画自己的错）
  function lose(x) {
    if (!x.used) { later.set(x.key, performance.now() + LATER_MS); return drop(x.id); }
    x.tries = (x.tries || 0) + 1; limit(x, Math.min(AGAIN_MAX, AGAIN_MS * 2 ** x.tries), () => load(x));
  }
  const onMessage = async e => {
    const d = e.data?.vibecutGraphic ? e.data : null, x = d && [...frames.values()].find(v => v.el.contentWindow === e.source);
    if (!x) return;
    if (d.hello) {
      if (x.hello) return fail(x, '动画自己换了页面');
      x.hello = true; limit(x, READY_MS, () => fail(x, '动画太久没准备好'));
      try { const map = new Map(await Promise.all([...filesIn(x.inputs)].map(async u => [u, await asData(srcOf(u))]))); post(x, { init: { ...swapFiles(x.inputs, map), characteristics: characteristicsOf(x.spec) } }); } catch (err) { if (x.bad || frames.get(x.id) !== x) return; if (err.gone) fail(x, err.message); else lose(x); }
    } else if (d.error) fail(x, d.error);
    else if (d.ready) { x.ready = true; x.tries = 0; if (x.drawn) clearTimeout(x.watch); else limit(x, DRAWN_MS, () => fail(x, '动画画一帧太久')); if (x.last) { x.last = { t: x.last.t, n: x.last.n ?? ++seq }; post(x, x.last); } }   // 带上编号：头一次画好了会回一声
    else if (d.n) { done(x, d.n); if (!x.drawn) { x.drawn = true; clearTimeout(x.watch); loaded(x); onReady(); } }
  };
  addEventListener('message', onMessage);
  const needOf = (p, c) => { const m = p.media[c.media], spec = graphicSpec(m.requirements, p), inputs = { data: c.props.data ?? {}, schedule: c.props.schedule ?? [] }; return { m, spec, inputs, key: JSON.stringify([m.url, inputs, spec]) }; };
  function frameOf(p, c) {
    const { m, spec, inputs, key } = needOf(p, c);
    let x = frames.get(c.id);
    if (x?.key === key) return x;
    if (x) drop(c.id);
    x = null;
    const el = document.createElement('iframe');
    el.setAttribute('sandbox', 'allow-scripts'); el.setAttribute('aria-hidden', 'true'); el.tabIndex = -1;
    // 框里框外的深浅色写成一样的，浏览器才让它透明；没轮到时用 opacity 藏（visibility: hidden 的框浏览器会停掉它的帧）
    el.style.cssText = `position:absolute;left:0;top:0;width:${spec?.width}px;height:${spec?.height}px;border:0;background:transparent;pointer-events:none;transform-origin:0 0;opacity:0;color-scheme:light;max-width:none;max-height:none`;
    x = { id: c.id, el, key, spec, inputs, hello: false, ready: false, drawn: false, used: 0, seen: false, told: false, watch: 0, src: '', loaded: null, bad: '', last: null, waits: [] };
    frames.set(c.id, x);
    const why = spec ? graphicProblem(p, c) : '动画必须联网，这里画不了';
    if (why) fail(x, why); else {
      x.src = srcOf(m.url); load(x); box.append(el);
      el.addEventListener('load', () => { if (!x.hello && !x.bad) limit(x, HELLO_MS, () => lose(x)); });
    }
    return x;
  }
  function drop(id) { const x = frames.get(id); if (!x) return; frames.delete(id); clearTimeout(x.watch); x.el.remove(); done(x); loaded(x); }
  // 叫它画第 t 毫秒；wait 时回一个 Promise，画好（或者出错、等太久）才算完
  function seek(x, t, wait) {
    if (x.bad) return null;
    if (!wait) { if (x.last?.t !== t) { done(x);   // 接着放了：等准确一帧的不用再等
      x.last = { t }; if (x.ready) post(x, x.last); } return null; }
    const n = ++seq, was = x.ready;
    x.last = { t, n };
    if (was) post(x, x.last);
    return new Promise(go => { x.waits.push({ n, go, timer: setTimeout(() => fail(x, was ? '动画画一帧太久' : '动画太久没准备好'), was ? DRAWN_MS : READY_MS) }); });
  }
  function sheet(i, p) {
    if (base && i === 0) return base;
    let el = sheets[i];
    if (!el) { el = sheets[i] = document.createElement('canvas'); el.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;background:transparent;max-width:none;max-height:none'; box.append(el); }
    if (el.width !== p.width || el.height !== p.height) { el.width = p.width; el.height = p.height; } else el.getContext('2d').clearRect(0, 0, el.width, el.height);
    el.style.display = 'block';
    return el;
  }
  const clipsOf = p => p.tracks.filter(t => t.type === 'video' && !t.hidden).flatMap(t => t.items.filter(c => c.enabled && c.media && isGraphic(p.media[c.media])));
  // 离第 f 帧多远：往后的近，看过去了的算远些
  const span = (c, f) => (c.start > f ? c.start - f : Math.max(0, f - c.start - c.duration + 1) * 3);
  return {
    // 第 f 帧看得见的动画里还有没画出来的吗（出错的不算，它不会来了）
    pending: (p, f) => frameLayers(p, f).some(l => { if (!isGraphic(p.media[l.media])) return false; const x = frames.get(l.id); return !x || !!x.spec && !x.drawn && !x.bad; }),
    // 闲着时提前载一段最近要用的：回 { done, cancel }；没有要载的、或者框满了又都比它近，回 null
    warm(p, f) {
      const clips = clipsOf(p), by = new Map(clips.map(c => [c.id, c])), next = clips.filter(c => { if (frames.has(c.id) || graphicProblem(p, c)) return false; const { key } = needOf(p, c); return !broken.has(key) && !(later.get(key) > performance.now()); }).sort((a, b) => span(a, f) - span(b, f))[0];
      if (!next) return null;
      if (frames.size >= most) {
        const recent = new Set([...frames.values()].filter(x => x.used).sort((a, b) => b.used - a.used).slice(0, RECENT).map(x => x.id)), away = id => (by.has(id) ? span(by.get(id), f) : Infinity);
        const far = [...frames.keys()].filter(id => !recent.has(id)).sort((a, b) => away(b) - away(a))[0];
        if (far == null || away(far) <= span(next, f)) return null;
        drop(far);
      }
      const x = frameOf(p, next), over = new Promise(go => { x.loaded = go; });
      if (x.bad) loaded(x); else seek(x, timestampAt(p, next, 0), false);
      return { done: over, cancel: () => { if (frames.get(next.id) === x && !x.used && !x.drawn) drop(next.id); } };
    },
    // 第 f 帧要用的动画先载好、拨到那一刻；快要用到的也先载着。wait 时等都画好
    prepare(p, f, wait = false) {
      const on = new Set(frameLayers(p, f).map(l => l.id)), keep = new Set(), jobs = [], clips = clipsOf(p), all = new Set(clips.map(c => c.id));
      for (const c of clips) {
        const now = on.has(c.id);
        if (!now && !(c.start > f && c.start <= f + AHEAD_S * p.fps)) continue;
        keep.add(c.id);
        const t = timestampAt(p, c, now ? f - c.start : 0);
        // 往回跳画不准的（加进工程时查出来的）：重新载入再画
        if (p.media[c.media].forward && frames.get(c.id)?.last?.t > t) drop(c.id);
        // 提前载时出的错可能只是那会儿忙：真放到了再给一次机会，还不行才报
        if (now && frames.get(c.id)?.bad && !frames.get(c.id).seen) drop(c.id);
        const x = frameOf(p, c); x.used = ++uses;
        if (now) { x.seen = true; if (x.bad) tell(x); }
        const got = seek(x, t, wait && now);
        if (got) jobs.push(got);
      }
      // 删掉的片段、出过错的不留（下回重新来过）
      for (const [id, x] of [...frames]) if (!keep.has(id) && (!all.has(id) || x.bad)) drop(id);
      for (const x of [...frames.values()].filter(v => !keep.has(v.id)).sort((a, b) => a.used - b.used)) { if (frames.size <= most) break; drop(x.id); }
      return Promise.all(jobs);
    },
    // 把第 f 帧叠好：paint(ctx, 层) 画一层画面（动画以外的）
    place(p, f, paint = () => {}, layers = frameLayers(p, f)) {
      const k = (box?.clientWidth || p.width) / p.width, shown = new Set();
      let i = base ? 0 : -1, ctx = base ? base.getContext('2d') : null, z = 0;
      const up = () => { const el = sheet(++i, p); el.style.zIndex = String(++z); ctx = el.getContext('2d'); };
      for (const l of layers) {
        if (!isGraphic(p.media[l.media])) { if (!ctx) up(); paint(ctx, l); continue; }
        const x = frames.get(l.id);
        if (!x?.spec) continue;
        const { width: w, height: h } = x.spec;
        Object.assign(x.el.style, { zIndex: String(++z), opacity: x.drawn && !x.bad ? String(l.opacity) : '0',
          transform: `translate(${l.cx * k}px,${l.cy * k}px) rotate(${l.rotation}deg) scale(${l.width * k / w},${l.height * k / h}) translate(${-w / 2}px,${-h / 2}px)` });
        shown.add(l.id); ctx = null;
      }
      const texts = frameTexts(p, f);
      if (texts.length && !ctx) up();
      for (const c of texts) text(ctx, p, c);
      for (let j = i + 1; j < sheets.length; j++) if (sheets[j]) sheets[j].style.display = 'none';
      for (const [id, x] of frames) if (!shown.has(id)) x.el.style.opacity = '0';
    },
    clear() { broken.clear(); later.clear(); for (const id of [...frames.keys()]) drop(id); for (const s of sheets) if (s) s.style.display = 'none'; },
    close() { this.clear(); for (const s of sheets) s?.remove(); sheets.length = 0; removeEventListener('message', onMessage); },
    frames,
  };
}
