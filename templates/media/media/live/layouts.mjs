// 直播画面每套特效的版面：有哪几套、人放在哪一块、话题和名牌写在哪、抠像边缘画成什么样、场景素材的文件名。服务、直播画面和截滤镜小图都照这一份摆。

// 直播画面的几套特效：黑客帝国、黑板（直播台上叫“博主小讲堂”）、魔镜、星空、黑白、旧报纸、90 年代、上电视、透明背景；SCENES 那几套的背景是生图做的写实场景加生视频做的循环动画，素材在 assets/scenes/。
// 设置里存着已经去掉的特效的，打开时回到黑客帝国。
export const THEMES = ['matrix', 'board', 'mirror', 'night', 'noir', 'paper', 'retro', 'tv', 'clear'];
export const SCENES = ['mirror', 'night', 'noir', 'paper', 'retro', 'tv'];
export const LIT = ['mirror', 'night'];
// 场景素材：<特效>-<tall 竖屏|wide 横屏>.mp4 循环视频、.jpg 同一张静图（视频没有时垫底）。场景里不放桌子。
// 每套特效的抠像边缘照这套的风格画（黑白像素描、电视像 CRT 显像管），只为遮住抠像不完美的边，不能喧宾夺主：style 见 obs/edge-style.shader；黑客帝国本来就有自己的乱码边缘，不加。
export const EDGE_STYLES = {
  noir: { style: 1 }, tv: { style: 2 }, paper: { style: 3 },
  mirror: { style: 4, color: '#c99bff' }, night: { style: 4, color: '#a9c4ff', opacity: .8 },   // 星空里人 80% 不透明
  retro: { style: 5 }, board: { style: 6 },
};
// 上电视：上下两台老式 CRT 电视，上面那台放话题，下面那台是主播；它是滤镜里的一格，不单独开关。
// 电视机是 Codex 生的一张图抠出来的（assets/scenes/tv.png，屏幕那块透明）；TV_SCREEN 是屏幕在这张图里的位置（照抠出来的绿屏量的），TV_ASPECT 是图的宽高比。
export const TV_ASPECT = 1.3483, TV_SCREEN = { x: .0816, y: .0896, w: .6828, h: .7159 };
// 上电视这一格里两台电视放在哪（x、y 左上角，w 宽，都是画面的几分之几；高照图的比例算），只有这一份。
// 两台电视各占画面的一半：竖屏上半一台、下半一台，宽到几乎贴边；横屏也是上下各半，高到几乎贴边、居中。
export const TV_LAYOUT = { tall: { top: { x: .01, y: .046, w: .98 }, bottom: { x: .01, y: .546, w: .98 } }, wide: { top: { x: .318, y: .012, w: .364 }, bottom: { x: .318, y: .512, w: .364 } } };
// 一台电视在画面上占哪一块、屏幕在哪一块（都是画面的几分之几）
export function tvRects() {
  const L = TV_LAYOUT, out = {};
  for (const [o, ratio] of [['tall', 1080 / 1920], ['wide', 1920 / 1080]]) {
    out[o] = {};
    for (const which of ['top', 'bottom']) {
      const b = L[o][which], h = b.w * ratio / TV_ASPECT, r3 = v => Math.round(v * 10000) / 10000;
      out[o][which] = { box: { x: b.x, y: b.y, w: b.w, h: r3(h) }, screen: { x: r3(b.x + TV_SCREEN.x * b.w), y: r3(b.y + TV_SCREEN.y * h), w: r3(TV_SCREEN.w * b.w), h: r3(TV_SCREEN.h * h) } };
    }
  }
  return out;
}
// 每套特效的版面：每套特效里各样东西的位置大小都不一样，所以每套单独一份，竖屏、横屏各一份，都是画面的几分之几（x、y 左上角，w、h 宽高）。
//   slot：人在哪一块（OBS 里摄像头照取景框缩进这一块，框外透明，见 obs.mjs 的 slot 和 obs/slot-mask.shader）；没写就铺满整幅。
//   topic：话题写在哪一块（字号照这一块定）；没写照这套特效原来的排法。
//   plate：名牌放在哪一块（字号照这一块定）；没写照原来的地方。
export const THEME_LAYOUT = {
  // 魔镜：主播在一面圆形魔镜里，镜子底下的金属边上写名牌，上方是霓虹魔法字写的话题。
  // Codex 生的圆镜（镜面先填纯绿量位置，再换成烟紫的镜面），人抠像后缩进圆镜（round：圆形切口），自动取景铺满；名牌刻在镜子底下的金属牌上；话题是镜子上方的霓虹魔法字。
  mirror: {
    fit: true,
    tall: { slot: { x: .1533, y: .3429, w: .6826, h: .3885, round: true }, plate: { x: .29, y: .772, w: .42, h: .05 }, topic: { x: .06, y: .035, w: .88, h: .28 } },
    wide: { slot: { x: .0957, y: .0359, w: .3874, h: .6968, round: true }, plate: { x: .15, y: .855, w: .28, h: .08 }, topic: { x: .52, y: .12, w: .45, h: .7 } },
  },
  // 上电视：名牌放在下面那台电视底下（话题在上面那台的屏幕里、人在下面那台的屏幕里，见 TV_LAYOUT）
  tv: null,   // 上电视的名牌在下面那台电视的屏幕里（见下面 THEME_LAYOUT.tv = tvPlate()）
  // 旧报纸：Codex 生的中文旧报纸，正文写的是这个博主和直播间，字大，报头下的标题和头版头条空着，中间一大幅照片框放主播的画面；每套特效取景框的大小和宽高比各不相同。
  // 照片框里先填纯绿量出位置，再换成网点米色。竖屏照片框占满下半部分，横屏是左边一大块正方形。名牌盖在空着的报头上，话题写在空着的头版头条，人照取景框（这一套是正方形）缩进照片框。
  paper: {
    fit: true,   // 抠像以后自动取景：人铺满照片框、身体接住框底
    // 报纸上只留本报讯（不写读者来信和自媒体），头条一大块、留得大一点，照片下面有图注和两小段
    // 名牌是照片框底下的图注，像在给照片作注，盖在报纸上印的那行图注上（名牌有一条报纸色的底）
    // 报头是固定的报名，报头下面空着的抬头写话题：head 是报头那一块，字是主播资料里的 paper.head（createApp 时填进来）
    tall: { head: { x: .06, y: .035, w: .88, h: .125, text: '' }, plate: { x: .06, y: .798, w: .88, h: .03 }, topic: { x: .06, y: .205, w: .88, h: .25 }, slot: { x: .0381, y: .5022, w: .9229, h: .2929 } },
    wide: { head: { x: .03, y: .004, w: .94, h: .078, text: '' }, plate: { x: .02, y: .874, w: .46, h: .05 }, topic: { x: .47, y: .11, w: .5, h: .58 }, slot: { x: .0228, y: .147, w: .4518, h: .6921 } },
  },
  // 透明背景：photo——不换背景、不抠像，摄像头整幅画面照常铺满（身后真实的房间露出来），背景层什么都不画；
  // 名牌、话题都写在人前面那一层（不然被整幅的摄像头画面挡住），白字黑影，话题在上方；名牌在画面下面、人的下边。会把房间露出来，所以选它要带 sure（直播台上先弹窗问一句）。
  clear: {
    photo: true,
    // 名牌是生图的花字图（宽高约 4.3:1），块高一点；话题不居中，从左边起、固定占画面宽的 80%。
    // 话题（连网友名字那一行）上面空出画面高的 8%，竖屏、横屏都一样。
    // 名牌居中，最宽不超过画面宽的 75%。
    tall: { plate: { x: .125, y: .78, w: .75, h: .11 }, topic: { x: .1, y: .08, w: .8, h: .22 } },
    wide: { plate: { x: .125, y: .73, w: .75, h: .16 }, topic: { x: .1, y: .08, w: .8, h: .28 } },
  },

};
// 上电视的名牌放在主播那台电视的屏幕里、左下角，像老电视台的字幕条
function tvPlate() { const r = tvRects(), at = s => ({ x: s.x + s.w * .06, y: s.y + s.h * .76, w: s.w * .62, h: s.h * .11 }); return { tall: { plate: at(r.tall.bottom.screen) }, wide: { plate: at(r.wide.bottom.screen) } }; }
THEME_LAYOUT.tv = tvPlate();
export const layoutSlots = theme => { const L = THEME_LAYOUT[theme]; return L && (L.tall?.slot || L.wide?.slot) ? { tall: L.tall.slot || null, wide: L.wide.slot || null } : null; };
export const SCENE_FILE = /^\/scene\/((mirror|night|noir|paper|retro|tv)-(tall|wide)(\.mp4|\.jpg)|tv\.png|testcard\.jpg|newsroom\.jpg)$/;   // tv.png：上电视的电视机（屏幕透明）；testcard.jpg：下面那台电视里人身后的测试卡
// 滤镜格子里的小图：每套特效的直播画面截图，scripts/look-shots.mjs 截好放在本机运行目录 looks/ 里
export const LOOK_FILE = /^\/look\/(matrix|board|mirror|night|noir|paper|retro|tv)\.jpg$/;
// 直播台上拖出来的一块（上屏的图、人数走势图）：都是画面的几分之几，夹在画面里，宽高不小于给的最小值
export function fitBox(b, minW, minH) {
  const n = k => Number(b?.[k]);
  if (!['x', 'y', 'w', 'h'].every(k => Number.isFinite(n(k)))) throw new Error('位置不对');
  const w = Math.min(1, Math.max(minW, n('w'))), h = Math.min(1, Math.max(minH, n('h')));
  const x = Math.min(1 - w, Math.max(0, n('x'))), y = Math.min(1 - h, Math.max(0, n('y')));
  return { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) };
}
