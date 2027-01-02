---
name: media-dev
description: 开发和维护 CatBox 里「自媒体」项目（代码在 templates/media/media）的代码：电脑直播台（OBS、推流、信息流、上屏）、「数据」页（各平台数据，Agent 经 bin/page.mjs 操作平台后台）、「互动」页、「收支」页、「直播记录」、「剪辑」页（剪辑加命令行 Agent）和「设置」（含规范、数据库、文件、日志、服务）。用于改功能、修坑、上线和测试；直播本身由主播在 CatBox 里操作，从直播录像找口播用 live-clips。
---

# 自媒体开发

一个本机服务（`server.mjs`）出页面，页面是 CatBox 里「自媒体」对话右栏的页（模板 `template.json` 的 `tabs`）；页面做不了的（直播间网页、平台后台网页、听麦克风）由 `app/` 挂在 CatBox 的 Mac 应用里跑（模板 `template.json` 的 `app` 指到 `app/shell.mjs`，CatBox 那边的约定见 `platform/docs/templates.md`）。行为细节以代码和 `test/` 为准，这里只写代码里看不出来的约定、边界和坑。程序说明见 [README.md](../../media/README.md)。

## 每次都守的底线

- **直播中不重开 CatBox 应用、不重启服务。** 查在不在播（`curl -s http://127.0.0.1:4319/api/live`）和重启、请用户重开必须在同一步里，不能查完去编译、跑测试再动手。重开应用会断开所有对话，不在对话里替用户重开：查过没在播，就请用户自己退出 CatBox 再打开，做法照 `catbox-restart`；在播时用户退出，外壳会先弹窗问（模板 `template.json` 的 `busy` 指着 `/api/live`）。
- 上线：测试和审查都过了才合进 `main`；合完查过没在直播再重启服务，改了 `app/` 的请用户自己退出 CatBox 再打开；最后在真的 CatBox 应用和真手机上只看不改地过一遍改到的地方。
- 改完跑测试；改了页面跑界面测试并看控制台；加了交互加界面测试，测不了的交付时明说。
- Agent 不在内置浏览器或别处打开真的直播台、剪辑页、终端页（会接上用户的会话、把终端改小、朗读多念一遍）；看样子用测试里的假服务，用完就关。测试页可临时静音，交给用户的页面撤掉。
- 测试抓数只在 CatBox 应用里做，不在别的浏览器开别人的直播间（别人的弹幕会存进自己的信息流）。
- 跟主播本人有关的东西（名字、账号、直播间地址、发片习惯）只进主播资料（自媒体数据库 `settings/profile`；新装时从 `config/profile.json` 导一次，样板 `profile.example.json`），不写进代码；测试用假资料，真实观众的昵称和发言不进测试、规范和公开包。
- 直播中不许：重启或退出 OBS、动 OBS 场景和来源、在正式服务上试功能、重启中转或杀 ffmpeg、换横竖屏、改浏览器来源的音频设置。非改不可：先在另一个端口起临时服务试（`createApp` 加假依赖），一次改完只重启一次，重启前告诉主播。
- 推流码只存钥匙目录 `push/<平台>.key`。Agent 不 `cat` 这些文件；查转推进程只看 `ps -eo pid,comm`，不打印参数（参数里有推流码）。OBS WebSocket 密码由服务现读 OBS 配置，不另存、不打印。
- 网页的 confirm 一律按取消并告诉 Agent；发布、回复、删除、禁言这类对外生效的操作先问用户。模拟的点击、按键标成 synthetic，不算用户操作。

## 做到哪一步读哪份

细则在 `docs/`（相对本技能目录）。**动手做那一步之前把那一份整份读完**，跨几步就读几份；没做到的不读，这次对话里读过的不重读。

| 要做什么 | 先读 |
|---|---|
| 改任何代码之前：分几个部分、要加的东西写在哪、界面文字的规矩 | [改代码的约定](docs/code.md) |
| 起停、重启、打包、跑测试、试用版、看日志，换数据目录或端口，新加钥匙 | [启动、打包、测试](docs/run.md) |
| 改平台层、入口、认人、局域网、钥匙、读平台网页的办法 | [安全和隐私](docs/security.md) |
| 读写数据库、加表加设置、备份恢复、平台连接、取各平台账号 | [数据和备份](docs/data.md) |
| 改直播台、直播间网页、推流码、直播画面、滤镜、素材，接新平台 | [直播](docs/live.md) |
| 改 OBS、推流、录像、抠像、直播的声音 | [OBS](docs/obs.md) |
| 改 `app/`、系统权限、页签之间跳转、转写 | [应用和系统的坑](docs/app.md) |
| 改平台后台读数、「数据」页、`page.mjs` | [发布读数](docs/collect.md) |
| 改「剪辑」页：左栏清单、右栏标签、发布、素材、剪辑工程 | [剪辑页](docs/edit.md) |
| 改剪辑页里跟 Agent 的对话、驱动、送字、会话接续 | [剪辑页的对话](docs/edit-chat.md) |
| 改手机剪辑：预览、批注、素材、稿子、传文件 | [手机剪辑](docs/edit-mobile.md) |
| 改换 Agent、交接稿、模型和强度、额度、生图 | [选 Agent 和交接](docs/agent.md) |
| 改设置页，以及规范、数据库、文件这几页 | [设置和后台](docs/settings.md) |

