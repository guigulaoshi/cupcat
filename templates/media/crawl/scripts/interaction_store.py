#!/usr/bin/env python3
"""自媒体数据库唯一的写入口：JSONL 记录写进库，另有只读查询、安全查询、抓取续点与独立迁移。"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import shutil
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


SCHEMA_VERSION = 3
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

# 指标字典默认预置：正名沿用现有页面在用的名字，别名自动归一
DEFAULT_METRIC_DEFS: tuple[tuple[str, str, str, str, int, int, list[str], dict[str, str]], ...] = (
    ("follower_count", "instant", "stock", "count", 0, 1, ["fans", "followers", "subscriber_count"], {"youtube": "subscriberCount", "bilibili": "follower", "douyin": "fans", "xiaohongshu": "fans", "wechat": "fans"}),
    ("view_count", "instant", "cumulative", "count", 0, 1, ["views", "play_count", "plays"], {"youtube": "viewCount", "bilibili": "view", "douyin": "play", "xiaohongshu": "view", "wechat": "play"}),
    ("like_count", "instant", "cumulative", "count", 0, 1, ["likes", "digg_count"], {"youtube": "likeCount", "bilibili": "like", "douyin": "like", "xiaohongshu": "like", "wechat": "like"}),
    ("comment_count", "instant", "cumulative", "count", 0, 1, ["comments", "reply_count"], {"youtube": "commentCount", "bilibili": "reply", "douyin": "comment", "xiaohongshu": "comment", "wechat": "comment"}),
    ("share_count", "instant", "cumulative", "count", 0, 1, ["shares", "forward_count"], {"bilibili": "share", "douyin": "share", "xiaohongshu": "share", "wechat": "share"}),
    ("favorite_count", "instant", "cumulative", "count", 0, 1, ["collect_count", "collects", "bookmark_count"], {"bilibili": "favorite", "douyin": "collect", "xiaohongshu": "collect", "wechat": "heart_like_note"}),
    ("coin_count", "instant", "cumulative", "count", 0, 0, ["coins"], {"bilibili": "coin"}),
    ("danmaku_count", "instant", "cumulative", "count", 0, 0, ["danmaku"], {"bilibili": "danmaku"}),
    ("live_viewers", "instant", "stock", "count", 0, 1, ["viewer_count", "online_viewers"], {"live": "online"}),
    ("impression_count", "period", "flow", "count", 1, 1, ["impressions"], {"youtube": "impressions"}),
    ("ctr", "period", "ratio", "ratio", 0, 0, ["click_through_rate"], {"youtube": "impressionClickThroughRate"}),
    ("watch_time_seconds", "period", "flow", "seconds", 1, 1, ["watch_time"], {"youtube": "estimatedMinutesWatched*60"}),
    ("avg_view_duration_seconds", "period", "mean", "seconds", 0, 0, ["avg_watch_seconds"], {"youtube": "averageViewDuration"}),
    ("avg_view_percentage", "period", "ratio", "ratio", 0, 0, ["completion_rate"], {"youtube": "averageViewPercentage"}),
    ("audience_share", "period", "ratio", "ratio", 0, 0, ["audience_pct"], {}),
)

SAFE_QUERY_TABLES = frozenset({
    "accounts",
    "works",
    "posts",
    "work_log",
    "people",
    "fans",
    "comments",
    "comment_aliases",
    "thread_coverage",
    "comment_verdicts",
    "comment_actions",
    "comment_replies",
    "lives",
    "live_events",
    "metrics",
    "metric_defs",
    "unknown_metrics",
    "source_runs",
    "post_versions",
    "work_texts",
    "platform_reads",
    "crawl_checkpoints",
    "schema_meta",
})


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
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=5, check=False,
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
    return find_main_root() / ".local" / "media" / "media.sqlite3"


def resolve_db_path(value: str | None) -> Path:
    return Path(value).expanduser() if value else default_db_path()


def connect(db_path: Path, *, readonly: bool = False, allow_auto_migrate: bool = False) -> sqlite3.Connection:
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
            migrate(connection, allow_v2_upgrade=allow_auto_migrate)
        except BaseException:
            connection.close()
            raise
    return connection


SCHEMA_V2 = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    platform TEXT NOT NULL UNIQUE,
    handle TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS works (
    id INTEGER PRIMARY KEY,
    name TEXT UNIQUE,
    group_key TEXT UNIQUE,
    title TEXT,
    status TEXT,
    local INTEGER NOT NULL DEFAULT 0,
    scheduled_at TEXT,
    metadata_json TEXT,
    manual_locked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS fans (
    id INTEGER PRIMARY KEY,
    display_name TEXT,
    notes TEXT,
    sentiment TEXT,
    summary TEXT,
    summary_basis_json TEXT,
    summary_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY,
    platform TEXT NOT NULL,
    key TEXT NOT NULL,
    external_id TEXT,
    name TEXT,
    is_me INTEGER,
    identity_reliable INTEGER NOT NULL DEFAULT 1,
    fan_id INTEGER REFERENCES fans(id) ON DELETE SET NULL,
    no_summary INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(platform, key)
);
CREATE INDEX IF NOT EXISTS idx_people_fan ON people(fan_id);
CREATE INDEX IF NOT EXISTS idx_people_name ON people(name);

CREATE TABLE IF NOT EXISTS source_runs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER REFERENCES accounts(id),
    source TEXT NOT NULL,
    stream TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    planned_count INTEGER,
    fetched_count INTEGER,
    new_count INTEGER,
    error_kind TEXT,
    error_message TEXT,
    metadata_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_source_runs_source ON source_runs(source, stream, started_at DESC);

CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    post_id INTEGER REFERENCES posts(id),
    external_id TEXT,
    dedupe_key TEXT NOT NULL,
    parent_id INTEGER REFERENCES comments(id),
    root_id INTEGER REFERENCES comments(id),
    parent_external_id TEXT,
    reply_to_external_id TEXT,
    author_id INTEGER REFERENCES people(id),
    body TEXT,
    occurred_at TEXT,
    occurred_precision TEXT NOT NULL DEFAULT 'unknown',
    url TEXT,
    like_count INTEGER,
    reply_count INTEGER,
    metadata_json TEXT,
    deleted_at TEXT,
    run_id INTEGER REFERENCES source_runs(id),
    duplicate_suspect INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(account_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_comments_root ON comments(root_id);
CREATE INDEX IF NOT EXISTS idx_comments_waiting ON comments(post_id, parent_external_id) WHERE parent_id IS NULL AND parent_external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_id);
CREATE INDEX IF NOT EXISTS idx_comments_time ON comments(occurred_at);

CREATE TABLE IF NOT EXISTS comment_aliases (
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    alias_dedupe_key TEXT NOT NULL,
    comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    merged_at TEXT NOT NULL,
    PRIMARY KEY(account_id, alias_dedupe_key)
);

CREATE TABLE IF NOT EXISTS thread_coverage (
    comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
    last_attempted_at TEXT,
    last_complete_at TEXT,
    reply_count_at_complete INTEGER,
    fetched_replies INTEGER NOT NULL DEFAULT 0,
    is_complete INTEGER NOT NULL DEFAULT 0,
    run_id INTEGER REFERENCES source_runs(id)
);

CREATE TABLE IF NOT EXISTS comment_verdicts (
    id INTEGER PRIMARY KEY,
    comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    verdict TEXT NOT NULL,
    priority REAL NOT NULL DEFAULT 0,
    reasons_json TEXT,
    why TEXT,
    angle TEXT,
    rule_version TEXT NOT NULL,
    judged_by TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    judged_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comment_verdicts_comment ON comment_verdicts(comment_id, judged_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS comment_actions (
    id INTEGER PRIMARY KEY,
    comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    operation_id TEXT NOT NULL UNIQUE,
    seen_action_id INTEGER,
    verdict_id INTEGER REFERENCES comment_verdicts(id),
    reply_draft TEXT,
    note TEXT,
    acted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comment_actions_comment ON comment_actions(comment_id, acted_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS comment_replies (
    id INTEGER PRIMARY KEY,
    comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    reply_comment_id INTEGER REFERENCES comments(id) ON DELETE SET NULL,
    match_kind TEXT NOT NULL,
    reply_text TEXT,
    seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(comment_id, match_kind, reply_comment_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_replies_comment ON comment_replies(comment_id);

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

CREATE TABLE IF NOT EXISTS lives (
    id INTEGER PRIMARY KEY,
    external_id TEXT NOT NULL UNIQUE,
    title TEXT,
    started_at TEXT,
    metadata_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS metric_defs (
    name TEXT PRIMARY KEY,
    time_kind TEXT NOT NULL,
    value_kind TEXT NOT NULL,
    unit TEXT NOT NULL,
    sum_time INTEGER NOT NULL DEFAULT 0,
    sum_platform INTEGER NOT NULL DEFAULT 0,
    aliases_json TEXT,
    platform_fields_json TEXT,
    def_version INTEGER NOT NULL DEFAULT 1
);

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
    run_id INTEGER REFERENCES source_runs(id),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metrics_subject ON metrics(account_id, subject_kind, subject_id, name, first_observed_at);
CREATE INDEX IF NOT EXISTS idx_metrics_observed ON metrics(first_observed_at);

CREATE TABLE IF NOT EXISTS unknown_metrics (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    name TEXT NOT NULL,
    value REAL NOT NULL,
    observed_at TEXT NOT NULL,
    raw_json TEXT,
    run_id INTEGER REFERENCES source_runs(id),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_versions (
    id INTEGER PRIMARY KEY,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    value TEXT,
    content_hash TEXT NOT NULL,
    observed_from TEXT NOT NULL,
    observed_to TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    run_id INTEGER REFERENCES source_runs(id)
);
CREATE INDEX IF NOT EXISTS idx_post_versions_post ON post_versions(post_id, field, detected_at DESC);

CREATE TABLE IF NOT EXISTS work_texts (
    id INTEGER PRIMARY KEY,
    work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    cut_name TEXT NOT NULL DEFAULT 'default',
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    UNIQUE(work_id, cut_name, kind, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_work_texts_work ON work_texts(work_id, kind, saved_at DESC);

CREATE TABLE IF NOT EXISTS income_entries (
    id INTEGER PRIMARY KEY,
    direction TEXT NOT NULL DEFAULT 'income',
    kind TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'platform',
    title TEXT NOT NULL,
    brand TEXT,
    platform TEXT,
    work_id INTEGER REFERENCES works(id) ON DELETE SET NULL,
    gross_amount REAL NOT NULL DEFAULT 0,
    rebate_rate REAL NOT NULL DEFAULT 0,
    net_amount REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'CNY',
    status TEXT NOT NULL DEFAULT 'negotiating',
    expected_at TEXT,
    paid_at TEXT,
    recurring INTEGER NOT NULL DEFAULT 0,
    tax_category TEXT,
    terms TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_income_status ON income_entries(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_income_work ON income_entries(work_id);

CREATE TABLE IF NOT EXISTS reply_drafts (
    comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
    ai_draft TEXT NOT NULL,
    final_reply TEXT,
    outcome TEXT NOT NULL DEFAULT 'pending',
    prompt_version TEXT NOT NULL DEFAULT 'v1',
    prompt_hash TEXT,
    used_for_evolve INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reply_drafts_evolve ON reply_drafts(used_for_evolve, outcome, updated_at DESC);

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

CREATE TABLE IF NOT EXISTS app_state (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(namespace, key)
);

CREATE TABLE IF NOT EXISTS app_logs (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    logged_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_logs_time ON app_logs(logged_at);
"""

