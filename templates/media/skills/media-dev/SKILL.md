---
name: media-dev
description: 开发和维护 CatBox 里「自媒体」项目（代码在 templates/media/media）的代码：电脑直播台（OBS、推流、信息流、上屏）、「数据」页（各平台数据，Agent 经 bin/page.mjs 操作平台后台）、「直播记录」、「剪辑」页（剪辑加命令行 Agent）和「设置」（含规范、数据库、文件、日志、服务、插件和模型）。用于改功能、修坑、上线和测试；直播本身由主播在 CatBox 里操作，从直播录像找口播用 live-clips。
---

# 自媒体开发

一个本机服务（`server.mjs`）出页面，页面是 CatBox 里「自媒体」对话右栏的页（模板 `template.json` 的 `tabs`）；页面做不了的（直播间网页、平台后台网页、听麦克风）由 `app/` 挂在 CatBox 的 Mac 应用里跑（模板 `template.json` 的 `app` 指到 `app/shell.mjs`，CatBox 那边的约定见 `platform/docs/templates.md`）。行为细节以代码和 `test/` 为准，这里只写代码里看不出来的约定、边界和坑。程序说明见 [README.md](../../media/README.md)。

## 有哪几页

| 页 | 管什么 | 代码 |
| --- | --- | --- |
| 电脑直播 | 直播台：OBS 预览、推流、摄像头和麦克风、滤镜、DJ 台、信息流，发言拖到预览上就上屏 | `web/studio.*`、`live/room.mjs`、`live/obs.mjs`、`live/outputs.mjs`、`live/dj.mjs`、`live/tts.mjs`、`live/matte.mjs`、`app/rooms.mjs` |
| 数据 | 各平台粉丝和每条视频的数、同一视频合成一张卡、日历、平台后台网页 | `web/accounts.*`、`web/calendar.js`、`cards/`、`manage/accounts.mjs`、`manage/pack-shared.mjs`、`common/db.mjs`、`common/youtube-api.mjs`、`app/accounts.mjs`、`app/scripts/` |
| 人设画像 | 只读展示本对话的人设与语气画像（`.catbox/docs/人设与语气画像.md`） | `web/persona.*` |
| 直播记录 | 每场人数走势、评论、礼物、转写；信息流里「提取口播」一个标签，录像回放（首尾相接的文件算一段）、开始、进度、候选、剪这条都在里面 | `web/lives.*`、`live/lives.mjs`、`live/live-store.mjs`、`live/recorder.mjs`、`live/clips.mjs` |
| 剪辑 | 左栏视频清单，中栏命令行 Agent 的对话或终端，右栏剪辑 | `web/edit.*`、`edit/edit-projects.mjs`、`edit/edit-engine.mjs`、`templates/vibecut/engine/`、`edit/edit-chat.mjs`、`edit/edit-cut.mjs`、`term/`、`platform/agent/` |
| 设置 | 通用、平台、Agent；各 Tab 自己的设置；规范、数据库、文件、日志、服务、插件和模型 | `web/settings.js`、`common/platforms.mjs`、`platform/agent/agents.mjs`、`common/prefs.mjs`、`manage/skills.mjs`、`manage/db-browse.mjs`、`manage/tools.mjs`、`platform/services.mjs`、`edit/plugins-list.mjs` |

别的入口：

- 直播画面是 OBS 里的浏览器来源，同一个 `/wall` 加参数：`?backdrop=1` 垫在人后（背景和话题），`?front=1` 在人前（名牌、贴图、画笔、人数图、倒计时闹钟、弹幕），`?overlay=1` 透明底叠字，`&look=1` 是没连 OBS 时直播台垫的预览。
- 平板面板 `/`（`web/panel.*`）：只看屏上话题和礼物鸣谢，控制一律 403。常驻只有品牌、话题、「镜像」三样，加常驻的东西先问用户。
- 手机剪辑 `/m/edit`（`web/m-edit.*`）只是电脑服务的遥控，不带 Agent、不登录平台。
- 直播间读评论的脚本在 `extension/`，应用照 `extension/manifest.json` 插进直播间网页（`app/room-common.mjs`）。

端口：服务 4319（http，只听本机）、局域网入口 4322（https，平板、手机剪辑、手机上的终端都从这里进；默认关着，设置「通用」的「局域网入口」开关、应用菜单「手机剪辑地址…」、配对设备时才打开，开关存在 `settings/lan`，单独跑时 `CUPCAT_LAN=1` 启动就开；在 CatBox 里手机经主服务 4502 的 `/svc/` 反代进来，用不着它）、Agent 控制接口 4349、终端服务 4359（只听本机，客户端不直连：经 4319、4322 的 `/term/` 转过去）、推流中转 mediamtx 19350。

## 启动、打包、重开、测试

- 服务、终端服务由 CatBox 平台按需起（模板 `template.json` 的 `services`：打开自媒体的页时端口没人听就跑 `scripts/start.mjs server` / `scripts/start.mjs term`），前台跑、不自己脱离，平台整组起停；退出 CatBox 应用就跟着停（正在直播时退出，外壳先拦一下问要不要退）。服务、终端服务的输出进自媒体数据库 `app_logs`（来源 `server`、`term`，只留 14 天，`bin/run-logged.mjs`）；看日志：`sqlite3 .local/media/media.sqlite3 "SELECT logged_at, level, message FROM app_logs WHERE source = 'server' ORDER BY id DESC LIMIT 50"`，或设置里的「数据库」页。`app/` 自己的错（模块装不上、设置读写失败、读数没交给服务、Agent 接口开不了）写在 `~/Library/Application Support/CatBox/chats/media/app.log`。
- 改了 `app/`：CatBox 应用重开才换上：请用户自己退出再打开（见下一条）；不用打包，CatBox 应用直接从仓库装 `app/shell.mjs`。改了 `web/`：页面里刷新。改了 `extension/`：两秒内自己刷新用到它的直播间。改了服务代码或 `config/profile.json`：重启服务一律用 `node ~/CatBox/platform/bin/svc-restart.mjs 4319`（或 `POST /api/procs/restart { port: 4319 }`，直播中自动拒绝，也可在 CatBox「开发 › 资源」停了再起）；**严禁手写 `lsof -ti tcp:4319` 直接 `kill`**（不带 `-sTCP:LISTEN` 会把连着 4319 的 CatBox 外壳网络进程一起杀掉）。
- **直播中不重开 CatBox 应用、不重启服务。** 查在不在播（`curl -s http://127.0.0.1:4319/api/live`）和重启、请用户重开必须在同一步里，不能查完去编译、跑测试再动手。重开应用会断开所有对话，不在对话里替用户重开：查过没在播，就请用户自己退出 CatBox 再打开，做法照 `catbox-restart`；在播时用户退出，外壳会先弹窗问（模板 `template.json` 的 `busy` 指着 `/api/live`）。
- 测试：`npm test` 跑不开浏览器的那些，约半分钟跑完，改完代码都跑；`npm run test:ui` 跑界面测试（`test/ui-*.test.mjs`：起假服务、用无界面 Chrome 真开页面，一分多钟），改了 `web/` 或页面要用的接口再跑；`npm run test:all` 是全部。都不联网、不碰真数据（`test/isolate.mjs`：数据库和各个目录换成临时的，不读这台电脑上真的对话记录）。`npm run test:phone` 测手机那一头：`test/ui-m-edit.test.mjs` 用无界面 Chrome 按手机屏幕开手机剪辑网页，经 `test/phone-project.mjs` 起这份代码的临时服务（临时数据库、假项目），点项目、预览两个版本、发布、素材，不碰真手机和正在用的服务。合进 `main` 前 `npm test` 和 `npm run test:phone` 都要跑过。各技能目录里的 Python 测试（`test_*.py`）由 `test/python.test.mjs` 一起跑。界面测试没有 Chrome 会跳过，跳过不等于过了（`CUPCAT_CHROME` 可指别的 Chromium）；只跑某个测试文件用 `node ~/CatBox/platform/bin/test.mjs --template <模板> <文件的绝对路径>`（环境跟整档跑时一样），不直接 `node --test`；用户正在用电脑时只跑改到的那个界面测试文件，整套会同时开十来个无界面 Chrome。测试一律不出声、不抢前台焦点：界面测试（`test/browser.mjs`）优先自动调用纯命令行版 `chrome-headless-shell` 在后台静默运行（不激活 macOS GUI 应用、不抢焦点、不跳程序坞图标），都带 `--mute-audio`，测试进程退出时连浏览器一起收掉；要合成语音就用 `say -o` 写成文件，不直接念。测试测的是功能要达到的结果（用户要什么），不查源码里有没有某一行字；单个测试超过两三秒先想办法把等待时间做成可以传的参数。
- 试用版：改了页面（`web/`）要看效果，在工作树里跑 `node templates/media/media/scripts/staging-web.mjs`（4519：页面从工作树给，读数据的接口转给正在用的服务，改数据的一律拦下，能嵌进 CatBox 的试用版），不在正在用的服务、应用上试。
- 上线：测试和审查都过了才合进 `main`；合完查过没在直播再重启服务，改了 `app/` 的请用户自己退出 CatBox 再打开；最后在真的 CatBox 应用和真手机上只看不改地过一遍改到的地方。
- `app/` 的环境变量（不设就是正式版的样子，见 `app/paths.mjs`、`app/control.mjs`）：`CUPCAT_URL` 换自媒体服务的地址（页面、评论、语音、读数都跟着走）；`CUPCAT_USER_DATA` 换数据目录（口令文件、日志）；`CUPCAT_CONTROL_PORT`（0 是让系统挑）、`CUPCAT_CONTROL_FILE` 换 Agent 控制接口的端口和口令文件；`CUPCAT_TEST=1` 是测试用：不防休眠、不给焦点。试用版的 CatBox 应用（见 CatBox 的 `AGENTS.md`）要带 `CUPCAT_TEST=1` 和另一套 `CUPCAT_CONTROL_*`，只在不直播时开（直播间不能两边同时开）；它的登录是另一份（拷正式版应用数据目录的 `Partitions/logins` 过去）。
- 环境变量在各模块里搜 `CUPCAT_`；`CUPCAT_OBS=0`、`CUPCAT_PUSH=0`、`CUPCAT_MATTE=0`、`CUPCAT_TABLET=0` 关掉对应功能。自媒体的数据目录只有仓库主目录 `.local/media/` 一份（自媒体数据库 `media.sqlite3` 也在里面）；从 worktree 跑时数据目录、`videos/`、剪辑后台运行目录、FunASR 都用主目录那份，服务自己找过去。
- 钥匙和登录态（谷歌应用凭据和令牌、B站开放平台密钥、推流码 `push/`、平板和手机钥匙、手机证书、终端服务口令）只放 CatBox 运行目录的 `runtime/secrets/media/`（不进 Git、不导出、不进快照），位置只由 `common/paths.mjs` 的 `secret()` / `secretsFor()` 给（`SECRETS` 是名单），shell 脚本用 `node bin/secret-path.mjs <名字>`；`.local/media/` 里还有旧的，读到时自动搬过去。新加钥匙进名单、走 `secret()`，不往 `.local` 写；`node bin/secret-path.mjs --check` 查 `.local` 里有没有落下的钥匙类文件。
- 同一时间只跑一个服务：端口被占或丢了端口，服务直接退出。

