---
name: crawl
description: 抓取数据：增量抓取自己各平台的视频、评论、后台指标和受众画像（只在手机 App 里有的用 ADB 操作安卓手机读），写进自媒体数据库；按需生成互动面板（待回复、待处置、观众怨气、选题线索）。用于刷新互动、补抓缺口、查采集覆盖、导入平台导出、看哪些评论要回复或处置。只读，不回复、不删除、不举报、不拉黑；粉丝和视频数据在自媒体「数据」页看。
---

# 抓取数据

粉丝数、每条视频的数、同一视频跨平台对照，日常在自媒体「数据」页看和刷新，读法见 [自媒体开发](../media-dev/SKILL.md)；本技能管「数据」页不读的评论、受众画像、逐日统计，以及互动面板。

动手前用 `node templates/media/media/bin/accounts.mjs` 取各平台公开账号（自媒体数据库），身份以它为准；隐私边界见自媒体对话的 `.catbox/docs/账号和主页.md`「隐私边界」一节，私人账号不反查、不采集。

## 安全底线

- **只读**。不回复、不隐藏、不删除、不举报、不拉黑、不发布；面板里的回复和处置只是建议，用户逐条确认对象和动作后才另起一步做。
- **本技能抓的只手动抓**（评论、受众画像、逐日统计）。用户当次叫抓才抓，不建定时任务、不挂后台按时抓、不自己续跑。「数据」页的读数另算：可以每晚定时一次，见 [自媒体开发](../media-dev/SKILL.md)。
- **平台网页别频繁刷新**，会被封。用户说开始才去找一次；失败只做少量、间隔长的重试，然后停下报告。后台任务从续点接着读，不每次从第一页重来。
- **读不到不等于没有，也不等于没登录**。读失败先重试，仍失败就沿用库里上次的数，标出缺口和真实观察时间，不写 0、不删旧数据、不改「最后成功时间」。
- **保护未读**。不进消息、通知、私信、互动收件箱，不点未读项。私信不抓，库里已有的私信（`conversations`、`messages`）只读。评论页确认读取不会产生已读副作用才读，否则跳过并写明「为保留未读未采集」。数据中心、创作中心首页、统计筛选和官方导出不算收件箱，可以读。
- 不绕过登录、扫码、验证码、WAF、签名校验或付费限制，不提取浏览器凭据。网页操作用主 Chrome 里已登录的会话；平台后台读数用 `node templates/media/media/bin/page.mjs collect`，其余需在平台页面直接操作抓取的环节，在主 Chrome 里照 `mac-computer-use` 拟人慢速前台模式操作（`human` 不加 `--fast`，不用 `browser-chrome` 自动化扩展碰平台后台）；查外部公开资料仍走快通道。
- 不存 Cookie、token、`xsec_token` 这类临时签名、浏览器配置或网络包；链接去掉查询参数再存。
- 删除、清空、重建数据库或改历史 checkpoint 要用户当次明确授权。

## 数据库

唯一入口是 `templates/media/crawl/scripts/interaction_store.py`，不复制脚本、不直接写表。

```bash
S=templates/media/crawl/scripts/interaction_store.py
python3 $S db-path     # 确认同一个库
python3 $S init        # 建库或迁移
python3 $S stats       # 各来源覆盖
python3 $S checkpoint get --source douyin --account-key <账号名> --stream content-comments
python3 $S ingest --input batch.jsonl   # 单事务，回报 new/updated/unchanged/total
python3 $S checkpoint set --source douyin --account-key <账号名> --stream content-comments \
  --cursor '<下一页>' --high-watermark '<UTC ISO timestamp>' --metadata '{"status":"success"}'
python3 $S recent --days 14 --format jsonl [--source S] [--kind K] [--account-key A] [--include-private]
python3 $S metrics --days 14 --format jsonl [--source S] [--metric-name M]
python3 $S schema-version
```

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

## 平台入口与要点

