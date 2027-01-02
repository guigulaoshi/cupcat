# 改代码的约定

- CatBox 各层视频和剪辑清单共用 `common/video-publication.mjs` 判定「草稿」「定时」「发布中」「已发布」，按 `videos/` 下的相对路径关联发布记录；左栏直接读库和交付清单，已归档项目的记录留在自媒体。

- 服务分四个部分，一个目录一个：`live/`（直播）、`edit/`（剪辑）、`manage/`（管理）、`common/`（公共）。每个部分的 `part.mjs` 造它自己的模块、接它自己的请求，导出登记表 `registry`（接口、页面、设置键、app_state 的 namespace、数据表、定时任务；公共部分的在 `server.mjs`）；`server.mjs` 只管入口的规矩（本机 Host、平板和手机的钥匙、页面表）和按部分分派。
  - 部分之间不互相引模块，只引 `common/` 和 `platform/`（剪辑还能引 `templates/vibecut/engine/`），`test/parts.test.mjs` 查。要别的部分做事，经 `platform/bus.mjs`：对方 `provide` 登记的接口按名字 `call`（`edit.create`、`edit.say`、`manage.published`、`live.lives`），或者发事件让对方 `on`（`live.finished`）。
  - 接口新地址是 `/api/<部分>/` 接上老地址去掉 `/api/` 的那段（`/api/source` → `/api/live/source`，`/api/accounts/stats` → `/api/manage/accounts/stats`），已经在 `/api/<部分>/` 下的不变；服务进门先把新地址换回老地址（`platform/registry.mjs`），老地址照旧能用。加接口写进所属部分的登记表。
- 一个功能一个模块，`createXxx({ 依赖 })` 造、给一个 `handle()`，所属部分的 `part.mjs` 接线；直播台的操作（`/api/control`）在 `live/part.mjs` 的 `actions` 表里一样一项，逻辑多的放进自己的模块（上屏 `live/stack.mjs`、画笔 `live/ink.mjs`、禁言踢出 `live/orders.mjs`、人数走势 `live/crowd.mjs`）；要有不起服务就能跑的测试。页面共用的东西只写一份（`web/topbar.js`、`settings.js`、`calendar.js`、`places.js`、`ink.js`、`crowd.js`）。
- 加东西照下表，只动写到的那几处：

  | 要加什么 | 改哪里 |
  | --- | --- |
  | 一个接口 | 所属部分的模块里接，`part.mjs` 登记表 `api` 写一行；平板或手机要用，再在 `common/remote.mjs` 清单加一行 |
  | 一项设置 | 所属部分登记表的 `prefs` 加一行（键、名字、选项、默认值），设置页自己画出来 |
  | 一页 | 网页放 `web/`，`server.mjs` 的页面表和所属部分登记表的 `pages` 各一行，模板 `template.json` 的 `tabs` 加一页；要 `app/` 盖网页的，`app/host.mjs` 的 `PAGE_OF` 认上它的路径 |
  | 部分之间要对方做事 | 对方 `bus.provide('<部分>.<事>')`，这边 `bus.call`；只是通知就 `emit` / `on` |
  | 一个定时任务、一张表 | 所属部分的模块里做，登记表 `timers`、`tables` 写一句 |
  | 一个平台 | 见[各平台的坑](live.md#各平台的坑)最后一条 |
  | 剪辑的一种处理、一个模型 | 插件文件夹放进 `templates/vibecut/engine/plugins/`，模型记进 `templates/vibecut/engine/models.json`（见 [engine/AGENT.md](../../../../vibecut/engine/AGENT.md)） |
- 写给用户看的提示先问两句：用户要不要知道、要不要动手。都不用的不写，直接自动处理；正在自动处理的，进度写在用户点的那个按钮上；自动处理不成、要用户动手或拍板的才写出来，写清要做什么。
- 要跑一阵子的事（导出、上传、下载、处理素材）有开始就有停：开始后当场看得到进度，旁边能取消；点了取消先写正在停，真停干净了才变回来（子进程、临时文件一起收，原来的成品不动），停下的不算出错，能重新开始。
- 界面不加说明小字：占位字只写这一格是什么，状态只写现在是什么，出错原因照写。能点的不显示成灰色；颜色用 `studio.css` 的变量；选中格统一蜂蜜黄。新界面文字同时在 `web/lang-en.js` 加一行。
- 注释单独占一行。不用“从这一段删到那一段”的办法替换脚本和样式，只替换点得出名字的那几行。
- 页面安全策略不许内联事件。页面脚本里别起 `top` 这类和 `window` 自带属性撞名的函数（整份脚本不跑，`node --check` 查不出）。别靠 `requestAnimationFrame` 排时间（窗口不在眼前时不跑）。
- 网页框上面的地址栏（后退、地址、刷新）只给外面的网站（平台后台、直播间）；放本机页面的框（剪辑页右栏）不带地址栏。
- 新加盖在页面上的网页（`app/` 里开的视图）：露出来用 `app/host.mjs` 的 `show(页, 视图, 相对页面的位置)`，收起用 `stash`（垫在 CatBox 页面底下照常运行），关掉前 `drop`；页签藏了、挪了、开着整页设置时 `host.mjs` 自己收起、挪过去。不用 `setVisible(false)`（藏了的直播间停读评论）。
- 直播台不做自动居中、不自动回复观众、不发弹幕；禁言、踢出只点平台给主播的按钮，由主播确认。新滤镜、面板新东西等用户提出再加。
