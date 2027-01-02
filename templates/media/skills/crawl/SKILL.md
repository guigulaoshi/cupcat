---
name: crawl
description: 抓取数据：增量抓取自己各平台的视频、评论、后台指标和受众画像（只在手机 App 里有的用 ADB 操作安卓手机读），写进自媒体数据库；按需生成互动面板（待回复、待处置、观众怨气、选题线索）。用于刷新互动、补抓缺口、查采集覆盖、导入平台导出、看哪些评论要回复或处置。只读，不回复、不删除、不举报、不拉黑；粉丝和视频数据在自媒体「数据」页看。
---

# 抓取数据

粉丝数、每条视频的数、同一视频跨平台对照，日常在自媒体「数据」页看和刷新，读法见[发布读数](../media-dev/docs/collect.md)；本技能管「数据」页不读的评论、受众画像、逐日统计，以及互动面板。

动手前用 `node templates/media/media/bin/accounts.mjs` 取各平台公开账号（自媒体数据库），身份以它为准；隐私边界见自媒体对话的 `.catbox/docs/账号和主页.md`「隐私边界」一节，私人账号不反查、不采集。

## 安全底线

- **只读**。不回复、不隐藏、不删除、不举报、不拉黑、不发布；面板里的回复和处置只是建议，用户逐条确认对象和动作后才另起一步做。
- **节奏与定时**：评论与互动数据可随每晚定时任务静默增量更新「互动」页（每晚一次、共用锁和额度，见 `node templates/media/media/bin/comments.mjs`）；受众画像和按需逐日统计仍只在用户当次要求时手动抓取。「数据」页的读数同样每晚最多定时一次，见[读的节奏](../media-dev/docs/collect.md#读的节奏)。
- **平台网页别频繁刷新**，会被封。用户说开始才去找一次；失败只做少量、间隔长的重试，然后停下报告。后台任务从续点接着读，不每次从第一页重来。
- **读不到不等于没有，也不等于没登录**。读失败先重试，仍失败就沿用库里上次的数，标出缺口和真实观察时间，不写 0、不删旧数据、不改「最后成功时间」。
- **保护未读**。不进消息、通知、私信、互动收件箱，不点未读项。私信不抓，库里已有的私信（`conversations`、`messages`）只读。评论页确认读取不会产生已读副作用才读，否则跳过并写明「为保留未读未采集」。数据中心、创作中心首页、统计筛选和官方导出不算收件箱，可以读。
- 不绕过登录、扫码、验证码、WAF、签名校验或付费限制，不提取浏览器凭据。网页操作用主 Chrome 里已登录的会话；平台后台读数用 `node templates/media/media/bin/page.mjs collect`，其余需在平台页面直接操作抓取的环节，在主 Chrome 里前台操作（照 [SKILL.md](../../SKILL.md)「与自媒体平台互动」，不用自带的浏览器扩展工具或 `browser-chrome` 碰平台后台）；查外部公开资料仍走快通道。
- 不存 Cookie、token、`xsec_token` 这类临时签名、浏览器配置或网络包；链接去掉查询参数再存。
- 删除、清空、重建数据库或改历史 checkpoint 要用户当次明确授权。

## 做到哪一步读哪份

细则在 `docs/`（相对本技能目录）。**动手做那一步之前把那一份整份读完**，跨几步就读几份；没做到的不读，这次对话里读过的不重读。

| 要做什么 | 先读 |
|---|---|
| 每次查库、写库之前：数据库规矩、记录怎么写、受众画像 | [数据库和数据契约](docs/database.md) |
| 每次抓之前：从哪接着抓、续点、登录判断、运行状态 | [增量抓取](docs/incremental.md) |
| 进某个平台的后台之前 | [平台入口与要点](docs/platforms.md) |
| 用户要逐日趋势、历史回溯 | [按需逐日统计](docs/daily-stats.md) |
| 只在手机 App 里有的数据 | [安卓手机](docs/phone.md) |
| 用户要看互动、哪些评论要回复或处置、粉丝画像 | [互动面板](docs/panel.md) |

## 入口命令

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

## 汇报

每次运行简短报告：每个来源的运行状态、认证状态和依据、时间覆盖与 checkpoint、画像的 cohort 和周期及缺的维度、new/updated/unchanged/失败数、下次从哪个续点接着抓。抓取本身不做舆情分析和选题。
