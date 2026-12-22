"""数据放在哪、旧库怎么升级、备份恢复靠不靠得住。"""

import sqlite3
import stat
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app import backup
from app.config import ROOT_DIR, Settings
from infra.db import init_db
from infra.migration import migrate_v1
from infra.repositories import MessageRepository, NodeRepository, RegionRepository
from scripts.generate_v1 import generate

def test_conversations_and_keys_live_outside_the_project_folder():
    defaults = Settings(_env_file=None)
    fields = Settings.model_fields
    database = Path(fields["database_url"].default.removeprefix("sqlite+aiosqlite:///"))
    assert not database.is_relative_to(ROOT_DIR)
    assert not Path(fields["model_settings_path"].default).is_relative_to(ROOT_DIR)
    assert defaults.max_context_tokens == 16000


async def test_database_errors_do_not_print_conversations():
    from sqlalchemy import text

    from infra.db import engine

    with pytest.raises(Exception) as caught:
        async with engine.connect() as connection:
            await connection.execute(text("INSERT INTO missing VALUES (:content)"), {"content": "私密的对话"})
    assert "missing" in str(caught.value) and "私密的对话" not in str(caught.value)


async def test_first_start_creates_a_private_folder(tmp_path):
    folder = tmp_path / "home" / ".deepmind-query"
    engine = create_async_engine(f"sqlite+aiosqlite:///{folder / 'deep_mind.db'}")
    await init_db(engine)
    await engine.dispose()
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700


async def test_database_from_the_previous_version_keeps_working(tmp_path):
    """上一版没有“小票”这一列，也只存一份摘要。升级后旧回答照常可读，小票为空。"""
    path = tmp_path / "old.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    await engine.dispose()
    with sqlite3.connect(path) as db:
        db.execute("ALTER TABLE messages DROP COLUMN context_trace")
        db.execute("INSERT INTO regions (id, name, root_node_id, created_at) VALUES ('r', '旧区域', 'n', '2026-05-01 08:00:00')")
        db.execute("INSERT INTO nodes (id, region_id, title, depth, created_at, legacy_unanchored) VALUES ('n', 'r', '旧节点', 0, '2026-05-01 08:00:00', 0)")
        db.execute("INSERT INTO messages (id, node_id, seq, role, content, status, created_at) VALUES ('m', 'n', 1, 'user', '旧问题', 'completed', '2026-05-02 09:30:00')")

    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    async with AsyncSession(engine) as db:
        [message] = await MessageRepository(db).get_by_node("n")
        assert (message.content, message.context) == ("旧问题", None)
        [region] = await RegionRepository(db).list_all()
        assert str(region.last_active_at).startswith("2026-05-02 09:30"), "活动时间用最后一条消息补上"
    await engine.dispose()


async def test_long_v1_titles_survive_migration(tmp_path):
    source, target = tmp_path / "v1.db", tmp_path / "new.db"
    generate(source)
    long_name = "一个在旧版里允许、但超过了二十个字的区域名称示例"
    with sqlite3.connect(source) as db:
        db.execute("UPDATE regions SET name = ?", (long_name,))
        db.execute("UPDATE nodes SET title = ? WHERE id = 'child-v1'", (long_name,))
    migrate_v1(source, target)
    engine = create_async_engine(f"sqlite+aiosqlite:///{target}")
    await init_db(engine)
    async with AsyncSession(engine) as db:
        [region] = await RegionRepository(db).list_all()
        titles = {node.id: node.title for node in await NodeRepository(db).get_by_region(region.id)}
    await engine.dispose()
    assert region.name == long_name and titles["child-v1"] == long_name


@pytest.fixture
def live_database(tmp_path):
    """应用开着时的样子：WAL 模式，最新内容还没并回主文件。"""
    path = tmp_path / "deep_mind.db"
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("PRAGMA wal_autocheckpoint = 0")
    db.executescript("CREATE TABLE regions (name TEXT); CREATE TABLE nodes (id TEXT); CREATE TABLE messages (id TEXT);")
    db.execute("INSERT INTO regions VALUES ('第一版')")
    db.commit()
    yield path, db
    db.close()


def regions(path):
    with sqlite3.connect(path) as db:
        return [row[0] for row in db.execute("SELECT name FROM regions")]


def test_backup_and_restore_while_the_app_is_open(live_database, tmp_path):
    path, db = live_database
    saved = backup.back_up(path, tmp_path / "saved.db")
    assert regions(saved) == ["第一版"]
    with pytest.raises(SystemExit, match="已经存在"):
        backup.back_up(path, saved)

    db.execute("INSERT INTO regions VALUES ('备份之后写的')")
    db.commit()
    safety = backup.restore(path, saved)
    assert regions(path) == ["第一版"]
    assert regions(safety) == ["第一版", "备份之后写的"], "恢复前的那份必须包含还没并回主文件的最新内容"


def test_restoring_the_wrong_file_changes_nothing(live_database, tmp_path):
    """在“打开”窗口里选错文件很常见，绝不能因此丢掉现在的对话。"""
    path, _ = live_database
    broken = tmp_path / "broken.db"
    broken.write_bytes(b"SQLite format 3\x00" + b"\x00" * 200)
    photo = tmp_path / "photo.db"
    photo.write_bytes(b"not a database at all, just some bytes" * 50)
    stranger = tmp_path / "stranger.db"
    with sqlite3.connect(stranger) as db:
        db.execute("CREATE TABLE users (name TEXT)")
    for wrong, reason in ((broken, "损坏"), (photo, "损坏"), (stranger, "不是 DeepMind Query"),
                          (tmp_path / "missing.db", "找不到"), (path, "正在使用")):
        with pytest.raises(SystemExit, match=reason):
            backup.restore(path, wrong)
    assert regions(path) == ["第一版"]
    assert not (tmp_path / "backups").exists(), "没有真的恢复，就不该留下“恢复前”的副本"
