# 功能清单

工具、模型、脚本按功能登记在 [registry.json](registry.json)，所有 Agent 共用。同类需求先从这里挑，不重新找、重新装。

```sh
node templates/vibecut/features/check.mjs --list          # 有哪些功能
node templates/vibecut/features/check.mjs show <id>       # 完整说明：入口、何时用、限制、验收
node templates/vibecut/features/check.mjs <id> …          # 用前检查；不给 ID 查全部
```

检查器只读，不安装、不下载。退出码 0 就绪，1 有缺失，2 用法错。`--deep` 连大模型哈希一起核。

## 新增或替换

1. 已有同类功能就复用或在原功能上改，不装第二套。
2. 新功能的脚本放 `templates/vibecut/engine/tools/`，多个技能共用的放 `skills/`，带 `--setup`（加锁、下载后核验哈希）和 `--check`（只读、离线）；处理时不联网、不覆盖已有输出，写验收报告。
3. 在 `registry.json` 登记（模型写哈希、大小、许可证和本地路径），`check.mjs <新 id>` 通过后和脚本、说明一起提交。
4. 替换默认功能要有用户试听或试看认可，同步改旧条目的 `notWhen` / `status`，不留两个默认。
   降噪、抠像这些能换实现的功能，用户看到的那份在 `engine/functions.json`，大小、许可、装没装从这里取，做法见 [docs/functions.md](../docs/functions.md)。
5. 通用模型和工具放 `~/CatBox/tools/<名>/`，本模板的环境、媒体、缓存放 `.local/`，都不进 Git。
