---
name: media
description: 哈基杯自媒体工作台模板：多平台粉丝与互动数据汇总、评论互动审核、收支台账、发布日历、账号和平台设置，下面挂每条视频（创作模板）、多集系列（视频合集模板）和直播（直播模板）；内置 crawl、backup、wrap-up、publish、cover、code-publish、media-dev 私有技能。第一步永远是把「数据」页打开给用户看，在哪个 Agent App 里都一样。
---

# 哈基杯（`media`）

下文和各私有技能里的「自媒体对话」指用「哈基杯」模板建的那段对话。

提供自媒体主控台的固定页签：**数据**（`http://127.0.0.1:4319/accounts`）、**互动**（`http://127.0.0.1:4319/engage`）、**收支**（`http://127.0.0.1:4319/income`）、**设置**（`http://127.0.0.1:4319/settings`）。每条视频是 `videos/` 下的一段对话（模板 `vibecut`，见 `templates/vibecut/SKILL.md`）；多集系列先建合集（模板 `series`，见 `templates/series/SKILL.md`），每集建在合集下面；直播与历次直播记录是下面的一段对话（模板 `live`，见 `templates/live/SKILL.md`）。

「数据」页（`http://127.0.0.1:4319/accounts`）在桌面端展示全平台粉丝、热度趋势、视频列表/日历以及各平台创作者后台标签；手机端只留「列表」「日历」两个标签并跟随系统/宿主深浅色模式，切回前台自动刷新最新数据。顶部的卡片（粉丝、热度、发布频次，和默认关着的涨粉曲线、转粉率）由用户在「编辑卡片」里开关、排序；用户说想看哪种数据，先读 `media/cards/*/card.json` 找合适的卡片，用 `POST /api/accounts/cards`（带 `X-Cupcat: 1`，`{ "on": { "<编号>": true } }`）打开，告诉用户打开了哪张；回 409 的先把 `ask` 里的说明讲给用户听，用户同意了才带 `confirm` 再发。多平台数据由私有技能 `crawl` 增量采集并经 `templates/media/crawl/scripts/interaction_store.py` 写入对话 SQLite 数据库。

## 第一步：打开「数据」页（每次都做）

用本模板干活之前——看数据、采集、改日历、发布、备份都算——先把对应的页面打开给用户看（数据一更新页面自己刷新）：

1. **CatBox**（只有你的系统提示里写明你在 CatBox 工作台的对话里才算；文件夹叫 CatBox、本机开着 CatBox 服务都不算）：对话右栏的「数据」「互动」「收支」「设置」页签就是，切过去即可（后台 4319 / 4359 按需自动拉起）。
2. **其他任何 Agent App**（Claude 桌面、豆包、Codex、Antigravity、WorkBuddy 等）：先跑
   ```sh
   node <本技能目录>/compat/open-ui.mjs <对话目录>
   ```
   指定打开数据页可加 `--tab accounts`。`<本技能目录>` 就是这份 SKILL.md 所在的目录：按你读到它的路径写（软链进来的也照用软链路径），别在当前工作区里找 `templates/`。
   它在后台起好自媒体服务（端口 4319，已在跑就复用）、立刻返回，并打印网址和你这家 App 怎么把它打开，照做。各家 App 的差别都在 [compat/README.md](compat/README.md)。
3. 回话里告诉用户页面开在哪。做完这一步再往下。

## 创作与协作客观规矩

- **真实性与素材边界**：不虚构个人经历、行为或观点，事实与观点分开，数据与时效信息核实来源；云端历史大素材按需取用，不大量下载回本地。
- **在线协作文档核对**：涉及合作方/商单的在线脚本文档（含 Brief、需求表），在开拍前与剪完交片前各重新打开一次，从头读完整张表（含红字、批注、反馈栏），逐句对照提词稿与成片字幕；有增删改先列给用户对齐再拍再交，不把口头确认当成文档未改动。

## 与自媒体平台互动

- **发布、创作者后台、看评论**在用户已登录的主 Chrome 里前台操作：技能清单里有专门操作自媒体平台的技能就照它；没有就用 Agent 自带的 computer use 工具，再没有用 `mac-computer-use` 的前台模式（`mac-input`）。不用浏览器扩展工具、`browser-chrome` 或独立隔离浏览器碰这些后台。例外：平台后台读数用 `page.mjs collect`（见 [crawl](skills/crawl/SKILL.md)），发布和其他操作不用它。
- **其他环节**：选题调研、搜索外部资料、查网页信息、本地剪辑与工具脚本照常使用 Web Search / 无头隔离 `browser` / 自带主 Chrome 浏览器工具（次选 `browser-chrome`）/ 桌面操作。

## 私有技能索引

- **数据抓取**：[skills/crawl/SKILL.md](skills/crawl/SKILL.md)
- **视频发布**：[skills/publish/SKILL.md](skills/publish/SKILL.md)
- **封面与配图**：[skills/cover/SKILL.md](skills/cover/SKILL.md)
- **备份与清理**：[skills/backup/SKILL.md](skills/backup/SKILL.md)
- **收摊**：[skills/wrap-up/SKILL.md](skills/wrap-up/SKILL.md)
- **代码与游戏发布**：[skills/code-publish/SKILL.md](skills/code-publish/SKILL.md)
- **直播切口播**：在直播模板里（`templates/live/skills/live-clips/SKILL.md`）
- **后台开发**：[skills/media-dev/SKILL.md](skills/media-dev/SKILL.md)
