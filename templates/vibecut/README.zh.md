# VibeCut 剪辑应用

面向命令行 Agent（Antigravity、Claude Code、Codex 等）的本机视频剪辑与提词录像应用：基于 OpenTimelineIO（`.otio`）工程文件，零第三方 npm 依赖（仅需 Node.js 22.13+、`ffmpeg`，导出字幕要 Chrome 或 Edge），既可插进 CatBox，也可在任意 Agent App 里独立使用。

## 结构

- `server.mjs`：独立剪辑服务（`--dir <项目目录> --port 4370`，或在 CatBox 下 `--multi --port 4372` 管理多项目），提供时间轴预览、手机低清看片（`/film`）与提词录音（`/recorder`）。
- `engine/`：OTIO 工程模型、操作引擎、字幕/节拍/导出流水线与浏览器时间轴界面（`engine/web/`），命令行入口 `engine/tools/cli.mjs`。
- `src/voice-recorder.mjs`：本机提词录音室服务。
- `compat/`：适配各家 Agent 桌面 App 的 `open-ui.mjs` 与依赖检查。
- `features/`：功能自检清单（`node features/check.mjs`）。

## 启动与测试

```bash
node server.mjs --dir <视频项目目录> --port 4370   # 独立启动剪辑页
npm test                                           # 运行测试
```

Agent 使用流程与剪辑操作细则见 [SKILL.md](SKILL.md) 与 [engine/AGENT.md](engine/AGENT.md)。许可：MIT（见 [LICENSE](LICENSE)）。[English](README.md)
