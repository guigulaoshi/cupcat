# 数据和备份

- 有固定字段、要长期留的数据一律进自媒体数据库（`templates/media/crawl/scripts/interaction_store.py` 管的 SQLite），库是原本、只增不删；新加这类数据先在 `interaction_store.py` 里加表或记录类型，经 `ingest` 写入。
- 本机设置也存进库：`app_state` 表，namespace `settings`，一样设置一个 key，值是 JSON（`common/settings.mjs`；现有 `profile` 主播资料和平台开关、`app` 各直播间、平台后台上次开的地址（`app/paths.mjs`）、`studio` 直播台、`agents`、`cameras`、`edit-sessions` 每条视频接的哪段 Agent 对话、`push` 各平台推流地址）。新加设置照这个存，不另建 JSON 文件，也不用环境变量文件。密钥、口令、缓存照旧是数据目录里的文件；`studio-session.json` 是直播现场缓存（最近的评论、发言、礼物），不进 Git。
- 库的表按东西分：`accounts`（一个平台一个账号）、`works`（作品，一支视频一行）、`posts`（发到平台上的一条，挂在作品下）、`work_log`（发布、备份、清理记录）、`app_records`（发版、搬目录）、`comments`、`people`、`conversations` + `messages`（私信）、`lives` + `live_events`（直播）、`metrics`、`platform_reads`、`crawl_checkpoints`、`app_state`、`app_logs`。表之间用整数编号连；写入的记录类型和落到哪张表见 [抓取数据](../../crawl/docs/database.md#数据契约)。
- 直播边播边写库（`live/live-store.mjs`）：每场一行 `lives`，评论、礼物、我说的话进 `live_events`（`chat` `gift` `host`），在线人数是指标 `live_viewers`；不在播时收到的也进 `live_events`，不挂场次。库是直播记录唯一的原本，不导出成文件；每 30 秒更新一次这场的 `lastAt`，服务重启 3 分钟内接着记同一场。
- 平台后台每次读的结果在 `platform_reads`；应用自己的状态（认视频进度、剪辑页新开的项目）在 `app_state`。
- 同一视频的各平台对照：一组是 `works` 里的一支作品（`group_key` 是组号），组里的帖子 `posts.work_id` 指向它，随认视频整套换；组里有帖子已经挂在某支作品下（比如对上了视频项目）就沿用那支。
- 备份：自媒体数据库不另备，随 CatBox 每小时快照走（`template.json` 的 `backup.keep` 声明 `.local` 里不可再生的，快照前平台拷进对话的 `.catbox/keep/`）；`.local` 里新加不可再生的东西同一轮补进 `keep`。恢复：停服务，从快照取 `.catbox/keep/local/` 里那份拷回 `.local/` 原位置。
- Drive、Photos、YouTube 和 Instagram 在 CatBox 里统一用平台「设置 › 连接」授权和取令牌；`template.json` 的 `connections` 声明使用的连接。自媒体设置显示平台连接状态，旧的 `/api/drive/auth`、`/api/youtube/auth` 和 `/api/instagram/auth` 会引到平台设置。独立运行时读钥匙目录里的 `youtube-client.json`、`drive-token.json`、`youtube-token.json`。Instagram 的钥匙独立运行时由用户在本机 `/api/instagram/auth` 贴进来，存钥匙目录的 `instagram-token.json`，自己续期。视频成片传 Photos（`bin/backup.mjs photos`），原片与录屏传 Drive，归档统一走 `bin/archive-video.mjs`（`manage/google-photos.mjs` 传进应用建的备份相册），做法见 [备份和清理](../../backup/SKILL.md)。

## 各平台账号：bin/accounts.mjs

- 各平台的公开账号（显示名、账号、编号、主页）和直播间地址存在主播资料的 `accounts`、`rooms`（`common/platforms.mjs`），在设置「平台」那张表里改；别处不另存一份。
- Agent 取：`node templates/media/media/bin/accounts.mjs`（一个平台一行）、`node templates/media/media/bin/accounts.mjs bilibili weibo`（只要这几个）、`--json`（`{ 平台: { label, name, handle, uid, home, room } }`，脚本用）。直接读数据库，应用没开也能用。
