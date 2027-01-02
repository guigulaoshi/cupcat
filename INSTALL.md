# Installing CupCat

CupCat is a set of [CatBox](https://github.com/guigulaoshi/catbox) templates:

| Template | Folder | Pages | What it is |
|---|---|---|---|
| CupCat | `templates/media/` | Stats, Engage, Finances, Settings | The parent: shared database and local services, followers and views from every platform, posting calendar |
| Live | `templates/live/` | Live, Past streams, Settings | A chat under CupCat: go live on several platforms at once (OBS), one feed for all comments and gifts, put them on screen, and review past streams |
| Edit | `templates/vibecut/` | Edit, Script, Materials | A chat under CupCat, one per video: agent-driven editing and teleprompter recording on an OpenTimelineIO timeline; also runs without CatBox |
| Video Series | `templates/series/` | Series, Materials | A chat under CupCat: a container for a multi-episode series, with every episode's cover, status and per-platform progress; each episode is an Edit chat underneath |
| Script review | `skills/video-writing/` | — | Reviews a script: is the opening strong, is it well structured and backed up |

Everything runs on your computer. Platform logins and Google access live in CatBox under Settings › Connections.

## Requirements

- macOS or Windows, Node.js 22.13+, Python 3, [CatBox](https://github.com/guigulaoshi/catbox). On Windows you get the Stats page and the editor (standalone, see `templates/vibecut/SKILL.md`); live streaming is macOS only.
- Live streaming also needs OBS Studio (WebSocket server on, with a password), the obs-shaderfilter plugin, and `brew install mediamtx ffmpeg`.
- The editor needs `ffmpeg` and Chrome or Edge (used in the background to draw subtitles on export). The agent is whichever of Claude Code, Codex or Antigravity you are signed in to.

## Install

```bash
git clone https://github.com/guigulaoshi/cupcat.git $HOME/CupCat
node $HOME/CupCat/install.mjs      # links into the CatBox you're using (run from one of its chats; otherwise $HOME/CatBox) and creates the CupCat chat (without Live on Windows); for another CatBox add `--port <its main port>` or pass its root, which wins over inherited variables
```

Open the CupCat chat in the CatBox sidebar. Its pages (Stats, Engage, Finances, Settings) start their services on their own; create Live and Edit chats under it with "New chat". First sign in to the platforms you use in CatBox under System › Settings › Connections (“Sign in” on CupCat’s Settings page also takes you there). Then tell the Agent in the CupCat chat your account names, home pages and live rooms so it can fill them in; Settings shows what is filled in and lets you turn publishing on or off per platform.

Editor only: `node templates/vibecut/server.mjs --dir <video folder>` (see [templates/vibecut/README.md](templates/vibecut/README.md)).

Noise removal (DeepFilterNet3), voice separation, background removal and local transcription use local models that are not installed by default. Without them the agent skips that step and tells you; trimming, subtitles and export still work. To see what is ready:

```bash
node templates/vibecut/features/check.mjs            # shows each feature; `show <id>` prints how to install it
```

Models go in `~/CatBox/tools/<name>/` and never into Git.

## Tests

```bash
cd templates/media/media && npm install && npm test        # creator and live (offline, never touches real data)
cd templates/vibecut && npm install && npm test            # editor
```

Third-party notices: `templates/vibecut/THIRD_PARTY_NOTICES.md`. License: MIT.

[简体中文](INSTALL.zh.md) · [Back to README](README.md)