SCHEMA_V3 = SCHEMA_V2

SET_VERSION = (
    "INSERT INTO schema_meta(key, value) VALUES('schema_version', ?) "
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
)

OLD_TABLES = ("contents", "interactions", "metric_snapshots", "video_groups", "video_records", "projects")


def table_exists(connection: sqlite3.Connection, name: str) -> bool:
    return connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def column_names(connection: sqlite3.Connection, table: str) -> set[str]:
    return {r["name"] for r in connection.execute(f"PRAGMA table_info({table})").fetchall()}


def seed_metric_defs(connection: sqlite3.Connection) -> None:
    for name, time_kind, value_kind, unit, sum_time, sum_platform, aliases, pfields in DEFAULT_METRIC_DEFS:
        connection.execute(
            "INSERT OR IGNORE INTO metric_defs(name, time_kind, value_kind, unit, sum_time, sum_platform, aliases_json, platform_fields_json, def_version) "
            "VALUES(?,?,?,?,?,?,?,?,1)",
            (name, time_kind, value_kind, unit, sum_time, sum_platform, json.dumps(aliases, ensure_ascii=False), json.dumps(pfields, ensure_ascii=False)),
        )


def apply_v2_to_v3(connection: sqlite3.Connection) -> dict[str, Any]:
    """在已开启事务的连接上，把 schema 2 升级到 schema 3（不丢旧数据）。"""
    # 新增列
    alter_specs = [
        ("works", "manual_locked", "INTEGER NOT NULL DEFAULT 0"),
        ("people", "is_me", "INTEGER"),
        ("people", "identity_reliable", "INTEGER NOT NULL DEFAULT 1"),
        ("people", "fan_id", "INTEGER REFERENCES fans(id) ON DELETE SET NULL"),
        ("people", "no_summary", "INTEGER NOT NULL DEFAULT 0"),
        ("comments", "reply_to_external_id", "TEXT"),
        ("comments", "deleted_at", "TEXT"),
        ("comments", "run_id", "INTEGER REFERENCES source_runs(id)"),
        ("comments", "duplicate_suspect", "INTEGER NOT NULL DEFAULT 0"),
        ("metrics", "run_id", "INTEGER REFERENCES source_runs(id)"),
    ]
    # 先建出新表（确保外键引用的 fans、source_runs 先存在）
    for stmt in SCHEMA_V3.split(";"):
        s = stmt.strip()
        if not s:
            continue
        if s.upper().startswith("CREATE TABLE IF NOT EXISTS "):
            connection.execute(s)
    for table, col, ddl in alter_specs:
        if table_exists(connection, table) and col not in column_names(connection, table):
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
    # 再建全部索引
    for stmt in SCHEMA_V3.split(";"):
        s = stmt.strip()
        if s.upper().startswith("CREATE INDEX IF NOT EXISTS "):
            connection.execute(s)
    # 标出没有平台编号、仅靠昵称的不可靠身份
    connection.execute("UPDATE people SET identity_reliable = 0 WHERE external_id IS NULL OR trim(external_id) = ''")
    seed_metric_defs(connection)
    now = utc_now()
    summary = {
        "accounts": connection.execute("SELECT COUNT(*) FROM accounts").fetchone()[0],
        "works": connection.execute("SELECT COUNT(*) FROM works").fetchone()[0],
        "posts": connection.execute("SELECT COUNT(*) FROM posts").fetchone()[0],
        "comments": connection.execute("SELECT COUNT(*) FROM comments").fetchone()[0],
        "people": connection.execute("SELECT COUNT(*) FROM people").fetchone()[0],
        "metrics": connection.execute("SELECT COUNT(*) FROM metrics").fetchone()[0],
        "messages": connection.execute("SELECT COUNT(*) FROM messages").fetchone()[0],
        "platform_reads": connection.execute("SELECT COUNT(*) FROM platform_reads").fetchone()[0],
        "crawl_checkpoints": connection.execute("SELECT COUNT(*) FROM crawl_checkpoints").fetchone()[0],
    }
    connection.execute(SET_VERSION, (str(SCHEMA_VERSION),))
    connection.execute(
        "INSERT OR IGNORE INTO app_records(name, kind, target, status, message, data_json, recorded_at, dedupe_key) VALUES('自媒体数据库', 'migration', 'local', 'done', ?, ?, ?, ?)",
        ("schema 2 → 3：新增互动页、指标字典、抓取记录、标题封面与文案版本表", json_text(summary), now, f"schema-v3-{now}"),
    )
    return summary


def ensure_income_schema(connection: sqlite3.Connection) -> None:
    """幂等建表与补齐收支字段（direction / channel / recurring / tax_category）及观众倾向字段，旧库零破坏；不破坏外层事务。"""
    in_tx = connection.in_transaction
    changed = False
    if table_exists(connection, "fans"):
        fcols = {row["name"] for row in connection.execute("PRAGMA table_info(fans)").fetchall()}
        if "sentiment" not in fcols:
            connection.execute("ALTER TABLE fans ADD COLUMN sentiment TEXT")
            changed = True
    if not table_exists(connection, "income_entries"):
        connection.execute(
            """CREATE TABLE IF NOT EXISTS income_entries (
                id INTEGER PRIMARY KEY,
                direction TEXT NOT NULL DEFAULT 'income',
                kind TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT 'platform',
                title TEXT NOT NULL,
                brand TEXT,
                platform TEXT,
                work_id INTEGER REFERENCES works(id) ON DELETE SET NULL,
                gross_amount REAL NOT NULL DEFAULT 0,
                rebate_rate REAL NOT NULL DEFAULT 0,
                net_amount REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'CNY',
                status TEXT NOT NULL DEFAULT 'negotiating',
                expected_at TEXT,
                paid_at TEXT,
                recurring INTEGER NOT NULL DEFAULT 0,
                tax_category TEXT,
                terms TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"""
        )
        connection.execute("CREATE INDEX IF NOT EXISTS idx_income_status ON income_entries(status, updated_at DESC)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_income_work ON income_entries(work_id)")
        changed = True
    else:
        cols = {row["name"] for row in connection.execute("PRAGMA table_info(income_entries)").fetchall()}
        for name, ddl in (
            ("direction", "TEXT NOT NULL DEFAULT 'income'"),
            ("channel", "TEXT NOT NULL DEFAULT 'platform'"),
            ("recurring", "INTEGER NOT NULL DEFAULT 0"),
            ("tax_category", "TEXT"),
        ):
            if name not in cols:
                connection.execute(f"ALTER TABLE income_entries ADD COLUMN {name} {ddl}")
                changed = True
    if not table_exists(connection, "reply_drafts"):
        connection.execute(
            """CREATE TABLE IF NOT EXISTS reply_drafts (
                comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
                ai_draft TEXT NOT NULL,
                final_reply TEXT,
                outcome TEXT NOT NULL DEFAULT 'pending',
                prompt_version TEXT NOT NULL DEFAULT 'v1',
                prompt_hash TEXT,
                used_for_evolve INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"""
        )
        connection.execute("CREATE INDEX IF NOT EXISTS idx_reply_drafts_evolve ON reply_drafts(used_for_evolve, outcome, updated_at DESC)")
        changed = True
    if changed and not in_tx:
        connection.commit()