## 改代码的约定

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
  | 一个平台 | 见下面「各平台的坑」最后一条 |
  | 剪辑的一种处理、一个模型 | 插件文件夹放进 `templates/vibecut/engine/plugins/`，模型记进 `templates/vibecut/engine/models.json`（见 [engine/AGENT.md](../../../vibecut/engine/AGENT.md)） |
- 写给用户看的提示先问两句：用户要不要知道、要不要动手。都不用的不写，直接自动处理；正在自动处理的，进度写在用户点的那个按钮上；自动处理不成、要用户动手或拍板的才写出来，写清要做什么。
- 要跑一阵子的事（导出、上传、下载、处理素材）有开始就有停：开始后当场看得到进度，旁边能取消；点了取消先写正在停，真停干净了才变回来（子进程、临时文件一起收，原来的成品不动），停下的不算出错，能重新开始。
- 界面不加说明小字：占位字只写这一格是什么，状态只写现在是什么，出错原因照写。能点的不显示成灰色；颜色用 `studio.css` 的变量；选中格统一蜂蜜黄。新界面文字同时在 `web/lang-en.js` 加一行。
- 注释单独占一行。不用“从这一段删到那一段”的办法替换脚本和样式，只替换点得出名字的那几行。
- 页面安全策略不许内联事件。页面脚本里别起 `top` 这类和 `window` 自带属性撞名的函数（整份脚本不跑，`node --check` 查不出）。别靠 `requestAnimationFrame` 排时间（窗口不在眼前时不跑）。
- 改完跑测试；改了页面跑界面测试并看控制台；加了交互加界面测试，测不了的交付时明说。
- 网页框上面的地址栏（后退、地址、刷新）只给外面的网站（平台后台、直播间）；放本机页面的框（剪辑页右栏）不带地址栏。
- 新加盖在页面上的网页（`app/` 里开的视图）：露出来用 `app/host.mjs` 的 `show(页, 视图, 相对页面的位置)`，收起用 `stash`（垫在 CatBox 页面底下照常运行），关掉前 `drop`；页签藏了、挪了、开着整页设置时 `host.mjs` 自己收起、挪过去。不用 `setVisible(false)`（藏了的直播间停读评论）。
- 跟主播本人有关的东西（名字、账号、直播间地址、发片习惯）只进主播资料（自媒体数据库 `settings/profile`；新装时从 `config/profile.json` 导一次，样板 `profile.example.json`），不写进代码；测试用假资料，真实观众的昵称和发言不进测试、规范和公开包。
- Agent 不在内置浏览器或别处打开真的直播台、剪辑页、终端页（会接上用户的会话、把终端改小、朗读多念一遍）；看样子用测试里的假服务，用完就关。测试页可临时静音，交给用户的页面撤掉。
- 测试抓数只在 CatBox 应用里做，不在别的浏览器开别人的直播间（别人的弹幕会存进自己的信息流）。
- 直播台不做自动居中、不自动回复观众、不发弹幕；禁言、踢出只点平台给主播的按钮，由主播确认。新滤镜、面板新东西等用户提出再加。

## 各平台账号：bin/accounts.mjs

- 各平台的公开账号（显示名、账号、编号、主页）和直播间地址存在主播资料的 `accounts`、`rooms`（`common/platforms.mjs`），在设置「平台」那张表里改；别处不另存一份。
- Agent 取：`node templates/media/media/bin/accounts.mjs`（一个平台一行）、`node templates/media/media/bin/accounts.mjs bilibili weibo`（只要这几个）、`--json`（`{ 平台: { label, name, handle, uid, home, room } }`，脚本用）。直接读数据库，应用没开也能用。

## Agent 操作平台后台：bin/page.mjs

- 平台后台读数用 `node templates/media/media/bin/page.mjs`，平时只用 `collect`、`match`；别的命令只在改读数脚本、查平台页面改版时用。发布、看评论不走它，在主 Chrome 前台做（见[发布](../publish/SKILL.md)、[抓取](../crawl/SKILL.md)）。命令有：`tabs`、`read`、`click`、`type`、`key`、`scroll`、`go`、`eval [--app]`、`shot`、`upload`、`collect [--all]`、`match` 等，经 Agent 控制接口（4349）下命令。
- 网页的 confirm 一律按取消并告诉 Agent；发布、回复、删除、禁言这类对外生效的操作先问用户。模拟的点击、按键标成 synthetic，不算用户操作。
- 微博、X 不在 `page.mjs` 里，要看就在主 Chrome 前台看。

## 安全和隐私

- 平台层在 `templates/media/media/platform/`，不认识直播、剪辑、管理，只引自己目录里的和 node 自带的（`test/platform.test.mjs` 管着）：入口和请求分发（`server.mjs` 的 `createPlatform`：本机、外面两个口，认人，`/term/` 转发，设备配对，本机请求标记，再按顺序交给各 App）、Agent 模块（`agent/`）、对话服务（`platform/term/service.mjs` 和对话页、终端页）、部分之间的话（`bus.mjs`）、登记表新老地址（`registry.mjs`）、设备（`devices.mjs`）、转发（`term-proxy.mjs`）、服务状态（`services.mjs`）。自媒体自己的组装在外面：根目录 `server.mjs` 建好直播、剪辑、管理三个 App 和公共的几样，连同平板、手机两把钥匙的门（`gates`）、静态页交给 `createPlatform`；`term/term-server.mjs` 是对话服务的进程入口，给它配上条目编号的规矩、去主服务问一条在哪（`/api/edit/resolve`）、贴进来的文件存进视频项目的 `drafts/`。
- 客户端只认一个入口：本机是 4319，对话服务的页面和接口在它的 `/term/` 下面（`platform/term-proxy.mjs` 去掉 `/term` 原样转过去、带上口令；改东西的请求只认同一个来源；剪辑页的对话框 `/edit/term` 跳到 `/term/term?id=&tone=`）。对话服务照旧单独一个进程，重启主服务不打断对话。本机入口 4319 只认本机 Host，写请求带 `X-Cupcat: 1`（`/term/` 下面的不要这个标记）。局域网只开 4322 一个 https 入口（自签名证书 `phone-tls.*`），是谁、能调什么只看钥匙和 `common/remote.mjs` 的清单：平板钥匙（钥匙目录 `tablet-key`，Cookie `cupcat_key`）管平板面板；手机钥匙（`phone-key`，Cookie `cupcat_edit`）管手机剪辑和手机上的终端（`/term/` 和电脑上同一套转发）。配过对的设备（自己的手机、平板、别的电脑，经 Tailscale 或局域网连 4322，`platform/devices.mjs`）和本机一样，不受清单管：本机设置「通用」页「其他设备」点「配对」拿一次性地址（`POST /api/devices/pair`，`https://<地址>:4322/p/<码>`，Tailscale 的 100.x 地址排前面；十分钟内有效、用一次作废），设备打开就记下凭据（Cookie `cupcat_dev`，一年；盘上 `devices.json` 只存 sha256），那一页列出配过的、能移除（`/api/devices`、`/api/devices/remove`，只在本机）。改东西照样要带 `X-Cupcat: 1`。平板、手机钥匙两套照旧。清单外的一律不给（`test/remote.test.mjs` 把各部分登记的每个地址带两把钥匙各打一遍），新加的接口要给局域网用就在清单里加一行；转给手机直播、终端服务的页面里地址都写相对的。其他服务不听局域网。带钥匙的地址不写进规范和提交记录。
- Agent 控制接口口令每次启动新换，在 `~/Library/Application Support/CatBox/chats/media/control.json`；终端服务口令在钥匙目录 `term.json`。口令不进网页、不进日志。
- 推流码只存钥匙目录 `push/<平台>.key`。Agent 不 `cat` 这些文件；查转推进程只看 `ps -eo pid,comm`，不打印参数（参数里有推流码）。OBS WebSocket 密码由服务现读 OBS 配置，不另存、不打印。
- 登录状态存在 CatBox 应用的分区 `persist:logins`（`~/Library/Application Support/CatBox/Partitions/logins`）。扫码、短信验证码、系统权限弹窗都由用户自己来；不为读数去退主播的登录。
- 平台网页别频繁刷新、别连着重试，会被风控。读数只有两种起法：用户手动要（「数据」页的「刷新数据」或叫 Agent 跑 `page.mjs collect`），和这段对话的定时任务「抓各平台数据」（`.catbox/schedules.json` 里 id 是 `collect` 的那条，跑同一条命令）。定时最多每晚一次，不加密、不另设第二条；应用自己不按时读。没有这条定时任务或暂停了，顶栏不报「太久没读到」。读的时候像人一样慢：打开后台先停几秒，换页、翻页、滚动、换平台之间停一会儿且长短不一（`collect-common.js` 的 `rest`、`humanScroll`，`accounts.mjs` 的 `rest`），滚动分几下滚大半屏、不一下跳到底；走接口的读法用 `once` 只问一回，`poll`/`pollVideos` 重试只重读页面；读失败歇十几秒再重开一次；一轮读完 30 分钟内再叫不读（`GAP`）。新写读法照这套来，不加固定间隔的循环请求。`collect` 输出第一行是一句话的结果（读完几个平台、哪个没读全），没交齐退出码是 1。
- 读直播间只读页面上已有的东西：不调签名接口、不抓包、不用第三方推流码提取。
- 进不进 Git 按 CatBox 根目录 `AGENTS.md` 的「敏感与大文件」。