## 有哪几页

| 页 | 管什么 | 代码 |
| --- | --- | --- |
| 电脑直播 | 直播台：OBS 预览、推流、摄像头和麦克风、滤镜、DJ 台、信息流，发言拖到预览上就上屏 | `web/studio.*`、`live/room.mjs`、`live/obs.mjs`、`live/outputs.mjs`、`live/dj.mjs`、`live/tts.mjs`、`live/matte.mjs`、`app/rooms.mjs` |
| 数据 | 各平台粉丝和每条视频的数、同一视频合成一张卡、日历、平台后台网页 | `web/accounts.*`、`web/calendar.js`、`cards/`、`manage/accounts.mjs`、`manage/pack-shared.mjs`、`common/db.mjs`、`common/youtube-api.mjs`、`app/accounts.mjs`、`app/scripts/` |
| 互动 | 待处理评论审核流（点赞/接受/忽略）、回复草稿、观众倾向与备注抽屉 | `web/engage.*`、`manage/engage.mjs`、`manage/isolated-judge.mjs` |
| 收支 | 商单（水上/水下）、平台分成、直播打赏与业务支出台账、月度汇总与年度报税 CSV 导出 | `web/income.*`、`manage/income.mjs` |
| 直播记录 | 每场人数走势、评论、礼物、转写；信息流里「提取口播」一个标签，录像回放（首尾相接的文件算一段）、开始、进度、候选、剪这条都在里面 | `web/lives.*`、`live/lives.mjs`、`live/live-store.mjs`、`live/recorder.mjs`、`live/clips.mjs` |
| 合集 | 视频合集的总览：各集封面、状态、各平台进度 | `web/series.*`、`edit/edit-series.mjs` |
| 剪辑 | 左栏视频清单，中栏命令行 Agent 的对话或终端，右栏剪辑 | `web/edit.*`、`edit/edit-projects.mjs`、`edit/edit-engine.mjs`、`templates/vibecut/engine/`、`edit/edit-chat.mjs`、`edit/edit-cut.mjs`、`term/`、`platform/agent/` |
| 设置 | 通用、平台、Agent；各 Tab 自己的设置；规范、数据库、文件、日志、服务；「剪辑」那一段接着列各功能用什么做的（`vibecut/engine/web/functions.js`） | `web/settings.js`、`common/platforms.mjs`、`platform/agent/agents.mjs`、`common/prefs.mjs`、`manage/skills.mjs`、`manage/db-browse.mjs`、`manage/tools.mjs`、`platform/services.mjs`、`edit/plugins-list.mjs` |

别的入口：

- 直播画面是 OBS 里的浏览器来源，同一个 `/wall` 加参数：`?backdrop=1` 垫在人后（背景和话题），`?front=1` 在人前（名牌、贴图、画笔、人数图、倒计时闹钟、弹幕），`?overlay=1` 透明底叠字，`&look=1` 是没连 OBS 时直播台垫的预览。
- 平板面板 `/`（`web/panel.*`）：只看屏上话题和礼物鸣谢，控制一律 403。常驻只有品牌、话题、「镜像」三样，加常驻的东西先问用户。
- 手机剪辑 `/m/edit`（`web/m-edit.*`）只是电脑服务的遥控，不带 Agent、不登录平台。
- 直播间读评论的脚本在 `extension/`，应用照 `extension/manifest.json` 插进直播间网页（`app/room-common.mjs`）。

端口：服务 4319（http，只听本机）、局域网入口 4322（https，平板、手机剪辑、手机上的终端都从这里进；默认关着，设置「通用」的「局域网入口」开关、应用菜单「手机剪辑地址…」、配对设备时才打开，开关存在 `settings/lan`，单独跑时 `CUPCAT_LAN=1` 启动就开；在 CatBox 里手机经主服务 4502 的 `/svc/` 反代进来，用不着它）、Agent 控制接口 4349、终端服务 4359（只听本机，客户端不直连：经 4319、4322 的 `/term/` 转过去）、推流中转 mediamtx 19350。

## 常用命令

```sh
curl -s http://127.0.0.1:4319/api/live                      # 在不在播
node ~/CatBox/platform/bin/svc-restart.mjs 4319             # 重启服务，直播中会拒绝
node templates/media/media/scripts/staging-web.mjs          # 在工作树里看改过的页面
npm --prefix templates/media/media test                     # 不开浏览器的测试；test:ui 是界面，test:phone 是手机
```
