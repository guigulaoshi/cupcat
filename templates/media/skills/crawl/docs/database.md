# 数据库和数据契约

命令见 [SKILL.md](../SKILL.md#入口命令)。

## 数据库

- 库是自媒体数据库：自媒体对话目录 `.local/media/media.sqlite3`（`--db`、`INTERACTION_STORE_DB` 可另指）。自媒体也写这个库；只用它，权限报错走工具审批，不另建库。
- 库文件不进 Git、不上传、不当附件。整库随 CatBox 每小时快照备份（模板 `template.json` 的 `backup.keep`），不另备；自媒体设置里的「数据库」页可浏览表、跑只读 SQL。
- 库里的东西不导出成文件、不进 Git。
- 查询默认匿名（只给 `author_key`）；`--include-private` 只在定位具体高风险评论等确有必要时用。确需直接写 SQL 先看 `schema-version`，只读。
- 当次的导出文件、中间 JSONL 放仓库 `.local/crawl/` 下当次的目录（已忽略），入库以后挪进废纸篓。

## 数据契约

JSONL 一行一个对象，按 `record_type` 区分，经 `interaction_store.py ingest` 落到各自的表。时间用带时区的 ISO 8601，或另给 IANA `timezone` 字段。一个平台只有一个我的账号（`accounts` 表），`account_key` 只是账号名，不分身份。

| record_type | 必填 | 可选 | 落到哪、按什么认 |
|---|---|---|---|
| `content` 视频、帖子、小游戏（`kind` `video` `short` `post` `toy`） | `source` `account_key` `kind` `external_id` | `title` `body` `published_at` `url` `metadata` `raw` | `posts`：平台 + `external_id`；`metadata` 按键合并 |
| `interaction` 评论（`kind` `comment` `reply`） | `source` `account_key` `kind` | `external_id` `root_external_id`（帖子） `parent_external_id`（回的那条评论，顶层评论就是帖子） `body` `occurred_at` `url` `author` `metrics` `metadata` `raw` | `comments`：平台 + `dedupe_key` |
| `metric`（聚合数值快照） | `source` `account_key` `subject_kind` `subject_external_id` `metric_name` `value`（有限数字） | `observed_at` `raw` | `metrics`：平台 + `subject_kind` + `subject_external_id` + `metric_name` |

另有六种只由自媒体写：`project`（`name` `status`=editing|scheduled|publishing|published `local`，可选 `title` `scheduled_at` `metadata` `created_at`，一个视频项目是 `works` 里的一支作品，按名字整行替换）、`video_record`（`project` `kind`=publish|backup|cleanup|release|migration `target` `status`，可选 `title` `url` `scheduled_at` `message` `data` `recorded_at`，一件事一行，只加不改：发布、备份、清理进作品的 `work_log`，发版、搬目录进 `app_records`；用 `templates/media/media/bin/video-record.mjs` 写）、`log`（`source` `level` `message` `logged_at`，一行程序日志，进 `app_logs`，只留 14 天）、`platform_read`（`source` `account_key` `read_at` `data`，一次读后台的结果）、`state`（`namespace` `key` `value`，进 `app_state`，整份替换）、`video_groups`（`groups[{group_id, members[{cupcat_id, source, external_id}]}]`，一组是一支作品，组里的帖子挂到它下面，整套替换）。

- `author` 是对象 `{"external_id":…, "display_name":…}`，作者进 `people`（有平台编号按编号认，没有按昵称认）。`content` 必须有 `external_id`；`interaction` 有平台稳定 ID 就必须给，没有时 `dedupe_key` 取 `fp:` + sha256(父 ID、根 ID、作者 ID 或昵称、`occurred_at`、规范化正文、`url`)，所以这些字段要完整、每次写法一致。自造的本地编号要带前缀（如 `local-`），不冒充平台 ID。
- 评论量大：一条视频的评论成批按时间顺序写，回复带上 `parent_external_id`（回的那条评论的平台 ID），上级后到也会自动接上；只存正文、作者、时间、点赞数（`metrics.like_count`）、回复数（`metrics.reply_count`），平台原始返回不写 `raw`。每条视频的评论扒到哪用 `checkpoint set --stream comments:<视频号>` 记续点，下次从那里接着扒。
- 重复写入只用新给的非空字段覆盖旧值；`raw` 只留最新的脱敏版本，名字像凭据的键会被删掉。
- `metric`：值与上一条相同只更新最后观察时间，变了才追加；同一序列按 `observed_at` 从旧到新写。没给 `observed_at` 就记为入库时间，所以抓取时一定带真实观察时间。累计、日值、滚动周期、不同人群必须是不同序列（换 `subject_external_id` 后缀或 `metric_name`），口径不靠 `raw` 区分。
- 聚合值（点赞、播放、粉丝）写 `metric`，不拆成虚构的用户互动；评论自带的点赞数可放进该互动的 `metrics`。没有 `occurred_at` 的互动能存，但不进「最近 N 天」查询。
- 常用名：互动 `kind` 用 `comment` `reply`，内容 `kind` 用 `video` `post`；`source` 用 `douyin` `wechat`（视频号、公众号都是它） `xiaohongshu` `bilibili` `weibo` `youtube` `tiktok` `x` `github`；`account_key` 沿用库里该平台已有的值，不新造。`subject_kind` 用 `account`（账号自己 `subject_external_id` 为 `self`）、`video`、`audience_segment`。指标名先复用库里已有的（`follower_count` `view_count` `like_count` `comment_count` `share_count` `favorite_count` `impression_count` 等），含义不同不混用。
- 直播由自媒体写：场次 `content`（`cupcat`/`live`，进 `lives`），`interaction` 的 `live_chat` `live_gift` `live_host`（进 `live_events`），指标 `live_viewers`；抓取不写这些。

### 受众画像

- `subject_kind` `audience_segment`，`subject_external_id` 为 `<维度>:<分段>`（`gender:female`、`age:25_34`、`region:CN-44`；地区优先 ISO 码，映射不了用平台分桶的规范化哈希）。
- `metric_name` 为 `audience_gender_share` `audience_age_share` `audience_region_share`，`value` 是 0–100 的百分比。
- `observed_at` 用平台标的更新时间，没标用抓取时间并标 `observed_time_inferred: true`。口径写进 `raw` 的这些键（查询时在 `details` 返回，其他键不返回）：`label` `unit` `cohort` `period` `period_start` `period_end` `sample_size` `partial` `top_n` `platform_bucket` `region_level` `observed_time_inferred`。
- 用平台原生分桶，不跨平台硬并，不补「其他」凑 100%；不同 cohort、周期、地区层级分开写。只存聚合比例，不推断单个用户的属性。
