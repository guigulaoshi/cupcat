# VibeCut Video Editor

A local video editing and teleprompter recording app built for CLI agents (Antigravity, Claude Code, Codex, and more). Powered by OpenTimelineIO (`.otio`) project files with zero third-party npm dependencies (requires Node.js 22.13+, `ffmpeg`, and Chrome or Edge to draw subtitles on export). Works both inside CatBox and standalone in any agent app.

## Layout

- `server.mjs`: Standalone editor server (`--dir <project-dir> --port 4370`, or `--multi --port 4372` under CatBox), serving the timeline UI, mobile preview (`/film`), and teleprompter recorder (`/recorder`).
- `engine/`: OTIO project model, editing operations, subtitle/pacing/export pipeline, browser timeline UI (`engine/web/`), and CLI entry (`engine/tools/cli.mjs`).
- `src/voice-recorder.mjs`: Local teleprompter recording server.
- `compat/`: `open-ui.mjs` and dependency checks for running in other agent desktop apps.
- `features/`: Feature readiness checklist (`node features/check.mjs`).

## Run & Test

```bash
node server.mjs --dir <project-dir> --port 4370   # start standalone editor
npm test                                          # run tests
```

See [SKILL.md](SKILL.md) and [engine/AGENT.md](engine/AGENT.md) for agent workflows and editing details. License: MIT ([LICENSE](LICENSE)). [中文](README.zh.md)
