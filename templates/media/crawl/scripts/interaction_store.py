#!/usr/bin/env python3
"""自媒体数据库唯一的写入口：JSONL 记录写进库，另有只读查询和抓取续点。"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import sqlite3
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover - Python 3.9+ ships zoneinfo
    ZoneInfo = None  # type: ignore[assignment]


def _has_tzdata() -> bool:
    """Windows 的 Python 不带时区数据，要另装 tzdata（install.mjs 会装）。"""
    try:
        ZoneInfo("UTC")
        return True
    except Exception:
        return False


HAS_TZDATA = _has_tzdata()


SCHEMA_VERSION = 2
SENSITIVE_KEY_PARTS = (
    "authorization",
    "apikey",
    "api_key",
    "bearer",
    "cookie",
    "credential",
    "csrf",
    "password",
    "passwd",
    "secret",
    "session",
    "token",
)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


TEMPLATE_DIR = Path(__file__).resolve().parents[2]  # templates/media


def _is_media_chat(directory: Path) -> bool:
    try:
        meta = json.loads((directory / ".catbox" / "chat.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(meta, dict) and meta.get("template") == "media"


def _is_project_dir(directory: Path) -> bool:
    return _is_media_chat(directory) or (directory / ".local" / "media").is_dir()


def _find_media_chat(chats: Path, depth: int = 3) -> Path | None:
    if depth < 0 or not chats.is_dir():
        return None
    try:
        children = sorted(p for p in chats.iterdir() if p.is_dir() and not p.name.startswith("."))
    except OSError:
        return None
    for child in children:
        if _is_media_chat(child):
            return child
    for child in children:
        found = _find_media_chat(child, depth - 1)
        if found:
            return found
    return None


def find_main_root() -> Path:
    """自媒体对话目录（和 media/common/paths.mjs 的 findMainRoot 同一找法）：
    CUPCAT_MAIN_ROOT 优先；从当前目录向上找自媒体对话，再从 Git 公共目录查正式对话。"""
    override = os.environ.get("CUPCAT_MAIN_ROOT")
    if override:
        return Path(override).expanduser()
    cwd = Path.cwd().resolve()
    for directory in (cwd, *cwd.parents):
        if _is_media_chat(directory):
            return directory
    try:
        common = subprocess.run(
            ["git", "-C", str(TEMPLATE_DIR), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=5, check=False,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        common = ""
    repo = Path(common).parent if common and Path(common).name == ".git" else None
    if repo:
        chat = _find_media_chat(repo / "chats")
        if chat:
            return chat
    inside_template = cwd == TEMPLATE_DIR or TEMPLATE_DIR in cwd.parents
    if not inside_template and cwd != TEMPLATE_DIR.parent and _is_project_dir(cwd):
        return cwd
    return repo or TEMPLATE_DIR.parent


def default_db_path() -> Path:
    override = os.environ.get("INTERACTION_STORE_DB")
    if override:
        return Path(override).expanduser()
    # 自媒体数据库：自媒体对话目录 .local/media/media.sqlite3
    return find_main_root() / ".local" / "media" / "media.sqlite3"


def resolve_db_path(value: str | None) -> Path:
    return Path(value).expanduser() if value else default_db_path()


def connect(db_path: Path, *, readonly: bool = False) -> sqlite3.Connection:
    if readonly:
        if not db_path.exists():
            raise FileNotFoundError(f"database does not exist: {db_path}")
        connection = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
    else:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    if not readonly:
        try:
            connection.execute("PRAGMA journal_mode = WAL")
            migrate(connection)
        except BaseException:
            connection.close()  # 没迁成就放开库文件：不关的话 Windows 上这个文件一直被占着
            raise
    return connection


SCHEMA_V2 = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- 我在各平台的账号：一个平台一个（platform 用 douyin、wechat、xiaohongshu、bilibili、youtube、tiktok、x……）
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    platform TEXT NOT NULL UNIQUE,
    handle TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- 作品：一支视频（或游戏、应用），不管发了几个平台。name 是 videos/ 下的项目目录名；group_key 是自媒体认出来的跨平台对照组号
CREATE TABLE IF NOT EXISTS works (
    id INTEGER PRIMARY KEY,
    name TEXT UNIQUE,
    group_key TEXT UNIQUE,
    title TEXT,
    status TEXT,
    local INTEGER NOT NULL DEFAULT 0,
    scheduled_at TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 发到某个平台上的一条（视频、短视频、帖子、小游戏）；work_id 是它属于哪支作品
CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    external_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    work_id INTEGER REFERENCES works(id) ON DELETE SET NULL,
    title TEXT,
    body TEXT,
    published_at TEXT,
    url TEXT,
    metadata_json TEXT,
    raw_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(account_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_posts_work ON posts(work_id);
CREATE INDEX IF NOT EXISTS idx_posts_published ON posts(published_at);

-- 对一支作品做过的一件事：发布、备份、清理本地；只加不改，某个平台 / 目的地现在怎样看它最新的那一行
CREATE TABLE IF NOT EXISTS work_log (
    id INTEGER PRIMARY KEY,
    work_id INTEGER NOT NULL REFERENCES works(id),
    kind TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    status TEXT,
    title TEXT,
    url TEXT,
    scheduled_at TEXT,
    message TEXT,
    data_json TEXT,
    recorded_at TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_work_log_work ON work_log(work_id, recorded_at);

-- 应用、游戏自己的记录：发版（release）、搬目录改结构（migration）；只加不改
CREATE TABLE IF NOT EXISTS app_records (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    status TEXT,
    title TEXT,
    url TEXT,
    message TEXT,
    data_json TEXT,
    recorded_at TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE
);

-- 平台上的一个人（评论、弹幕、私信的作者）：有平台编号按编号认，没有按昵称认
CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY,
    platform TEXT NOT NULL,
    key TEXT NOT NULL,
    external_id TEXT,
    name TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(platform, key)
);

-- 评论和回复：挂在 posts 下（提到我、不在我帖子下的 post_id 为空）；parent_id 是回的哪条，root_id 是所在那一楼
CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    post_id INTEGER REFERENCES posts(id),
    external_id TEXT,
    dedupe_key TEXT NOT NULL,
    parent_id INTEGER REFERENCES comments(id),
    root_id INTEGER REFERENCES comments(id),
    parent_external_id TEXT,
    author_id INTEGER REFERENCES people(id),
    body TEXT,
    occurred_at TEXT,
    occurred_precision TEXT NOT NULL DEFAULT 'unknown',
    url TEXT,
    like_count INTEGER,
    reply_count INTEGER,
    metadata_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(account_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_comments_root ON comments(root_id);
CREATE INDEX IF NOT EXISTS idx_comments_waiting ON comments(post_id, parent_external_id) WHERE parent_id IS NULL AND parent_external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_id);
CREATE INDEX IF NOT EXISTS idx_comments_time ON comments(occurred_at);

-- 私信会话：一个联系人一个窗口；ocr_text 是截图识别出来的整屏原文（截图不留）
CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    external_id TEXT NOT NULL,
    person_id INTEGER REFERENCES people(id),
    title TEXT,
    summary TEXT,
    topics_json TEXT,
    review_status TEXT,
    ocr_text TEXT,
    metadata_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(account_id, external_id)
);

-- 私信里的一句：direction in 是对方说的、out 是我说的；seq 是在会话里的先后
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    external_id TEXT,
    dedupe_key TEXT NOT NULL,
    seq INTEGER,
    direction TEXT NOT NULL,
    sender_id INTEGER REFERENCES people(id),
    body TEXT,
    kind TEXT NOT NULL DEFAULT 'text',
    occurred_at TEXT,
    occurred_precision TEXT NOT NULL DEFAULT 'unknown',
    time_label TEXT,
    review_status TEXT,
    metadata_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(conversation_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_time ON messages(occurred_at);

-- 一场直播（自媒体开的）
CREATE TABLE IF NOT EXISTS lives (
    id INTEGER PRIMARY KEY,
    external_id TEXT NOT NULL UNIQUE,
    title TEXT,
    started_at TEXT,
    metadata_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);

-- 直播里的一件事：chat 观众弹幕、gift 礼物、host 主播说的话；platform 是观众所在平台
CREATE TABLE IF NOT EXISTS live_events (
    id INTEGER PRIMARY KEY,
    live_id INTEGER REFERENCES lives(id),
    kind TEXT NOT NULL,
    platform TEXT NOT NULL,
    author_id INTEGER REFERENCES people(id),
    body TEXT,
    occurred_at TEXT,
    count INTEGER,
    value REAL,
    dedupe_key TEXT NOT NULL UNIQUE,
    first_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_events_live ON live_events(live_id, occurred_at);

-- 一个数在一段时间里的值：数没变只延长 last_observed_at，变了加一行。subject_kind 是 account（subject_id self）、video、live……
CREATE TABLE IF NOT EXISTS metrics (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    name TEXT NOT NULL,
    value REAL NOT NULL,
    first_observed_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL,
    raw_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metrics_subject ON metrics(account_id, subject_kind, subject_id, name, first_observed_at);
CREATE INDEX IF NOT EXISTS idx_metrics_observed ON metrics(first_observed_at);

-- 自媒体每次读平台后台的结果
CREATE TABLE IF NOT EXISTS platform_reads (
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    read_at TEXT NOT NULL,
    fans REAL,
    login INTEGER,
    error TEXT,
    via TEXT,
    period TEXT,
    video_count INTEGER,
    data_json TEXT,
    PRIMARY KEY(account_id, read_at)
);

-- 抓取续点：每个账号每条数据流抓到哪
CREATE TABLE IF NOT EXISTS crawl_checkpoints (
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    stream TEXT NOT NULL,
    cursor TEXT,
    high_watermark TEXT,
    etag TEXT,
    metadata_json TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(account_id, stream)
);

-- 应用自己的状态和设置：一个命名空间下按 key 存一份 JSON
CREATE TABLE IF NOT EXISTS app_state (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(namespace, key)
);

-- 程序日志（自媒体服务、终端服务的输出），只留最近两周
CREATE TABLE IF NOT EXISTS app_logs (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    logged_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_logs_time ON app_logs(logged_at);
"""

