from collections import defaultdict
from pathlib import Path

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import settings

Base = declarative_base()
# hide_parameters：数据库报错时，日志里不带出对话内容
engine = create_async_engine(settings.database_url, hide_parameters=True)
AsyncSessionLocal = sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


class DBRegion(Base):
    __tablename__ = "regions"
    id = Column(String, primary_key=True)
    name = Column(String(20), nullable=False)
    description = Column(Text, nullable=True)
    color = Column(Text, nullable=True)
    tags = Column(Text, nullable=True)
    root_node_id = Column(String, nullable=False)
    created_at = Column(DateTime, nullable=False)
    last_active_at = Column(DateTime, nullable=True)


class DBNode(Base):
    __tablename__ = "nodes"
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    parent_id = Column(String, nullable=True, index=True)
    fork_message_id = Column(String, nullable=True)
    legacy_unanchored = Column(Boolean, nullable=False, default=False)
    virtual = Column(Boolean, nullable=False, default=False, server_default="0")
    suggested_question = Column(Text, nullable=True)
    abstraction_reason = Column(Text, nullable=True)
    title = Column(String(20), nullable=False)
    depth = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False)
    last_active_at = Column(DateTime, nullable=True)


class DBMessage(Base):
    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("node_id", "seq", name="uq_messages_node_seq"),
        UniqueConstraint("node_id", "request_id", "role", name="uq_messages_node_request_role"),
        Index("ix_messages_node_seq", "node_id", "seq"),
    )
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    seq = Column(Integer, nullable=False)
    role = Column(String(10), nullable=False)
    content = Column(Text, nullable=False)
    status = Column(String(16), nullable=False, default="completed")
    request_id = Column(String(64), nullable=True)
    context_trace = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False)


class DBNodeSummary(Base):
    __tablename__ = "node_summaries"
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    content = Column(Text, nullable=False)
    message_count = Column(Integer, nullable=False, default=0)
    through_seq = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False)


class DBEdge(Base):
    __tablename__ = "edges"
    id = Column(String, primary_key=True)
    source = Column(String, nullable=False)
    target = Column(String, nullable=False)
    region_id = Column(String, nullable=False, index=True)


class DBKnowledgePoint(Base):
    __tablename__ = "knowledge_points"
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    content = Column(Text, nullable=False)
    summary = Column(Text, nullable=True)
    source_node_id = Column(String, nullable=True)
    created_at = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, nullable=True)


class DBLLMCache(Base):
    __tablename__ = "llm_cache"
    __table_args__ = (
        Index("idx_llm_cache_lookup", "session_id", "model", "messages_hash"),
    )
    id = Column(String, primary_key=True)
    session_id = Column(String, nullable=False)
    model = Column(String, nullable=False)
    messages_hash = Column(String, nullable=False)
    response = Column(Text, nullable=False)
    created_at = Column(DateTime, nullable=True)
    last_accessed_at = Column(DateTime, nullable=True)


class DBGeneration(Base):
    __tablename__ = "generations"
    node_id = Column(String, primary_key=True)
    request_id = Column(String(64), nullable=False, unique=True)
    created_at = Column(DateTime, nullable=False)


class DBLayout(Base):
    __tablename__ = "node_layouts"
    region_id = Column(String, primary_key=True)
    node_id = Column(String, primary_key=True)
    x = Column(Float, nullable=False)
    y = Column(Float, nullable=False)


class DBKnowledgeCard(Base):
    __tablename__ = "knowledge_cards"
    __table_args__ = (
        UniqueConstraint("source_message_id", "normalized_content", name="uq_knowledge_source_content"),
        Index("ix_knowledge_region_node", "region_id", "node_id"),
    )
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False)
    node_id = Column(String, nullable=False)
    source_message_id = Column(String, nullable=False)
    content = Column(Text, nullable=False)
    normalized_content = Column(Text, nullable=False)
    created_at = Column(DateTime, nullable=False)


class DBReport(Base):
    __tablename__ = "reports"
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    content = Column(Text, nullable=False)
    stale = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, nullable=False)


