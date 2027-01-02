# 发布记录

- 记录只写进自媒体数据库，是作品的 `work_log`，一件事一行、只加不改，用 `node templates/media/media/bin/video-record.mjs`：
  - `add <项目> publish <平台> <状态> --title 标题 --url 作品链接 --at 定时(UTC ISO) --note 一句话 --data '{"version":…,"text":"配文"}'`；平台用 `douyin`、`wechat`、`xiaohongshu`、`bilibili`、`weibo`、`youtube`、`x`、`tiktok`。
  - 状态：定时提交 `scheduled`，实际公开并核实后 `published`，没要求的 `not_requested`，受阻 `blocked`；只是补一段说明用 `note`（不改状态）。
  - 核验了什么写进 `--note` 和 `--data`（版本、显示的时间和时区、内容 ID、配文）；不截图当证据，查看时截的图用完就删。
  - `show <项目>` 回读各平台状态和时间，核对剪辑清单显示的定时状态。
- 项目编号用 `videos/` 下的相对路径，写错或不存在的命令会拒绝；补记本地已经没有目录的加 `--no-dir`；`scheduled` 必须带 `--at`；同名子项目用完整路径区分。发布记录随作品保留，剪辑清单和 CatBox 左栏用同一套规则读状态。
- 汇报按平台列出已定时、待用户操作、受阻项；请求项全部核验通过才说完成。
- 发布后的本地清理按 [backup](../../backup/SKILL.md)，不为清理去查看或等待各平台发布状态。
