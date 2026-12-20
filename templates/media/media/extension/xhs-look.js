// 小红书找这一场的直播间：注进“按小红书号搜人”那一页（www.xiaohongshu.com/search_result/?keyword=小红书号&type=user），由直播台应用里登着主播号的那个网页开。
// 搜到的那张人卡的页面数据（search.oneboxInfo.userOneBox）里，在播时带着 liveInfo（roomId、status 2、进直播间用的 xsecToken）——在自己真开播时核对过。
// 只看页面自己的数据、不另发请求：20 秒里看到了就把直播间地址交给应用（xhsroom），看不到交一个空的。重不重搜、隔多久由应用定（mac/Studio.swift 的 findRoom）。
// 这个文件不在 manifest.json 里（Chrome 插件不用它），只有应用读。
(() => {
  if (!/(^|\.)xiaohongshu\.com$/.test(location.host) || !location.pathname.startsWith('/search_result') || window.__cupcatXhsLook) return;
  window.__cupcatXhsLook = true;
  const want = new URLSearchParams(location.search).get('keyword') || '', start = Date.now();
  const raw = x => x && x.__v_isRef ? x.value : (x && x._rawValue !== undefined ? x._rawValue : x);
  const say = url => window.webkit.messageHandlers.xhsroom.postMessage({ url });
  const timer = setInterval(() => {
    const box = raw(window.__INITIAL_STATE__?.search?.oneboxInfo)?.userOneBox, live = box?.liveInfo;
    if (box && String(box.redId) === want && live?.roomId && Number(live.status) === 2) {
      clearInterval(timer);
      const token = live.roomIdToken?.xsecToken || live.xsecToken || '';
      return say(`https://www.xiaohongshu.com/livestream/${live.roomId}` + (token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : ''));
    }
    if (Date.now() - start > 20000) { clearInterval(timer); say(''); }
  }, 1500);
})();