class DBStep(Base):
    __tablename__ = "region_steps"
    # 序号只增不减，删过区域也不会被重新用上
    __table_args__ = {"sqlite_autoincrement": True}
    seq = Column(Integer, primary_key=True, autoincrement=True)
    region_id = Column(String, nullable=False, index=True)
    kind = Column(String(16), nullable=False)
    node_id = Column(String, nullable=True)
    data = Column(Text, nullable=False)
    inferred = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, nullable=False)


async def _columns(conn, table: str) -> set[str]:
    rows = await conn.execute(text(f"PRAGMA table_info({table})"))
    return {row[1] for row in rows}


async def _backfill_v1_hierarchy(conn, backfill_depth: bool) -> None:
    rows = (
        await conn.execute(text("SELECT id, region_id, parent_id, created_at FROM nodes"))
    ).all()
    nodes = {row[0]: row for row in rows}
    depths: dict[str, int] = {}
    visiting: set[str] = set()

    def node_depth(node_id: str) -> int:
        if node_id in depths:
            return depths[node_id]
        if node_id in visiting:
            raise ValueError("Legacy node ancestry contains a cycle")
        row = nodes.get(node_id)
        if row is None:
            raise ValueError(f"Legacy parent node does not exist: {node_id}")
        visiting.add(node_id)
        parent_id = row[2]
        if parent_id is None:
            depth = 0
        else:
            parent = nodes.get(parent_id)
            if parent is None or parent[1] != row[1]:
                raise ValueError(f"Legacy node has an invalid parent: {node_id}")
            depth = node_depth(parent_id) + 1
        visiting.remove(node_id)
        depths[node_id] = depth
        return depth

    for node_id in nodes:
        node_depth(node_id)
    if backfill_depth:
        for node_id, depth in depths.items():
            await conn.execute(
                text("UPDATE nodes SET depth = :depth WHERE id = :id"),
                {"depth": depth, "id": node_id},
            )

    region_rows = (await conn.execute(text("SELECT id, root_node_id FROM regions"))).all()
    for region_id, current_root in region_rows:
        if current_root:
            continue
        roots = sorted(
            (row for row in rows if row[1] == region_id and row[2] is None),
            key=lambda row: (str(row[3] or ""), row[0]),
        )
        if roots:
            await conn.execute(
                text("UPDATE regions SET root_node_id = :root_id WHERE id = :region_id"),
                {"root_id": roots[0][0], "region_id": region_id},
            )


def ensure_abstraction_columns(conn) -> None:
    """启动和命令行导入都可能最先打开旧版数据库。"""
    columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(nodes)")}
    for name, ddl in (
        ("virtual", "BOOLEAN NOT NULL DEFAULT 0"),
        ("suggested_question", "TEXT"),
        ("abstraction_reason", "TEXT"),
    ):
        if name not in columns:
            conn.exec_driver_sql(f"ALTER TABLE nodes ADD COLUMN {name} {ddl}")


