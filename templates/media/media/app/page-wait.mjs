// 读平台后台时等网页：等它停在不是登录页的地方（小红书打开后先跳登录页，过一会儿自己续上登录跳回来）；页面跑脚本时自己跳走了就当出错，不干等
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 停在哪一页：只看域名和路径（查询参数里常带回跳地址、票据，不记也不拿来判断）
export const where = url => { try { const u = new URL(url); return `${u.host}${u.pathname}`; } catch { return ''; } };
export const LOGIN_PAGE = /login|signin|passport|sso/i;

// 等网页停下来：不在登录页（最多等 ms），也不在加载（最多等 loadMs，有的页面一直挂着请求）；回 true 是停在了不是登录页的地方，false 是还在登录页或网页关了
// clock：现在几点、等一步怎么等（测试给假钟，不真等）
export async function steady(wc, ms, step = 500, loadMs = 10e3, clock = { now: Date.now, sleep }) {
  const t0 = clock.now();
  for (;;) {
    if (wc.isDestroyed()) return false;
    const login = LOGIN_PAGE.test(where(wc.getURL()));
    if (!login && (!wc.isLoading() || clock.now() - t0 >= loadMs)) return true;
    if (clock.now() - t0 >= ms) return !login;
    await clock.sleep(step);
  }
}

export class Moved extends Error {}

// 跑 work（在网页里跑的脚本）；跑到一半网页整页跳走了（不算同一页里改地址），原来那一页里的脚本不会再回话：直接当出错（Moved）
export function stay(wc, work) {
  let off = () => {};
  const moved = new Promise((_, no) => {
    // Electron 新旧两种参数：新的是事件对象带 isMainFrame、isSameDocument，旧的是 (事件, 地址, 同一页, 主框架)
    const f = (e, _url, inPlace, main) => { if ((e?.isMainFrame ?? main) && !(e?.isSameDocument ?? inPlace)) no(new Moved('读到一半页面跳走了')); };
    wc.on('did-start-navigation', f);
    off = () => wc.removeListener('did-start-navigation', f);
  });
  return Promise.race([work, moved]).finally(off);
}
