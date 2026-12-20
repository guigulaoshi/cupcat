// 网页框的常去地方：一排小按钮，点了就去那一页。每个网页框按它的用途放：直播的放直播间、直播数据、拿推流码的地方；抓数据的放视频数据的地方；「主页」去这个平台该去的主页。
// 直播台的直播间标签（studio.js）、发布记录页的平台后台（accounts.js）共用这一份。
// 默认的几处只放确实知道的网址；最后一个「＋」把正在看的这一页加进来（存在本页的 localStorage），自己加的按钮上右键是删掉。
(() => {
  const PLACES = {
    // 直播间那几个标签：直播间本身是「回直播间」那个按钮，这里是另外常去的
    room: {
      douyin: [['直播数据', 'https://creator.douyin.com/creator-micro/data-center/live']],
      bilibili: [['推流码', 'https://link.bilibili.com/p/center/index#/my-room/start-live'], ['直播中心', 'https://link.bilibili.com/p/center/index']],
      weixin: [['直播管理', 'https://channels.weixin.qq.com/platform/live/home'], ['开播页', 'https://channels.weixin.qq.com/platform/live/liveBuild']],
      xiaohongshu: [['推流码', 'https://www.xiaohongshu.com/zhibo/obs']],
      youtube: [['推流码', 'https://www.youtube.com/live_dashboard']],
      tiktok: [['推流码', 'https://livecenter.tiktok.com/producer']],
    },
    // 发布记录的平台后台：「回首页」就是第一个（作品、视频数据那一页）
    accounts: {
      douyin: [['作品管理', 'https://creator.douyin.com/creator-micro/content/manage'], ['数据中心', 'https://creator.douyin.com/creator-micro/data-center/operation']],
      weixin: [['作品', 'https://channels.weixin.qq.com/platform/post/list'], ['直播', 'https://channels.weixin.qq.com/platform/live/home']],
      xiaohongshu: [['笔记管理', 'https://creator.xiaohongshu.com/new/note-manager'], ['首页', 'https://creator.xiaohongshu.com/new/home']],
      bilibili: [['稿件管理', 'https://member.bilibili.com/platform/upload-manager/article'], ['首页', 'https://member.bilibili.com/platform/home']],
    },
  };
  const KEY = 'cupcat-places';
  const mine = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const keep = all => { try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* 存不下就算了 */ } };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // 从地址里取个短名字：路径最后一段，没有就用网站名
  const short = u => { try { const x = new URL(u), seg = x.pathname.split('/').filter(Boolean).pop(); return decodeURIComponent(seg || x.hostname).slice(0, 12); } catch { return '这一页'; } };

  // mount(盒子, { kind: 'room' | 'accounts', platform(), go(url), current() })：在盒子里画这个平台的按钮；平台换了再调 box.cupcatPaint()
  function mount(box, { kind, platform, go, current }) {
    box.classList.add('places');
    function paint() {
      const p = platform(), all = mine(), own = all[`${kind}:${p}`] || [];
      box.replaceChildren();
      box.hidden = !p;
      if (!p) return;
      for (const [name, url] of PLACES[kind]?.[p] || []) { const b = el('button', 'place', name); b.type = 'button'; b.title = url; b.onclick = () => go(url); box.append(b); }
      own.forEach(([name, url], i) => {
        const b = el('button', 'place own', name); b.type = 'button'; b.title = `${url}\n右键删掉`; b.onclick = () => go(url);
        b.oncontextmenu = e => { e.preventDefault(); const now = mine(); (now[`${kind}:${p}`] || []).splice(i, 1); keep(now); paint(); };
        box.append(b);
      });
      const add = el('button', 'place add', '＋'); add.type = 'button'; add.title = '把正在看的这一页加进来'; add.setAttribute('aria-label', add.title);
      add.onclick = () => {
        const url = current();
        if (!/^https?:\/\//.test(url || '')) return;
        const now = mine(), list = now[`${kind}:${p}`] ||= [];
        if (!list.some(x => x[1] === url) && !(PLACES[kind]?.[p] || []).some(x => x[1] === url)) list.push([short(url), url]);
        keep(now); paint();
      };
      box.append(add);
    }
    box.cupcatPaint = paint;
    paint();
    return paint;
  }
  // 「回首页」去哪：发布记录的后台是第一个常去地方（作品、视频数据）
  const home = (kind, p) => PLACES[kind]?.[p]?.[0]?.[1] || '';
  window.CupcatPlaces = { mount, home, PLACES };
})();
