# 安全和隐私

推流码的规矩在 [SKILL.md](../SKILL.md#每次都守的底线)，怎么拿、存在哪见[推流码](live.md#推流码)。

- 平台层在 `templates/media/media/platform/`，不认识直播、剪辑、管理，只引自己目录里的和 node 自带的（`test/platform.test.mjs` 管着）：入口和请求分发（`server.mjs` 的 `createPlatform`：本机、外面两个口，认人，`/term/` 转发，设备配对，本机请求标记，再按顺序交给各 App）、Agent 模块（`agent/`）、对话服务（`platform/term/service.mjs` 和对话页、终端页）、部分之间的话（`bus.mjs`）、登记表新老地址（`registry.mjs`）、设备（`devices.mjs`）、转发（`term-proxy.mjs`）、服务状态（`services.mjs`）。自媒体自己的组装在外面：根目录 `server.mjs` 建好直播、剪辑、管理三个 App 和公共的几样，连同平板、手机两把钥匙的门（`gates`）、静态页交给 `createPlatform`；`term/term-server.mjs` 是对话服务的进程入口，给它配上条目编号的规矩、去主服务问一条在哪（`/api/edit/resolve`）、贴进来的文件存进视频项目的 `drafts/`。
- 客户端只认一个入口：本机是 4319，对话服务的页面和接口在它的 `/term/` 下面（`platform/term-proxy.mjs` 去掉 `/term` 原样转过去、带上口令；改东西的请求只认同一个来源；剪辑页的对话框 `/edit/term` 跳到 `/term/term?id=&tone=`）。对话服务照旧单独一个进程，重启主服务不打断对话。本机入口 4319 只认本机 Host，写请求带 `X-Cupcat: 1`（`/term/` 下面的不要这个标记）。局域网只开 4322 一个 https 入口（自签名证书 `phone-tls.*`），是谁、能调什么只看钥匙和 `common/remote.mjs` 的清单：平板钥匙（钥匙目录 `tablet-key`，Cookie `cupcat_key`）管平板面板；手机钥匙（`phone-key`，Cookie `cupcat_edit`）管手机剪辑和手机上的终端（`/term/` 和电脑上同一套转发）。配过对的设备（自己的手机、平板、别的电脑，经 Tailscale 或局域网连 4322，`platform/devices.mjs`）和本机一样，不受清单管：本机设置「通用」页「其他设备」点「配对」拿一次性地址（`POST /api/devices/pair`，`https://<地址>:4322/p/<码>`，Tailscale 的 100.x 地址排前面；十分钟内有效、用一次作废），设备打开就记下凭据（Cookie `cupcat_dev`，一年；盘上 `devices.json` 只存 sha256），那一页列出配过的、能移除（`/api/devices`、`/api/devices/remove`，只在本机）。改东西照样要带 `X-Cupcat: 1`。平板、手机钥匙两套照旧。清单外的一律不给（`test/remote.test.mjs` 把各部分登记的每个地址带两把钥匙各打一遍），新加的接口要给局域网用就在清单里加一行；转给手机直播、终端服务的页面里地址都写相对的。其他服务不听局域网。带钥匙的地址不写进规范和提交记录。
- Agent 控制接口口令每次启动新换，在 `~/Library/Application Support/CatBox/chats/media/control.json`；终端服务口令在钥匙目录 `term.json`。口令不进网页、不进日志。
- 登录状态存在 CatBox 应用的分区 `persist:logins`（`~/Library/Application Support/CatBox/Partitions/logins`）。扫码、短信验证码、系统权限弹窗都由用户自己来；不为读数去退主播的登录。
- 读直播间只读页面上已有的东西：不调签名接口、不抓包、不用第三方推流码提取。
- 进不进 Git 按 CatBox 根目录 `AGENTS.md` 的「敏感与大文件」。
