# 安装哈基杯 CupCat

哈基杯（CupCat）是 [猫窝 CatBox](https://github.com/guigulaoshi/catbox) 的一组模板：

| 模板 | 目录 | 页面 | 是什么 |
|---|---|---|---|
| 哈基杯 | `templates/media/` | 数据、互动、收支、设置 | 上级模板：共享数据库和本机服务，各平台粉丝播放汇总，发布日历 |
| 直播 | `templates/live/` | 直播、直播记录、设置 | 「哈基杯」下的对话：多平台同时开播（OBS），评论礼物汇成一条信息流并上屏，回看历次直播并提取口播 |
| 剪辑 | `templates/vibecut/` | 剪辑、稿子、资料 | 「哈基杯」下的对话，一个视频一段：Agent 驱动的剪辑和提词录像（OpenTimelineIO 时间轴）；离开猫窝也能单独跑 |
| 视频合集 | `templates/series/` | 合集、资料 | 「哈基杯」下的对话：多集系列的容器，一页看各集封面、状态和各平台进度，每集是下面的一段剪辑对话 |
| 审稿技能 | `skills/video-writing/` | — | 审口播稿：开头抓不抓人、结构顺不顺、依据够不够 |

全部在你自己电脑上跑。平台登录和 Google 授权统一在猫窝「设置 › 连接」。

## 环境

- macOS 或 Windows、Node.js 22.13+、Python 3、[猫窝 CatBox](https://github.com/guigulaoshi/catbox)。Windows 上可以用数据页和剪辑（剪辑单独跑，见 `templates/vibecut/SKILL.md`），直播暂只支持 macOS。
- 直播另需 OBS Studio（开 WebSocket 服务器并设密码）、obs-shaderfilter 插件，以及 `brew install mediamtx ffmpeg`。
- 剪辑需要 `ffmpeg` 和 Chrome 或 Edge（导出字幕时在后台绘制用）；Agent 用你已登录的 Claude Code、Codex 或 Antigravity。

## 安装

```bash
git clone https://github.com/guigulaoshi/cupcat.git $HOME/CupCat
node $HOME/CupCat/install.mjs      # 链进正在用的这套 CatBox（在它的对话里跑就是那一套，否则 $HOME/CatBox），建「哈基杯」对话（Windows 上不装直播）；装另一套加 `--port <它的主服务端口>` 或给根目录，以给的为准
```

在猫窝左栏打开「哈基杯」对话：右栏的数据、互动、收支、设置几页会自己把服务拉起来；直播、剪辑在它下面用「新对话」建。先到猫窝「系统 › 设置 › 连接」登录要用的平台（哈基杯的「设置」里点「去登录」也到这里），再在哈基杯对话里告诉 Agent 你各平台的账号、主页和直播间，让它填好；「设置」里能看到填了什么，开关发布的平台。

只用剪辑：`node templates/vibecut/server.mjs --dir <视频目录>`（见 [templates/vibecut/README.md](templates/vibecut/README.md)）。

降噪（DeepFilterNet3）、人声分离、抠图、本地转写要用本机模型，默认没装：缺了 Agent 会跳过这一步并说明，剪口头禅、加字幕和导出照常。先看哪些就绪：

```bash
node templates/vibecut/features/check.mjs            # 列出每个功能就绪与否；show <id> 看安装方法
```

模型统一装在 `~/CatBox/tools/<名>/`，不进 Git。

## 测试

```bash
cd templates/media/media && npm install && npm test        # 自媒体与直播（不联网、不碰真数据）
cd templates/vibecut && npm install && npm test            # 剪辑
```

第三方声明见 `templates/vibecut/THIRD_PARTY_NOTICES.md`。许可：MIT。

[English](INSTALL.md) · [回到 README](README.zh.md)