后台入口：抖音 `https://creator.douyin.com/`、视频号 `https://channels.weixin.qq.com/`、小红书 `https://creator.xiaohongshu.com/new/home`、B站 `https://member.bilibili.com/platform/home`。入口变了从官方页面重新找，不猜 URL。平台规则可能过期，以实测为准，各平台限制见[发布](../publish/SKILL.md)「各平台」。

- **小红书**：从创作服务平台首页进。精确粉丝数在成长成就区「粉丝 当前值 / 下一目标」；「曝光」不当「观看」，「获赞与收藏」不拆。评论：作品管理页点 `.note-card__media` → `/explore/<note-id>` 详情 → 读 `.comment-item`（`.note-text`、`.author .name`、作者链接里的 `/user/profile/<id>`、`.date`、`.location`、`.like .count`）→ 逐个「展开 N 条回复」再重读。没评论 ID 用 `note-id + 作者 ID（或昵称）+ 规范化正文` 作指纹，url 只存 `/explore/<note-id>`。读到的少于详情显示的总数，或出现「登录查看全部评论」，就入库已读到的、标 `partial`、不推进 `high_watermark`。
- **抖音**：粉丝取后台明确标「粉丝」的数，「粉丝指数」不是粉丝数；作品和粉丝数据可导出精确 XLSX。
- **B站**：从空间的「创作中心」进后台核对身份；空间页的约数只按累计口径存；数据概览可导出逐日 CSV。
- **视频号**：平时不登录，日常抓取不访问、不记失败；只在用户发视频号、助手已登录时顺手只读首页和数据中心（关注者数、统计），不为采集要求扫码。不用公众号后台代替。
- **微博**：先核对当前登录身份；登的是别的账号时只读登记主页的公开数，左栏「我的粉丝」是当前登录身份的。阅读、曝光、视频播放分开存，转评赞合计不拆。
- **YouTube**：Studio → Analytics → Advanced mode → Date，逐列核对 Views、Likes、Comments added、Shares；以明细实际截止日期为准。
- **TikTok**：More → TikTok Studio → Analytics；不点名为 Activity 的通知入口。逐日数据用 Custom 日期加 Download data → Overview → CSV。
- **X**：从主页实际可见的菜单或单帖分析进，不猜 Analytics 路由。单帖 Video 下 Views 是播放、Impressions 是曝光，不混用；账号级分析收费不代表单帖分析不能看。
- **GitHub**：只看公开创作仓库，不看私人备份库；star、issue 不当视频互动。

## 按需逐日统计

只在用户要逐日趋势或历史回溯时做，日常不下载导出。优先官方导出，月报和 28 天概览不能代替日明细，缺的日子不补 0，七日总数不拆成单日。

```bash
python3 templates/media/crawl/scripts/collect_activity.py <导出或观察.json> .local/crawl/<当次>/daily.jsonl \
  --format tiktok-export|douyin-export|bilibili-export|youtube-export|json \
  --start YYYY-MM-DD --end YYYY-MM-DD --observed-at <带时区时间>
python3 templates/media/crawl/scripts/interaction_store.py ingest --input .local/crawl/<当次>/daily.jsonl
```

前者校验日期完整、时区和精确计数，出每天一行的指标记录（同一区间重复导入不多出行），后者入库。时区没有官方依据就写 `platform-local`；导出的实际行日期和所选日期不同时以文件为准；浏览器下载先挂监听再点 Download。

## 安卓手机

只在手机 App 里看得到的数据（网页后台没有的统计、画像），用 ADB 操作安卓手机读。工具在 `templates/media/crawl/scripts/phone/`：

```bash
python3 templates/media/crawl/scripts/phone/adb_ui.py [--serial 序列号] [tap X Y | swipe X1 Y1 X2 Y2 [毫秒] | key KEYCODE | text 字 | launch 包名 | shot 输出.png]   # 做一步，打出当前界面上的字和位置；不带动作只读界面
swiftc -O templates/media/crawl/scripts/phone/ocr.swift -o .local/tools/ocr   # 截图识字，编一次
.local/tools/ocr <图>...   # 每张图打一行 JSON：字、置信度、位置
```

