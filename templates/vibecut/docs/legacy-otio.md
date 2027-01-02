# 旧 OTIO 工程

只用于更早的 `project.otio` 工程（`metadata` 里的旧编辑器字段），和剪辑的 `剪辑.otio` 字段不同、不互换。

- 主文件 `project.otio`，用官方 Python 库生成和读回；标准没有的渲染细节放在 `metadata` 的编辑器扩展字段里，字段由 `templates/vibecut/schemas/editor-extension.schema.json` 约束。不称别的编辑器导入后能完整还原。
- 每条口播原片只存一份，片段都引用它；字幕以 ASS 文本内嵌在工程里，导出的字幕文件只是缓存。`.cache/` 可随时删，工程不引用缓存路径。
- 归档按显式资产清单，只允许原片、实际用到的素材、工程、字体、成片、封面，不递归打包整个目录；引用文件存在、路径不越界、哈希正确、无缓存依赖后再上传。
- 迁移旧工程保留现有成片，不为整理重压；先建新工程并验证，再按 backup 的授权范围和清理条件上传核验、删除本地素材；共享源只删确认没有其他活动工程在用的部分；云端删除须有对应授权。
- 验证：`python templates/vibecut/scripts/validate_project.py <project.otio> --schema templates/vibecut/schemas/editor-extension.schema.json`（`review.otio-legacy-audits`）。能读回、引用正确不等于重渲染画面一致，没做的验收如实说明。
- 剪辑页只展示旧工程的当前成片，原工程保留。
