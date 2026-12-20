#!/bin/zsh
# 把自媒体的一个后台服务开起来：scripts/start.sh [server|term]（默认 server：自媒体服务 4319；term：剪辑页的终端服务 4359）
# 已经在跑就什么都不做；没在跑就在前台跑着，不自己脱离：CatBox 平台按需起它（模板 template.json 的 services），
# 记下进程号整组起停，退出 CatBox 应用就跟着停。也可以手动跑（跑在调它的那个终端里）。
set -u
here="${0:A:h}"; skill="${here:h}"
# 项目数据目录：优先环境变量；其次当前工作目录（CatBox 调起服务时 cwd 就是项目目录）；最后从 Git 公共目录的 chats/ 下找用自媒体模板的对话
repo="${CUPCAT_MAIN_ROOT:-}"
if [[ -z "$repo" ]]; then
  if [[ -f "$PWD/.catbox/chat.json" || -d "$PWD/videos" || -d "$PWD/.local/media" ]]; then
    repo="$PWD"
  else
    common="$(git -C "$skill" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
    found=""
    if [[ -n "$common" && "${common:t}" == ".git" ]]; then
      for f in "${common:h}"/chats/*/.catbox/chat.json(N) "${common:h}"/chats/*/*/.catbox/chat.json(N); do
        if grep -qE '"template"[[:space:]]*:[[:space:]]*"media"' "$f"; then found="${f:h:h}"; break; fi
      done
    fi
    if [[ -n "$found" ]]; then
      repo="$found"
    else
      repo="${skill:h:h}"; repo="${repo%%/.claude/worktrees/*}"
    fi
  fi
fi
export CUPCAT_MAIN_ROOT="$repo"
runtime="$repo/.local/media"
port="${CUPCAT_PORT:-4319}"; tport="${CUPCAT_TERM_PORT:-4359}"
up() { /usr/bin/nc -z 127.0.0.1 "$1" 2>/dev/null; }
what="${1:-server}"
case "$what" in
  term) want="$tport"; entry="term/term-server.mjs" ;;
  *) what=server; want="$port"; entry="server.mjs" ;;
esac
if up "$want"; then echo "已经在跑"; exit 0; fi
# 从图形程序里调过来时找不到 Homebrew 装的 node、claude、codex、ffmpeg：把常见的位置补上。
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$PATH"
command -v node >/dev/null || { echo "找不到 node"; exit 1; }
# 改名前的本机数据（旧数据目录、库文件）挪到新名字，旧的在、新的不在才挪
node "$skill/common/migrate.mjs" "$repo" || true
mkdir -p "$runtime"
cd "$repo"
# 终端服务（term）要由 CatBox 平台经这个脚本带起来：里面的 Agent 操作电脑要的系统权限是按“谁带起来的”算的。
echo "已启动"
# 输出进自媒体数据库（app_logs，见 bin/run-logged.mjs）：标准输出记 info、标准错误记 error，一个进程管。前台跑（exec），平台收这个进程组就一起收掉
exec node "$skill/bin/run-logged.mjs" "$what" "$skill/$entry"
