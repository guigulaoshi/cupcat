# 应用和系统的坑

- macOS 的摄像头、麦克风、辅助功能、屏幕录制权限按“谁带起来的”算：服务、终端服务、抠像器由 CatBox 平台经 `start.mjs` 带起来，权限给 CatBox。改了 `term/term-server.mjs` 要重启时在 CatBox「开发 › 资源」停了再起，不在别处起；重启会断掉里面的 Agent，先看有没有人在用。
- 直播间、平台后台网页报正常 Chrome 的 User-Agent（CatBox 应用设的；带 Electron 字样时视频号登录会跳回、抖音报“访问太频繁”）。
- 直播间网页不降速（`backgroundThrottling: false`），视频暂停并静音，不给摄像头、麦克风权限。`app/mic.mjs` 听麦克风走另一个分区，只在直播时听。
- 数据、互动、收支、设置是自媒体对话右栏的页签（`templates/media/template.json` 的 `tabs`）；「直播」页（整页是电脑直播台，写了 `keep`，开过就不收）、「直播记录」页和直播的设置是下面「直播」对话的（`templates/live/template.json`）。直播和剪辑是产生数据的入口，自媒体对话管数据：数据页、直播记录不往直播页跳。页面经 `window.webkit.messageHandlers.shell` 发 `{ op: 'mode', mode, item }` 换页：`app/host.mjs` 把人带到那段对话的那个页签（哪段、哪页在 `app/goto.mjs`）；`mode: 'edit'` 带 `item: 'p:<项目>'` 的带到那支视频的「剪辑」。页签从藏着到露出来，`host.mjs` 调那一页的 `window.cupcatShown()`。
- 窗口不在当前桌面时后台截图是一片深色、动画不走帧，不是页面坏了。
- 转写用 FunASR（CatBox 里在总目录 `tools/funasr`，脱离 CatBox 在主目录 `.local/audio-tools/funasr`，起来二三十秒），没装好退回 whisper（`CUPCAT_ASR=whisper` 强制）。抖音要开着直播间网页才算在播、才转写。
- 自媒体标志只有模板的 `icon.svg` 一份（左栏用的就是它）；`media/web/icon.svg` 是指过去的软链，网页图标从这里读，不另放一份。应用图标是 CatBox 的（CatBox 的 `web/logo.svg`）。