def migrate(connection: sqlite3.Connection, *, allow_v2_upgrade: bool = False) -> None:
    has_meta = table_exists(connection, "schema_meta")
    version = None
    if has_meta:
        row = connection.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
        version = int(row["value"]) if row else None
    if version is not None and version > SCHEMA_VERSION:
        raise RuntimeError(f"database schema {version} is newer than supported {SCHEMA_VERSION}")
    if version == SCHEMA_VERSION:
        ensure_income_schema(connection)
        return
    if version == 2:
        if not allow_v2_upgrade:
            raise RuntimeError(
                "database schema 2 requires explicit migration: run `interaction_store.py migrate-v3` after stopping writers"
            )
        connection.execute("BEGIN IMMEDIATE")
        try:
            apply_v2_to_v3(connection)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        return
    old_v1 = version == 1 or (version is None and table_exists(connection, "contents"))
    if old_v1:
        for name in ("platform_reads", "crawl_checkpoints"):
            if table_exists(connection, name) and not table_exists(connection, f"v1_{name}"):
                connection.execute(f"ALTER TABLE {name} RENAME TO v1_{name}")
        connection.commit()
        connection.executescript(SCHEMA_V3)
        connection.execute("BEGIN IMMEDIATE")
        try:
            migrate_v1(connection)
            seed_metric_defs(connection)
            connection.execute("UPDATE people SET identity_reliable = 0 WHERE external_id IS NULL OR trim(external_id) = ''")
            connection.execute(SET_VERSION, (str(SCHEMA_VERSION),))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        connection.execute("VACUUM")
        return
    # 全新空库：建表、预置指标字典和写版本号在同一事务里
    try:
        connection.executescript(f"BEGIN IMMEDIATE;\n{SCHEMA_V3}")
        seed_metric_defs(connection)
        connection.execute(SET_VERSION, (str(SCHEMA_VERSION),))
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


def run_safe_migrate_v3(db_path: Path, backup_path: Path | None = None) -> dict[str, Any]:
    """独立升级命令：一致性备份 → 副本迁移 → 全量对账 → 原子切换；任何一步失败原库不动。"""
    if not db_path.exists():
        raise FileNotFoundError(f"database does not exist: {db_path}")
    src = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    try:
        row = src.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
        version = int(row["value"]) if row else 0
    finally:
        src.close()
    if version == SCHEMA_VERSION:
        rw = sqlite3.connect(db_path)
        rw.row_factory = sqlite3.Row
        try:
            ensure_income_schema(rw)
        finally:
            rw.close()
        return {"status": "already_v3", "database": str(db_path), "schema_version": SCHEMA_VERSION}
    if version not in (1, 2):
        raise RuntimeError(f"unsupported source schema version: {version}")

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = backup_path or db_path.with_name(f"{db_path.stem}.v{version}-backup-{stamp}{db_path.suffix}")
    staging = db_path.with_name(f"{db_path.stem}.v3-staging-{os.getpid()}{db_path.suffix}")
    if staging.exists():
        staging.unlink()

    # 1. 一致性热备（SQLite backup API）
    src_conn = sqlite3.connect(db_path)
    bak_conn = sqlite3.connect(backup)
    try:
        src_conn.backup(bak_conn)
    finally:
        bak_conn.close()
        src_conn.close()

    # 2. 复制备份到副本执行迁移
    shutil.copy2(backup, staging)
    try:
        mig_conn = sqlite3.connect(staging)
        mig_conn.row_factory = sqlite3.Row
        mig_conn.execute("PRAGMA foreign_keys = ON")
        mig_conn.execute("PRAGMA busy_timeout = 5000")
        try:
            migrate(mig_conn, allow_v2_upgrade=True)
            # 确认完整性与外键一致
            integrity = mig_conn.execute("PRAGMA integrity_check").fetchone()[0]
            if integrity != "ok":
                raise RuntimeError(f"staging integrity_check failed: {integrity}")
            fk_issues = mig_conn.execute("PRAGMA foreign_key_check").fetchall()
            if fk_issues:
                raise RuntimeError(f"staging foreign_key_check failed: {len(fk_issues)} issues")
        finally:
            mig_conn.close()

        # 3. 逐项对账（备份 v2 vs 副本 v3）
        old_c = sqlite3.connect(f"{backup.resolve().as_uri()}?mode=ro", uri=True)
        new_c = sqlite3.connect(f"{staging.resolve().as_uri()}?mode=ro", uri=True)
        old_c.row_factory = sqlite3.Row
        new_c.row_factory = sqlite3.Row
        try:
            if version == 2:
                check_tables = (
                    "accounts", "works", "posts", "work_log", "people", "comments",
                    "conversations", "messages", "lives", "live_events", "metrics",
                    "platform_reads", "crawl_checkpoints", "app_state",
                )
                diffs = {}
                for t in check_tables:
                    old_n = old_c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                    new_n = new_c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                    if t == "comments":
                        merged = new_c.execute("SELECT COUNT(*) FROM comment_aliases").fetchone()[0]
                        if old_n != new_n + merged:
                            diffs[t] = (old_n, new_n, merged)
                    elif old_n != new_n:
                        diffs[t] = (old_n, new_n)
                # 逐条核对全部指标序列（值与时间严格一致）
                old_metrics = old_c.execute(
                    "SELECT account_id, subject_kind, subject_id, name, value, first_observed_at, last_observed_at FROM metrics ORDER BY id"
                ).fetchall()
                new_metrics = new_c.execute(
                    "SELECT account_id, subject_kind, subject_id, name, value, first_observed_at, last_observed_at FROM metrics ORDER BY id"
                ).fetchall()
                if [tuple(r) for r in old_metrics] != [tuple(r) for r in new_metrics]:
                    diffs["metrics_series"] = (len(old_metrics), len(new_metrics))
                # 核对帖子归属关系
                old_links = old_c.execute("SELECT id, work_id FROM posts ORDER BY id").fetchall()
                new_links = new_c.execute("SELECT id, work_id FROM posts ORDER BY id").fetchall()
                if [tuple(r) for r in old_links] != [tuple(r) for r in new_links]:
                    diffs["post_work_links"] = "mismatch"
                if diffs:
                    raise RuntimeError(f"v3 reconciliation failed: {diffs}")
            reconciled = {
                "comments": new_c.execute("SELECT COUNT(*) FROM comments").fetchone()[0],
                "posts": new_c.execute("SELECT COUNT(*) FROM posts").fetchone()[0],
                "metrics": new_c.execute("SELECT COUNT(*) FROM metrics").fetchone()[0],
                "people": new_c.execute("SELECT COUNT(*) FROM people").fetchone()[0],
                "metric_defs": new_c.execute("SELECT COUNT(*) FROM metric_defs").fetchone()[0],
            }
        finally:
            old_c.close()
            new_c.close()

        # 4. 清理临时副本 WAL 并原子替换
        for suffix in ("-wal", "-shm"):
            p = Path(str(staging) + suffix)
            if p.exists():
                p.unlink()
            p_old = Path(str(db_path) + suffix)
            if p_old.exists():
                p_old.unlink()
        os.replace(staging, db_path)
        return {
            "status": "migrated",
            "from_version": version,
            "to_version": SCHEMA_VERSION,
            "database": str(db_path),
            "backup": str(backup),
            "reconciled": reconciled,
        }
    except Exception:
        for p in (staging, Path(str(staging) + "-wal"), Path(str(staging) + "-shm")):
            if p.exists():
                p.unlink()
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


def comment_input_hash(connection: sqlite3.Connection, comment_id: int, rule_version: str = "1") -> str:
    """算出一条评论当前的判断输入哈希：正文、父楼、视频文案、我的身份、规则版本任一变了就失效。"""
    row = connection.execute(
        """SELECT c.body, c.parent_id, c.post_id, c.deleted_at, u.is_me, u.external_id AS author_ext, u.name AS author_name,
                  p.title AS post_title, p.work_id
           FROM comments c
           LEFT JOIN people u ON u.id = c.author_id
           LEFT JOIN posts p ON p.id = c.post_id
           WHERE c.id = ?""",
        (comment_id,),
    ).fetchone()
    if row is None:
        return ""
    parent_body = ""
    if row["parent_id"]:
        prow = connection.execute("SELECT body FROM comments WHERE id = ?", (row["parent_id"],)).fetchone()
        parent_body = (prow["body"] or "") if prow else ""
    script_hash = ""
    if row["work_id"]:
        wrow = connection.execute(
            "SELECT content_hash FROM work_texts WHERE work_id = ? AND kind = 'script' ORDER BY saved_at DESC, id DESC LIMIT 1",
            (row["work_id"],),
        ).fetchone()
        script_hash = wrow["content_hash"] if wrow else ""
    parts = [
        rule_version,
        row["body"] or "",
        parent_body,
        row["post_title"] or "",
        script_hash,
        str(row["is_me"]),
        row["author_ext"] or "",
        row["author_name"] or "",
        row["deleted_at"] or "",
    ]
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:24]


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


