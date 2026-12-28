"""只在临时 WAL 库中核对研究资料、原始连接与恢复前副本的边界。"""
from contextlib import closing
import os
import sqlite3
import stat

import pytest

from app import backup


def sample(path, name):
    db = sqlite3.connect(path)
    db.executescript("""
        PRAGMA journal_mode = WAL;
        PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE regions (name TEXT);
        CREATE TABLE nodes (id TEXT);
        CREATE TABLE messages (content TEXT);
        CREATE TABLE research_batches (content TEXT);
        CREATE TABLE research_receipts (receipt TEXT);
        CREATE TABLE research_connections (state TEXT, pairing TEXT, secret TEXT UNIQUE);
    """)
    with db:
        db.execute("INSERT INTO regions VALUES (?)", (name,))
        db.execute("INSERT INTO messages VALUES (?)", (name + "-question",))
        db.execute("INSERT INTO research_batches VALUES (?)", (name + "-batch",))
        db.execute("INSERT INTO research_receipts VALUES (?)", (name + "-receipt",))
        db.executemany("INSERT INTO research_connections VALUES (?,?,?)", [
            ("active", None, "synthetic-active"),
            ("paused", None, "synthetic-paused"),
            ("active", "synthetic-pending", None),
        ])
    return db


def verify(path, name, connections=0):
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT name FROM regions").fetchall() == [(name,)]
        assert db.execute("SELECT content FROM messages").fetchall() == [(name + "-question",)]
        assert db.execute("SELECT content FROM research_batches").fetchall() == [(name + "-batch",)]
        assert db.execute("SELECT receipt FROM research_receipts").fetchall() == [(name + "-receipt",)]
        assert db.execute("SELECT count(*) FROM research_connections").fetchone() == (connections,)


def test_wal_backup_keeps_one_consistent_point_and_does_not_revoke_live_grants(tmp_path, monkeypatch):
    source = tmp_path / "live.db"
    clean = backup._clear_access
    with closing(sample(source, "first")) as writer:
        def after_snapshot(snapshot):
            assert snapshot.execute("PRAGMA database_list").fetchone()[2] == ""
            with writer:
                writer.execute("INSERT INTO regions VALUES ('later')")
                writer.execute("INSERT INTO research_batches VALUES ('later-batch')")
            clean(snapshot)

        monkeypatch.setattr(backup, "_clear_access", after_snapshot)
        target = backup.back_up(source, tmp_path / "backup.db")
        verify(target, "first")
        assert b"synthetic-" not in target.read_bytes()
        assert writer.execute("SELECT count(*) FROM research_connections").fetchone() == (3,)
        assert writer.execute("SELECT count(*) FROM research_batches").fetchone() == (2,)
        if os.name == "posix":
            assert stat.S_IMODE(target.stat().st_mode) == 0o600


def test_restore_of_legacy_file_drops_access_from_both_copies_only(tmp_path):
    current, older = tmp_path / "current.db", tmp_path / "older.db"
    with closing(sample(current, "current")), closing(sample(older, "older")):
        safety = backup.restore(current, older)
        verify(current, "older")
        verify(safety, "current")
        verify(older, "older", 3)
        backup.restore(current, safety)
        verify(current, "current")


def test_sanitizing_failure_never_reaches_existing_or_new_destination(tmp_path, monkeypatch):
    current, older = tmp_path / "current.db", tmp_path / "older.db"
    clean = backup._clear_access

    def interrupted(snapshot):
        clean(snapshot)
        if snapshot.execute("SELECT name FROM regions").fetchone() == ("older",):
            raise sqlite3.OperationalError("simulated interruption")

    with closing(sample(current, "current")), closing(sample(older, "older")):
        monkeypatch.setattr(backup, "_clear_access", interrupted)
        for target in (current, tmp_path / "new.db"):
            with pytest.raises(sqlite3.OperationalError, match="interruption"):
                backup.restore(target, older)
        verify(current, "current", 3)
        verify(older, "older", 3)
        assert not (tmp_path / "new.db").exists()


