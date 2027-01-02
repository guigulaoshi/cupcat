# 增量抓取和运行状态

## 增量抓取

按 `source + account_key + stream` 各自独立：

1. `stats`，再对每个目标流 `checkpoint get`；有 `status=partial` 的先从它的 cursor 续跑。
2. 首次回填最近 14 天；有 checkpoint 就从 cursor 或 `high_watermark` 接着读，回扫 15 分钟重叠窗口，靠 ID 或指纹去重。补历史缺口用独立的 `<stream>-backfill-14d` 流，不让实时流的 `high_watermark` 倒退（脚本也禁止倒退）。
3. 翻页直到越过 checkpoint、到 14 天边界、平台明确「没有更多」或到本次上限。只读首屏不算完成，除非首屏已到边界；连续看到已知 ID 不等于到底。
4. 每页转成契约 JSONL、`ingest`，看 new/updated/unchanged/total。每页入库成功后把下一页写进 `cursor`，metadata 记 `status=partial`、已提交页数和目标窗口。
5. 完整到边界或平台结束才推进 `high_watermark` 并把 metadata 改成 `status=success`。失败、限流、结构异常时 `high_watermark` 不越过没读到的区间；没有安全 cursor 的首屏样本只能报 `failed`，不能报可续跑的 `partial`。平台没有 cursor 时用作品 ID、页码这类可复现的位置。
6. 前台刷新每个来源最多约 20 页或 200 条、10 分钟，到点就提交已验证的数据并存好续点。

stream 命名：`content-comments` `comment-replies` `messages` `content-metrics` `audience-demographics`。画像变化慢，24 小时内有成功快照就跳过。内容指标只更新最近 14 天有新互动或刚发布的内容，不每次扫全历史。

页面细节：置顶、折叠、多级回复的层级写进 metadata，置顶顺序不当时间顺序；「几分钟前」按抓取时刻换算并标 `time_inferred: true`；约数（「12.3万」「1万+」）保留原文，不当精确值、不覆盖已有精确值。

导入平台导出：不移动、不改写原文件；先确认列含义和时区，靠 ID 或指纹去重，不靠文件名判断。

## 登录判断与运行状态

- 没有打开的标签页只说明没开，不说明没登录：直接访问一次官方后台入口，看最终 URL 和页面。
- `authenticated`：后台显示账号内数据。`auth_required`：页面明确要登录、扫码、重新认证或跳到登录页。其余（策略阻断、网络故障、只看了标签、只有公开页、库是空的）都记 `unknown`，显示「未验证」，不写「需要登录」。
- 后台首页能开不等于能读评论：进到评论管理页真读到数据才算这个 stream 可访问。
- 运行状态：`success`（区间完整、入库和 checkpoint 都成功）、`partial`（有安全续点）、`auth_required`、`rate_limited`（停下这个来源）、`failed`、`unavailable`（已认证但平台不提供）。一个平台失败继续其他平台；不靠伪造 checkpoint 变成功。
- 每个来源记下实际尝试时间、实际页面、页面证据（标题、表头、日期标签、导出文件名）、认证状态和依据、缺口原因；没访问的写「未尝试」。
