---
name: backup
description: 成片传 Google Photos、原片与录屏传 Google Drive、核验、归档时清理本地视频；数据怎么备份（快照、Photos、Drive、keep）；Git 分支和推送约定。用于归档视频项目、单独把成片传 Photos 或原片传 Drive、核验后删本地视频，以及私人仓库的提交、合并和推送。
---

# 备份和清理

发布见 [publish](../publish/SKILL.md)，命名、目标相册名与个人偏好见自媒体对话的 `.catbox/docs/` 文档。备份、清理只在各自已有的授权范围内执行；仅备份不触发平台发布。

## 存在哪

- **CatBox 每小时快照**（增量备份，平台自动执行）：每条视频的工程、稿件、封面、图片、音频、发布文案和 `.catbox`，以及自媒体对话的文档和上下文。快照不收视频文件，也不收对话的 `.local/`。不另打包、不另传网盘。
- **Google Photos 备份相册**（应用通过接口创建的相册，具体相册名见对话文档或自媒体设置）：**只备份成片**（`final/` 和 `drafts/**/final/` 里的成片视频）；其他任何录屏、原片、动效或剪辑素材均不上传 Google Photos。
- **Google Drive**（视频素材目录，具体目录名见对话文档或自媒体设置）：录屏素材、原片与剪辑中间视频素材（除成片、草稿渲染和 `project/*.made/` 之外的视频文件，含 `drafts/**/sources/` 里别的版本的原片），按 MD5 与文件大小核验。
- **不备**：草稿渲染（`drafts/` 里不在 `sources/`、`final/` 下的视频）、预览、剪辑插件做出来的视频（`project/剪辑.made/`）和缓存，都能重新生成。
- **`.local/` 里不可再生的**（自媒体数据库、剪辑偏好等）：模板 `templates/media/template.json` 的 `backup.keep` 声明，快照前平台拷进对话的 `.catbox/keep/`（SQLite 拍一致的一份）；只属于个人对话的不可再生资料写在对话自己 `.catbox/chat.json` 的 `backup.keep`。新加不可再生的东西到 `.local` 时同一轮补进对应的 `keep`；依赖、工具、模型、缓存、构建产物、克隆来的仓库不写。
- 不上传 Cookie、令牌、`.env`、浏览器配置、账号凭据；钥匙只在 CatBox 运行目录，不备份。

## 稿件

- 口播稿、提纲或口述整理稿的可编辑正文放 `project/文稿/`，随快照备份；不用字幕、配文、截图、PDF 或云端链接代替。还在写的标为工作稿；没有稿件如实记录，不代写。

## 传 Photos 与核验

- 走官方接口，用 `templates/media/media/bin/backup.mjs`，不开网页、不用前台操控。先 `node templates/media/media/bin/backup.mjs status` 看授权；没授权时请用户到 CatBox「设置 › 连接」连 Google（独立运行时，自媒体服务开着，在主 Chrome 打开 `http://127.0.0.1:4319/api/drive/auth`，由用户点「允许」）。
- 单传一个视频：`node templates/media/media/bin/backup.mjs photos <视频> --project <项目> --note 一句话`。相册里已有同名的不重传；换版本给新文件名，不自行删旧视频，先问保留策略。Google 没报处理失败的相册条目通过核验，转码可继续。
- Google 返回去重旧条目并确认写入目标相册时，若相册查询未列出该条、读取条目又返回无权限或找不到，可用写入确认作为核验依据并记录。重试按本地 SHA-256 和相册编号复用已记录的确认。处理失败或缺少核验依据的素材留在本地。接口不给远端哈希和时长，本地 SHA-256 随备份记录保存。
- 给了 `--project` 命令自己写备份记录；退出码不是 0 就是没核验完。遇到权限、配额问题，说明阻塞并继续其余工作。

## 记录

- 备份记录由命令写进自媒体数据库；补记、改记用 `node templates/media/media/bin/video-record.mjs add <项目> backup photos <状态> --url 相册链接 --note 一句话 --data @清单.json`（写法见 [publish](../publish/SKILL.md#发布记录)）。
- 状态：核验完 `verified`，传了没核验完 `uploaded`，没要求的 `not_requested`。不截图当证据。
- 自媒体设置里的「文件」页按备份记录标「视频已云端备份，其余随快照」或「视频只在本机，其余随快照」。私人链接只在库里，不进 Git，不放进 `final/`，不写进公开账号和主页清单。

## 清理本地素材

- 用户要收摊或归档整组视频对话时用 [wrap-up](../wrap-up/SKILL.md)。
- 用户只要求「上传删除」时，跑 `node templates/media/media/bin/archive-video.mjs <视频目录>` 备份并清理单条视频的本地素材：
  1. **只有 `final/` 和 `drafts/**/final/` 里的成片**传到 Google Photos 备份相册（相册里的名字是「视频名-原来的相对路径」，说明带 SHA-256，传过的不重传）；
  2. `drafts/**/sources/` 里的原片，以及 `final/`、`drafts/` 和 `project/*.made/` 之外的视频素材（录屏、原片、动效等）一律传到 **Google Drive** 视频素材目录（按 MD5 与大小核验，内容一致的不重传；同名不同内容的新建一份、名字带短哈希，不覆盖旧文件），绝不上传 Google Photos；
  3. 有没保存的录音草稿就停下，让用户先去「录像」页保存或删掉；下级视频对话不动，各自归档；
  4. 全部核验完，删本地所有视频文件（原片、成片、草稿渲染、插件版本）和缓存，工程、文稿、图片、音频和 `.catbox` 留着随快照走，记一行 `cleanup local deleted`。
- 没核验完一个文件都不删，命令退出码是 2，把原因告诉用户。先看会传什么、删什么：命令后面加 `--dry`，缓存目录里会一起删掉的视频也列出来。
- 仍在制作的项目不归档；用户要求为以后补发保留时暂停清理，等用户明确解除。删除只限本项目，不碰共享素材和别的项目。
- 补发、改期要用的成片：本地还在就用本地的；没发出去的从 Photos 下载；已经发出去的从发出去的平台后台下载。

## Git

照总目录 `AGENTS.md` 的「Git 与工作树」和「敏感与大文件」两条做（工作树、`worktree-done.mjs` 合回、推送须用户当次明说）。私有总仓库永远私有：不公开、不改可见性、不加协作者；要公开的走 [代码和游戏发布](../code-publish/SKILL.md) 或 `catbox-export` 的干净导出，不从私有仓库直接公开。
