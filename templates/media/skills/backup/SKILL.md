---
name: backup
description: 视频原片传 Google Photos、核验、归档时清理本地视频；数据怎么备份（快照、Photos、keep）；Git 分支和推送约定。用于归档视频项目、单独把原片或成片传 Photos、核验后删本地视频，以及私人仓库的提交、合并和推送。
---

# 备份和清理

发布见 [publish](../publish/SKILL.md)，命名、目标相册名与个人偏好见自媒体对话的 `.catbox/docs/` 文档。备份、清理只在各自已有的授权范围内执行；仅备份不触发平台发布。

## 存在哪

- **CatBox 每小时快照**（增量备份，平台自动执行）：每条视频的工程、稿件、封面、图片、音频、发布文案和 `.catbox`，以及自媒体对话的文档和上下文。快照不收视频文件，也不收对话的 `.local/`。不另打包、不另传网盘。
- **Google Photos 备份相册**（应用通过接口创建的相册，具体相册名见对话文档或自媒体设置）：视频原片（`sources/` 里的视频），唯一一份；还没发出去就要归档的成片也传这里。
- **不备**：已经发出去的成片（平台上已有）；草稿渲染、预览、剪辑插件做出来的视频（`project/剪辑.made/`）和缓存，都能重新生成。
- **`.local/` 里不可再生的**（自媒体数据库、剪辑偏好等）：模板 `templates/media/template.json` 的 `backup.keep` 声明，快照前平台拷进对话的 `.catbox/keep/`（SQLite 拍一致的一份）；只属于个人对话的不可再生资料写在对话自己 `.catbox/chat.json` 的 `backup.keep`。新加不可再生的东西到 `.local` 时同一轮补进对应的 `keep`；依赖、工具、模型、缓存、构建产物、克隆来的仓库不写。
- 不上传 Cookie、令牌、`.env`、浏览器配置、账号凭据；钥匙只在 CatBox 运行目录，不备份。

## 稿件

- 口播稿、提纲或口述整理稿的可编辑正文放 `project/文稿/`，随快照备份；不用字幕、配文、截图、PDF 或云端链接代替。还在写的标为工作稿；没有稿件如实记录，不代写。

## 传 Photos 与核验

- 走官方接口，用 `templates/media/media/bin/backup.mjs`，不开网页、不用前台操控。先 `node templates/media/media/bin/backup.mjs status` 看授权；没授权时请用户到 CatBox「设置 › 连接」连 Google（独立运行时，自媒体服务开着，在主 Chrome 打开 `http://127.0.0.1:4319/api/drive/auth`，由用户点「允许」）。
- 单传一个视频：`node templates/media/media/bin/backup.mjs photos <视频> --project <项目> --note 一句话`。相册里已有同名的不重传；换版本给新文件名，不自行删旧视频，先问保留策略。相册里看得到这条、Google 没报处理失败就记 `verified`，不等转码完；看不到或报失败记 `uploaded`。接口不给哈希和时长，不声称一致；本地 SHA-256 记在备份记录里。
- 给了 `--project` 命令自己写备份记录；退出码不是 0 就是没核验完。遇到权限、配额问题，说明阻塞并继续其余工作。

## 记录

- 备份记录由命令写进自媒体数据库；补记、改记用 `node templates/media/media/bin/video-record.mjs add <项目> backup photos <状态> --url 相册链接 --note 一句话 --data @清单.json`（写法见 [publish](../publish/SKILL.md#发布记录)）。
- 状态：核验完 `verified`，传了没核验完 `uploaded`，没要求的 `not_requested`。不截图当证据。
- 自媒体设置里的「文件」页按备份记录标「原片在 Photos，其余随快照」或「原片只在本机，其余随快照」。私人链接只在库里，不进 Git，不放进 `final/`，不写进公开账号和主页清单。

## 归档前清理

- 用户说要归档一条视频（或说「上传删除」）时，先跑 `node templates/media/media/bin/archive-video.mjs <视频目录>`，跑完再让用户去归档：
  1. `sources/` 里的每个视频传 Photos（相册里的名字是「视频名-原来的相对路径」，说明带 SHA-256，传过的不重传）；该发的平台没有全部公开（和左栏「已发布」同一套判定）的，`final/` 里的视频也传；下级视频对话不动，各自归档；
  2. 都核验完，删本地所有视频文件（原片、成片、草稿渲染、插件版本）和缓存，工程、文稿、图片、音频和 `.catbox` 留着随快照走，记一行 `cleanup local deleted`。
- 没核验完一个文件都不删，命令退出码是 2，把原因告诉用户。先看会传什么、删什么：命令后面加 `--dry`。
- 仍在制作的项目不归档；用户要求为以后补发保留时暂停清理，等用户明确解除。删除只限本项目，不碰共享素材和别的项目。
- 补发、改期要用的成片：本地还在就用本地的；没发出去的从 Photos 下载；已经发出去的从发出去的平台后台下载。

## Git

照总目录 `AGENTS.md` 的「Git」和「敏感与大文件」两条做（工作树、`worktree-done.mjs` 合回、推送须用户当次明说）。私有总仓库永远私有：不公开、不改可见性、不加协作者；要公开的走 [代码和游戏发布](../code-publish/SKILL.md) 或 `catbox-export` 的干净导出，不从私有仓库直接公开。