async def _upgrade_existing_tables(conn) -> None:
    await conn.run_sync(ensure_abstraction_columns)
    region_columns = await _columns(conn, "regions")
    for name, ddl in (
        ("color", "TEXT"),
        ("tags", "TEXT"),
        ("root_node_id", "VARCHAR"),
        ("last_active_at", "DATETIME"),
    ):
        if name not in region_columns:
            await conn.execute(text(f"ALTER TABLE regions ADD COLUMN {name} {ddl}"))

    node_columns = await _columns(conn, "nodes")
    needs_depth = "depth" not in node_columns
    needs_legacy_flag = "legacy_unanchored" not in node_columns
    for name, ddl in (
        ("fork_message_id", "VARCHAR"),
        ("legacy_unanchored", "BOOLEAN DEFAULT 0"),
        ("depth", "INTEGER"),
        ("last_active_at", "DATETIME"),
    ):
        if name not in node_columns:
            await conn.execute(text(f"ALTER TABLE nodes ADD COLUMN {name} {ddl}"))
    if needs_legacy_flag:
        await conn.execute(
            text("UPDATE nodes SET legacy_unanchored = 1 WHERE parent_id IS NOT NULL")
        )
    await _backfill_v1_hierarchy(conn, needs_depth)

    message_columns = await _columns(conn, "messages")
    for name, ddl in (
        ("seq", "INTEGER"),
        ("status", "VARCHAR(16) DEFAULT 'completed'"),
        ("request_id", "VARCHAR(64)"),
        ("context_trace", "TEXT"),
    ):
        if name not in message_columns:
            await conn.execute(text(f"ALTER TABLE messages ADD COLUMN {name} {ddl}"))
    await conn.execute(text("UPDATE messages SET status = 'completed' WHERE status IS NULL"))
    # 旧版没记活动时间，用最后一条消息的时间补上，区域才能按最近活动排序
    await conn.execute(
        text(
            "UPDATE regions SET last_active_at = (SELECT MAX(messages.created_at) FROM messages "
            "JOIN nodes ON messages.node_id = nodes.id WHERE nodes.region_id = regions.id) "
            "WHERE last_active_at IS NULL"
        )
    )

    needs_seq = "seq" not in message_columns
    if needs_seq:
        rows = (
            await conn.execute(
                text("SELECT id, node_id FROM messages ORDER BY node_id, created_at, id")
            )
        ).all()
        sequences: defaultdict[str, int] = defaultdict(int)
        for message_id, node_id in rows:
            sequences[node_id] += 1
            await conn.execute(
                text("UPDATE messages SET seq = :seq WHERE id = :id"),
                {"seq": sequences[node_id], "id": message_id},
            )
    else:
        await conn.execute(text("UPDATE messages SET seq = 0 WHERE seq IS NULL"))
        rows = (await conn.execute(text("SELECT DISTINCT node_id FROM messages WHERE seq = 0"))).all()
        for (node_id,) in rows:
            messages = (
                await conn.execute(
                    text("SELECT id FROM messages WHERE node_id = :node_id ORDER BY created_at, id"),
                    {"node_id": node_id},
                )
            ).all()
            used = {
                row[0]
                for row in (
                    await conn.execute(
                        text("SELECT seq FROM messages WHERE node_id = :node_id AND seq > 0"),
                        {"node_id": node_id},
                    )
                ).all()
            }
            next_seq = 1
            for (message_id,) in messages:
                row_seq = (
                    await conn.execute(text("SELECT seq FROM messages WHERE id = :id"), {"id": message_id})
                ).scalar()
                if row_seq:
                    continue
                while next_seq in used:
                    next_seq += 1
                await conn.execute(
                    text("UPDATE messages SET seq = :seq WHERE id = :id"),
                    {"seq": next_seq, "id": message_id},
                )
                used.add(next_seq)

    summary_columns = await _columns(conn, "node_summaries")
    if "through_seq" not in summary_columns:
        await conn.execute(text("ALTER TABLE node_summaries ADD COLUMN through_seq INTEGER DEFAULT 0"))
    await conn.execute(
        text(
            "UPDATE node_summaries SET through_seq = MIN(message_count, "
            "(SELECT COALESCE(MAX(seq), 0) FROM messages WHERE messages.node_id = node_summaries.node_id)) "
            "WHERE through_seq IS NULL OR through_seq = 0"
        )
    )


def _prepare_folder(database: str | None) -> None:
    """第一次启动时建好存数据的文件夹，只有本人能打开。"""
    if database and database != ":memory:":
        Path(database).parent.mkdir(parents=True, exist_ok=True, mode=0o700)


async def init_db(engine_to_init: AsyncEngine | None = None) -> None:
    target = engine_to_init or engine
    _prepare_folder(target.url.database)
    async with target.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await _upgrade_existing_tables(conn)
        for statement in (
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_node_seq ON messages (node_id, seq)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_node_request_role ON messages (node_id, request_id, role)",
            "CREATE INDEX IF NOT EXISTS ix_messages_node_id ON messages (node_id)",
            "CREATE INDEX IF NOT EXISTS ix_node_summaries_node_id ON node_summaries (node_id)",
        ):
            await conn.execute(text(statement))
        await conn.execute(
            text("UPDATE messages SET status = 'interrupted' WHERE status = 'generating'")
        )
        await conn.execute(text("DELETE FROM generations"))
        # 没有演化记录的旧版本删掉区域时，不会顺手删掉这些
        await conn.execute(text("DELETE FROM region_steps WHERE region_id NOT IN (SELECT id FROM regions)"))
    async with target.connect() as conn:
        await conn.execute(text("PRAGMA journal_mode = WAL"))
        await conn.commit()


async def get_db() -> AsyncSession:
    async with AsyncSessionLocal() as session:
        yield session