def test_legacy_without_connection_table_and_same_file_guard(tmp_path):
    current = tmp_path / "current.db"
    with closing(sample(current, "live")) as db:
        with pytest.raises(SystemExit, match="正在使用"):
            backup.copy_database(current, current, replace=True)
        verify(current, "live", 3)
        db.execute("DROP TABLE research_connections")
        saved = backup.back_up(current)
        with closing(sqlite3.connect(saved)) as copy:
            assert copy.execute("SELECT content FROM research_batches").fetchone() == ("live-batch",)


async def test_actual_schema_preserves_figure_versions_and_import_receipt_on_reopen(tmp_path):
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from infra.db import init_db
    from infra.repositories.research import ResearchRepository
    from services.research_service import ResearchService

    source, restored = tmp_path / "source.db", tmp_path / "restored.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{source}")
    document = {
        "format": "mindnova-mtl", "version": "0.1", "sourceType": "external-dialogue",
        "streamId": "synthetic-plants", "visibility": "private", "title": "光照记录",
        "language": "zh-CN", "topics": {"plant": "盆栽"}, "mode": "retrospective",
        "batches": [{"batchId": "b1", "previous": None, "title": "位置", "changes": [{
            "id": "q1", "topic": "plant", "kind": "question", "title": "花盆放哪里",
            "summary": "比较东窗和北窗光照。", "links": [], "source": {
                "turn": 1, "role": "user", "turnStartedAt": "2025-01-01T09:00:00Z", "excerpt": "放哪一侧？",
            },
        }]}],
    }
    try:
        await init_db(engine)
        async with AsyncSession(engine) as session:
            service = ResearchService(ResearchRepository(session))
            check = await service.preview({"document": document})
            result = await service.apply({"document": document, "base": check["base"],
                                          "preview": check["preview"], "requestId": "sample"})
            await service.connect(result["id"], {"alias": "samples", "client": "合成", "permissions": ["read"], "days": 1})
        with closing(sqlite3.connect(source)) as db:
            db.executescript("""
              INSERT INTO regions(id,name,root_node_id,created_at) VALUES('r','合成','n',CURRENT_TIMESTAMP);
              INSERT INTO nodes(id,region_id,title,depth,created_at,legacy_unanchored) VALUES('n','r','花盆',0,CURRENT_TIMESTAMP,0);
              INSERT INTO messages(id,node_id,seq,role,content,status,created_at)
              VALUES('m','n',1,'assistant','光照','completed',CURRENT_TIMESTAMP);
              INSERT INTO inline_figures(id,node_id,revision,version,spec,state) VALUES('f','n',2,2,'{}','{"step":2}');
              INSERT INTO inline_figure_versions(figure_id,version,source,state,message_id,slot)
              VALUES('f',1,'model','{"step":1}','m',0),('f',2,'save','{"step":2}',NULL,NULL);
              INSERT INTO inline_figure_edits(figure_id,request_id,fingerprint) VALUES('f','edit','sample');
            """)
            saved = backup.back_up(source)
            assert db.execute("SELECT count(*) FROM research_connections").fetchone() == (1,)
        backup.restore(restored, saved)
    finally:
        await engine.dispose()
    engine = create_async_engine(f"sqlite+aiosqlite:///{restored}")
    try:
        await init_db(engine)
        await init_db(engine)
        async with AsyncSession(engine) as session:
            service = ResearchService(ResearchRepository(session))
            assert (await service.overview())["connections"] == []
            reading = await service.detail(result["id"])
            assert reading["document"] == document
            assert reading["receipts"][0]["receipt"] == result["receipt"]
        with closing(sqlite3.connect(restored)) as db:
            assert db.execute("SELECT revision,state FROM inline_figures").fetchone() == (2, '{"step":2}')
            assert db.execute("SELECT version,state FROM inline_figure_versions ORDER BY version").fetchall() == [
                (1, '{"step":1}'), (2, '{"step":2}'),
            ]
            assert db.execute("SELECT request_id FROM inline_figure_edits").fetchone() == ("edit",)
    finally:
        await engine.dispose()
