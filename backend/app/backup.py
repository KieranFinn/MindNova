"""备份和恢复对话数据。应用开着也能备份：走 SQLite 自己的备份接口，不会拷到写了一半的文件。

应用菜单「文件」里的备份和恢复就是调用这里。也可以在 backend 里直接运行：

    .venv/bin/python -m app.backup                    # 备份到 ~/.deepmind-query/backups/
    .venv/bin/python -m app.backup --to 某处/备份.db
    .venv/bin/python -m app.backup --restore 备份.db   # 恢复前会先把现在的数据另存一份
"""

import argparse
import os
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
        raise SystemExit("这不是 MindNova 的备份")


def _clear_access(snapshot: sqlite3.Connection) -> None:
    """仅改临时副本。新旧格式都保留正文、批次、回执和其他业务表。"""
    snapshot.execute("PRAGMA trusted_schema=OFF")
    schema = snapshot.execute(
        "SELECT type FROM sqlite_master WHERE tbl_name='research_connections' COLLATE NOCASE"
    ).fetchall()
    if not schema:
        return
    if ("table",) not in schema or ("trigger",) in schema:
        raise SystemExit("备份的连接表结构无法核对，未更改现有数据。")
    snapshot.execute("PRAGMA secure_delete=ON")
    snapshot.execute("PRAGMA foreign_keys=OFF")
    with snapshot:
        snapshot.execute("DELETE FROM research_connections")
        if snapshot.execute("SELECT 1 FROM research_connections LIMIT 1").fetchone():
            raise SystemExit("无法清除备份中的连接权限，未更改现有数据。")


def copy_database(source: Path, target: Path, *, replace: bool = False) -> None:
    check(source)
    if target.exists() and source.samefile(target):
        raise SystemExit("这就是正在使用的数据，不用恢复")
    # SQLite 的空文件名创建连接私有的临时库。内存不足时可落到临时文件，关闭后自动释放。
    # 先完整截取源库已提交的 WAL 快照。剔除授权成功前绝不打开目标库写入。
    with closing(sqlite3.connect("")) as snapshot:
        with closing(_open_readonly(source)) as src:
            src.backup(snapshot)
        _clear_access(snapshot)
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        created = None
        try:
            with os.fdopen(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as file:
                created = os.fstat(file.fileno())
        except FileExistsError:
            if not replace:
                raise SystemExit(f"文件已经存在，没有覆盖：{target}") from None
        try:
            # 仍由 SQLite 的单次备份事务替换旧库，保留正在打开的文件和 WAL 的一致性。
            with closing(sqlite3.connect(target)) as dst:
                snapshot.backup(dst)
        except BaseException:
            if created and target.exists() and os.path.samestat(target.stat(), created):
                target.unlink(missing_ok=True)
            raise


def back_up(database: Path, target: Path | None = None) -> Path:
    target = target or _dated(database, "备份")
    if target.exists():
        raise SystemExit(f"文件已经存在，没有覆盖：{target}")
    copy_database(database, target)
    return target


def restore(database: Path, source: Path) -> Path | None:
    """返回恢复前那份数据另存在哪里；原来没有数据就返回空。"""
    check(source)
    if database.exists() and source.samefile(database):
        raise SystemExit("这就是正在使用的数据，不用恢复")
    safety = None
    if database.is_file():
        safety = _dated(database, "恢复前")
        copy_database(database, safety)
    copy_database(source, database, replace=safety is not None)
    return safety


def _dated(database: Path, label: str) -> Path:
    return database.parent / "backups" / f"{label}-{datetime.now():%Y%m%d-%H%M%S-%f}.db"


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="备份或恢复 MindNova 对话和私有研究资料。恢复后需重新配对。")
    parser.add_argument("--to", type=Path, metavar="文件", help="备份到哪里")
    parser.add_argument("--restore", type=Path, metavar="备份文件", help="用这个备份恢复")
    options = parser.parse_args(arguments)
    if options.restore:
        print(restore(database_file(), options.restore) or "")
    else:
        print(back_up(database_file(), options.to))


if __name__ == "__main__":
    main()