- 序列号给 `--serial` 或环境变量 `ANDROID_SERIAL`，只连着一台手机时可以不给。按平台翻页的步骤按当次界面现写，用完不留。
- 截图放 `.local/` 下当次的目录，不进 Git；读出来的数写进库以后，截图挪进废纸篓。
- 手机操作沿用用户授权的 ADB。长时间操作先开 `scrcpy --serial <序列号> --no-video --no-audio --no-window --keep-active` 防锁屏，记下进程号，不重复启动、不停别人的进程，确认手机 Awake、截图是目标应用；锁屏或要密码只请用户解锁。黑屏、锁屏不算列表到底。任务结束才退出自己开的进程。

## 互动面板

用户要看最近互动、哪些评论要回复、评论舆情、谁有怨气、哪些该拉黑、粉丝画像时做：

1. 时间窗默认往前 14 天，写明起止和时区。先做一次前台增量抓取；失败或超时就用本地库，标出各平台新鲜度和缺口，「没抓到」不写成「没有互动」，没到边界的标「样本（部分覆盖）」。
2. 读 `recent` 和 `metrics`；画像取各平台 90 天内最新一组，标 cohort、周期、更新时间和缺的维度，口径不同不跨平台合计。
3. 逐条判断，先看语境和指向再看关键词，给严重度、类别、置信度（高/中/低）、两句以内的短摘录（隐私打码）、理由和建议动作：
   - **P0** 立即注意：可信威胁、自伤、线下跟踪，公开或索要地址电话证件和未成年人信息，冒充勒索。建议保全证据、走平台举报，面板里不扩散隐私原文。
   - **P1** 处置候选：色情引流、恶意链接、针对创作者的性骚扰或持续侮辱、同一人反复纠缠、垃圾广告和钓鱼。可建议隐藏、举报、拉黑，逐条等确认；一句脏话或尖锐反对不够拉黑。
   - **P2** 人工看或回应：对创作者的明显不满、可能出于误解的强烈批评、可修复的投诉、含糊的性暗示。
   - **P3** 不处置：建设性反对、事实纠错、对新闻人物或平台的负面情绪、新闻教育语境的性相关词、玩笑。结论写成判断（「疑似色情引流（高置信）」），不写成事实。
   - 「对我有怨气」要同时有：明确指向创作者、失望或敌意的情绪、能说出的导火索；只有情绪没有指向的归一般负面讨论。
4. 待回复按优先级：R0 安全或法律风险，不公开争辩；R1 事实纠错、重要误解、具体投诉、多人同问；R2 真诚提问、高质量案例、高赞、长期支持、适合接梗；R3 可跳过。P1 色情、诈骗、骚扰不给公开回复。每条给值得回的原因、一句建议回复、能否升级成视频或置顶评论、要核实的事实。建议回复先检索工作区近一年原创语料学口吻，不编经历、不替用户表态，拿不准立场就只给思路并标 `待确认`。用户在平台亲自回复，不做一键发送或批量回复。
5. 选题线索 3–8 个：多人重复的问题、强烈误解、建设性反对、没答的追问、跨平台差异。互动是需求信号不是事实来源，时效性说法另外核实。
6. 先两三句写最高优先级结论，再用内联可视化做一页：视图分总览、受众画像、待回复、待处置、观众怨气、选题、数据覆盖（采集和认证状态分开），可按平台和时间窗筛选；最多列 12 条待回复、10 条风险、8 个选题。数据内联，页面不连库、不调平台接口，不放用户名、完整私信、电话地址、raw。按钮只把带上下文的请求发回对话（润色回复、准备拉黑或举报、发展成选题等），标明还要确认。做不出可视化就给同字段的 Markdown 表；没数据给空状态，不造数据。
7. 结尾分列「建议回复」和「候选处置」，等用户挑；看面板不等于授权执行。

运营工作台（账号、作品、排期汇总）由自媒体「数据」页承担。

## 汇报

每次运行简短报告：每个来源的运行状态、认证状态和依据、时间覆盖与 checkpoint、画像的 cohort 和周期及缺的维度、new/updated/unchanged/失败数、下次从哪个续点接着抓。抓取本身不做舆情分析和选题。
