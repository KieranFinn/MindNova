import sqlite3

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from infra.db import init_db
from infra.migration import MigrationConflictError, MigrationError, checksum, migrate_v1
from scripts.generate_v1 import generate


TABLES = ("regions", "nodes", "edges", "messages", "knowledge_points", "llm_cache", "node_summaries")


def counts(path):
    with sqlite3.connect(path) as db:
        return {table: db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for table in TABLES}


def test_t8_import_idempotence_content_and_source_protection(tmp_path):
    source = tmp_path / "v1.db"
    target = tmp_path / "target.db"
    generate(source)
    before = checksum(source)
    first = migrate_v1(source, target)
    second = migrate_v1(source, target)
    assert first["source_sha256_before"] == first["source_sha256_after"] == before
    assert second["source_sha256_after"] == before
    assert first["source_counts"] == first["target_counts"]
    assert second["source_counts"] == second["target_counts"]
    assert first["content_consistent"] is True and first["relations_valid"] is True
    assert sum(second["inserted_counts"].values()) == 0
    assert counts(target) == {
        "regions": 1, "nodes": 2, "edges": 1, "messages": 6,
        "knowledge_points": 1, "llm_cache": 1, "node_summaries": 0,
    }
    with sqlite3.connect(target) as db:
        assert db.execute("SELECT content FROM messages WHERE id='m2-v1'").fetchone()[0] == "旧回答一"
        assert db.execute("SELECT seq FROM messages WHERE id='m4-v1'").fetchone()[0] == 4
        assert db.execute("SELECT legacy_unanchored, depth FROM nodes WHERE id='child-v1'").fetchone() == (1, 1)
        assert db.execute("SELECT root_node_id, color, tags FROM regions WHERE id='region-v1'").fetchone() == (
            "root-v1", "#336699", '["legacy","migration"]'
        )
        assert db.execute("SELECT source, target FROM edges WHERE id='edge-v1'").fetchone() == ("root-v1", "child-v1")
        assert db.execute("SELECT content, summary FROM knowledge_points WHERE id='knowledge-v1'").fetchone() == (
            "旧知识点原文", "旧知识点摘要"
        )
        assert db.execute("SELECT response FROM llm_cache WHERE id='cache-v1'").fetchone()[0] == "旧缓存响应"


def test_import_into_previous_schema_before_new_app_has_started(tmp_path):
    source, target = tmp_path / "v1.db", tmp_path / "target.db"
    generate(source)
    migrate_v1(source, target)
    with sqlite3.connect(target) as db:
        for column in ("virtual", "suggested_question", "abstraction_reason"):
            db.execute(f"ALTER TABLE nodes DROP COLUMN {column}")
    result = migrate_v1(source, target)
    assert sum(result["inserted_counts"].values()) == 0
    with sqlite3.connect(target) as db:
        assert db.execute("SELECT DISTINCT virtual, suggested_question, abstraction_reason FROM nodes").fetchall() == [(0, None, None)]


def test_t8_orphan_rejected_before_target_creation(tmp_path):
    source = tmp_path / "orphan.db"
    target = tmp_path / "target.db"
    generate(source, orphan=True)
    before = checksum(source)
    with pytest.raises(MigrationError, match="orphan"):
        migrate_v1(source, target)
    assert not target.exists()
    assert checksum(source) == before


def test_t8_injected_write_failure_rolls_back_and_source_is_unchanged(tmp_path):
    source = tmp_path / "v1.db"
    target = tmp_path / "target.db"
    generate(source)
    before = checksum(source)
    with pytest.raises(MigrationError, match="Injected"):
        migrate_v1(source, target, fail_after=5)
    assert counts(target) == {table: 0 for table in TABLES}
    assert checksum(source) == before


@pytest.mark.asyncio
async def test_incremental_upgrade_is_repeatable_and_backfills_seq(tmp_path):
    path = tmp_path / "upgrade.db"
    generate(path)
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    await init_db(engine)
    await engine.dispose()
    assert counts(path) == {
        "regions": 1, "nodes": 2, "edges": 1, "messages": 6,
        "knowledge_points": 1, "llm_cache": 1, "node_summaries": 0,
    }
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT COUNT(DISTINCT seq) FROM messages WHERE node_id='root-v1'").fetchone()[0] == 4
        assert db.execute("SELECT legacy_unanchored FROM nodes WHERE id='child-v1'").fetchone()[0] == 1
        assert db.execute("SELECT depth FROM nodes WHERE id='child-v1'").fetchone()[0] == 1
        assert db.execute("SELECT root_node_id FROM regions WHERE id='region-v1'").fetchone()[0] == "root-v1"


@pytest.mark.parametrize(
    ("table", "row_id", "field", "value"),
    [
        ("regions", "region-v1", "name", "被篡改的区域"),
        ("nodes", "root-v1", "title", "被篡改的节点"),
        ("messages", "m2-v1", "content", "相同 ID 不同内容"),
        ("edges", "edge-v1", "target", "root-v1"),
        ("knowledge_points", "knowledge-v1", "content", "被篡改的知识"),
        ("llm_cache", "cache-v1", "response", "被篡改的缓存"),
    ],
)
def test_same_id_different_content_reports_conflict_without_overwrite(
    tmp_path, table, row_id, field, value
):
    source = tmp_path / "v1.db"
    target = tmp_path / "target.db"
    generate(source)
    migrate_v1(source, target)
    with sqlite3.connect(target) as db:
        db.execute(f"UPDATE {table} SET {field} = ? WHERE id = ?", (value, row_id))
    before_source = checksum(source)

    with pytest.raises(MigrationConflictError) as caught:
        migrate_v1(source, target)

    conflict = next(item for item in caught.value.conflicts if item["table"] == table)
    assert conflict["id"] == row_id and conflict["field"] == field
    assert conflict["target_value"] == value
    assert caught.value.report["status"] == "conflict"
    assert caught.value.report["conflict_count"] == len(caught.value.conflicts)
    assert checksum(source) == before_source
    with sqlite3.connect(target) as db:
        assert db.execute(f"SELECT {field} FROM {table} WHERE id = ?", (row_id,)).fetchone()[0] == value


def test_optional_summary_extension_uses_visible_message_sequence(tmp_path):
    source = tmp_path / "v1-with-summary.db"
    target = tmp_path / "target.db"
    generate(source)
    with sqlite3.connect(source) as db:
        db.execute(
            """
            CREATE TABLE node_summaries (
                id TEXT PRIMARY KEY, node_id TEXT NOT NULL, content TEXT NOT NULL,
                message_count INTEGER NOT NULL, created_at TEXT NOT NULL
            )
            """
        )
        db.execute(
            "INSERT INTO node_summaries VALUES (?, ?, ?, ?, ?)",
            ("summary-v1", "root-v1", "旧摘要", 2, "2024-01-01T00:08:00"),
        )
    result = migrate_v1(source, target)
    assert result["content_consistent"] is True
    with sqlite3.connect(target) as db:
        assert db.execute("SELECT through_seq FROM node_summaries WHERE id='summary-v1'").fetchone()[0] == 2
