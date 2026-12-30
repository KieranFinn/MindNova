"""只有打开存储管理和核对清理范围时才读。只返回合计和版本，不传输任何正文。"""
import asyncio
import hashlib
import shutil
import sqlite3
from collections import Counter
from contextlib import closing, suppress
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from domain.storage import RegionUsage, StorageUsage
from infra.schema import Base


# 先按区域直接归属，再按所属节点。仅这些从表要经图、题、卡片或关系定位。
# 独立胶囊、外部研究流、配对授权和全局缓存均不属于可清理的区域。
_PARENTS = {
    "inline_figure_versions": ("inline_figures", "figure_id"),
    "inline_figure_edits": ("inline_figures", "figure_id"),
    "mel_sources": ("practice_cases", "case_id"),
    "card_editions": ("knowledge_cards", "card_id"),
    "mkl_sources": ("knowledge_cards", "card_id"),
    "relation_evidence": ("semantic_relations", "relation_id"),
}


def _owner(table):
    if table.name == "regions":
        return "t.id", ""
    if "region_id" in table.c:
        return "t.region_id", ""
    if "node_id" in table.c:
        return "n.region_id", " JOIN nodes n ON n.id=t.node_id"
    if table.name in _PARENTS:
        parent, key = _PARENTS[table.name]
        join = f" JOIN {parent} p ON p.id=t.{key}"
        if "region_id" in Base.metadata.tables[parent].c:
            return "p.region_id", join
        return "n.region_id", join + " JOIN nodes n ON n.id=p.node_id"
    return None


async def region_usage(db: AsyncSession, region_id: str | None = None) -> list[RegionUsage]:
    # SQLite 默认不会为 SELECT 开启读事务。整个面板只读同一快照，清理则沿用区域的写锁。
    if not db.in_transaction():
        await db.execute(text("BEGIN"))
    where = "" if region_id is None else " WHERE id=:id"
    params = {} if region_id is None else {"id": region_id}
    names = dict((await db.execute(text("SELECT id, name FROM regions" + where), params)).all())
    if not names:
        return []
    versions = {key: hashlib.blake2b(digest_size=16) for key in names}
    sizes, nodes, messages = Counter(), Counter(), Counter()
    busy, linked = set(), set()
    for name, table in sorted(Base.metadata.tables.items()):
        owner = _owner(table)
        if not owner:
            continue
        key, joins = owner
        # 标识符只取自本程序的表定义。按行流式读取，不构建第二份会话或导出全文。
        condition = f"{key} IN (SELECT id FROM regions)" if region_id is None else f"{key}=:id"
        sql = f"SELECT {key}, t.* FROM {name} t{joins} WHERE {condition} ORDER BY t.rowid"
        result = await db.stream(text(sql), params, execution_options={"yield_per": 32})
        state = list(result.keys()).index("state") if "state" in result.keys() else None
        async for row in result:
            rid = row[0]
            digest = versions[rid]
            digest.update(name.encode() + b"\0")
            size = 0
            for value in row[1:]:
                if value is None:
                    digest.update(b"-")
                    continue
                data = value if isinstance(value, bytes) else str(value).encode()
                size += len(data)
                digest.update(len(data).to_bytes(8, "big"))
                digest.update(data)
            sizes[rid] += size
            if name == "nodes":
                nodes[rid] += 1
            elif name == "messages":
                messages[rid] += 1
            elif name == "research_region_maps":
                linked.add(rid)
            elif name == "generations" or (name in {"operation_requests", "local_work"} and row[state] == "running"):
                busy.add(rid)
    return sorted((
        RegionUsage(key, name, sizes[key], nodes[key], messages[key], versions[key].hexdigest(),
                    key in busy, key in linked) for key, name in names.items()
    ), key=lambda item: (-item.bytes, item.id))


def _folder_bytes(folder: Path) -> int | None:
    # 仅统计数据库旁应用自管的目录，不追踪软链接，也不搜索用户另存的备份。
    try:
        if folder.is_symlink():
            return None
        if not folder.exists():
            return 0
        return sum(p.stat().st_size for p in folder.rglob("*") if not p.is_symlink() and p.is_file())
    except OSError:
        return None


def _files(path: str):
    if not path:  # 内存库
        return 0, 0, None, None, None
    database = Path(path)
    files = [database.stat()]
    for suffix in ("-wal", "-shm", "-journal"):
        try:
            files.append(Path(path + suffix).stat())
        except FileNotFoundError:
            pass
    allocated = sum(f.st_blocks * 512 for f in files) if hasattr(files[0], "st_blocks") else None
    return (files[0].st_size, sum(f.st_size for f in files[1:]), allocated,
            _folder_bytes(database.parent / "models"), _folder_bytes(database.parent / "backups"))


async def storage_usage(db: AsyncSession) -> StorageUsage:
    regions = await region_usage(db)
    free = await db.scalar(text("PRAGMA freelist_count"))
    page = await db.scalar(text("PRAGMA page_size"))
    path = next(row[2] for row in await db.execute(text("PRAGMA database_list")) if row[1] == "main")
    size, journal, allocated, models, backups = await asyncio.to_thread(_files, path)
    return StorageUsage(regions, sum(r.bytes for r in regions), size, journal, allocated, free * page, models, backups)


def _compact(database: Path) -> None:
    # 独立短超时连接。不创建数据库，不改变主连接的忙等待策略。
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=rw", uri=True, timeout=0.15)) as conn:
        if conn.execute(
            "SELECT EXISTS(SELECT 1 FROM generations) OR "
            "EXISTS(SELECT 1 FROM operation_requests WHERE state='running') OR "
            "EXISTS(SELECT 1 FROM local_work WHERE state='running')"
        ).fetchone()[0]:
            return
        if conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
            return
        if not conn.execute("PRAGMA freelist_count").fetchone()[0]:
            return
        if shutil.disk_usage(database.parent).free <= 2 * database.stat().st_size:
            return
        conn.execute("VACUUM")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")


async def reclaim_space(db: AsyncSession) -> None:
    # 只在手动清理提交后尝试归还磁盘空间。锁冲突或空间不足时空页留给 SQLite 复用。
    if db.in_transaction():
        return
    with suppress(SQLAlchemyError, OSError, sqlite3.Error):
        path = next(row[2] for row in await db.execute(text("PRAGMA database_list")) if row[1] == "main")
        if path:
            await asyncio.to_thread(_compact, Path(path))
