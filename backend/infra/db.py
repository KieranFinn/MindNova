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
from sqlalchemy.orm import sessionmaker

from app.config import settings
from infra.schema import Base
from infra.study_upgrade import ensure_study
from infra.sqlite_session import SQLiteSession
from infra.upgrade import ensure_figures, ensure_links, ensure_practices, ensure_merges, upgrade_existing_tables

# hide_parameters：数据库报错时，日志里不带出对话内容
engine = create_async_engine(settings.database_url, hide_parameters=True)
AsyncSessionLocal = sessionmaker(bind=engine, class_=SQLiteSession, expire_on_commit=False)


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


class DBLink(Base):
    __tablename__ = "links"
    source_id = Column(String, primary_key=True)
    target_id = Column(String, primary_key=True, index=True)
    region_id = Column(String, nullable=False, index=True)
    kind = Column(String(16), nullable=False)
    through = Column(String, nullable=True)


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


class DBFigure(Base):
    __tablename__ = "inline_figures"
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    revision = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False)
    spec = Column(Text, nullable=False)
    state = Column(Text, nullable=False)


class DBFigureVersion(Base):
    """从首个结构修订起，保存图形变化的版本。后续只改参数时沿用上一份图形。"""

    __tablename__ = "inline_figure_versions"
    __table_args__ = (UniqueConstraint("message_id", "slot", name="uq_figure_slot"),)
    figure_id = Column(String, primary_key=True)
    version = Column(Integer, primary_key=True)
    source = Column(String, nullable=False)
    state = Column(Text, nullable=False)
    spec = Column(Text, nullable=True)
    message_id = Column(String, nullable=True)
    slot = Column(Integer, nullable=True)


class DBFigureEdit(Base):
    __tablename__ = "inline_figure_edits"
    figure_id = Column(String, primary_key=True)
    request_id = Column(String(64), primary_key=True)
    fingerprint = Column(String(32), nullable=False)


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


class DBSemanticRelation(Base):
    """只存用户确认的知识联系，不能当作分支来源。"""

    __tablename__ = "semantic_relations"
    __table_args__ = (UniqueConstraint("region_id", "from_id", "to_id", "kind", name="uq_semantic_relation"),)
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    from_id = Column(String, nullable=False, index=True)
    to_id = Column(String, nullable=False, index=True)
    kind = Column(String(16), nullable=False)
    reason = Column(Text, nullable=False)
    method = Column(String(32), nullable=False)
    status = Column(String(16), nullable=False)
    version = Column(Integer, nullable=False)
    created_at = Column(DateTime, nullable=False)
    from_condition = Column(Text, nullable=False)
    to_condition = Column(Text, nullable=False)
    mechanism = Column(Text, nullable=False)


class DBRelationEvidence(Base):
    __tablename__ = "relation_evidence"
    relation_id = Column(String, primary_key=True)
    side = Column(String(4), primary_key=True)
    ordinal = Column(Integer, primary_key=True)
    message_id = Column(String, nullable=False, index=True)
    start = Column(Integer, nullable=False)
    end = Column(Integer, nullable=False)
    revision = Column(String(64), nullable=False)
    exact = Column(Boolean, nullable=False, server_default="0")


class DBRelationDismissal(Base):
    __tablename__ = "relation_dismissals"
    __table_args__ = (UniqueConstraint("region_id", "from_id", "to_id", "evidence_revision", name="uq_dismissal"),)
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    from_id = Column(String, nullable=False, index=True)
    to_id = Column(String, nullable=False, index=True)
    evidence_revision = Column(String(64), nullable=False)
    created_at = Column(DateTime, nullable=False)
    refs = Column(Text, nullable=False)


class DBMerge(Base):
    __tablename__ = "merges"
    id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    result_id = Column(String, nullable=False, unique=True)
    question = Column(Text, nullable=False)
    # 摘要、分歧和它们的依据。依据只记在哪条消息的哪一段，不抄原话
    content = Column(Text, nullable=False)
    created_at = Column(DateTime, nullable=False)
    dissolved_at = Column(DateTime, nullable=True)


class DBMergeMember(Base):
    """正在进行的融合占着哪些节点。一个节点只能占一次，消解时放开。"""

    __tablename__ = "merge_members"
    node_id = Column(String, primary_key=True)
    merge_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False, index=True)
    role = Column(String(8), nullable=False)


class DBOperation(Base):
    """会花钱的请求做到了哪一步。不存发出去的内容，只存一个认得出“换了内容”的指纹。"""

    __tablename__ = "operation_requests"
    request_id = Column(String(64), primary_key=True)
    region_id = Column(String, nullable=False, index=True)
    action = Column(String(24), nullable=False)
    fingerprint = Column(String(64), nullable=False)
    state = Column(String(16), nullable=False)
    result_id = Column(String(64), nullable=True)
    error_code = Column(String(40), nullable=True)
    created_at = Column(DateTime, nullable=False)


