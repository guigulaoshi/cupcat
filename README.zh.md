<h1><img src="templates/media/icon.svg" width="48" align="center" alt=""> 哈基杯 CupCat</h1>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/edit-zh-dark.png">
  <img alt="时间轴上的京都 vlog，字幕是 Agent 写的" src="docs/images/edit-zh.png">
</picture>

**给个人创作者用的一整套本地 AI 视频工作台。**

聊着天就能把视频剪出来，自带提词器方便录口播，还能一个窗口同时往六个平台推直播、合并看弹幕，最后把所有平台的粉丝和播放数据汇总到同一页。

免费开源（MIT）· 推荐装在 [猫窝 CatBox](https://github.com/guigulaoshi/catbox) 里用（带专属页面和点一下就更新数据）· 支持 Claude Code、Codex、Antigravity · 支持 macOS、Windows（Windows 上可以用数据页和剪辑，直播暂只支持 macOS）

## 快速上手

直接对你的 Agent 说：

> 把 github.com/guigulaoshi/cupcat 装进我的猫窝，打开剪辑。

## 聊着天就能剪视频

直接说「把停顿剪掉，加上字幕，竹林那段挪到第二段」。Agent 改的是一条真正的时间线（OpenTimelineIO 格式），你能实时看到画面和轨道跟着变；哪一刀想自己微调，伸手直接拖就行。

## 一个窗口，六个平台同时开播

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/live-zh-dark.png">
  <img alt="直播台：六个平台同时在推，各平台在线人数，所有评论和礼物在一条信息流里" src="docs/images/live-zh.png">
</picture>

不用开六个直播伴侣。一个直播台就能同时推流到抖音、B站、小红书、视频号、YouTube 和 TikTok，所有平台的弹幕和礼物都会汇到同一条列表里。看到想回答的问题，直接把那条评论拖到直播画面上就能上屏。

## 所有平台数据，一页看完

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stats-zh-dark.png">
  <img alt="六个平台的粉丝、热度和发布频次，每个视频各平台的数据并排" src="docs/images/stats-zh.png">
</picture>

不用再挨个平台切后台看数。各家粉丝数、播放量、点赞都汇总在同一页；同一支视频发到不同平台会自动合并成一行并排对比，哪边表现好一眼就能看出来。

## 素材和账号都在你自己电脑里

全部在本机运行，原片素材留在你自己的硬盘里，各平台登录态也只存在你本机的猫窝里，不经过任何第三方服务器。

[安装说明](INSTALL.zh.md) · [English](README.md) · [MIT 许可](LICENSE)
