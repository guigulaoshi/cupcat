// 普通网页当 OGraf 动画用的通用外壳（engine/GRAPHICS.md 第二节「普通网页」）：跟 index.html 放在同一个目录，不用改。
// 网页放在内层 iframe 里，最前面塞一小段控制脚本，互相用消息说话；给第几毫秒就把网页拨到那一刻。
const controller = data => {
  const held = new Set();
  let now = null;   // 现在画的是第几秒
  const turn = x => { if (x instanceof SVGElement) { x.pauseAnimations(); x.setCurrentTime(now); } else if (x instanceof CSSTransition) { x.finish(); held.delete(x); } else { x.pause(); x.currentTime = now * 1000; } };
  // 不让动画自己走：一冒出来就停住、拿着（短的走完会从名单里掉出去）；已经在画某一刻了的，直接拨到那一刻
  const hold = a => { held.add(a); if (now != null) turn(a); else if (!(a instanceof CSSTransition)) a.pause(); return a; }, animate = Element.prototype.animate;
  Element.prototype.animate = function (...x) { return hold(animate.apply(this, x)); };
  addEventListener('animationstart', () => { for (const a of document.getAnimations()) if (!held.has(a)) hold(a); }, true);
  Object.defineProperty(window, 'data', { configurable: true, get: () => data });
  async function at({ t, stop, data: d }) {
    data = d;
    // 框刚放进页面、还没排过版时，CSS 动画还不存在：先等它排出一帧
    if (now == null) await new Promise(go => { requestAnimationFrame(go); setTimeout(go, 200); });
    now = t;
    for (const a of held) if (a instanceof Animation && a.effect?.target?.isConnected === false) held.delete(a);
    // 先把自动的拨好，seek 里读得到这一刻的位置、也能自己改；seek 新弄出来的再拨一次
    // 放完的动画会从名单里掉出去，拿住了才拨得回来；过渡直接到头
    const dial = () => { for (const s of document.querySelectorAll('svg')) if (!s.ownerSVGElement) held.add(s); for (const a of document.getAnimations()) held.add(a); };
    dial(); for (const x of held) turn(x);
    if (typeof window.seek === 'function') { const was = new Set(held); await window.seek(t, { stop }); dial(); for (const x of held) if (!was.has(x)) turn(x); }
    await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
  }
  const loaded = new Promise(go => { if (document.readyState === 'complete') go(); else addEventListener('load', go); });
  const say = m => parent.postMessage({ ografPage: 1, ...m }, '*');
  const errors = [];
  addEventListener('error', e => errors.push(String(e.message || '出错')));
  addEventListener('unhandledrejection', e => errors.push(String(e.reason?.message || e.reason)));
  addEventListener('securitypolicyviolation', e => errors.push(`页面要读 ${String(e.blockedURI).slice(0, 200)}：动画不联网、也读不到包外的文件`));
  addEventListener('message', async e => {
    if (e.source !== parent || !e.data?.ografPage) return;
    const m = e.data;
    try {
      if (m.data) data = m.data;
      await loaded; await window.ready; await document.fonts.ready;
      if (m.t != null) await at(m);
      if (errors.length) throw new Error(errors[0]);
      say({ n: m.n });
    } catch (err) { await new Promise(go => setTimeout(go, 50)); say({ n: m.n, error: String(errors[0] || err?.message || err) }); }   // 被挡住的请求，说明晚一步才到
  });
};

const merge = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, k in b ? merge(a[k], b[k]) : a[k]])) : b === undefined ? a : b);

export default class PageGraphic extends HTMLElement {
  #frame = null; #data = {}; #schedule = []; #n = 0; #waits = new Map(); #hear = null;
  async load({ data }) {
    this.#data = data ?? {};
    const url = new URL('./index.html', import.meta.url), html = await (await fetch(url)).text();
    const head = `${url.protocol === 'data:' ? '' : `<base href="${url}">`}<style>html,body{margin:0;background:transparent}</style><script>(${controller})(${JSON.stringify(this.#data).replace(/</g, '\\u003c')})</script>`;
    const m = /<head(?:\s[^>]*)?>/i.exec(html) || /<html(?:\s[^>]*)?>/i.exec(html) || /^\s*<!doctype[^>]*>/i.exec(html), i = m ? m.index + m[0].length : 0;
    this.#hear = e => { if (e.source !== this.#frame?.contentWindow || !e.data?.ografPage) return; const w = this.#waits.get(e.data.n); this.#waits.delete(e.data.n); if (w) e.data.error ? w.no(new Error(e.data.error)) : w.go(); };
    addEventListener('message', this.#hear);
    const f = this.#frame = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts');
    f.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;color-scheme:light';
    const on = new Promise(go => f.addEventListener('load', go, { once: true }));
    f.srcdoc = html.slice(0, i) + head + html.slice(i);
    this.style.cssText = 'display:block;position:absolute;inset:0';
    this.append(f);
    await on;
    await this.#ask({ data: this.#data });
    return { statusCode: 200 };
  }
  #ask(m) { const n = ++this.#n; return new Promise((go, no) => { this.#waits.set(n, { go, no }); this.#frame.contentWindow.postMessage({ ografPage: 1, n, ...m }, '*'); }); }
  async setActionsSchedule({ schedule }) { this.#schedule = schedule ?? []; return { statusCode: 200 }; }
  async goToTime({ timestamp }) {
    const stop = this.#schedule.find(x => x.action.type === 'stopAction')?.timestamp;
    const data = this.#schedule.filter(x => x.action.type === 'updateAction' && x.timestamp <= timestamp).reduce((d, x) => merge(d, x.action.params?.data), this.#data);
    const play = this.#schedule.find(x => x.action.type === 'playAction');
    this.#frame.style.opacity = play && play.timestamp <= timestamp ? '1' : '0';
    await this.#ask({ t: Math.max(0, timestamp - (play?.timestamp ?? 0)) / 1000, stop: stop == null ? null : Math.max(0, stop - (play?.timestamp ?? 0)) / 1000, data });
    return { statusCode: 200 };
  }
  // 逐帧画的，动作都由 setActionsSchedule 安排
  async playAction() { return { statusCode: 200, currentStep: 0 }; }
  async stopAction() { return { statusCode: 200 }; }
  async updateAction({ data } = {}) { this.#data = merge(this.#data, data); return { statusCode: 200 }; }
  async customAction() { return { statusCode: 400, statusMessage: 'No custom actions' }; }
  async dispose() { removeEventListener('message', this.#hear); this.#frame?.remove(); this.#frame = null; return { statusCode: 200 }; }
}
