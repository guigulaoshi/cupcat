"""自媒体数据库写入口（interaction_store.py）的行为测试：测的是这个库要守住的几件事，不是哪一行代码。

- 旧版的库打开就自动搬到新版，一条不丢；搬到一半对不上数就整个不动，旧数据原样。
- 同一条东西写两遍不会变成两条。
- 评论的回复先到、上级后到，也能接上。
- 数没变不多记一行；名字像凭据的键不进库。
"""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import interaction_store as store

SCRIPT = Path(store.__file__)

# 第 1 版的表结构，只用来造旧库
V1_SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contents (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    account_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    external_id TEXT NOT NULL,
    parent_external_id TEXT,
    title TEXT,
    body TEXT,
    published_at TEXT,
    url TEXT,
    author_external_id TEXT,
    author_display_name TEXT,
    metadata_json TEXT,
    raw_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(source, account_key, kind, external_id)
);

CREATE INDEX IF NOT EXISTS idx_contents_published
ON contents(published_at);

CREATE TABLE IF NOT EXISTS interactions (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    account_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    external_id TEXT,
    dedupe_key TEXT NOT NULL,
    parent_external_id TEXT,
    root_external_id TEXT,
    body TEXT,
    occurred_at TEXT,
    occurred_precision TEXT NOT NULL DEFAULT 'unknown',
    url TEXT,
    author_external_id TEXT,
    author_display_name TEXT,
    metrics_json TEXT,
    metadata_json TEXT,
    raw_json TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(source, account_key, kind, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_interactions_occurred
ON interactions(occurred_at);
CREATE INDEX IF NOT EXISTS idx_interactions_source_kind
ON interactions(source, kind);
CREATE INDEX IF NOT EXISTS idx_interactions_parent
ON interactions(source, account_key, parent_external_id);

CREATE TABLE IF NOT EXISTS metric_snapshots (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    account_key TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_external_id TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    value REAL NOT NULL,
    first_observed_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL,
    raw_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_metrics_subject_time
ON metric_snapshots(
    source, account_key, subject_kind, subject_external_id,
    metric_name, first_observed_at
);
CREATE INDEX IF NOT EXISTS idx_metrics_observed
ON metric_snapshots(first_observed_at);

CREATE TABLE IF NOT EXISTS video_groups (
    account_key TEXT NOT NULL,
    cupcat_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(account_key, cupcat_id)
);

CREATE INDEX IF NOT EXISTS idx_video_groups_group
ON video_groups(account_key, group_id);

CREATE VIEW IF NOT EXISTS video_group_contents AS
SELECT g.account_key, g.group_id, g.cupcat_id, g.source, g.external_id,
    c.title, c.published_at,
    json_extract(c.metadata_json, '$.duration_seconds') AS duration_seconds,
    json_extract(c.metadata_json, '$.cover') AS cover, g.updated_at
FROM video_groups g
LEFT JOIN contents c ON c.source = g.source AND c.account_key = g.account_key
    AND c.kind = 'video' AND c.external_id = g.external_id;

CREATE TABLE IF NOT EXISTS app_state (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(namespace, key)
);

CREATE TABLE IF NOT EXISTS platform_reads (
    source TEXT NOT NULL,
    account_key TEXT NOT NULL,
    read_at TEXT NOT NULL,
    fans REAL,
    login INTEGER,
    error TEXT,
    via TEXT,
    period TEXT,
    video_count INTEGER,
    data_json TEXT,
    PRIMARY KEY(source, account_key, read_at)
);

CREATE TABLE IF NOT EXISTS app_logs (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    logged_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_logs_time
    ON app_logs(logged_at);
CREATE TABLE IF NOT EXISTS video_records (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL,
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
CREATE INDEX IF NOT EXISTS idx_video_records_project
    ON video_records(project, recorded_at);
CREATE TABLE IF NOT EXISTS projects (
    name TEXT PRIMARY KEY,
    title TEXT,
    status TEXT NOT NULL,
    local INTEGER NOT NULL DEFAULT 0,
    scheduled_at TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawl_checkpoints (
    source TEXT NOT NULL,
    account_key TEXT NOT NULL,
    stream TEXT NOT NULL,
    cursor TEXT,
    high_watermark TEXT,
    etag TEXT,
    metadata_json TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(source, account_key, stream)
);
INSERT INTO schema_meta(key, value) VALUES('schema_version', '1');
"""


def ingest(db, records, expect_ok=True):
    """像自媒体和抓取那样，经命令行一次写一批（一个事务）。"""
    run = subprocess.run(
        [sys.executable, "-B", str(SCRIPT), "--db", str(db), "ingest", "--input", "-"],
        input="\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n",
        capture_output=True, text=True, encoding='utf-8', errors='replace',
    )
    if expect_ok:
        assert run.returncode == 0, run.stderr[-800:]
        return json.loads(run.stdout)
    return run


def rows(db, sql, *params):
    connection = sqlite3.connect(db)
    connection.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in connection.execute(sql, params)]
    finally:
        connection.close()


def count(db, table):
    return rows(db, f"SELECT count(*) n FROM {table}")[0]["n"]


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.db = Path(self.dir.name) / "store.sqlite3"

    def tearDown(self):
        self.dir.cleanup()


AT = "2026-12-01T10:00:00+00:00"


def old_database(db):
    """一个小的第 1 版库：一个项目、两个平台上的同一支视频、一场直播、评论和回复、直播互动、私信、数字、记录、设置。"""
    c = sqlite3.connect(db)
    c.executescript(V1_SCHEMA)
    content = "INSERT INTO contents(source, account_key, kind, external_id, parent_external_id, title, body, published_at, metadata_json, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
    c.execute(content, ("douyin", "示例小主播", "video", "d1", None, "旧物怎么改", None, AT, json.dumps({"cover": "a.jpg"}), AT, AT))
    c.execute(content, ("bilibili", "示例小主播", "video", "b1", None, "旧物怎么改", None, AT, None, AT, AT))
    c.execute(content, ("cupcat", "me", "live", "2026-12-01T09-00-00-000Z", None, "第一场", None, AT, None, AT, AT))
    c.execute(content, ("douyin", "示例小主播", "private_conversation", "conv1", None, "老张", "问合作", None, json.dumps({
        "capture_group_ids": ["g1"],
        "messages": [{"direction": "in", "body": "在吗", "seq": 1}, {"direction": "out", "body": "在的", "seq": 2}],
    }, ensure_ascii=False), AT, AT))
    c.execute(content, ("douyin", "示例小主播", "private_message_evidence", "ev1", "g1", None, "整屏识别出来的原文", None, None, AT, AT))
    c.execute("INSERT INTO projects(name, title, status, local, created_at, updated_at) VALUES('旧物改造', '旧物怎么改', 'published', 1, ?, ?)", (AT, AT))
    for cupcat_id, source, ext in (("douyin:d1", "douyin", "d1"), ("bilibili:b1", "bilibili", "b1")):
        c.execute("INSERT INTO video_groups(account_key, cupcat_id, group_id, source, external_id, updated_at) VALUES('示例小主播', ?, 'g-1', ?, ?, ?)", (cupcat_id, source, ext, AT))
    inter = "INSERT INTO interactions(source, account_key, kind, external_id, dedupe_key, parent_external_id, root_external_id, body, occurred_at, author_external_id, author_display_name, metrics_json, first_seen_at, last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    c.execute(inter, ("douyin", "示例小主播", "comment", "c1", "id:c1", "d1", "d1", "看着好吃", AT, "u1", "阿树", json.dumps({"like_count": 3}), AT, AT))
    c.execute(inter, ("douyin", "示例小主播", "reply", "c2", "id:c2", "c1", "d1", "我也想吃", AT, "u2", "夜猫子", None, AT, AT))
    c.execute(inter, ("douyin", "me", "live_chat", "m1", "id:m1", "2026-12-01T09-00-00-000Z", None, "主播好", AT, "u3", "路人", None, AT, AT))
    c.execute(inter, ("douyin", "me", "live_gift", "m2", "id:m2", "2026-12-01T09-00-00-000Z", None, "小心心", AT, "u3", "路人", None, AT, AT))
    c.execute(inter, ("douyin", "示例小主播", "private_message", None, "fp:x", "conv1", None, "在吗", None, None, "老张", None, AT, AT))
    metric = "INSERT INTO metric_snapshots(source, account_key, subject_kind, subject_external_id, metric_name, value, first_observed_at, last_observed_at, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
    c.execute(metric, ("douyin", "示例小主播", "account", "self", "follower_count", 1200, AT, AT, AT))
    c.execute(metric, ("douyin", "示例小主播", "account", "self", "follower_count", 1250, "2026-12-02T10:00:00+00:00", "2026-12-02T10:00:00+00:00", AT))
    c.execute(metric, ("douyin", "示例小主播", "video", "d1", "view_count", 9000, AT, AT, AT))
    record = "INSERT INTO video_records(project, kind, target, status, title, recorded_at, dedupe_key) VALUES(?,?,?,?,?,?,?)"
    c.execute(record, ("旧物改造", "publish", "douyin", "published", "旧物怎么改", AT, "k1"))
    c.execute(record, ("安卓剪辑App", "release", "android", "published", "1.2", AT, "k2"))
    c.execute("INSERT INTO platform_reads(source, account_key, read_at, fans, login) VALUES('douyin', '示例小主播', ?, 1250, 1)", (AT,))
    c.execute("INSERT INTO crawl_checkpoints(source, account_key, stream, cursor, updated_at) VALUES('douyin', '示例小主播', 'content-comments', 'page-3', ?)", (AT,))
    c.execute("INSERT INTO app_state(namespace, key, value_json, updated_at) VALUES('settings', 'studio', ?, ?)", (json.dumps({"anon": True}), AT))
    c.commit()
    c.close()


class MigrationTests(Base):
    def test_old_database_moves_to_the_new_tables_without_losing_anything(self):
        old_database(self.db)
        store.connect(self.db).close()

        self.assertEqual(rows(self.db, "SELECT value FROM schema_meta WHERE key = 'schema_version'")[0]["value"], "3")
        posts = rows(self.db, "SELECT p.external_id, p.title, a.platform, w.name work FROM posts p JOIN accounts a ON a.id = p.account_id LEFT JOIN works w ON w.id = p.work_id ORDER BY a.platform")
        self.assertEqual([(p["platform"], p["external_id"], p["title"], p["work"]) for p in posts],
                         [("bilibili", "b1", "旧物怎么改", "旧物改造"), ("douyin", "d1", "旧物怎么改", "旧物改造")],
                         "两个平台上的同一支视频挂在同一支作品下，这支作品就是那个视频项目")
        self.assertEqual(count(self.db, "works"), 1, "项目和对照组并成一支作品，不是两支")
        self.assertEqual([r["title"] for r in rows(self.db, "SELECT title FROM lives")], ["第一场"])

        comments = {r["external_id"]: r for r in rows(self.db, "SELECT c.*, p.name author FROM comments c LEFT JOIN people p ON p.id = c.author_id")}
        self.assertEqual(comments["c1"]["like_count"], 3)
        self.assertEqual(comments["c2"]["parent_id"], comments["c1"]["id"], "回复接在它回的那条评论下面")
        self.assertEqual(comments["c1"]["author"], "阿树")
        self.assertEqual(sorted(r["kind"] for r in rows(self.db, "SELECT kind FROM live_events")), ["chat", "gift"])

        messages = rows(self.db, "SELECT m.body, m.direction, m.review_status, c.title, c.ocr_text FROM messages m JOIN conversations c ON c.id = m.conversation_id ORDER BY m.seq")
        self.assertEqual([(m["body"], m["direction"], m["review_status"]) for m in messages], [("在吗", "in", "verified"), ("在的", "out", None)],
                         "人工核对过的那句对上了自动识别的那句，标成核对过，不多出一条")
        self.assertEqual(messages[0]["ocr_text"], "整屏识别出来的原文", "截图不留，整屏识别的原文留在会话上")

        self.assertEqual([r["value"] for r in rows(self.db, "SELECT value FROM metrics WHERE name = 'follower_count' ORDER BY first_observed_at")], [1200.0, 1250.0])
        self.assertEqual(count(self.db, "metrics"), 3)
        self.assertEqual([(r["kind"], r["target"]) for r in rows(self.db, "SELECT kind, target FROM work_log")], [("publish", "douyin")])
        self.assertEqual(sorted(r["kind"] for r in rows(self.db, "SELECT kind FROM app_records")), ["migration", "release"], "发版记录搬过来，再记一行这次迁移")
        self.assertEqual(rows(self.db, "SELECT r.fans FROM platform_reads r JOIN accounts a ON a.id = r.account_id WHERE a.platform = 'douyin'")[0]["fans"], 1250)
        self.assertEqual(rows(self.db, "SELECT k.cursor FROM crawl_checkpoints k JOIN accounts a ON a.id = k.account_id WHERE a.platform = 'douyin'")[0]["cursor"], "page-3")
        self.assertEqual(json.loads(rows(self.db, "SELECT value_json FROM app_state WHERE key = 'studio'")[0]["value_json"]), {"anon": True})
        left = {r["name"] for r in rows(self.db, "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")}
        self.assertFalse(left & {"contents", "interactions", "metric_snapshots", "video_groups", "video_records", "projects", "v1_platform_reads"}, "旧表搬完就没有了")

        # 再打开一次不会重搬
        store.connect(self.db).close()
        self.assertEqual(count(self.db, "comments"), 2)

    def test_migration_that_does_not_add_up_changes_nothing_and_can_be_retried(self):
        old_database(self.db)
        c = sqlite3.connect(self.db)
        # 一场没有标题也没有开始时间的直播：搬过去认不出来，行数对不上
        c.execute("INSERT INTO contents(source, account_key, kind, external_id, first_seen_at, last_seen_at) VALUES('cupcat', 'me', 'live', 'broken', ?, ?)", (AT, AT))
        c.commit()
        c.close()
        before = {t: count(self.db, t) for t in ("contents", "interactions", "metric_snapshots", "video_records", "projects")}

        with self.assertRaisesRegex(RuntimeError, "row counts differ"):
            store.connect(self.db)
        self.assertEqual(rows(self.db, "SELECT value FROM schema_meta WHERE key = 'schema_version'")[0]["value"], "1", "还是旧版")
        self.assertEqual({t: count(self.db, t) for t in before}, before, "旧数据一条没动")
        for table in ("posts", "comments", "messages", "metrics", "work_log"):
            self.assertEqual(count(self.db, table), 0, f"{table} 里没有搬了一半的东西")

        # 补上那场直播的标题以后再打开，照常搬完
        c = sqlite3.connect(self.db)
        c.execute("UPDATE contents SET title = '第二场' WHERE external_id = 'broken'")
        c.commit()
        c.close()
        store.connect(self.db).close()
        self.assertEqual(count(self.db, "lives"), 2)
        self.assertEqual(count(self.db, "platform_reads"), 1, "先挪开的读数记录重试以后也搬回来了")


POST = {"record_type": "content", "source": "douyin", "account_key": "示例小主播", "kind": "video", "external_id": "v1", "title": "第一版标题", "published_at": AT}


def comment(ext, body, parent="v1", **more):
    return {"record_type": "interaction", "source": "douyin", "account_key": "示例小主播", "kind": "reply" if parent != "v1" else "comment",
            "external_id": ext, "root_external_id": "v1", "parent_external_id": parent, "body": body, "occurred_at": AT,
            "author": {"external_id": f"u-{ext}", "display_name": f"观众{ext}"}, **more}


class CreateTests(unittest.TestCase):
    def test_a_reader_never_sees_tables_without_a_version_while_the_database_is_being_created(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "new.sqlite3"
            writer, reader, seen = sqlite3.connect(db), sqlite3.connect(db), set()
            writer.row_factory = sqlite3.Row
            writer.execute("PRAGMA journal_mode = WAL")

            def look(_statement):
                # 建库的每一步之前，别的连接看到的样子
                made = reader.execute("SELECT 1 FROM sqlite_master WHERE name = 'schema_meta'").fetchone()
                version = made and reader.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
                seen.add((bool(made), bool(version)))

            writer.set_trace_callback(look)
            store.migrate(writer)
            writer.set_trace_callback(None)
            look("")
            self.assertEqual(seen, {(False, False), (True, True)})
            reader.close()
            writer.close()


class WriteTests(Base):
    def test_writing_the_same_thing_twice_keeps_one_copy_and_newer_fields_win(self):
        self.assertEqual(ingest(self.db, [POST, comment("c1", "好看")])["new"], 2)
        again = ingest(self.db, [POST, comment("c1", "好看")])
        self.assertEqual((again["new"], again["unchanged"]), (0, 2))
        ingest(self.db, [{**POST, "title": "改过的标题", "metadata": {"duration_seconds": 61}}, {**POST, "title": None, "metadata": {"cover": "a.jpg"}}])
        post = rows(self.db, "SELECT title, metadata_json FROM posts")
        self.assertEqual(len(post), 1)
        self.assertEqual(post[0]["title"], "改过的标题", "后来没给标题，不把已有的标题抹掉")
        self.assertEqual(json.loads(post[0]["metadata_json"]), {"duration_seconds": 61, "cover": "a.jpg"}, "附加信息按键合并")
        self.assertEqual(count(self.db, "comments"), 1)
        self.assertEqual(count(self.db, "accounts"), 1, "一个平台只有一个我的账号")

    def test_comment_without_platform_id_is_recognised_by_its_content(self):
        said = {k: v for k, v in comment("x", "没有编号的评论").items() if k != "external_id"}
        ingest(self.db, [POST, said])
        ingest(self.db, [said, {**said, "body": "另一句"}])
        self.assertEqual(sorted(r["body"] for r in rows(self.db, "SELECT body FROM comments")), ["另一句", "没有编号的评论"])

    def test_reply_that_arrives_before_its_parent_is_attached_when_the_parent_arrives(self):
        ingest(self.db, [POST, comment("r1", "回复先到了", parent="c1"), comment("r2", "楼中楼", parent="r1")])
        waiting = rows(self.db, "SELECT parent_id FROM comments WHERE external_id = 'r1'")[0]
        self.assertIsNone(waiting["parent_id"], "上级还没到：先挂着")
        ingest(self.db, [comment("c1", "上级后到")])
        by = {r["external_id"]: r for r in rows(self.db, "SELECT id, external_id, parent_id, root_id, post_id FROM comments")}
        self.assertEqual(by["r1"]["parent_id"], by["c1"]["id"])
        self.assertEqual(by["r2"]["parent_id"], by["r1"]["id"])
        self.assertEqual(by["r1"]["root_id"], by["c1"]["id"])
        self.assertEqual(len({r["post_id"] for r in by.values()}), 1, "都挂在同一条视频下")

    def test_comments_on_a_post_not_seen_yet_still_hang_under_it_once_it_arrives(self):
        ingest(self.db, [comment("c1", "视频还没抓到，评论先来了")])
        ingest(self.db, [POST])
        got = rows(self.db, "SELECT p.title, p.kind FROM comments c JOIN posts p ON p.id = c.post_id")
        self.assertEqual(got, [{"title": "第一版标题", "kind": "video"}])
        self.assertEqual(count(self.db, "posts"), 1)

    def test_unchanged_number_does_not_add_a_row_and_old_observation_does_not_move_time_back(self):
        def fans(value, at):
            return {"record_type": "metric", "source": "douyin", "account_key": "示例小主播", "subject_kind": "account",
                    "subject_external_id": "self", "metric_name": "follower_count", "value": value, "observed_at": at}
        ingest(self.db, [fans(1000, "2026-12-01T00:00:00Z")])
        self.assertEqual(ingest(self.db, [fans(1000, "2026-12-02T00:00:00Z")])["unchanged"], 1)
        ingest(self.db, [fans(1000, "2026-11-30T00:00:00Z")])
        got = rows(self.db, "SELECT value, first_observed_at, last_observed_at FROM metrics")
        self.assertEqual(len(got), 1, "数没变只有一行")
        self.assertTrue(got[0]["last_observed_at"].startswith("2026-12-02"), "最后看到的时间不往回走")
        ingest(self.db, [fans(1010, "2026-12-03T00:00:00Z")])
        self.assertEqual([r["value"] for r in rows(self.db, "SELECT value FROM metrics ORDER BY first_observed_at")], [1000.0, 1010.0])

    def test_a_number_that_is_not_a_number_is_refused_and_the_whole_batch_is_left_out(self):
        bad = {"record_type": "metric", "source": "douyin", "account_key": "示例小主播", "subject_kind": "account",
               "subject_external_id": "self", "metric_name": "follower_count", "value": "1.2万"}
        run = ingest(self.db, [POST, bad], expect_ok=False)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("line 2", run.stderr)
        self.assertEqual(count(self.db, "posts"), 0, "一批是一个事务：有一条不对，前面那条也不留")

    def test_keys_that_look_like_credentials_never_reach_the_database(self):
        ingest(self.db, [{**POST, "raw": {"title": "x", "cookie": "SECRET-1", "nested": {"access_token": "SECRET-2", "ok": 1}},
                          "metadata": {"xsec_token": "SECRET-3", "cover": "a.jpg"}}])
        dump = json.dumps(rows(self.db, "SELECT * FROM posts"), ensure_ascii=False)
        for secret in ("SECRET-1", "SECRET-2", "SECRET-3"):
            self.assertNotIn(secret, dump)
        self.assertIn("a.jpg", dump)

    def test_private_message_scratch_records_are_refused(self):
        run = ingest(self.db, [{"record_type": "content", "source": "douyin", "account_key": "示例小主播", "kind": "private_message_evidence", "external_id": "e1", "body": "截图识别"}], expect_ok=False)
        self.assertNotEqual(run.returncode, 0)

    def test_checkpoint_never_moves_backwards(self):
        def cli(*args):
            return subprocess.run([sys.executable, "-B", str(SCRIPT), "--db", str(self.db), "checkpoint", *args], capture_output=True, text=True, encoding='utf-8', errors='replace')
        where = ["--source", "douyin", "--account-key", "示例小主播", "--stream", "content-comments"]
        self.assertEqual(cli("set", *where, "--high-watermark", "2026-12-02T00:00:00Z", "--cursor", "p2").returncode, 0)
        self.assertNotEqual(cli("set", *where, "--high-watermark", "2026-12-01T00:00:00Z").returncode, 0, "抓到哪了不许往回改")
        self.assertIn("2026-12-02", cli("get", *where).stdout)


class TimezoneAndDirectionTests(unittest.TestCase):
    def test_live_and_conversation_messages_use_record_timezone_and_outgoing(self):
        with tempfile.TemporaryDirectory() as folder:
            db = store.connect(Path(folder) / "s.sqlite3")
            try:
                base = {"source": "douyin", "account_key": "a", "timezone": "Asia/Shanghai"}
                store.upsert_live(db, {**base, "external_id": "l1", "published_at": "2026-01-02T08:00:00"}, "2026-01-03T00:00:00Z")
                self.assertEqual(db.execute("SELECT started_at FROM lives").fetchone()[0], "2026-01-02T00:00:00Z")
                store.upsert_conversation(db, {**base, "external_id": "c1", "metadata": {"messages": [
                    {"text": "hi", "direction": "outgoing", "occurred_at": "2026-01-02T08:00:00"}]}}, "2026-01-03T00:00:00Z")
                self.assertEqual(tuple(db.execute("SELECT direction, occurred_at FROM messages").fetchone()), ("out", "2026-01-02T00:00:00Z"))
            finally:
                db.close()


class DefaultPathTests(unittest.TestCase):
    """没给 --db 时默认库在自媒体对话目录的 .local/media/media.sqlite3，不落进模板目录。"""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.saved = {k: os.environ.pop(k, None) for k in ("INTERACTION_STORE_DB", "CUPCAT_MAIN_ROOT")}
        self.cwd = os.getcwd()

    def tearDown(self):
        os.chdir(self.cwd)
        for k, v in self.saved.items():
            if v is not None:
                os.environ[k] = v
        self.dir.cleanup()

    def test_media_chat_found_under_the_repository_chats(self):
        repo = Path(self.dir.name).resolve()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        chat = repo / "chats" / "some-chat"
        (chat / ".catbox").mkdir(parents=True)
        (chat / ".catbox" / "chat.json").write_text(json.dumps({"id": "x", "template": "media"}), encoding="utf-8")
        (repo / "chats" / "other" / ".catbox").mkdir(parents=True)
        (repo / "chats" / "other" / ".catbox" / "chat.json").write_text(json.dumps({"id": "y", "template": "life"}), encoding="utf-8")
        template = repo / "templates" / "media"
        template.mkdir(parents=True)
        (repo / ".local" / "media").mkdir(parents=True)
        child = chat / "videos" / "sample"
        (child / ".local" / "media").mkdir(parents=True)
        saved = store.TEMPLATE_DIR
        store.TEMPLATE_DIR = template
        try:
            for cwd in (repo, child):
                with self.subTest(cwd=cwd):
                    os.chdir(cwd)
                    self.assertEqual(store.default_db_path(), chat / ".local" / "media" / "media.sqlite3")
        finally:
            store.TEMPLATE_DIR = saved

    def test_real_default_is_not_inside_the_templates_directory(self):
        os.chdir(self.dir.name)
        path = store.default_db_path()
        self.assertEqual(path.name, "media.sqlite3")
        self.assertNotIn(store.TEMPLATE_DIR.parent, path.parents)

    def test_environment_overrides(self):
        os.environ["CUPCAT_MAIN_ROOT"] = self.dir.name
        self.assertEqual(store.default_db_path(), Path(self.dir.name) / ".local" / "media" / "media.sqlite3")
        os.environ["INTERACTION_STORE_DB"] = "/tmp/x.sqlite3"
        self.assertEqual(store.default_db_path(), Path("/tmp/x.sqlite3"))
        del os.environ["INTERACTION_STORE_DB"]
        del os.environ["CUPCAT_MAIN_ROOT"]


class V3WarehouseTests(Base):
    """第 0 期与第 1 期上线前必须通过的数据库核心行为测试。"""

    def cli(self, *args, stdin_text=None):
        return subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--db", str(self.db), *args],
            input=stdin_text,
            capture_output=True, text=True, encoding="utf-8", errors="replace",
        )

    def test_recent_never_leaks_private_messages_and_safe_query_blocks_private_tables(self):
        private_dm = "仅私信可见测试正文"
        private_note = "仅内部备注测试内容"
        ingest(self.db, [
            POST,
            comment("c1", "公开评论"),
            {"record_type": "content", "source": "douyin", "account_key": "me", "kind": "private_conversation",
             "external_id": "conv1", "title": "某合作方", "metadata": {"messages": [{"direction": "in", "body": private_dm, "occurred_at": AT}]}},
        ])
        cid = rows(self.db, "SELECT id FROM comments WHERE external_id = 'c1'")[0]["id"]
        ingest(self.db, [{"record_type": "comment_action", "comment_id": cid, "action": "engage", "operation_id": "op-1", "note": private_note}])

        # 默认 recent 绝不带出私信
        r_default = self.cli("recent", "--days", "9999", "--include-private")
        self.assertEqual(r_default.returncode, 0, r_default.stderr)
        self.assertIn("公开评论", r_default.stdout)
        self.assertNotIn(private_dm, r_default.stdout)

        # 未显式传 --allow-private-messages 查 private_message 必须拒绝
        r_deny = self.cli("recent", "--days", "9999", "--kind", "private_message")
        self.assertNotEqual(r_deny.returncode, 0)

        # 显式授权才允许读私信
        r_allow = self.cli("recent", "--days", "9999", "--kind", "private_message", "--allow-private-messages")
        self.assertEqual(r_allow.returncode, 0, r_allow.stderr)
        self.assertIn(private_dm, r_allow.stdout)

        # safe-query 在 SQLite authorizer 层彻底阻断私信与备注字段
        r_ok = self.cli("safe-query", "SELECT body FROM comments")
        self.assertEqual(r_ok.returncode, 0, r_ok.stderr)
        self.assertIn("公开评论", r_ok.stdout)
        for bad_sql in (
            "SELECT body FROM messages",
            "SELECT ocr_text FROM conversations",
            "SELECT note FROM comment_actions",
            "SELECT value_json FROM app_state",
            "SELECT gross_amount FROM income_entries",
        ):
            r_bad = self.cli("safe-query", bad_sql)
            self.assertNotEqual(r_bad.returncode, 0, f"safe-query 必须拒绝：{bad_sql}")

    def test_same_author_same_time_different_external_ids_keep_both(self):
        ingest(self.db, [
            POST,
            comment("c-a", "一模一样的话", author={"external_id": "u1", "display_name": "同一个人"}),
            comment("c-b", "一模一样的话", author={"external_id": "u1", "display_name": "同一个人"}),
        ])
        self.assertEqual(count(self.db, "comments"), 2)

    def test_idless_comment_merges_with_id_keeps_action_and_never_revives_from_old_source(self):
        idless = {k: v for k, v in comment("c-real", "先抓到的无编号评论").items() if k != "external_id"}
        ingest(self.db, [POST, idless])
        cid = rows(self.db, "SELECT id FROM comments")[0]["id"]
        ingest(self.db, [{"record_type": "comment_action", "comment_id": cid, "action": "ignore", "operation_id": "op-keep-1"}])

        # 后来带编号进来：唯一候选合并进原记录，保留原 id 和原决定
        with_id = comment("c-real", "先抓到的无编号评论", author=idless["author"])
        ingest(self.db, [with_id])
        self.assertEqual(count(self.db, "comments"), 1)
        cur = rows(self.db, "SELECT id, external_id FROM comments")[0]
        self.assertEqual(cur["id"], cid)
        self.assertEqual(cur["external_id"], "c-real")
        self.assertEqual(count(self.db, "comment_actions"), 1)

        # 旧来源再次导入无编号版：通过 comment_aliases 识别，绝不复活第二条
        ingest(self.db, [idless])
        self.assertEqual(count(self.db, "comments"), 1)

    def test_thread_coverage_resets_when_partial_fetch_follows_complete_fetch(self):
        ingest(self.db, [POST, comment("c1", "顶层评论", metrics={"reply_count": 3})])
        cid = rows(self.db, "SELECT id FROM comments WHERE external_id = 'c1'")[0]["id"]
        ingest(self.db, [{"record_type": "thread_coverage", "comment_id": cid, "is_complete": True, "reply_count_at_complete": 3, "fetched_replies": 3}])
        self.assertEqual(rows(self.db, "SELECT is_complete FROM thread_coverage WHERE comment_id = ?", cid)[0]["is_complete"], 1)
        # 今天只抓到一半：is_complete 必须改成 0，不沿用昨天的结论
        ingest(self.db, [{"record_type": "thread_coverage", "comment_id": cid, "is_complete": False, "fetched_replies": 1}])
        self.assertEqual(rows(self.db, "SELECT is_complete FROM thread_coverage WHERE comment_id = ?", cid)[0]["is_complete"], 0)

    def test_action_idempotency_conflict_detection_and_stale_verdict_rejection(self):
        ingest(self.db, [POST, comment("c1", "问一个技术问题")])
        cid = rows(self.db, "SELECT id FROM comments WHERE external_id = 'c1'")[0]["id"]

        # 记成功了但回话丢了重发：同一 operation_id 只记一次
        act = {"record_type": "comment_action", "comment_id": cid, "action": "engage", "operation_id": "op-dup-1", "seen_action_id": 0}
        self.assertEqual(ingest(self.db, [act])["new"], 1)
        self.assertEqual(ingest(self.db, [act])["unchanged"], 1)
        self.assertEqual(count(self.db, "comment_actions"), 1)

        # 另一台设备基于旧 seen_action_id=0 写忽略：必须报 conflict，不动前一次决定
        r_conflict = ingest(self.db, [{"record_type": "comment_action", "comment_id": cid, "action": "ignore", "operation_id": "op-stale-2", "seen_action_id": 0}], expect_ok=False)
        self.assertNotEqual(r_conflict.returncode, 0)
        self.assertIn("conflict:", r_conflict.stderr)
        self.assertEqual(count(self.db, "comment_actions"), 1)

        # 晚到的旧判断（错误 input_hash）：被丢弃，不覆盖新判断
        c = store.connect(self.db)
        real_hash = store.comment_input_hash(c, cid, "1")
        c.close()
        ingest(self.db, [{
            "record_type": "comment_verdict", "comment_id": cid, "verdict": "reply", "priority": 80,
            "why": "好问题", "angle": "分享经验", "rule_version": "1", "judged_by": "isolated:claude", "input_hash": real_hash,
        }])
        res_stale = ingest(self.db, [{
            "record_type": "comment_verdict", "comment_id": cid, "verdict": "skip", "priority": 0,
            "why": "旧判断", "rule_version": "1", "judged_by": "isolated:claude", "input_hash": "deadbeef0000",
        }])
        self.assertEqual(res_stale["unchanged"], 1)
        self.assertEqual(count(self.db, "comment_verdicts"), 1)

    def test_explicit_v2_to_v3_migration_backups_reconciles_and_blocks_implicit_write(self):
        # 构造一个纯 v2 库：先把库建到 v3，再退化表结构模拟真实 v2 库
        ingest(self.db, [POST, comment("c1", "老评论"), {"record_type": "metric", "source": "douyin", "account_key": "me", "subject_kind": "account", "subject_external_id": "self", "metric_name": "follower_count", "value": 500, "observed_at": AT}])
        c = sqlite3.connect(self.db)
        c.execute("UPDATE schema_meta SET value = '2' WHERE key = 'schema_version'")
        for tbl in ("comment_verdicts", "comment_actions", "comment_replies", "thread_coverage", "comment_aliases", "fans", "source_runs", "metric_defs", "unknown_metrics", "post_versions", "work_texts"):
            c.execute(f"DROP TABLE IF EXISTS {tbl}")
        c.commit()
        c.close()

        # 普通写入遇到 v2 必须拒绝悄悄自动升级
        r_block = ingest(self.db, [comment("c2", "新评论")], expect_ok=False)
        self.assertNotEqual(r_block.returncode, 0)
        self.assertIn("migrate-v3", r_block.stderr)

        # 独立命令 migrate-v3 完成备份、副本迁移、对账与切换
        bak = Path(self.dir.name) / "backup-v2.sqlite3"
        r_mig = self.cli("migrate-v3", "--backup", str(bak))
        self.assertEqual(r_mig.returncode, 0, r_mig.stderr)
        out = json.loads(r_mig.stdout)
        self.assertEqual(out["status"], "migrated")
        self.assertTrue(bak.exists())
        self.assertEqual(rows(self.db, "SELECT value FROM schema_meta WHERE key = 'schema_version'")[0]["value"], "3")
        self.assertEqual(count(self.db, "comments"), 1)
        self.assertGreater(count(self.db, "metric_defs"), 5)

    def test_post_versions_work_texts_and_unknown_metrics_isolation(self):
        ingest(self.db, [
            POST,
            {**POST, "title": "第二版标题", "metadata": {"cover": "https://img/2.jpg", "cover_hash": "hash-v2"}},
            {"record_type": "work_text", "project": "测试视频", "kind": "script", "content": "这是定稿口播文案"},
            {"record_type": "metric", "source": "douyin", "account_key": "me", "subject_kind": "video", "subject_external_id": "v1", "metric_name": "brand_new_platform_metric", "value": 42, "observed_at": AT},
        ])
        versions = rows(self.db, "SELECT field, value FROM post_versions ORDER BY id")
        self.assertGreaterEqual(len(versions), 2)
        self.assertEqual(count(self.db, "work_texts"), 1)
        self.assertEqual(count(self.db, "unknown_metrics"), 1)


if __name__ == "__main__":
    unittest.main()