SET_VERSION = (
    "INSERT INTO schema_meta(key, value) VALUES('schema_version', ?) "
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
)

OLD_TABLES = ("contents", "interactions", "metric_snapshots", "video_groups", "video_records", "projects")


def table_exists(connection: sqlite3.Connection, name: str) -> bool:
    return connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def migrate(connection: sqlite3.Connection) -> None:
    has_meta = table_exists(connection, "schema_meta")
    version = None
    if has_meta:
        row = connection.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
        version = int(row["value"]) if row else None
    if version is not None and version > SCHEMA_VERSION:
        raise RuntimeError(f"database schema {version} is newer than supported {SCHEMA_VERSION}")
    old = version == 1 or (version is None and table_exists(connection, "contents"))
    if old:
        # 第 1 版的 platform_reads、crawl_checkpoints 按 source + account_key 记，先挪开，建好新表再搬
        for name in ("platform_reads", "crawl_checkpoints"):
            if table_exists(connection, name) and not table_exists(connection, f"v1_{name}"):
                connection.execute(f"ALTER TABLE {name} RENAME TO v1_{name}")
        connection.commit()
    if old:
        connection.executescript(SCHEMA_V2)
        connection.execute("BEGIN IMMEDIATE")
        try:
            migrate_v1(connection)
            connection.execute(SET_VERSION, (str(SCHEMA_VERSION),))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        connection.execute("VACUUM")
        return
    # 建表和写版本号在同一个事务里：别的进程读库时要么还没有表，要么全建好了，看不到「有表没版本」的半成品
    try:
        connection.executescript(f"BEGIN IMMEDIATE;\n{SCHEMA_V2}")
        connection.execute(SET_VERSION, (str(SCHEMA_VERSION),))
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


def clean_string(value: Any, *, required: bool = False, field: str = "value") -> str | None:
    if value is None:
        if required:
            raise ValueError(f"missing required field: {field}")
        return None
    result = str(value).strip()
    if not result:
        if required:
            raise ValueError(f"empty required field: {field}")
        return None
    return result


def sanitize(value: Any) -> Any:
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            lowered = str(key).lower().replace("-", "_")
            if any(part in lowered for part in SENSITIVE_KEY_PARTS):
                continue
            cleaned[str(key)] = sanitize(item)
        return cleaned
    if isinstance(value, list):
        return [sanitize(item) for item in value]
    return value


