---
name: media
description: 哈基杯自媒体工作台模板：多平台粉丝与互动数据汇总、发布日历、直播记录、账号和平台设置，下面挂每条视频（剪辑模板）和直播（直播模板）；内置 crawl、backup、wrap-up、publish、cover、code-publish、media-dev 私有技能。第一步永远是把「数据」页打开给用户看，在哪个 Agent App 里都一样。
---

# 哈基杯（`media`）

提供自媒体主控台的三个固定页签：**数据**（`http://127.0.0.1:4319/accounts`）、**直播记录**（`http://127.0.0.1:4319/lives`，每场直播的数据、录像回放和「提取口播」）、**设置**（`http://127.0.0.1:4319/settings`）。每条视频是 `videos/` 下的一段对话（模板 `vibecut`，见 `templates/vibecut/SKILL.md`）；直播是下面的一段对话（模板 `live`，见 `templates/live/SKILL.md`）。

「数据」页（`http://127.0.0.1:4319/accounts`）在桌面端展示全平台粉丝、热度趋势、视频列表/日历以及各平台创作者后台标签；手机端自动精简为可看数据的标签（列表、日历与官方接口平台）并跟随系统/宿主深浅色模式，切回前台自动刷新最新数据。多平台数据由私有技能 `crawl` 增量采集并经 `templates/media/crawl/scripts/interaction_store.py` 写入对话 SQLite 数据库。

## 第一步：打开「数据」页（每次都做）

用本模板干活之前——看数据、采集、改日历、发布、备份都算——先把对应的页面打开给用户看（数据一更新页面自己刷新）：

1. **CatBox**（只有你的系统提示里写明你在 CatBox 工作台的对话里才算；文件夹叫 CatBox、本机开着 CatBox 服务都不算）：对话右栏的「数据」「直播记录」「设置」页签就是，切过去即可（后台 4319 / 4359 按需自动拉起）。
2. **其他任何 Agent App**（Claude 桌面、豆包、Codex、Antigravity、WorkBuddy 等）：先跑
   ```sh
   node <本技能目录>/compat/open-ui.mjs <对话目录>
   ```
   指定打开数据页可加 `--tab accounts`。`<本技能目录>` 就是这份 SKILL.md 所在的目录：按你读到它的路径写（软链进来的也照用软链路径），别在当前工作区里找 `templates/`。
   它在后台起好自媒体服务（端口 4319，已在跑就复用）、立刻返回，并打印网址和你这家 App 怎么把它打开（Claude 用 `preview_start`、豆包用 `present_files`……），照做。各家 App 的差别都在 [compat/README.md](compat/README.md)。
3. 回话里告诉用户页面开在哪。做完这一步再往下。

## 私有技能索引

- **数据抓取**：[skills/crawl/SKILL.md](skills/crawl/SKILL.md)
- **视频发布**：[skills/publish/SKILL.md](skills/publish/SKILL.md)
- **封面与配图**：[skills/cover/SKILL.md](skills/cover/SKILL.md)
- **备份与清理**：[skills/backup/SKILL.md](skills/backup/SKILL.md)
- **收摊**：[skills/wrap-up/SKILL.md](skills/wrap-up/SKILL.md)
- **代码与游戏发布**：[skills/code-publish/SKILL.md](skills/code-publish/SKILL.md)
- **直播切口播**：在直播模板里（`templates/live/skills/live-clips/SKILL.md`）
- **后台开发**：[skills/media-dev/SKILL.md](skills/media-dev/SKILL.md)
