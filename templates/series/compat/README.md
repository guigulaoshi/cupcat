# 兼容：在 CatBox 以外的 Agent App 里用视频合集

视频合集的核心代码不为任何一家 App 改。各家 Agent App 的安装、「合集」页怎么开给用户、使用要求——只写在这个目录里。

打开「合集」页统一用一条命令，它起好服务（已在跑就复用）、打印网址和各家的打开方法，立刻返回（`<本技能目录>` 是模板的 SKILL.md 所在目录，仓库里就是 `templates/series`）：

```sh
node <本技能目录>/compat/open-ui.mjs <自媒体对话目录> <合集目录>
```

<!-- compat:start（由 compat.json 生成，跑 node platform/bin/compat-sync.mjs 更新，别手改） -->
| App | 状态 | 技能装在哪 | 界面怎么打开 | 使用要求 |
|---|---|---|---|---|
| CatBox | 能用 | 对话 `.catbox/chat.json` 写 `"template": "series"`，自动挂载 | 对话右栏「合集」页签，不用 compat/ | — |
| Claude 桌面 | 没测 | `~/.claude/skills/series`（软链到仓库里的 `templates/series`） | 跑 `compat/open-ui.mjs` 后调 `preview_start` 传网址，开在侧边栏；提醒用户右边没看到就按 ⇧⌘B | — |
| 豆包 PC | 没测 | `~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills/series`（「工作」模式，文件太多不加载，带依赖的要去掉 `node_modules`） | 跑 `compat/open-ui.mjs` 后用 `present_files` 交付网址，对话里出一张卡片，用户点了才在右栏打开 | — |
| Codex | 没测 | `~/.codex/skills/series` | 跑 `compat/open-ui.mjs` 后回话末尾写一行可点的网址，它会变成 Web preview 卡片，提醒用户点开在右边（右栏常是空白新标签，别说已经打开了） | — |
| Antigravity | 没测 | `~/.gemini/skills/series` | 跑 `compat/open-ui.mjs` 后交给 Browser Previewer 子代理开在右边（会问一次是否允许），别用 `open` 弹系统浏览器 | — |
| WorkBuddy | 没测 | `~/.workbuddy/skills/series`（放一份不带 node_modules 的） | 跑 `compat/open-ui.mjs`（它自己在后台起服务并打印网址），把网址开在右边自带的浏览器栏 | — |
<!-- compat:end -->