class DBPlacement(Base):
    """放在图谱独立区里的节点。不在这张表里的都在主图上。"""

    __tablename__ = "node_placements"
    node_id = Column(String, primary_key=True)
    region_id = Column(String, nullable=False, index=True)


class DBGraphView(Base):
    __tablename__ = "graph_views"
    region_id = Column(String, primary_key=True)
    view = Column(String(16), primary_key=True)
    version = Column(Integer, nullable=False)
    content = Column(Text, nullable=False)


class DBGraphPosition(Base):
    __tablename__ = "graph_positions"
    region_id = Column(String, primary_key=True)
    view = Column(String(16), primary_key=True)
    node_id = Column(String, primary_key=True, index=True)
    x = Column(Float, nullable=False)
    y = Column(Float, nullable=False)


class DBCapsuleAdoption(Base):
    """同一胶囊只有一笔尚未撤回的收纳。重复操作按已完成的请求编号识别。"""

    __tablename__ = "capsule_adoptions"
    __table_args__ = (Index("uq_capsule_held", "node_id", unique=True, sqlite_where=text("returned_by IS NULL")),)
    step_seq = Column(Integer, primary_key=True, autoincrement=False)
    node_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False, index=True)
    revision = Column(String(64), nullable=False)
    returned_by = Column(String(64), nullable=True, unique=True)


class DBDiagram(Base):
    __tablename__ = "diagrams"
    id = Column(String, primary_key=True)
    node_id = Column(String, nullable=False, index=True)
    region_id = Column(String, nullable=False, index=True)
    schema_version = Column(Integer, nullable=False)
    template = Column(String(16), nullable=False)
    spec = Column(Text, nullable=False)
    source_refs = Column(Text, nullable=False)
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


def _prepare_folder(database: str | None) -> None:
    """第一次启动时建好存数据的文件夹，只有本人能打开。"""
    if database and database != ":memory:":
        Path(database).parent.mkdir(parents=True, exist_ok=True, mode=0o700)


async def init_db(engine_to_init: AsyncEngine | None = None) -> None:
    target = engine_to_init or engine
    _prepare_folder(target.url.database)
    async with target.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await upgrade_existing_tables(conn)
        await conn.run_sync(ensure_links)
        await conn.run_sync(ensure_merges)
        await conn.run_sync(ensure_figures)
        await conn.run_sync(ensure_practices)
        await conn.run_sync(ensure_study)
        for statement in (
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_node_seq ON messages (node_id, seq)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_node_request_role ON messages (node_id, request_id, role)",
            "CREATE INDEX IF NOT EXISTS ix_messages_node_id ON messages (node_id)",
            "CREATE INDEX IF NOT EXISTS ix_figure_anchors ON inline_figure_versions(figure_id, version) WHERE message_id IS NOT NULL",
            "CREATE INDEX IF NOT EXISTS ix_node_summaries_node_id ON node_summaries (node_id)",
        ):
            await conn.execute(text(statement))
        await conn.execute(
            text("UPDATE messages SET status = 'interrupted' WHERE status = 'generating'")
        )
        await conn.execute(text("DELETE FROM generations"))
        # 上次正做到一半就退出了：说不清模型收没收费，如实写成未知，不替人重发
        await conn.execute(text("UPDATE operation_requests SET state = 'unknown' WHERE state = 'running'"))
        await conn.execute(text("DELETE FROM operation_requests WHERE created_at < datetime('now', '-30 days')"))
        # 旧版本不认识的几张表，它删节点、删区域时不会顺手清掉
        await conn.execute(text("DELETE FROM node_placements WHERE node_id NOT IN (SELECT id FROM nodes)"))
        await conn.execute(text("DELETE FROM region_steps WHERE region_id NOT IN (SELECT id FROM regions)"))
        await conn.execute(text(
            "DELETE FROM capsule_adoptions WHERE node_id NOT IN (SELECT id FROM nodes) "
            "OR region_id NOT IN (SELECT id FROM regions) OR step_seq NOT IN (SELECT seq FROM region_steps)"
        ))
        for table in ("semantic_relations", "relation_dismissals"):
            await conn.execute(text(f"""
                DELETE FROM {table}
                WHERE region_id NOT IN (SELECT id FROM regions)
                OR NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = {table}.from_id AND n.region_id = {table}.region_id)
                OR NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = {table}.to_id AND n.region_id = {table}.region_id)
            """))
        await conn.execute(text("DELETE FROM relation_evidence WHERE relation_id NOT IN (SELECT id FROM semantic_relations)"))
        await conn.execute(text("""
            DELETE FROM diagrams WHERE NOT EXISTS (
                SELECT 1 FROM nodes n WHERE n.id = diagrams.node_id AND n.region_id = diagrams.region_id
            )
        """))
    async with target.connect() as conn:
        await conn.execute(text("PRAGMA journal_mode = WAL"))
        await conn.commit()


async def get_db() -> AsyncSession:
    async with AsyncSessionLocal() as session:
        yield session