def json_text(value: Any) -> str | None:
    if value is None:
        return None
    return json.dumps(sanitize(value), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def parse_timestamp(value: Any, tz_name: str | None = None) -> tuple[str | None, str]:
    text = clean_string(value)
    if text is None:
        return None, "unknown"
    precision = "date" if len(text) == 10 and text[4] == "-" and text[7] == "-" else "datetime"
    normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError(f"invalid ISO 8601 timestamp: {text}") from exc
    if parsed.tzinfo is None:
        if tz_name:
            if ZoneInfo is None:
                raise ValueError("IANA timezone requires Python zoneinfo")
            try:
                parsed = parsed.replace(tzinfo=ZoneInfo(tz_name))
            except Exception as exc:
                if not HAS_TZDATA:
                    raise ValueError("这台电脑的 Python 没有时区数据，先跑一次：py -3 -m pip install --user tzdata") from exc
                raise ValueError(f"invalid timezone: {tz_name}") from exc
        else:
            parsed = parsed.astimezone()
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"), precision


def normalize_body(value: str | None) -> str:
    return " ".join((value or "").split()).casefold()


def make_dedupe_key(record: dict[str, Any], occurred_at: str | None) -> str:
    external_id = clean_string(record.get("external_id"))
    if external_id:
        return f"id:{external_id}"
    author = record.get("author") if isinstance(record.get("author"), dict) else {}
    parts = [
        clean_string(record.get("parent_external_id")) or "",
        clean_string(record.get("root_external_id")) or "",
        clean_string(author.get("external_id")) or clean_string(author.get("display_name")) or "",
        occurred_at or "",
        normalize_body(clean_string(record.get("body"))),
        clean_string(record.get("url")) or "",
    ]
    digest = hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()
    return f"fp:{digest}"


def author_fields(record: dict[str, Any]) -> tuple[str | None, str | None]:
    author = record.get("author")
    if not isinstance(author, dict):
        return None, None
    return clean_string(author.get("external_id")), clean_string(author.get("display_name"))


POST_KINDS = ("video", "short", "post", "toy", "article", "unknown")
DM_STAGING_KINDS = ("private_conversation_candidate", "private_message_evidence", "private_message_candidate")
LIVE_KINDS = {"live_chat": "chat", "live_gift": "gift", "live_host": "host"}
WORK_LOG_KINDS = ("publish", "backup", "cleanup")
APP_RECORD_KINDS = ("release", "migration")
VIDEO_RECORD_KINDS = WORK_LOG_KINDS + APP_RECORD_KINDS
HOME = "cupcat"


def loads(text: str | None) -> dict[str, Any]:
    try:
        value = json.loads(text) if text else {}
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


def account_id(connection: sqlite3.Connection, source: str, handle: str | None, seen_at: str) -> int:
    # 一个平台一个账号；account_key 只当账号名用，第一次见到这个平台时记下（me 这种占位名后来有真名就换掉）
    row = connection.execute("SELECT id, handle FROM accounts WHERE platform = ?", (source,)).fetchone()
    if row:
        if handle and handle != "me" and row["handle"] == "me":
            connection.execute("UPDATE accounts SET handle = ? WHERE id = ?", (handle, row["id"]))
        return row["id"]
    cursor = connection.execute(
        "INSERT INTO accounts(platform, handle, created_at) VALUES(?, ?, ?)", (source, handle or "me", seen_at)
    )
    return cursor.lastrowid


def record_account(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> tuple[str, int]:
    source = clean_string(record.get("source"), required=True, field="source")
    return source, account_id(connection, source, clean_string(record.get("account_key")), seen_at)


def person_id(connection: sqlite3.Connection, platform: str, external_id: str | None, name: str | None, seen_at: str) -> int | None:
    if not external_id and not name:
        return None
    key = f"id:{external_id}" if external_id else f"name:{name}"
    row = connection.execute("SELECT id, name FROM people WHERE platform = ? AND key = ?", (platform, key)).fetchone()
    if row:
        connection.execute(
            "UPDATE people SET name = COALESCE(?, name), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
            (name, seen_at, row["id"]),
        )
        return row["id"]
    return connection.execute(
        "INSERT INTO people(platform, key, external_id, name, first_seen_at, last_seen_at) VALUES(?, ?, ?, ?, ?, ?)",
        (platform, key, external_id, name, seen_at, seen_at),
    ).lastrowid


def ensure_post(connection: sqlite3.Connection, account: int, external_id: str, seen_at: str) -> int:
    # 评论先于视频进库时先占一行（kind unknown），视频进来时补全
    row = connection.execute("SELECT id FROM posts WHERE account_id = ? AND external_id = ?", (account, external_id)).fetchone()
    if row:
        return row["id"]
    return connection.execute(
        "INSERT INTO posts(account_id, external_id, kind, first_seen_at, last_seen_at) VALUES(?, ?, 'unknown', ?, ?)",
        (account, external_id, seen_at, seen_at),
    ).lastrowid


def ensure_live(connection: sqlite3.Connection, external_id: str, seen_at: str) -> int:
    row = connection.execute("SELECT id FROM lives WHERE external_id = ?", (external_id,)).fetchone()
    if row:
        return row["id"]
    return connection.execute(
        "INSERT INTO lives(external_id, first_seen_at, last_seen_at) VALUES(?, ?, ?)", (external_id, seen_at, seen_at)
    ).lastrowid


def ensure_work(connection: sqlite3.Connection, name: str, seen_at: str) -> int:
    row = connection.execute("SELECT id FROM works WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    return connection.execute(
        "INSERT INTO works(name, created_at, updated_at) VALUES(?, ?, ?)", (name, seen_at, seen_at)
    ).lastrowid


def upsert_content(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    kind = clean_string(record.get("kind"), required=True, field="kind")
    if kind in DM_STAGING_KINDS:
        raise ValueError(f"{kind} 是私信识别的中间结果，不进库；只交整理好的 private_conversation")
    if kind == "live":
        return upsert_live(connection, record, seen_at, first_seen)
    if kind == "private_conversation":
        return upsert_conversation(connection, record, seen_at, first_seen)
    return upsert_post(connection, record, seen_at, first_seen)


def upsert_post(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    _, account = record_account(connection, record, seen_at)
    kind = clean_string(record.get("kind"), required=True, field="kind")
    external_id = clean_string(record.get("external_id"), required=True, field="external_id")
    published_at, _ = parse_timestamp(record.get("published_at"), clean_string(record.get("timezone")))
    existing = connection.execute(
        "SELECT * FROM posts WHERE account_id = ? AND external_id = ?", (account, external_id)
    ).fetchone()
    metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else None
    if existing is not None and metadata is not None:
        # 几个来源各写各的键（自媒体的 cupcat_id、抓取的平台字段），合在一起不互相盖掉
        metadata = {**loads(existing["metadata_json"]), **metadata}
    values = {
        "title": clean_string(record.get("title")),
        "body": clean_string(record.get("body")),
        "published_at": published_at,
        "url": clean_string(record.get("url")),
        "metadata_json": json_text(metadata),
        "raw_json": json_text(record.get("raw")),
    }
    if existing is None:
        connection.execute(
            "INSERT INTO posts(account_id, external_id, kind, title, body, published_at, url, metadata_json, raw_json, first_seen_at, last_seen_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (account, external_id, kind, *values.values(), first_seen or seen_at, seen_at),
        )
        return "new"
    changed = existing["kind"] != kind or any(values[k] is not None and values[k] != existing[k] for k in values)
    connection.execute(
        "UPDATE posts SET kind = ?, title = COALESCE(?, title), body = COALESCE(?, body), published_at = COALESCE(?, published_at), "
        "url = COALESCE(?, url), metadata_json = COALESCE(?, metadata_json), raw_json = COALESCE(?, raw_json), "
        "first_seen_at = MIN(first_seen_at, ?), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (kind, *values.values(), first_seen or seen_at, seen_at, existing["id"]),
    )
    return "updated" if changed else "unchanged"


def upsert_live(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    external_id = clean_string(record.get("external_id"), required=True, field="external_id")
    started_at, _ = parse_timestamp(record.get("published_at"), clean_string(record.get("timezone")))
    title = clean_string(record.get("title"))
    metadata = json_text(record.get("metadata"))
    existing = connection.execute("SELECT * FROM lives WHERE external_id = ?", (external_id,)).fetchone()
    if existing is None:
        connection.execute(
            "INSERT INTO lives(external_id, title, started_at, metadata_json, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?)",
            (external_id, title, started_at, metadata, first_seen or seen_at, seen_at),
        )
        return "new"
    changed = any(v is not None and v != existing[k] for k, v in (("title", title), ("started_at", started_at), ("metadata_json", metadata)))
    connection.execute(
        "UPDATE lives SET title = COALESCE(?, title), started_at = COALESCE(?, started_at), metadata_json = COALESCE(?, metadata_json), "
        "first_seen_at = MIN(first_seen_at, ?), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (title, started_at, metadata, first_seen or seen_at, seen_at, existing["id"]),
    )
    return "updated" if changed else "unchanged"


CONVERSATION_DROP = (
    "messages", "screenshots", "capture_group_ids", "id", "platform", "contact_name", "summary", "topics",
    "review_status", "ocr_text", "has_unassigned_ocr", "incoming_text_candidates", "outgoing_text_candidates",
)
MESSAGE_DROP = ("sources", "source_message_ids", "id", "text", "body", "speaker", "direction", "type", "time_raw", "time_label", "review_status", "occurred_at")


def upsert_conversation(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    # 一个私信会话连同里面的消息（metadata.messages）：消息按 id 认，没有 id 按内容和先后认；截图出处不进库
    _, account = record_account(connection, record, seen_at)
    external_id = clean_string(record.get("external_id"), required=True, field="external_id")
    meta = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
    title = clean_string(record.get("title")) or clean_string(meta.get("contact_name"))
    summary = clean_string(meta.get("summary")) or clean_string(record.get("body"))
    topics = json_text(meta.get("topics")) if meta.get("topics") else None
    rest = {k: v for k, v in meta.items() if k not in CONVERSATION_DROP}
    values = {
        "title": title,
        "summary": summary,
        "topics_json": topics,
        "review_status": clean_string(meta.get("review_status")),
        "ocr_text": clean_string(record.get("ocr_text")) or clean_string(meta.get("ocr_text")),
        "metadata_json": json_text(rest) if rest else None,
    }
    existing = connection.execute(
        "SELECT * FROM conversations WHERE account_id = ? AND external_id = ?", (account, external_id)
    ).fetchone()
    if existing is None:
        conversation = connection.execute(
            "INSERT INTO conversations(account_id, external_id, title, summary, topics_json, review_status, ocr_text, metadata_json, first_seen_at, last_seen_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (account, external_id, *values.values(), first_seen or seen_at, seen_at),
        ).lastrowid
        result = "new"
    else:
        conversation = existing["id"]
        result = "updated" if any(v is not None and v != existing[k] for k, v in values.items()) else "unchanged"
        connection.execute(
            "UPDATE conversations SET title = COALESCE(?, title), summary = COALESCE(?, summary), topics_json = COALESCE(?, topics_json), "
            "review_status = COALESCE(?, review_status), ocr_text = COALESCE(?, ocr_text), metadata_json = COALESCE(?, metadata_json), "
            "first_seen_at = MIN(first_seen_at, ?), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
            (*values.values(), first_seen or seen_at, seen_at, conversation),
        )
    for seq, message in enumerate(meta.get("messages") or []):
        if not isinstance(message, dict):
            continue
        speaker = message.get("direction") or ("out" if message.get("speaker") == "我" else "in")
        occurred_at, precision = parse_timestamp(message.get("occurred_at"), clean_string(record.get("timezone"))) if message.get("occurred_at") else (None, "unknown")
        extra = {k: v for k, v in message.items() if k not in MESSAGE_DROP}
        if put_message(connection, conversation, {
            "external_id": clean_string(message.get("id")),
            "seq": seq,
            "direction": "out" if speaker in ("out", "outgoing") else "in",
            "body": clean_string(message.get("text")) or clean_string(message.get("body")),
            "kind": clean_string(message.get("type")) or "text",
            "occurred_at": occurred_at,
            "occurred_precision": precision,
            "time_label": clean_string(message.get("time_raw")) or clean_string(message.get("time_label")),
            "review_status": clean_string(message.get("review_status")),
            "metadata": extra or None,
        }, seen_at, first_seen) != "unchanged" and result == "unchanged":
            result = "updated"
    return result


def put_message(connection: sqlite3.Connection, conversation: int, m: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    key = f"id:{m['external_id']}" if m.get("external_id") else "fp:" + hashlib.sha256(
        "\x1f".join(str(m.get(k) or "") for k in ("direction", "body", "occurred_at", "time_label", "seq")).encode("utf-8")
    ).hexdigest()
    existing = connection.execute(
        "SELECT * FROM messages WHERE conversation_id = ? AND dedupe_key = ?", (conversation, key)
    ).fetchone()
    values = {
        "external_id": m.get("external_id"),
        "seq": m.get("seq"),
        "direction": m["direction"],
        "sender_id": m.get("sender_id"),
        "body": m.get("body"),
        "kind": m.get("kind") or "text",
        "occurred_at": m.get("occurred_at"),
        "occurred_precision": m.get("occurred_precision") or "unknown",
        "time_label": m.get("time_label"),
        "review_status": m.get("review_status"),
        "metadata_json": json_text(m.get("metadata")) if m.get("metadata") else None,
    }
    if existing is None:
        connection.execute(
            "INSERT INTO messages(conversation_id, dedupe_key, external_id, seq, direction, sender_id, body, kind, occurred_at, occurred_precision, "
            "time_label, review_status, metadata_json, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (conversation, key, *values.values(), first_seen or seen_at, seen_at),
        )
        return "new"
    if values["occurred_at"] is None and existing["occurred_at"] is not None:
        values["occurred_precision"] = existing["occurred_precision"]
    changed = any(v is not None and v != existing[k] for k, v in values.items())
    connection.execute(
        "UPDATE messages SET external_id = COALESCE(?, external_id), seq = COALESCE(?, seq), direction = ?, sender_id = COALESCE(?, sender_id), "
        "body = COALESCE(?, body), kind = ?, occurred_at = COALESCE(?, occurred_at), occurred_precision = ?, time_label = COALESCE(?, time_label), "
        "review_status = COALESCE(?, review_status), metadata_json = COALESCE(?, metadata_json), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (*values.values(), seen_at, existing["id"]),
    )
    return "updated" if changed else "unchanged"


def upsert_interaction(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    kind = clean_string(record.get("kind"), required=True, field="kind")
    if kind in ("comment", "reply"):
        return upsert_comment(connection, record, seen_at, first_seen)
    if kind in LIVE_KINDS:
        return insert_live_event(connection, record, seen_at, first_seen)
    if kind in ("private_message", "direct_message"):
        return upsert_message_record(connection, record, seen_at, first_seen)
    if kind in DM_STAGING_KINDS:
        raise ValueError(f"{kind} 是私信识别的中间结果，不进库；只交整理好的 private_conversation")
    raise ValueError(f"interaction kind 只能是 comment、reply、private_message、direct_message、{'、'.join(LIVE_KINDS)}：{kind}")


def _link_comment_children(
    connection: sqlite3.Connection, account: int, post: int | None, parent_id: int, root_id: int, external_id: str | None
) -> None:
    if not external_id:
        return
    kids = [
        r["id"]
        for r in connection.execute(
            "SELECT id FROM comments WHERE account_id = ? AND post_id IS ? AND parent_external_id = ? AND parent_id IS NULL",
            (account, post, external_id),
        ).fetchall()
    ]
    if not kids:
        return
    placeholders = ",".join("?" * len(kids))
    connection.execute(
        f"UPDATE comments SET parent_id = ?, root_id = ? WHERE id IN ({placeholders})",
        (parent_id, root_id, *kids),
    )
    connection.execute(
        f"UPDATE comments SET root_id = ? WHERE root_id IN ({placeholders})",
        (root_id, *kids),
    )


def upsert_comment(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    # 评论挂在 root_external_id（没有就 parent_external_id）那条帖子下；parent_external_id 不是帖子就是回的那条评论
    source, account = record_account(connection, record, seen_at)
    occurred_at, precision = parse_timestamp(record.get("occurred_at"), clean_string(record.get("timezone")))
    dedupe_key = make_dedupe_key(record, occurred_at)
    root = clean_string(record.get("root_external_id"))
    parent = clean_string(record.get("parent_external_id"))
    post_ext = root or parent
    post = ensure_post(connection, account, post_ext, seen_at) if post_ext else None
    parent_ext = parent if parent and parent != post_ext else None
    author_ext, author_name = author_fields(record)
    author = person_id(connection, source, author_ext, author_name, seen_at)
    metrics = dict(record.get("metrics") or {}) if isinstance(record.get("metrics"), dict) else {}
    like = metrics.pop("like_count", None)
    replies = metrics.pop("reply_count", None)
    metadata = dict(record.get("metadata") or {}) if isinstance(record.get("metadata"), dict) else {}
    if record.get("kind") == "reply":
        metadata["kind"] = "reply"
    if metrics:
        metadata["metrics"] = metrics
    if record.get("raw") is not None:
        metadata["raw"] = record.get("raw")
    values = {
        "post_id": post,
        "external_id": clean_string(record.get("external_id")),
        "parent_external_id": parent_ext,
        "author_id": author,
        "body": clean_string(record.get("body")),
        "occurred_at": occurred_at,
        "occurred_precision": precision,
        "url": clean_string(record.get("url")),
        "like_count": int(like) if isinstance(like, (int, float)) else None,
        "reply_count": int(replies) if isinstance(replies, (int, float)) else None,
        "metadata_json": json_text(metadata) if metadata else None,
    }
    existing = connection.execute(
        "SELECT * FROM comments WHERE account_id = ? AND dedupe_key = ?", (account, dedupe_key)
    ).fetchone()
    if existing is None:
        parent_id = root_id = None
        if parent_ext:
            hit = connection.execute(
                "SELECT id, root_id FROM comments WHERE account_id = ? AND external_id = ?", (account, parent_ext)
            ).fetchone()
            if hit:
                parent_id, root_id = hit["id"], hit["root_id"] or hit["id"]
        new_id = connection.execute(
            "INSERT INTO comments(account_id, dedupe_key, post_id, external_id, parent_external_id, author_id, body, occurred_at, occurred_precision, "
            "url, like_count, reply_count, metadata_json, parent_id, root_id, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (account, dedupe_key, *values.values(), parent_id, root_id, first_seen or seen_at, seen_at),
        ).lastrowid
        # 先进库、在等这条当上级的回复，现在接上（连同下面已挂着的孙回复一并改 root_id）
        _link_comment_children(connection, account, post, new_id, root_id or new_id, values["external_id"])
        return "new"
    if values["occurred_at"] is None and existing["occurred_at"] is not None:
        values["occurred_precision"] = existing["occurred_precision"]
    changed = any(v is not None and v != existing[k] for k, v in values.items())
    connection.execute(
        "UPDATE comments SET post_id = COALESCE(?, post_id), external_id = COALESCE(?, external_id), parent_external_id = COALESCE(?, parent_external_id), "
        "author_id = COALESCE(?, author_id), body = COALESCE(?, body), occurred_at = COALESCE(?, occurred_at), occurred_precision = ?, "
        "url = COALESCE(?, url), like_count = COALESCE(?, like_count), reply_count = COALESCE(?, reply_count), "
        "metadata_json = COALESCE(?, metadata_json), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (*values.values(), seen_at, existing["id"]),
    )
    eff_root_id = existing["root_id"] or existing["id"]
    eff_parent_ext = values["parent_external_id"] or existing["parent_external_id"]
    if existing["parent_id"] is None and eff_parent_ext:
        hit = connection.execute(
            "SELECT id, root_id FROM comments WHERE account_id = ? AND external_id = ?", (account, eff_parent_ext)
        ).fetchone()
        if hit:
            new_parent_id, new_root_id = hit["id"], hit["root_id"] or hit["id"]
            connection.execute(
                "UPDATE comments SET parent_id = ?, root_id = ? WHERE id = ?",
                (new_parent_id, new_root_id, existing["id"]),
            )
            connection.execute(
                "UPDATE comments SET root_id = ? WHERE root_id = ?",
                (new_root_id, existing["id"]),
            )
            eff_root_id = new_root_id
            changed = True
    eff_post = values["post_id"] if values["post_id"] is not None else existing["post_id"]
    eff_ext = values["external_id"] or existing["external_id"]
    if existing["external_id"] is None and eff_ext:
        _link_comment_children(connection, account, eff_post, existing["id"], eff_root_id, eff_ext)
    return "updated" if changed else "unchanged"


def insert_live_event(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    source = clean_string(record.get("source"), required=True, field="source")
    kind = LIVE_KINDS[clean_string(record.get("kind"))]
    occurred_at, _ = parse_timestamp(record.get("occurred_at"), clean_string(record.get("timezone")))
    key = f"{kind}:{source}:{make_dedupe_key(record, occurred_at)}"
    if connection.execute("SELECT 1 FROM live_events WHERE dedupe_key = ?", (key,)).fetchone():
        return "unchanged"
    live_ext = clean_string(record.get("parent_external_id")) or clean_string(record.get("root_external_id"))
    live = ensure_live(connection, live_ext, seen_at) if live_ext else None
    author_ext, author_name = author_fields(record)
    author = None if kind == "host" else person_id(connection, source, author_ext, author_name, seen_at)
    metrics = record.get("metrics") if isinstance(record.get("metrics"), dict) else {}
    count = metrics.get("count")
    value = metrics.get("value")
    connection.execute(
        "INSERT INTO live_events(live_id, kind, platform, author_id, body, occurred_at, count, value, dedupe_key, first_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        (live, kind, source, author, clean_string(record.get("body")), occurred_at,
         int(count) if isinstance(count, (int, float)) else None, float(value) if isinstance(value, (int, float)) else None, key, first_seen or seen_at),
    )
    return "new"


def upsert_message_record(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    # 一条一条交的私信（人工核对过的）：parent_external_id 是会话；没有就按联系人昵称归到一个会话
    source, account = record_account(connection, record, seen_at)
    author_ext, author_name = author_fields(record)
    meta = dict(record.get("metadata") or {}) if isinstance(record.get("metadata"), dict) else {}
    external = clean_string(record.get("parent_external_id")) or clean_string(record.get("root_external_id")) or f"contact:{author_name or author_ext or 'unknown'}"
    row = connection.execute("SELECT id FROM conversations WHERE account_id = ? AND external_id = ?", (account, external)).fetchone()
    if row:
        conversation = row["id"]
    else:
        conversation = connection.execute(
            "INSERT INTO conversations(account_id, external_id, person_id, title, review_status, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?,?)",
            (account, external, person_id(connection, source, author_ext, author_name, seen_at) if author_ext else None,
             author_name, "verified", first_seen or seen_at, seen_at),
        ).lastrowid
    occurred_at, precision = parse_timestamp(record.get("occurred_at"), clean_string(record.get("timezone")))
    direction = "out" if meta.pop("direction", None) in ("out", "outgoing") else "in"
    label = meta.pop("time_label", None) or meta.pop("time_display", None) or meta.pop("display_time", None)
    review = meta.pop("review_status", None) or "verified"
    for k in ("evidence_path", "screenshot_path", "screenshot_sha256", "evidence"):
        meta.pop(k, None)
    return put_message(connection, conversation, {
        "external_id": clean_string(record.get("external_id")) or make_dedupe_key(record, occurred_at),
        "direction": direction,
        "sender_id": person_id(connection, source, author_ext, author_name, seen_at) if author_ext else None,
        "body": clean_string(record.get("body")),
        "kind": "text",
        "occurred_at": occurred_at,
        "occurred_precision": precision,
        "time_label": clean_string(label),
        "review_status": review,
        "metadata": {**meta, "record_kind": record.get("kind")} if record.get("kind") != "private_message" else (meta or None),
    }, seen_at, first_seen)


def upsert_metric(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    _, account = record_account(connection, record, seen_at)
    subject_kind = clean_string(record.get("subject_kind"), required=True, field="subject_kind")
    subject_id = clean_string(record.get("subject_external_id"), required=True, field="subject_external_id")
    metric_name = clean_string(record.get("metric_name"), required=True, field="metric_name")
    if isinstance(record.get("value"), bool) or not isinstance(record.get("value"), (int, float)):
        raise ValueError("metric value must be a number")
    value = float(record["value"])
    if not math.isfinite(value):
        raise ValueError("metric value must be finite")
    observed_at, _ = parse_timestamp(record.get("observed_at"), clean_string(record.get("timezone")))
    observed_at = observed_at or seen_at
    latest = connection.execute(
        "SELECT * FROM metrics WHERE account_id = ? AND subject_kind = ? AND subject_id = ? AND name = ? "
        "ORDER BY first_observed_at DESC, id DESC LIMIT 1",
        (account, subject_kind, subject_id, metric_name),
    ).fetchone()
    raw = json_text(record.get("raw"))
    existing_same = connection.execute(
        "SELECT * FROM metrics WHERE account_id = ? AND subject_kind = ? AND subject_id = ? AND name = ? "
        "AND first_observed_at <= ? AND last_observed_at >= ? ORDER BY first_observed_at DESC, id DESC LIMIT 1",
        (account, subject_kind, subject_id, metric_name, observed_at, observed_at),
    ).fetchone()
    if existing_same is not None and float(existing_same["value"]) == value:
        if raw is not None and existing_same["raw_json"] is None:
            connection.execute("UPDATE metrics SET raw_json = ? WHERE id = ?", (raw, existing_same["id"]))
        return "unchanged"
    if latest is not None and float(latest["value"]) == value:
        # 往回补的旧观测不把最后看到的时间往回拉
        connection.execute(
            "UPDATE metrics SET last_observed_at = MAX(last_observed_at, ?), raw_json = COALESCE(?, raw_json) WHERE id = ?",
            (observed_at, raw, latest["id"]),
        )
        return "unchanged"
    connection.execute(
        "INSERT INTO metrics(account_id, subject_kind, subject_id, name, value, first_observed_at, last_observed_at, raw_json, created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (account, subject_kind, subject_id, metric_name, value, observed_at, observed_at, raw, seen_at),
    )
    return "new" if latest is None else "updated"


def not_in(column: str, values: Any) -> str:
    return f" AND {column} NOT IN ({','.join('?' * len(values))})" if values else ""


def replace_video_groups(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 同一个视频在各平台的对照（自媒体认出来的）：一条记录是全部的组，整套换掉。
    # 每组是一支作品：组里已经有帖子挂在某支作品下就沿用那支（有项目名的优先），否则按组号找，再没有就新建
    wanted: dict[str, list[int]] = {}
    for group in record.get("groups") or []:
        group_key = clean_string(group.get("group_id"), required=True, field="group_id")
        members = []
        for member in group.get("members") or []:
            source = clean_string(member.get("source"), required=True, field="source")
            external_id = clean_string(member.get("external_id"), required=True, field="external_id")
            account = account_id(connection, source, clean_string(record.get("account_key")), seen_at)
            members.append(ensure_post(connection, account, external_id, seen_at))
        if members:
            wanted[group_key] = members
    old = {
        r["id"]: r["group_key"]
        for r in connection.execute("SELECT p.id, w.group_key FROM posts p JOIN works w ON w.id = p.work_id WHERE w.group_key IS NOT NULL")
    }
    new = {post: key for key, members in wanted.items() for post in members}
    if old == new:
        return "unchanged"
    keep: set[int] = set()
    for key, members in wanted.items():
        marks = ",".join("?" * len(members))
        hit = connection.execute(
            f"SELECT w.id FROM posts p JOIN works w ON w.id = p.work_id WHERE p.id IN ({marks}){not_in('w.id', keep)} "
            "ORDER BY w.name IS NULL, w.id LIMIT 1",
            (*members, *keep),
        ).fetchone()
        work = hit["id"] if hit else None
        if work is None:
            row = connection.execute("SELECT id FROM works WHERE group_key = ?", (key,)).fetchone()
            work = row["id"] if row and row["id"] not in keep else None
        connection.execute("UPDATE works SET group_key = NULL WHERE group_key = ? AND id IS NOT ?", (key, work))
        if work is None:
            work = connection.execute(
                "INSERT INTO works(group_key, status, created_at, updated_at) VALUES(?, 'published', ?, ?)", (key, seen_at, seen_at)
            ).lastrowid
        else:
            connection.execute("UPDATE works SET group_key = ?, updated_at = ? WHERE id = ?", (key, seen_at, work))
        keep.add(work)
        connection.execute(f"UPDATE posts SET work_id = ? WHERE id IN ({marks})", (work, *members))
    grouped = list(new)
    connection.execute(f"UPDATE posts SET work_id = NULL WHERE work_id IS NOT NULL{not_in('id', grouped)}", grouped)
    connection.execute(f"UPDATE works SET group_key = NULL WHERE group_key IS NOT NULL{not_in('id', keep)}", list(keep))
    # 没有项目名、没有帖子、没有记录的作品是空壳，删掉
    connection.execute(
        "DELETE FROM works WHERE name IS NULL AND group_key IS NULL AND NOT EXISTS (SELECT 1 FROM posts WHERE work_id = works.id) "
        "AND NOT EXISTS (SELECT 1 FROM work_log WHERE work_id = works.id)"
    )
    return "updated" if old else "new"


def upsert_state(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 应用自己的状态（一个命名空间下按 key 存一份 JSON），整份换掉
    namespace = clean_string(record.get("namespace"), required=True, field="namespace")
    key = clean_string(record.get("key"), required=True, field="key")
    value = json.dumps(record.get("value"), ensure_ascii=False, sort_keys=True)
    row = connection.execute(
        "SELECT value_json FROM app_state WHERE namespace = ? AND key = ?", (namespace, key)
    ).fetchone()
    if row and row["value_json"] == value:
        return "unchanged"
    connection.execute(
        "INSERT INTO app_state(namespace, key, value_json, updated_at) VALUES(?, ?, ?, ?) "
        "ON CONFLICT(namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        (namespace, key, value, seen_at),
    )
    return "updated" if row else "new"


LOG_DAYS = 14


def insert_log(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 一行程序日志（自媒体服务、终端服务的输出）；只留最近 LOG_DAYS 天
    source = clean_string(record.get("source"), required=True, field="source")
    level = "error" if record.get("level") == "error" else "info"
    message = str(record.get("message") or "")[:4000]
    logged_at, _ = parse_timestamp(record.get("logged_at"))
    connection.execute(
        "INSERT INTO app_logs(source, level, message, logged_at) VALUES(?, ?, ?, ?)",
        (source, level, message, logged_at or seen_at),
    )
    return "new"


def prune_logs(connection: sqlite3.Connection) -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=LOG_DAYS)).strftime("%Y-%m-%dT%H:%M:%S")
    connection.execute("DELETE FROM app_logs WHERE logged_at < ?", (cutoff,))


PROJECT_STATUSES = ("editing", "scheduled", "publishing", "published")


def upsert_project(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 一个视频项目的现状（自媒体剪辑清单算出来的）：editing 正在剪，scheduled 定了时间还没发，published 已发布；存在 works 里，按项目名认
    name = clean_string(record.get("name"), required=True, field="name")
    status = clean_string(record.get("status"), required=True, field="status")
    if status not in PROJECT_STATUSES:
        raise ValueError(f"status must be one of {', '.join(PROJECT_STATUSES)}")
    title = clean_string(record.get("title"))
    local = 1 if record.get("local") else 0
    scheduled_at, _ = parse_timestamp(record.get("scheduled_at"))
    metadata = json_text(record.get("metadata")) if record.get("metadata") else None
    created_at, _ = parse_timestamp(record.get("created_at"))
    row = connection.execute(
        "SELECT id, title, status, local, scheduled_at, metadata_json FROM works WHERE name = ?", (name,)
    ).fetchone()
    if row and (row["title"], row["status"], row["local"], row["scheduled_at"], row["metadata_json"]) == (title, status, local, scheduled_at, metadata):
        return "unchanged"
    if row:
        connection.execute(
            "UPDATE works SET title = ?, status = ?, local = ?, scheduled_at = ?, metadata_json = ?, updated_at = ? WHERE id = ?",
            (title, status, local, scheduled_at, metadata, seen_at, row["id"]),
        )
        return "updated"
    connection.execute(
        "INSERT INTO works(name, title, status, local, scheduled_at, metadata_json, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
        (name, title, status, local, scheduled_at, metadata, created_at or seen_at, seen_at),
    )
    return "new"


def insert_video_record(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 一条记录：project 是 videos/ 下的项目名（游戏用游戏名，应用用应用名），kind 是 publish（发布）、backup（备份）、
    # cleanup（清理本地）——这三种记在作品的 work_log；release（发版）、migration（搬目录、改结构）记在 app_records。
    # target 是平台或目的地（douyin、drive、local、android……），status 是那一刻的状态，其余放 data
    project = clean_string(record.get("project"), required=True, field="project")
    kind = clean_string(record.get("kind"), required=True, field="kind")
    if kind not in VIDEO_RECORD_KINDS:
        raise ValueError(f"kind must be one of {', '.join(VIDEO_RECORD_KINDS)}")
    target = clean_string(record.get("target")) or ""
    status = clean_string(record.get("status"))
    title = clean_string(record.get("title"))
    url = clean_string(record.get("url"))
    scheduled_at, _ = parse_timestamp(record.get("scheduled_at"))
    message = clean_string(record.get("message"))
    data = json_text(record.get("data")) if record.get("data") not in (None, {}, []) else None
    recorded_at, _ = parse_timestamp(record.get("recorded_at"))
    recorded_at = recorded_at or seen_at
    values = (project, kind, target, status, title, url, scheduled_at, message, data, recorded_at)
    key = hashlib.sha256("\x1f".join("" if v is None else str(v) for v in values).encode("utf-8")).hexdigest()
    return put_record(connection, values, key, seen_at)


def put_record(connection: sqlite3.Connection, values: tuple, key: str, seen_at: str) -> str:
    project, kind, target, status, title, url, scheduled_at, message, data, recorded_at = values
    if kind in APP_RECORD_KINDS:
        if connection.execute("SELECT 1 FROM app_records WHERE dedupe_key = ?", (key,)).fetchone():
            return "unchanged"
        connection.execute(
            "INSERT INTO app_records(name, kind, target, status, title, url, message, data_json, recorded_at, dedupe_key) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (project, kind, target, status, title, url, message, data, recorded_at, key),
        )
        return "new"
    if connection.execute("SELECT 1 FROM work_log WHERE dedupe_key = ?", (key,)).fetchone():
        return "unchanged"
    connection.execute(
        "INSERT INTO work_log(work_id, kind, target, status, title, url, scheduled_at, message, data_json, recorded_at, dedupe_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (ensure_work(connection, project, seen_at), kind, target, status, title, url, scheduled_at, message, data, recorded_at, key),
    )
    return "new"


def insert_platform_read(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    # 一次读平台后台的结果（不含视频；视频和读数另走 content / metric）
    _, account = record_account(connection, record, seen_at)
    read_at, _ = parse_timestamp(record.get("read_at"))
    if not read_at:
        raise ValueError("read_at is required")
    data = sanitize(record.get("data") or {})
    login = data.get("login")
    if connection.execute("SELECT 1 FROM platform_reads WHERE account_id = ? AND read_at = ?", (account, read_at)).fetchone():
        return "unchanged"
    connection.execute(
        "INSERT INTO platform_reads(account_id, read_at, fans, login, error, via, period, video_count, data_json) VALUES(?,?,?,?,?,?,?,?,?)",
        (
            account, read_at,
            data.get("fans") if isinstance(data.get("fans"), (int, float)) else None,
            None if login is None else int(bool(login)),
            clean_string(data.get("error")) if data.get("error") else None,
            clean_string(data.get("via")) if data.get("via") else None,
            clean_string(data.get("period")) if data.get("period") else None,
            data.get("videoCount") if isinstance(data.get("videoCount"), int) else None,
            json_text(data),
        ),
    )
    return "new"


def migrate_v1(connection: sqlite3.Connection) -> None:
    # 第 1 版（contents / interactions 两张大杂烩）搬到第 2 版；搬完逐表对行数，对不上整个回滚
    q = lambda sql, *a: connection.execute(sql, a).fetchall()  # noqa: E731
    one = lambda sql, *a: connection.execute(sql, a).fetchone()[0]  # noqa: E731
    now = utc_now()
    sources = q(
        "SELECT source, account_key, count(*) n FROM ("
        " SELECT source, account_key FROM contents UNION ALL SELECT source, account_key FROM interactions"
        " UNION ALL SELECT source, account_key FROM metric_snapshots UNION ALL SELECT source, account_key FROM v1_platform_reads"
        " UNION ALL SELECT source, account_key FROM v1_crawl_checkpoints) WHERE source != ? GROUP BY 1, 2 ORDER BY 1, (account_key = 'me'), n DESC",
        HOME,
    )
    for r in sources:
        account_id(connection, r["source"], r["account_key"], now)
    acct = {r["platform"]: r["id"] for r in q("SELECT platform, id FROM accounts")}

    for r in q("SELECT * FROM projects ORDER BY created_at, name"):
        connection.execute(
            "INSERT INTO works(name, title, status, local, scheduled_at, metadata_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (r["name"], r["title"], r["status"], r["local"], r["scheduled_at"], r["metadata_json"], r["created_at"], r["updated_at"]),
        )

    post_kinds = "kind NOT LIKE 'private%' AND kind != 'live'"
    for r in q(f"SELECT * FROM contents WHERE {post_kinds} ORDER BY id"):
        upsert_post(connection, {
            "source": r["source"], "account_key": r["account_key"], "kind": r["kind"], "external_id": r["external_id"],
            "title": r["title"], "body": r["body"], "published_at": r["published_at"], "url": r["url"],
            "metadata": loads(r["metadata_json"]) or None, "raw": json.loads(r["raw_json"]) if r["raw_json"] else None,
        }, r["last_seen_at"], r["first_seen_at"])
    for r in q("SELECT * FROM contents WHERE kind = 'live' ORDER BY id"):
        upsert_live(connection, {"external_id": r["external_id"], "title": r["title"], "published_at": r["published_at"], "metadata": loads(r["metadata_json"])}, r["last_seen_at"], r["first_seen_at"])

    groups: dict[str, list[dict[str, str]]] = {}
    for r in q("SELECT * FROM video_groups ORDER BY rowid"):
        groups.setdefault(r["group_id"], []).append({"source": r["source"], "external_id": r["external_id"]})
    if groups:
        replace_video_groups(connection, {"groups": [{"group_id": k, "members": v} for k, v in groups.items()]}, now)

    for r in q("SELECT * FROM video_records ORDER BY id"):
        put_record(connection, (r["project"], r["kind"], r["target"], r["status"], r["title"], r["url"], r["scheduled_at"], r["message"], r["data_json"], r["recorded_at"]), r["dedupe_key"], r["recorded_at"])

    # 项目和对照组是同一支作品：项目标题或它发布记录里的标题，正好等于某一组里帖子的标题（只认一组）就并起来
    merged = 0
    for w in q("SELECT id, title FROM works WHERE name IS NOT NULL AND group_key IS NULL"):
        titles = {t for (t,) in connection.execute("SELECT title FROM work_log WHERE work_id = ? AND kind = 'publish' AND title IS NOT NULL", (w["id"],))}
        if w["title"]:
            titles.add(w["title"])
        if not titles:
            continue
        marks = ",".join("?" * len(titles))
        hits = [r["work_id"] for r in q(
            f"SELECT DISTINCT p.work_id FROM posts p JOIN works g ON g.id = p.work_id WHERE g.name IS NULL AND g.group_key IS NOT NULL AND p.title IN ({marks})", *titles
        )]
        if len(hits) == 1:
            key = one("SELECT group_key FROM works WHERE id = ?", hits[0])
            connection.execute("UPDATE posts SET work_id = ? WHERE work_id = ?", (w["id"], hits[0]))
            connection.execute("DELETE FROM works WHERE id = ?", (hits[0],))
            connection.execute("UPDATE works SET group_key = ? WHERE id = ?", (key, w["id"]))
            merged += 1

    for r in q("SELECT * FROM interactions WHERE kind IN ('comment', 'reply', 'live_chat', 'live_gift', 'live_host') ORDER BY id"):
        upsert_interaction(connection, {
            "source": r["source"], "account_key": r["account_key"], "kind": r["kind"], "external_id": r["external_id"],
            "parent_external_id": r["parent_external_id"], "root_external_id": r["root_external_id"], "body": r["body"],
            "occurred_at": r["occurred_at"], "url": r["url"],
            "author": {"external_id": r["author_external_id"], "display_name": r["author_display_name"]},
            "metrics": loads(r["metrics_json"]) or None, "metadata": loads(r["metadata_json"]) or None,
            "raw": json.loads(r["raw_json"]) if r["raw_json"] else None,
        }, r["last_seen_at"], r["first_seen_at"])

    # 私信：整理好的会话连同消息搬过来；截图识别的整屏原文按截图挂到会话上（截图不留，这是兜底的原文）
    evidence: dict[str, list[str]] = {}
    for r in q("SELECT parent_external_id p, body FROM contents WHERE kind = 'private_message_evidence' AND body IS NOT NULL ORDER BY id"):
        evidence.setdefault(r["p"], []).append(r["body"])
    for r in q("SELECT * FROM contents WHERE kind = 'private_conversation' ORDER BY id"):
        meta = loads(r["metadata_json"])
        ocr = "\n\n".join(t for g in meta.get("capture_group_ids") or [] for t in evidence.get(g, []))
        upsert_conversation(connection, {
            "source": r["source"], "account_key": r["account_key"], "external_id": r["external_id"], "title": r["title"],
            "body": r["body"], "metadata": meta, "ocr_text": ocr or None,
        }, r["last_seen_at"], r["first_seen_at"])
    # 人工核对过的私信：跟自动识别出来的某一句一字不差就把那一句标成核对过，否则单独记
    matched = 0
    for r in q("SELECT * FROM interactions WHERE kind IN ('private_message', 'direct_message') ORDER BY id"):
        hits = q(
            "SELECT m.id, m.metadata_json FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.account_id = ? AND m.body = ?",
            acct[r["source"]], r["body"],
        )
        if len(hits) == 1:
            meta = loads(r["metadata_json"])
            for k in ("evidence_path", "screenshot_path", "screenshot_sha256"):
                meta.pop(k, None)
            label = meta.pop("time_label", None) or meta.pop("time_display", None) or meta.pop("display_time", None)
            connection.execute(
                "UPDATE messages SET review_status = 'verified', time_label = COALESCE(time_label, ?), metadata_json = ? WHERE id = ?",
                (label, json_text({**loads(hits[0]["metadata_json"]), "verified": meta}), hits[0]["id"]),
            )
            matched += 1
            continue
        upsert_message_record(connection, {
            "source": r["source"], "account_key": r["account_key"], "kind": r["kind"], "external_id": r["external_id"],
            "parent_external_id": r["parent_external_id"], "body": r["body"], "occurred_at": r["occurred_at"],
            "author": {"external_id": r["author_external_id"], "display_name": r["author_display_name"]},
            "metadata": loads(r["metadata_json"]),
        }, r["last_seen_at"], r["first_seen_at"])

    for r in q("SELECT * FROM metric_snapshots ORDER BY id"):
        connection.execute(
            "INSERT INTO metrics(account_id, subject_kind, subject_id, name, value, first_observed_at, last_observed_at, raw_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (acct[r["source"]], r["subject_kind"], r["subject_external_id"], r["metric_name"], r["value"], r["first_observed_at"], r["last_observed_at"], r["raw_json"], r["created_at"]),
        )
    for r in q("SELECT * FROM v1_platform_reads"):
        connection.execute(
            "INSERT OR IGNORE INTO platform_reads(account_id, read_at, fans, login, error, via, period, video_count, data_json) VALUES(?,?,?,?,?,?,?,?,?)",
            (acct[r["source"]], r["read_at"], r["fans"], r["login"], r["error"], r["via"], r["period"], r["video_count"], r["data_json"]),
        )
    for r in q("SELECT * FROM v1_crawl_checkpoints ORDER BY updated_at"):
        connection.execute(
            "INSERT OR REPLACE INTO crawl_checkpoints(account_id, stream, cursor, high_watermark, etag, metadata_json, updated_at) VALUES(?,?,?,?,?,?,?)",
            (acct[r["source"]], r["stream"], r["cursor"], r["high_watermark"], r["etag"], r["metadata_json"], r["updated_at"]),
        )

    checks = {
        "posts": (one("SELECT count(*) FROM posts WHERE kind != 'unknown'"), one(f"SELECT count(*) FROM (SELECT DISTINCT source, external_id FROM contents WHERE {post_kinds})")),
        "lives": (one("SELECT count(*) FROM lives WHERE started_at IS NOT NULL OR title IS NOT NULL"), one("SELECT count(*) FROM contents WHERE kind = 'live'")),
        "comments": (one("SELECT count(*) FROM comments"), one("SELECT count(*) FROM (SELECT DISTINCT source, dedupe_key FROM interactions WHERE kind IN ('comment', 'reply'))")),
        "live_events": (one("SELECT count(*) FROM live_events"), one("SELECT count(*) FROM (SELECT DISTINCT kind, source, dedupe_key FROM interactions WHERE kind LIKE 'live_%')")),
        "messages": (one("SELECT count(*) FROM messages"), one(
            "SELECT coalesce(sum(json_array_length(json_extract(metadata_json, '$.messages'))), 0) FROM contents WHERE kind = 'private_conversation'"
        ) + one("SELECT count(*) FROM interactions WHERE kind IN ('private_message', 'direct_message')") - matched),
        "metrics": (one("SELECT count(*) FROM metrics"), one("SELECT count(*) FROM metric_snapshots")),
        "records": (one("SELECT (SELECT count(*) FROM work_log) + (SELECT count(*) FROM app_records)"), one("SELECT count(*) FROM video_records")),
        "platform_reads": (one("SELECT count(*) FROM platform_reads"), one("SELECT count(*) FROM (SELECT DISTINCT source, read_at FROM v1_platform_reads)")),
        "crawl_checkpoints": (one("SELECT count(*) FROM crawl_checkpoints"), one("SELECT count(*) FROM (SELECT DISTINCT source, stream FROM v1_crawl_checkpoints)")),
        "grouped_posts": (one("SELECT count(*) FROM posts WHERE work_id IS NOT NULL AND kind != 'unknown'") , one("SELECT count(*) FROM (SELECT DISTINCT source, external_id FROM video_groups)")),
    }
    bad = {k: v for k, v in checks.items() if v[0] != v[1]}
    if bad:
        raise RuntimeError(f"migration row counts differ (new, old): {bad}")
    summary = {k: v[0] for k, v in checks.items()}
    summary.update({
        "conversations": one("SELECT count(*) FROM conversations"),
        "verified_matched": matched,
        "works": one("SELECT count(*) FROM works"),
        "works_merged": merged,
        "accounts": len(acct),
        "people": one("SELECT count(*) FROM people"),
    })
    connection.execute(
        "INSERT INTO app_records(name, kind, target, status, message, data_json, recorded_at, dedupe_key) VALUES('自媒体数据库', 'migration', 'local', 'done', ?, ?, ?, ?)",
        ("schema 1 → 2：按作品、帖子、评论、私信、直播重新分表", json_text(summary), now, f"schema-v2-{now}"),
    )
    for view in ("video_group_contents", "media_dashboard_latest_metrics"):
        connection.execute(f"DROP VIEW IF EXISTS {view}")
    connection.execute("DROP TRIGGER IF EXISTS media_dashboard_no_observation_regression")
    for table in (*OLD_TABLES, "v1_platform_reads", "v1_crawl_checkpoints"):
        connection.execute(f"DROP TABLE IF EXISTS {table}")
    print(json.dumps({"migrated_to_schema": SCHEMA_VERSION, **summary}, ensure_ascii=False), file=sys.stderr)


def iter_jsonl(path: str) -> Iterable[tuple[int, dict[str, Any]]]:
    # 标准输入也按 UTF-8 读：Windows 上默认是系统代码页
    stream = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8") if path == "-" else open(path, "r", encoding="utf-8")
    try:
        for line_number, line in enumerate(stream, start=1):
            if not line.strip():
                continue
            try:
                value = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"line {line_number}: invalid JSON: {exc.msg}") from exc
            if not isinstance(value, dict):
                raise ValueError(f"line {line_number}: record must be a JSON object")
            yield line_number, value
    finally:
        if path != "-":
            stream.close()


def command_ingest(args: argparse.Namespace) -> int:
    db_path = resolve_db_path(args.db)
    connection = connect(db_path)
    counts = {"new": 0, "updated": 0, "unchanged": 0, "total": 0}
    try:
        connection.execute("BEGIN IMMEDIATE")
        logs = False
        for line_number, record in iter_jsonl(args.input):
            seen_at = utc_now()
            try:
                record_type = clean_string(
                    record.get("record_type"), required=True, field="record_type"
                )
                if record_type == "content":
                    result = upsert_content(connection, record, seen_at)
                elif record_type == "interaction":
                    result = upsert_interaction(connection, record, seen_at)
                elif record_type == "metric":
                    result = upsert_metric(connection, record, seen_at)
                elif record_type == "state":
                    result = upsert_state(connection, record, seen_at)
                elif record_type == "platform_read":
                    result = insert_platform_read(connection, record, seen_at)
                elif record_type == "video_groups":
                    result = replace_video_groups(connection, record, seen_at)
                elif record_type == "project":
                    result = upsert_project(connection, record, seen_at)
                elif record_type == "video_record":
                    result = insert_video_record(connection, record, seen_at)
                elif record_type == "log":
                    result = insert_log(connection, record, seen_at)
                    logs = True
                else:
                    raise ValueError(f"unknown record_type: {record_type}")
            except ValueError as exc:
                raise ValueError(f"line {line_number}: {exc}") from exc
            counts[result] += 1
            counts["total"] += 1
        if logs:
            prune_logs(connection)
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    print(json.dumps({"database": str(db_path), **counts}, ensure_ascii=False))
    return 0


def author_key(source: str, account: str, external_id: str | None, display_name: str | None) -> str | None:
    identity = external_id or display_name
    if not identity:
        return None
    return hashlib.sha256(f"{source}\x1f{account}\x1f{identity}".encode("utf-8")).hexdigest()[:16]


def write_rows(rows: list[dict[str, Any]], output_format: str) -> None:
    if output_format == "json":
        print(json.dumps(rows, ensure_ascii=False, indent=2))
    elif output_format == "jsonl":
        for row in rows:
            print(json.dumps(row, ensure_ascii=False, separators=(",", ":")))
    else:
        if not rows:
            return
        columns = list(rows[0])
        print("\t".join(columns))
        for row in rows:
            print("\t".join("" if row.get(key) is None else str(row.get(key)) for key in columns))


def since_timestamp(days: int, since: str | None) -> str:
    if since:
        parsed, _ = parse_timestamp(since)
        if parsed is None:
            raise ValueError("since cannot be empty")
        return parsed
    if days < 0:
        raise ValueError("days must be zero or greater")
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat().replace("+00:00", "Z")


def add_filters(sql: str, params: list[Any], args: argparse.Namespace, *, time_column: str, platform_column: str = "a.platform") -> tuple[str, list[Any]]:
    sql += f" WHERE {time_column} >= ?"
    params.append(since_timestamp(args.days, args.since))
    if args.source:
        sql += f" AND {platform_column} = ?"
        params.append(args.source)
    return sql, params


def command_recent(args: argparse.Namespace) -> int:
    # 最近的评论和私信（直播弹幕在 live_events，不在这里）；kind 用 comment、reply、private_message
    connection = connect(resolve_db_path(args.db), readonly=True)
    parts, params = [], []
    if args.kind in (None, "comment", "reply"):
        sql = (
            "SELECT a.platform source, a.handle account_key, CASE WHEN json_extract(c.metadata_json, '$.kind') = 'reply' OR c.parent_id IS NOT NULL "
            "THEN 'reply' ELSE 'comment' END kind, p.external_id post_external_id, c.parent_external_id, c.external_id, c.body, c.occurred_at, "
            "c.occurred_precision, c.url, u.external_id author_external_id, u.name author_display_name, c.like_count, c.reply_count, c.metadata_json, c.id "
            "FROM comments c JOIN accounts a ON a.id = c.account_id LEFT JOIN posts p ON p.id = c.post_id LEFT JOIN people u ON u.id = c.author_id"
        )
        sql, params = add_filters(sql, params, args, time_column="c.occurred_at")
        parts.append(sql)
    if args.kind in (None, "private_message"):
        sql = (
            "SELECT a.platform source, a.handle account_key, 'private_message' kind, NULL post_external_id, v.external_id parent_external_id, m.external_id, "
            "m.body, m.occurred_at, m.occurred_precision, NULL url, u.external_id author_external_id, CASE WHEN m.direction = 'out' THEN 'me' ELSE v.title END author_display_name, "
            "NULL like_count, NULL reply_count, m.metadata_json, m.id FROM messages m JOIN conversations v ON v.id = m.conversation_id "
            "JOIN accounts a ON a.id = v.account_id LEFT JOIN people u ON u.id = m.sender_id"
        )
        sql, params = add_filters(sql, params, args, time_column="m.occurred_at")
        parts.append(sql)
    if not parts:
        raise ValueError("kind must be comment, reply or private_message")
    sql = f"SELECT * FROM ({' UNION ALL '.join(parts)})"
    if args.kind in ("comment", "reply"):
        sql += " WHERE kind = ?"
        params.append(args.kind)
    sql += " ORDER BY occurred_at DESC, id DESC"
    if args.limit:
        sql += " LIMIT ?"
        params.append(args.limit)
    records: list[dict[str, Any]] = []
    for row in connection.execute(sql, params):
        metrics = {k: row[k] for k in ("like_count", "reply_count") if row[k] is not None}
        item = {
            "source": row["source"],
            "account_key": row["account_key"],
            "kind": row["kind"],
            "parent_external_id": row["parent_external_id"] or row["post_external_id"],
            "root_external_id": row["post_external_id"],
            "body": row["body"],
            "occurred_at": row["occurred_at"],
            "occurred_precision": row["occurred_precision"],
            "url": row["url"],
            "author_key": author_key(row["source"], row["account_key"], row["author_external_id"], row["author_display_name"]),
            "metrics": metrics or None,
        }
        if args.include_private:
            item.update({
                "external_id": row["external_id"],
                "author_external_id": row["author_external_id"],
                "author_display_name": row["author_display_name"],
                "metadata": loads(row["metadata_json"]) or None,
            })
        records.append(item)
    connection.close()
    write_rows(records, args.format)
    return 0


def command_metrics(args: argparse.Namespace) -> int:
    connection = connect(resolve_db_path(args.db), readonly=True)
    sql = "SELECT m.*, a.platform, a.handle FROM metrics m JOIN accounts a ON a.id = m.account_id"
    sql, params = add_filters(sql, [], args, time_column="m.last_observed_at")
    if args.metric_name:
        sql += " AND m.name = ?"
        params.append(args.metric_name)
    sql += " ORDER BY m.last_observed_at DESC, m.id DESC"
    if args.limit:
        sql += " LIMIT ?"
        params.append(args.limit)
    safe_detail_keys = (
        "label", "unit", "cohort", "period", "period_start", "period_end", "sample_size", "partial", "top_n",
        "platform_bucket", "region_level", "observed_time_inferred",
    )
    records = []
    for row in connection.execute(sql, params):
        item = {
            "source": row["platform"],
            "account_key": row["handle"],
            "subject_kind": row["subject_kind"],
            "subject_external_id": row["subject_id"],
            "metric_name": row["name"],
            "value": row["value"],
            "first_observed_at": row["first_observed_at"],
            "last_observed_at": row["last_observed_at"],
        }
        raw = loads(row["raw_json"])
        details = {key: raw[key] for key in safe_detail_keys if key in raw}
        if details:
            item["details"] = details
        records.append(item)
    connection.close()
    write_rows(records, args.format)
    return 0


def checkpoint_row(connection: sqlite3.Connection, source: str, stream: str) -> sqlite3.Row | None:
    return connection.execute(
        "SELECT a.platform, a.handle, k.* FROM crawl_checkpoints k JOIN accounts a ON a.id = k.account_id WHERE a.platform = ? AND k.stream = ?",
        (source, stream),
    ).fetchone()


def command_checkpoint_get(args: argparse.Namespace) -> int:
    db_path = resolve_db_path(args.db)
    if not db_path.exists():
        print("null")
        return 0
    connection = connect(db_path, readonly=True)
    row = checkpoint_row(connection, args.source, args.stream)
    connection.close()
    if row is None:
        print("null")
        return 0
    print(json.dumps({
        "source": row["platform"],
        "account_key": row["handle"],
        "stream": row["stream"],
        "cursor": row["cursor"],
        "high_watermark": row["high_watermark"],
        "etag": row["etag"],
        "metadata": loads(row["metadata_json"]) or None,
        "updated_at": row["updated_at"],
    }, ensure_ascii=False))
    return 0


def command_checkpoint_set(args: argparse.Namespace) -> int:
    connection = connect(resolve_db_path(args.db))
    high_watermark, _ = parse_timestamp(args.high_watermark) if args.high_watermark else (None, "unknown")
    metadata = json.loads(args.metadata) if args.metadata else None
    if metadata is not None and not isinstance(metadata, dict):
        connection.close()
        raise ValueError("checkpoint metadata must be a JSON object")
    connection.execute("BEGIN IMMEDIATE")
    account = account_id(connection, args.source, args.account_key, utc_now())
    existing = connection.execute(
        "SELECT high_watermark FROM crawl_checkpoints WHERE account_id = ? AND stream = ?", (account, args.stream)
    ).fetchone()
    if existing is not None and existing["high_watermark"] is not None and high_watermark is not None and high_watermark < existing["high_watermark"]:
        connection.rollback()
        connection.close()
        raise ValueError("checkpoint high_watermark cannot move backwards")
    connection.execute(
        """INSERT INTO crawl_checkpoints(account_id, stream, cursor, high_watermark, etag, metadata_json, updated_at)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(account_id, stream) DO UPDATE SET
            cursor=COALESCE(excluded.cursor, cursor),
            high_watermark=COALESCE(excluded.high_watermark, high_watermark),
            etag=COALESCE(excluded.etag, etag),
            metadata_json=COALESCE(excluded.metadata_json, metadata_json),
            updated_at=excluded.updated_at""",
        (account, args.stream, args.cursor, high_watermark, args.etag, json_text(metadata), utc_now()),
    )
    connection.commit()
    connection.close()
    return command_checkpoint_get(args)


def command_stats(args: argparse.Namespace) -> int:
    db_path = resolve_db_path(args.db)
    connection = connect(db_path, readonly=True)
    result: dict[str, Any] = {"database": str(db_path), "schema_version": SCHEMA_VERSION}
    for table in ("accounts", "works", "posts", "comments", "conversations", "messages", "lives", "live_events", "metrics", "crawl_checkpoints"):
        result[table] = connection.execute(f"SELECT COUNT(*) AS count FROM {table}").fetchone()["count"]
    result["sources"] = [
        dict(row)
        for row in connection.execute(
            """SELECT a.platform AS source, a.handle AS account_key,
               (SELECT COUNT(*) FROM posts p WHERE p.account_id = a.id AND p.kind != 'unknown') AS posts,
               (SELECT COUNT(*) FROM comments c WHERE c.account_id = a.id) AS comments,
               (SELECT MIN(occurred_at) FROM comments c WHERE c.account_id = a.id) AS earliest,
               (SELECT MAX(occurred_at) FROM comments c WHERE c.account_id = a.id) AS latest,
               (SELECT COUNT(*) FROM messages m JOIN conversations v ON v.id = m.conversation_id WHERE v.account_id = a.id) AS messages
               FROM accounts a ORDER BY a.platform"""
        )
    ]
    connection.close()
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", help="SQLite path; overrides INTERACTION_STORE_DB")
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("init", help="create or migrate the database")
    subparsers.add_parser("db-path", help="print the resolved database path")
    subparsers.add_parser("schema-version", help="print supported schema version")

    ingest = subparsers.add_parser("ingest", help="transactionally ingest JSONL records")
    ingest.add_argument("--input", default="-", help="JSONL file or - for stdin")

    def query_options(command: argparse.ArgumentParser) -> None:
        command.add_argument("--days", type=int, default=14)
        command.add_argument("--since", help="ISO 8601 lower bound; overrides --days")
        command.add_argument("--source")
        command.add_argument("--account-key", help="不用了：一个平台一个账号")
        command.add_argument("--limit", type=int)
        command.add_argument("--format", choices=("json", "jsonl", "tsv"), default="json")

    recent = subparsers.add_parser("recent", help="query recent interactions")
    query_options(recent)
    recent.add_argument("--kind")
    recent.add_argument("--include-private", action="store_true")

    metrics = subparsers.add_parser("metrics", help="query recent metric snapshots")
    query_options(metrics)
    metrics.add_argument("--metric-name")

    checkpoint = subparsers.add_parser("checkpoint", help="read or update a crawl checkpoint")
    checkpoint_sub = checkpoint.add_subparsers(dest="checkpoint_command", required=True)
    for action in ("get", "set"):
        command = checkpoint_sub.add_parser(action)
        command.add_argument("--source", required=True)
        command.add_argument("--account-key", help="账号名（一个平台一个账号，只在第一次记下）")
        command.add_argument("--stream", required=True)
        if action == "set":
            command.add_argument("--cursor")
            command.add_argument("--high-watermark")
            command.add_argument("--etag")
            command.add_argument("--metadata", help="JSON object")

    subparsers.add_parser("stats", help="show database coverage")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        if args.command == "db-path":
            print(resolve_db_path(args.db))
            return 0
        if args.command == "schema-version":
            print(SCHEMA_VERSION)
            return 0
        if args.command == "init":
            connection = connect(resolve_db_path(args.db))
            connection.close()
            print(resolve_db_path(args.db))
            return 0
        if args.command == "ingest":
            return command_ingest(args)
        if args.command == "recent":
            return command_recent(args)
        if args.command == "metrics":
            return command_metrics(args)
        if args.command == "checkpoint":
            return command_checkpoint_get(args) if args.checkpoint_command == "get" else command_checkpoint_set(args)
        if args.command == "stats":
            return command_stats(args)
    except (FileNotFoundError, ValueError, RuntimeError, sqlite3.Error, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    parser.error("unhandled command")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