## 数据和备份

- 有固定字段、要长期留的数据一律进自媒体数据库（`templates/media/crawl/scripts/interaction_store.py` 管的 SQLite），库是原本、只增不删；新加这类数据先在 `interaction_store.py` 里加表或记录类型，经 `ingest` 写入。
- 本机设置也存进库：`app_state` 表，namespace `settings`，一样设置一个 key，值是 JSON（`common/settings.mjs`；现有 `profile` 主播资料和平台开关、`app` 各直播间、平台后台上次开的地址（`app/paths.mjs`）、`studio` 直播台、`agents`、`cameras`、`edit-sessions` 每条视频接的哪段 Agent 对话、`push` 各平台推流地址）。新加设置照这个存，不另建 JSON 文件，也不用环境变量文件。密钥、口令、缓存照旧是数据目录里的文件；`studio-session.json` 是直播现场缓存（最近的评论、发言、礼物），不进 Git。
- 库的表按东西分：`accounts`（一个平台一个账号）、`works`（作品，一支视频一行）、`posts`（发到平台上的一条，挂在作品下）、`work_log`（发布、备份、清理记录）、`app_records`（发版、搬目录）、`comments`、`people`、`conversations` + `messages`（私信）、`lives` + `live_events`（直播）、`metrics`、`platform_reads`、`crawl_checkpoints`、`app_state`、`app_logs`。表之间用整数编号连；写入的记录类型和落到哪张表见 [抓取数据](../crawl/SKILL.md#数据契约)。
- 直播边播边写库（`live/live-store.mjs`）：每场一行 `lives`，评论、礼物、我说的话进 `live_events`（`chat` `gift` `host`），在线人数是指标 `live_viewers`；不在播时收到的也进 `live_events`，不挂场次。库是直播记录唯一的原本，不导出成文件；每 30 秒更新一次这场的 `lastAt`，服务重启 3 分钟内接着记同一场。
- 平台后台每次读的结果在 `platform_reads`；应用自己的状态（认视频进度、剪辑页新开的项目）在 `app_state`。
- 同一视频的各平台对照：一组是 `works` 里的一支作品（`group_key` 是组号），组里的帖子 `posts.work_id` 指向它，随认视频整套换；组里有帖子已经挂在某支作品下（比如对上了视频项目）就沿用那支。
- 备份：自媒体数据库不另备，随 CatBox 每小时快照走（`template.json` 的 `backup.keep` 声明 `.local` 里不可再生的，快照前平台拷进对话的 `.catbox/keep/`）；`.local` 里新加不可再生的东西同一轮补进 `keep`。恢复：停服务，从快照取 `.catbox/keep/local/` 里那份拷回 `.local/` 原位置。
- Drive、Photos、YouTube 和 Instagram 在 CatBox 里统一用平台「设置 › 连接」授权和取令牌；`template.json` 的 `connections` 声明使用的连接。自媒体设置显示平台连接状态，旧的 `/api/drive/auth`、`/api/youtube/auth` 和 `/api/instagram/auth` 会引到平台设置。独立运行时读钥匙目录里的 `youtube-client.json`、`drive-token.json`、`youtube-token.json`。Instagram 的钥匙独立运行时由用户在本机 `/api/instagram/auth` 贴进来，存钥匙目录的 `instagram-token.json`，自己续期。视频成片传 Photos（`bin/backup.mjs photos`），原片与录屏传 Drive，归档统一走 `bin/archive-video.mjs`（`manage/google-photos.mjs` 传进应用建的备份相册），做法见 [备份和清理](../backup/SKILL.md)。

## 直播中的边界

- 屏上话题只有主播自己写的、从信息流挑上屏的观众发言、礼物三种；撤下就空着，没有默认话题，不自动生成。
- 画面和声音由 OBS 出，推流由中转和 ffmpeg 转推做，都不靠服务：重启服务不断流，但屏上的观众发言会掉、字闪一下。
- 直播中不许：重启或退出 OBS、动 OBS 场景和来源、在正式服务上试功能、重启中转或杀 ffmpeg、换横竖屏、改浏览器来源的音频设置。非改不可：先在另一个端口起临时服务试（`createApp` 加假依赖），一次改完只重启一次，重启前告诉主播。

## 各平台的坑

- 每个平台要开着它的直播间网页才有人数和弹幕；在不在播只看页面元素（读得到在线人数、又没写下播），不看画面。页面改版读法就失效，表现是直播间标签没有绿点，照新页面改读法。
- 每个平台直播怎么开在设置「平台」的直播一格选：关、虚拟摄像头、推流码（存在资料的 `platforms.liveMode`，`common/platforms.mjs`；没选过的抖音、视频号是虚拟摄像头，别的是推流码）。
  - 虚拟摄像头：OBS 虚拟摄像头进平台的直播伴侣，那边推、这边只读评论。这一行没有推流码钥匙；「开始」让应用把这个平台的直播间网页重开一遍接上直播。服务看不见直播伴侣，只按直播间页面判断在不在播。
  - 推流码：主播贴好码，点「开始」由这边转推；还没有码时点「开始」先弹出填码的小窗。
  - 直播台每个平台一行，从右往左：「?」（按这个平台选的开法写步骤）、「开始」、推流码钥匙（只有推流码的平台有）。
- 礼物金额是折成人民币的约数；人数是网页端看到的数。
- 抖音：弹幕列表只留最近十八九条，靠 MutationObserver 一变就读；标签页被完全挡住时抖音自己停弹幕。开久了弹“长时间无操作，已暂停播放”，脚本替主播点「继续播放」。
- B站：第三方推流要 5000 粉。没登录时网页用户名打码；“房间观众”B站自己来回跳。直播弹幕、礼物、SC、大航海可走直播开放平台官方长连（`live/bili-open.mjs`，接口 `/api/bili-open`，密钥与主播身份码存钥匙目录 `bili-live-open.json`，在设置「平台」的 B站块里填 App ID、身份码并连接；连上后网页端只继续报在线人数，避免重复弹幕）。
- 小红书：每场直播间号都不一样，主页看不出在不在播，由登着主播号的隐藏网页开搜人页找（`extension/xhs-look.js`），地址写成 `/search_result/?keyword=…`（不带斜杠会被转到 http）；没找到只隔 1、2、4 分钟各再试一次就停。登着主播号看自己直播间只有“暂不支持观看自己直播间”，所以直播间那一栏用不存盘的游客分区（`cupcat-guest`）。`www` 和 `creator` 是同一份登录。没登录时在美国开首页、搜索页会被带到 rednote.com。网页上看不到礼物价钱和用户编号。
- 视频号：读视频号助手的直播页，要主播在那一栏扫码登录。页面是微前端，内容在 `<wujie-app>` 的影子 DOM 里，别按“评论”两字找评论栏。评论列表只画看得见的几条，所以脚本滚回最底下；没在播时每半分钟带回直播页。审核会认画面里别的平台的标。
- YouTube：谷歌不让在内嵌网页里登录，不伪装浏览器去绕：发布数据走官方接口（`common/youtube-api.mjs`，CatBox 里在平台「设置 › 连接」授权 YouTube；独立运行时可开 `/api/youtube/auth`）。读评论要开观看页，Studio 读不到；Private 场会一直“Preparing stream”。贴 YouTube 视频只用官方嵌入播放器，不下载。
- TikTok：没登录时登录框挡着读不到。消息没编号，同一直播间别开两份。没开播时页面上是推荐的别人的直播。礼物不读。电脑直播要账号有资格才有推流码。作品接口要签名，发布数据按页面上的字读，列表边滚边换。
- Instagram：只读数，走官方接口（`common/instagram-api.mjs`），没有后台网页；钥匙有 Unified Login（Meta 推荐新应用用，问 graph.facebook.com，这里续不了）和 Instagram Login（60 天，问 graph.instagram.com）两种，都收，用哪个接口问出来、不按开头认；连上了「数据」页才出它的标签。接口不给视频时长和未发布的定时帖；播放、分享、收藏一条一条问，只问最近 100 条；转成专业号以前发的作品问不到。
- 接新平台：`common/platforms.mjs` 的 `KNOWN` 加一行，再写直播间读评论脚本和后台读数脚本。只记账号、不直播也不读数的平台加在 `OTHERS`。

## 推流码

推流码由主播自己从各平台页面复制，贴进直播台那一行的钥匙小窗，只存本机推流码文件（见「安全和隐私」）。应用不自动抓推流码，Agent 不去平台页面拿码、不替主播点开播。B站要在 link.bilibili.com 选分区、点「开始直播」才出码，每次开播换；小红书每次开播先在手机 App「+ → 直播 → 电脑 → OBS」页拿 6 位验证码，再到 `www.xiaohongshu.com/zhibo/obs` 换码；YouTube 推流码一般不变。

## 发布读数

- 读法在 `app/scripts/collect-<平台>.js`（`grab`）、`videos-<平台>.js`（`grabVideos`），页面改版照着改。B站优先走创作中心同源接口 `/x/web/index/stat`（兜底页面文字和公开接口 `api.bilibili.com/x/relation/stat`），作品走 `/x/web/archives`；小红书接口要签名，只能读页面；视频号数据在 iframe 和影子 DOM 里，翻页链接要在应用自己的脚本环境里找；视频管理页上的时间是本机时间，按本机时间算发布时刻，作品编号（`weixin:<数>`）还用当北京时间算出的那个数，不换。找不到先换个找法，再下“这个平台没有”的结论。
- 读之前等网页停在不是登录页的地方，最多一分钟（小红书打开后先跳登录页，过一会儿自己续上登录跳回来），一分钟还在登录页就记登录失效、不再重开；一直在加载的页面最多等十秒。读到一半整页跳走了，等它停下来重读（`app/page-wait.mjs`）。
- 读不到不等于没有：落在登录页或读一半出错先重试一次；失败沿用上次的数，只更新不删，不判“没登录”。要人处理的问题统一汇到 `/api/problems`，在顶栏警告里报；每条有「已解决」，点了记进 `app_state`（`problems/dismissed`，记下这条问题的 `at`），同一个问题下一回又出了再报。
- 往「数据」页加统计、图表，一律做成 `cards/` 下一个默认关闭的功能包（约定见 CatBox 的 `platform/docs/cards.md`；交给界面的工具见 `web/accounts.js` 的 `cardBoard`，后台读公共数据经 `manage/pack-shared.mjs`），计算、接口、翻译都放在它自己的文件夹里，不往页面、公共代码和 `lang-en.js` 里加；视频列表、日历固定保留。改完跑 `node platform/bin/pack-check.mjs media -- npm --prefix media test`，逐个拿掉都要照常过。
- 涨粉和转粉率只用自己存的历史（`cards/growth/`、`cards/conversion/`），不用各平台后台的近期数；没读数的日子不补，历史不够写「数据还不够」。
- 粉丝数 0 是真的 0（新号），照样存；没找到粉丝数才算没读到。网页读到 0、上次却不止几个的，当没读全。
- 视频不见了、没过审、有地区不能看由 `manage/video-watch.mjs` 判断，每个平台的状态在 `app_state`（`video_watch/平台`）。没读全的那次不判断、不改状态；第一次读只记底，不报不见了；视频号没有视频编号，不判断不见了。
- 一个平台读完就交一个（`partial`），一轮读完再交一次（这时才问官方接口、认新视频）；一轮的读数记同一个时刻。一个平台读超时（平时三分钟，`--all` 十五分钟）就关掉它的网页、记下错误接着读下一个：已经读到的粉丝留着，停在登录页的记成登录失效；错误里只记停在哪个域名和路径。有平台没交上的，等用户下次叫刷新再读。全部交齐后再由服务查询已授权的官方接口平台。服务日志里每个平台记一行读到了什么；「抓各平台数据」开着、超过两个间隔没读到，顶栏报好久没读到（间隔照那条任务的 `when` 算）。
- 平时只读最近 31 天，`collect --all` 才翻全部历史。同一视频由自媒体这段对话的 Agent 认（独立使用时用装了的第一家），不按标题、日期猜；`match` 全部重认。
- 写库只经 `interaction_store.py ingest`；视频号在库里叫 `wechat`。
- 「列表」里定时发布、还没发的几条排在最上面，一起套在一个直角虚线框里（`.schedbox`），每条下面只用颜色点标发到哪几个平台。
- 封面有防盗链，经 `/api/accounts/cover` 用 curl 代取，只许平台图床的 https 地址。
- 抖音、B站、小红书、视频号没有个人能用的数据接口；能走官方接口的平台照 `common/youtube-api.mjs` 的样子接。

## OBS

- OBS 要开着（`open -g -j -a OBS`），WebSocket 服务器开、带密码。场景从下到上：纯色底、「自媒体话题」、摄像头、「自媒体前景」，加麦克风和不显示的「抠像遮罩」。
- 「设置 → 直播」由服务指向本机中转（`rtmp://127.0.0.1:19350/live` 加码 `cupcat`，地址必须带应用名），别手动改。不用 obs-multi-rtmp。mediamtx 关 MoQ。
- 同时收到两个开推指令 OBS 会卡在“在推却不发”，只有重开 OBS 才好。推流问题先看 `~/Library/Application Support/obs-studio/logs/` 最新日志的 `rtmp stream` 行。
- 不在直播时重开 OBS：先停卡住的推流，`osascript -e 'tell application "OBS" to quit'`，再 `open -g -a OBS`。崩溃后重开先删 `obs-studio/.sentinel/` 里的 `run_*`（免得问安全模式）；场景存档停在旧样子，经控制端口重摆，别改存档文件。
- 换摄像头只经直播台（苹果抠像插件 obs-mac-backgroundremoval 换设备瞬间会崩，直播台先挪走人、关抠像再换）。关摄像头不关场景项、不点小眼睛：部分 USB 摄像头一停止取画面就会掉线；程序是把人挪出画面、清空设备，掉线后自己接回。不改摄像头原有滤镜链，只在最后加层。直播中不关虚拟摄像机（直播伴侣靠它）。
- 摄像头镜像用负缩放时锚点必须是左上角（`alignment: 5`），苹果芯片上居中锚点加负缩放会把人甩出画面。
- 虚拟摄像头的系统扩展要用户批准（`systemextensionsctl list`）；偶尔启动报“安装系统扩展时发生错误”，重开 OBS 才好。它对外报 1920×1080，实际送整幅竖画面。
- 录像：OBS 的「推流时自动录像」关掉（`user.ini` 的 `RecordWhenStreaming=false`，OBS 关着时改），只由 `live/recorder.mjs` 录到主目录 `videos/直播录像/`，一场一个文件、中途不切段；总量超 10G 从最早一场删，只清带标记文件的目录；另一个活着的服务进程开的录像不接手、不停。认目录时先解开软链。同一时间只开一个服务进程。收评论、转写时一条出错只跳过那一条并写日志。
- OBS 比服务先开时浏览器来源是空的，服务会让它重新加载；新加的浏览器来源第一次可能不渲染，重开 OBS。OBS 浏览器缓存旧图，素材地址带 `?v=改动时间`；它没有 H.264 解码。
- 预览只取小图，截大图让 OBS 掉帧。卡不卡先量 GetStats 和真实帧率。
- 着色器靠 obs-shaderfilter，Mac 上走 OpenGL：不能写 `[unroll]`，`cast`、`round` 不能当名字，随机数不用 sin；文字或贴图换了要删层重建（服务连上 OBS 时做）。
- 抠像用自己跑的 RVM（`matte/matte.py` 经 Syphon 送带透明度的整帧），送不到退回苹果抠像；画面和遮罩必须同一帧。运行环境在本机 `.local/media/matting/`，换机器要重装。不用 obs-backgroundremoval；MatAnyone 只许非商业用途。
- 声音：两个浏览器来源都勾“通过 OBS 控制音频”；前景层“监听并输出”，背景层不监听，朗读只在背景层放。抖音、视频号的声音是直播伴侣自己收电脑声音。

## 应用和系统的坑

- macOS 的摄像头、麦克风、辅助功能、屏幕录制权限按“谁带起来的”算：服务、终端服务、抠像器由 CatBox 平台经 `start.mjs` 带起来，权限给 CatBox。改了 `term/term-server.mjs` 要重启时在 CatBox「开发 › 资源」停了再起，不在别处起；重启会断掉里面的 Agent，先看有没有人在用。
- 直播间、平台后台网页报正常 Chrome 的 User-Agent（CatBox 应用设的；带 Electron 字样时视频号登录会跳回、抖音报“访问太频繁”）。
- 直播间网页不降速（`backgroundThrottling: false`），视频暂停并静音，不给摄像头、麦克风权限。`app/mic.mjs` 听麦克风走另一个分区，只在直播时听。
- 数据、人设画像、直播记录、设置是自媒体对话右栏的页签（`templates/media/template.json` 的 `tabs`）；「直播」页（整页是电脑直播台，写了 `keep`，开过就不收）和直播的设置是下面「直播」对话的（`templates/live/template.json`）。直播和剪辑是产生数据的入口，自媒体对话管数据：数据页、直播记录不往直播页跳。页面经 `window.webkit.messageHandlers.shell` 发 `{ op: 'mode', mode, item }` 换页：`app/host.mjs` 把人带到那段对话的那个页签（哪段、哪页在 `app/goto.mjs`）；`mode: 'edit'` 带 `item: 'p:<项目>'` 的带到那支视频的「剪辑」。页签从藏着到露出来，`host.mjs` 调那一页的 `window.cupcatShown()`。
- 窗口不在当前桌面时后台截图是一片深色、动画不走帧，不是页面坏了。
- 转写用 FunASR（CatBox 里在总目录 `tools/funasr`，脱离 CatBox 在主目录 `.local/audio-tools/funasr`，起来二三十秒），没装好退回 whisper（`CUPCAT_ASR=whisper` 强制）。抖音要开着直播间网页才算在播、才转写。
- 自媒体标志只有模板的 `icon.svg` 一份（左栏用的就是它）；`media/web/icon.svg` 是指过去的软链，网页图标从这里读，不另放一份。应用图标是 CatBox 的（CatBox 的 `web/logo.svg`）。

## 直播画面和素材

- 每套滤镜的版面是数据（`live/layouts.mjs` 的 `THEME_LAYOUT`）；加了滤镜、换了背景重跑 `scripts/look-shots.mjs` 出格子截图。摆位置避开手机上被平台盖住的地方：最顶上一条和下面三成左右。
- 直播特效的固定素材是代码的一部分，放仓库 `assets/`（`backdrops/` 黑板底图、`puppet/` 剪纸人部件、`logos/` 平台标志、`looks/` 滤镜格子图），进 Git；生成过程里的候选图、中间文件、日志不放进来，用完删掉。
- 场景背景素材放 `assets/scenes/`，没有素材的场景直播台不列出来：写实的生图或生视频，不用代码现画；不放桌子，人前不挡东西，地面铺到画面底。生图用哪家在 CatBox 里先读 `GET ${CATBOX_API:-http://127.0.0.1:4500}/api/chat/image?id=<对话编号>`（给 `agent`、`model`、`effort` 和命令，用户在对话底下选的），以它为准；不在 CatBox 里才用设置里选的（`/api/agents` 的 `image`）；生视频先问主播。Codex 改图时 `-i 图片` 放在提示词后面；提示词写明不要人；要量位置的地方（照片框、镜面、屏幕）先填纯绿，量完再换。
- 字体由 `common/fonts.mjs` 从系统按需下载的字体集取出，不复制、不进 Git。剪纸人部件、平台标志缺了退回文字。
- 倒计时闹钟和弹幕是可选的，直播台音量那一行的两个按钮开关，画法在 `web/stage-extras.js`。倒计时存到点的时刻（`settings.timer`），到点闹钟响到主播按停，最多响三分钟。弹幕（`settings.danmaku`）是不经主播挑、自动上画面的，每条先过 `live/room.mjs` 的 `flyable`：带联系方式、网址、引流的话、别的平台名字的不飞；只写那句话，不写用户名。
- DJ 台贴进来的图存在运行目录 `dj/`，用过就删：只留正在屏上的和刚贴进来的那一张，换下、撤下、服务重开就删。
- 上屏内容（以各平台直播规范为准）：背景一眼看得出不是实景；AI 生成的图或字带显著标识；真人出镜不换虚拟形象；画面里不出现别的平台的名字和标识、二维码、联系方式、引流的话，观众发言只写用户名、靠颜色分平台；人物衣着保守。

## 剪辑页

- 点开一条是接 Agent 原有的那段对话（终端服务里的会话），不另开、不自造 Harness。同一段对话不能两边同时聊：正在 Claude 应用里开着的不抢，问过再接。
- Agent 那一套是独立模块 `templates/media/media/platform/agent/`（总入口 `platform/agent/index.mjs`）：设置和模型清单（`agents.mjs`）、对话宿主和会话（`host.mjs`、`session.mjs`、`drivers/`）、额度（`usage.mjs`）、在干嘛（`phase.mjs`）、对话记录解析（`transcript.mjs`）、交接稿（`handoff.mjs`）、上下文（`context.mjs`）和对话页（`chat.*`）。它只引自己目录里的和 node 自带的（`test/platform.test.mjs` 管着）；设置存哪（`store`）、一次性的活在哪跑（`workDir`）、运行目录由用的一方传进来。自媒体自己的接法（剪辑页换模型、交接的编排）留在 `edit/agent-handoff.mjs` 这些地方。
- 中栏是自媒体自己的对话页（`platform/agent/chat.*`），底层是哪家的命令行不露给用户，页面上没有换成终端的按钮。只有没有驱动的 Agent（设置文件里自己加的命令）才开成终端；每一条用哪种记在终端服务运行目录的 `agent-modes.json`，`/term` 和 `/chat` 按它互相跳，剪辑页和手机只管打开 `/edit/term`。同一段对话不两边同时开：换的时候关掉另一种，接的是同一段（各家命令行自己存的记录）。没有驱动的、清单只给了终端命令的，这一条记成终端。嵌进来的框高度不写 auto。点标题展开这一条的本地目录、占用和 Agent 会话 ID（`/api/edit/info`）。
- 对话页把 Agent 提到的本机图片直接显示出来：`file://` 或绝对路径的图片链接（`[名字](路径)`、`![名字](路径)`）画成图，经终端服务的 `GET /api/agent/image?id=&path=`（`platform/agent/host.mjs` 的 `imageIn`）取，只给这一条的目录和自媒体目录下的 png、jpg、webp、gif。
- 对话在终端服务里跑（`platform/agent/host.mjs`，和终端会话同一个进程，权限一样）：一条一段 `platform/agent/session.mjs`，底下按这一段选的 Agent 选驱动——Claude 是 `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool=stdio`（`platform/agent/drivers/claude.mjs`），Codex 是 `codex app-server`（`codex.mjs`），Antigravity 走 ACP（`acp.mjs`，`agy acp`）。加一个说 ACP 的 Agent 只往 `platform/agent/session.mjs` 的 `DRIVERS` 加一行。默认免确认运行（支持界面一键切回「每步先问」模式；默认模式下驱动答复允许，ACP 启动带 `--dangerously-skip-permissions`，Codex 线程设 `approvalPolicy: never`），终端方式开的各家也带各自的全自动开关（`platform/agent/agents.mjs` 的 `AUTO_FLAGS`）。提问、批计划变成对话里的卡片，点了经 `/api/agent/answer` 答回去；状态 idle／run／ask／done／error／gone 由驱动报，进 `/api/sessions` 和左栏。平台只起用户自己登录好的命令行，不碰登录和令牌。从哪一段接由 `edit/edit-projects.mjs` 的 `resolve` 给出 `spec`（`resume` 接这一段、`last` 接这个目录里上一段、`sessionId` 加 `prompt` 新开交接）。测试用 `test/fake-agents/` 里的假 Agent（`test/agent.test.mjs`、`test/ui-agent-chat.test.mjs`）。
- 对话不能卡死：Agent 发来的每个请求都要有回音——认得的照常答或变卡片，认不出的（驱动里没处理的方法、没有问题的提问）用 `platform/agent/plain.mjs` 的 `strangeAsk` 做成卡片（原文加「允许／拒绝」）等用户答，不悄悄回错；一轮完了还挂着的卡片、驱动那边已经没有的卡片都收起来。进程层（`platform/agent/proc.mjs`）对方的请求当场交给驱动，不挪到下一拍（不然跟后面的「这一轮完了」先后会乱）。在干活时好几分钟没动静（电脑睡着的那段不算）`session.mjs` 发 `stuck`，对话页出「停下」「重开」；停下先让它停，等一会儿不应答就收掉，重开直接收掉，两样都由宿主在下次开这一条时把为什么收的、哪几句没送出去放在最后，接着原来那段。用户点的停下不算出错。Agent 报的错经 `explainError` 归成额度（带恢复时间，Claude 的 `rate_limit_event`、Codex 的 `account/rateLimits/updated`）、登录、模型、太忙、网络几种说中文，认不出的照原话；它自己在重试的说一次「正在重试」。原话、退出摘要（`exitLine`）、认不出的消息和输出都写进日志（终端服务的输出进自媒体日志，前缀 `[对话 <条> <Agent>]`）。要接的那段没了：Claude（`--resume` 报找不到）由 `session.mjs` 换一个新开的驱动，Codex、ACP 的驱动报 `fresh`，都在对话里说「新开了一段」；新开的 Claude 编号经宿主的 `onNative` 报给 `POST /api/edit/native`（`edit-projects.mjs` 的 `setNative`）记下，以后按它接。Agent 进程各自单独一个进程组，收的时候整组收（连它开的子进程）；起的都记在运行目录 `agent-pids.json`，终端服务被收、Ctrl+C 时全收掉，下次启动先收掉上次留下的（`proc.mjs` 的 `usePidBook`、`killAll`、`reapStale`）。各家命令行比 `host.mjs` 的 `TESTED` 旧时开对话说一句该升级了；升级后测过就改 `TESTED`。加驱动时照这几条接，测试在 `test/agent-steady.test.mjs`。
- 视频项目是库里 `works` 的一行（`name` 就是 `videos/` 下的目录名，本地删了这一行还在），由剪辑清单每次重算时同步状态。
- 剪辑清单里本地项目发没发、还没到点的定时稿、「发布」的标题配文，都读库里作品的发布记录（`work_log`，写法见 [publish](../publish/SKILL.md)「发布记录」）；「文件」页的「已备份」读同一张表里的备份记录。
- 每条视频接的哪段 Claude 对话：先在 Claude 应用的会话清单里找，找到或接上就把会话 ID 记进库（`settings/edit-sessions`）；应用里找不到了按库里记的 `claude --resume` 续上。
- `/edit` 剪辑页开的对话带的上下文（`platform/agent/context.mjs`）：这一条自己的（`videos/<项目>/AGENTS.md` 或 `.catbox/AGENTS.md`，有才算，`common/chat-agents.mjs`）加叠上去的几份（比如技法、旅游视频的做法），只给路径、Agent 自己读；对话方式里 Claude 放进系统说明、Codex 放进开发者说明、ACP 放在第一句话前面。叠的记在库里设置 `agent-contexts`，接口 `/api/contexts`，Agent 用 `node templates/media/media/bin/context.mjs [add|remove <文件>] [--id <编号>]` 看和改（不给编号就是自己这一段），下次开这段对话生效。仓库根的 CLAUDE.md、AGENTS.md 由各家按工作目录自己读，不重复给。
- 手机 App 的对话（`edit/edit-chat.mjs`）这一条是对话方式的，字直接交给 `/api/agent/send`；下面几条只管终端方式。终端方式送字排队连发；Agent 干活时说的话直接当插话送，只有一分钟内刚起来的会话才等 Agent 起来（最多 25 秒）。没送到的标「没送到，重发」，不悄悄撤掉。
- **送字的保险是“确认字出现在输入框里才按回车”**：先贴字，读屏幕确认字出现在 Agent 输入框里才回车；没出现（没认出的确认框、别的界面、任何不在等人说话的状态）就不回车，页面自动换成终端原样让用户处理。认选项只是方便；碰到新的卡住情况先查这条为什么没兜住，不再补模板。
- 送字前每次现看屏幕有没有选项：整张重放的屏幕交给 findMenu；没读到屏幕不记成“没有选项”。带编号的和没编号、写着 Enter to confirm / Esc to cancel 的都认；有选项时不送字、不回车，字留在输入框。信不信任文件夹由用户点，Agent 不替选。
- 贴图：缩到长边 1600 以内，存到 `.local/media/edit-chat-images/`（留七天），对话方式把图片路径接在话后面一起交给 Agent，终端方式先逐张粘路径（认成附件）再粘字、回车；记录里显示「［N 张图］」。
- 焦点不能被抢：`app/` 开的每一个网页都写 `focusOnNavigation: false`（新加的也要，测试会查）；其余由 `app/focus.mjs` 还给用户最后操作的那一页，每还一次记进 `~/Library/Application Support/CatBox/chats/media/focus.log`，有新记录就去堵源头。做实验不开会弹到用户面前的窗口。
- Claude 应用的会话清单（`~/Library/Application Support/Claude/claude-code-sessions/`）不是公开接口，升级后字段可能变；记录有几个 G，只在点「复活」时扫。剪辑页「新开」的项目沿用发起新建时选着那条的 Agent、模型和强度（手机上的「新开」沿用自媒体这段对话的），记下以后不再跟着变，在项目目录开新对话。
- 接 Claude 对话前先让它找得到记录：Claude 只在当前目录真实路径对应的文件夹里找，目录改过名或从软链进去的会报 `No conversation found`。`edit/edit-projects.mjs` 的 `reach` 在给出接续命令前检查，记录在别处就放链接指过去（同编号文件夹一起链）；所有项目都走这一步，不手工搬记录。
- 左栏（电脑和手机一样）分四段，每段上面一道分隔线和段名：「草稿」是 `videos/` 里还在、没定时也没发完的项目；「定时」是定了时还没到点的（本地清掉了也列，按发布时间先后）；「发布中」是一部分平台已发、还有平台没发完，或已提交没核实的（`common/video-publication.mjs`）；「已发布」收着，点段名才展开，段名旁只用折叠箭头，不用加号。本地还在的项目，发布记录里各平台最新一行都公开了（不发、撤了的不算，至少一个真发出去），交付清单 `plan` 排了的平台也都发了，就落到「已发布」，本地目录照旧能打开；CatBox 左栏同样多一组「已发布」（`bin/videos.mjs`），本地清掉后不再列。小图做过一次就按项目编号另存一张（`edit-thumbs/projects/`），本地素材清掉以后用这张。本地清掉的（定时的、已发布的）算已归档：中栏只显示「已归档」和「复活」，不露以前的对话，点复活才接上；右栏什么都不放。每条的 Agent 状态（`/api/edit/phases`，判定在 `platform/agent/phase.mjs`）从 Claude 的对话记录读，不看终端屏幕动没动：
  - 在干活（这一轮没完）：整条底色流动。
  - 在等别的东西：前台一条命令跑了 20 秒还没回来（上传、出片），或者这一轮完了但还挂着后台任务、定了时间回来。右边空心圈，鼠标停上去写着等的是什么。
  - 在等你：问了问题、要你批计划、屏幕上弹着要你批准的选项，或者干完了你还没看过。右边实心黄点。
  - 干完了你也看过了：什么都不标。
  - 对话记录说这一轮没完、屏幕却一分钟没动又没有选项，算停了。终端里跑的不是 Claude（Codex、Antigravity）时照屏幕动没动猜：在动是在干活，不动是干完了。对话方式的不猜，用驱动报的状态。
- 本地项目右键「删除」（`POST /api/edit/sessions/delete`）：先关掉这一条开着的终端，`videos/<项目>` 整个挪进废纸篓（重名加时刻），清单里随即拿掉；已经发布、不在本地的那几条不删。
- 右栏是几个定死的标签：本机有项目目录的是「剪辑」「录像」「文件」，没有的是「剪辑」「发布」。不能关、不能拖，没有「工具」，Agent 加的预览页（交付清单的 views）也不进右栏，给用户看的图在对话里显示。标签表在 `web/subapps.js` 的 `APPS`（名字、这一条有没有它、几个版本、地址）。露着哪个、剪辑看哪个版本，每一条记在本机（`cupcat-edit-tabs`）。每个看过的标签一个框（`web/edit.js` 的 `showFrame`）；在录的标签亮红点；框最多 6 个，多了撤掉最久没看的，不撤在录的。标了 `reopen` 的（录像）每次换回来没在录就重新打开。外层提供原生视图通道（`webkit.messageHandlers.editpane`）时框改由外层开，剪辑页只告诉它露哪个、右栏在哪（`show`、`lift`、`rect`）；外层要关的视图没存上、或退出时有在录的，调 `cupcatTabRefused` 切回那个标签。
- 「剪辑」是时间轴剪辑（`templates/vibecut/engine/`，`edit/edit-engine.mjs` 挂在本机服务上，只给本机入口），有几个版本（中文版、双语版……）时标签上写着看的哪个，点它换：本机有项目目录的，一个版本一个工程，打开 `videos/<项目>/project/剪辑*.otio`（视频对话下面再挂的下级视频对话一样能开，`common/paths.mjs` 的 `nestedVideoDirs`，编号是 `p:<videos/ 下的相对路径>`），工程锁只在剪辑命令行改工程时占着、对话在忙不锁，版本名记在 `project/剪辑版本.json`。第一次打开时没有工程就建：剪辑后台（FableCut）里有同名工程的单向转过来（几个版本转几个文件，`templates/vibecut/engine/core/fablecut.mjs`），没有就建空的；原工程不动。本地清掉、只在剪辑后台里的还是 FableCut（`cut/`、`edit/edit-cut.mjs` 原样留着，手机剪辑和串流也还走它）。测试不在真项目里建工程（`test/isolate.mjs` 的 `CUPCAT_EDIT_WRITE`）。
- 浏览器内核连同一个地址最多同时六条连接，直播台的推送、音量、预览小窗一直占着 `127.0.0.1:4319` 的几条。右栏页面地址不换（换了本机存的设置就读不到）；一直挂着的请求（剪辑读视频、工程推送）走 `localhost`（`templates/vibecut/engine/web/preview.js` 的 `side`，服务给这两种放行跨地址）。切走的框睡下（`web/edit.js` 调页面的 `cupcatSleep`，跨源的发 `vibecut-recorder-sleep` 消息；页面自己记 `window.__cupcatAsleep`，停播、关推送、放掉读视频的连接），露出来的叫醒（`cupcatWake`，跨源的发 `vibecut-recorder-wake`）；新加的页面要一直挂着连接的，也照这样做。
- 剪辑预览那一帧读了 0.3 秒还没出来时画面正中转圈。
- 手机剪辑的预览视频贴顶，操作栏紧跟视频；播放键、时间、全屏自己画，跳转在时间轴上拖，见下面「预览」页那条。手上这版旧了，画面顶上一条红的写着，新的出好了点它换、没出来点它再试；工程一时是空的照看手上这版，还没有预览时才放导出过的成片。
- 手机往电脑传文件一律用 `cut/send-file.js` 的 `sendFile`（带请求标记、能取消、30 秒没进度自己停、断了说明原因；锁屏、切到后台的时间不算；取消或断了，电脑上的半截文件会删。给了 `tag`、文件是刚挑的，在 CatBox 安卓 App 里交给原生后台上传，锁屏照传，页面重开用 `sendFile.pending(tag)` 认回），页面上每个文件都给「取消」，没传上的留着给「重试」；不另写 `XMLHttpRequest`。
- 剪辑上面左边播放器、右边侧栏（素材、字幕、属性、发布、批注）；侧栏「发布」的标题、标签、排期（时刻、平台、「各平台分开定时」给某个平台单独定的时刻，默认只有 X 不勾；勾着 TikTok 时多一行英文标题，不填就用中文标题）写进项目的交付清单（`templates/vibecut/engine/serve.mjs` 的 `/vibecut/deliver`）。电脑和手机的「发布」都只送动过的那一样（`plan` 只写 `at`、`platforms` 或 `times` 里动过的那个平台，标签写 `{ add, drop }`），服务端并进清单，别处刚改的不盖掉。排期由剪辑部分 `edit.plans` 交给管理的日历：点线框，各平台实际的时刻用 `serve.mjs` 的 `planTimes` 取，不在同一天的一天一条，点了回剪辑打开那条；计划的平台在发布记录里都定时或发了就不再列，日历上换成各平台读回来的那几条。
- 本机有项目目录的还有两个标签：「录像」是剪辑后台的录音室（本机 64979），提词器就是这一条的稿子（项目里 `project/文案.txt`、`文案.txt`、`口播稿.txt`、`project/口播稿.txt` 第一个存在的就是、空的也算，都没有就新建 `project/文案.txt`；查找在 `templates/vibecut/src/script-file.mjs` 的 `findScript`，手机录音页共用），没在录时在提词器里直接写、改，停手就存；切走时关摄像头和麦克风，切回来再开（在录的照录）。「文件」（`web/files.*`、`edit/edit-files.mjs`）左栏是项目目录树，右边是选中那层的子目录和文件，图片、视频出小图（存在 `.local` 的剪辑缩略图缓存里），只看项目目录里面。双击文件开查看：视频、音频直接放（`/edit/files/raw`，只送图片视频音频），图片放大、点一下看原始像素（HEIC 这类网页看不了的用 2048 的大图），右边是详情（`/edit/files/info`：大小、分辨率、时长、帧率、码率、编码、色深、音频，视频音频用 ffprobe、图片用 sips）和「拷贝路径」（绝对路径）；Esc 关，←／→ 换上一个、下一个。
- 手机剪辑走 https（自签名证书，手机网页录音只在 https 下能用），地址在应用菜单「手机剪辑地址…」。手机「成片」是电脑拿剪辑的工程（每个版本一个 `剪辑*.otio`）用剪辑的导出现出的 720p 串流（`edit/edit-stream.mjs`，缓存在工程旁边的 `.cache/mobile-stream/`），一次只出一个；同时切成小段（画面、声音各一份，文件名是内容哈希，`templates/vibecut/engine/tools/pieces.mjs`，存 `.cache/mobile-stream-pieces/`，片单 `pieces.json`），手机照片单先取正在看的那段、再补齐，存进 IndexedDB 用 MediaSource 拼着放（`cut/pieces.js`），换一版只下改了的几段；放不了小段的（非 Chrome 内核、小段坏了）退回整条的 `preview.mp4`；段的封法变了改 `pieces.mjs` 的 `VERSION`；现在这一版还没出好时（工程改了、做法变了、服务重启过），接口另带 `old`（以前出好的最近一份，字和动画也是那一份的 `live.json`），页面先放它、顶上写是旧版和新的出到多少，不干等；什么都没有的在画面正中转圈写进度；「导出」调剪辑命令行的 `deliver`，导好接着存进手机（`edit/cut-tools.mjs`，跟 Agent 交付同一条、含检查），成片里记的工程版本等于工程现在的版本才算导好。
- 导入素材去重：手机传之前先报大小和摘要（`cut/send-file.js` 的 `signOf`，电脑那边 `edit/same.mjs` 同一个算法，改一边要改两边），项目里有一样的就不传；收下时再按整份内容比一遍，一样的不留第二份。录音不比。
- 剪辑里按「多久没用过」清的共用缓存（字的图、预览小段、分块、动画、挡脸）：用之前调 `claim`（续时间、回在不在），清旧的用 `sweepOld`、`namesIn`（`templates/vibecut/engine/tools/cached.mjs`），不自己写「先看在不在、再续时间」。
- 素材列表用说内容的短名字代替文件名（`edit/titles.mjs`）：传上来就在后台抽三帧，用那条视频对话的那一家 Agent（轻的一档）一批最多六条起中英文名，存 `project/素材名字.json`；没起好的先显示文件名、转着圈，叫不动 Agent 的歇十分钟再试；看过却起不出的记次数，三次不成就一直用文件名，服务重启也不从头试。只起名字，不判断能不能用、不听写不量；给 Agent 的批注和命令仍写文件名。命令在 `platform/agent/agents.mjs` 的 `lookCommand`。
- 手机「素材」页点一条直接弹窗（上播下详，无单独「详情」按钮；录音也能打开放并标出片子里用到的区间）；视频放的是小版本（`edit/small.mjs`：短边 720、半秒一个关键帧，放 `project/.cache/small/`），看素材清单时后台一个个做，没做好、放不了时放原片；导出和剪辑一律用原片。
- 手机「预览」页只有一条时间轴（`#tl-track`），在画面下沿：上一版改过的几段、镜头两行，没有的那行不占地方，不放字幕（太小看不清），修改意见的标记画在上面；还没有镜头信息时是一条细进度条。单指拖播放位置、双指放大和左右看、双击放大或还原，都在 `cut/tl-zoom.js`，往时间轴上加东西一律按总长的百分之几摆，放大时自己跟着走；不用播放器自带的控件，全屏时才用。这条视频的 Agent 在干活时（平台对话状态是 run）：没出过的预览先不出，只说「Agent 正在改」，出好的照看；批注照样能写、能交，交了排在后面；批注点发送当场收起对话框、进列表，转字、传素材、存到电脑都在列表里等（`cue-kit.js` 的 `outbox`，手机和电脑剪辑页共用）：没存上的自己重试；关了页面再开也在，转字、传素材到一半的留着写好的字和圈，写明哪样没成、点开接着写；执行前先等存完。页面只交一条条带编号的改动，电脑记着收过的编号和交出去、删掉的内容（`edit/cue-store.mjs`，跟批注一起在 `project/cues.json`），重交的不做两遍；换版本回 423，选版不拦。导出、存进手机的进度就排在预览页那排按钮下面，不弹窗、不浮在别的上面；要等的都能取消（导出、存进手机、生成预览）。在 App 里存进手机时，先发 `{ catbox: 'save-here', url }` 问外壳能不能把进度交给这一页（外壳回 `{ catbox: 'save-here', url, ok: true }`，再一路发 `{ catbox: 'download', url, state, loaded, total }`；取消发 `{ catbox: 'save-cancel', url }`），外壳不认得就由它自己弹。手机传上来的素材只登记、出缩略图和手机上放的小版本，不派给 Agent、不在后台量；剪到哪条，Agent 自己当场看（剪辑技能「素材用到才看」）。点开一条素材只有画面、能拖的进度条（黄的是用进片子的几秒）、一句拍了什么和片子里用在哪：抖不抖、逐段说明、要留神什么都是 Agent 自己用的，接口就不往页面上送。手机「素材」页删素材前先查还有谁在用（`templates/vibecut/engine/in-use.mjs`：各版工程、版本树上的点、贴图和挡脸），在用的不删，说清是哪一版。手机页面加了新的写接口，`common/remote.mjs` 的手机清单一起加（`test/remote.test.mjs` 照页面脚本查）。
- 手机「录像」页中间是提词稿，录音在最底下一条，录完自动存进剪辑素材（每段视频对话对应单一版本）。提词稿读写本项目文案文件，缺稿时可从字幕轨取字并存为 `project/文案.txt`。文案工具栏提供保存按钮和状态，收到电脑确认后才显示已保存。安卓 App 的「浮窗提词」和录音键都在底部；录音键上面一行选麦克风（记在这台设备上，录着不能换）：没有「自动」这一项，框里一直是正在用的那个；插着 USB（或插线的）麦克风就用它，不管上次用的、选的是哪个；App 里插着时别的选不了（系统收音自己优先用插着的），选项禁用、写明要拔掉才能用，手机浏览器里能改选、只管这一次；没插的默认上次用的，新接上的换成它，拔掉了换到还接着的，换了都提示；自己选了「手机自带」的不去连蓝牙耳机（耳机收音走 `cut/headset.js` 的 `catboxListen`，跟对话页同一份）；App 里接着哪些麦克风、录的时候真在用哪个，都问外壳（`catboxMics`、`catboxMicNow`），网页自己的列表不含 USB 接收器；浮窗只使用确认保存的文案，再交给 App 打开相机（`test/ui-float-prompter.test.mjs`）。
- 剪辑本身的规矩见 [剪辑](../../../vibecut/SKILL.md)。
- 剪辑的工程是一个 `.otio` 文件，界面和 Agent 的命令行改的是同一个文件；Agent 怎么剪（命令、操作、锁）见 [engine/AGENT.md](../../../vibecut/engine/AGENT.md)。开发时不在正式服务上试：`node templates/vibecut/engine/tools/dev.mjs [--port 4399] [--doc 某个.otio]` 起一个临时服务（不给 `--doc` 用系统临时目录里的示例工程，给了改的就是那个文件），在应用内右侧的浏览器里打开它打印的地址。剪辑后台的工程转一个看：`node templates/vibecut/engine/tools/cli.mjs import-fablecut <新工程.otio> <剪辑后台的工程名>`。测试：界面 `test/ui-engine*.test.mjs`，导出 `test/engine-export.test.mjs`，命令行和锁 `test/engine-agent.test.mjs`。

## 设置和后台

- 设置左栏三段，各隔一条线：通用、平台、Agent；各 Tab 自己的偏好；拿来看的（规范、数据库、文件、日志、服务状态、插件和模型）。各 Tab 的设置登记在那个部分 `part.mjs` 登记表的 `prefs`（键、名字、几个选项、默认值），设置页照 `/api/prefs` 画，值存在 `settings/<部分>`；加一项只动登记表。从哪个 Tab 点齿轮，先落在它那一段。按时跑的事不做成设置，写成 CatBox 的定时任务。
- Agent 页改了不马上生效，点「切换」才存（`POST /api/agents`）。剪辑页某一段换 Agent（`POST /api/edit/model`，`edit/agent-handoff.mjs`）时，把这一段整理成一份交接稿（服务数据目录的 `agent-handoff/`，「文件」页清单里有），在原来的标签里用新 Agent 接着做。交接稿写：以工作区为准（记录和文件对不上信文件）、原来那个 Agent 的工作账（改过的文件、做过的事，失败的标 ✗）、最近的原话（4 万字以内）；更早的全部原话另存 `.history.md`，交接稿里写着去那里 grep。对话方式的会话从终端服务要整段（`/api/agent/snapshot`），终端方式的读 Claude、Codex 自己的记录。换 Agent 时立刻打断正在跑的那一轮，交接稿写明被打断。换走的那个 Agent 的会话停放（清单记录里的 `parked`：Agent → 会话编号和换走的时间；`trail` 记写过的交接稿）；以后换回它时接回那一段（终端里 Claude、Codex 按编号 resume，Claude 先把记录挂到项目目录；对话方式哪个都行；自己改过命令的接不上，当新交接写全），交接稿只写它不在的那一截，中间还换过别的 Agent 就把那几份交接稿一起列给它。Codex 的会话只认对话，`codex exec` 跑的（生图这类）不算；会话编号只认字母数字横线。
- 每段对话自己选厂商（Agent）、模型、强度：对话页输入框下面两个菜单（自己画的，不用系统下拉：按钮和额度圆环一样高，点开往上弹一列，用满输入框上面的空间），一个厂商，一个模型和强度——这家最好的那个模型（清单第一个）分「高」「中」两项，别的模型只有一项、用高（不能选强度的模型不带强度），现在用的不在这几项里也列上、不悄悄改掉。换厂商先弹确认框（要停下这一段交接给另一家），确认了才换，用这一段在它下面选过的模型（没选过用它第一个模型）。额度画成两个圆环（中间写「5」是 5 小时、「周」是每周），环的长短是还剩多少，颜色也是（剩一半以上绿、两成以上黄、再少红）：模型按钮右边画现在用的，模型菜单里每个模型旁边画它自己的（剪辑页用 `GET /api/edit/usage?agent=&model=&models=a,b` 一次取这一家几个模型的，回 `byModel`，经 `{ cupcat: 'usage', …, byModel }` 送过来）；鼠标一停上去立刻出提示（自己画的，不用 title）写还剩多少、几点恢复，移走就没。对话里出「换成 …」时对话页发 `{ cupcat: 'want-tune' }`，剪辑页重新取这一段现在用的（几个窗口开着同一段时跟着对上）。输入框电脑上默认三行高，没有发送键（回车送出，Esc 打断），干活时输入框里右下角出停止键（圆底一个实心方块，不写字）；手机上保留发送键（干活时变「停」）。对话页在终端服务那边，跟剪辑页经 `postMessage` 说：剪辑页给 `{ cupcat: 'tune', models, tunes, agent, model, effort }` 和 `{ cupcat: 'usage', agent, model, windows }`，对话页选了回 `{ cupcat: 'pick', agent, model, effort }`；剪辑页交给 `GET/POST /api/edit/model`（`edit/agent-handoff.mjs` 的 `catalog`、`choose`），额度查 `GET /api/edit/usage?agent=&model=`（`platform/agent/usage.mjs`：Claude 跑 `claude -p /usage`，Codex 问 `codex app-server` 的 `account/rateLimits/read`，Antigravity 跑 `agy -p /usage` 按 Gemini 和别的两组分；只起命令行、不碰令牌，三分钟内问过的用上次的，剪辑页看着时三分钟刷一次）。选的记在库里这一条（`settings/edit-sessions` 的 `agent` 和 `tunes[Agent]`），开对话或终端都照它（`resolve` 的 `spec` 和 `command`）。手动选的只记在这一条，不改设置、不影响别的条；「新开」的项目沿用发起时选着的那一条的 Agent、模型和强度（`POST /api/edit/sessions` 的 `from`）。设置里不选对话用哪个。同一个 Agent 下换模型、强度不收页面：服务经终端服务的 `/api/agent/retune` 交给开着的那一段（`session.mjs` 的 `retune`，对话里说一句「换成 …」），Codex 下一轮带上新的、ACP 当场 `session/set_model`，Claude 在底下重起命令行 `--resume` 接着同一段（在干活时等这一轮完了再重起，重起时说的话先排着）；没开着或是终端方式的才收掉照原来那段重开；换了 Agent 走交接（只动这一段）。
- 没有全局默认 Agent：剪辑页一段自己选过（或新开时记下）的照它；没记过的跟这条视频那段对话，视频没有对话就跟自媒体这段；认视频、评论打分、提取口播这类一次性的活用自媒体这段对话的 Agent、模型和强度。在 CatBox 里经 `GET /api/chat/list` 按目录认对话（`common/platform-chat.mjs`），问不到（独立使用）或那家没装就用装了的第一家（`test/agents.test.mjs`、`test/session-agent.test.mjs`）。
- Agent 页只有「生图」一块（`platform/agent/agents.mjs`），只在脱离 CatBox 单独用时算数；CatBox 里的对话按平台的 `/api/chat/image` 走。生图的产品默认「跟对话一样」（对话那家不会生图就用 Codex；每段对话自己选了厂商的，按那一段算：`/api/agents?chat=<Agent>`，对话里环境变量 `CATBOX_AGENT`，/edit 页开的对话是 `CUPCAT_AGENT`），也能单独选；生图的模型强度一个下拉，最好的那个模型分高、中，别的只有高，默认最好的那个、高，不进命令，由生图的技能写进提示词。Codex、Antigravity 的模型清单现查（`findModels`）：Codex 读 `~/.codex/models_cache.json` 里界面上列的，Antigravity 跑 `agy models`；查齐了留 10 分钟。每个模型带它能选的强度，强度下拉只列这几档。`agy` 的模型名带档位（`gemini-4-neon-high`），和 `--effort` 是同一件事、对不上就报错：清单里同一个模型的几档并成一个，命令里只给不带档位的名字加 `--effort`；Orchestrator 不能给强度。Claude 上下文（`tuneFlags`）：「默认」跟 `~/.claude/settings.json` 的 `model` 走（带 `[1m]` 就带上）；「100 万」拼成 `--model '<模型>[1m]'`；「20 万」不带。`[1m]` 要加引号（会话经 zsh 启动）。
- 设置里「规范」读过的目录和文章存在本机（`localStorage` 的 `cupcat-skills-cache`）：打开就显示上次的，后台静默再取（一分钟内不重取），有变化才换上；上面「刷新」当场重取。
- 「规范」页列总纲、一件事一个技能、资料（`manage/skills.mjs`）；每个技能的说明下面一张脚本表：技能目录 `scripts/`、`bin/` 下的，加上 SKILL.md 里用 `skills/…` 写到的别处脚本，「干什么的」取脚本开头第一句注释，点名字看源码；新加自媒体技能要在 `TASKS` 登记，不在表里的接口也不给读。技能目录不搬动（`skills/` 是几个 Agent 工具共用的软链目标）。
- 后台「数据库」页：只读连接，子进程跑，10 秒超时，最多 1000 行，只给本机入口。左栏最上面是「表的关系图」（打开就是它）：库里没有外键，表之间按同名字段对上，对法写在 `web/settings.js` 的 `DB_LINKS`，各表摆在哪一列是 `DB_COLS`，每张表干什么的一句话是 `DB_NOTES`（关系图里写在表名下面，点开表时写在 SQL 框上面）；加表、加关联时一起改这三处。
- 后台「文件」页清单写死在 `manage/tools.mjs`；代码里新读写一个文件、新下了工具或模型，同一次改动在清单里加一行。五个标签：剪辑工具；其他工具；缓存（删了也没事，下次用到自动再生成，只是慢一点）；视频数据（`videos/` 下每支视频一行，加直播录像，没有项目就是 0，各项目 `project/.cache` 算缓存）；自媒体数据（数据库、记录、设置、密钥、日志）。不能自动再生成的不放缓存。
