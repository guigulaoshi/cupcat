# 哈基杯（CupCat）

一个人做多平台直播用的本机工具：一台 Mac 同时在几个平台开播，把各平台的评论和礼物汇成一条信息流、挑一条放到直播画面上；播完回看每一场的人数、评论和转写；平时看各平台每条视频的数据、接着命令行 Agent 剪视频。都在这台电脑上跑，不经过云端。

在 CatBox 里是一段「哈基杯」对话，右栏各页是数据、互动、收支和设置，直播（含直播记录）、剪辑、合集是它的下级对话；背后是一个本机服务，按直播、剪辑、管理三块加公共部分分开。

约定、边界和坑见 [../skills/media-dev/SKILL.md](../skills/media-dev/SKILL.md)。

## 装

- macOS 或 Windows（Windows 上可以用数据页和剪辑，直播暂只支持 macOS），Node.js 22.13 以上（用自带的 `node:sqlite`），Python 3（写自媒体数据库）。
- 直播要 OBS Studio（开 WebSocket 服务器、带密码）、obs-shaderfilter 插件、`brew install mediamtx ffmpeg`。
- 在 CatBox 里跑：CatBox 的 Mac 应用（`~/CatBox/platform`）建一段「哈基杯」对话（`<对话目录>/.catbox/chat.json` 写 `"template": "media"`，模板清单是 `templates/media/template.json`），它按需带起服务、挂上 `app/`。
- 主播资料：`cp config/profile.example.json config/profile.json`，填名字和各平台直播间地址；第一次起服务时导进自媒体数据库，之后这个文件可以删掉。

## 开

```bash
open ~/Applications/CatBox.app   # CatBox 把服务带起来，「哈基杯」对话右栏是各页
node scripts/start.mjs   # 只起服务：http://127.0.0.1:4319/studio
```

- 改了 `app/` 请用户自己退出 CatBox 再打开；改了 `web/` 页面里刷新；改了服务代码重启服务。直播中都不做。
- 本机数据在仓库的 `.local/media/`（不进 Git）；钥匙和登录态在 CatBox 运行目录的 `secrets/media`；设置和日志在自媒体数据库里。

## 测

```bash
npm test                              # 不带界面的，约半分钟，不联网、不碰真数据
npm run test:all                      # 全部，连界面和手机的
node --import ./test/_tmp.mjs --test --test-timeout=600000 test/ui-studio.test.mjs   # 只跑一个文件
```

界面测试（`test/ui-*.test.mjs`）要本机有 Chrome，没有会跳过；`CUPCAT_CHROME` 可以指到别的 Chromium 内核浏览器。

## 目录

| 位置 | 是什么 |
| --- | --- |
| `server.mjs` | 本机服务的入口：只认本机、平板和手机的门禁、页面表，按部分分派 |
| `common/` | 公共部分：数据库、设置、登记表、平台登记、Agent 配置、手机能调的地址清单 |
| `live/`、`edit/`、`manage/` | 直播、剪辑、管理三个部分，各有一个 `part.mjs` 登记表 |
| `web/` | 各页面 |
| `app/` | 挂在 CatBox 的 Mac 应用里跑的那一层（入口 `app/shell.mjs`）：直播间、平台后台网页、听麦克风、Agent 控制接口；`app/scripts/` 是插进平台后台网页的读数、操作脚本 |
| `platform/` | 跟平台、Agent 打交道的：部分之间说话（`bus.mjs`）、设备配对、对话服务转发 |
| `../../vibecut/engine/` | 剪辑：剪辑页右栏的编辑器、命令行、处理插件（在剪辑模板里） |
| `extension/` | 插进各平台直播间网页的读评论脚本 |
| `term/`、`cut/` | 剪辑页的终端服务和旧编辑器 FableCut |
| `obs/`、`matte/`、`mac/` | OBS 着色器、抠像器、画图标和字表的 Swift 小工具 |
| `bin/page.mjs` | Agent 操作应用里平台后台网页的命令行 |
| `test/` | 测试 |
