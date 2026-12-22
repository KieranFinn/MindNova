"""备份和恢复对话数据。应用开着也能备份：走 SQLite 自己的备份接口，不会拷到写了一半的文件。

应用菜单「文件」里的备份和恢复就是调用这里。也可以在 backend 里直接运行：

    .venv/bin/python -m app.backup                    # 备份到 ~/.deepmind-query/backups/
    .venv/bin/python -m app.backup --to 某处/备份.db
    .venv/bin/python -m app.backup --restore 备份.db   # 恢复前会先把现在的数据另存一份
"""

import argparse
import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path

from sqlalchemy.engine import make_url

from app.config import settings

OUR_TABLES = {"regions", "nodes", "messages"}


def database_file() -> Path:
    return Path(make_url(settings.database_url).database or "")


def _open_readonly(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)


def check(source: Path) -> None:
    """不是我们的数据、或者已经损坏，就在动手之前说清楚。"""
    if not source.is_file():
        raise SystemExit(f"找不到文件：{source}")
    try:
        with closing(_open_readonly(source)) as db:
            result = db.execute("PRAGMA integrity_check").fetchone()[0]
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    except sqlite3.DatabaseError:
        raise SystemExit("这个文件不是数据库，或者已经损坏") from None
    if result != "ok":
        raise SystemExit("这个文件已经损坏，没有继续")
    if not OUR_TABLES <= tables:
        raise SystemExit("这不是 DeepMind Query 的备份")


def copy_database(source: Path, target: Path) -> None:
    check(source)
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(_open_readonly(source)) as src, closing(sqlite3.connect(target)) as dst:
        src.backup(dst)


def back_up(database: Path, target: Path | None = None) -> Path:
    target = target or _dated(database, "备份")
    if target.exists():
        raise SystemExit(f"文件已经存在，没有覆盖：{target}")
    copy_database(database, target)
    return target


def restore(database: Path, source: Path) -> Path | None:
    """返回恢复前那份数据另存在哪里；原来没有数据就返回空。"""
    check(source)
    if source.resolve() == database.resolve():
        raise SystemExit("这就是正在使用的数据，不用恢复")
    safety = None
    if database.is_file():
        safety = _dated(database, "恢复前")
        copy_database(database, safety)
    copy_database(source, database)
    return safety


def _dated(database: Path, label: str) -> Path:
    return database.parent / "backups" / f"{label}-{datetime.now():%Y%m%d-%H%M%S-%f}.db"


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="备份或恢复 DeepMind Query 的对话数据")
    parser.add_argument("--to", type=Path, metavar="文件", help="备份到哪里")
    parser.add_argument("--restore", type=Path, metavar="备份文件", help="用这个备份恢复")
    options = parser.parse_args(arguments)
    if options.restore:
        print(restore(database_file(), options.restore) or "")
    else:
        print(back_up(database_file(), options.to))


if __name__ == "__main__":
    main()
