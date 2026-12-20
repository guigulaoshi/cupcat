# 兼容：在 CatBox 以外的 Agent App 里用剪辑

剪辑的核心代码（`server.mjs`、`engine/`）不为任何一家 App 改。各家 Agent App 的差别——技能安装、剪辑页打开方法和当前兼容要求——只写在这个目录里。

打开剪辑页统一用一条命令，它起好服务、打印网址和下面各家的打开方法：

```sh
node <本技能目录>/compat/open-ui.mjs <视频项目目录>
```

<!-- compat:start（由 compat.json 生成，跑 node platform/bin/compat-sync.mjs 更新，别手改） -->
| App | 状态 | 技能装在哪 | 界面怎么打开 | 使用要求 |
|---|---|---|---|---|
| CatBox | 能用 | 对话 `.catbox/chat.json` 写 `"template": "vibecut"`，自动挂载 | 对话右栏「剪辑」页签，不用 compat/ | — |
| Claude 桌面 | 能用 | `~/.claude/skills/vibecut`（软链到仓库里的 `templates/vibecut`） | 跑 `compat/open-ui.mjs` 后调 `preview_start` 传网址，开在侧边栏；提醒用户右边没看到就按 ⇧⌘B | — |
| 豆包 PC | 能用 | `~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills/vibecut`（「工作」模式，文件太多不加载，带依赖的要去掉 `node_modules`） | 跑 `compat/open-ui.mjs` 后用 `present_files` 交付网址，对话里出一张卡片，用户点了才在右栏打开 | — |
| Codex | 能用有坑 | `~/.codex/skills/vibecut` | 跑 `compat/open-ui.mjs` 后回话末尾写一行可点的网址，它会变成 Web preview 卡片，提醒用户点开在右边（右栏常是空白新标签，别说已经打开了） | — |
| Antigravity | 能用有坑 | `~/.gemini/skills/vibecut` | 跑 `compat/open-ui.mjs` 后交给 Browser Previewer 子代理开在右边（会问一次是否允许），别用 `open` 弹系统浏览器 | — |
| WorkBuddy | 能用有坑 | `~/.workbuddy/skills/vibecut`（放一份不带 node_modules 的） | 跑 `compat/open-ui.mjs` 后照它打印的命令用后台任务起服务，开在右边自带的浏览器栏 | — |
<!-- compat:end -->

新增支持的 App 或调整当前兼容设置：改 `compat.json`，跑 `node platform/bin/compat-sync.mjs` 重新生成上表；打开方法要变就改 `open-ui.mjs` 里的 `howToOpen`，别去动核心代码。
