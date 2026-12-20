// 剪辑页右栏的标签表（标签栏和框在 edit.js）：本机有项目目录的是剪辑、录像、文件，没有的是剪辑、发布。
// 每项：key（存在本机）、name、when（这一条视频有没有它）、versions（剪辑的几个版本：中文版、双语版……）、src（打开的地址）；
// reopen：每次换回来没在用就重新打开（录像：录音室一次只认一个项目，开了别的视频的录像就换走了）。
// ctx 是这一条视频的情况（edit.js 的 contextOf 问出来）：q 是 id=…；local 本机有没有项目目录；versions 剪辑的几个版本 [{ key, label, src }]。
(() => {
  const APPS = [
    { key: 'cut', name: '剪辑', when: c => c.versions.length > 0, versions: c => c.versions, src: (c, v) => v.src },
    { key: 'sheet', name: '发布', when: c => !c.local, src: c => `/edit/cut/sheet?${c.q}` },
    { key: 'rec', name: '录像', reopen: true, when: c => c.local, src: c => `/edit/cut/recorder?${c.q}` },
    { key: 'files', name: '文件', when: c => c.local, src: c => `/files?${c.q}` }
  ];
  // 这一条视频的标签：只有表里的（Agent 加的预览页不进右栏，给人看的图在对话里显示）
  const catalog = ctx => APPS.filter(a => a.when(ctx));
  window.CupcatSubapps = { catalog };
})();
