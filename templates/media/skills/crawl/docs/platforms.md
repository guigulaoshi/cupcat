# 平台入口与要点

后台入口：抖音 `https://creator.douyin.com/`、视频号 `https://channels.weixin.qq.com/`、小红书 `https://creator.xiaohongshu.com/new/home`、B站 `https://member.bilibili.com/platform/home`。入口变了从官方页面重新找，不猜 URL。平台规则可能过期，以实测为准，各平台限制见[各平台](../../publish/docs/platforms.md)。

- **小红书**：从创作服务平台首页进。精确粉丝数在成长成就区「粉丝 当前值 / 下一目标」；「曝光」不当「观看」，「获赞与收藏」不拆。评论：作品管理页点 `.note-card__media` → `/explore/<note-id>` 详情 → 读 `.comment-item`（`.note-text`、`.author .name`、作者链接里的 `/user/profile/<id>`、`.date`、`.location`、`.like .count`）→ 逐个「展开 N 条回复」再重读。没评论 ID 用 `note-id + 作者 ID（或昵称）+ 规范化正文` 作指纹，url 只存 `/explore/<note-id>`。读到的少于详情显示的总数，或出现「登录查看全部评论」，就入库已读到的、标 `partial`、不推进 `high_watermark`。
- **抖音**：粉丝取后台明确标「粉丝」的数，「粉丝指数」不是粉丝数；作品和粉丝数据可导出精确 XLSX。
- **B站**：从空间的「创作中心」进后台核对身份；空间页的约数只按累计口径存；数据概览可导出逐日 CSV。
- **视频号**：平时不登录，日常抓取不访问、不记失败；只在用户发视频号、助手已登录时顺手只读首页和数据中心（关注者数、统计），不为采集要求扫码。不用公众号后台代替。
- **微博**：先核对当前登录身份；登的是别的账号时只读登记主页的公开数，左栏「我的粉丝」是当前登录身份的。阅读、曝光、视频播放分开存，转评赞合计不拆。
- **YouTube**：Studio → Analytics → Advanced mode → Date，逐列核对 Views、Likes、Comments added、Shares；以明细实际截止日期为准。
- **TikTok**：More → TikTok Studio → Analytics；不点名为 Activity 的通知入口。逐日数据用 Custom 日期加 Download data → Overview → CSV。
- **X**：从主页实际可见的菜单或单帖分析进，不猜 Analytics 路由。单帖 Video 下 Views 是播放、Impressions 是曝光，不混用；账号级分析收费不代表单帖分析不能看。
- **GitHub**：只看公开创作仓库，不看私人备份库；star、issue 不当视频互动。