def person_id(
    connection: sqlite3.Connection,
    platform: str,
    external_id: str | None,
    name: str | None,
    seen_at: str,
    *,
    is_me: int | None = None,
) -> int | None:
    if not external_id and not name:
        return None
    reliable = 1 if external_id else 0
    key = f"id:{external_id}" if external_id else f"name:{name}"
    row = connection.execute("SELECT id, name, is_me FROM people WHERE platform = ? AND key = ?", (platform, key)).fetchone()
    if row:
        connection.execute(
            "UPDATE people SET name = COALESCE(?, name), is_me = COALESCE(?, is_me), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
            (name, is_me, seen_at, row["id"]),
        )
        return row["id"]
    return connection.execute(
        "INSERT INTO people(platform, key, external_id, name, is_me, identity_reliable, first_seen_at, last_seen_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
        (platform, key, external_id, name, is_me, reliable, seen_at, seen_at),
    ).lastrowid


def ensure_post(connection: sqlite3.Connection, account: int, external_id: str, seen_at: str) -> int:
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


def record_post_version(
    connection: sqlite3.Connection,
    post_id: int,
    field: str,
    value: str | None,
    content_hash: str | None,
    observed_from: str,
    observed_to: str,
    run_id: int | None = None,
) -> None:
    if not value and not content_hash:
        return
    h = content_hash or hashlib.sha256((value or "").encode("utf-8")).hexdigest()[:24]
    latest = connection.execute(
        "SELECT id, content_hash FROM post_versions WHERE post_id = ? AND field = ? ORDER BY detected_at DESC, id DESC LIMIT 1",
        (post_id, field),
    ).fetchone()
    if latest and latest["content_hash"] == h:
        return
    connection.execute(
        "INSERT INTO post_versions(post_id, field, value, content_hash, observed_from, observed_to, detected_at, run_id) VALUES(?,?,?,?,?,?,?,?)",
        (post_id, field, value, h, observed_from, observed_to, observed_to, run_id),
    )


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
    merged_meta = metadata
    if existing is not None and metadata is not None:
        merged_meta = {**loads(existing["metadata_json"]), **metadata}
    values = {
        "title": clean_string(record.get("title")),
        "body": clean_string(record.get("body")),
        "published_at": published_at,
        "url": clean_string(record.get("url")),
        "metadata_json": json_text(merged_meta),
        "raw_json": json_text(record.get("raw")),
    }
    run_id = record.get("run_id") if isinstance(record.get("run_id"), int) else None
    cover_hash = clean_string((metadata or {}).get("cover_hash"))
    cover_val = clean_string((metadata or {}).get("cover"))
    if existing is None:
        pid = connection.execute(
            "INSERT INTO posts(account_id, external_id, kind, title, body, published_at, url, metadata_json, raw_json, first_seen_at, last_seen_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (account, external_id, kind, *values.values(), first_seen or seen_at, seen_at),
        ).lastrowid
        if values["title"]:
            record_post_version(connection, pid, "title", values["title"], None, first_seen or seen_at, seen_at, run_id)
        if cover_hash:
            record_post_version(connection, pid, "cover", cover_val, cover_hash, first_seen or seen_at, seen_at, run_id)
        return "new"
    changed = existing["kind"] != kind or any(values[k] is not None and values[k] != existing[k] for k in values)
    prev_seen = existing["last_seen_at"] or seen_at
    connection.execute(
        "UPDATE posts SET kind = ?, title = COALESCE(?, title), body = COALESCE(?, body), published_at = COALESCE(?, published_at), "
        "url = COALESCE(?, url), metadata_json = COALESCE(?, metadata_json), raw_json = COALESCE(?, raw_json), "
        "first_seen_at = MIN(first_seen_at, ?), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (kind, *values.values(), first_seen or seen_at, seen_at, existing["id"]),
    )
    if values["title"] and values["title"] != existing["title"]:
        # 如果历史还没留首版，先把旧标题记进去
        if existing["title"]:
            record_post_version(connection, existing["id"], "title", existing["title"], None, existing["first_seen_at"], prev_seen, None)
        record_post_version(connection, existing["id"], "title", values["title"], None, prev_seen, seen_at, run_id)
    if cover_hash:
        record_post_version(connection, existing["id"], "cover", cover_val, cover_hash, prev_seen, seen_at, run_id)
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


def _find_idless_comment_candidates(
    connection: sqlite3.Connection,
    account: int,
    post: int | None,
    parent_ext: str | None,
    author_ext: str | None,
    author_name: str | None,
    body: str | None,
    occurred_at: str | None,
) -> list[sqlite3.Row]:
    """寻找没编号但视频、父楼、作者、正文、时间都对得上的候选评论。"""
    norm = normalize_body(body)
    if not norm:
        return []
    rows_found = connection.execute(
        """SELECT c.*, u.external_id AS u_ext, u.name AS u_name
           FROM comments c
           LEFT JOIN people u ON u.id = c.author_id
           WHERE c.account_id = ? AND c.external_id IS NULL AND c.post_id IS ?
             AND COALESCE(c.parent_external_id, '') = COALESCE(?, '')""",
        (account, post, parent_ext),
    ).fetchall()
    hits = []
    target_dt = datetime.fromisoformat(occurred_at[:-1] + "+00:00") if occurred_at else None
    for r in rows_found:
        if normalize_body(r["body"]) != norm:
            continue
        author_ok = False
        if author_ext and r["u_ext"] and author_ext == r["u_ext"]:
            author_ok = True
        elif author_name and r["u_name"] and author_name == r["u_name"]:
            author_ok = True
        elif not author_ext and not author_name and not r["u_ext"] and not r["u_name"]:
            author_ok = True
        if not author_ok:
            continue
        if target_dt and r["occurred_at"]:
            r_dt = datetime.fromisoformat(r["occurred_at"][:-1] + "+00:00")
            if abs((target_dt - r_dt).total_seconds()) > 120:
                continue
        elif bool(target_dt) != bool(r["occurred_at"]):
            continue
        hits.append(r)
    return hits


