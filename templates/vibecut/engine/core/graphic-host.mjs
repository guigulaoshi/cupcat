// 放 HTML 动画的那一页（engine/GRAPHICS.md 第六节）：页里的脚本照 OGraf 的次序叫动画画。预览的 iframe、导出的后台浏览器用的是同一页：
// iframe 用 postMessage 说话，后台浏览器直接调 window.__graphic。页面和包里的文件由 serve.mjs 的 serveGraphic 送。

// 关在隔离的框里、不联网：只放行这个包自己的地址（base，结尾是 /）、页内的和 data:、blob:
export const cspOf = base => `sandbox allow-scripts; default-src 'none'; script-src ${base} 'unsafe-inline' 'unsafe-eval' data: blob:; style-src ${base} 'unsafe-inline' data: blob:; img-src ${base} data: blob:; font-src ${base} data: blob:; connect-src ${base} data: blob:; worker-src ${base} data: blob:; base-uri ${base}; form-action 'none'; webrtc 'block'`;

const runtime = () => {
  const errors = { list: [], push(x) { this.list.push(x); this.first?.(new Error(x)); } };
  addEventListener('error', e => errors.push(String(e.message || '出错')));
  addEventListener('unhandledrejection', e => errors.push(String(e.reason?.message || e.reason)));
  addEventListener('securitypolicyviolation', e => errors.push(`动画要读 ${String(e.blockedURI).slice(0, 200)}：不联网、也读不到包外的文件`));
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection']) try { delete window[k]; } catch { /* 没有就算了 */ }
  let el = null, make;
  const made = new Promise(go => { make = go; });
  const ok = async (what, p) => { const r = await p; if (r?.statusCode >= 400) throw new Error(`${what} 回了 ${r.statusCode}${r.statusMessage ? `：${r.statusMessage}` : ''}`); return r; };
  const painted = () => new Promise(go => { requestAnimationFrame(() => requestAnimationFrame(go)); setTimeout(go, 200); });
  window.__graphic = {
    module: m => make(m.default),
    lost: e => errors.push(`动画的脚本载入不了：${e?.message || e}`),
    async init({ data, schedule, characteristics }) {
      const Graphic = await Promise.race([made, new Promise((_, no) => { errors.first = no; if (errors.list.length) no(new Error(errors.list[0])); })]);
      if (typeof Graphic !== 'function' || !(Graphic.prototype instanceof HTMLElement)) throw new Error('清单 main 指的脚本要 export default 一个 Web Component');
      customElements.define('ograf-graphic', class extends Graphic {});   // 包自己登记过的类不能再登记一次，套一层
      el = document.createElement('ograf-graphic');
      document.body.append(el);
      await ok('load', el.load({ data, renderType: 'non-realtime', renderCharacteristics: characteristics }));
      if (typeof el.goToTime !== 'function' || typeof el.setActionsSchedule !== 'function') throw new Error('动画没有实现 goToTime 和 setActionsSchedule');
      await ok('setActionsSchedule', el.setActionsSchedule({ schedule }));
      await document.fonts.ready;
      if (errors.list.length) throw new Error(errors.list[0]);
    },
    async at(timestamp, wait = true) { await ok('goToTime', el.goToTime({ timestamp })); if (wait) await painted(); if (errors.list.length) throw new Error(errors.list[0]); },
  };
  // 出错时先说根子上的原因（要联网被挡住这类，说明比报错晚一步到）
  for (const k of ['init', 'at']) { const was = window.__graphic[k]; window.__graphic[k] = async (...x) => { try { return await was(...x); } catch (e) { await new Promise(go => setTimeout(go, 50)); throw errors.list.length ? new Error(errors.list[0]) : e; } }; }
  if (parent === window) return;
  const say = m => parent.postMessage({ vibecutGraphic: 1, ...m }, '*');
  let want = null, busy = false, ready = null;
  async function work() {
    if (busy) return;
    busy = true;
    while (want) { const { t, n } = want; want = null; try { await window.__graphic.at(t, !!n); if (n) say({ n }); } catch (e) { say({ n, error: String(e?.message || e) }); } }
    busy = false;
  }
  addEventListener('message', e => {
    if (e.source !== parent || !e.data?.vibecutGraphic) return;
    if (e.data.init) { ready ||= window.__graphic.init(e.data.init).then(() => { say({ ready: true }); return true; }, err => { say({ error: String(err?.message || err) }); return false; }); return; }
    if (e.data.t != null) { if (want?.n) say({ n: want.n });   // 被新的一刻顶掉的那次也回一声，等它的不白等
      want = e.data; ready?.then(on => on && work()); }
  });
  say({ hello: true });
};

// 改了上面的脚本、下面的页面就换一个：渲好的缓存靠它作废
export const HOST_VERSION = 1;
// main 是清单 main 那个脚本（相对包的目录）
export const hostPage = main => `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color-scheme:light}ograf-graphic{display:block;position:absolute;inset:0}</style><script>(${runtime})()</script><script type="module">import(${JSON.stringify(`./${main}`).replace(/</g, '\\u003c')}).then(m => window.__graphic.module(m), e => window.__graphic.lost(e));</script></head><body></body></html>`;
export const characteristicsOf = spec => ({ resolution: { width: spec.width, height: spec.height }, frameRate: spec.fps, accessToPublicInternet: false });