def upsert_comment(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str, first_seen: str | None = None) -> str:
    source, account = record_account(connection, record, seen_at)
    occurred_at, precision = parse_timestamp(record.get("occurred_at"), clean_string(record.get("timezone")))
    dedupe_key = make_dedupe_key(record, occurred_at)
    root = clean_string(record.get("root_external_id"))
    parent = clean_string(record.get("parent_external_id"))
    post_ext = root or parent
    post = ensure_post(connection, account, post_ext, seen_at) if post_ext else None
    parent_ext = parent if parent and parent != post_ext else None
    reply_to_ext = clean_string(record.get("reply_to_external_id"))
    author_ext, author_name = author_fields(record)
    author_dict = record.get("author") if isinstance(record.get("author"), dict) else {}
    author_is_me = 1 if author_dict.get("is_me") is True else (0 if author_dict.get("is_me") is False else None)
    author = person_id(connection, source, author_ext, author_name, seen_at, is_me=author_is_me)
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
    ext_id = clean_string(record.get("external_id"))
    run_id = record.get("run_id") if isinstance(record.get("run_id"), int) else None
    deleted_at, _ = parse_timestamp(record.get("deleted_at"), clean_string(record.get("timezone"))) if record.get("deleted_at") else (None, "unknown")
    values = {
        "post_id": post,
        "external_id": ext_id,
        "parent_external_id": parent_ext,
        "reply_to_external_id": reply_to_ext,
        "author_id": author,
        "body": clean_string(record.get("body")),
        "occurred_at": occurred_at,
        "occurred_precision": precision,
        "url": clean_string(record.get("url")),
        "like_count": int(like) if isinstance(like, (int, float)) else None,
        "reply_count": int(replies) if isinstance(replies, (int, float)) else None,
        "metadata_json": json_text(metadata) if metadata else None,
        "deleted_at": deleted_at,
        "run_id": run_id,
    }

    existing = connection.execute(
        "SELECT * FROM comments WHERE account_id = ? AND dedupe_key = ?", (account, dedupe_key)
    ).fetchone()

    # 若这次是无编号导入，先查别名表：已合并进有编号评论的直接命中原评论，绝不复活
    if existing is None and ext_id is None:
        alias = connection.execute(
            "SELECT comment_id FROM comment_aliases WHERE account_id = ? AND alias_dedupe_key = ?",
            (account, dedupe_key),
        ).fetchone()
        if alias:
            existing = connection.execute("SELECT * FROM comments WHERE id = ?", (alias["comment_id"],)).fetchone()

    # 若这次是有编号导入且尚未命中，检查库里是否有唯一一条无编号候选可安全合并（两者都有编号永远不合并）
    duplicate_suspect = 0
    if existing is None and ext_id is not None:
        candidates = _find_idless_comment_candidates(
            connection, account, post, parent_ext, author_ext, author_name, values["body"], occurred_at
        )
        if len(candidates) == 1:
            existing = candidates[0]
            old_key = existing["dedupe_key"]
            connection.execute(
                "UPDATE comments SET dedupe_key = ?, external_id = ? WHERE id = ?",
                (dedupe_key, ext_id, existing["id"]),
            )
            connection.execute(
                "INSERT OR IGNORE INTO comment_aliases(account_id, alias_dedupe_key, comment_id, merged_at) VALUES(?,?,?,?)",
                (account, old_key, existing["id"], seen_at),
            )
            existing = connection.execute("SELECT * FROM comments WHERE id = ?", (existing["id"],)).fetchone()
        elif len(candidates) > 1:
            duplicate_suspect = 1

    if existing is None:
        parent_id = root_id = None
        if parent_ext:
            hit = connection.execute(
                "SELECT id, root_id FROM comments WHERE account_id = ? AND external_id = ?", (account, parent_ext)
            ).fetchone()
            if hit:
                parent_id, root_id = hit["id"], hit["root_id"] or hit["id"]
        new_id = connection.execute(
            "INSERT INTO comments(account_id, dedupe_key, post_id, external_id, parent_external_id, reply_to_external_id, author_id, body, occurred_at, occurred_precision, "
            "url, like_count, reply_count, metadata_json, deleted_at, run_id, duplicate_suspect, parent_id, root_id, first_seen_at, last_seen_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (account, dedupe_key, *values.values(), duplicate_suspect, parent_id, root_id, first_seen or seen_at, seen_at),
        ).lastrowid
        _link_comment_children(connection, account, post, new_id, root_id or new_id, values["external_id"])
        return "new"

    if values["occurred_at"] is None and existing["occurred_at"] is not None:
        values["occurred_precision"] = existing["occurred_precision"]
    old_reply_count = existing["reply_count"]
    changed = any(v is not None and v != existing[k] for k, v in values.items())
    connection.execute(
        "UPDATE comments SET post_id = COALESCE(?, post_id), external_id = COALESCE(?, external_id), parent_external_id = COALESCE(?, parent_external_id), "
        "reply_to_external_id = COALESCE(?, reply_to_external_id), author_id = COALESCE(?, author_id), body = COALESCE(?, body), "
        "occurred_at = COALESCE(?, occurred_at), occurred_precision = ?, url = COALESCE(?, url), like_count = COALESCE(?, like_count), "
        "reply_count = COALESCE(?, reply_count), metadata_json = COALESCE(?, metadata_json), deleted_at = COALESCE(?, deleted_at), "
        "run_id = COALESCE(?, run_id), last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
        (*values.values(), seen_at, existing["id"]),
    )
    # 平台回复数一变，旧的 thread_coverage「抓全」立刻失效
    if values["reply_count"] is not None and old_reply_count is not None and values["reply_count"] != old_reply_count:
        connection.execute(
            "UPDATE thread_coverage SET is_complete = 0 WHERE comment_id = ? AND reply_count_at_complete IS NOT ?",
            (existing["id"], values["reply_count"]),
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


def resolve_metric_name(connection: sqlite3.Connection, raw_name: str) -> str | None:
    if connection.execute("SELECT 1 FROM metric_defs WHERE name = ?", (raw_name,)).fetchone():
        return raw_name
    for row in connection.execute("SELECT name, aliases_json FROM metric_defs WHERE aliases_json IS NOT NULL"):
        try:
            aliases = json.loads(row["aliases_json"])
        except (TypeError, ValueError):
            continue
        if isinstance(aliases, list) and raw_name in aliases:
            return row["name"]
    return None


def _is_recent_video_within_28d(connection: sqlite3.Connection, account: int, subject_id: str, observed_at: str) -> bool:
    row = connection.execute(
        "SELECT published_at FROM posts WHERE account_id = ? AND external_id = ?", (account, subject_id)
    ).fetchone()
    if not row or not row["published_at"]:
        return False
    try:
        pub = datetime.fromisoformat(row["published_at"][:-1] + "+00:00")
        obs = datetime.fromisoformat(observed_at[:-1] + "+00:00")
        return timedelta(days=-1) <= (obs - pub) <= timedelta(days=28)
    except ValueError:
        return False


def upsert_metric(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    _, account = record_account(connection, record, seen_at)
    subject_kind = clean_string(record.get("subject_kind"), required=True, field="subject_kind")
    subject_id = clean_string(record.get("subject_external_id"), required=True, field="subject_external_id")
    raw_metric_name = clean_string(record.get("metric_name"), required=True, field="metric_name")
    if isinstance(record.get("value"), bool) or not isinstance(record.get("value"), (int, float)):
        raise ValueError("metric value must be a number")
    value = float(record["value"])
    if not math.isfinite(value):
        raise ValueError("metric value must be finite")
    observed_at, _ = parse_timestamp(record.get("observed_at"), clean_string(record.get("timezone")))
    observed_at = observed_at or seen_at
    run_id = record.get("run_id") if isinstance(record.get("run_id"), int) else None
    raw = json_text(record.get("raw"))

    canonical = resolve_metric_name(connection, raw_metric_name)
    if canonical is None:
        # 不认识的指标先隔离记下，不让整批写入失败
        connection.execute(
            "INSERT INTO unknown_metrics(account_id, subject_kind, subject_id, name, value, observed_at, raw_json, run_id, created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (account, subject_kind, subject_id, raw_metric_name, value, observed_at, raw, run_id, seen_at),
        )
        return "new"
    metric_name = canonical

    # 同时间戳重复写同一数值直接跳过
    exact = connection.execute(
        "SELECT id, value, raw_json FROM metrics WHERE account_id = ? AND subject_kind = ? AND subject_id = ? AND name = ? AND first_observed_at = ? LIMIT 1",
        (account, subject_kind, subject_id, metric_name, observed_at),
    ).fetchone()
    if exact is not None and float(exact["value"]) == value:
        if raw is not None and exact["raw_json"] is None:
            connection.execute("UPDATE metrics SET raw_json = ? WHERE id = ?", (raw, exact["id"]))
        return "unchanged"

    # 发布 28 天内的视频和账号粉丝：经带 run_id 的抓取写入时，每次真读到都记一行
    keep_every_point = run_id is not None and (
        (subject_kind == "video" and _is_recent_video_within_28d(connection, account, subject_id, observed_at))
        or subject_kind == "account"
    )
    latest = connection.execute(
        "SELECT * FROM metrics WHERE account_id = ? AND subject_kind = ? AND subject_id = ? AND name = ? "
        "ORDER BY first_observed_at DESC, id DESC LIMIT 1",
        (account, subject_kind, subject_id, metric_name),
    ).fetchone()

    if not keep_every_point:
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
            connection.execute(
                "UPDATE metrics SET last_observed_at = MAX(last_observed_at, ?), raw_json = COALESCE(?, raw_json) WHERE id = ?",
                (observed_at, raw, latest["id"]),
            )
            return "unchanged"

    connection.execute(
        "INSERT INTO metrics(account_id, subject_kind, subject_id, name, value, first_observed_at, last_observed_at, raw_json, run_id, created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?)",
        (account, subject_kind, subject_id, metric_name, value, observed_at, observed_at, raw, run_id, seen_at),
    )
    return "new" if latest is None else "updated"


def insert_source_run(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    source = clean_string(record.get("source"), required=True, field="source")
    stream = clean_string(record.get("stream"), required=True, field="stream")
    status = clean_string(record.get("status"), required=True, field="status")
    started_at, _ = parse_timestamp(record.get("started_at")) if record.get("started_at") else (seen_at, "datetime")
    finished_at, _ = parse_timestamp(record.get("finished_at")) if record.get("finished_at") else (seen_at, "datetime")
    account = account_id(connection, source, clean_string(record.get("account_key")), seen_at)
    connection.execute(
        "INSERT INTO source_runs(account_id, source, stream, started_at, finished_at, status, planned_count, fetched_count, new_count, error_kind, error_message, metadata_json) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            account, source, stream, started_at, finished_at, status,
            record.get("planned_count"), record.get("fetched_count"), record.get("new_count"),
            clean_string(record.get("error_kind")), clean_string(record.get("error_message")),
            json_text(record.get("metadata")),
        ),
    )
    return "new"


def upsert_thread_coverage(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    cid = record.get("comment_id")
    if not isinstance(cid, int):
        _, account = record_account(connection, record, seen_at)
        ext = clean_string(record.get("comment_external_id"), required=True, field="comment_external_id")
        row = connection.execute("SELECT id FROM comments WHERE account_id = ? AND external_id = ?", (account, ext)).fetchone()
        if not row:
            raise ValueError(f"comment not found for thread_coverage: {ext}")
        cid = row["id"]
    attempted_at, _ = parse_timestamp(record.get("last_attempted_at")) if record.get("last_attempted_at") else (seen_at, "datetime")
    is_complete = 1 if record.get("is_complete") else 0
    complete_at = attempted_at if is_complete else None
    reply_count = record.get("reply_count_at_complete") if isinstance(record.get("reply_count_at_complete"), int) else None
    fetched = int(record.get("fetched_replies") or 0)
    run_id = record.get("run_id") if isinstance(record.get("run_id"), int) else None
    existing = connection.execute("SELECT * FROM thread_coverage WHERE comment_id = ?", (cid,)).fetchone()
    if existing is None:
        connection.execute(
            "INSERT INTO thread_coverage(comment_id, last_attempted_at, last_complete_at, reply_count_at_complete, fetched_replies, is_complete, run_id) "
            "VALUES(?,?,?,?,?,?,?)",
            (cid, attempted_at, complete_at, reply_count, fetched, is_complete, run_id),
        )
        return "new"
    # 昨天抓全、今天只抓到一半：is_complete 必须改成 0，绝不沿用昨天的结论
    connection.execute(
        "UPDATE thread_coverage SET last_attempted_at = ?, last_complete_at = CASE WHEN ? = 1 THEN ? ELSE last_complete_at END, "
        "reply_count_at_complete = CASE WHEN ? = 1 THEN ? ELSE reply_count_at_complete END, fetched_replies = ?, is_complete = ?, run_id = COALESCE(?, run_id) "
        "WHERE comment_id = ?",
        (attempted_at, is_complete, complete_at, is_complete, reply_count, fetched, is_complete, run_id, cid),
    )
    return "updated"


def insert_comment_verdict(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    cid = record.get("comment_id")
    if not isinstance(cid, int):
        raise ValueError("comment_verdict requires integer comment_id")
    verdict = clean_string(record.get("verdict"), required=True, field="verdict")
    if verdict not in ("reply", "skip", "risk"):
        raise ValueError(f"invalid verdict: {verdict}")
    rule_version = clean_string(record.get("rule_version")) or "1"
    judged_by = clean_string(record.get("judged_by"), required=True, field="judged_by")
    given_hash = clean_string(record.get("input_hash"), required=True, field="input_hash")
    current_hash = comment_input_hash(connection, cid, rule_version)
    if not current_hash:
        raise ValueError(f"comment not found: {cid}")
    # 晚到的旧判断：input_hash 对不上现在的，直接丢弃，不覆盖新判断
    if given_hash != current_hash:
        return "unchanged"
    judged_at, _ = parse_timestamp(record.get("judged_at")) if record.get("judged_at") else (seen_at, "datetime")
    latest = connection.execute(
        "SELECT judged_at FROM comment_verdicts WHERE comment_id = ? ORDER BY judged_at DESC, id DESC LIMIT 1", (cid,)
    ).fetchone()
    if latest and judged_at < latest["judged_at"]:
        return "unchanged"
    priority = float(record.get("priority") or 0)
    connection.execute(
        "INSERT INTO comment_verdicts(comment_id, verdict, priority, reasons_json, why, angle, rule_version, judged_by, input_hash, judged_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?)",
        (
            cid, verdict, priority, json_text(record.get("reasons")),
            clean_string(record.get("why")), clean_string(record.get("angle")),
            rule_version, judged_by, given_hash, judged_at,
        ),
    )
    return "new"


def insert_comment_action(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    cid = record.get("comment_id")
    if not isinstance(cid, int):
        raise ValueError("comment_action requires integer comment_id")
    action = clean_string(record.get("action"), required=True, field="action")
    if action not in ("engage", "like", "ignore", "reopen", "topic", "misjudged", "self_replied"):
        raise ValueError(f"invalid action: {action}")
    op_id = clean_string(record.get("operation_id"), required=True, field="operation_id")
    # 幂等去重：断网重发或连点同一个 operation_id 只记一次
    if connection.execute("SELECT 1 FROM comment_actions WHERE operation_id = ?", (op_id,)).fetchone():
        return "unchanged"
    seen_action_id = record.get("seen_action_id")
    if seen_action_id is not None:
        latest = connection.execute(
            "SELECT id FROM comment_actions WHERE comment_id = ? ORDER BY id DESC LIMIT 1", (cid,)
        ).fetchone()
        current_id = latest["id"] if latest else 0
        if int(seen_action_id) != current_id:
            raise ValueError(f"conflict: comment {cid} latest action is {current_id}, not {seen_action_id}")
    acted_at, _ = parse_timestamp(record.get("acted_at")) if record.get("acted_at") else (seen_at, "datetime")
    verdict_id = record.get("verdict_id") if isinstance(record.get("verdict_id"), int) else None
    connection.execute(
        "INSERT INTO comment_actions(comment_id, action, operation_id, seen_action_id, verdict_id, reply_draft, note, acted_at) "
        "VALUES(?,?,?,?,?,?,?,?)",
        (cid, action, op_id, seen_action_id, verdict_id, clean_string(record.get("reply_draft")), clean_string(record.get("note")), acted_at),
    )
    if action == "self_replied":
        connection.execute(
            "INSERT OR IGNORE INTO comment_replies(comment_id, reply_comment_id, match_kind, reply_text, seen_at, created_at) VALUES(?, NULL, 'self_reported', ?, ?, ?)",
            (cid, clean_string(record.get("reply_draft")), acted_at, seen_at),
        )
    return "new"


def insert_comment_reply(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    cid = record.get("comment_id")
    if not isinstance(cid, int):
        raise ValueError("comment_reply requires integer comment_id")
    match_kind = clean_string(record.get("match_kind"), required=True, field="match_kind")
    if match_kind not in ("platform", "self_reported"):
        raise ValueError(f"invalid match_kind: {match_kind}")
    reply_cid = record.get("reply_comment_id") if isinstance(record.get("reply_comment_id"), int) else None
    reply_text = clean_string(record.get("reply_text"))
    seen, _ = parse_timestamp(record.get("seen_at")) if record.get("seen_at") else (seen_at, "datetime")
    cur = connection.execute(
        "INSERT OR IGNORE INTO comment_replies(comment_id, reply_comment_id, match_kind, reply_text, seen_at, created_at) VALUES(?,?,?,?,?,?)",
        (cid, reply_cid, match_kind, reply_text, seen, seen_at),
    )
    if reply_text and table_exists(connection, "reply_drafts"):
        draft_row = connection.execute("SELECT ai_draft, outcome FROM reply_drafts WHERE comment_id = ?", (cid,)).fetchone()
        if draft_row and draft_row["outcome"] == "pending":
            ai_norm = " ".join(str(draft_row["ai_draft"] or "").split())
            real_norm = " ".join(reply_text.split())
            outcome = "accepted" if ai_norm == real_norm else "edited"
            connection.execute(
                "UPDATE reply_drafts SET final_reply = ?, outcome = ?, updated_at = ? WHERE comment_id = ?",
                (reply_text, outcome, seen_at, cid),
            )
    return "new" if cur.rowcount else "unchanged"


DRAFT_OUTCOMES = ("pending", "accepted", "edited", "rejected")


def upsert_reply_draft(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    ensure_income_schema(connection)
    op = clean_string(record.get("op")) or "upsert"
    if op == "mark_evolved":
        cids = [int(x) for x in (record.get("comment_ids") or []) if isinstance(x, int)]
        if not cids:
            return "unchanged"
        marks = ",".join("?" * len(cids))
        cur = connection.execute(f"UPDATE reply_drafts SET used_for_evolve = 1, updated_at = ? WHERE comment_id IN ({marks})", [seen_at, *cids])
        return "updated" if cur.rowcount else "unchanged"
    cid = record.get("comment_id")
    if not isinstance(cid, int):
        raise ValueError("reply_draft requires integer comment_id")
    if op == "feedback":
        outcome = clean_string(record.get("outcome"), required=True, field="outcome")
        if outcome not in DRAFT_OUTCOMES:
            raise ValueError(f"invalid draft outcome: {outcome}")
        final_reply = clean_string(record.get("final_reply"))
        existing = connection.execute("SELECT ai_draft FROM reply_drafts WHERE comment_id = ?", (cid,)).fetchone()
        if not existing:
            ai_draft = clean_string(record.get("ai_draft")) or ""
            if not ai_draft and not final_reply:
                return "unchanged"
            connection.execute(
                "INSERT INTO reply_drafts(comment_id, ai_draft, final_reply, outcome, prompt_version, prompt_hash, used_for_evolve, created_at, updated_at) VALUES(?,?,?,?,?,?,0,?,?)",
                (cid, ai_draft, final_reply, outcome, clean_string(record.get("prompt_version")) or "v1", clean_string(record.get("prompt_hash")), seen_at, seen_at),
            )
            return "new"
        connection.execute(
            "UPDATE reply_drafts SET final_reply = COALESCE(?, final_reply), outcome = ?, used_for_evolve = 0, updated_at = ? WHERE comment_id = ?",
            (final_reply, outcome, seen_at, cid),
        )
        return "updated"
    ai_draft = clean_string(record.get("ai_draft"), required=True, field="ai_draft")
    prompt_version = clean_string(record.get("prompt_version")) or "v1"
    prompt_hash = clean_string(record.get("prompt_hash"))
    existing = connection.execute("SELECT comment_id FROM reply_drafts WHERE comment_id = ?", (cid,)).fetchone()
    if existing:
        connection.execute(
            "UPDATE reply_drafts SET ai_draft = ?, final_reply = NULL, outcome = 'pending', prompt_version = ?, prompt_hash = ?, used_for_evolve = 0, updated_at = ? WHERE comment_id = ?",
            (ai_draft, prompt_version, prompt_hash, seen_at, cid),
        )
        return "updated"
    connection.execute(
        "INSERT INTO reply_drafts(comment_id, ai_draft, final_reply, outcome, prompt_version, prompt_hash, used_for_evolve, created_at, updated_at) VALUES(?,?,NULL,'pending',?,?,0,?,?)",
        (cid, ai_draft, prompt_version, prompt_hash, seen_at, seen_at),
    )
    return "new"


def upsert_work_text(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    project = clean_string(record.get("project"), required=True, field="project")
    kind = clean_string(record.get("kind"), required=True, field="kind")
    if kind not in ("script", "subtitles", "cuts"):
        raise ValueError(f"work_text kind must be script, subtitles or cuts: {kind}")
    content = str(record.get("content") or "")
    if not content.strip():
        return "unchanged"
    cut_name = clean_string(record.get("cut_name")) or "default"
    h = hashlib.sha256(content.encode("utf-8")).hexdigest()[:24]
    work = ensure_work(connection, project, seen_at)
    cur = connection.execute(
        "INSERT OR IGNORE INTO work_texts(work_id, cut_name, kind, content, content_hash, saved_at) VALUES(?,?,?,?,?,?)",
        (work, cut_name, kind, content, h, seen_at),
    )
    return "new" if cur.rowcount else "unchanged"


def upsert_fan_op(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    op = clean_string(record.get("op"), required=True, field="op")
    if op == "link":
        pids = [int(x) for x in (record.get("person_ids") or []) if isinstance(x, int)]
        if len(pids) < 2:
            raise ValueError("fan link requires at least 2 person_ids")
        # 若其中已有 fan_id 则沿用第一个，否则新建
        rows_p = connection.execute(
            f"SELECT id, name, fan_id FROM people WHERE id IN ({','.join('?' * len(pids))})", pids
        ).fetchall()
        if len(rows_p) < 2:
            raise ValueError("fan link person_ids not found")
        fan_id = next((r["fan_id"] for r in rows_p if r["fan_id"]), None)
        if fan_id is None:
            display = clean_string(record.get("display_name")) or rows_p[0]["name"] or "观众"
            fan_id = connection.execute(
                "INSERT INTO fans(display_name, created_at, updated_at) VALUES(?,?,?)", (display, seen_at, seen_at)
            ).lastrowid
        connection.execute(
            f"UPDATE people SET fan_id = ? WHERE id IN ({','.join('?' * len(pids))})", (fan_id, *pids)
        )
        return "updated"
    if op == "unlink":
        pid = record.get("person_id")
        if not isinstance(pid, int):
            raise ValueError("fan unlink requires integer person_id")
        connection.execute("UPDATE people SET fan_id = NULL WHERE id = ?", (pid,))
        return "updated"
    if op == "summary":
        pid = record.get("person_id")
        fid = record.get("fan_id")
        summary = clean_string(record.get("summary"))
        basis = json_text(record.get("basis"))
        delete_flag = bool(record.get("delete"))
        if delete_flag:
            if isinstance(pid, int):
                connection.execute("UPDATE people SET no_summary = 1 WHERE id = ?", (pid,))
                row = connection.execute("SELECT fan_id FROM people WHERE id = ?", (pid,)).fetchone()
                if row and row["fan_id"]:
                    fid = row["fan_id"]
            if isinstance(fid, int):
                connection.execute(
                    "UPDATE fans SET summary = NULL, summary_basis_json = NULL, summary_deleted = 1, updated_at = ? WHERE id = ?",
                    (seen_at, fid),
                )
            return "updated"
        if isinstance(pid, int):
            row = connection.execute("SELECT fan_id, no_summary, name FROM people WHERE id = ?", (pid,)).fetchone()
            if not row:
                raise ValueError(f"person not found: {pid}")
            if row["no_summary"]:
                return "unchanged"
            fid = row["fan_id"]
            if fid is None:
                fid = connection.execute(
                    "INSERT INTO fans(display_name, summary, summary_basis_json, created_at, updated_at) VALUES(?,?,?,?,?)",
                    (row["name"] or "观众", summary, basis, seen_at, seen_at),
                ).lastrowid
                connection.execute("UPDATE people SET fan_id = ? WHERE id = ?", (fid, pid))
                return "new"
        if isinstance(fid, int):
            frow = connection.execute("SELECT summary_deleted FROM fans WHERE id = ?", (fid,)).fetchone()
            if frow and frow["summary_deleted"]:
                return "unchanged"
            connection.execute(
                "UPDATE fans SET summary = ?, summary_basis_json = ?, updated_at = ? WHERE id = ?",
                (summary, basis, seen_at, fid),
            )
            return "updated"
        raise ValueError("fan summary requires person_id or fan_id")
    if op == "note":
        ensure_income_schema(connection)
        pid = record.get("person_id")
        if not isinstance(pid, int):
            raise ValueError("fan note requires integer person_id")
        row = connection.execute("SELECT fan_id, name FROM people WHERE id = ?", (pid,)).fetchone()
        if not row:
            raise ValueError(f"person not found: {pid}")
        has_notes = "notes" in record
        has_sent = "sentiment" in record
        notes_val = clean_string(record.get("notes")) if has_notes else None
        sent_val = clean_string(record.get("sentiment")) if has_sent else None
        if sent_val is not None and sent_val not in ("positive", "neutral", "negative"):
            raise ValueError(f"invalid fan sentiment: {sent_val}")
        fid = row["fan_id"]
        if fid is None:
            fid = connection.execute(
                "INSERT INTO fans(display_name, notes, sentiment, created_at, updated_at) VALUES(?,?,?,?,?)",
                (row["name"] or "观众", notes_val, sent_val, seen_at, seen_at),
            ).lastrowid
            connection.execute("UPDATE people SET fan_id = ? WHERE id = ?", (fid, pid))
            return "new"
        sets = ["updated_at = ?"]
        vals: list[Any] = [seen_at]
        if has_notes:
            sets.append("notes = ?")
            vals.append(notes_val)
        if has_sent:
            sets.append("sentiment = ?")
            vals.append(sent_val)
        vals.append(fid)
        connection.execute(f"UPDATE fans SET {', '.join(sets)} WHERE id = ?", vals)
        return "updated"
    if op == "set_me":
        source = clean_string(record.get("source"), required=True, field="source")
        ext = clean_string(record.get("external_id"), required=True, field="external_id")
        is_me = 1 if record.get("is_me", True) else 0
        person_id(connection, source, ext, clean_string(record.get("display_name")), seen_at, is_me=is_me)
        return "updated"
    raise ValueError(f"unknown fan op: {op}")


INCOME_DIRECTIONS = ("income", "expense")
INCOME_CHANNELS = ("platform", "offline")
EXPENSE_KINDS = ("ai_tools", "cloud_storage", "software", "equipment", "production", "other_expense")
INCOME_KINDS = ("sponsorship", "platform_ad", "live_gift", "affiliate", "other", *EXPENSE_KINDS)
INCOME_STATUSES = ("negotiating", "confirmed", "published", "paid", "cancelled")


def upsert_income(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
    ensure_income_schema(connection)
    op = clean_string(record.get("op")) or "upsert"
    if op == "delete":
        iid = record.get("id")
        if not isinstance(iid, int):
            raise ValueError("income delete requires integer id")
        cur = connection.execute("DELETE FROM income_entries WHERE id = ?", (iid,))
        return "updated" if cur.rowcount else "unchanged"
    kind = clean_string(record.get("kind"), required=True, field="kind")
    if kind not in INCOME_KINDS:
        raise ValueError(f"invalid income kind: {kind}")
    default_dir = "expense" if kind in EXPENSE_KINDS else "income"
    direction = clean_string(record.get("direction")) or default_dir
    if direction not in INCOME_DIRECTIONS:
        raise ValueError(f"invalid income direction: {direction}")
    default_ch = "offline" if direction == "expense" else "platform"
    channel = clean_string(record.get("channel")) or default_ch
    if channel not in INCOME_CHANNELS:
        raise ValueError(f"invalid income channel: {channel}")
    title = clean_string(record.get("title"), required=True, field="title")
    status = clean_string(record.get("status")) or ("paid" if direction == "expense" else "negotiating")
    if status not in INCOME_STATUSES:
        raise ValueError(f"invalid income status: {status}")
    currency = (clean_string(record.get("currency")) or ("USD" if direction == "expense" else "CNY")).upper()[:8]
    gross = float(record.get("gross_amount") or 0)
    rebate = float(record.get("rebate_rate") or 0)
    if not (math.isfinite(gross) and gross >= 0):
        raise ValueError("gross_amount must be a non-negative finite number")
    if not (math.isfinite(rebate) and 0 <= rebate <= 1):
        raise ValueError("rebate_rate must be between 0 and 1")
    net_raw = record.get("net_amount")
    net = float(net_raw) if isinstance(net_raw, (int, float)) and not isinstance(net_raw, bool) and math.isfinite(net_raw) else round(gross * (1.0 - rebate), 2)
    work_id = record.get("work_id") if isinstance(record.get("work_id"), int) else None
    brand = clean_string(record.get("brand"))
    platform = clean_string(record.get("platform"))
    expected_at = clean_string(record.get("expected_at"))
    paid_at = clean_string(record.get("paid_at"))
    recurring = 1 if record.get("recurring") else 0
    tax_category = clean_string(record.get("tax_category"))
    terms = clean_string(record.get("terms"))
    iid = record.get("id")
    if isinstance(iid, int):
        existing = connection.execute("SELECT id FROM income_entries WHERE id = ?", (iid,)).fetchone()
        if not existing:
            raise ValueError(f"income entry not found: {iid}")
        connection.execute(
            "UPDATE income_entries SET direction=?, kind=?, channel=?, title=?, brand=?, platform=?, work_id=?, gross_amount=?, rebate_rate=?, net_amount=?, currency=?, status=?, expected_at=?, paid_at=?, recurring=?, tax_category=?, terms=?, updated_at=? WHERE id=?",
            (direction, kind, channel, title, brand, platform, work_id, gross, rebate, net, currency, status, expected_at, paid_at, recurring, tax_category, terms, seen_at, iid),
        )
        return "updated"
    connection.execute(
        "INSERT INTO income_entries(direction, kind, channel, title, brand, platform, work_id, gross_amount, rebate_rate, net_amount, currency, status, expected_at, paid_at, recurring, tax_category, terms, created_at, updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (direction, kind, channel, title, brand, platform, work_id, gross, rebate, net, currency, status, expected_at, paid_at, recurring, tax_category, terms, seen_at, seen_at),
    )
    return "new"


def not_in(column: str, values: Any) -> str:
    return f" AND {column} NOT IN ({','.join('?' * len(values))})" if values else ""


def replace_video_groups(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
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
    locked_posts = {
        r["id"]
        for r in connection.execute("SELECT p.id FROM posts p JOIN works w ON w.id = p.work_id WHERE w.manual_locked = 1")
    }
    keep: set[int] = set()
    for key, members in wanted.items():
        editable = [m for m in members if m not in locked_posts]
        if not editable:
            continue
        marks = ",".join("?" * len(editable))
        hit = connection.execute(
            f"SELECT w.id FROM posts p JOIN works w ON w.id = p.work_id WHERE p.id IN ({marks}){not_in('w.id', keep)} "
            "ORDER BY w.name IS NULL, w.id LIMIT 1",
            (*editable, *keep),
        ).fetchone()
        work = hit["id"] if hit else None
        if work is None:
            row = connection.execute("SELECT id FROM works WHERE group_key = ?", (key,)).fetchone()
            work = row["id"] if row and row["id"] not in keep else None
        connection.execute("UPDATE works SET group_key = NULL WHERE group_key = ? AND id IS NOT ? AND manual_locked = 0", (key, work))
        if work is None:
            work = connection.execute(
                "INSERT INTO works(group_key, status, created_at, updated_at) VALUES(?, 'published', ?, ?)", (key, seen_at, seen_at)
            ).lastrowid
        else:
            connection.execute("UPDATE works SET group_key = ?, updated_at = ? WHERE id = ? AND manual_locked = 0", (key, seen_at, work))
        keep.add(work)
        connection.execute(f"UPDATE posts SET work_id = ? WHERE id IN ({marks})", (work, *editable))
    grouped = list(set(new) | locked_posts)
    connection.execute(f"UPDATE posts SET work_id = NULL WHERE work_id IS NOT NULL{not_in('id', grouped)}", grouped)
    connection.execute(f"UPDATE works SET group_key = NULL WHERE manual_locked = 0 AND group_key IS NOT NULL{not_in('id', keep)}", list(keep))
    # 删空壳前检查 posts、work_log、work_texts 和 manual_locked
    connection.execute(
        "DELETE FROM works WHERE name IS NULL AND group_key IS NULL AND manual_locked = 0 "
        "AND NOT EXISTS (SELECT 1 FROM posts WHERE work_id = works.id) "
        "AND NOT EXISTS (SELECT 1 FROM work_log WHERE work_id = works.id) "
        "AND NOT EXISTS (SELECT 1 FROM work_texts WHERE work_id = works.id)"
    )
    return "updated" if old else "new"


def upsert_state(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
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
        "SELECT id, title, status, local, scheduled_at, metadata_json, manual_locked FROM works WHERE name = ?", (name,)
    ).fetchone()
    if row and (row["title"], row["status"], row["local"], row["scheduled_at"], row["metadata_json"]) == (title, status, local, scheduled_at, metadata):
        return "unchanged"
    if row:
        effective_title = row["title"] if (row["manual_locked"] and row["title"]) else title
        connection.execute(
            "UPDATE works SET title = ?, status = ?, local = ?, scheduled_at = ?, metadata_json = ?, updated_at = ? WHERE id = ?",
            (effective_title, status, local, scheduled_at, metadata, seen_at, row["id"]),
        )
        return "updated"
    connection.execute(
        "INSERT INTO works(name, title, status, local, scheduled_at, metadata_json, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
        (name, title, status, local, scheduled_at, metadata, created_at or seen_at, seen_at),
    )
    return "new"


def insert_video_record(connection: sqlite3.Connection, record: dict[str, Any], seen_at: str) -> str:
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
        "grouped_posts": (one("SELECT count(*) FROM posts WHERE work_id IS NOT NULL AND kind != 'unknown'"), one("SELECT count(*) FROM (SELECT DISTINCT source, external_id FROM video_groups)")),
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
        ("schema 1 → 3：按作品、帖子、评论、私信、直播与互动数据仓库分表", json_text(summary), now, f"schema-v3-{now}"),
    )
    for view in ("video_group_contents", "media_dashboard_latest_metrics"):
        connection.execute(f"DROP VIEW IF EXISTS {view}")
    connection.execute("DROP TRIGGER IF EXISTS media_dashboard_no_observation_regression")
    for table in (*OLD_TABLES, "v1_platform_reads", "v1_crawl_checkpoints"):
        connection.execute(f"DROP TABLE IF EXISTS {table}")
    print(json.dumps({"migrated_to_schema": SCHEMA_VERSION, **summary}, ensure_ascii=False), file=sys.stderr)


def iter_jsonl(path: str) -> Iterable[tuple[int, dict[str, Any]]]:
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
                elif record_type == "source_run":
                    result = insert_source_run(connection, record, seen_at)
                elif record_type == "thread_coverage":
                    result = upsert_thread_coverage(connection, record, seen_at)
                elif record_type == "comment_verdict":
                    result = insert_comment_verdict(connection, record, seen_at)
                elif record_type == "comment_action":
                    result = insert_comment_action(connection, record, seen_at)
                elif record_type == "comment_reply":
                    result = insert_comment_reply(connection, record, seen_at)
                elif record_type == "work_text":
                    result = upsert_work_text(connection, record, seen_at)
                elif record_type == "fan":
                    result = upsert_fan_op(connection, record, seen_at)
                elif record_type == "income":
                    result = upsert_income(connection, record, seen_at)
                elif record_type == "reply_draft":
                    result = upsert_reply_draft(connection, record, seen_at)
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
    # 安全防线：默认只查公开评论（comment/reply），绝不带私信！
    # 要查私信必须显式同时传 --kind private_message 和 --allow-private-messages。
    if args.kind == "private_message" and not getattr(args, "allow_private_messages", False):
        raise ValueError("private_message 查询已隔离：必须显式同时传 --kind private_message --allow-private-messages")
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
    elif args.kind == "private_message":
        sql = (
            "SELECT a.platform source, a.handle account_key, 'private_message' kind, NULL post_external_id, v.external_id parent_external_id, m.external_id, "
            "m.body, m.occurred_at, m.occurred_precision, NULL url, u.external_id author_external_id, CASE WHEN m.direction = 'out' THEN 'me' ELSE v.title END author_display_name, "
            "NULL like_count, NULL reply_count, m.metadata_json, m.id FROM messages m JOIN conversations v ON v.id = m.conversation_id "
            "JOIN accounts a ON a.id = v.account_id LEFT JOIN people u ON u.id = m.sender_id"
        )
        sql, params = add_filters(sql, params, args, time_column="m.occurred_at")
        parts.append(sql)
    else:
        connection.close()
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


def command_safe_query(args: argparse.Namespace) -> int:
    """只读且表级隔离的公开查询入口：在 SQLite authorizer 层禁止访问私信、备注、金额、应用状态与日志。"""
    sql = (args.sql or "").strip()
    if not sql:
        raise ValueError("empty SQL")
    connection = connect(resolve_db_path(args.db), readonly=True)

    def authorizer(action: int, arg1: str | None, arg2: str | None, db_name: str | None, trigger: str | None) -> int:
        if action == sqlite3.SQLITE_SELECT:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ:
            if arg1 not in SAFE_QUERY_TABLES:
                return sqlite3.SQLITE_DENY
            # 粉丝个人备注与私信字段在数据库层屏蔽
            if arg1 == "fans" and arg2 == "notes":
                return sqlite3.SQLITE_DENY
            if arg1 == "comment_actions" and arg2 == "note":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    connection.set_authorizer(authorizer)
    try:
        rows_out = [dict(r) for r in connection.execute(sql).fetchmany(args.limit)]
    finally:
        connection.close()
    write_rows(rows_out, args.format)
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
    for table in ("fans", "source_runs", "post_versions", "work_texts", "comment_verdicts", "comment_actions"):
        if table_exists(connection, table):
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

    mig = subparsers.add_parser("migrate-v3", help="safely backup, migrate on staging copy, reconcile and swap to schema v3")
    mig.add_argument("--backup", help="optional backup destination path")

    ingest = subparsers.add_parser("ingest", help="transactionally ingest JSONL records")
    ingest.add_argument("--input", default="-", help="JSONL file or - for stdin")

    def query_options(command: argparse.ArgumentParser) -> None:
        command.add_argument("--days", type=int, default=14)
        command.add_argument("--since", help="ISO 8601 lower bound; overrides --days")
        command.add_argument("--source")
        command.add_argument("--account-key", help="不用了：一个平台一个账号")
        command.add_argument("--limit", type=int)
        command.add_argument("--format", choices=("json", "jsonl", "tsv"), default="json")

    recent = subparsers.add_parser("recent", help="query recent public comments (never includes private messages by default)")
    query_options(recent)
    recent.add_argument("--kind")
    recent.add_argument("--include-private", action="store_true")
    recent.add_argument("--allow-private-messages", action="store_true", help="explicitly opt in when querying private_message")

    safe_q = subparsers.add_parser("safe-query", help="run read-only SQL over public creator tables only")
    safe_q.add_argument("sql", help="SELECT query")
    safe_q.add_argument("--limit", type=int, default=200)
    safe_q.add_argument("--format", choices=("json", "jsonl", "tsv"), default="json")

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
        if args.command == "migrate-v3":
            res = run_safe_migrate_v3(resolve_db_path(args.db), Path(args.backup) if args.backup else None)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.command == "ingest":
            return command_ingest(args)
        if args.command == "recent":
            return command_recent(args)
        if args.command == "safe-query":
            return command_safe_query(args)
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
